import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Replay a paginated conversation across midnight without changing any stored messages.
const url = process.env.TEST_URL || 'http://127.0.0.1:8080';
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 660 }, timezoneId: 'UTC' });
  page.setDefaultTimeout(5000);
  const transfers = [];
  const pages = [];
  const rows = Array.from({ length: 60 }, (_, i) => ({
    id: i + 1,
    user: 'Ada',
    time: Date.UTC(2026, 0, 1, 23, 30 + i) / 1000,
    body: 'Message ' + (i + 1),
  }));
  rows[11].file = { image: 'image/png', name: 'early.png', size: 68 };
  rows[11].body = '';
  rows[59].file = { image: null, name: 'late.txt', size: 5 };
  await page.routeWebSocket('**/_/live', (socket) => {
    socket.onMessage((data) => {
      const event = JSON.parse(data);
      if (!event.type) {
        socket.send(
          JSON.stringify({
            type: 'joined',
            room: 'Calendar',
            id: 1,
            peers: [],
            ice: [],
            token: 'test',
            maxFileBytes: 10485760,
          }),
        );
      } else if (event.type === 'history') {
        pages.push(event.before);
        socket.send(
          JSON.stringify({
            type: 'history',
            messages: event.before ? rows.slice(0, 10) : rows.slice(10),
            more: !event.before,
          }),
        );
      }
    });
  });
  await page.route('**/_/attachments/*', (route) => {
    transfers.push(route.request().url().split('/').at(-1));
    return route.fulfill({
      contentType: 'application/octet-stream',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    });
  });
  await page.goto(url);
  await page.fill('#user', 'Ada');
  await page.fill('#password', 'test');
  await page.click('#submit');
  await page.waitForSelector('#meeting');
  assert.deepEqual(pages, []);
  const toolbar = await page.locator('header').boundingBox();
  assert.equal(toolbar.x + toolbar.width / 2, page.viewportSize().width / 2);
  await page.click('#toggleChat');
  await page.waitForSelector('article[data-id="60"]');
  assert.equal(await page.locator('.date').count(), 2);
  assert.equal(await page.locator('.sender').count(), 2);
  const dates = await page.locator('.date').allTextContents();
  assert.notEqual(dates[0], dates[1]);
  await page.waitForSelector('#history:not(.scrolling)');
  assert.deepEqual(transfers, []);
  await page.locator('#history').evaluate((box) => box.scrollBy(0, -120));
  await page.waitForSelector('#history.scrolling');
  const top = (await page.locator('#history').boundingBox()).y;
  const date = page.locator('.date').last();
  assert(Math.abs((await date.boundingBox()).y - top) < 12);
  await page.waitForSelector('#history:not(.scrolling)');
  assert((await date.boundingBox()).y < top);
  assert.deepEqual(transfers, []);
  await page.locator('#history').evaluate((box) => (box.scrollTop = 0));
  await page.waitForFunction(() => document.querySelector('.picture').naturalWidth === 1);
  assert.deepEqual(transfers, ['12']);
  await page.locator('.open-picture').press('Enter');
  await page.waitForFunction(() => document.querySelector('#imageViewer[open] img')?.naturalWidth === 1);
  await page.click('#imageViewer img');
  assert(await page.isHidden('#imageViewer'));
  assert.deepEqual(transfers, ['12']);
  await page.click('#older');
  await page.waitForSelector('article[data-id="1"]');
  assert.deepEqual(pages, [undefined, 11]);
  assert.equal(await page.locator('.date').count(), 2);
  assert.equal(await page.locator('.sender').count(), 2);
  assert.equal(await page.locator('article').count(), 60);
  assert.deepEqual(transfers, ['12']);
  await page.locator('#resizeChat').focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  const before = await page.locator('#people .avatar').boundingBox();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowLeft');
  const menu = await page.locator('header').boundingBox();
  const chat = await page.locator('#chat').boundingBox();
  assert.deepEqual(menu, toolbar);
  assert(chat.x > menu.x + menu.width && chat.x - menu.x - menu.width <= 9);
  const after = await page.locator('#people .avatar').boundingBox();
  assert(after.x < before.x);
  assert(Math.abs(after.x + after.width / 2 - chat.x / 2) < 1);
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await page.locator('#chat').boundingBox(), chat);
  console.log('Deferred history, lazy transfers, sticky dates, grouped senders and resize limit passed');
} finally {
  await browser.close();
}
