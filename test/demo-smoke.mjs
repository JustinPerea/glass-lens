// Opens the demo in headless Chrome: it renders, the card drags on its spring, Save PNG works,
// a picked image file replaces the background, and a video source (recorded in the page) plays.
//   npm run check:demo           (SHOT=path.png also saves a screenshot of the stage)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
function browserTools() {
  const helper = join(homedir(), '.claude/scripts/lib/agent-chrome.js');
  if (existsSync(helper)) { const { chromePath, loadPuppeteer, closeBrowser } = require(helper); return { executablePath: chromePath(), puppeteer: loadPuppeteer(), close: closeBrowser }; }
  if (!process.env.CHROME_PATH) throw new Error('Set CHROME_PATH to an installed Chrome, and install puppeteer-core.');
  return { executablePath: process.env.CHROME_PATH, puppeteer: require('puppeteer-core'), close: b => b.close() };
}
const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/serve.mjs', import.meta.url)), '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
const base = await new Promise((res, rej) => { child.stdout.on('data', d => { const m = /listening (\S+)/.exec(String(d)); if (m) res(m[1]); }); setTimeout(() => rej(new Error('no server')), 5000); });
const { executablePath, puppeteer, close } = browserTools();
const browser = await puppeteer.launch({ headless: true, executablePath });
const tmp = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'glass-demo-'));
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ' (' + extra + ')' : ''}`); if (!ok) failed++; };
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 900, deviceScaleFactor: 2 });
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.setRequestInterception(true);
  page.on('request', r => r.url().startsWith(base) || /^(data|blob):/.test(r.url()) ? r.continue() : r.abort());
  await page.goto(`${base}/demo/`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.demo && window.demo.glass.info.source, { timeout: 10000 });
  const sig = () => page.evaluate(() => { const c = document.getElementById('glass'), g = c.getContext('webgl2'); window.demo.glass.render(); const px = new Uint8Array(4 * 64); g.readPixels(c.width >> 1, c.height >> 1, 64, 1, g.RGBA, g.UNSIGNED_BYTE, px); return Array.from(px).join(); });
  const info = await page.evaluate(() => window.demo.glass.info);
  check('demo renders a live canvas source', info.live && info.canvas[0] > 0, `canvas ${info.canvas.join('×')}`);
  const a = await sig(); await new Promise(r => setTimeout(r, 600)); const b = await sig();
  check('the background moves', a !== b);

  const box = await page.evaluate(() => { const r = document.getElementById('glass').getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; });
  const waitForCard = () => page.waitForFunction(() => {
    const { x, y } = window.demo.card;
    return x.rest() && y.rest();
  }, { timeout: 30000 });
  const c0 = await page.evaluate(() => [window.demo.card.x.x, window.demo.card.y.x]);
  await page.mouse.move(box.x + c0[0], box.y + c0[1]); await page.mouse.down();
  await page.mouse.move(box.x + c0[0] - 150, box.y + c0[1] + 60, { steps: 8 }); await page.mouse.up();
  await waitForCard();
  const c1 = await page.evaluate(() => [window.demo.card.x.x, window.demo.card.y.x]);
  check('dragging moves the card on its spring', Math.abs(c1[0] - (c0[0] - 150)) < 2 && Math.abs(c1[1] - (c0[1] + 60)) < 2, `${c0.map(Math.round)} -> ${c1.map(Math.round)}`);

  if (process.env.SHOT) { await page.screenshot({ path: process.env.SHOT, clip: { x: box.x, y: box.y, width: box.w, height: box.h } }); console.log('screenshot ' + process.env.SHOT); }

  const png = await page.evaluate(async () => { const b = await window.demo.glass.toBlob(); const u = new Uint8Array(await b.arrayBuffer()); return { type: b.type, size: b.size, sig: Array.from(u.slice(0, 4)) }; });
  check('Save PNG (toBlob) gives a PNG', png.type === 'image/png' && png.sig.join() === '137,80,78,71', `${png.size} bytes`);

  // The stage can become too narrow for the capsule while the animation is running.
  await page.setViewport({ width: 152, height: 700, deviceScaleFactor: 2 });
  await page.waitForFunction(() => window.demo.glass.info.width === 120);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check('a 152 px viewport keeps the moving stage valid', !errors.length, errors.join(' | '));
  await page.setViewport({ width: 320, height: 700, deviceScaleFactor: 2 });
  const narrow = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { glass, card } = window.demo;
    const r = glass.canvas.getBoundingClientRect();
    const inside = (s, limit) => [s.x, s.t].every(v => v > 0 && v < limit);
    return { reachable: inside(card.x, r.width) && inside(card.y, r.height),
      x: r.left + card.x.x, y: r.top + card.y.x, target: card.x.t };
  });
  check('the card and its target stay reachable after shrinking the stage', narrow.reachable);
  if (narrow.reachable) {
    await page.mouse.move(narrow.x, narrow.y); await page.mouse.down();
    const dx = narrow.target > 144 ? -30 : 30;
    await page.mouse.move(narrow.x + dx, narrow.y); await page.mouse.up();
    await waitForCard();
    const x = await page.evaluate(() => window.demo.card.x.x);
    check('the card still moves after widening', Math.abs(x - narrow.target - dx) < 2, `${narrow.target} -> ${x}`);
  }

  // A picked image file.
  const dataUrl = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 400; c.height = 300; const x = c.getContext('2d'); x.fillStyle = '#123456'; x.fillRect(0, 0, 400, 300); x.fillStyle = '#fedcba'; x.fillRect(100, 50, 200, 200); return c.toDataURL('image/png'); });
  const file = join(tmp, 'pick.png'); writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
  const input = await page.$('#file'); await input.uploadFile(file);
  await page.waitForFunction(() => { const s = window.demo.glass.info.source; return s && s[0] === 400; }, { timeout: 5000 });
  const i2 = await page.evaluate(() => window.demo.glass.info);
  check('a picked image becomes the source', !i2.live && i2.source.join() === '400,300');

  async function toggleMotion(reduce) {
    await page.evaluate(() => {
      window.motionChanged = new Promise(resolve => {
        matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change',
          () => requestAnimationFrame(() => resolve()), { once: true });
      });
    });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }]);
    await page.evaluate(() => window.motionChanged);
    return page.evaluate(() => window.demo.glass.info);
  }
  const still = await toggleMotion(true), restored = await toggleMotion(false);
  check('motion changes keep the picked image', [still, restored].every(i => !i.live && i.source?.join() === '400,300'));

  // A video source: recorded in the page from a moving canvas, then played.
  const vid = await page.evaluate(async () => {
    if (!window.MediaRecorder) return { skipped: 'no MediaRecorder' };
    const c = document.createElement('canvas'); c.width = 320; c.height = 240; const x = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' }); const parts = [];
    rec.ondataavailable = e => parts.push(e.data);
    let f = 0; const id = setInterval(() => { x.fillStyle = `hsl(${f * 12},70%,50%)`; x.fillRect(0, 0, 320, 240); x.fillStyle = '#fff'; x.fillRect((f * 9) % 320, 80, 40, 80); f++; }, 33);
    rec.start(); await new Promise(r => setTimeout(r, 1500)); rec.stop(); clearInterval(id);
    await new Promise(r => { rec.onstop = r; });
    const files = new DataTransfer();
    files.items.add(new File(parts, 'pick.webm', { type: 'video/webm' }));
    const input = document.getElementById('file');
    input.files = files.files;
    input.dispatchEvent(new Event('change'));
  });
  if (vid?.skipped) console.log('skip video: ' + vid.skipped);
  else {
    await page.waitForFunction(() => window.demo.glass.info.source?.[0] === 320, { timeout: 5000 });
    const changes = async () => {
      const first = await sig();
      await new Promise(resolve => setTimeout(resolve, 350));
      return first !== await sig();
    };
    check('a playing video source updates the frame', await changes());
    const paused = await toggleMotion(true);
    const held = !(await changes());
    const resumed = await toggleMotion(false);
    check('motion changes keep the picked video', [paused, resumed].every(i => i.live && i.source?.join() === '320,240'));
    check('reduced motion pauses the video and turning it off resumes playback', held && await changes());
  }
  // The README's quick start: an <img> still loading is awaited; then an OffscreenCanvas source.
  const qs = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const c = document.createElement('canvas'); c.style.cssText = 'width:600px;height:400px;position:fixed;left:0;top:0;opacity:0'; document.body.appendChild(c);
    const glass = createGlass(c);
    const d = document.createElement('canvas'); d.width = 640; d.height = 480; const x = d.getContext('2d'); x.fillStyle = '#204060'; x.fillRect(0, 0, 640, 480);
    const img = new Image(); img.src = d.toDataURL('image/png');
    const completeBefore = img.complete && img.naturalWidth > 0;
    await glass.setSource(img);
    glass.setShapes([{ kind: 'rect', x: 300, y: 200, w: 320, h: 200, r: 34 }, { kind: 'capsule', x: 300, y: 360, w: 220, h: 58 }, { kind: 'circle', x: 460, y: 360, w: 58 }]);
    glass.setMaterial('apple');
    const drew = glass.render(), imgSrc = glass.info.source.join();
    const off = new OffscreenCanvas(300, 200); const ox = off.getContext('2d'); ox.fillStyle = '#e8593c'; ox.fillRect(0, 0, 300, 200);
    await glass.setSource(off); const offDrew = glass.render(), offSrc = glass.info.source.join();
    glass.destroy(); c.remove();
    return { completeBefore, drew, imgSrc, offDrew, offSrc };
  });
  check('quick start: a loading <img> is awaited and drawn', !qs.completeBefore && qs.drew && qs.imgSrc === '640,480');
  check('an OffscreenCanvas source draws', qs.offDrew && qs.offSrc === '300,200');
  for (const iframe of [false, true]) {
    const images = await page.evaluate(async iframe => {
      const { createGlass } = await import('/src/index.js');
      const g = createGlass(document.createElement('canvas'), { width: 64, height: 32 });
      const frame = iframe && document.body.appendChild(document.createElement('iframe'));
      const ImageType = frame ? frame.contentWindow.Image : Image;
      const src = document.createElement('canvas');
      src.width = 96; src.height = iframe ? 49 : 48;
      const img = new ImageType();
      img.src = URL.createObjectURL(await new Promise(resolve => src.toBlob(resolve)));
      const loading = !img.complete;
      await g.setSource(img, { live: true });
      const ready = img.naturalWidth === 96 && g.info.live && g.render() && g.info.source?.join() === [src.width, src.height].join();
      URL.revokeObjectURL(img.src);
      const broken = new ImageType();
      broken.src = 'data:image/png;base64,AAAA';
      const rejected = await g.setSource(broken, { live: true }).then(() => false, () => true);
      const late = new ImageType();
      late.src = '/missing-live.png';
      const pending = g.setSource(late, { live: true }).then(() => true, () => false);
      await g.setSource(null);
      const cleared = await pending && !g.info.source && !g.info.live && !g.render();
      g.destroy(); if (frame) frame.remove();
      return { loading, ready, rejected, cleared };
    }, iframe);
    const where = iframe ? 'iframe' : 'page';
    check(`a loading live image from the ${where} is drawable when setSource resolves`, images.loading && images.ready);
    check(`a broken live image from the ${where} rejects`, images.rejected);
    // Guard for main's handling of a clear during image loading.
    check(`clearing a pending live image from the ${where} wins`, images.cleared);
  }

  const liveImages = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const src = document.createElement('canvas');
    src.width = 80; src.height = 40;
    const ctx = src.getContext('2d');
    ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 80, 40);
    const good = new Image();
    good.src = src.toDataURL(); await good.decode();
    const g = createGlass(document.createElement('canvas'), { width: 80, height: 40, dpr: 1 });
    const gl = g.canvas.getContext('webgl2'), pixel = new Uint8Array(4);
    function drawsRed() {
      if (!g.render()) return false;
      gl.readPixels(40, 20, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return pixel[0] > 200 && pixel[1] < 40;
    }
    const loading = new Image();
    const inLoad = new Promise(resolve => { loading.onload = () => resolve(drawsRed()); });
    // Keep decode pending until the load handler has sampled the first frame.
    const decode = loading.decode.bind(loading);
    loading.decode = () => inLoad.then(decode);
    loading.src = URL.createObjectURL(await new Promise(resolve => src.toBlob(resolve)));
    const ready = g.setSource(loading, { live: true });
    const onload = await inLoad;
    await ready;
    URL.revokeObjectURL(loading.src);

    await g.setSource(null);
    const missing = new Image();
    const loaded = new Promise(resolve => {
      missing.onerror = () => { missing.onerror = null; missing.src = good.src; };
      missing.onload = resolve;
    });
    missing.src = '/missing-live.png';
    const accepted = g.setSource(missing, { live: true }).then(() => true, () => false);
    await loaded;
    const fallback = drawsRed() && await accepted;

    await g.setSource(null);
    const pending = g.setSource(good, { live: true });
    const immediate = drawsRed();
    await Promise.resolve();

    const still = new Image();
    still.src = URL.createObjectURL(new Blob(['invalid'], { type: 'image/png' }));
    const replacement = g.setSource(still);
    const during = !still.complete && drawsRed();
    const failed = await replacement.then(() => false, () => true);
    const kept = failed && drawsRed();
    URL.revokeObjectURL(still.src);
    await pending;

    await g.setSource(null);
    ctx.fillStyle = 'blue'; ctx.fillRect(0, 0, 80, 40);
    // Preload B so the browser actually switches to it before switching back.
    const a = good.src, b = new Image();
    b.src = src.toDataURL(); await b.decode();
    const switched = g.setSource(good, { live: true }).then(() => true, () => false);
    good.src = b.src;
    good.src = a;
    await good.decode();
    const restored = await switched && drawsRed();
    g.destroy();
    return { onload, fallback, immediate, during, kept, restored };
  });
  // Guards for live image behavior that already works on main.
  check('rendering a live image inside onload draws the picture', liveImages.onload);
  check('a live image draws its fallback after a 404', liveImages.fallback);
  check('a complete live image draws before awaiting setSource', liveImages.immediate);
  check('the live picture stays visible while a still image loads and after it fails', liveImages.during && liveImages.kept);
  check('switching a live image from A to B and back in one tick still draws A', liveImages.restored);

  const replacements = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const g = createGlass(document.createElement('canvas'), { width: 200, height: 100, dpr: 1, material: 'frosted' });
    const gl = g.canvas.getContext('webgl2'), pixel = new Uint8Array(4);
    function sample() {
      g.render();
      gl.readPixels(100, 50, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return { rgb: Array.from(pixel.slice(0, 3)), lum: g.info.meanLum, tone: g.info.tones[0] };
    }
    async function replaceWhite(width, color) {
      const src = document.createElement('canvas');
      src.width = width; src.height = 100;
      const ctx = src.getContext('2d');
      ctx.fillStyle = 'white'; ctx.fillRect(0, 0, width, 100);
      const white = new Image();
      white.src = src.toDataURL(); await white.decode();
      await g.setSource(white, { live: true });
      const before = sample();
      ctx.fillStyle = color; ctx.fillRect(0, 0, width, 100);
      const next = new Image(width, 100);
      next.src = URL.createObjectURL(await new Promise(resolve => src.toBlob(resolve)));
      const ready = g.setSource(next, { live: true });
      const during = !next.complete && sample();
      await Promise.all([ready, next.decode()]);
      const after = sample();
      URL.revokeObjectURL(next.src);
      return { before, during, after };
    }
    const wide = await replaceWhite(4097, 'red');
    g.setShapes([{ kind: 'circle', x: 100, y: 50, w: 48 }]);
    const gray = await replaceWhite(200, '#777');
    await new Promise(resolve => setTimeout(resolve, 550)); // brightness is sampled every 500 ms
    const later = sample();

    const broken = new Image(4097, 1);
    await new Promise(resolve => { broken.onerror = resolve; broken.src = '/missing-large.png'; });
    let failure;
    try { failure = await g.setSource(broken, { live: true }).then(() => 'resolved', () => 'rejected'); }
    catch (error) { failure = 'threw ' + error.name; }
    g.destroy();
    return { wide, gray, later, failure };
  });
  const { wide, gray, later, failure } = replacements;
  // Guards for the picture and glass tones that main preserves during loading.
  check('a 4097 px live image stays white until its replacement is ready',
    [wide.before, wide.during].every(s => s && s.rgb.every(v => v > 250)) &&
    wide.after.rgb[0] > 250 && wide.after.rgb[1] < 5 && wide.after.rgb[2] < 5,
    `RGB ${wide.during.rgb} while loading, ${wide.after.rgb} after`);
  check('a frosted circle stays light when white is replaced with gray',
    gray.during.lum > 0.99 && [gray.after, later].every(s => s.tone === 0 && s.rgb.every(v => Math.abs(v - 157) <= 2)),
    `RGB ${gray.after.rgb} on first draw, ${later.rgb} after resampling`);
  check('the first frame of a same-size replacement measures its new brightness',
    Math.abs(gray.after.lum - 0.184) < 0.01, 'brightness ' + gray.after.lum.toFixed(3));
  check('an already broken 4097 × 1 live image rejects its promise', failure === 'rejected', failure);

  // Guard for main's brightness when the same live image changes URL during a resize.
  const resized = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const g = createGlass(document.createElement('canvas'), { width: 100, height: 50, dpr: 1,
      material: 'frosted', shapes: [{ kind: 'circle', x: 50, y: 25, w: 32 }] });
    const ctx = document.createElement('canvas').getContext('2d'), image = new Image();
    ctx.canvas.width = 100; ctx.canvas.height = 50;
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 100, 50);
    image.src = ctx.canvas.toDataURL(); await image.decode();
    await g.setSource(image, { live: true });
    g.render();

    ctx.fillStyle = 'black'; ctx.fillRect(0, 0, 100, 50);
    image.src = URL.createObjectURL(await new Promise(resolve => ctx.canvas.toBlob(resolve)));
    await Promise.resolve(); // Apply the new src before the blob finishes loading.
    g.resize(110, 50);
    const drawn = !image.complete && g.render();
    const gl = g.canvas.getContext('webgl2'), pixel = new Uint8Array(4);
    gl.readPixels(50, 25, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    const result = { drawn, width: g.canvas.width, lum: g.info.meanLum, rgb: Array.from(pixel.slice(0, 3)) };
    await image.decode(); URL.revokeObjectURL(image.src);
    g.destroy();
    return result;
  });
  check('resizing while a live image changes src keeps the frosted circle white',
    resized.drawn && resized.width === 110 && resized.lum > 0.99 && resized.rgb.every(v => v > 250),
    `brightness ${resized.lum}, RGB ${resized.rgb}`);

  const snapshot = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const g = createGlass(document.createElement('canvas'), { width: 64, height: 32 });
    const src = document.createElement('canvas'), options = { live: false };
    const pending = g.setSource(src, options);
    options.live = true;
    await pending;
    const still = !g.info.live && g.render();
    g.destroy();
    return still;
  });
  // Guard for main's handling of reused options.
  check('reusing the options object cannot turn a still canvas live', snapshot);

  const circle = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const { drawFixture } = await import('/test/fixture.js');
    const image = new Image();
    image.src = drawFixture().toDataURL();
    await image.decode();
    const g = createGlass(document.createElement('canvas'), { width: 640, height: 400, dpr: 1, material: 'frosted' });
    await g.setSource(image, { live: true });
    g.setShapes([{ kind: 'circle', x: 550, y: 220, w: 48 }]);
    g.render();
    // The center lies between four pixel centers. Sample all four in WebGL coordinates.
    const gl = g.canvas.getContext('webgl2'), p = new Uint8Array(16);
    gl.readPixels(549, 179, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, p);
    const rgb = [0, 1, 2].map(i => Math.floor((p[i] + p[i + 4] + p[i + 8] + p[i + 12]) / 4));
    const tone = g.info.tones[0];
    g.destroy();
    return { tone, rgb };
  });
  // Guard for main's dark tone, allowing small differences between renderers.
  check('a frosted circle over the live fixture starts dark',
    circle.tone === 1 && [68, 74, 77].every((v, i) => Math.abs(circle.rgb[i] - v) <= 2), 'RGB ' + circle.rgb.join(', '));

  const scaled = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const g = createGlass(document.createElement('canvas'), { width: 128, height: 32 });
    const src = document.createElement('canvas');
    src.width = 5120; src.height = 128;
    const ctx = src.getContext('2d');
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, src.width, src.height);
    await g.setSource(src, { live: true });
    g.setShapes([{ kind: 'circle', x: 64, y: 16, w: 24 }]);
    const bright = g.info;
    ctx.clearRect(0, 0, src.width, src.height);
    await new Promise(resolve => setTimeout(resolve, 550)); // tone sampling interval is 500 ms
    g.render();
    const dark = g.info;

    g.setShapes([]);
    ctx.fillRect(0, 0, src.width, src.height);
    const gl = g.canvas.getContext('webgl2');
    const sample = () => {
      g.render();
      const p = new Uint8Array(4);
      gl.readPixels(g.canvas.width / 2, g.canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
      return p[0];
    };
    const before = sample();
    ctx.clearRect(2400, 0, 320, src.height);
    const after = sample();

    // At 8193 px the short side scales below half a pixel. Resizing clears the source.
    function strip(side) {
      src.width = src.height = 1;
      src[side] = 8192;
      ctx.fillStyle = 'red'; ctx.fillRect(0, 0, src.width, src.height);
      const red = sample();
      src[side] = 8193;
      return [red, sample()];
    }
    const wide = strip('width'), tall = strip('height');
    g.destroy();
    return { before, after, bright, dark, wide, tall };
  });
  check('cleared pixels disappear from a scaled live canvas', scaled.before > 200 && scaled.after < 10, `red ${scaled.before} -> ${scaled.after}`);
  check('automatic tone follows clearing a white live canvas',
    scaled.bright.meanLum > 0.99 && scaled.bright.tones[0] === 0 && scaled.dark.tones[0] === 1 && scaled.dark.meanLum < 0.01,
    `brightness ${scaled.bright.meanLum} -> ${scaled.dark.meanLum}`);
  for (const [size, [before, after]] of [['8193×1', scaled.wide], ['1×8193', scaled.tall]]) {
    check(`resizing a live canvas to ${size} clears the old frame`, before > 200 && after < 10, `red ${before} -> ${after}`);
  }

  // Hold the first srcset request open until widening the viewport selects a different image.
  const responsive = await browser.newPage();
  responsive.on('pageerror', e => errors.push(String(e)));
  await responsive.setViewport({ width: 320, height: 400, deviceScaleFactor: 1 });
  await responsive.goto(base + '/test/blank.html');
  await responsive.setRequestInterception(true);
  const first = request => request.url() === base + '/small.png';
  responsive.on('request', request => { if (!first(request)) request.continue(); });
  const requested = responsive.waitForRequest(first);
  const replacement = responsive.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const g = createGlass(document.createElement('canvas'), { width: 64, height: 32 });
    const src = document.createElement('canvas');
    src.width = 80; src.height = 40;
    const ctx = src.getContext('2d');
    ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 80, 40);
    const url = URL.createObjectURL(await new Promise(resolve => src.toBlob(resolve)));
    const invalid = URL.createObjectURL(new Blob(['invalid'], { type: 'image/png' }));
    const other = createGlass(document.createElement('canvas'), { width: 64, height: 32 });
    const img = document.body.appendChild(new Image()), bad = document.body.appendChild(new Image());
    const loaded = new Promise(resolve => { img.onload = img.onerror = resolve; });
    img.sizes = bad.sizes = '100vw';
    img.srcset = '/small.png 320w, ' + url + ' 800w';
    bad.srcset = '/small.png 320w, ' + invalid + ' 800w';
    const accepted = g.setSource(img, { live: true }).then(() => true, () => false);
    const failed = other.setSource(bad, { live: true }).then(() => false, () => bad.complete && !bad.naturalWidth);
    await loaded;
    const drawn = await accepted && g.info.live && g.render();
    const gl = g.canvas.getContext('webgl2'), pixel = new Uint8Array(4);
    gl.readPixels(32, 16, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    const rejected = await Promise.race([failed, new Promise(resolve => setTimeout(() => resolve(false), 3000))]);
    g.destroy(); other.destroy();
    URL.revokeObjectURL(url); URL.revokeObjectURL(invalid);
    return { red: drawn && pixel[0] > 200 && pixel[1] < 40, rejected };
  });
  await requested;
  await responsive.setViewport({ width: 800, height: 400, deviceScaleFactor: 1 });
  const { red, rejected } = await replacement;
  // Guard for main's rendering of a valid replacement.
  check('a live image draws its replacement when srcset changes during decode', red);
  check('a broken srcset replacement rejects once it has finished loading', rejected);
  await responsive.close();

  check('no page errors', errors.length === 0, errors.join(' | '));
} finally {
  await close(browser); child.kill(); rmSync(tmp, { recursive: true, force: true });
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('demo smoke test passed');
