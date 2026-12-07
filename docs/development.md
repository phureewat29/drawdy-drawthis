# Draw This!: developer guide

How Draw This! works, how to run it locally, and how to publish it. For what
it does and how to use it, see the [README](../README.md).

## Permissions

| Permission | Why Draw This! asks |
| --- | --- |
| `dom` | Shows the panel, its button and the right-click menu. |
| `scene` | Reads the selected picture (or a snapshot of the selection), finds free space, adds the drawing, and removes it on request. |
| `storage` | Keeps the model download on this device. If the user denies it, Draw This! still works, but downloads again each session. |

## Test locally

1. **Develop with hot reload.** Run `npm run dev`, open a **local** board on
   drawdy.io (cloud boards don't take development links), press `⌘K`, run
   **Add extension dev server** and enter `localhost:5173`. Drawdy reloads
   the extension on every save, which closes the panel: click the Draw This!
   button to open the new version. The first time, allow drawdy.io to reach
   your local network, and allow the permissions Drawdy asks for.
2. **Set it up once.** Paste a picture onto the board, open the panel and
   press **Download (2.7 GB)**. The files come from Hugging Face and
   jsDelivr and stay in your browser, so later reloads skip this step. Then
   select the picture and press **Draw This!**.
3. **Check the marketplace build.** `npm run check` builds the bundle the
   way the marketplace does (esbuild, CommonJS, ES2020), rejects any npm
   import but `@drawdy/driver-protocol` and bundles of 5 MB or more, boots
   it in a fake Drawdy host, and runs the panel in jsdom through a first
   session.
4. **Run what will ship.** `npm run preview` serves the build from step 3 on
   `localhost:5174`. Remove the `localhost:5173` dev server first: both have
   the same extension id.
5. **See what the model wrote.** Add a `debug` entry for Draw This! in the
   drawdy.io tab's DevTools console. Each drawing then keeps its SVG as
   `debug/svg`, what the model wrote after each cut as `debug/cuts`, the
   word reader's lines as `debug/reading`, and the panel's feed as
   `debug/feed` (`{ t, kind, text }`, with `t` in milliseconds since the
   drawing started). Read them back the same way, and delete the entry when
   done:

   ```js
   const db = await new Promise((ok) => (indexedDB.open("drawdy-driver-kv").onsuccess = (e) => ok(e.target.result)));
   db.transaction("kv", "readwrite").objectStore("kv")
       .put({ id: "a.drawthis\0debug", driverId: "a.drawthis", key: "debug", payload: { on: true }, updatedAt: Date.now() });
   // later: db.transaction("kv").objectStore("kv").get("a.drawthis\0debug/svg").onsuccess = (e) => console.log(e.target.result.payload.svg);
   ```

6. **Start fresh.** **Remove model** in the panel deletes the model
   files. To also forget the settings, run this in the drawdy.io tab's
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
      panel UI + picture model and word reader on WebGPU (src/webview/)
```

A drawing has two sources. The word reader reads the photo's lines of
writing first, in a few seconds. The picture model then draws the photo as
SVG, words included. The sketcher turns the SVG into strokes as it arrives
and decides, line by line, whose words go on the board.

**Picture model.** An image-to-SVG vision-language model: a vision encoder
reads the picture as a 2048 × 2048 square and a small mixture-of-experts
decoder writes SVG. Draw This! runs an ONNX build of it on transformers.js
4.3.2, pinned to a revision (`MODEL` in `src/shared/protocol.ts`). With
`shader-f16` it loads half-precision weights (2.5 GB), otherwise full
precision (3.5 GB). There is no WebAssembly fallback: a model this size is
too slow without a GPU.

**Word reader.** Two small Apache-2.0 models as plain ONNX files on the same
runtime, pinned in `READER` in `src/shared/protocol.ts`: a detector that
marks where the writing is (62 MB) and a recogniser that names the letters
along one line (77 MB). The webview only lays the picture out for each model
and hands back the answer (`src/webview/reader.ts`). The driver works out
the lines and words (`src/lib/read/`, `src/driver/reader-client.ts`), so
that part is plain code under test:

1. The detector reads the picture at its own size, scaled up when the short
   side is under 736 pixels and down when the long side is over 2,000, and
   returns how likely each pixel lies on writing. `lines.ts` boxes each
   patch as one line, with the detector's reference settings. A box may
   lean.
2. `strips.ts` lays each box out as a level strip 48 pixels tall, 6 to a
   batch, narrow ones first. A box 1.5 times taller than wide is turned a
   quarter turn, as writing up a graph's axis. `letters.ts` spells the line
   from the recogniser's answer, keeps how sure it was of each letter and
   where along the line it read it, and marks letters under 90% as doubted.
3. `reading.ts` drops lines under 50% sure, and drawn marks read as letters
   (arrows, boxes, ticks), such as a checkbox read as a doubted α before
   English words. Sure lines (90% or more) that overlap along one row join:
   the detector may split "System design" in two. A lone letter or digit
   stays only when it is sure and stands in a row with sure words, as the 2
   of "VER 2" does (`rows.ts`).
4. The detector boxes a checkbox, bullet or arrow with the words beside it,
   so each box is cut to its words: from 0.42 of its height before the first
   letter to 0.33 past the last, never to less than a square. On one
   whiteboard's 88 lines of four letters or more, the first letter was read
   0.42 of the height in from the box's start for 82, and the last a quarter
   of it short of the end for 81. The whole box still says which row a line
   is in.

A board of 22 lines reads in 3 seconds, one of 92 in 7. Both models share
the webview's job queue, so the reader never runs while the picture model
writes. A reading that fails, is stopped, or hears nothing for 2 minutes is
given up, and the drawing goes on with the picture model's words alone.

**Why the models live in the webview.** Drawdy starts drivers from `blob:`
URLs in an opaque frame, which gets no WebGPU. Webviews are secure contexts
and do. The webview is created with `keepStateWhenClosed`, so a drawing goes
on with the panel closed.

**Download and caching.** Neither sandbox has a Cache API or IndexedDB of
its own, so the driver keeps files in Drawdy's `kv-storage` (IndexedDB on
Drawdy's origin, which takes Blobs). The engine stores each file in 64 MB
pieces as they arrive, so an interrupted download resumes with a range
request from the first missing piece. When transformers.js asks its custom
cache for a file, the engine joins the pieces into one Blob. Every model
download goes through one function that requests only the pinned files.
transformers.js loads from jsDelivr through the webview's import map, which
gives its SHA-256: the browser refuses any other file. ONNX Runtime's
WebAssembly goes through the custom cache. An unused model is disposed after
15 minutes.

**Generating.** The engine crops the picture, flattens it onto white, scales
it to fit 2048 × 2048 and centres it on grey (127, 127, 127), as the model's
reference code does. Padded the way transformers.js pads, the model takes
the bars for part of the picture. It samples at temperature 0.2, low enough
to keep words and lines exact; greedy decoding drew one letter over and over
on a blackboard photo. It writes up to 16,384 tokens at about 20 a second,
slowing as the SVG grows, and sends the SVG to the driver every 100 ms. A
page of notes or a floor plan takes about a minute, a detailed picture 10 to
20, though its main shapes are down within about 5.

**SVG to strokes** (`src/lib/svg/`, `src/lib/draw/`):

1. A streaming XML tokenizer reports each drawable element as its tag
   closes, so strokes appear while the model writes. It forgives what models
   get wrong, such as unbalanced tags and stray quotes. Elements under
   `<defs>` are kept for `use`, gradients, patterns and markers.
2. The model often declares a square canvas and draws the picture centred in
   it. When the canvas is square and the picture is not, the centred box
   with the picture's proportions maps onto the frame and the bars are
   clipped away. A canvas that gives only its width or only its height is
   taken to be square.
3. The scene reader resolves styles (`<style>` sheets with tag, class and id
   selectors, inheritance, opacity), transforms, `use`, symbols, nested
   `svg` and markers, and turns each element into outlines in board
   coordinates, flattened within a third of a board unit. A gradient becomes
   its average colour, marked as shaded: photos light their paper and boards
   with gradients. A pattern becomes a light tint of its ink, or its
   backdrop's colour if it first paints its whole tile. A pattern of
   parallel straight lines at half opacity or more (a section hatch,
   shading) becomes hatching at the slant and spacing it takes on the board;
   fainter lines are texture, such as printed rules, and stay a tint. A
   shape with no fill or stroke colour but a pen's width, caps, joins or
   dashes is a line whose colour the model left out: it is drawn in ink, and
   the photo picks its pen or drops it. A shape told `stroke="none"`, or
   hidden, draws nothing.
4. The planner (`plan.ts`) judges each shape against the surface under it:
   white paper at first, then the latest whiteboard, sheet or backdrop. A
   fill covering 40% of the drawing is a surface, and so is an opaque,
   light, nearly grey one covering 12% that is lighter than what is under it
   (a sheet on a desk). Four-sided paper or board is left out whole, and so
   is a four-sided, plain, shaded one (a board's frame, a desk). Any other
   surface keeps its outline, less the parts on the picture's border, unless
   it fills 90% of the drawing.

   A shaded, plain (OKLab chroma up to 0.06), four-sided surface that
   touches at most one side of the drawing is a photo's sheet. One that runs
   off two sides counts only if it is light paper covering 40%. Once there
   is a sheet, a shape that stays within 4% of the sheet's longer side of
   its edge is the setting (the sheet's edge, the board's frame and tray,
   the desk) and goes, and so does text whose middle is off every sheet.
   Pale straight lines (contrast under 0.2, bending under 2%) across 70% of
   the sheet are ruling and margins, and go too.

   Every other fill is judged by its OKLab contrast with the surface, once a
   see-through fill is laid over it:

   - under 0.04 it is unseen and skipped, as is a stroke that faint (wood
     grain);
   - under 0.2 it is a pale wash and gets its outline only;
   - a narrow shape (twice its area over its perimeter at most 20 reference
     pixels) or a small one, such as writing, a wall or an arrowhead, is
     filled solid: strokes along its long axis, up to 3.5 pens wide, and an
     edge;
   - anything else is hatched at about 45°, more sparsely and lightly over
     large areas, and outlined.

   A hatch pattern keeps its slant and spacing, never closer than the
   board's own hatching, and gets no outline. One covering 40% of the
   drawing is its paper. On a photo, hatching stays only where the photo's
   inside is a quarter ink or more. Where the photo is bare, such as a wood
   floor the photo leaves plain, it goes, with no outline in its place.

   Outlines are clipped to the drawing and simplified
   (Ramer-Douglas-Peucker). Hatching joins each scanline to the next while
   they overlap, so a region takes a few long strokes rather than hundreds
   of short ones.

   Pen widths are set for a drawing 600 units across and grow with the
   square root of its size. Outlines of big shapes are up to a quarter
   bolder than details, and hatching is finer than outlines. The picture's
   own line widths are pulled toward a normal pen, thin ones more: a line
   half as wide comes out about 0.7 times as wide, one four times as wide
   about three times (so walls stay bolder than fittings), within 0.8 to 6
   reference pixels. Strokes go to Drawdy as splines, which it draws at
   exactly their width; otherwise it guesses pen pressure from the spacing
   of the points, and one pen comes out 0.8 to 1.8 times as wide. A spline
   swings wide at sharp corners, so `forSpline` adds points there.

   A box, an ellipse or an arrow goes on as Drawdy's own shape or arrow
   (`forms.ts`), as rough as Drawdy's own tools draw them. A closed line of
   four corners is a box when its sides run within 12° of level and upright
   in turn, and the box sits where they run on average: hand-drawn boxes
   lean (8° on one board), while a trapezoid leans 15° or more. A curved
   closed line is an ellipse, or a box with rounded corners, when it keeps
   within 12% of its shorter side of the clean form all the way round (one
   to four pen widths). Rounded corners take at most 30% of the shorter
   side, and a turn over 50° rules out an ellipse, so a hexagon stays as
   drawn. An arrow is a shaft and two barbs at one end, one either side,
   each 15° to 75° off the shaft and at most 60% of its length, meeting
   within a quarter of the shaft's length of its end (one live drawing put
   its head 22% past it). A head drawn as a marker first joins its line
   (`withHeads`) when it is in the line's pen, or both are grey or black. A
   head at each end, a shaft corner sharper than 45°, or a box cut by the
   drawing's edge stays as drawn: Drawdy's arrow has one head and would
   round the corner off. Across 52 saved drawings this found 953 boxes, 136
   ellipses and 46 arrows.

5. Colours (`color.ts`) follow the board's theme, read from the driver's
   styling when a drawing starts. Every grey and black becomes Drawdy's
   adaptive ink (`oklch(0.25 0.005 260)`), dark on a light board and light
   on a dark one, as strong as it stands out from the surface under it: dark
   marker on a whiteboard and white chalk on a blackboard both become
   full-strength ink. It follows later theme changes. Other colours keep
   their hue and move away from the background in OKLab lightness: on the
   dark board (`#18181b`) lightness below 0.6 is squeezed into 0.5 to 0.6,
   which gives the darkest pens 3:1 contrast, the WCAG minimum for graphics;
   on the light board lightness above 0.62 is squeezed into 0.62 to 0.82.

   Pens take the photo's colours where it shows them clearly (`photo.ts`):
   the model often writes a coloured chart in grey, or black writing in
   blue. The driver decodes the picture as it shows, at most 1,024 pixels on
   the long side, mapped point for point onto the drawing. For each line,
   label and small solid mark, the sketcher reads the pixels it covers and
   the background around them, balanced to white so that a tinted board or
   dim light doesn't pass for colour. Ink is what stands 0.06 apart from the
   background in OKLab, or three times the background's own grain if that is
   more. Each ink pixel votes for black, grey or its hue. The model's colour
   is the first guess: if a quarter of the ink has its hue, the photo picks
   only the shade. On plain paper or a whiteboard, grey needs as many votes
   as the commonest colour, since blur washes thin lines out to grey;
   otherwise one colour needs 60%. The pen takes the median of the strongest
   tenth of the winning pixels, so a faded marker still reads as its colour.
   Clear black ink on paper turns a coloured guess into adaptive ink; on a
   coloured area dark ink may be shading, so the guess stays. Too little
   ink, mixed colours, a busy background, big fills and surfaces keep the
   model's colour, and so does every pen if the picture doesn't decode (an
   SVG, or no `OffscreenCanvas`).

   On plain paper or a whiteboard (a background no grainier than 0.1 in
   OKLab), the photo also checks the model's shapes:

   - A fill whose inside is less than a quarter ink is drawn as its outline.
     A small solid mark keeps its fill unless less than 70% of its inside is
     ink and its edge holds a thin line. Fills covering 12% of the drawing,
     pale washes and surfaces stay.
   - A solid mark with fewer than 12 pixels inside is there or not at all.
     One up to four reaches long (24 pixels at 1,024) must match the photo's
     shape: moved by up to a reach, 60% of its pixels are ink, or it goes.
     The model once stamped one made-up block 105 times; the blocks were 0.2
     to 0.7 ink, where all but two real dots were full. A longer mark is a
     line drawn as a thin band, and goes when the ink in and near it comes
     to less than 70% of its size.
   - Each line, and each side of a box with up to six corners, needs ink
     along a quarter of its length, within its half width plus 0.6% of the
     photo's long side (6 pixels at 1,024). Only ink running along it
     counts: ink more than twice its width across is a crossing line or a
     letter. Gaps of up to twice that reach count as ink, so dashed lines
     stay. A line shorter than two reaches goes only if no ink lies near it.
     Text, lines paler than 0.25 from white, and anything on a busy or
     coloured background stay.

   Ink where the word reader read letters is writing, and bears out no
   shape. The letters of a line read at 70% or more fill its box less 15% of
   its height all round. The model often draws a bar, dots or blocks where
   words are, so a line with three quarters of its length on letters goes,
   as does a solid mark with half its inside there, and a shape with two
   thirds of its lines on letters goes whole. Other lines are judged by
   their length off the letters.

   Before that check, a line the model draws through a read line's words
   moves under them (`underline.ts`): 95 lines in 29 saved drawings did,
   most a heading's underline drawn too high. A line moves when it is open,
   its middle lies within the letters' height, it runs along half their
   width or more, and it rises less than a tenth of its run on the letters'
   slant. It goes to a fifth of the letters' height below them, where the
   underlines of ten headings on three photos lie.

   The model sometimes draws one curve three to ten times over. A stroke
   within a quarter of its width of one already drawn goes (`repeats.ts`) if
   it has the same colour, is no wider, no stronger and no more solid, and
   is at least half as wide. A thin line on a thick one, such as a cross on
   a wall, is a detail and stays.

6. Each line of a `<text>` becomes its own handwriting text element. A tspan
   that moves the baseline 0.7 em or more (its own `y`, or its `x` with a
   `dy`) starts a new line; a smaller move is raised or lowered text. One
   line of text keeps the model's OCR text (`data-ocr`), which mends words
   the tspans split or run together, unless a bare quote ends it short of
   the text's own words. When the model closes a tag too soon, its last
   attributes land in the words; a name="value" pair right before a `>` that
   a word follows marks this, and only the words after the last `>` are
   kept. Raised or lowered tspans become superscript or subscript characters
   (x², H₂O) when every character has one. CAD codes become their symbols
   (`<MOD-DIAM>` ⌀, `<HOLE-DEPTH>` ↧). Board text cannot turn: text turned
   up to 17° keeps its anchored edge, and more turned text is laid level,
   centred where it was. The same words written twice in one place go down
   once. A line of 4 words or more that the picture already wrote elsewhere,
   and now writes at 90% of that size or less, goes: the model lost its
   place.

   Drawdy's handwriting font is wider than most picture fonts, so each label
   is fitted to the room its words take in the picture: its `textLength`, or
   0.55 em a character (a full em for CJK), measured with the font's advance
   table. The first text of each size with 3 letters or more sets the scale
   for that size, so the lines of a list match. A label that touches one
   placed before it moves up to 0.8 em sideways or 0.4 em up or down, then
   shrinks to 70%, toward the edge it is anchored by; failing both, it moves
   and shrinks at once within the same limits. A small mark beside a big
   word (an exponent, a degree sign) moves or shrinks, but never both. A
   label that only touches a speck stays. If nothing clears both labels and
   strokes, it clears the labels, over as few strokes as it can. Strokes
   drawn later aren't known yet, so an arrow drawn after a label may still
   cross it.

   A `<text>` line is the next line of the one above when the two share a
   pen, their sizes are within 1.25 times each other, it sits 0.8 to 1.6 em
   below, their anchored edges are within 2.5 em, and no stroke runs between
   them across half the width they share. It then moves and scales with the
   line above, keeps the picture's spacing to it, and never ends up under
   70% of its size. A later label with half or more of its letters on an
   earlier one's, about the same size (within 1.3 times) or sharing 60% of
   its words, is the model writing a note again over itself, and goes if
   clearing can't move it off.

   **Whose words stand** (`words.ts`). The reader seldom skips a word or
   makes one up, and it knows how sure it is, though it may get a letter
   wrong. The model writes fluently but leaves words out and makes others
   up. So:

   - A line the reader is sure of (90%) is written as read as soon as the
     model draws its first shape that is not the paper, with letters 0.62 of
     its box's height, starting 0.15 of that height in from the box's ends.
   - A label of the model's goes where half its width or more lies on such a
     line, or where it says such a line's words again within 1.5 line
     heights.
   - A label of four letters and digits or more goes where the reader found
     no writing at all, not even a box it could not read (`unread`). The
     reader misses a lone letter or number, but not a word: on 14 photos
     this left out 14 labels, none of them on the photo.
   - On a line the reader doubts, the model's label stands and the line is
     dropped if the two share 55% of the shorter one's letters and digits,
     set against the stretch of the longer one most like it. A less alike
     label is the model's own words and goes. The line waits for a label
     that fits, or for the end, when it is written if the reader is 70% sure
     of it or more.
   - In a line that stands, the reader may still doubt a letter: two in
     three of its wrong words had one. The model's label there, as it goes,
     mends a word it spells the same but for doubted letters (as long, the
     same letter wherever the reader was sure, half the word's letters sure,
     one such spelling in the label), and the driver rewrites the text on
     the board (`update-drawdy-elements`). A mended word is settled.

   On three whiteboard photos of 230 to 280 words, the share of the photo's
   words that reach the board spelt right rose from 70%, 59% and 47% with
   the model alone to 90%, 76% and 86%. The share of the board's words that
   the photo has went from 83%, 71% and 62% to 88%, 74% and 87%. Leaving out
   labels unlike a doubted line took away a sixth of the words the model
   made up and a sixth of those lost, for an eighth more misspelt; any share
   from 50% to 65% scores within a tenth of a point of 55%.

   The model also writes words twice, as pen strokes shaped like letters and
   then as text on the same spot, so `lettering.ts` leaves the strokes out.
   A shape looks like writing when it has 4 or more strokes, two in three of
   them no bigger than a letter (48 units on a 1024 canvas), and a quarter
   of its ink or more bends or runs another way than the rest. Strokes spell
   a label when half their ink, and two in three of them, lie on its letters
   (within half an em of its ends and a quarter em above or below), each at
   most 1.5 em across, and the label has 2 letters or digits or more. Such a
   shape waits: a label that lands on it drops it, and it is drawn once 3
   more elements go by with no label on it, once 8 such shapes wait behind
   it, or at the end. Arrowheads, ticks, checkboxes and crosses take too few
   strokes, and hatching and dashes run one way, so none of them waits. On a
   read line the model may write a word a letter at a time, 2 or 3 strokes
   to a shape: the third such shape on one line, or one that looks like
   writing, drops those that wait and each one after.

7. The driver adds strokes in batches every 350 ms, grouped by one `groupId`
   and tagged in `meta.drawThis`. Each batch is one undo step.

**A stuck model.** `src/lib/draw/loops.ts` watches for five signs:

- **Copies.** 8 copies of one element in its last 60, or 2,000 characters of
  copies back to back. Real pictures have up to 6 copies and runs under
  1,000 characters. Two elements are copies when they match with names such
  as `id` and `class` dropped, and numbers one unit apart on a 1024 canvas
  taken as the same. So `note2`, `note3` and so on with one shape are
  copies, but a list's checkboxes and a table's rows are not.
- **The same spot.** Six of the last 12 shapes trace the same lines: 80% of
  each within about two units of the other, on a grid of two-unit cells
  (`ink.ts`). A part of a shape, or a shape around it, is not the shape
  again, so nested boxes and hatching pass. Shapes under 8 units or over a
  third of the canvas, text and `<use>` don't count. Real pictures put at
  most 3 shapes on one spot. A shape with no fill and no stroke counts only
  with others like it, unless a `<style>` sheet may paint it.
- **A row of one squiggle.** Six copies of one small stroke along a line,
  packed like letters: text written as one squiggle over and over.
  `glyphs.ts` takes the strokes that could be letters: open, 5 to 48 units
  across, turning 240° or more in all, neither straight nor all square, and
  not starting where the last one ended. Two are copies when nine in ten
  points of each lie within 1.5 units of the other. Stars, checkboxes,
  bricks, ticks, arrowheads and scalloped edges pass. Real pictures have at
  most 2 copies along a line.
- **One endless tag.** A tag runs past 3,000 characters (real ones stay
  under about 1,500). Sooner, a shape's tag past 1,000 characters is checked
  every 500: if its line reached fewer than 4 new grid cells in the last 500
  characters, the model is going over the same curve. Real long tags reach
  24 or more.
- **Nothing drawn.** 16,000 characters with nothing drawn, counting from the
  last thing drawn or the end of `<defs>`. Notes and plans stay under about
  2,500, but a font of glyphs in `<defs>` can run to 13,000. Sooner, 4
  `<use>`s among the last 120 elements that copy an `id` the SVG doesn't
  have: the model is writing with shapes it only imagines. Real pictures
  have at most 1.

The driver then cuts the SVG back to just before the trouble and has the
model carry on with that SVG as the start of its answer. To leave the rut,
it samples 0.3 hotter on each retry at one place, for its first 200 tokens
only: a whole drawing at 0.5 or more comes out as scribbles. After copies or
the same spot, one copy stays. A row of squiggles goes whole, with any small
strokes just before it on the line, so the model can write the words as
text. After copies of shapes never made, the cut goes before the run of
`<use>`s. A cut inside `<defs>` closes it, so the model has to draw next;
after copies there, the whole set of shapes named alike but for a number
goes, as the model was making up a font of blocks to stamp in place of
writing. When nothing gets drawn, the cut goes before the first child that
copies an earlier one, or after the last thing drawn.

An endless tag that holds a shape's line is ended, not cut away: cut back to
the last whole step before it went round, or to 1,500 characters, and
closed. Set back to before the tag, the model wrote it again. In `<defs>`
the tag goes whole.

The driver stops at the third cut running at one place, or the seventh in
all (`RETRY` in `loops.ts`). A cut is at the same place as the last when it
falls under 1,000 characters on from it: the gaps seen were 94 characters,
or 6,000 and more. A new attempt's sketcher reads the kept SVG to catch up
and draws none of it again. It is told the read lines are on the board, or
it would write them a second time.

One sign needs no retry. Stuck on one step, the model writes point after
point the same step apart until its line would leave the picture. `runon.ts`
cuts such a line where the even steps begin: 8 steps or more, each within a
tenth of the last one's length, that end where one more step would leave the
picture. Real straight edges traced in even steps, up to 11 in 210 saved
drawings, end inside the picture.

**Placement.** The drawing gets the picture's size and goes to its right,
top-aligned, 8% of the picture's size away. Anything in the way pushes it
further right (frames don't count, their contents do). The camera then
frames both.

**Live feed.** Under its status line, the panel logs the drawing: one line
for each thing that happens, made where it happens. Nothing is made up and
nothing comes on a timer. The sketcher reports what it reads and decides
through the `onEvent` hook, with the event types in
`src/lib/draw/events.ts`. The planner tells the sketcher how it drew each
fill, or why it left something out, through `onHow` (`PlanHow` in
`plan.ts`). The driver (`run.ts`) adds the engine's side (the model loading,
lines of writing found, the picture's size, the temperature, the prompt's
length, the speed every 3 seconds) and its own (retries, batches, the
summary).

`src/lib/feed.ts` turns each event into a line with a kind tag (`model`,
`svg`, `text`, `photo`, `skip`, `loop`, `board` or `error`), which the panel
colours from the theme. All the wording lives there, tested in
`feed.test.ts`. It builds lines only from the events' numbers and words,
never from the engine's messages, which can hold URLs and file names, so the
feed never names a model. The driver stamps each line with the time since
the drawing started and sends new ones with each progress report, at most
every 300 ms, folding any past 6 element lines into one ("+12 more: 40
strokes, 3 labels"). Each line gets one row of about 32 characters after the
time and kind, and a test holds the common lines to that; a longer one ends
in an ellipsis and shows whole on hover. The panel keeps the newest 200
lines. Without a hook the sketcher builds no events; with one, a drawing
takes under a millisecond longer. The status line counts strokes and labels
as the feed's summary does: "Done · 195 strokes, 49 labels in 7:07".

**Tuning.** `npm run render -- <out-dir> <file.svg>...` streams SVG files
through the sketcher in random chunks and renders each beside its drawing as
PNGs, with stroke counts and timings. Add `--theme light`, `--aspect 1.5`
for a 3:2 source, `--photo source.jpg` to take pens from the photo (it shows
in place of the SVG and sets the aspect), and `--reading reading.json`, a
saved `debug/reading`, to write the word reader's lines. On 87 sample SVGs a
drawing takes a median of 4 ms to plan (35 ms at most) and 330 strokes
(2,400 at most). Checking it against the photo adds 10 to 30 ms, spread over
the drawing.

## Development

```bash
npm install
npm run dev          # dev server with hot reload (see "Test locally")
npm test             # Jest
npm run typecheck
npm run build        # dist/a-drawthis.drawdyx
npm run check        # reproduce the marketplace build
npm run preview      # serve the marketplace build to Drawdy
npm run icons        # rebuild src/shared/icons.ts and app-icon.ts
npm run render -- out a.svg b.svg   # preview SVG files as strokes
```

`assets/icon.png` is the app icon's source artwork, 256 px and under the
marketplace's 256 KB limit. Run `npm run icons` after replacing it.

**Code style.** Functional TypeScript: a pure core in `src/lib/`, factory
functions and closures instead of classes, and imperative code only at the
edges (message wiring, DOM, numeric inner loops). The marketplace allows no
npm imports at runtime, so the helpers and icons are local. Relative imports
use `.ts` extensions, so scripts and tests run on Node 24 without a build
step.

## Publishing

- `driverId` is `a.drawthis`: namespaced, and clear of the reserved
  `drawdy.` prefix.
- Run `npm run check`, push to a public GitHub repo, then `drawdy login` and
  `drawdy submit`; follow progress with `drawdy submissions`.

## Limitations

- Needs WebGPU (Chrome or Edge 113+ on a computer). Safari and Firefox run
  webviews on Drawdy's main thread, so drawing there would make the board
  stutter.
- The first run downloads 2.7 GB (3.7 GB without `shader-f16`).
- Fills are drawn as strokes: Drawdy's freehand strokes have no fill.
- Colours are picked for the theme at the moment of drawing. Greys and
  blacks follow later theme changes; other colours do not.
- Pens take the photo's colour only where the model's line or label lies on
  the ink. A label across several lines of writing, a line over several
  inks, or a line the photo washes out almost to grey keeps the model's
  colour.
- The photo drops a made-up line only where no ink runs along it. A zigzag
  beside a real chart line stays, and so do tick marks through writing the
  word reader was unsure of. Made-up fills on real ink stay too, unless they
  are small and the ink under them has another shape.
- Rotated pictures are drawn unrotated, at their unrotated size.
- Turned text is laid level, so long turned labels can overlap their
  neighbours.
- Labels keep clear of strokes drawn before them, not after.
- The word reader gets a letter wrong now and then, most often in numbers
  ("8.5" for 18.5) and in small or blurred writing. A line it is sure of is
  written as read all the same, unless the model spells the word right but
  for a letter the reader doubted. It reads print and neat handwriting; a
  scrawl it doubts is left to the model.
- The model now and then misreads a word, leaves out a line, or writes words
  as pen strokes. Strokes under a label go only when 4 or more lie on its
  letters, so a stray letter or two can stay.
- A shape that looks like writing shows up a few elements late, while the
  sketcher waits to see whether the model writes its words as text too.
- The model sometimes makes up a font of tiny shapes and writes numbers such
  as "#1" with `<use>`s of it, which draw as small marks. Nothing tells such
  a row apart from rating stars or dots, so it stays.
