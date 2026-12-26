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
  const failedInit = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const c = document.body.appendChild(document.createElement('canvas'));
    const styles = () => [...document.styleSheets, ...document.adoptedStyleSheets];
    const sheets = styles(), original = c.outerHTML;
    const messages = [];
    for (const options of [{ material: 'no-such-preset' }, { shapes: [{}] }]) {
      try { createGlass(c, { dpr: 2, ...options }); }
      catch (e) { messages.push(e.message); }
    }
    const after = styles();
    const clean = c.outerHTML === original && sheets.length === after.length && sheets.every((s, i) => s === after[i]);
    c.remove();
    return { messages, clean };
  });
  check('a failed renderer leaves no sizing styles or attributes', failedInit.clean && failedInit.messages.length === 2 && /unknown preset/.test(failedInit.messages[0]));

  const responsive = await page.evaluate(async () => {
    const { GlassCanvas } = await import('/src/react.js');
    const css = document.head.appendChild(document.createElement('style'));
    css.textContent = '@layer app { #root canvas { width:100%; aspect-ratio:1 } }';
    const host = document.getElementById('root'), root = ReactDOM.createRoot(host), ref = React.createRef();
    host.style.width = '200px';
    ReactDOM.flushSync(() => root.render(React.createElement(GlassCanvas, { ref, dpr: 2 })));
    async function size(width) {
      host.style.width = width + 'px';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const { canvas: c, info } = ref.current;
      return [c.clientWidth, c.clientHeight, info.width, info.height, c.width, c.height].join();
    }
    const sizes = [await size(200), await size(400), await size(160)];
    root.unmount(); host.style.width = ''; css.remove();
    return sizes;
  });
  check('layered CSS keeps a square canvas responsive to its parent',
    [200, 400, 160].every((w, i) => responsive[i] === [w, w, w, w, 2 * w, 2 * w].join()), responsive.join(' -> '));

  const independent = await page.evaluate(async () => {
    // Separate module evaluations, as with two independently bundled components.
    const first = await import('/src/glass.js?first'), second = await import('/src/glass.js?second');
    const sheets = document.styleSheets.length;
    function mount(lib, w, h) {
      const c = document.body.appendChild(document.createElement('canvas'));
      c.width = w; c.height = h;
      return lib.createGlass(c, { dpr: 2 });
    }
    const a = mount(first, 100, 70), b = mount(second, 160, 80);
    const size = g => [g.canvas.clientWidth, g.canvas.clientHeight, ...g.info.canvas].join();
    const initial = [size(a), size(b)];
    a.resize(); b.resize(); b.resize();
    const resized = [size(a), size(b)];
    a.destroy(); a.canvas.remove();
    b.resize();
    const alone = size(b);
    b.destroy(); b.canvas.remove();
    return { initial, resized, alone, clean: sheets === document.styleSheets.length };
  });
  check('independent library copies leave each other’s canvas sizes alone',
    [independent.initial, independent.resized].every(pair => pair.join('|') === '100,70,200,140|160,80,320,160') &&
    independent.alone === '160,80,320,160' && independent.clean, JSON.stringify(independent));

  const flex = await page.evaluate(async () => {
    const { GlassCanvas } = await import('/src/react.js');
    const host = document.getElementById('root'), root = ReactDOM.createRoot(host), ref = React.createRef();
    const control = document.body.appendChild(document.createElement('div'));
    const plain = control.appendChild(document.createElement('canvas'));
    const css = document.head.appendChild(document.createElement('style'));
    const shrink = '@layer app { canvas { min-width: 0 } }';
    const mismatches = [];
    for (const dpr of [1, 2]) {
      host.style.cssText = control.style.cssText = 'display:flex;width:200px';
      async function size(width, style) {
        plain.style.cssText = '';
        Object.assign(plain.style, style);
        ReactDOM.flushSync(() => root.render(React.createElement(GlassCanvas, { ref, dpr, style })));
        host.style.width = control.style.width = width + 'px';
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const { canvas: c, info } = ref.current;
        const w = plain.clientWidth, h = plain.clientHeight;
        const actual = [c.clientWidth, c.clientHeight, info.width, info.height, c.width, c.height];
        if (actual.join() !== [w, h, w, h, w * dpr, h * dpr].join()) mismatches.push({ dpr, width, style, rule: css.textContent, w, h, actual });
      }
      // Also mount with an explicit minimum and remove it after mounting.
      if (dpr === 2) { css.textContent = shrink; await size(200); css.textContent = ''; }
      await size(200); await size(400); await size(180);
      await size(180, { width: '100%' }); await size(180);
      await size(180, { minWidth: 0 }); await size(180);
      css.textContent = shrink; await size(180);
      css.textContent = ''; await size(180);
    }
    root.unmount(); host.style.cssText = ''; control.remove(); css.remove();
    return mismatches;
  });
  check('a flex row keeps the natural proportions and renderer size at DPR 1 and 2', !flex.length, flex.length ? JSON.stringify(flex) : '');

  const still = await page.evaluateHandle(async () => {
    const { GlassCanvas } = await import('/src/react.js');
    const root = ReactDOM.createRoot(document.getElementById('root'));
    const source = document.createElement('canvas'), ctx = source.getContext('2d');
    ctx.fillStyle = 'red'; ctx.fillRect(0, 0, source.width, source.height);
    const ref = React.createRef();
    async function show(width) {
      ReactDOM.flushSync(() => root.render(React.createElement(React.StrictMode, null,
        React.createElement(GlassCanvas, { ref, source, width, height: width / 2, dpr: 2, style: { maxWidth: 180 } }))));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const c = ref.current.canvas;
      return [c.clientWidth, c.clientHeight, c.width, c.height].join();
    }
    return { show, unmount: () => root.unmount() };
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
  const show = width => still.evaluate((s, w) => s.show(w), width);
  const first = await show(100), second = await show(160);
  check('React attributes resize the layout and buffer under max-width',
    first === '100,50,200,100' && second === '160,80,320,160', first + ' -> ' + second);
  check('the still image remains visible after an attribute update', await stillRed());
  const capped = await show(320), sameBox = await show(300);
  check('a new width equal to the previous buffer width still updates layout', capped === '180,90,360,180', capped);
  check('an attribute change redraws even when max-width keeps the box fixed', sameBox === capped && await stillRed(), sameBox);
  await still.evaluate(s => s.unmount());
  await still.dispose();

  const layout = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const sheet = document.head.appendChild(document.createElement('style'));
    sheet.textContent = `
      .paint { contain: paint !important }
      .normal { container-type: normal !important }
      .fixed { width: 240px; height: 90px }
      .hidden { display: none }
      .square { display: block; width: 200px; aspect-ratio: 1; contain: paint }
    `;
    function measure(initial, next) {
      const c = document.body.appendChild(document.createElement('canvas'));
      c.className = initial;
      const g = createGlass(c, { dpr: 2 });
      c.className = next;
      // Bound a possible resize loop to two callbacks.
      g.resize(); g.resize();
      const size = [c.clientWidth, c.clientHeight, c.width, c.height].join();
      const contain = getComputedStyle(c).contain;
      const overlap = document.body.appendChild(document.createElement('div'));
      overlap.style.cssText = 'display:inline-block; vertical-align:top; width:80px; height:80px; margin-top:-70px';
      const onTop = document.elementFromPoint(20, c.getBoundingClientRect().bottom - 30) === c;
      g.destroy(); c.remove(); overlap.remove();
      return { size, contain, onTop };
    }
    const paint = measure('paint', 'paint'), removed = measure('fixed', '');
    const normal = measure('normal', 'normal');
    const shown = measure('hidden', 'square');
    const c = document.body.appendChild(document.createElement('canvas'));
    const g = createGlass(c, { dpr: 2 });
    c.width = 180;
    await new Promise(resolve => requestAnimationFrame(resolve));
    const natural = [c.clientWidth, c.clientHeight].join();
    g.resize(); g.destroy();
    const restored = c.width === 180 && !c.hasAttribute('height') && !c.hasAttribute('data-glass-lens-size');
    c.remove();
    sheet.remove();
    return { paint, removed, normal, shown, natural, restored };
  });
  check('an important paint rule cannot cause growth', layout.paint.size === '300,150,600,300' && layout.paint.contain.includes('paint'), layout.paint.size);
  check('removing CSS dimensions restores the original canvas size', layout.removed.size === '300,150,600,300', layout.removed.size);
  check('the buffer cannot drive layout when size containment is unavailable', layout.normal.size === '300,150,600,300', layout.normal.size);
  check('a stylesheet can give a revealed canvas a new ratio', layout.shown.size === '200,200,400,400', layout.shown.size);
  check('paint containment keeps glass above the overlap', layout.shown.contain.includes('paint') && layout.shown.onTop, layout.shown.contain);
  check('attribute changes expose the new natural size to observers', layout.natural === '180,150', layout.natural);
  check('destroy restores the latest attributes and removes sizing hints', layout.restored);
  const sizes = await page.evaluate(async () => {
    const { GlassCanvas } = await import('/src/react.js');
    const root = ReactDOM.createRoot(document.getElementById('root'));
    document.head.appendChild(document.createElement('style'));
    const result = await new Promise(resolve => {
      const ref = g => {
        if (!g) return;
        const c = g.canvas;
        const size = () => [c.clientWidth, c.clientHeight, c.width, c.height].join();
        const first = size();
        g.resize();
        const second = size();
        // Bound a regression before the observer allocates larger buffers.
        document.styleSheets[0].insertRule('#root canvas { width:50%; height:80px }');
        requestAnimationFrame(() => requestAnimationFrame(() => resolve([first, second, size()])));
      };
      root.render(React.createElement(GlassCanvas, { ref, dpr: 2 }));
    });
    root.unmount();
    return result;
  });
  check('unsized canvas stays at 300×150 CSS pixels at DPR 2', sizes[0] === '300,150,600,300' && sizes[1] === sizes[0], sizes.slice(0, 2).join(' -> '));
  check('ResizeObserver follows CSS changes', sizes[2] === '450,80,900,160', sizes[2]);
  const revealed = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    return ['auto', '1'].map(ratio => {
      const c = document.body.appendChild(document.createElement('canvas'));
      c.style.display = 'none';
      if (ratio !== 'auto') c.style.aspectRatio = ratio;
      const g = createGlass(c, { dpr: 2 });
      c.style.display = 'block';
      g.resize();
      const size = [c.clientWidth, c.clientHeight, c.width, c.height].join();
      g.destroy(); c.remove();
      return size;
    });
  });
  check('revealing a hidden canvas preserves its intrinsic or CSS aspect ratio',
    revealed[0] === '300,150,600,300' && revealed[1] === '300,300,600,600', revealed.join(' / '));
  check('one canvas after StrictMode double mount', r.canvases === 1);
  check('ref is the glass instance with a source and one shape', !!r.info1 && r.info1.source && r.info1.tones.length === 1, r.info1 && `canvas ${r.info1.canvas.join('×')}`);
  check('new shapes and material props redraw', r.changed && r.mat === 0.85);
  check('toBlob through the ref', r.png === 'image/png');
  check('changing DPR and source together draws without reporting an error', r.updated && !r.errs.length, r.errs.join(' | '));
  check('unmount clears the ref', r.after === null);
  // Exercise layout changes in a fresh document with its own stylesheets.
  await page.goto(`${base}/test/react.html`, { waitUntil: 'load' });
  const ancestor = await page.evaluate(async () => {
    const { GlassCanvas } = await import('/src/react.js');
    const host = document.getElementById('root'), root = ReactDOM.createRoot(host);
    const css = document.head.appendChild(document.createElement('style'));
    css.textContent = `
      #root { display:flex; width:200px }
      .compact canvas { min-width:0 }
      .capped canvas { flex-basis:100px; max-width:100% }
    `;
    const g = await new Promise(resolve => {
      root.render(React.createElement(GlassCanvas, { dpr: 1, ref: instance => { if (instance) resolve(instance); } }));
    });
    async function size() {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const { canvas: c, info } = g;
      return [c.clientWidth, c.clientHeight, info.width, info.height, c.width, c.height].join();
    }
    // ResizeObserver loop events can be reported directly to the window.
    const errors = [], onError = event => errors.push(event.message);
    window.addEventListener('error', onError);
    const initial = await size();
    host.classList.add('compact');
    const automatic = await size();
    g.resize();
    const manual = await size();
    host.className = 'capped';
    const capped = await size();
    host.style.width = '160px';
    const narrowed = await size();
    window.removeEventListener('error', onError);
    root.unmount(); host.className = ''; host.style.width = ''; css.remove();
    return { errors, sizes: [initial, automatic, manual, capped, narrowed] };
  });
  check('a parent class can let glass shrink without a manual resize',
    !ancestor.errors.length && [300, 200, 200, 200, 160].every((w, i) =>
      ancestor.sizes[i] === [w, w / 2, w, w / 2, w, w / 2].join()), JSON.stringify(ancestor));

  const shadow = await page.evaluate(async () => {
    const { createGlass } = await import('/src/index.js');
    const host = document.body.appendChild(document.createElement('div'));
    const root = host.attachShadow({ mode: 'open' });
    const c = root.appendChild(document.createElement('canvas'));
    const css = root.appendChild(document.createElement('style'));
    css.textContent = `@layer app {
      canvas:first-child { width:180px; height:90px }
      :host(.square) canvas:first-child { height:auto; aspect-ratio:1 }
    }`;
    const pageSheet = new CSSStyleSheet();
    root.adoptedStyleSheets = [pageSheet];
    const g = createGlass(c, { dpr: 2 });
    const size = () => [c.clientWidth, c.clientHeight, g.info.width, g.info.height, c.width, c.height].join();
    const initial = size();
    host.className = 'square';
    g.resize();
    const square = size(), stable = root.firstChild === c && root.lastChild === css;
    g.destroy();
    const clean = root.childElementCount === 2 && root.adoptedStyleSheets.length === 1 && root.adoptedStyleSheets[0] === pageSheet;
    host.remove();
    return { initial, square, stable, clean };
  });
  check('shadow child selectors and the host’s size rules survive mounting glass',
    shadow.initial === '180,90,180,90,360,180' && shadow.square === '180,180,180,180,360,360' &&
    shadow.stable && shadow.clean, JSON.stringify(shadow));

  // Read the CSS content size, renderer coordinates and drawing buffer separately.
  async function explicitSizes(mode) {
    return page.evaluate(async mode => {
      const { createGlass } = await import('/src/index.js');
      if (mode === 'strict') {
        const policy = document.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = "style-src 'self'";
        document.head.appendChild(policy);
      }
      const host = document.body.appendChild(document.createElement('div'));
      const c = host.appendChild(document.createElement('canvas'));
      if (mode === 'border') {
        host.style.cssText = 'display:flex; width:200px';
        c.style.border = '2px solid';
      }
      // Force the fallback even in browsers supporting adopted stylesheets.
      if (mode === 'fallback') c.style.cssText = 'container-type:normal; width:auto; height:auto';
      const g = createGlass(c, { dpr: 2 });
      function resize(w, h) {
        g.resize(w, h);
        return [c.clientWidth, c.clientHeight, g.info.width, g.info.height, c.width, c.height].join();
      }
      const sizes = [];
      if (mode === 'fallback') {
        g.resize(140);
        sizes.push([c.clientWidth, g.info.width, c.width].join(), resize(undefined, 90));
      } else {
        sizes.push(resize(140, 90));
      }
      sizes.push(resize(280, 80), resize());
      g.destroy(); host.remove();
      return sizes;
    }, mode);
  }
  const atDpr2 = (w, h) => [w, h, w, h, 2 * w, 2 * h].join();
  const expected = [atDpr2(140, 90), atDpr2(280, 80), atDpr2(280, 80)].join('|');
  const bordered = await explicitSizes('border');
  check('explicit resizing replaces automatic sizing in a bordered flex row',
    bordered.join('|') === expected, bordered.join(' -> '));
  const fallback = await explicitSizes('fallback');
  check('changing one axis at a time replaces temporary inline sizes',
    fallback.join('|') === '140,140,280|' + expected, fallback.join(' -> '));
  const strict = await explicitSizes('strict');
  check('explicit resizing works when inline stylesheets are blocked',
    strict.join('|') === expected, strict.join(' -> '));

  check('no errors', !r.errs.length && !errors.length, [...r.errs, ...errors].join(' | '));
} finally {
  await close(browser); child.kill(); rmSync(tmp, { recursive: true, force: true });
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('react browser check passed');
