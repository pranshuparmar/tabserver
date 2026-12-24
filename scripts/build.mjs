// Assembles dist/, the exact set of files that GitHub Pages serves.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { notices } from './notices.mjs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const modules = root + 'node_modules/';

await rm(root + 'dist', { recursive: true, force: true });
await cp(root + 'web', root + 'dist', { recursive: true });
await mkdir(root + 'dist/assets');
await mkdir(root + 'dist/vm');

for (const [from, to] of [
  ['v86/build/libv86.mjs', 'libv86.mjs'],
  ['v86/build/v86.wasm', 'v86.wasm'],
  ['@xterm/xterm/lib/xterm.mjs', 'xterm.mjs'],
  ['@xterm/xterm/css/xterm.css', 'xterm.css'],
  ['@xterm/addon-fit/lib/addon-fit.mjs', 'addon-fit.mjs'],
  ['@xterm/addon-serialize/lib/addon-serialize.mjs', 'addon-serialize.mjs'],
  ['@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2', 'archivo.woff2'],
]) await cp(modules + from, root + 'dist/assets/' + to);

await cp(root + 'build/state.zst', root + 'dist/vm/state.zst');
await cp(root + 'build/console.txt', root + 'dist/vm/console.txt');
const { size } = await stat(root + 'build/state.zst');
const hash = createHash('sha256').update(await readFile(root + 'build/state.zst')).digest('hex').slice(0, 12);
await writeFile(root + 'dist/vm/manifest.json', JSON.stringify({ size, hash }));
await writeFile(root + 'dist/licenses.txt', await notices(root));
await writeFile(root + 'dist/.nojekyll', '');
console.log(`dist/ is ready. Machine image: ${(size / 1e6).toFixed(1)} MB, ${hash}`);
