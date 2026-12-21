import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Run against an isolated instance with five test accounts. No real device input.
const url = process.env.TEST_URL || 'http://127.0.0.1:8080';
const password = process.env.TEST_PASSWORD;
const maxMB = Number(process.env.MAX_FILE_MB || 10);
const maxBytes = maxMB * 1024 * 1024;
const tcpOnly = Boolean(process.env.TEST_TCP);
const testTurn = tcpOnly || Boolean(process.env.TEST_TURN);
assert(password, 'Provide TEST_PASSWORD for test1 through test5');
const browser = await chromium.launch({
  channel: 'chrome',
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--auto-select-desktop-capture-source=Entire screen',
  ],
});
const room = 'Planning ' + randomUUID().slice(0, 8);
const errors = [];
async function page() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => {
    errors.push(e);
    console.error(e);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text());
  });
  await page.addInitScript(({ tcpOnly, testTurn }) => {
    window.peers = [];
    // Capture copy actions without changing the host's clipboard.
    navigator.clipboard.writeText = async (value) => {
      window.copied = value;
    };
    window.cues = [];
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      window.cues.push(this.frequency.value);
      return start.apply(this, args);
    };
    // Expose the gains and measure the signal reaching each input.
    window.gains = [];
    const makeGain = AudioContext.prototype.createGain;
    AudioContext.prototype.createGain = function () {
      const gain = makeGain.call(this);
      const analyser = this.createAnalyser();
      gain.connect(analyser);
      window.gains.push({ gain, analyser });
      return gain;
    };
    window.audible = (index) => {
      const analyser = window.gains[index].analyser;
      const data = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(data);
      return data.some((sample) => Math.abs(sample) > 0.001);
    };
    const devices = navigator.mediaDevices;
    const capture = devices.getDisplayMedia.bind(devices);
    devices.getDisplayMedia = async (options) => {
      const stream = await capture(options);
      // Desktop capture on macOS may not supply sound. Add a test tone.
      stream.getAudioTracks().forEach((t) => {
        stream.removeTrack(t);
        t.stop();
      });
      const ctx = new AudioContext();
      const tone = ctx.createOscillator();
      const out = ctx.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      stream.addTrack(out.stream.getAudioTracks()[0]);
      return stream;
    };
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config) {
        if (tcpOnly) {
          config.iceServers = config.iceServers
            .map((s) => ({ ...s, urls: s.urls.filter((url) => url.endsWith('transport=tcp')) }))
            .filter((s) => s.urls.length);
        }
        super(config);
        window.peers.push(this);
      }
      // Simulate unreachable direct paths without changing the app's ICE policy.
      async addIceCandidate(candidate) {
        if (testTurn && candidate?.candidate && new RTCIceCandidate(candidate).type !== 'relay') return;
        return super.addIceCandidate(candidate);
      }
    };
  }, { tcpOnly, testTurn });
  await page.goto(url);
  return page;
}
async function enter(p, index, pass = password) {
  await p.fill('#room', room);
  await p.fill('#user', (process.env.TEST_PREFIX || 'test') + index);
  await p.fill('#password', pass);
  await p.click('#submit');
}
async function wake(p) {
  await p.mouse.move(72, 90);
  await p.mouse.move(76, 92);
}
async function leave(p) {
  await wake(p);
  await p.click('#leave');
  await p.waitForSelector('#confirmLeave');
  assert(await p.isVisible('#meeting'));
  await p.click('#confirmLeave');
  await p.waitForSelector('#lobby');
}
async function capture(p, name) {
  await p.waitForTimeout(300);
  if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/' + name + '.png' });
}
async function checkGrid(page, count, selector = '#people') {
  await page.waitForFunction(
    ({ count, selector }) => {
      const grid = document.querySelector(selector);
      if (grid.childElementCount !== count) return false;
      const boxes = Array.from(grid.children, (el) => el.getBoundingClientRect());
      const center = grid.getBoundingClientRect().left + grid.clientWidth / 2;
      const rows = new Map();
      for (const box of boxes) {
        if (
          !box.width ||
          !box.height ||
          Math.abs(box.width - boxes[0].width) > 1 ||
          Math.abs(box.height - boxes[0].height) > 1
        )
          return false;
        const row = rows.get(box.top) ?? [];
        if (row.length && box.left < row.at(-1).right) return false;
        row.push(box);
        rows.set(box.top, row);
      }
      return [...rows.values()].every(
        (row) => Math.abs((row[0].left + row.at(-1).right) / 2 - center) < 1,
      );
    },
    { count, selector },
  );
}

async function checkSpeaker(page, selector) {
  await page.waitForFunction((selector) => {
    const el = document.querySelector(selector + '.speaking');
    if (!el) return false;
    const svg = decodeURIComponent(el.querySelector('img').src.split(',')[1]);
    const fill = new DOMParser()
      .parseFromString(svg, 'image/svg+xml')
      .querySelector('[fill]')
      .getAttribute('fill');
    const rgb =
      'rgb(' +
      fill
        .slice(1)
        .match(/../g)
        .map((channel) => parseInt(channel, 16))
        .join(', ') +
      ')';
    const border = getComputedStyle(el, '::after');
    return (
      border.borderTopWidth === '3px' &&
      border.borderTopColor === rgb &&
      getComputedStyle(el.querySelector('.tag svg')).color === rgb
    );
  }, selector);
}
try {
  const a = await page();
  await capture(a, 'lobby');
  await a.setViewportSize({ width: 390, height: 844 });
  await capture(a, 'mobile');
  await a.setViewportSize({ width: 1280, height: 800 });
  assert(await a.locator('#preview .avatar').evaluate((el) => el.naturalWidth > 0));
  await enter(a, 1, 'bad-password');
  await a.waitForSelector('#error:text("Incorrect")');
  await enter(a, 1);
  await a.waitForSelector('#meeting');
  await checkGrid(a, 1);
  const link = url + '/' + encodeURIComponent(room);
  assert.equal(a.url(), link);
  console.log('Authentication and creation passed');
  const b = await page();
  await b.goto(link);
  assert.equal(await b.inputValue('#room'), room);
  await b.fill('#user', (process.env.TEST_PREFIX || 'test') + '2');
  await b.fill('#password', password);
  await b.click('#submit');
  await b.waitForSelector('#meeting');
  for (const page of [a, b]) {
    await page.waitForFunction(() => window.peers[0]?.connectionState === 'connected');
    const candidates = await page.evaluate(async () => {
      const { iceServers, iceTransportPolicy } = window.peers[0].getConfiguration();
      const stats = await window.peers[0].getStats();
      const transport = [...stats.values()].find(
        (s) => s.type === 'transport' && s.selectedCandidatePairId,
      );
      const pair = stats.get(transport.selectedCandidatePairId);
      return {
        policy: iceTransportPolicy,
        urls: iceServers.flatMap((server) => server.urls),
        types: [pair.localCandidateId, pair.remoteCandidateId].map((id) => stats.get(id).candidateType),
        transport: stats.get(pair.localCandidateId).relayProtocol,
      };
    });
    assert.equal(candidates.policy, 'all');
    if (!tcpOnly) {
      assert(candidates.urls.some((url) => url.startsWith('stun:')));
      assert(candidates.urls.some((url) => url.startsWith('turn:') && url.endsWith('transport=udp')));
    }
    assert(candidates.urls.some((url) => url.startsWith('turn:') && url.endsWith('transport=tcp')));
    if (testTurn) assert.deepEqual(candidates.types, ['relay', 'relay']);
    else assert(!candidates.types.includes('relay'), 'Expected a direct connection on localhost');
    if (tcpOnly) assert.equal(candidates.transport, 'tcp');
    console.log('Selected ICE candidates:', candidates.types, candidates.transport ?? '');
  }
  assert.deepEqual(await a.evaluate(() => window.cues), [523, 784]);
  assert.deepEqual(await b.evaluate(() => window.cues), []);
  assert.equal(
    await a.locator('.local .avatar').getAttribute('src'),
    await b.locator('.tile:not(.local) .avatar').getAttribute('src'),
  );
  await capture(a, 'call');
  if (process.env.TEST_WPARTY) {
    // Capture the destination without loading any third-party scripts or content.
    async function watch(p) {
      await p.context().route('https://wparty.net/**', (route) => route.fulfill({ body: 'Test' }));
      const [tab] = await Promise.all([p.waitForEvent('popup'), p.click('#party')]);
      await tab.waitForURL(/^https:\/\/wparty\.net\/s\/[a-zA-Z0-9_-]+$/, { timeout: 20000 });
      const destination = tab.url();
      await tab.close();
      return destination;
    }
    const [first, second] = await Promise.all([watch(a), watch(b)]);
    assert.equal(first, second);
    console.log('Both participants received the same Wparty link');
  }
  await wake(a);
  await a.click('#mic');
  await checkSpeaker(a, '.local');
  await checkSpeaker(b, '.tile:not(.local)');
  if (process.env.SHOTS) await b.screenshot({ path: process.env.SHOTS + '/speaker.png' });
  assert.equal(await b.locator('.local.speaking').count(), 0);
  await a.click('#camera');
  await b.waitForFunction(() => document.querySelector('.tile:not(.local) video')?.videoWidth > 0);
  await checkSpeaker(b, '.tile:not(.local)');
  await b.waitForFunction(async () =>
    Array.from((await window.peers[0].getStats()).values()).some(
      (r) => r.type === 'inbound-rtp' && r.kind === 'audio' && r.totalAudioEnergy > 0,
    ),
  );
  await b.waitForFunction(() => window.audible(0));
  await wake(b);
  await b.click('button[aria-label^="Adjust volume"]');
  await b.locator('#volume input').first().press('End');
  await b.locator('#volume input').last().press('Home');
  assert.deepEqual(await b.locator('output').allTextContents(), ['600%', '0%']);
  await b.click('#mutePerson');
  assert.deepEqual(await b.locator('output').allTextContents(), ['0%', '0%']);
  await b.waitForFunction(() => !window.audible(0));
  await b.click('#mutePerson');
  assert.deepEqual(await b.locator('output').allTextContents(), ['600%', '0%']);
  await b.keyboard.press('Escape');
  await b.waitForFunction(() => window.audible(0));
  assert.equal(await b.locator('#muteAll').count(), 0);
  assert.equal((await b.locator('#party').textContent()).trim(), '');
  await wake(a);
  await a.click('#share');
  await b.waitForFunction(() => document.querySelector('#screens video')?.videoWidth > 0);
  await wake(a);
  await a.click('#settings');
  await a.selectOption('#cameraQuality', '360');
  await a.selectOption('#screenQuality', '540');
  await a.waitForFunction(() => {
    const tracks = window.peers[0].getTransceivers().map((x) => x.sender.track);
    return tracks[1].getSettings().height <= 360 && tracks[3].getSettings().height <= 540;
  });
  await capture(a, 'settings');
  await a.keyboard.press('Escape');
  await checkGrid(b, 1, '#screens');
  assert(await b.isHidden('#people'));
  assert(await b.evaluate(() => document.querySelector('#screens').clientHeight === innerHeight));
  await b.bringToFront();
  await wake(b);
  await b.click('#screens .expand');
  await b.waitForFunction(
    () =>
      document.querySelector('#screens .focused') &&
      (document.fullscreenElement ||
        !document.fullscreenEnabled ||
        !document.querySelector('#notice').hidden),
  );
  assert(
    await b.evaluate(() => {
      const rect = document.querySelector('#screens .focused').getBoundingClientRect();
      return rect.width === innerWidth && rect.height === innerHeight;
    }),
  );
  console.log(
    'Fullscreen mode:',
    await b.evaluate(() => (document.fullscreenElement ? 'native' : 'window fallback')),
  );
  await b.click('#toggleChat');
  assert(await b.isVisible('#chat'));
  await b.click('#closeChat');
  await b.click('#screens .expand');
  await b.waitForFunction(() => !document.fullscreenElement && !document.querySelector('.focused'));
  await b.click('#showPeople');
  await checkGrid(b, 2);
  await b.waitForFunction(
    () => window.gains[0].gain.gain.value > 5.99 && window.gains[1].gain.gain.value < 0.001,
  );
  await wake(b);
  await b.click('button[aria-label^="Adjust volume"]');
  await b.locator('#volume input').first().press('Home');
  await b.locator('#volume input').last().press('End');
  await b.keyboard.press('Escape');
  await b.waitForFunction(() => window.audible(1) && window.gains[0].gain.gain.value < 0.001);
  // Voice at zero playback volume still registers. Silence the mic at its
  // source while screen audio continues, without changing the app's mute state.
  await b.waitForSelector('.tile:not(.local).speaking');
  await a.evaluate(() => (window.peers[0].getTransceivers()[0].sender.track.enabled = false));
  for (const p of [a, b]) await p.waitForSelector('.speaking', { state: 'detached' });
  await b.waitForTimeout(500);
  assert.equal(await b.locator('.speaking').count(), 0);
  assert(await b.evaluate(() => window.audible(1)));
  await a.evaluate(() => (window.peers[0].getTransceivers()[0].sender.track.enabled = true));
  await b.waitForSelector('.tile:not(.local).speaking');
  await wake(a);
  await a.click('#mic');
  for (const p of [a, b]) await p.waitForSelector('.speaking', { state: 'detached' });
  console.log('Local and remote speaker indicators, silence, screen audio isolation and mute passed');
  await wake(a);
  await a.click('#share');
  await b.waitForSelector('#screens', { state: 'hidden' });
  await a.click('#camera');
  console.log('WebRTC audio, camera, screen and volume passed');
  await a.click('#toggleChat');
  await a.fill('textarea', 'Tomorrow at 10?');
  await a.press('textarea', 'Enter');
  await wake(b);
  await b.click('#toggleChat');
  await b.waitForSelector('article p:text("Tomorrow at 10?")');
  assert.deepEqual(await b.evaluate(() => window.cues), [988]);
  assert.equal(await a.evaluate(() => window.cues.includes(988)), false);
  await a.fill(
    'textarea',
    'See https://example.org/doc. Use `npm run build`\n```ts\nconst hello = "<b>hello</b>";\n  console.log(hello);\n```',
  );
  await a.press('textarea', 'Enter');
  await b.waitForSelector('.copy-code');
  assert.equal(await b.locator('article a').getAttribute('href'), 'https://example.org/doc');
  assert.equal(await b.locator('article b').count(), 0);
  await b.click('.copy-code');
  assert.equal(
    await b.evaluate(() => window.copied),
    'const hello = "<b>hello</b>";\n  console.log(hello);',
  );
  await b.click('.snippet');
  assert.equal(await b.evaluate(() => window.copied), 'npm run build');
  assert.equal(await b.locator('textarea').getAttribute('placeholder'), null);
  await b.fill('textarea', 'Yes!');
  await b.press('textarea', 'ArrowLeft');
  await b.click('#emoji');
  await capture(b, 'emoji');
  await b.keyboard.press('Escape');
  assert(await b.isHidden('#emojis'));
  assert(await b.isVisible('#chat'));
  await b.click('#emoji');
  await b.click('#emojis button:text("😀")');
  assert.equal(await b.inputValue('textarea'), 'Yes😀!');
  await b.press('textarea', 'Enter');
  await a.waitForSelector('article:not(.mine) p:text("Yes😀!")');
  await b.waitForSelector('article.mine p:text("Yes😀!")');
  for (const p of [a, b]) {
    assert(await p.evaluate(() => {
      const mine = document.querySelector('article.mine').getBoundingClientRect();
      const other = document.querySelector('article:not(.mine)').getBoundingClientRect();
      return mine.left > other.left && mine.right > other.right;
    }));
  }
  const [chooser] = await Promise.all([b.waitForEvent('filechooser'), b.click('#attach')]);
  const file = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Room notes') };
  await chooser.setFiles(file);
  await b.fill('textarea', 'Notes');
  await b.click('#send');
  const [download, request] = await Promise.all([
    a.waitForEvent('download'),
    a.waitForRequest('**/_/attachments/*'),
    a.click('article .download'),
  ]);
  const headers = { authorization: await request.headerValue('authorization') };
  assert.equal((await a.request.get(request.url())).status(), 401);
  const postFile = (bytes) => a.request.post(url + '/_/attachments', {
    headers,
    multipart: { file: { ...file, buffer: Buffer.alloc(bytes) } },
  });
  assert.equal((await postFile(maxBytes + 1)).status(), 413);
  assert.equal(download.suggestedFilename(), file.name);
  assert.deepEqual(await readFile(await download.path()), file.buffer);
  await b.setInputFiles('#file', { ...file, buffer: Buffer.alloc(maxBytes + 1) });
  await b.waitForSelector('#notice:text("' + maxMB + ' MB")');
  assert(await b.isHidden('#pending'));
  await b.focus('textarea');
  await b.evaluate(async () => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#4287ed';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = '32px sans-serif';
    ctx.fillStyle = 'white';
    ctx.fillText('Hello!', 105, 85);
    const png = await new Promise((resolve) => canvas.toBlob(resolve));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([png], 'image.png', { type: 'image/png' }));
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
  });
  await b.waitForSelector('#pending img');
  await b.press('textarea', 'Enter');
  for (const p of [a, b]) {
    await p.waitForFunction(() => document.querySelector('article .picture')?.naturalWidth === 300);
  }
  for (const p of [a, b]) {
    assert.equal(await p.locator('.sender').count(), 2);
    assert.equal(await p.locator('article .body time').count(), 4);
    assert.equal(await p.locator('article:has(.picture) .body, article:has(.picture) .download').count(), 0);
    assert.equal(await p.locator('.open-picture time').count(), 1);
    assert(await p.evaluate(() => {
      const badge = document.querySelector('.open-picture time').getBoundingClientRect();
      const image = document.querySelector('.picture').getBoundingClientRect();
      return badge.right <= image.right && badge.left >= image.left && badge.bottom <= image.bottom;
    }));
  }
  console.log('Emoji, message alignment, file download, size limit and pasted image passed');
  const start = await b.locator('#resizeChat').boundingBox();
  await b.mouse.move(start.x + 8, start.y + 25);
  await b.mouse.down();
  await b.mouse.move(start.x - 72, start.y + 25);
  await b.mouse.up();
  assert.equal((await b.locator('#chat').boundingBox()).width, 484);
  assert(await b.evaluate(() => {
    const chat = document.querySelector('#chat').getBoundingClientRect();
    const menu = document.querySelector('header').getBoundingClientRect();
    const stage = document.querySelector('#stage').getBoundingClientRect();
    return chat.top === 0 && chat.bottom === innerHeight && chat.left >= menu.right && stage.right === chat.left;
  }));
  await capture(b, 'chat');
  await b.click('.picture');
  await b.waitForFunction(() => document.querySelector('#imageViewer[open] img')?.naturalWidth === 300);
  const large = await b.locator('#imageViewer img').boundingBox();
  assert(Math.abs(large.x + large.width / 2 - b.viewportSize().width / 2) < 1);
  assert(Math.abs(large.y + large.height / 2 - b.viewportSize().height / 2) < 1);
  await capture(b, 'image');
  await b.keyboard.press('Escape');
  await b.waitForSelector('#imageViewer', { state: 'hidden' });
  assert(await b.isVisible('#chat'));
  await wake(a);
  await a.click('#leave');
  const confirm = await a.locator('#confirmLeave').boundingBox();
  const phone = await a.locator('#leave').boundingBox();
  assert(Math.abs(confirm.x + confirm.width / 2 - phone.x - phone.width / 2) < 1);
  assert(confirm.y > phone.y + phone.height);
  await capture(a, 'confirm');
  await a.keyboard.press('Escape');
  assert(await a.isHidden('#confirmLeave'));
  assert(await a.isVisible('#meeting'));
  console.log('Fullscreen, live resolutions, chat resize, code copy and leave cancellation passed');
  await leave(a);
  await b.waitForFunction(() => window.cues.includes(440));
  assert.deepEqual(await b.evaluate(() => window.cues), [988, 988, 659, 440]);
  assert.equal((await a.request.get(request.url(), { headers })).status(), 401);
  await leave(b);
  await a.reload();
  await a.waitForSelector('#shortcuts a');
  assert.equal(await a.locator('#shortcuts a').innerText(), room);
  await capture(a, 'recent');
  await a.click('#shortcuts a');
  assert.equal(a.url(), link);
  assert.equal(await a.inputValue('#password'), '');
  await a.fill('#password', password);
  await a.click('#submit');
  await a.click('#toggleChat');
  await a.waitForSelector('article p:text("Tomorrow at 10?")');
  assert.deepEqual(await a.evaluate(() => window.cues), []);
  await a.waitForSelector('article.mine p:text("Tomorrow at 10?")');
  await a.waitForFunction(() => document.querySelector('article:not(.mine) .picture')?.naturalWidth === 300);
  console.log('Persistent chat, avatars, recent links and notification sounds passed');
  await a.click('#settings');
  await a.uncheck('#sounds');
  await a.keyboard.press('Escape');
  const c = await page(),
    d = await page(),
    e = await page();
  for (const [i, p] of [b, c, d].entries()) {
    await enter(p, i + 2);
    await p.waitForSelector('#meeting');
    await checkGrid(a, i + 2);
    if (i === 1) await capture(a, 'three');
  }
  await capture(a, 'four');
  assert.deepEqual(await a.evaluate(() => window.cues), []);
  await c.setViewportSize({ width: 390, height: 844 });
  await checkGrid(c, 4);
  await capture(c, 'four-mobile');
  await wake(c);
  await c.click('#toggleChat');
  await c.waitForFunction(() => document.querySelector('.picture')?.naturalWidth === 300);
  await capture(c, 'chat-mobile');
  await c.click('.picture');
  await capture(c, 'image-mobile');
  await c.click('#imageViewer button');
  assert(await c.isHidden('#imageViewer'));
  assert(await c.evaluate(() => {
    const history = document.querySelector('#history');
    return document.querySelector('#chat').getBoundingClientRect().top >= document.querySelector('header').getBoundingClientRect().bottom && history.scrollWidth <= history.clientWidth && history.scrollTop + history.clientHeight >= history.scrollHeight - 1;
  }));
  await c.click('#closeChat');
  assert(await c.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await enter(e, 5);
  await e.waitForSelector('#meeting');
  for (const p of [a, b, c, d, e]) {
    await p.waitForFunction(
      () => window.peers.filter((x) => x.connectionState === 'connected').length === 4,
    );
    await checkGrid(p, 5);
  }
  await capture(a, 'five-chat');
  await wake(c);
  await capture(c, 'five-mobile');
  await wake(a);
  await a.click('#toggleChat');
  await checkGrid(a, 5);
  await capture(a, 'five');
  await wake(a);
  await a.waitForFunction(() => getComputedStyle(document.querySelector('header')).opacity === '0');
  await capture(a, 'idle');
  await wake(b);
  await b.click('#mic');
  await checkSpeaker(a, '.tile:not(.local)');
  if (process.env.SHOTS) await a.screenshot({ path: process.env.SHOTS + '/five-speaker.png' });
  await wake(b);
  await b.click('#mic');
  await b.click('#share');
  await c.waitForSelector('#screens video');
  await wake(c);
  await c.click('#showPeople');
  await checkGrid(c, 5);
  await checkGrid(c, 1, '#screens');
  for (const width of [320, 390]) {
    await c.setViewportSize({ width, height: 844 });
    assert(await c.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('header button:not([hidden])'));
      const center = innerHeight / 2;
      const settings = document.querySelector('#settings').getBoundingClientRect();
      return buttons.every((button) => {
        const rect = button.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth && rect.bottom < center &&
          rect.top + rect.height / 2 === settings.top + settings.height / 2;
      });
    }));
  }
  await capture(c, 'five-sharing');
  await b.click('#share');
  await c.waitForSelector('#screens', { state: 'hidden' });
  await leave(e);
  await checkGrid(a, 4);
  await e.click('#shortcuts button');
  await e.fill('#room', '');
  await e.fill('#password', password);
  await e.click('#submit');
  await e.waitForSelector('#meeting');
  assert.match(new URL(e.url()).pathname, /^\/[a-f0-9]{4}(-[a-f0-9]{4}){2}$/);
  const automatic = e.url();
  await wake(e);
  await e.click('#toggleChat');
  await e.setInputFiles('#file', { ...file, buffer: Buffer.alloc(maxBytes) });
  const [upload] = await Promise.all([e.waitForResponse('**/_/attachments'), e.click('#send')]);
  assert.equal(upload.status(), 201);
  const authorization = await upload.request().headerValue('authorization');
  assert.equal((await e.request.get(request.url(), { headers: { authorization } })).status(), 404);
  console.log('Exact upload limit, room isolation and attachment session expiry passed');
  await e.reload();
  await e.waitForSelector('#recent');
  assert.equal(e.url(), automatic);
  assert.equal(await e.inputValue('#room'), new URL(automatic).pathname.slice(1));
  assert.equal(await e.locator('#shortcuts a').count(), 1);
  await e.fill('#user', 'another');
  assert.equal(await e.locator('#shortcuts a').count(), 0);
  await e.reload();
  await e.click('#shortcuts button');
  assert.equal(await e.locator('#shortcuts a').count(), 0);
  await e.goto(url + '/?room=' + encodeURIComponent('Design / QA #1'));
  await e.waitForFunction(() => location.search === '');
  assert.equal(e.url(), url + '/Design%20%2F%20QA%20%231');
  await e.reload();
  await e.waitForFunction(() => document.querySelector('#room').value === 'Design / QA #1');
  console.log('Automatic names, direct reload, and legacy links passed');
  assert.deepEqual(errors, []);
  console.log('Five-person mesh, centered grids and Blobatar speaker colors passed');
} finally {
  await browser.close();
}
