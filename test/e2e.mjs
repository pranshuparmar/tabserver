// Drives the built site in Chromium. Needs dist/ and an installed Playwright.
// SHOTS=<dir> also saves screenshots. ONLY=<text> picks tests by name.
// On a slow computer: WORKERS=1 runs one machine at a time, SLOW=2 doubles the
// time limits, and RETRIES=1 repeats failed tests, one at a time.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../scripts/serve.mjs';
import './parser.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const server = await serve(0);
const site = `http://localhost:${server.address().port}/tabserver/`;
const browser = await chromium.launch();
const { WORKERS = 3, SLOW = 1, RETRIES = 0 } = process.env;
const HEADLINE = /This page is process.\d+/;

const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
const siteText = (page, text) => page.frameLocator('#frame').locator('body', { hasText: text }).waitFor({ timeout: 15000 * SLOW });
// The block for this page in the newest picture that the server has drawn.
const mine = (page) => page.frameLocator('#frame').locator('section:visible .me', { hasText: /^this page \d/ });
const terminal = (page, text) => page.waitForFunction(
  (t) => document.querySelector('.xterm-rows')?.textContent.replaceAll('\u00a0', ' ').includes(t), text, { timeout: 20000 * SLOW });
const prompt = (page) => page.waitForSelector('[data-run]:not([disabled])', { timeout: 15000 * SLOW });

async function boot(page, { reveal = true } = {}) {
  await page.goto(site);
  await page.waitForSelector('body[data-view=site]', { timeout: 30000 * SLOW });
  await siteText(page, HEADLINE);
  await mine(page).waitFor({ timeout: 15000 * SLOW });
  if (!reveal) return;
  await page.frameLocator('#frame').locator('#reveal').click();
  await prompt(page);
}
async function run(page, command) {
  await prompt(page);
  await page.locator('.xterm-helper-textarea').pressSequentially(command);
  await terminal(page, command);
  await page.keyboard.press('Enter');
}
async function rewind(page, to) {
  await page.locator('#timeline').evaluate((slider, value) => {
    slider.value = value;
    slider.dispatchEvent(new Event('input'));
    slider.dispatchEvent(new Event('change'));
  }, to);
}

/** Serves one of our files with a change in it, to provoke something rare. */
async function patch(context, file, from, to) {
  await context.route(`**/tabserver/${file}`, async (route) => {
    const response = await route.fetch();
    const text = await response.text();
    if (!text.includes(from)) throw new Error(`${file} does not contain: ${from}`);
    await route.fulfill({ response, body: text.replace(from, to) });
  });
}
const moment = (page, text) => page.waitForFunction(
  (t) => document.querySelector('#moment').textContent === t, text);

const tests = {
  async 'rm -rf / kills the site, and rewinding brings it back'(page) {
    await boot(page);
    await shot(page, 'split');
    await page.click('text=Delete everything');
    await siteText(page, '404');
    await shot(page, 'destroyed');
    assert.equal(await page.textContent('#moment'), 'Now');
    await rewind(page, 0);
    await siteText(page, HEADLINE);
    assert.equal(await page.textContent('#moment'), 'Just before: rm -rf /');
    await shot(page, 'rewound');
    await run(page, 'ls /');
    await terminal(page, 'sbin');
    assert.equal(await page.getAttribute('#timeline', 'max'), '1');
  },

  async 'rewinding is reversible'(page) {
    await boot(page);
    await run(page, 'echo version-1 > index.html');
    await siteText(page, 'version-1');
    await run(page, 'echo version-2 > index.html');
    await siteText(page, 'version-2');
    await rewind(page, 1);
    await siteText(page, 'version-1');
    await rewind(page, 2);
    await siteText(page, 'version-2');
    await rewind(page, 0);
    await siteText(page, HEADLINE);
  },

  async 'rewinding works when the history is full'(page, context) {
    await patch(context, 'computer.js', 'const HISTORY = 40;', 'const HISTORY = 3;');
    await boot(page);
    for (const n of [1, 2, 3, 4]) {
      await run(page, `echo version-${n} > index.html`);
      await siteText(page, `version-${n}`);
    }
    await prompt(page);
    assert.equal(await page.getAttribute('#timeline', 'max'), '3');
    // The oldest point: just before version-2.
    await rewind(page, 0);
    await siteText(page, 'version-1');
    await moment(page, 'Just before: echo version-2 > index.html');
    await rewind(page, 1);
    await siteText(page, 'version-2');
    await moment(page, 'Just before: echo version-3 > index.html');
    // A new command replaces the future that it leaves.
    await run(page, 'echo other > index.html');
    await siteText(page, 'other');
    await moment(page, 'Now');
    assert.equal(await page.getAttribute('#timeline', 'max'), '2');
    await rewind(page, 1);
    await siteText(page, 'version-2');
    await rewind(page, 2);
    await siteText(page, 'other');
  },

  async 'a rewind that fails says so, and the next one works'(page, context) {
    await patch(context, 'history-worker.js', 'const state = join(',
      "if (!self.failed) { self.failed = true; throw new Error('no memory'); } const state = join(");
    await boot(page);
    await run(page, 'echo version-1 > index.html');
    await siteText(page, 'version-1');
    await rewind(page, 0);
    await page.waitForFunction(() => document.querySelector('#moment').textContent.startsWith('Could not rewind'));
    await siteText(page, 'version-1');
    await rewind(page, 0);
    await siteText(page, HEADLINE);
    await moment(page, 'Just before: echo version-1 > index.html');
  },

  async 'a slow start waits instead of showing an error'(page, context) {
    await patch(context, 'http.js', 'let conn;',
      "if ((globalThis.tries = (globalThis.tries ?? 0) + 1) < 3) { reject(new GatewayError(504, 'Too slow.')); return; } let conn;");
    await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
      if (parent !== window) return;
      new MutationObserver(() => { globalThis.arrivedAfter ??= globalThis.tries; })
        .observe(document.body, { attributeFilter: ['data-view'] });
    }));
    await boot(page);
    assert.ok(await page.evaluate(() => globalThis.arrivedAfter) >= 3, 'an error page was shown');
  },

  async 'a start that never succeeds offers another try'(page, context) {
    await patch(context, 'http.js', 'let conn;', "reject(new GatewayError(504, 'Too slow.')); return; let conn;");
    await patch(context, 'app.js', 'const START_LIMIT = 90000;', 'const START_LIMIT = 3000;');
    await page.goto(site);
    await page.waitForSelector('#boot-retry:visible', { timeout: 30000 * SLOW });
    assert.equal(await page.getAttribute('body', 'data-view'), 'boot');
    await context.unrouteAll();
    await page.click('#boot-retry');
    await page.waitForSelector('body[data-view=site]', { timeout: 30000 * SLOW });
    await siteText(page, HEADLINE);
  },

  async 'a command gets a rewind point even if the page cannot read it'(page, context) {
    // An echo that never seems to arrive, as on a very slow machine.
    await patch(context, 'computer.js', 'const typedCommand = () =>', 'const typedCommand = () => globalThis.blind ? "" :');
    await boot(page);
    await page.evaluate(() => { globalThis.blind = true; });
    await run(page, 'echo unread > index.html');
    await page.waitForFunction(() => document.querySelector('#timeline').max === '1');
    await page.evaluate(() => { globalThis.blind = false; });
    await siteText(page, 'unread');
    // Enter on an empty line changes nothing, so it gets none.
    await prompt(page);
    await page.locator('.xterm-helper-textarea').press('Enter');
    await page.waitForTimeout(1500);
    assert.equal(await page.getAttribute('#timeline', 'max'), '1');
    await rewind(page, 0);
    await siteText(page, HEADLINE);
  },

  async 'a pasted command with its line break gets a rewind point'(page) {
    await boot(page);
    await page.locator('.xterm-helper-textarea').evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'echo pasted > index.html\n');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    });
    await siteText(page, 'pasted');
    await rewind(page, 0);
    await siteText(page, HEADLINE);
    await moment(page, 'Just before: echo pasted > index.html');
  },

  async 'a request during a rewind waits for the machine'(page, context) {
    // A rewind that takes four seconds longer than usual.
    await patch(context, 'computer.js', 'await assemble(state);', 'await sleep(4000); await assemble(state);');
    await boot(page);
    await run(page, 'echo version-1 > index.html');
    await siteText(page, 'version-1');
    await prompt(page);
    const other = await context.newPage();
    await rewind(page, 0);
    await page.waitForTimeout(1500);
    const response = await other.goto(site + 'live/style.css');
    assert.equal(response.status(), 200);
  },

  async 'a paused server is not reported as gone'(page, context) {
    await boot(page, { reveal: false });
    const second = await context.newPage();
    await boot(second, { reveal: false });
    await page.waitForSelector('#taken[open]');
    await second.close();
    const other = await context.newPage();
    assert.equal((await other.goto(site + 'live/')).status(), 503);
    await other.waitForSelector('text=paused in another tab');
  },

  async 'a tab that loses the job during a rewind gives it up'(page, context) {
    await patch(context, 'computer.js', 'await assemble(state);', 'globalThis.rewinding = true; await sleep(3000); await assemble(state);');
    await boot(page);
    await run(page, 'echo version-1 > index.html');
    await siteText(page, 'version-1');
    await prompt(page);
    const other = await context.newPage();
    await other.goto(site + '404.html');
    await rewind(page, 0);
    await page.waitForFunction(() => globalThis.rewinding);
    // What a tab says when it takes over.
    await other.evaluate(() => new BroadcastChannel('tabserver').postMessage({ at: Date.now() }));
    await page.waitForSelector('#taken[open]');
    await page.click('#take-back');
    await siteText(page, HEADLINE);
  },

  async 'killing the page kills it, and nothing revives it'(page) {
    await boot(page);
    const pid = (await mine(page).innerText()).match(/\d+/)[0];
    await page.click('text=Kill this page');
    const dead = page.frameLocator('#frame').locator('.dead:visible');
    await dead.waitFor();
    assert.match(await dead.innerText(), new RegExp(`Process.${pid} is dead`));
    await page.waitForTimeout(2000);
    assert.equal(await dead.count(), 1);
    await shot(page, 'killed');
    await dead.locator('a').click();
    await page.frameLocator('#frame').locator('h1').filter({ hasNotText: pid }).waitFor();
    await mine(page).filter({ hasNotText: pid }).waitFor();
  },

  async 'a busy machine does not starve the page'(page) {
    await boot(page);
    await run(page, 'while :; do rm -rf /proc /sys; done');
    await page.waitForTimeout(8000);
    assert.equal(await page.frameLocator('#frame').locator('.dead:visible').count(), 0);
    await page.keyboard.press('Control+c');
    await prompt(page);
  },

  async 'a rewound machine can be destroyed again'(page) {
    await boot(page);
    await page.click('text=Kill this page');
    await page.frameLocator('#frame').locator('.dead:visible').waitFor();
    await rewind(page, 0);
    await page.frameLocator('#frame').locator('.dead:visible').waitFor({ state: 'detached' });
    await mine(page).waitFor();
    await prompt(page);
    const began = Date.now();
    await page.click('text=Delete everything');
    await siteText(page, '404');
    assert.ok(Date.now() - began < 9000, 'took as long as a timeout');
  },

  async 'an untouched page keeps living'(page) {
    await boot(page);
    const pid = await mine(page).innerText();
    await run(page, 'ls /');
    await page.waitForTimeout(6000);
    assert.equal(await mine(page).innerText(), pid);
    assert.equal(await page.frameLocator('#frame').locator('.dead:visible').count(), 0);
  },

  async 'typing ahead of a slow command still counts'(page) {
    await boot(page);
    await run(page, 'sleep 2');
    await page.keyboard.type('echo ahead > index.html');
    await page.waitForTimeout(3000);
    await page.keyboard.press('Enter');
    await siteText(page, 'ahead');
    assert.equal(await page.textContent('#moment'), 'Now');
    assert.equal(await page.getAttribute('#timeline', 'max'), '2');
  },

  async 'stopping, starting, replacing and deleting show up in the site'(page) {
    await boot(page);
    await page.click('text=Stop the web server');
    await siteText(page, '502 Bad Gateway');
    await run(page, 'service lighttpd start');
    await siteText(page, HEADLINE);
    await run(page, 'echo "<h1>Hacked</h1>" > index.html');
    await siteText(page, 'Hacked');
    await page.click('text=Delete the site');
    await siteText(page, '404');
  },

  async 'witr explains why the page is running'(page) {
    await boot(page);
    await page.click('text=Why is this running?');
    await terminal(page, 'Why It Exists');
    await terminal(page, 'lighttpd (pid');
    await page.waitForFunction(() => document.querySelector('#timeline').max === '1');
    await prompt(page);
    await shot(page, 'witr');
  },

  async 'a slow command updates the site when it ends'(page) {
    await boot(page);
    await run(page, 'sleep 6; echo late > index.html');
    await siteText(page, 'late');
  },

  async 'editing the page in nano updates the site'(page) {
    await boot(page);
    await run(page, 'echo original > index.html');
    await siteText(page, 'original');
    await run(page, 'nano index.html');
    await terminal(page, 'GNU nano');
    await page.keyboard.type('EDITED BY HAND ');
    await terminal(page, 'EDITED BY HAND');
    await page.keyboard.press('Control+o');
    await terminal(page, 'Write to File');
    await page.keyboard.press('Enter');
    await terminal(page, 'Wrote');
    await page.keyboard.press('Control+x');
    await siteText(page, 'EDITED BY HAND');
    assert.equal(await page.getAttribute('#timeline', 'max'), '2');
  },

  async 'fast typing and pasting lose nothing'(page) {
    await boot(page);
    const long = 'x'.repeat(900);
    await page.locator('.xterm-helper-textarea').pressSequentially('echo 0123456789abcdefghijklmnopqrstuvwxyz > typed.html\n');
    await page.waitForFunction(() => document.querySelector('#timeline').max === '1');
    await prompt(page);
    await page.locator('.xterm-helper-textarea').evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    }, `echo ${long} > pasted.html`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#timeline').max === '2');
    await prompt(page);
    const read = async (file) => {
      for (let tries = 0; tries < 20; tries++) {
        const text = await page.evaluate(async (url) => {
          const response = await fetch(url);
          return response.ok ? response.text() : null;
        }, 'live/' + file);
        if (text) return text;
        await page.waitForTimeout(250);
      }
      return null;
    };
    assert.equal(await read('typed.html'), '0123456789abcdefghijklmnopqrstuvwxyz\n');
    assert.equal(await read('pasted.html'), long + '\n');
  },

  async 'a machine that is powered off can be rewound'(page) {
    await boot(page);
    await run(page, 'poweroff -f');
    await siteText(page, '504 Gateway Timeout');
    await rewind(page, 0);
    await siteText(page, HEADLINE);
    await run(page, 'date +%Y-%m-%d');
    await terminal(page, new Date().toISOString().slice(0, 10));
  },

  async 'POST bodies reach a script inside the machine'(page) {
    await boot(page);
    await run(page, "printf '#!/bin/sh\\necho; cat' > echo.cgi; chmod +x echo.cgi");
    await page.waitForFunction(() => document.querySelector('#timeline').max === '1');
    await prompt(page);
    const body = 'a=50% & \u00e9\n' + 'x'.repeat(5000);
    const reply = await page.evaluate(async (text) => {
      const response = await fetch('live/echo.cgi', { method: 'POST', body: text });
      return [response.status, await response.text()];
    }, body);
    assert.deepEqual(reply, [200, body]);
  },

  async 'a second tab is served by the first, until it closes'(page, context) {
    await boot(page, { reveal: false });
    const other = await context.newPage();
    const response = await other.goto(site + 'live/', { waitUntil: 'commit' });
    assert.equal(response.status(), 200);
    assert.match(response.headers().server, /in your browser tab/);
    await other.waitForSelector('.me:visible');
    // Each open page is a process, and the pages can see each other.
    const visitor = page.frameLocator('#frame').locator('section:visible .me', { hasText: 'another tab' });
    await visitor.waitFor();
    assert.equal((await other.goto(site + 'live/nope')).status(), 404);
    await visitor.waitFor({ state: 'detached' });
    await other.goto(site + 'live/', { waitUntil: 'commit' });
    await other.waitForSelector('.me:visible');
    await page.close();
    await other.waitForSelector('.dead:visible');
    await other.click('.dead:visible a');
    await other.waitForSelector('text=503 Service Unavailable');
  },

  async 'opening the site twice hands the job over'(page, context) {
    await boot(page, { reveal: false });
    const second = await context.newPage();
    await boot(second, { reveal: false });
    await page.waitForSelector('#taken[open]');
    await page.click('#take-back');
    await siteText(page, HEADLINE);
    await second.waitForSelector('#taken[open]');
  },

  async 'a first visit straight to live/ gets a way in'(page) {
    const response = await page.goto(site + 'live/anything');
    assert.equal(response.status(), 404);
    await page.click('text=Start the server');
    await page.waitForSelector('body[data-view=site]', { timeout: 30000 * SLOW });
  },

  async 'a link can open the witr machine, which starts on a click'(page) {
    const downloads = [];
    page.on('request', (request) => { if (/state\.zst/.test(request.url())) downloads.push(request.url()); });
    await page.goto(site + '?machine=witr');
    await page.waitForURL(site + 'witr/');
    await page.waitForFunction(() => /Downloads \d+ MB/.test(document.querySelector('#detail').textContent));
    assert.deepEqual(downloads, []);
    await shot(page, 'witr-intro');
    await page.click('#start');
    await prompt(page);
    assert.equal(downloads.length, 1);
    assert.match(downloads[0], /\/witr\/vm\//);
  },

  async 'the witr machine has something to explain'(page) {
    await page.goto(site + '?machine=witr&start');
    const ask = async (command, answer) => {
      await prompt(page);
      await page.click(`[data-run="${command}"]`);
      await terminal(page, answer);
    };
    await ask('service shop start', 'Address in use');
    await ask('witr --port 8080', '/root/old-demo');
    await ask('witr updater', 'running from a deleted binary');
    await ask('witr report.sh', '→ crond (pid');
    await ask('killall lighttpd', 'killall lighttpd');
    await ask('service shop start', 'The shop is open');
    await ask('nc -l -p 9000 &', 'nc -l -p 9000');
    await ask('witr --port 9000', '→ nc (pid');
    await ask('witr all --summary --tree', 'Processes');
    await prompt(page);
    await shot(page, 'witr-machine');
    // Back to before the shop opened: the old demo has the port again.
    await rewind(page, 0);
    await moment(page, 'Just before: service shop start');
    await ask('witr --port 8080', '/root/old-demo');
  },

  async 'the two machines link to each other, and tabserver is the default'(page) {
    for (const query of ['', '?machine=tabserver', '?machine=nonsense']) {
      await page.goto(site + query);
      await page.waitForSelector('#boot');
      assert.equal(await page.title(), 'tabserver');
    }
    await boot(page);
    await page.click('#history a:text-is("witr")');
    await page.waitForSelector('#start');
    await page.click('footer a:text-is("tabserver")');
    await page.waitForSelector('body[data-view=site]', { timeout: 30000 * SLOW });
  },

  async 'the witr page fits on a phone'(page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(site + '?machine=witr');
    await page.waitForSelector('#start');
    await shot(page, 'phone-witr-intro');
    await page.click('#start');
    await prompt(page);
    await page.click('[data-run="witr --port 8080"]');
    await terminal(page, '/root/old-demo');
    await shot(page, 'phone-witr');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  },

  async 'the front page and the bottom bar link to the source'(page, context) {
    await context.route('https://github.com/**', (route) => route.fulfill({ body: 'GitHub' }));
    await boot(page);
    for (const link of [page.frameLocator('#frame').locator('a', { hasText: 'on GitHub' }), page.locator('#history a', { hasText: 'GitHub' })]) {
      const [opened] = await Promise.all([context.waitForEvent('page'), link.click()]);
      await opened.waitForURL('https://github.com/pranshuparmar/tabserver');
      await opened.close();
    }
  },

  async 'it fits on a phone'(page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await boot(page, { reveal: false });
    await shot(page, 'phone-site');
    await page.frameLocator('#frame').locator('#reveal').click();
    await prompt(page);
    await shot(page, 'phone-split');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.equal(overflow, 0);
  },
};

let queue = Object.entries(tests).filter(([name]) => name.includes(process.env.ONLY ?? ''));
let failed = [];
async function worker() {
  for (let next; (next = queue.shift());) {
    const [name, test] = next;
    const context = await browser.newContext({ viewport: { width: 1360, height: 820 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15000 * SLOW);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const began = Date.now();
    try {
      await test(page, context);
      assert.deepEqual(errors, [], 'page errors');
      console.log(`ok    ${name} (${((Date.now() - began) / 1000).toFixed(1)}s)`);
    } catch (error) {
      failed.push(next);
      console.log(`FAIL  ${name}\n      ${error.message.split('\n').slice(0, 6).join('\n      ')}\n      ${errors.join('\n      ')}`);
      if (!page.isClosed()) console.log(await page.evaluate(() => {
        const text = (selector) => document.querySelector(selector)?.innerText.trim().replace(/\t\s*/g, ' ').replace(/\s*\n\s*/g, '\n      | ');
        return `      view ${document.body.dataset.view}, timeline "${text('#moment')}"\n      | ${text('.xterm-rows')}\n      | ${text('#requests tbody')}`;
      }).catch((e) => e.message));
      if (!page.isClosed()) await shot(page, `fail-${name.replace(/\W+/g, '-')}`);
    }
    await context.close();
  }
}
await Promise.all(Array.from({ length: Number(WORKERS) }, worker));
for (let round = 1; failed.length && round <= RETRIES; round++) {
  console.log(`\nTrying again: ${failed.length} failed`);
  queue = failed;
  failed = [];
  await worker();
}
await browser.close();
server.close();
process.exit(failed.length ? 1 : 0);
