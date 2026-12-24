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
  const { host, problem } = await waitForHost();
  if (!host) return errorPage(503, 'Service Unavailable', problem, 'Start a new server');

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

/** Finds the tab with the running machine, and gives a busy one time to finish. */
async function waitForHost() {
  const deadline = Date.now() + 15000;
  for (;;) {
    const hosts = await askHosts();
    const inState = (state) => hosts.find((h) => h.state === state);
    if (inState('ready')) return { host: inState('ready').client };
    if (!inState('busy')) {
      return { problem: inState('paused')
        ? 'The server is paused in another tab. You can make that tab the server again.'
        : 'The server was running in another tab, and that tab is gone.' };
    }
    if (Date.now() > deadline) return { problem: 'The server is in another tab, but it is not answering.' };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Asks every open host page how its machine is doing. */
async function askHosts() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const hosts = windows.filter((c) => [root, root + 'index.html'].includes(new URL(c.url).pathname));
  const answers = hosts.map((client) => new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const done = (state) => {
      clearTimeout(timer);
      port1.close();
      resolve({ client, state });
    };
    // A page too busy to say so is busy.
    const timer = setTimeout(done, 3000, 'busy');
    // Tabs opened before an update answer with true or false.
    port1.onmessage = ({ data }) => done(data === true ? 'ready' : data || 'busy');
    client.postMessage({ type: 'tabserver:probe' }, [port2]);
  }));
  // Do not let a sleeping tab hold up the one that is running.
  return Promise.race([
    Promise.all(answers),
    Promise.any(answers.map(async (answer) => {
      if ((await answer).state !== 'ready') throw new Error('not this one');
      return [await answer];
    })).catch(() => Promise.all(answers)),
  ]);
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
