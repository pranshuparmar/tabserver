import { V86 } from './assets/libv86.mjs';
import { Terminal } from './assets/xterm.mjs';
import { FitAddon } from './assets/addon-fit.mjs';
import { SerializeAddon } from './assets/addon-serialize.mjs';
import { machineOptions, consoleWrite, consoleBusy, consoleClear, consoleResize, onConsole } from './machine.js';
import { httpRequest } from './http.js';

const $ = (id) => document.getElementById(id);
// Not anchored: letters typed before the prompt came back end up in front of it.
const PROMPT = /^.*?tabserver:\S*[#$] ?/;
const START_LIMIT = 90000; // ms for the front page to appear
const HISTORY = 40; // commands that can be undone
const here = new URL('./', location.href);
const live = new URL('live/', here);

let emulator;
let cpu; // v86 itself, compiled once
let ready = false; // answering requests
let failed = false; // to start
let warm = false; // has answered a request since it was last woken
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
  claim();
  await wake();
  await giveWay();
  await openSite();
}

async function get(url) {
  const response = await fetch(url).catch(() => null);
  if (!response?.ok) throw new Error(`Could not download ${url} (${response?.status ?? 'no connection'}).`);
  return response;
}

async function download(url, size) {
  const reader = (await get(url)).body.getReader();
  const bytes = new Uint8Array(size);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > size) throw new Error('The machine image has the wrong size.');
    bytes.set(value, got);
    got += value.length;
    $('boot-bar').value = got / size;
    $('boot-detail').textContent = `Downloading the machine: ${(got / 1e6).toFixed(1)} of ${(size / 1e6).toFixed(1)} MB`;
  }
  if (got !== size) throw new Error('The download stopped early.');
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
  warm = false;
  await emulator.run();
  emulator.serial0_send(`time ${Math.floor(Date.now() / 1000)}\n`);
  ready = true;
}

/** Opens the front page, and keeps trying while the machine is too slow to answer. */
async function openSite() {
  let deadline = performance.now() + START_LIMIT;
  $('address').textContent = live.host + live.pathname;
  $('frame').src = live.href;
  for (;;) {
    // The front page says hello and then never finishes loading, so one that
    // does finish is an error page.
    const loaded = new Promise((resolve) => $('frame').addEventListener('load', resolve, { once: true }));
    await Promise.race([arrival, loaded, sleep(Math.min(30000, deadline - performance.now()))]);
    if (document.body.dataset.view !== 'boot') return;
    if (!ready) deadline = performance.now() + START_LIMIT; // paused by another tab
    if (performance.now() > deadline) throw new Error('The machine is running, but its website did not answer.');
    $('boot-detail').textContent = 'The machine is slow to answer. Still trying';
    await sleep(500);
    if (ready) reloadSite();
  }
}

let siteArrived;
const arrival = new Promise((resolve) => {
  siteArrived = () => {
    if (document.body.dataset.view === 'boot') show('site');
    resolve();
  };
});
const show = (view) => { document.body.dataset.view = view; };

/* ---- Requests from the service worker ---- */

navigator.serviceWorker?.addEventListener('message', ({ data, ports: [port] }) => {
  if (data.type === 'tabserver:probe') port.postMessage(condition());
  if (data.type === 'tabserver:request') answer(data, port);
});

const condition = () => {
  if (ready) return 'ready';
  if (failed) return 'failed';
  return $('taken').open ? 'paused' : 'busy'; // starting or rewinding
};

let framePage = null; // the request behind the page on screen, while it is open

async function answer(request, port) {
  const began = performance.now();
  const row = logRequest(request);
  const cancel = new AbortController();
  port.onmessage = () => cancel.abort();
  const swapped = aborter.signal;
  let status;
  if (request.framed) framePage = request;
  // A machine that was just woken is slow at first, so do not give up on it early.
  const patience = !warm ? { connectTimeout: 20000, answerTimeout: 20000 } : {};
  try {
    await httpRequest(emulator.network_adapter, request, {
      head: (head) => { warm = true; status = head.status; row(status); port.postMessage({ head }); },
      data: (chunk) => port.postMessage({ chunk }, [chunk.buffer]),
    }, { ...patience, signal: AbortSignal.any([swapped, cancel.signal]) });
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
const inOrder = (action) => { typing = typing.then(action).catch(console.error); };
terminal.onData((data) => {
  // A paste can hold several commands, and each needs its own rewind point.
  for (const part of data.split(/(\r)/)) if (part) inOrder(() => type(part));
});
let unsent = false; // something was typed since the last Enter
let tail = ''; // what that was, or null if it was more than plain typing
async function type(data) {
  if (!ready) return;
  if (data === '\r' && !inFullScreenApp()) {
    await echoed();
    const command = typedCommand();
    // On a slow machine, or in a program that reads lines, we cannot see what
    // this Enter sends. It still has to be possible to undo it.
    if (command || unsent) return enter(command || (running ? 'input to a running command' : 'a command that was not on screen yet'));
  }
  // Leave out the answer that the terminal gives when asked for the cursor position.
  if (!/^\x1b\[\d+;\d+R$/.test(data)) {
    unsent = !inFullScreenApp() && !'\r\x03\x15'.includes(data);
    if (inFullScreenApp() || '\r\x03\x15'.includes(data)) tail = '';
    else if (data === '\x7f') tail &&= tail.slice(0, -1);
    else if (/[\x00-\x1f\x7f]/.test(data)) tail = null; // arrows, Tab and the like
    else if (tail !== null) tail += data;
  }
  lastKey = performance.now();
  consoleWrite(emulator, data);
}

/** Waits for the shell to show what was typed, so that we can read it. */
async function echoed() {
  const began = performance.now();
  // At the prompt we know what the line should end with. Elsewhere, any reaction counts.
  const shown = () => !consoleBusy() && lastEcho >= lastKey
    && (tail === null || !atPrompt() || currentLine().trimEnd().endsWith(tail.trimEnd()));
  for (;;) {
    await sleep(10);
    const now = performance.now();
    if (shown() || now - Math.max(began, lastEcho) > 1000 || now - began > 10000) return;
  }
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
  unsent = false;
  tail = '';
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
  if (target.dataset.run) inOrder(() => attack(target.dataset.run));
});
async function attack(command) {
  if (!ready || running || !atPrompt()) return;
  running = true;
  updateAttacks();
  consoleWrite(emulator, `\x15${command}`);
  terminal.focus();
  // Wait for the shell to echo it, so that rewinding shows what was typed.
  const deadline = performance.now() + 2000;
  while (typedCommand() !== command && performance.now() < deadline) await sleep(30);
  await enter(command);
}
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
function ask(message, transfer = []) {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      port1.close();
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    };
    historian.postMessage(message, [port2, ...transfer]);
  });
}

let nextId = 1;
// Each point is the machine just before a command. While we are in the past,
// the last point is the present we left, with command = null.
const points = [];
let at = 0;
const inPast = () => points.at(-1)?.command === null;

/** Forgets a range of points. */
function forget(from, count) {
  const ids = points.splice(from, count).map((p) => p.id);
  if (ids.length) ask({ type: 'drop', ids }).catch(console.error);
}

/** Adds the machine as it is now to the end. `saved` resolves once that is safe. */
async function snapshot(command) {
  const point = { id: nextId++, command, screen: serializer.serialize({ scrollback: 200 }) };
  const state = await emulator.save_state();
  points.push(point);
  return { point, saved: ask({ type: 'save', id: point.id, state }, [state]) };
}

async function remember(command) {
  if (inPast()) forget(at, Infinity);
  try {
    const { point, saved } = await snapshot(command);
    // Probably out of memory. The command goes ahead, but do not offer to undo it.
    saved.catch((error) => {
      console.error(error);
      inOrder(() => {
        const lost = points.indexOf(point);
        if (lost < 0) return;
        forget(lost, 1);
        if (lost < at) at -= 1;
        drawTimeline();
      });
    });
    if (points.length > HISTORY) forget(0, points.length - HISTORY);
  } catch (error) {
    console.error(error);
  }
  at = points.length;
  drawTimeline();
}

let travelling = false;
async function travel(point) {
  if (!ready || !points.includes(point) || points[at] === point) return drawTimeline();
  travelling = true;
  $('timeline').disabled = true;
  let problem;
  try {
    if (!inPast()) {
      // The present comes on top of the limit, or saving it could cost us the
      // very point that we are going to.
      const present = await snapshot(null);
      try {
        await present.saved;
      } catch (error) {
        forget(points.indexOf(present.point), 1);
        throw error;
      }
      at = points.length - 1;
    }
    const { state } = await ask({ type: 'load', id: point.id });

    ready = false;
    aborter.abort();
    aborter = new AbortController();
    consoleClear();
    await emulator.stop();
    await assemble(state);
    siteStale = running = unsent = false;
    tail = '';
    clearTimeout(giveUp);
    terminal.reset();
    await new Promise((resolve) => terminal.write(point.screen, resolve));
    await wake();
    consoleResize(emulator, terminal.cols, terminal.rows);

    at = points.indexOf(point);
    if (point.command === null) forget(at, 1); // back in the present, which moves on from here
    else consoleWrite(emulator, '\x15'); // the command is still typed in; clear it
    reloadSite();
  } catch (error) {
    console.error(error);
    problem = `Could not rewind: ${error.message}${ready ? '' : '. Reload to start a new server.'}`;
  } finally {
    travelling = false;
    drawTimeline();
    if (problem) $('moment').textContent = problem;
    updateAttacks();
    await giveWay();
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
$('timeline').addEventListener('change', (e) => {
  // Remember which point it is, since commands still being typed may shift them.
  const point = points[Number(e.target.value)];
  if (!travelling) inOrder(() => travel(point));
});

/* ---- One server at a time ---- */

const tabs = new BroadcastChannel('tabserver');
let claimed = 0; // when this tab last took the job
let outbid = false; // another tab has taken it since
function claim() {
  claimed = Date.now() + Math.random(); // so that two claims are never equal
  outbid = false;
  tabs.postMessage({ at: claimed });
}
tabs.onmessage = ({ data }) => {
  if (data.at < claimed) return; // that tab hears our claim too, and gives way
  outbid = true;
  giveWay();
};
/** Pauses if another tab took over, but never in the middle of a rewind. */
async function giveWay() {
  if (!outbid || !ready || travelling) return;
  ready = false;
  await emulator.stop();
  $('taken').showModal();
}
$('taken').addEventListener('cancel', (e) => e.preventDefault());
$('take-back').addEventListener('click', async () => {
  $('taken').close();
  claim();
  await wake();
  await giveWay();
  reloadSite();
});

$('boot-retry').addEventListener('click', () => location.reload());
start().then(() => {
  setTimeout(() => sessionStorage.removeItem('bypassed'), 5000);
}, (error) => {
  console.error(error);
  failed = !ready;
  $('boot-title').textContent = 'The server did not start';
  $('boot-retry').hidden = false;
  $('boot-bar').hidden = true;
  $('boot-detail').textContent = error.message;
});
