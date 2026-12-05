# Draw This!: developer guide

How Draw This! works, how to run it locally, and how to publish it. For what it
does and how to use it, see the [README](../README.md).

## Permissions

| Permission | Why Draw This! asks |
| --- | --- |
| `dom` | Shows the panel, its button and the right-click menu. |
| `scene` | Reads the selected picture (or a snapshot of the selection), finds free space, adds the drawing, and removes it on request. |
| `storage` | Keeps the model download on this device. If the user denies it, Draw This! still works, but downloads again each session. |

## Test locally

1. **Develop with hot reload.** Run `npm run dev`, open a **local** board on
   drawdy.io (development links are disabled on cloud boards), press `⌘K`,
   run **Add extension dev server** and enter `localhost:5173`. Drawdy
   reloads the extension on every save, which closes the panel: click the
   Draw This! button to open the new version. The first time, Chrome asks
   whether drawdy.io may reach your local network; allow it, and allow the
   permissions Drawdy asks for when the panel first opens.
2. **Set it up once.** Paste a picture onto the board, open the panel and
   press **Download (2.5 GB)**. The files come from Hugging Face and jsDelivr
   and are kept in your browser for drawdy.io, so later reloads skip this
   step. Then select the picture and press **Draw it**.
3. **Check the marketplace build.** `npm run check` builds the bundle the way
   the marketplace does (esbuild, CommonJS, ES2020), rejects any npm import
   but `@drawdy/driver-protocol` and bundles of 5 MB or more, boots it in a
   fake Drawdy host, and runs the generated panel in jsdom through a first
   session.
4. **Run what will ship.** `npm run preview` serves the artifact from step 3
   on `localhost:5174`. Remove the `localhost:5173` dev server first: both
   have the same extension id.
5. **See what the model wrote.** Add a `debug` entry for Draw This! in the
   drawdy.io tab's DevTools console. From then on each drawing's SVG is kept
   as `debug/svg`; read it back the same way, or delete the entry when done:

   ```js
   const db = await new Promise((ok) => (indexedDB.open("drawdy-driver-kv").onsuccess = (e) => ok(e.target.result)));
   db.transaction("kv", "readwrite").objectStore("kv")
       .put({ id: "a.drawthis\0debug", driverId: "a.drawthis", key: "debug", payload: { on: true }, updatedAt: Date.now() });
   // later: db.transaction("kv").objectStore("kv").get("a.drawthis\0debug/svg").onsuccess = (e) => console.log(e.target.result.payload.svg);
   ```

6. **Start fresh.** **Remove download** in the panel deletes the model files.
   To also forget the settings, run this in the drawdy.io tab's DevTools
   console (it deletes only this extension's entries), then reload:

   ```js
   const db = await new Promise((ok) => (indexedDB.open("drawdy-driver-kv").onsuccess = (e) => ok(e.target.result)));
   const tx = db.transaction("kv", "readwrite");
   tx.objectStore("kv").getAll().onsuccess = (e) =>
       e.target.result.filter((r) => r.driverId === "a.drawthis").forEach((r) => tx.objectStore("kv").delete(r.id));
   ```

## How it works

```
drawdy.io
├── extension host: sandboxed iframe → blob: worker
│     Draw This! driver (src/index.ts, src/driver/)
│     reads the selection, places the drawing, turns SVG into strokes,
│     adds them to the board, keeps the model files
│                 ▲ messages, checked at runtime (src/shared/protocol.ts)
│                 ▼
└── Draw This! webview: sandboxed srcdoc iframe
      panel UI + picture model on WebGPU (src/webview/)
```

**Model.** An image-to-SVG vision-language model: a vision encoder reads the
picture as a 2048 × 2048 square, and a small mixture-of-experts decoder
writes SVG markup for it. Draw This! runs an ONNX build of it on transformers.js 4.3.2,
pinned to a revision (see `MODEL` in `src/shared/protocol.ts`). On GPUs with
`shader-f16` it loads half-precision weights (2.5 GB); elsewhere, full
precision (3.5 GB). There is no WebAssembly fallback: a model this size is
too slow without a GPU.

**Why the model lives in the webview.** Drawdy starts drivers from `blob:`
URLs in an opaque frame, which get no WebGPU. Webviews are secure contexts
and do. The webview is created with `keepStateWhenClosed`, so a drawing goes
on with the panel closed.

**Download and caching.** Neither sandbox has a Cache API or IndexedDB of its
own, so the driver keeps files in Drawdy's `kv-storage` (IndexedDB on
Drawdy's origin, which takes Blobs). The engine streams each model file into
64 MB pieces and stores each piece as it arrives, so an interrupted download
resumes with an HTTP range request from the first missing piece. When the
model loads, transformers.js asks its custom cache for each file, and the
engine joins the pieces into one Blob. transformers.js itself comes from
jsDelivr and must match a pinned SHA-256; ONNX Runtime's WebAssembly goes
through the same cache. An unused model is disposed after 15 minutes.

**Generating.** The engine crops the picture, flattens it onto white (the
model was trained on opaque pictures), scales it up or down to fit 2048 ×
2048 and centres it on grey (127, 127, 127): exactly what the model's
reference code does. Padded any other way (transformers.js pads differently),
the model takes the bars for part of the picture. It classifies the picture
as a drawing or a photo from the colours of a 96 × 96 thumbnail
(`src/lib/picture.ts`), samples at temperature 0.2 for drawings and 0.6 for
photos, with up to 16,384 new tokens, and sends the SVG text to the driver
every 100 ms. It writes about 20 tokens a second, slowing as the SVG grows:
a diagram takes about a minute, a detailed photo 10 to 20 (a 38 KB SVG of a
landscape took 17), though its main shapes are down within about 5.

**SVG to strokes** (`src/lib/svg/`, `src/lib/draw/`):

1. A streaming XML tokenizer and document builder report each drawable
   element the moment its tag closes, so strokes appear while the model
   writes. Elements under `<defs>` are kept for `use`, gradients, patterns
   and markers. The tokenizer forgives what models get wrong, such as
   unbalanced tags and stray quotes (`maskurl(#a)">`).
2. The model often declares a square canvas, the padded 2048 square scaled
   down, and draws the picture centred in it. When the canvas is square and
   the picture is not, the centred box with the picture's proportions is
   what maps onto the frame; anything in the bars is clipped away.
3. The scene reader resolves styles (inheritance, `<style>` sheets with tag,
   class and id selectors, `style` attributes, opacity), transforms, `use`,
   symbols, nested `svg` and markers, and turns
   each element into outlines in board coordinates: paths with arcs and
   curves, flattened within a third of a board unit. A gradient becomes its
   average colour; a pattern, a light tint of its ink.
4. The planner draws each shape in the chosen style. Outlines are clipped to
   the drawing's area and simplified (Ramer-Douglas-Peucker). Fills become
   zig-zag hatching: parallel scanlines at about 45°, each row joined to the
   next while they overlap, so a region takes a few long strokes rather than
   hundreds of short ones. Paint uses thick strokes packed tight; Sketch
   draws outlines only. A white or pale fill covering half the drawing is
   its paper, and is skipped.

   Pen widths (`plan.ts`) are set for a drawing 600 units across and grow
   with the square root of its size, so a picture four times as big gets
   pens twice as wide. Outlines of big shapes are up to a quarter bolder
   than small details, and hatching is finer than outlines. The picture's
   own line widths are squeezed toward a normal pen: a line four times as
   wide comes out twice as wide, within 0.8 to 6 reference pixels.
   Strokes go to Drawdy as splines, which it draws at exactly their width;
   otherwise it guesses pen pressure from how far apart the points are, and
   the same pen comes out 0.8 to 1.8 times as wide. A spline runs a curve
   through every point and would swing wide at sharp corners, so
   `forSpline` adds points there to hold it to the line.
5. Colours (`src/lib/draw/color.ts`) depend on the board's theme, read from
   the driver's styling when a drawing starts. In a drawing, every grey and
   black becomes Drawdy's adaptive ink (`oklch(0.25 0.005 260)`), dark on a
   light board and light on a dark one, at the opacity that gives its shade
   on white; it keeps following the board if the theme changes later.
   Everything else keeps its hue but moves away from the board's background
   in OKLab lightness: on the dark board (`#18181b`) lightness below 0.6 is
   squeezed into 0.5 to 0.6, which gives the darkest pens 3:1 contrast, the
   WCAG minimum for graphics; on the light board lightness above 0.62 is
   squeezed into 0.62 to 0.82. A backdrop covering half the drawing in the
   board's own colour, or in a photo any region over 15% of it, is skipped.
6. `<text>` becomes handwriting text elements, preferring the model's OCR
   text (`data-ocr`) when present.
7. The driver adds strokes in batches every 350 ms, grouped by one
   `groupId` and tagged in `meta.drawThis`. Each batch is one undo step.

The model sometimes repeats itself. If the same element appears 8 times in
its last 60, the driver stops the drawing.

**Placement.** The drawing gets the picture's size and goes to its right,
top-aligned, with a gap of 8% of the picture's size. Anything in the way
pushes it further right (frames don't count, their contents do). The camera
then frames both.

**Tuning.** `npm run render -- <out-dir> <file.svg>...` streams SVG files
through the sketcher in random chunks and renders the original beside all
three styles as PNGs, with stroke counts and timings. Add `--theme light`
or `--mode true` (a photo's colours) as needed, and `--aspect 1.5` for a
3:2 source, so a square canvas is cut to the picture as on the board. On 87 sample outputs
of the model, a drawing takes under 15 ms to plan and needs a median of 420
strokes in Hatch (4,100 at most, in Paint).

## Development

```bash
npm install
npm run dev          # dev server with hot reload (see "Test locally")
npm test             # Jest: SVG parsing, stroke planning, placement
npm run typecheck
npm run build        # dist/a-drawthis.drawdyx
npm run check        # reproduce the marketplace build
npm run preview      # serve the marketplace build to Drawdy
npm run icons        # rebuild src/shared/icons.ts and app-icon.ts
npm run render -- out a.svg b.svg   # preview SVG files as strokes
```

```
src/
  index.ts             driver entry: activate / onEvent
  driver/              selection, placement, drawing runs, model storage
  webview/             panel and model engine: self-contained functions
                       the driver serializes into the webview
  shared/              driver ⇄ webview protocol, icons
  lib/svg/             streaming SVG parser and scene reader
  lib/draw/            stroke planning, hatching, geometry, elements
  lib/                 placement, picture classifier, fp and guard helpers
scripts/               marketplace check, preview server, icons, render
assets/icon.png        the app icon's source artwork (256 px, under the
                       marketplace's 256 KB limit); run `npm run icons`
                       after replacing it
```

**Code style.** Functional TypeScript: a pure core in `src/lib/`, factory
functions and closures instead of classes, and imperative code only at the
edges (message wiring, DOM, numeric inner loops). The marketplace allows no
npm imports at runtime, so the helpers and icons are local. Relative imports
use `.ts` extensions, so scripts and tests run on Node 24 without a build
step.

## Publishing

- `driverId` is `a.drawthis`: namespaced, and clear of the reserved `drawdy.`
  prefix.
- Run `npm run check`, push to a public GitHub repo, then `drawdy login` and
  `drawdy submit`; follow progress with `drawdy submissions`.

## Limitations

- Needs WebGPU (Chrome or Edge 113+ on a computer). Safari and Firefox run
  webviews on Drawdy's main thread, so drawing there would make the board
  stutter.
- The first run downloads 2.5 GB (3.5 GB without `shader-f16`).
- Fills are drawn as strokes: Drawdy's freehand strokes have no fill.
- Colours are picked for the theme at the moment of drawing. Greys and
  blacks in drawings follow later theme changes; other colours do not.
- Rotated pictures are drawn unrotated, at their unrotated size.
