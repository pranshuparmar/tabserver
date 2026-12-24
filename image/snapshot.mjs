// Boots a machine once, checks that it works, and saves it while it is running to
// build/<machine>/state.zst. Visitors resume from that instant.
// Usage: snapshot.mjs [machine ...], both by default, at the same time.
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync, constants } from 'node:zlib';
import { V86 } from 'v86';
import { httpRequest } from '../web/http.js';
import { machineOptions, onConsole, waitForSerial } from '../web/machine.js';

const names = process.argv.slice(2);
if (names.length !== 1) {
  const builds = (names.length ? names : ['tabserver', 'witr']).map((name) => new Promise((resolve) => {
    spawn(process.execPath, [fileURLToPath(import.meta.url), name], { stdio: 'inherit' }).on('exit', resolve);
  }));
  process.exit((await Promise.all(builds)).some((code) => code !== 0) ? 1 : 0);
}
const [machine] = names;

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const load = async (p) => new Uint8Array(await readFile(path(p))).buffer;
const started = Date.now();
const log = (...a) => console.log(`${machine} [${((Date.now() - started) / 1000).toFixed(1)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const emulator = new V86(machineOptions({
  wasm_path: path('../node_modules/v86/build/v86.wasm'),
  bios: { buffer: await load('../build/bios.bin') },
  vga_bios: { buffer: await load('../build/vgabios.bin') },
  bzimage: { buffer: await load('../build/vmlinuz') },
  initrd: { buffer: await load(`../build/${machine}/initramfs.gz`) },
  // noautogroup: without it, nice would not hold the shell back from the web server.
  // nokaslr: a fixed address lets System.map explain where a stuck kernel is.
  cmdline: 'noautogroup nokaslr console=ttyS0 rdinit=/init mitigations=off random.trust_cpu=on nowatchdog panic=0'
    + (process.env.VERBOSE ? '' : ' quiet'),
}));

const consoleBytes = [];
onConsole(emulator, (bytes) => consoleBytes.push(...bytes));
if (process.env.VERBOSE) emulator.add_listener('serial0-output-byte', (b) => process.stdout.write(String.fromCharCode(b)));

emulator.add_listener('emulator-ready', () => emulator.run());
await waitForSerial(emulator, 'tabserver: ready', 300000);
log('booted');

async function get(url, enough) {
  const chunks = [];
  let head;
  const hangUp = new AbortController();
  const t = performance.now();
  await httpRequest(emulator.network_adapter, { method: 'GET', path: url, headers: [['host', 'tabserver']] }, {
    head: (h) => { head = h; },
    data: (d) => {
      chunks.push(Buffer.from(d));
      if (enough && Buffer.concat(chunks).includes(enough)) hangUp.abort();
    },
  }, { signal: hangUp.signal }).catch((error) => { if (!hangUp.signal.aborted) throw error; });
  const body = Buffer.concat(chunks);
  log(`GET ${url} -> ${head.status}, ${body.length} bytes, ${Math.round(performance.now() - t)} ms`);
  if (head.status !== 200) throw new Error(`${url} answered ${head.status}: ${body}`);
  return body;
}

const checks = {
  async tabserver() {
    await sleep(1500);
    // Asked twice so that the snapshot starts with everything warm.
    for (let i = 0; i < 2; i++) {
      await get('/', '<i></i>'); // the front page never ends by itself
      for (const url of ['/style.css', '/archivo.woff2']) await get(url);
    }
    await sleep(3000); // for the front page's processes to notice that we left
  },
  async witr() {
    // Everything that the page asks about has to be there. Cron needs a moment.
    await run('for i in $(seq 40); do pidof report.sh && break; sleep .5; done; pidof report.sh');
    for (const question of ['report.sh', 'updater', '--port 8080']) await run(`witr ${question}`);
  },
};
async function run(command) {
  const t = performance.now();
  const answer = waitForSerial(emulator, 'tabserver: run ');
  emulator.serial0_send(`run ${command}\n`);
  await answer;
  const failed = await Promise.race([waitForSerial(emulator, 'failed', 300).then(() => true, () => false)]);
  log(`${command}: ${failed ? 'FAILED' : 'ok'}, ${Math.round(performance.now() - t)} ms`);
  if (failed) throw new Error(`${command} failed`);
}
await checks[machine]();

const trimmed = waitForSerial(emulator, 'tabserver: trimmed');
emulator.serial0_send('trim\n');
log((await trimmed).trim().split('\n').pop());
await sleep(1000);
await emulator.stop();

const state = new Uint8Array(await emulator.save_state());
const packed = zstdCompressSync(state, { params: { [constants.ZSTD_c_compressionLevel]: Number(process.env.ZSTD_LEVEL ?? 19), [constants.ZSTD_c_windowLog]: 25 } });
await writeFile(path(`../build/${machine}/state.zst`), packed);
// Drop the shell's "where is the cursor?" query, or replaying it would type an answer.
const screen = Buffer.from(consoleBytes).toString().replaceAll('\x1b[6n', '');
await writeFile(path(`../build/${machine}/console.txt`), screen);
log(`state ${(state.length / 1e6).toFixed(1)} MB, compressed ${(packed.length / 1e6).toFixed(1)} MB`);
process.exit(0);
