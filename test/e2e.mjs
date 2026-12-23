// Drives the built site in Chromium. Needs dist/ and an installed Playwright.
// SHOTS=<dir> also saves screenshots.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serve } from '../scripts/serve.mjs';
import './parser.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const server = await serve(0);
const site = `http://localhost:${server.address().port}/tabserver/`;
const browser = await chromium.launch();
const HEADLINE = 'This website is running on a Linux server. The server is in this tab.';

const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
const siteText = (page, text) => page.frameLocator('#frame').locator('body', { hasText: text }).waitFor({ timeout: 15000 });
const terminal = (page, text) => page.waitForFunction(
  (t) => document.querySelector('.xterm-rows')?.textContent.replaceAll('\u00a0', ' ').includes(t), text, { timeout: 10000 });
const prompt = (page) => page.waitForSelector('#attacks button:not([disabled])', { timeout: 15000 });

async function boot(page, { reveal = true } = {}) {
  await page.goto(site);
  await page.waitForSelector('body[data-view=site]', { timeout: 30000 });
  await siteText(page, HEADLINE);
  await page.frameLocator('#frame').locator('[data-k=kernel]', { hasText: /^Linux \d/ }).waitFor({ timeout: 15000 });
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
    await run(page, 'echo one > index.html');
    await siteText(page, 'one');
    await run(page, 'echo two > index.html');
    await siteText(page, 'two');
    await rewind(page, 1);
    await siteText(page, 'one');
    await rewind(page, 2);
    await siteText(page, 'two');
    await rewind(page, 0);
    await siteText(page, HEADLINE);
  },

  async 'stopping, starting and defacing show up in the site'(page) {
    await boot(page);
    await page.click('text=Stop the web server');
    await siteText(page, '502 Bad Gateway');
    await run(page, 'service lighttpd start');
    await siteText(page, HEADLINE);
    await page.click('text=Deface it');
    await siteText(page, 'Hacked');
    await page.click('text=Delete the site');
    await siteText(page, '404');
  },

  async 'editing the page in nano updates the site'(page) {
    await boot(page);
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
    assert.equal(await page.getAttribute('#timeline', 'max'), '1');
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

  async 'the guestbook stores awkward text safely'(page) {
    await boot(page, { reveal: false });
    await shot(page, 'site');
    const frame = page.frameLocator('#frame');
    await frame.locator('text=Sign the guestbook').click();
    await frame.locator('[name=name]').fill("Robert'); drop table entries;--");
    await frame.locator('[name=message]').fill('<b>50% & é 100+1</b>');
    await frame.locator('button').click();
    const entry = frame.locator('.entries li').first();
    await entry.waitFor({ timeout: 15000 });
    assert.equal(await entry.locator('b').textContent(), "Robert'); drop table entries;--");
    assert.equal(await entry.textContent(), "Robert'); drop table entries;--<b>50% & é 100+1</b>");
    await shot(page, 'guestbook');
  },

  async 'a second tab is served by the first, until it closes'(page, context) {
    await boot(page, { reveal: false });
    const other = await context.newPage();
    const response = await other.goto(site + 'live/');
    assert.equal(response.status(), 200);
    assert.match(response.headers().server, /in your browser tab/);
    await other.waitForSelector('#elsewhere:visible');
    assert.equal((await other.goto(site + 'live/nope')).status(), 404);
    await page.close();
    assert.equal((await other.goto(site + 'live/')).status(), 503);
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
    await page.waitForSelector('body[data-view=site]', { timeout: 30000 });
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

let failed = 0;
const queue = Object.entries(tests).filter(([name]) => name.includes(process.env.ONLY ?? ''));
async function worker() {
  for (let next; (next = queue.shift());) {
    const [name, test] = next;
    const context = await browser.newContext({ viewport: { width: 1360, height: 820 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const began = Date.now();
    try {
      await test(page, context);
      assert.deepEqual(errors, [], 'page errors');
      console.log(`ok    ${name} (${((Date.now() - began) / 1000).toFixed(1)}s)`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL  ${name}\n      ${error.message.split('\n').slice(0, 6).join('\n      ')}\n      ${errors.join('\n      ')}`);
      if (!page.isClosed()) await shot(page, `fail-${name.replace(/\W+/g, '-')}`);
    }
    await context.close();
  }
}
await Promise.all([worker(), worker(), worker()]);
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
