// Assembles dist/, the exact set of files that GitHub Pages serves.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { notices } from './notices.mjs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const modules = root + 'node_modules/';

await rm(root + 'dist', { recursive: true, force: true });
await cp(root + 'web', root + 'dist', { recursive: true });
await mkdir(root + 'dist/assets');

for (const [from, to] of [
  ['v86/build/libv86.mjs', 'libv86.mjs'],
  ['v86/build/v86.wasm', 'v86.wasm'],
  ['@xterm/xterm/lib/xterm.mjs', 'xterm.mjs'],
  ['@xterm/xterm/css/xterm.css', 'xterm.css'],
  ['@xterm/addon-fit/lib/addon-fit.mjs', 'addon-fit.mjs'],
  ['@xterm/addon-serialize/lib/addon-serialize.mjs', 'addon-serialize.mjs'],
  ['@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2', 'archivo.woff2'],
]) await cp(modules + from, root + 'dist/assets/' + to);

for (const [machine, to] of [['tabserver', 'dist/vm/'], ['witr', 'dist/witr/vm/']]) {
  await mkdir(root + to, { recursive: true });
  const state = await readFile(`${root}build/${machine}/state.zst`);
  await writeFile(root + to + 'state.zst', state);
  await cp(`${root}build/${machine}/console.txt`, root + to + 'console.txt');
  const hash = createHash('sha256').update(state).digest('hex').slice(0, 12);
  await writeFile(root + to + 'manifest.json', JSON.stringify({ size: state.length, hash }));
  console.log(`${machine}: ${(state.length / 1e6).toFixed(1)} MB, ${hash}`);
}
await writeFile(root + 'dist/licenses.txt', await notices(root));
await writeFile(root + 'dist/.nojekyll', '');
console.log('dist/ is ready.');
