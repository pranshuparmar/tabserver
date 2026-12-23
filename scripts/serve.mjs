// Serves dist/ the way GitHub Pages would: static files under /tabserver/, GET
// and HEAD only, 404.html for anything missing, no special headers.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const base = '/tabserver';
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.txt': 'text/plain',
};

export function serve(port = 8080) {
  const server = createServer(async (request, response) => {
    let path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
    if (path === '/' || path === base) return response.writeHead(302, { location: base + '/' }).end();
    if (!['GET', 'HEAD'].includes(request.method)) return response.writeHead(405).end();
    if (path.endsWith('/')) path += 'index.html';
    let status = 200;
    let body = path.startsWith(base + '/') ? await readFile(dist + path.slice(base.length)).catch(() => null) : null;
    if (!body) {
      status = 404;
      path = '404.html';
      body = await readFile(dist + '/404.html');
    }
    response.writeHead(status, {
      'content-type': types[extname(path)] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'max-age=600',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8080);
  await serve(port);
  console.log(`http://localhost:${port}${base}/`);
}
