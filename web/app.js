import { createComputer } from './computer.js';
import { httpRequest } from './http.js';

const $ = (id) => document.getElementById(id);
const START_LIMIT = 90000; // ms for the front page to appear
const here = new URL('./', location.href);
const live = new URL('live/', here);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

  await computer.start((text, fraction) => {
    $('boot-detail').textContent = text;
    $('boot-bar').value = fraction;
  });
  claim();
  await computer.wake();
  await giveWay();
  await openSite();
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
    if (!computer.ready) deadline = performance.now() + START_LIMIT; // paused by another tab
    if (performance.now() > deadline) throw new Error('The machine is running, but its website did not answer.');
    $('boot-detail').textContent = 'The machine is slow to answer. Still trying';
    await sleep(500);
    if (computer.ready) reloadSite();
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
  if (computer.ready) return 'ready';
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
    await httpRequest(computer.network, request, {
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

/* ---- The machine ---- */

const computer = createComputer({
  files: 'vm/',
  host: 'tabserver',
  theme: { background: '#0d0603', foreground: '#ffe9df', cursor: '#ff5a1f', selectionBackground: '#6b3a22' },
  on: {
    command() {
      // An open page is a process that reloads itself when the site changes, and
      // that should stay dead if this command killed it.
      siteStale = !framePage;
      clearTimeout(giveUp);
      // A slow command gets a look at its effect so far, and another when it ends.
      giveUp = setTimeout(() => { if (siteStale && !computer.inFullScreenApp()) reloadSite(); }, 4000);
    },
    settled() {
      if (!siteStale || computer.inFullScreenApp()) return;
      siteStale = false;
      clearTimeout(giveUp);
      reloadSite();
    },
    swap() {
      aborter.abort();
      aborter = new AbortController();
      warm = siteStale = false;
      clearTimeout(giveUp);
    },
    rewound: reloadSite,
    idle: giveWay,
  },
});

let siteStale = false; // reload the site once the command is over
let giveUp;
function reloadSite() {
  $('frame').contentWindow.location.reload();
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
  computer.show();
}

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
  if (!outbid || !computer.ready || computer.travelling) return;
  await computer.pause();
  $('taken').showModal();
}
$('taken').addEventListener('cancel', (e) => e.preventDefault());
$('take-back').addEventListener('click', async () => {
  $('taken').close();
  claim();
  warm = false;
  await computer.wake();
  await giveWay();
  reloadSite();
});

$('boot-retry').addEventListener('click', () => location.reload());
if (!document.documentElement.hidden) start().then(() => {
  setTimeout(() => sessionStorage.removeItem('bypassed'), 5000);
}, (error) => {
  console.error(error);
  failed = !computer.ready;
  $('boot-title').textContent = 'The server did not start';
  $('boot-retry').hidden = false;
  $('boot-bar').hidden = true;
  $('boot-detail').textContent = error.message;
});
