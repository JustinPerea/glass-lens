# Implementation notes

Source: Lab 03 "Liquid glass", good-machines commit 4686091, `site/lab/liquid-glass/index.html` (4,406 lines, sha256 in `test/lab-reference.json`). Worked from a copy of the live page; the good-machines checkout was not touched.

## What was lifted

- The shader strings (`VERT`, `COVER`, `BLUR`, `GLASS`), `UI_MAX`, the `PARAMS` table (with its comments), `GROUPS`, `DEF`, `SCENE_KEYS`, `MAT_KEYS` and `PRESETS` were cut out of the lab file by line range with a script, not retyped. `src/shaders.js` and `src/params.js` hold them; `MAX_SHAPES = 8` became an export so the `GLASS` template interpolates it as before.
- The `Spring` class was cut the same way into `src/springs.js`.
- The JS around the shaders (`compile`, `rtex`, `drawTo`, `pass`, `uploadImage`, `coverFit`, `ensureCache`, `buildCache`, `buildPyramid`, `drawGlass`, `buildLum`, `lumRect`, `lumUnder`, `measureTones`, `useSource`, `uploadVideo`, `coerce`) was copied and kept as close to the lab text as the API allowed, inside `createGlass`. Comments marked `lab:` in `src/glass.js` mark each change.

## Changes to lifted JS

| Where | Change | Why |
|---|---|---|
| Everything | Page globals (`fb`, `cache`, `imgTex`, the uniform arrays, `lumCanvas`, `params`) moved inside `createGlass` | Two renderers on one page must not share state, and importing the module must not touch the DOM (the Node import test) |
| Camera | `cam` is fixed at zoom 1, centred; `camSettled()` is always true | Camera input (wheel, pinch, follow, focus) is editor UI. The zoom terms stay in `buildCache` and `drawGlass`, multiplied by z = 1, so the packing is the lab's |
| `ensureCache`, `render` | Always full scale | The adaptive render scale is left out (see below) |
| `buildCache` | `u_un` is 0 | The underlay (iOS control tracks under knobs) is left out |
| `sceneLive` | True while the source is a video or a live canvas | Scrolling and the underlay are gone, so a moving source is the only live scene |
| `scroll` | Always 0 | Hands-free scrolling is left out; `lumRect` and the cover pass keep their scroll terms |
| Shapes | Plain numbers (`x`, `y`, `w`, `h`, `r`, `press`, `appear`, `tone`) instead of springs | The caller animates; the springs are an optional export |
| `geom` | No knob swell, no velocity stretch (both factors are 1) | Knobs belong to the iOS controls layout; stretch needs velocity the renderer doesn't have |
| `drawGlass` | No tucked-piece filter; presence 1; solid 0; merge `max(params.merge, 0)`; light angle without drift or tilt; touch point = the most-pressed shape's centre | Split pieces, knobs, drag drift and phone tilt are left out. The lab's touch point came from the pointer |
| `measureTones` | Sets the tone directly instead of a spring's target; label ink is gone; a shape can override `tone` | The lab's value at rest is the target, which the pixel check confirms |
| `useSource` | Reuses one 2D canvas; skips the CSS-fallback branch | Fewer allocations when sources change; no fallback |
| `uploadVideo` → `uploadLive` | Also takes a canvas or ImageBitmap marked `live`; rebuilds luminance every 500 ms (the lab's video cadence) | The demo's moving background is a canvas |
| `initGL` | No label or compare programs | Labels and the compare tool are left out |
| Context loss | `preventDefault` on loss; on restore, rebuild programs, targets and the source texture | The lab showed a toast and asked for a reload. Tested with `WEBGL_lose_context` in check:pixels |

## Left out

- **Editor UI**: the panel, preset chips and visual previews, links (`#s=`), undo and redo, the compare tool, the recorder, the phone sheet, the shape toolbar, focus mode, the site nav. These belong to the lab page.
- **Interactive layouts** (Morph, iOS controls) and the underlay: demo layouts.
- **WebGL labels and icons**: the brief left them out. The `LABEL_VERT`, `LABEL` and `REF` shaders are the only lab shaders not in the package; the identity check lists them.
- **GIF decoder and animated images**: left out. A GIF or WebP passed as an `<img>` shows its first frame.
- **Hands-free motion** (scroll, glide), **phone tilt**, **light drift**, **velocity stretch**: they need a frame loop and input the renderer doesn't own.
- **Adaptive render scale**: it judges frame times from a rAF loop the lab owned. `render()` here is on demand and always full resolution. A caller with a slow GPU and a moving source pays full cost every frame; adding it back would mean the package running its own loop or taking frame times from the caller.
- **CSS backdrop-filter fallback**: not attempted. The lab's version is about 35 lines of renderer, but it paints `<div>`s with `backdrop-filter` over a DOM layer holding an `<img>` or the `<video>`, so it needs an API that owns a container element rather than a canvas. That is a different API, not a port. Without WebGL2, `createGlass` throws an Error with `code: 'ERR_NO_WEBGL2'`, and `isSupported()` checks first.
- **Analytics, Google Fonts, `/assets/site.css`, the favicon, all sample photos and videos**: not used. The demo and the test fixture draw their images in canvas with `system-ui`.

## Decisions not in the brief

- **x and y are centres**, as in the lab (where springs and the shader use centres).
- **`setSource` always returns a Promise**, so an `<img>` still loading can be awaited; a later call wins over an earlier one still decoding (the lab's `srcGen`).
- **`setMaterial(object)` merges onto the current settings**; with a `preset` key it starts from that preset. Values go through the lab's `coerce`, so wrong types are ignored and numbers are clamped to the `PARAMS` ranges.
- **Per-shape `material`** resolves against the scene's settings, and the four scene-only keys always come from the scene, as in the lab.
- **`destroy()` keeps the WebGL context** so React StrictMode's remount works on the same canvas; check:pixels and check:react cover it.
- **Springs export as data** (`SPRINGS`, `SPRINGS_REDUCED`, `[k, c]` pairs) because the lab's `TUNE` read `matchMedia` at call time. Only the tunings that make sense for free shapes are exported (move, press, stretch, appear, tone, size, morph).
- **The React wrapper is plain `createElement`**, no JSX, so it needs no build step.
- **The lab page is not in this repo.** `test/lab-reference.json` holds sha256 hashes of the lab file and of each lifted part, so `npm test` runs anywhere. With `LAB_HTML` set it also compares the text directly. `check:pixels` needs `LAB_HTML`. Justin to decide whether a copy of the lab page (or only its shader section) should be committed as a fixture.

## Verification results (2026-11-27, Chrome 158.0.8127.88, headless, macOS, sandbox on)

**Shader identity** (`LAB_HTML=… npm test`): `VERT`, `COVER`, `BLUR`, `GLASS` raw and interpolated, `MAX_SHAPES = 8`, `UI_MAX = 6`, `PARAMS` and `PRESETS` text identical to the lab page. A deliberate one-character change to `GLASS` (IOR 1.5 → 1.45) made the check fail and print the line; reverted.

**Pixel diff** (`LAB_HTML=… npm run check:pixels`). Method: the lab page is served locally with every non-local request aborted (one request was blocked per load). The script confirms the lab is on WebGL (`glassLab.previews.visual`), loads a canvas-drawn fixture through `glassLab.loadFile`, replaces the shapes with four unlabelled ones through `snapshot()` / `restore(…, { animate: false, view: false })`, resets the view and calls `advance(10)` so every spring settles (appear 1, press 0). The package is imported into the same page, given a second canvas at the lab's CSS size, and fed the same PNG through `createImageBitmap`. Both canvases are read with `readPixels` in the same task as their render. Before diffing, it asserts equal backing sizes, equal per-shape tones and equal mean luminance.

| Scene | Stage (CSS px) | Canvas | Max channel diff | Mean channel diff | Differing pixels |
|---|---|---|---|---|---|
| apple, DPR 2 | 924 × 736 | 1848 × 1472 | 0 | 0 | 0% |
| apple, DPR 1 | 924 × 736 | 924 × 736 | 0 | 0 | 0% |
| thick, DPR 2 | 924 × 736 | 1848 × 1472 | 0 | 0 | 0% |
| frosted with the Lip edge, DPR 2 | 924 × 736 | 1848 × 1472 | 0 | 0 | 0% |
| prism, DPR 2 | 924 × 736 | 1848 × 1472 | 0 | 0 | 0% |
| apple, DPR 1.5, 1111 × 777 viewport | 755 × 713 | 1133 × 1070 | 0 | 0 | 0% |
| apple, card pressed (`glassLab.press(0)`), circle with its own frosted material, DPR 2 | 924 × 736 | 1848 × 1472 | 0 | 0 | 0% |

Guards that ran with each scene: the glass changes 15.6 to 19.9% of the frame against a no-shape render; 0.5 px more refraction in the package alone changes 0.58 to 1.70% of pixels; the Apple scenes have a dark shape and light ones (tones 0, 0, 1, 0); the package in a blank page, after destroy and re-create on one canvas, and after a lost and restored context renders the same hash as in the lab page.

**Other checks**: `check:demo` (the README's quick start with an `<img>` still loading, an `OffscreenCanvas` source; the demo renders, background moves, the card drags to within 2 px of its target on the move spring, Save PNG gives a PNG, a picked image and a video recorded in the page both work, no page errors); `check:react` (React 18.3.1 StrictMode: one canvas, the ref is the renderer, new props redraw, `toBlob` through the ref, unmount clears the ref, no console errors or warnings); `check:pack` (the tarball installs in a fresh directory next to react@18.3.1 and react-dom@18.3.1, both entry points import, `GlassCanvas` server-renders a `<canvas>`). A `git+file://` install of the committed repo also imported both entry points, which stands in for the README's git URL; no install from a hosted git URL was run, since no remote exists yet.

## Not verified

- Any browser other than headless Chrome 158 on macOS, any other GPU, any phone.
- The lab's exact Type sample in the pixel check: it uses Figtree from Google Fonts, which the check blocks, so the fixture is a separate canvas drawing.
- Scaled sources over 4096 px other than the live canvas covered below.
- A shape's `tone` override and `appear` below 1 (both are plain uniform values, but no check sets them).
- The full React 19 suite. The attribute resize check below also ran on React 17 and 19.
- Performance: no frame timing was measured. A live source rebuilds the scene cache and pyramid on every render, as in the lab.
- React Native and Expo (the README lists routes, untried). expo-gl facts in the README come from Expo's GLView docs (docs.expo.dev/versions/latest/sdk/gl-view, read 2026-11-27).

## Sizes and sources

- When a backing resize changes the layout box, preserve the canvas's original intrinsic dimensions and ratio with CSS size containment. This keeps the default 300 × 150 box stable across observer callbacks while allowing stylesheet dimensions to take over. The React browser check covers both at DPR 2.
- Live images share the still-image decode and generation checks before becoming active. A failed decode rejects, and a later source or clear wins. Videos and live canvases retain their existing upload timing.
- Scaled live uploads use the 2D copy operation to replace the entire frame, including its alpha. The demo check clears a strip of a 5120 px canvas and reads the rendered pixel before and after.
- Scaled live frames keep at least one pixel on each axis. The demo test draws red on an 8192 × 1 canvas, resizes it to 8193 × 1 to clear it and checks the displayed pixel. It repeats the test vertically.
- On stage resize, fit each affected spring to the new card bounds. Snapping updates the centre and target and stops the old velocity. Ordinary drags keep their original range and spring behaviour.
- A motion preference change rebuilds only a built-in background. An uploaded image stays in place and a video pauses or resumes using the same element and object URL. The demo check uses the file input for both and samples video frames across both changes.
- During a DPR change, React state can briefly refer to the old renderer. Prop effects check the active ref before using it, and a cancelled source effect ignores both completion and failure. The StrictMode check changes source and DPR together and checks the replacement renderer and error callback.
- Image readiness uses the element's local name because each window has its own image constructor. The demo check repeats the loading, broken and superseded image cases with a same-origin iframe.
- The luminance grid and scaled upload now share one full-frame copy operation. Clearing a white live canvas clears its sampled brightness on the next measurement, so automatic tones follow the visible pixels.
- When the stage has no room for a positive capsule width, draw only the card. Its insets and hit radius shrink with the available space. Empty stages produce no shapes. This avoids stopping the spring loop on invalid geometry, which the smoke test checks by dragging after widening.
- Capture the intrinsic size before the first drawing-buffer write, including when CSS initially fixes both axes. Use size containment through container-type so a paint containment rule cannot disable it. The browser test bounds repeated resizes with an important paint rule and removes a fixed CSS size.
- Put intrinsic size and ratio hints in a low-priority CSS layer scoped to the canvas's document or shadow root. This lets the page override the hints on reveal, without replacing paint containment. Remove the layer and restore attributes on destroy. If a buffer write still changes layout, hold the affected axis at the pre-write size.
- Track changes to the canvas width and height attributes separately from the renderer's buffer writes. Re-measure with the latest author attributes, then redraw when the React dimensions change even if a CSS limit keeps the box fixed. The browser check reads a screenshot without forcing another render.
- Validate materials and shapes before installing sizing rules and context listeners. Later synchronous setup failures run renderer cleanup before the error is rethrown. The browser check compares the original canvas markup and document stylesheets after failed mounts.
- Insert the sizing layer before page layers in the document or shadow root. Adopted sheets came last and could override the page’s aspect ratio, triggering fixed dimensions. Update only the renderer’s own rule so page rules inserted ahead of it survive resize and cleanup. The React check widens and narrows the parent and compares layout, renderer and buffer sizes without calling resize manually.
- Reserve each sizing selector on its style element in the same document or shadow root. A module counter could collide across independent imports. The browser check resizes both canvases, removes one and verifies that the other keeps its size and that cleanup removes both sheets.
- Size containment removes a flex item’s automatic minimum. Keep the canvas’s original ratio and preserve that minimum while allowing the page to opt into shrinking. A class, inline style or existing style element can change the minimum without resizing the box, so refresh the hint on those changes. The React check compares the layout, renderer and buffer with a plain canvas at DPR 1 and 2.
- Recheck the flex minimum when ancestor selectors change and on resize(). Observe the ancestor chain without watching unrelated subtrees. Limit the browser’s min-content size with the page’s size and maximum so percentages adjust before ResizeObserver runs. The React check changes the parent class and width, compares display, renderer and buffer sizes and checks for observer errors.
- Adopt a sizing sheet in the canvas’s own tree instead of inserting a style element. This preserves child selectors and works with a policy that blocks inline stylesheets. Reserve the selector on the sheet across library copies. Since adopted sheets follow existing layers, read the page’s ratio and minimum with those hints cleared. The shadow check changes a host class and verifies that the page keeps its children and stylesheet.
- Release automatic sizing when both dimensions become explicit. For a single axis, restore a temporary inline size only while its value and priority still belong to the renderer. Use computed CSS sizes for fallbacks so borders and padding are counted once. The browser checks compare the displayed size, renderer coordinates and buffer across repeated resizes, a bordered flex row, a one-axis change and a policy blocking inline stylesheets.
