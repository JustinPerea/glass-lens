// Mounts <GlassCanvas> in headless Chrome under React 18 StrictMode (which mounts, unmounts and
// mounts again on one canvas), then checks it draws, takes new props, and hands out the instance.
//   npm run check:react        (installs react@18.3.1 and react-dom@18.3.1 into a temp directory)
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
const tmp = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'glass-react-'));
writeFileSync(join(tmp, 'package.json'), '{"private":true}');
execFileSync('npm', ['install', '--no-audit', '--no-fund', 'react@18.3.1', 'react-dom@18.3.1'], { cwd: tmp, stdio: 'ignore' });
const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/serve.mjs', import.meta.url)), '--port', '0', '--mount', `/vendor=${join(tmp, 'node_modules')}`], { stdio: ['ignore', 'pipe', 'inherit'] });
const base = await new Promise((res, rej) => { child.stdout.on('data', d => { const m = /listening (\S+)/.exec(String(d)); if (m) res(m[1]); }); setTimeout(() => rej(new Error('no server')), 5000); });
const { executablePath, puppeteer, close } = browserTools();
const browser = await puppeteer.launch({ headless: true, executablePath });
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ' (' + extra + ')' : ''}`); if (!ok) failed++; };
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 900, height: 700, deviceScaleFactor: 2 });
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if ((m.type() === 'error' || m.type() === 'warn') && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('response', res => { if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) errors.push(`${res.status()} ${res.url()}`); });
  await page.goto(`${base}/test/react.html`, { waitUntil: 'load' });
  const r = await page.evaluate(async () => {
    const { GlassCanvas } = await import('/src/react.js');
    const { drawFixture } = await import('/test/fixture.js');
    const { createElement: h, StrictMode, createRef } = window.React;
    const src = drawFixture(800, 500), ref = createRef(), errs = [];
    const shapes1 = [{ kind: 'rect', x: 300, y: 200, w: 260, h: 160, r: 30 }];
    const root = window.ReactDOM.createRoot(document.getElementById('root'));
    const draw = (shapes, material, source = src, dpr) => root.render(h(StrictMode, null, h(GlassCanvas, { ref, source, dpr, shapes, material, style: { width: 600, height: 400, display: 'block' }, onError: e => errs.push(String(e)) })));
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const sig = () => { const g = ref.current; g.render(); const c = g.canvas, gl = c.getContext('webgl2'); const p = new Uint8Array(4 * 400); gl.readPixels(300, c.height - 400, 400, 1, gl.RGBA, gl.UNSIGNED_BYTE, p); return Array.from(p).join(); };
    draw(shapes1, 'apple'); await wait(300);
    const canvases = document.querySelectorAll('canvas').length;
    const info1 = ref.current && ref.current.info;
    const s1 = sig();
    draw([{ kind: 'circle', x: 200, y: 200, w: 120 }], 'prism'); await wait(200);
    const s2 = sig(), mat = ref.current.getMaterial().dispersion;
    const blob = await ref.current.toBlob();
    const old = ref.current;
    draw(shapes1, 'apple', drawFixture(320, 240), 1);
    await wait(300);
    const updated = old.info.destroyed && ref.current.info.dpr === 1 &&
      ref.current.info.source?.join() === '320,240' && ref.current.render();
    root.unmount(); await wait(50);
    return { canvases, info1, changed: s1 !== s2, mat, png: blob.type, updated, errs, after: ref.current };
  });
  const still = await page.evaluateHandle(async () => {
    const { GlassCanvas } = await import('/src/react.js');
    const root = ReactDOM.createRoot(document.getElementById('root'));
    const source = document.createElement('canvas'), ctx = source.getContext('2d');
    ctx.fillStyle = 'red'; ctx.fillRect(0, 0, source.width, source.height);
    const ref = React.createRef();
    async function show(props) {
      ReactDOM.flushSync(() => root.render(React.createElement(React.StrictMode, null,
        React.createElement(GlassCanvas, { ref, source, ...props }))));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const c = ref.current.canvas;
      return [c.clientWidth, c.clientHeight, c.width, c.height].join();
    }
    return { show, ref, unmount: () => root.unmount() };
  });
  // Inspect the displayed frame. Calling render() here would conceal a cleared canvas.
  async function stillRed() {
    const shot = await page.screenshot({ clip: { x: 20, y: 20, width: 2, height: 2 }, encoding: 'base64' });
    return page.evaluate(async png => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + png; await img.decode();
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(img, 0, 0);
      const [red, green] = ctx.getImageData(0, 0, 1, 1).data;
      return red > 200 && green < 40;
    }, shot);
  }
  const show = (width, key) => still.evaluate((s, props) => s.show(props),
    { key, width, height: width / 2, dpr: 2, style: { maxWidth: 180 } });
  const first = await show(100), second = await show(160);
  check('an unsized canvas keeps its starting size after an attribute change at DPR 2',
    first === '100,50,200,100' && second === first, first + ' -> ' + second);
  check('the still image remains visible after an attribute update', await stillRed());
  const capped = await show(320, 'capped'), sameBox = await show(300, 'capped');
  check('max-width limits the layout and drawing buffer', capped === '180,90,360,180', capped);
  check('an attribute change redraws even when max-width keeps the box fixed', sameBox === capped && await stillRed(), sameBox);
  const widthOnly = await still.evaluate(async s => {
    const props = { key: 'width', height: 60, dpr: 2, style: { maxWidth: 180, width: 'auto' } };
    await s.show({ ...props, width: 120 });
    return s.show({ ...props, width: 160 });
  });
  check('changing only the width attribute keeps the starting size and still image',
    widthOnly === '120,60,240,120' && await stillRed(), widthOnly);

  const cssSizes = await still.evaluate(async ({ show }) => {
    await show({ key: 'css', dpr: 2, style: { maxWidth: 310, maxHeight: 155 } });
    const style = { width: 120, height: 80 };
    const before = await show({ key: 'css', dpr: 2, style });
    const after = await show({ key: 'css', dpr: 1, style });
    return [before, after];
  });
  check('changing DPR preserves the CSS size supplied after mount',
    cssSizes[0] === '120,80,240,160' && cssSizes[1] === '120,80,120,80', cssSizes.join(' -> '));

  const newSize = await still.evaluate(async ({ show }) => {
    await show({ key: 'dimensions', dpr: 2, width: 100, height: 50 });
    return show({ key: 'dimensions', dpr: 1, width: 120, height: 80, style: { width: '120px' } });
  });
  check('new canvas dimensions survive a simultaneous DPR change', newSize === '120,80,120,80', newSize);

  const refSize = await still.evaluate(async ({ show, ref }) => {
    await show({ key: 'ref', dpr: 1, width: 100, height: 50 });
    const { style } = ref.current.canvas;
    style.width = '220px'; style.height = '110px';
    const size = await show({ key: 'ref', dpr: 1, width: 110, height: 55 });
    return [style.width, style.height, size].join();
  });
  check('changing canvas attributes preserves the inline size set through the ref',
    refSize === '220px,110px,220,110,220,110', refSize);
  await still.evaluate(s => s.unmount());
  await still.dispose();

  check('one canvas after StrictMode double mount', r.canvases === 1);
  check('ref is the glass instance with a source and one shape', !!r.info1 && r.info1.source && r.info1.tones.length === 1, r.info1 && `canvas ${r.info1.canvas.join('×')}`);
  check('new shapes and material props redraw', r.changed && r.mat === 0.85);
  check('toBlob through the ref', r.png === 'image/png');
  check('changing DPR and source together draws without reporting an error', r.updated && !r.errs.length, r.errs.join(' | '));
  check('unmount clears the ref', r.after === null);

  // Release the earlier canvases before reaching Chromium's WebGL context limit.
  await page.reload();

  // Bound any regression before a resize observer can allocate larger buffers.
  for (const dpr of [1, 2, 3]) {
    const sizes = await page.evaluate(async dpr => {
      const { createGlass } = await import('/src/index.js');
      const { GlassCanvas } = await import('/src/react.js');
      function repeated(g) {
        const c = g.canvas;
        const expected = [300, 150, 300, 150, 300 * dpr, 150 * dpr].join();
        for (let i = 0; i < 4; i++) {
          if (i) g.resize();
          const size = [c.clientWidth, c.clientHeight, g.info.width, g.info.height, c.width, c.height].join();
          if (size !== expected) return size;
          if (dpr === 1 && c.style.cssText) return c.style.cssText;
        }
        return 'stable';
      }
      const c = document.body.appendChild(document.createElement('canvas'));
      const g = createGlass(c, { dpr });
      const plain = repeated(g);
      g.destroy(); c.remove();
      const host = document.getElementById('root'), root = ReactDOM.createRoot(host);
      const instance = await new Promise(resolve => {
        ReactDOM.flushSync(() => root.render(React.createElement(React.StrictMode, null,
          React.createElement(GlassCanvas, { dpr, ref: g => { if (g) resolve(g); } }))));
        if (host.firstChild.clientWidth > 300) resolve(null);
      });
      const react = instance ? repeated(instance) : 'grew on mount';
      root.unmount();
      return { plain, react };
    }, dpr);
    check(`unsized canvas stays 300×150 at DPR ${dpr}`, sizes.plain === 'stable', sizes.plain);
    check(`unsized React canvas stays 300×150 at DPR ${dpr}`, sizes.react === 'stable', sizes.react);
  }

  const restored = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const c = document.body.appendChild(document.createElement('canvas'));
    c.style.setProperty('width', 'auto', 'important');
    const g = createGlass(c, { dpr: 2 });
    const held = c.clientWidth === 300 && c.clientHeight === 150;
    g.destroy();
    const original = c.style.width === 'auto' && c.style.getPropertyPriority('width') === 'important' && !c.style.height;
    c.remove();
    return held && original;
  });
  check('destroy restores the previous inline sizes and priority', restored);

  const reheld = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const c = document.body.appendChild(document.createElement('canvas'));
    const g = createGlass(c, { dpr: 2 });
    for (const axis of ['width', 'height']) c.style.setProperty(axis, 'auto', 'important');
    g.resize();
    g.destroy();
    c.remove();
    return ['width', 'height'].every(axis => c.style[axis] === 'auto' && c.style.getPropertyPriority(axis) === 'important');
  });
  check('destroy restores both auto !important sizes after holding them again', reheld);

  await page.setViewport({ width: 700, height: 700, deviceScaleFactor: 2 });
  const layouts = await page.evaluateHandle(async () => {
    const { GlassCanvas } = await import('/src/react.js');
    const css = document.head.appendChild(document.createElement('style'));
    css.textContent = `
      .capped { max-width:100%; aspect-ratio:auto }
      .full { width:100%; aspect-ratio:auto }
      @layer app {
        .media { width:200px }
        @media (max-width:600px) { .media { aspect-ratio:1 } }
      }
    `;
    const host = document.getElementById('root'), root = ReactDOM.createRoot(host);
    host.style.width = '180px';
    const errors = [], onError = event => errors.push(event.message);
    window.addEventListener('error', onError);
    const instances = {};
    await new Promise(resolve => {
      root.render(['capped', 'full', 'media'].map(name => React.createElement(GlassCanvas, {
        key: name, className: name, dpr: 2,
        ref(g) { if (g) instances[name] = g; if (Object.keys(instances).length === 3) resolve(); },
      })));
    });
    async function read(width) {
      host.style.width = width + 'px';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const sizes = {};
      for (const [name, { canvas: c, info }] of Object.entries(instances)) {
        sizes[name] = [c.clientWidth, c.clientHeight, info.width, info.height, c.width, c.height].join();
        if (c.style.cssText) errors.push(c.style.cssText);
      }
      return sizes;
    }
    function finish() {
      window.removeEventListener('error', onError);
      root.unmount(); host.style.width = ''; css.remove();
      return errors;
    }
    return { read, finish };
  });
  const start = await layouts.evaluate(l => l.read(180));
  const wider = await layouts.evaluate(l => l.read(260));
  await page.setViewport({ width: 500, height: 700, deviceScaleFactor: 2 });
  const narrow = await layouts.evaluate(l => l.read(260));
  const layoutErrors = await layouts.evaluate(l => l.finish());
  await layouts.dispose();
  check('max-width follows the parent from 180 to 260 pixels',
    start.capped === '180,90,180,90,360,180' && wider.capped === '260,130,260,130,520,260', wider.capped);
  check('a media query can make the canvas square',
    start.media === '200,100,200,100,400,200' && narrow.media === '200,200,200,200,400,400', narrow.media);
  check('responsive canvases resize without observer errors or inline sizing',
    start.full === '180,90,180,90,360,180' && wider.full === '260,130,260,130,520,260' && !layoutErrors.length,
    layoutErrors.join(' | '));
  check('no errors', !r.errs.length && !errors.length, [...r.errs, ...errors].join(' | '));
} finally {
  await close(browser); child.kill(); rmSync(tmp, { recursive: true, force: true });
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('react browser check passed');
