// Turns requests for <scope>/live/* into messages to the tab that runs the
// machine. Everything else goes to the network as usual.

const root = new URL(self.registration.scope).pathname;
const live = root + 'live/';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith(live)) {
    event.respondWith(serve(event.request, url));
  }
});

async function serve(request, url) {
  const host = await findHost();
  if (!host) {
    return errorPage(503, 'Service Unavailable',
      'The server was running in another tab, and that tab is gone.', 'Start a new server');
  }

  const headers = [['host', url.host]];
  for (const [name, value] of request.headers) headers.push([name, value]);
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const message = {
    type: 'tabserver:request',
    method: request.method,
    framed: request.destination === 'iframe',
    // The machine knows nothing about /tabserver/live/. It serves from /.
    path: '/' + url.pathname.slice(live.length) + url.search,
    headers,
    body: hasBody ? new Uint8Array(await request.arrayBuffer()) : null,
  };

  return new Promise((resolve) => {
    const { port1: port, port2 } = new MessageChannel();
    let stream;
    port.onmessage = ({ data }) => {
      if (data.head) {
        const { status, statusText } = data.head;
        const init = { status, statusText, headers: responseHeaders(data.head.headers) };
        const empty = request.method === 'HEAD' || [204, 205, 304].includes(status);
        const body = empty ? null : new ReadableStream({
          start(controller) { stream = controller; },
          cancel() { stream = null; port.postMessage('cancel'); },
        });
        resolve(new Response(body, init));
      } else if (data.chunk) {
        stream?.enqueue(data.chunk);
      } else if (data.end) {
        stream?.close();
        port.close();
      } else if (data.error) {
        if (stream) stream.error(new Error(data.error.message));
        else {
          const names = { 502: 'Bad Gateway', 504: 'Gateway Timeout' };
          resolve(errorPage(data.error.status, names[data.error.status], data.error.message));
        }
        port.close();
      }
    };
    host.postMessage(message, [port2]);
  });
}

function responseHeaders(pairs) {
  const headers = new Headers();
  for (const [name, value] of pairs) {
    if (name === 'connection' || name === 'transfer-encoding') continue;
    // Absolute redirects from the machine need our prefix put back.
    if (name === 'location') headers.append(name, value.replace(/^(?:https?:\/\/[^/]+)?\/(?!\/)/, live));
    else headers.append(name, value);
  }
  headers.set('cache-control', 'no-store');
  return headers;
}

/** Asks every open host page whether it is the one with a running machine. */
async function findHost() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const hosts = windows.filter((c) => [root, root + 'index.html'].includes(new URL(c.url).pathname));
  if (!hosts.length) return null;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 3000);
    let waiting = hosts.length;
    for (const host of hosts) {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => {
        port1.close();
        waiting -= 1;
        if (data || !waiting) {
          clearTimeout(timer);
          resolve(data ? host : null);
        }
      };
      host.postMessage({ type: 'tabserver:probe' }, [port2]);
    }
  });
}

function errorPage(status, title, detail, action) {
  const link = action ? `<p><a href="${root}" target="_top">${action}</a></p>` : '';
  return new Response(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${status} ${title}</title>
<style>body{margin:0;padding:12vh 1.5rem;background:#fff;color:#111;font:1rem/1.5 system-ui,sans-serif;text-align:center}
h1{font-size:1.75rem;margin:0 0 .5rem}p{margin:.5rem auto;max-width:44ch}a{color:inherit}</style>
<h1>${status} ${title}</h1><p>${detail}</p>${link}</html>`, {
    status,
    statusText: title,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}
