// The witr machine: a terminal, things to ask witr about, and Rewind. Nothing is
// downloaded until the visitor asks for it, or a link says ?start.
import { createComputer } from '../computer.js';

const $ = (id) => document.getElementById(id);

const computer = createComputer({
  files: 'vm/',
  host: 'linuxbox',
  // witr's own colors, as in its playground
  theme: {
    background: '#f7f9fb', foreground: '#1c2530', cursor: '#1f7a3f', cursorAccent: '#f7f9fb', selectionBackground: '#bfe0ca',
    black: '#1c2530', red: '#c9403a', green: '#1f7a3f', yellow: '#9a6b00', blue: '#1f6feb', magenta: '#8250df', cyan: '#0a7c87', white: '#566473',
    brightBlack: '#5f6b78', brightRed: '#c9403a', brightGreen: '#1f7a3f', brightYellow: '#9a6b00', brightBlue: '#1f6feb', brightMagenta: '#8250df', brightCyan: '#0a7c87', brightWhite: '#1c2530',
  },
});

const FULL = 'Downloads ';
fetch('vm/manifest.json').then((r) => r.json()).then(({ size }) => {
  if ($('detail').textContent.startsWith(FULL)) $('detail').textContent = `${FULL}${Math.round(size / 1e6)} MB.`;
}).catch(() => { /* the start button will say what is wrong */ });

async function start() {
  $('start').hidden = true;
  $('loading').hidden = false;
  try {
    await computer.start((text, fraction) => {
      $('detail').textContent = text;
      $('bar').value = fraction;
    });
    await computer.wake();
    document.body.dataset.view = 'machine';
    $('intro').inert = true;
    computer.show();
  } catch (error) {
    console.error(error);
    $('detail').textContent = error.message;
    $('start').textContent = 'Try again';
    $('start').hidden = false;
    $('loading').hidden = true;
  }
}
$('start').addEventListener('click', start);
if (new URLSearchParams(location.search).has('start')) start();
