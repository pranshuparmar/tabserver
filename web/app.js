import { V86 } from './assets/libv86.mjs';
import { Terminal } from './assets/xterm.mjs';
import { FitAddon } from './assets/addon-fit.mjs';
import { SerializeAddon } from './assets/addon-serialize.mjs';
import { machineOptions, consoleWrite, consoleBusy, consoleClear, consoleResize, onConsole } from './machine.js';
import { httpRequest } from './http.js';

const $ = (id) => document.getElementById(id);
// Not anchored: letters typed before the prompt came back end up in front of it.
const PROMPT = /^.*?tabserver:\S*[#$] ?/;
const here = new URL('./', location.href);
const live = new URL('live/', here);

let emulator;
let cpu; // v86 itself, compiled once
let ready = false; // answering requests
let aborter = new AbortController(); // aborted when the machine is swapped out

/* ---- Starting ---- */

async function start() {
  if (!('serviceWorker' in navigator)) {
    throw new Error('This browser blocks service workers here, and they carry requests to the server. A normal (not private) window should work.');
  }
  await navigator.serviceWorker.register('sw.js');
  await navigator.serviceWorker.ready;

  const manifest = await (await get('vm/manifest.json')).json();
  const state = await download(`vm/state.zst?${manifest.hash}`, manifest.size);

  $('boot-detail').textContent = 'Waking it up';
  await assemble(state.buffer);
  terminal.write(await (await get(`vm/console.txt?${manifest.hash}`)).text());
  await wake();
  claim();
  openSite();
}

async function get(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download ${url} (${response.status}). Reload to try again.`);
  return response;
}

async function download(url, size) {
  const reader = (await get(url)).body.getReader();
  const bytes = new Uint8Array(size);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > size) throw new Error('The machine image has the wrong size. Reload to try again.');
    bytes.set(value, got);
    got += value.length;
    $('boot-bar').value = got / size;
    $('boot-detail').textContent = `Downloading the machine: ${(got / 1e6).toFixed(1)} of ${(size / 1e6).toFixed(1)} MB`;
  }
  if (got !== size) throw new Error('The download stopped early. Reload to try again.');
  return bytes;
}

/**
 * Builds a machine around a saved state. Rewinding builds a new one too: v86 can
 * restore a state into a used machine, but in tests that often left a program
 * spinning forever. The likely reason is code still being compiled for the old one.
 */
async function assemble(state) {
  cpu ??= WebAssembly.compileStreaming(get('assets/v86.wasm'));
  const module = await cpu;
  const old = emulator;
  emulator = new V86(machineOptions({
    wasm_fn: async (imports) => (await WebAssembly.instantiate(module, imports)).exports,
    initial_state: { buffer: state },
  }));
  await new Promise((resolve) => emulator.add_listener('emulator-ready', resolve));
  await old?.destroy();
  onConsole(emulator, (bytes) => { lastEcho = performance.now(); terminal.write(bytes); settleLater(); });
}

/** Runs the machine and tells it what time it is, since it slept in a snapshot. */
async function wake() {
  await emulator.run();
  emulator.serial0_send(`time ${Math.floor(Date.now() / 1000)}\n`);
  ready = true;
}

function openSite() {
  $('address').textContent = live.host + live.pathname;
  $('frame').src = live.href;
  // The front page says hello, since a page that never ends never loads.
  $('frame').addEventListener('load', siteArrived, { once: true });
}

const siteArrived = () => { if (document.body.dataset.view === 'boot') show('site'); };
const show = (view) => { document.body.dataset.view = view; };

/* ---- Requests from the service worker ---- */

navigator.serviceWorker?.addEventListener('message', ({ data, ports: [port] }) => {
  if (data.type === 'tabserver:probe') port.postMessage(ready);
  if (data.type === 'tabserver:request') answer(data, port);
});

let framePage = null; // the request behind the page on screen, while it is open

async function answer(request, port) {
  const began = performance.now();
  const row = logRequest(request);
  const cancel = new AbortController();
  port.onmessage = () => cancel.abort();
  const swapped = aborter.signal;
  let status;
  if (request.framed) framePage = request;
  try {
    await httpRequest(emulator.network_adapter, request, {
      head: (head) => { status = head.status; row(status); port.postMessage({ head }); },
      data: (chunk) => port.postMessage({ chunk }, [chunk.buffer]),
    }, { signal: AbortSignal.any([swapped, cancel.signal]) });
    port.postMessage({ end: true });
  } catch (error) {
    const arrived = status !== undefined;
    status ??= error.status ?? 502;
    port.postMessage({ error: { status: error.status ?? 502, message: error.message } });
    // The page beside us was cut off half way: show what the server says now.
    if (framePage === request && arrived && !swapped.aborted && !cancel.signal.aborted) setTimeout(reloadSite, 300);
  }
  if (framePage === request) framePage = null;
  row(status, performance.now() - began);
}

function logRequest({ method, path }) {
  const row = document.createElement('tr');
  const cells = [method, path, '', ''].map((text) => {
    const cell = row.insertCell();
    cell.textContent = text;
    return cell;
  });
  const body = $('requests').tBodies[0];
  body.prepend(row);
  while (body.rows.length > 8) body.lastChild.remove();
  return (status, ms) => {
    cells[2].textContent = status;
    cells[3].textContent = ms === undefined ? 'open' : ms < 10000 ? `${Math.round(ms)} ms` : `${Math.round(ms / 1000)} s`;
    row.classList.toggle('bad', status >= 400);
  };
}

/* ---- Terminal ---- */

const terminal = new Terminal({
  fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace',
  fontSize: 13,
  cursorBlink: true,
  theme: { background: '#0d0603', foreground: '#ffe9df', cursor: '#ff5a1f', selectionBackground: '#6b3a22' },
});
const fit = new FitAddon();
const serializer = new SerializeAddon();
terminal.loadAddon(fit);
terminal.loadAddon(serializer);

// Keys are handled strictly in order, because Enter may have to wait.
let typing = Promise.resolve();
let lastKey = 0;
let lastEcho = 0;
terminal.onData((data) => {
  typing = typing.then(() => type(data)).catch(console.error);
});
async function type(data) {
  if (!ready) return;
  if (data === '\r') {
    await echoed();
    const command = typedCommand();
    if (command) return enter(command);
  }
  lastKey = performance.now();
  consoleWrite(emulator, data);
}

/** Waits for the shell to show what was typed, so that we can read it. */
async function echoed() {
  const deadline = performance.now() + 1000;
  while ((consoleBusy() || lastEcho < lastKey) && performance.now() < deadline) await sleep(10);
  await sleep(10);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
terminal.onResize(({ cols, rows }) => emulator && consoleResize(emulator, cols, rows));

/**
 * The logical line the cursor is on. The shell wraps long commands itself, so a
 * row that is full to its last column counts as continuing on the next one.
 */
function currentLine() {
  const buffer = terminal.buffer.active;
  let y = buffer.baseY + buffer.cursorY;
  let text = buffer.getLine(y)?.translateToString(true) ?? '';
  const continues = (row) => row > 0 && (buffer.getLine(row).isWrapped
    || buffer.getLine(row - 1).getCell(terminal.cols - 1)?.getChars());
  while (!PROMPT.test(text) && continues(y)) text = buffer.getLine(--y).translateToString(false) + text;
  return text;
}

const inFullScreenApp = () => terminal.buffer.active.type === 'alternate';
const atPrompt = () => !inFullScreenApp() && PROMPT.test(currentLine());
const typedCommand = () => (atPrompt() ? currentLine().replace(PROMPT, '').trim() : '');

/** Remembers the machine as it is, then lets the command loose on it. */
async function enter(command) {
  running = true;
  updateAttacks();
  await remember(command);
  clearTimeout(settle); // set off by typing the command, not by its result
  consoleWrite(emulator, '\r');
  // An open page is a process that reloads itself when the site changes, and
  // that should stay dead if this command killed it.
  siteStale = !framePage;
  clearTimeout(giveUp);
  // A slow command gets a look at its effect so far, and another when it ends.
  giveUp = setTimeout(() => { if (siteStale && !inFullScreenApp()) reloadSite(); }, 4000);
}

// Reload the site once the command is over, which is when the prompt is back.
let running = false;
let siteStale = false;
let settle;
let giveUp;
function settleLater() {
  clearTimeout(settle);
  settle = setTimeout(() => {
    if (running && atPrompt() && !typedCommand()) {
      running = false;
      refreshSite();
    }
    updateAttacks();
  }, 250);
}
function refreshSite() {
  if (!siteStale || inFullScreenApp()) return;
  siteStale = false;
  clearTimeout(giveUp);
  reloadSite();
}
function reloadSite() {
  $('frame').contentWindow.location.reload();
}

function updateAttacks() {
  const usable = ready && !running && atPrompt();
  for (const button of $('attacks').children) button.disabled = !usable;
}
$('attacks').addEventListener('click', ({ target }) => {
  const command = target.dataset.run;
  if (!command || running || !atPrompt()) return;
  running = true;
  updateAttacks();
  consoleWrite(emulator, `\x15${command}`);
  terminal.focus();
  // Wait for the shell to echo it, so the rewind point shows what was typed.
  const deadline = performance.now() + 2000;
  const poll = setInterval(() => {
    if (typedCommand() === command) { clearInterval(poll); enter(command); }
    else if (performance.now() > deadline) { clearInterval(poll); running = false; updateAttacks(); }
  }, 30);
});
$('reload').addEventListener('click', reloadSite);

/* ---- Revealing the machine ---- */

window.addEventListener('message', ({ source, origin, data }) => {
  if (source !== $('frame').contentWindow || origin !== location.origin) return;
  if (data === 'tabserver:reveal') reveal();
  if (data === 'tabserver:hello') {
    if (document.body.dataset.view === 'split') tellRevealed();
    siteArrived();
  }
  if (data === 'tabserver:bypassed' && !sessionStorage.bypassed) {
    // A forced reload skips the service worker. A plain one brings it back.
    sessionStorage.bypassed = '1';
    location.reload();
  }
});
const tellRevealed = () => $('frame').contentWindow.postMessage('tabserver:revealed', location.origin);

function reveal() {
  if (document.body.dataset.view === 'split') return;
  show('split');
  $('machine').inert = $('history').inert = false;
  tellRevealed();
  let resized;
  new ResizeObserver(() => {
    // Wait for the layout to stop moving. Fitting mid-animation would wrap
    // everything into a column two characters wide.
    clearTimeout(resized);
    resized = setTimeout(() => {
      if (!terminal.element) {
        terminal.open($('terminal'));
        terminal.focus();
      }
      fit.fit();
      updateAttacks();
    }, 120);
  }).observe($('terminal'));
}

/* ---- Rewinding ---- */

const historian = new Worker('history-worker.js');
const loading = new Map();
let nextId = 1;
// Each point is the machine just before a command. While we are in the past,
// the last point is the present we left, with command = null.
let points = [];
let at = 0;
const inPast = () => points.at(-1)?.command === null;

historian.onmessage = ({ data }) => {
  if (data.type === 'loaded') {
    loading.get(data.id)?.(data.state);
    loading.delete(data.id);
  } else if (data.dropped.length) {
    const before = points.length;
    points = points.filter((p) => !data.dropped.includes(p.id));
    at = Math.max(0, at - (before - points.length));
    drawTimeline();
  }
};

async function snapshot(command) {
  const point = { id: nextId++, command, screen: serializer.serialize({ scrollback: 200 }) };
  const state = await emulator.save_state();
  historian.postMessage({ type: 'save', id: point.id, state }, [state]);
  points.push(point);
}

async function remember(command) {
  if (inPast()) historian.postMessage({ type: 'drop', ids: points.splice(at).map((p) => p.id) });
  await snapshot(command);
  at = points.length;
  drawTimeline();
}

let travelling = false;
async function travel(target) {
  if (travelling || target === at) return;
  travelling = true;
  $('timeline').disabled = true;
  try {
    if (!inPast()) await snapshot(null);
    const point = points[target];
    const state = await new Promise((resolve) => {
      loading.set(point.id, resolve);
      historian.postMessage({ type: 'load', id: point.id });
    });

    ready = false;
    aborter.abort();
    aborter = new AbortController();
    consoleClear();
    await emulator.stop();
    await assemble(state);
    siteStale = running = false;
    clearTimeout(giveUp);
    terminal.reset();
    await new Promise((resolve) => terminal.write(point.screen, resolve));
    await wake();
    consoleResize(emulator, terminal.cols, terminal.rows);

    at = target;
    if (point.command === null) {
      // Back in the present, which moves on from here.
      historian.postMessage({ type: 'drop', ids: [points.pop().id] });
      at = points.length;
    } else {
      consoleWrite(emulator, '\x15'); // the command is still typed in; clear it
    }
    reloadSite();
  } finally {
    travelling = false;
    drawTimeline();
    updateAttacks();
  }
}

function drawTimeline() {
  const slider = $('timeline');
  slider.max = inPast() ? points.length - 1 : points.length;
  slider.value = at;
  slider.disabled = !points.length;
  describe(at);
}
function describe(index) {
  const command = points[index]?.command;
  const text = command ? `Just before: ${command}` : 'Now';
  $('moment').textContent = text;
  $('timeline').setAttribute('aria-valuetext', text);
}
$('timeline').addEventListener('input', (e) => describe(Number(e.target.value)));
$('timeline').addEventListener('change', (e) => travel(Number(e.target.value)));

/* ---- One server at a time ---- */

const tabs = new BroadcastChannel('tabserver');
const claim = () => tabs.postMessage('claim');
tabs.onmessage = async () => {
  if (!ready) return;
  ready = false;
  await emulator.stop();
  $('taken').showModal();
};
$('taken').addEventListener('cancel', (e) => e.preventDefault());
$('take-back').addEventListener('click', async () => {
  $('taken').close();
  claim();
  await wake();
  reloadSite();
});

start().then(() => {
  setTimeout(() => sessionStorage.removeItem('bypassed'), 5000);
}, (error) => {
  console.error(error);
  $('boot-title').textContent = 'The server did not start';
  $('boot-bar').hidden = true;
  $('boot-detail').textContent = error.message;
});
