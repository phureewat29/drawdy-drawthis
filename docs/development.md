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
   press **Download (2.7 GB)**. The files come from Hugging Face and jsDelivr
   and are kept in your browser for drawdy.io, so later reloads skip this
   step. Then select the picture and press **Draw This!**.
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
   as `debug/svg`, what the model wrote from each cut on, when it got
   stuck, as `debug/cuts`, what the word reader read as `debug/reading`
   (the picture's size and each line's box, words, sureness and doubted
   letters), and its live feed as `debug/feed`: an array of `{ t, kind, text }` under `feed`,
   exactly as the panel showed it, with `t` in milliseconds since the
   drawing started. Read them back the same
   way, or delete the entry when done:

   ```js
   const db = await new Promise((ok) => (indexedDB.open("drawdy-driver-kv").onsuccess = (e) => ok(e.target.result)));
   db.transaction("kv", "readwrite").objectStore("kv")
       .put({ id: "a.drawthis\0debug", driverId: "a.drawthis", key: "debug", payload: { on: true }, updatedAt: Date.now() });
   // later: db.transaction("kv").objectStore("kv").get("a.drawthis\0debug/svg").onsuccess = (e) => console.log(e.target.result.payload.svg);
   // and:   db.transaction("kv").objectStore("kv").get("a.drawthis\0debug/feed").onsuccess = (e) => console.table(e.target.result.payload.feed);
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
      panel UI + picture model and word reader on WebGPU (src/webview/)
```

A drawing has two sources. The word reader reads the photo's lines of
writing first, in a few seconds. The picture model then draws the photo as
SVG, words included. The sketcher turns the SVG into strokes as it arrives
and settles, line by line, whose words go on the board.

**Model.** An image-to-SVG vision-language model: a vision encoder reads the
picture as a 2048 × 2048 square, and a small mixture-of-experts decoder
writes SVG markup for it. Draw This! runs an ONNX build of it on transformers.js 4.3.2,
pinned to a revision (see `MODEL` in `src/shared/protocol.ts`). On GPUs with
`shader-f16` it loads half-precision weights (2.5 GB); elsewhere, full
precision (3.5 GB). There is no WebAssembly fallback: a model this size is
too slow without a GPU.

**Word reader.** Two small models, Apache-2.0 licensed, as plain ONNX files
on the same runtime, each pinned to a revision (see `READER` in
`src/shared/protocol.ts`): a detector that marks where the writing is
(62 MB) and a recogniser that names the letters along one line (77 MB).
They come with the same one-time download, 139 MB in all. The webview
only lays the picture out as each model reads it and hands back the
answer (`src/webview/reader.ts`); the driver works out the lines and the
words (`src/lib/read/`, `src/driver/reader-client.ts`), so that part is
plain code under test:

1. The driver asks where the writing is. The detector reads the picture
   at its own size, scaled up when its short side has under 736 pixels
   and down when its long side has over 2,000, and answers with a map: for each pixel, how likely it lies on
   writing. `lines.ts` boxes each patch of likely pixels as one line,
   with the detector's own reference settings. A box may lean.
2. The driver asks what each line says. `strips.ts` lays every box out
   as a level strip 48 pixels tall, 6 strips to a batch, narrow ones
   first; a box 1.5 times taller than wide or more is turned a quarter
   turn, as writing along a graph's upright axis. The recogniser names a
   letter or a blank at each step along a strip, and `letters.ts` spells
   the line, averages how sure it was of each letter, notes the letters
   it held under 90% likely (the ones it doubts), and keeps how far along
   the line each letter was read.
3. `reading.ts` tidies the lines. Lines under 50% sure go, and so do
   drawn marks read as letters (arrows, boxes, ticks). A lone first letter
   the reader doubts, of another script than the line's words, is such a
   mark too: it spelt a checkbox before English words as α, and the words
   were then written over the box. Sure lines (90% or
   more) whose boxes overlap along one row become one line: the detector
   may split "System design" in two. A lone letter or digit stays only
   when it is sure and stands in a row with sure words, as the 2 of
   "VER 2" does (`rows.ts` holds what a row is).
4. Each line's box is then cut to its words. The detector boxes a
   checkbox, a bullet or an arrow with the words beside it, and the
   recogniser skips it or spells it as a mark; written from the box's
   start, the words would land on the checkbox the model draws. On a
   whiteboard photo's 88 lines of four letters or more, the first letter
   was read 0.42 of the line's height in from the box's start for 82,
   give or take a sixth of the height, and the last a quarter of it
   short of the end for 81. So the box is cut to run from 0.42 of its
   height before the first letter to 0.33 past the last, which leaves a
   box of words alone much as it is, and never to less than a square.
   The whole box still says what row a line is in.

A board of 22 lines read in 3 seconds, one of 92 in 7. Both
readers share one job queue in the webview, so the reader never runs
while the model writes. A reading that fails, is stopped, or hears
nothing from the webview for 2 minutes is given up, and the drawing goes
on with the model's words alone.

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
the model takes the bars for part of the picture. It samples at
temperature 0.2, low enough to keep words and lines exact. Greedy decoding
(temperature 0) is worse: on a photo of a blackboard it drew one letter
over and over. It writes up to 16,384 new tokens and sends the SVG text to
the driver every 100 ms, at about 20 tokens a second, slowing as the SVG
grows: a page of notes or a floor plan takes about a minute, a detailed
picture 10 to 20 (a 38 KB SVG of a landscape took 17), though its main
shapes are down within about 5.

**SVG to strokes** (`src/lib/svg/`, `src/lib/draw/`):

1. A streaming XML tokenizer and document builder report each drawable
   element the moment its tag closes, so strokes appear while the model
   writes. Elements under `<defs>` are kept for `use`, gradients, patterns
   and markers. The tokenizer forgives what models get wrong, such as
   unbalanced tags and stray quotes (`maskurl(#a)">`).
2. The model often declares a square canvas, the padded 2048 square scaled
   down, and draws the picture centred in it. When the canvas is square and
   the picture is not, the centred box with the picture's proportions is
   what maps onto the frame; anything in the bars is clipped away. A canvas
   that gives only its width, or only its height, is taken to be square.
3. The scene reader resolves styles (inheritance, `<style>` sheets with tag,
   class and id selectors, `style` attributes, opacity), transforms, `use`,
   symbols, nested `svg` and markers, and turns
   each element into outlines in board coordinates: paths with arcs and
   curves, flattened within a third of a board unit. A gradient becomes its
   average colour, marked as shaded: photos light their paper and boards
   with gradients. A pattern becomes a light tint of its ink, unless it
   first paints a backdrop over its whole tile (brush ink, cinnabar), which
   makes it that backdrop's colour. A pattern of parallel straight lines
   and nothing else, at half opacity or more (a plan's section hatch, a
   sketch's shading), becomes hatching instead, at the slant and spacing
   its lines take on the board. Fainter lines are texture, such as a page's
   printed rules, and stay a tint.
   A shape with no fill and no stroke colour, whose own style or a group's
   gives it a pen's width, caps, joins or dashes, is a line whose colour
   the model left out: it is drawn in ink, and a photo picks its pen or
   drops it where it shows no ink along it. A shape told `stroke="none"`,
   or hidden, still draws nothing.
4. The planner (`plan.ts`) decides how to draw each shape by itself,
   judging it against the surface under it: white paper at first, then the
   latest whiteboard, sheet or backdrop the picture lays down. A fill
   covering 40% of the drawing is a surface, and so is an opaque, light,
   nearly grey one covering 12% that is lighter than what is under it (a
   sheet on a desk). Four-sided paper or a board is left out edge and all,
   and so is a four-sided, plain, shaded one (a photo's board frame or
   desk); any other surface (water, a field) keeps its outline, less the parts on
   the picture's border, unless it fills 90% of the drawing.

   A shaded, plain (OKLab chroma up to 0.06), four-sided surface that
   touches at most one side of the drawing is a photo's sheet: the paper
   or board the notes are on. One that runs off two sides counts only if
   it is light paper covering 40% (a page shot close). Once there is a
   sheet, a shape that doesn't reach past 4% of the sheet's longer side
   inside its edge is the photo's setting and is left out: the sheet's
   edge, the board's frame and tray, the desk. Text whose middle is off
   every sheet goes too. Pale straight lines (contrast under 0.2, bending
   under 2%) running across 70% of the sheet or drawing are the page's
   ruling and margin, and are left out.

   Every other fill is judged by its contrast with the surface, the OKLab
   distance once a see-through fill is laid over it:

   - under 0.04, it is unseen and skipped; so is a stroke that faint (wood
     grain);
   - under 0.2, it is a pale wash, and gets its outline only;
   - a narrow shape (twice its area over its perimeter at most 20 reference
     pixels) or a small one, such as writing, a wall or an arrowhead, is
     filled solid: strokes along its long axis, as wide as the shape up to
     3.5 pens, and an edge;
   - anything else is hatched at about 45°, more sparsely and lightly over
     large areas, and outlined.

   A hatch pattern is hatched at its own slant and spacing, but never closer
   than the board's own hatching, more sparsely and lightly over large areas
   too, with no outline, as the picture draws none. One that covers 40% of
   the drawing is its paper, judged as above. On a photo, the hatching
   stays only where the photo's inside is a quarter ink or more, as for
   other fills (see below). Where the photo is bare, as in a room the
   picture gives a wood floor that the photo leaves plain, the hatching
   goes and no outline takes its place.

   Outlines are clipped to the drawing's area and simplified
   (Ramer-Douglas-Peucker). Hatching joins each scanline to the next while
   they overlap, so a region takes a few long strokes rather than hundreds
   of short ones.

   Pen widths (`plan.ts`) are set for a drawing 600 units across and grow
   with the square root of its size, so a picture four times as big gets
   pens twice as wide. Outlines of big shapes are up to a quarter bolder
   than small details, and hatching is finer than outlines. The picture's
   own line widths are drawn closer to a normal pen, thin ones more so: a
   line half as wide comes out about 0.7 times as wide, one four times as
   wide about three times as wide (so walls stay bolder than fittings),
   within 0.8 to 6 reference pixels.
   Strokes go to Drawdy as splines, which it draws at exactly their width;
   otherwise it guesses pen pressure from how far apart the points are, and
   the same pen comes out 0.8 to 1.8 times as wide. A spline runs a curve
   through every point and would swing wide at sharp corners, so
   `forSpline` adds points there to hold it to the line.

   A box, an ellipse or an arrow goes on as the board's own shape or arrow
   (`forms.ts`), which moves, resizes and restyles as one, drawn as rough
   as Drawdy's own tools draw them. A closed line of four corners is a box
   when its sides run within 12° of level and upright in turn, and the box
   sits where they run on average: hand-drawn boxes lean (the On-Page
   board's "#1" box leans 8°), while a trapezoid or a parallelogram leans
   15° or more. A curved closed line is an ellipse, or a box with rounded
   corners, when it keeps within 12% of its shorter side of the clean form
   all the way round (one pen width at least, four at most). Rounded
   corners take 30% of the shorter side at most, and a line that turns
   more than 50° at a corner is no ellipse, so a hexagon stays as drawn. An
   arrow is a shaft and two barbs at one end, one either side, each 15° to
   75° off the shaft and no longer than 60% of it, meeting within a
   quarter of the shaft's length of its end: one live drawing put its head
   22% past it. A head drawn as a marker joins its line first
   (`withHeads`) when it is in the line's pen, or both are grey or black.
   A head at each end, or a shaft with a corner sharper than 45°, stays as
   drawn: Drawdy's arrow has one head and would round the corner off. So
   does a box the drawing's edge cuts. Across 52 saved drawings this found
   953 boxes, 136 ellipses and 46 arrows; a live drawing of the heating
   diagram put 20 boxes and 3 ellipses on the board.
5. Colours (`src/lib/draw/color.ts`) depend on the board's theme, read from
   the driver's styling when a drawing starts. Every grey and black becomes
   Drawdy's adaptive ink (`oklch(0.25 0.005 260)`), dark on a light board
   and light on a dark one, as strong as it stands out from the surface
   under it, whether darker or lighter: dark marker on a whiteboard and
   white chalk on a blackboard both become full-strength ink. It keeps
   following the board if the theme changes later. Everything else keeps
   its hue but moves away from the board's background in OKLab lightness:
   on the dark board (`#18181b`) lightness below 0.6 is squeezed into 0.5
   to 0.6, which gives the darkest pens 3:1 contrast, the WCAG minimum for
   graphics; on the light board lightness above 0.62 is squeezed into 0.62
   to 0.82.

   Pens take the picture's own colours where it shows them clearly
   (`src/lib/draw/photo.ts`): the model often writes a coloured chart in
   grey, or black writing in blue. The driver decodes the picture, cropped
   as it shows, at most 1,024 pixels on the long side, and the drawing's
   area maps onto it point for point. For each line, label and small solid
   mark, the sketcher reads the pixels it covers (along a line, inside a
   label's box, inside a mark) and the background just around them. It
   balances that background to white, so a blue or yellow whiteboard and
   dim light don't pass for colour: paper and whiteboards become full
   white, other backgrounds lose only a little of their tint. Ink is
   whatever stands 0.06 apart from the background in OKLab, or three times
   the background's own grain if that is more. Each ink pixel votes for
   black or grey, or for its hue. The model's colour is the first guess:
   if a quarter of the ink has its hue, the photo picks only the shade.
   Grey is a weaker guess on plain paper or a whiteboard: blur and a
   photo's coarse colour wash a thin line or letter out to grey first, so
   there only grey as strong as the commonest colour counts for it.
   Otherwise one colour needs 60% of the ink to win. The pen takes the
   median of the strongest tenth of the winning pixels, so a faded marker
   still reads as its colour, made legible as above. Clear black ink on
   paper turns a clearly coloured guess into adaptive ink; on a coloured
   area, dark ink may be shading, so the guess stays. The model's colour
   also stays where the photo shows too little ink, mixed colours or a
   busy background, and for big fills and surfaces, which the photo is too
   mixed to judge. If the picture doesn't decode (an SVG, or no
   `OffscreenCanvas`), every pen keeps the model's colour.

   The photo also checks the model's shapes, but only on plain paper or a
   whiteboard: a background no grainier than 0.1 in OKLab. The model
   sometimes fills a box or a chart that the photo only outlines. A fill
   whose inside, away from its edge, is less than a quarter ink in the
   photo is drawn as its outline. A small solid mark (writing, an
   arrowhead, a dot) keeps its fill unless less than 70% of its inside is
   ink and its edge holds a thin line in the photo. Fills that cover 12%
   of the drawing or more, pale washes and surfaces stay as they are.

   A solid mark with fewer than 12 photo pixels away from its edge has no
   inside to judge: it is there or not at all. One up to four reaches long
   (24 pixels at 1,024; a reach is defined below) has a shape of its own,
   and the photo must show that shape: with the mark moved by up to a
   reach, 60% of its own pixels are ink, or it goes. The model sometimes
   stamps one made-up block over and over, 105 times in one drawing. The
   lines under the blocks it had put on real drawing filled 0.2 to 0.7 of
   each, most of them under 0.6, where real dots filled all but two. A
   longer mark is a line drawn as a thin band, which bends off the photo's
   line: it goes when the ink in it and within reach of it comes to less
   than 70% of its size.

   Then each line, and each side of a box with up to six corners, needs ink
   along a quarter of its length, or it goes: the model sometimes adds tick
   marks, underlines or whole curves that the photo doesn't have. Ink
   counts within the line's half width plus 0.6% of the photo's long side
   (6 pixels at 1,024), and only where it runs along the line. Ink more
   than twice the line's width across is a crossing line or a letter,
   unless it also runs on along the line, as a wall does. Gaps of up to
   twice that reach count as ink, so dashed lines and a marker skipping on
   the board stay. A line shorter than two reaches is too short to judge
   this way: it goes only if no ink lies near it at all. Text, lines paler
   than 0.25 from white in OKLab, and anything on a busy or coloured
   background stay. Without a photo, nothing changes.

   Ink where the word reader read letters is writing, and bears out no
   shape. The letters of a line the reader is at least 70% sure of fill
   its box less 15% of its height all round. The model often draws a bar,
   a dotted line or a row of blocks where a line of words is, and the
   words' own ink would pass for it. So a line with three quarters of its
   length on read letters goes, and so does a solid mark with half its
   inside there. A shape with two thirds of its lines on letters is
   writing all through, and what is left of it goes too. Any other line is
   judged by its length off the letters: a box's side that crosses a
   heading stays, and a line beside words gets no credit for their ink.

   Before that check, a line the model draws through a read line's words
   goes under them (`src/lib/draw/underline.ts`). In 29 saved drawings 95
   lines ran through read words, most of them a heading's underline drawn
   too high. A line is moved when it is open, its middle lies within the
   letters' height, it runs along half their width or more, and it rises
   less than a tenth of its run, measured on the letters' own slant. It
   goes to a fifth of the letters' height below them, the lower edge of
   the reader's box: on three whiteboard photos, the underlines of ten
   headings lie 0.06 to 0.51 of that height below the letters, within
   reach of there. The photo then keeps the line where it has an
   underline, and drops a bar that stood for the words.

   The model sometimes draws the same curve three, five or ten times over.
   A stroke that lies within a quarter of its width of one already drawn
   is left out, if it has the same colour, is no wider, no stronger and no
   more solid, and is at least half as wide. A thin line on a thick one,
   such as a cross on a wall, is a detail and stays.
6. Each line of a `<text>` becomes its own handwriting text element, at
   its own place. The model writes a wrapped note as one `<text>` with a
   tspan for each line. A tspan that sets its own `y`, or its `x` with a
   `dy`, and so moves the baseline 0.7 em or more, starts a new line; a
   smaller move is raised or lowered text within the line. So a note stays
   wrapped as in the picture, rather than running on as one long line
   across its neighbours. One line of text keeps the model's OCR text
   (`data-ocr`) when it has one, since it mends words the tspans split or
   run together, unless it stops short of the text's own words: a bare
   quote inside it (`data-ocr="How to Create "10X"`) ends it early, and
   then the text's own words, which go on from where it stops, win. For a
   wrapped note the OCR text is just the lines run together, so each line
   keeps its own words. When the model closes a tag too soon, its last
   attributes land in the words (`"Do you want to" textLength="62">"Do you
   want"`); a name="value" pair right before a `>` that the next word
   follows with no space marks this, and only the words after the last `>`
   are kept, unquoted. Speech in quotes, `x > y`, arrows and markup
   written out on purpose (with its own `<`) stay as they are. Raised or
   lowered tspans become superscript or subscript characters (x², H₂O)
   when every character has one, and stay as written otherwise (a fit
   class such as H7). CAD codes become their symbols (`<MOD-DIAM>` ⌀,
   `<HOLE-DEPTH>` ↧).
   Board text cannot turn: text turned up to 17° keeps its anchored edge,
   more turned text is laid level, centred where it was. The same words
   written twice in one place (a shadow, a slip) go down once. A line of 4
   words or more that the picture already wrote elsewhere, word for word,
   and now writes at 90% of that size or less, is left out: the model lost
   its place and copied a line into room other words need. Short labels
   ("Step 1") repeat on purpose, and a picture that names two things alike
   writes them the same size.

   Drawdy's handwriting font is wider than most picture fonts, so each
   label is fitted to the room its words take in the picture: its
   `textLength`, or 0.55 em a character (a full em for CJK). Widths come
   from the font's own advance table. The first text of each size with 3
   letters or more, spaces aside, sets the scale for that size, so the
   lines of a list or a note match; one or two letters say too little of
   how wide the picture's font runs ("W" is nearly three times as wide as
   "i"), so they don't set it. No label shrinks below 70%. A label that still touches a label or stroke
   placed before it moves up to 0.8 em sideways or 0.4 em up or down,
   then shrinks to 70%: toward the edge it is anchored by first, so a
   list's line keeps the list's edge, then about its middle. If neither
   alone clears it, it shrinks and moves at once, within the same
   limits: that fits words that barely fit the bubble or box they sit
   in, and parts a note from one beside it that the model wrote it into.
   A small mark beside a big word only (an exponent, a degree sign) may
   move or shrink, but never both at once: if neither alone parts it from
   the other words, it stays where it is, in the big word's box. A label
   that only touches a speck, a stroke under half an em both ways, such
   as a dot or a stray tick, stays where it is. If nothing clears both,
   it clears the other labels, over as few strokes as it can, since
   words over words read worst. Strokes the model draws later can't be
   known yet, so a label may still end up under an arrow drawn after it.
   The lines of one note move and shrink as one, so they keep their
   size, spacing and left edge, and never push each other.

   The model also writes a paragraph or list as one `<text>` a line. A
   line is taken as the next line of the one above it when the model wrote
   them in one pen (colours close enough to pass for one ink; the photo
   reads each line on its own, so its pens don't count), their sizes are
   within 1.25 times each other, it sits 0.8 to 1.6 of its ems below
   (from where its tall letters clear the baseline above, as in a
   paragraph), the edges they are anchored by are within 2.5 em (a list
   item's hanging indent included), and no stroke runs between them
   across half the width they share (a box's edge, a rule, an
   underline). Such a line
   then sits under the line above as the lines of one note do: it takes
   that line's move and scale, keeps the picture's spacing to it rather
   than being pushed off it. If it has to clear something else, it never
   moves closer to the line above, and it still ends up no smaller than
   70% of its size in the picture.

   The model sometimes writes a note again over itself, read a little
   differently ("what one" over "what ones"). Two labels whose letters
   largely overlap are never right on the board, so the later line is
   left out when clearing can't move it off the words before it and,
   where the picture puts them, half or more of its letters lie under
   theirs, or it covers half of one of them. Only labels of about the
   same size count (within 1.3 times), or labels that share most words
   (60% of the shorter one's): a second reading of the same writing
   comes out the same size or says the same words, while a small degree
   sign or superscript beside a big number sits in its box by right. A
   list's lines, even 0.65 em apart, overlap well under half and stay,
   and a line written again sits less than 0.55 em from the one it
   repeats, so it is never taken for the next line of a paragraph.

   **Whose words stand** (`words.ts`). The reader looks at each line on
   its own: it seldom skips a word or makes one up, and it knows how sure
   it is, though it may get a letter wrong. The model writes fluently but
   leaves words out and makes others up. So:

   - A line the reader is sure of (90%) is written as read, where the
     photo has it, as soon as the model draws its first shape that is not
     the paper or board. Its letters are 0.62 of its box's height, and it
     starts 0.15 of that height in from the box's ends, where the model
     puts the same words.
   - A label of the model's is left out where a line stands as read: when
     half its width or more lies on such lines, or when it says such a
     line's words again within 1.5 line heights of it (the model often
     writes a line a row off).
   - A label of four letters and digits or more is left out where the
     reader found no writing at all, not even a box it could not read
     (the reading keeps those boxes as `unread`). The reader misses a
     lone letter or number, but not a word. In the saved drawings of 14
     photos the rule left out 14 labels, none of them on its board
     ("Thursday", "July", "Control", "To increase the"). What the model
     got right where the reader found nothing was a Y in a box and the
     18, the ° and the .5 of a thermostat, all shorter. On the photo
     with most of them, the share of the board's words that the photo
     has rose by up to 2 points.
   - On a line the reader doubts, the model's label stands and the
     reader's line is dropped, if the two spell much the same: 55% of the
     shorter one's letters and digits, set against the stretch of the
     longer one most like it. A label less like the line is the model's
     own words ("What is that" over "Can I trvst"). It is left out, and
     the line waits for a label that fits, or for the end.
   - A doubted line left without a label is written when the drawing
     ends, if the reader is 70% sure or more. Below that it is mostly
     ticks and arrows read as letters, and any label on it stands.
   - In a line that stands, the reader may still doubt a letter. In lines
     it was sure of, two in three of its wrong words had such a letter
     ("Extermal", "dags"), and one in four of its right ones. The model's
     label there, as it is left out, mends the word if it spells it the
     same but for doubted letters: as long, the same letter wherever the
     reader was sure, a letter or digit where it differs, with half the
     word's letters and digits sure, and only one such spelling in the
     label. The line is on the board by then, so the driver rewrites its
     text there (`update-drawdy-elements`). A mended word is settled: no
     later label changes it.

   On three whiteboard photos of 230 to 280 words, three drawings of
   each, the share of the photo's words that reach the board spelt right
   rose from 70%, 59% and 47% with the model alone to 90%, 76% and 86%.
   The share of the board's words that the photo has went from 83%, 71%
   and 62% to 88%, 74% and 87%. The second photo is blurred. Mending
   brought 2, 4 and 1 of those points, and changed no word for the worse.
   Leaving out labels unlike a doubted line, over eleven drawings, took
   away a sixth of the words the model made up (258 to 213) and a sixth
   of the photo's words that were lost (230 to 191), and left an eighth
   more misspelt (255 to 286): the reader's near miss where the model had
   written a fluent wrong word. Any share from 50% to 65% scores within a
   tenth of a point of 55%.

   The model also writes words twice: first as pen strokes shaped like
   letters, then as text on the same spot. On the board the strokes read
   as scribbles under the label, so `lettering.ts` leaves them out. A
   shape looks like writing when it has 4 or more strokes, two in three
   of them no bigger than a letter (48 units on a 1024 canvas), and a
   quarter of its ink or more bends or runs another way than most of it.
   Strokes spell a label again when half their ink, and two in three of
   them, lie on its letters (within half an em of its ends and a quarter
   em above or below them, as the picture places the text), each no more
   than 1.5 em across, and the label has 2 letters or digits or more.

   The strokes come first, so a shape that looks like writing waits. A
   label that lands on it drops it. It is drawn once 3 more elements go
   by with no label on it (more shapes that look like writing don't
   count, as they are the same line), once 8 such shapes wait behind it,
   or when the SVG ends or the model stops. Strokes written over a label
   placed already go at once. An arrowhead, a tick, a checkbox or a cross
   takes 1 to 3 strokes, and hatching, dashes and a ruler's ticks run one
   way, so none of them waits. Pipes just above a small word lie more
   than a quarter em off its letters, and a ring around a one-letter
   label spells nothing, so both stay. On a page of marker notes this
   leaves out a heading and a box's title, each first written as 13 to 18
   strokes; boards with no words written twice draw just as before.

   A read line is watched the same way, and more closely, since its box
   is the handwriting's own. The model draws some words over it a letter
   at a time, 2 or 3 strokes to a shape: too few to look like writing.
   Such a shape on a read line waits as well. The third on one line, or
   one there that looks like writing, shows the word being written out:
   those that wait go, and so does each one after. One or two alone are
   drawn once their wait is over, as a tick and its box are.
7. The driver adds strokes in batches every 350 ms, grouped by one
   `groupId` and tagged in `meta.drawThis`. Each batch is one undo step.

The model sometimes gets stuck. `src/lib/draw/loops.ts` watches for five
signs of it:

- **Copies.** It writes 8 copies of one element in its last 60, or 2,000
  characters of copies back to back, for a loop that takes many elements
  to come round. Real pictures have up to 6 copies of one element and runs
  under 1,000 characters. Two elements are copies when they match once
  names such as `id` and `class` are dropped, with numbers one unit apart
  on a 1024 canvas taken as the same, inside matching opening tags. So
  `note2`, `note3` and so on with one shape are copies, but a list's
  checkboxes, a table's rows and one symbol used in many places are not.
- **The same spot.** Six of the last 12 shapes drawn trace the same lines:
  at least 80% of each lies within about two units of the other, on a 1024
  canvas. This catches one box drawn again and again a unit or two off,
  which the copy check misses because no two copies have the same numbers.
  A part of a shape is not the shape again, nor is a shape drawn around
  it, so nested boxes, hatching and a box drawn side by side and then whole
  all pass. `src/lib/draw/ink.ts` lays each shape's lines on a grid of
  cells two units wide to compare them. Shapes under 8 units across, such
  as dots, and over a third of the canvas, such as coats of paper, are left
  out, and so are text and `<use>`. Real pictures put at most 3 shapes on
  one spot, such as a brush stroke laid in three tones or a sketchy box
  drawn three times. A shape with no fill and no stroke counts only with
  others like it: the model sometimes writes each line again with
  `stroke="none"`, as SVGs that draw fill and stroke apart do, and then
  moves on. A model that writes only such shapes, over and over, is still
  stuck. With a `<style>` sheet, which may paint them, every shape counts.
- **A row of one squiggle.** Six copies of one small pen stroke sit along a
  line, packed like letters: a line of text written as one squiggle over and
  over instead of words. `src/lib/draw/glyphs.ts` picks out the strokes that
  could be letters: open, 5 to 48 units across, turning at least 240° all
  told, neither straight nor all square, and not starting where the last
  stroke ended. Two strokes are copies when nine in ten points of each lie
  within 1.5 units of the other once their boxes line up. Copies count when
  they sit on one line, each to the right of the last, and half of them or
  more sit no further than 2.5 letter widths from the copy before. So rating
  stars, checkboxes and bricks pass, as they are closed; so do ticks,
  crosses and arrowheads, as they are straight or turn too little, and
  scalloped edges, as each bump starts where the last ended. Real pictures
  have at most 2 copies of a stroke along a line.
- **One endless tag.** A tag runs past 3,000 characters (real ones stay
  under about 1,500). Sooner, a shape's tag past 1,000 characters is looked
  at every 500: if its line has reached fewer than 4 new cells of the ink
  grid in the last 500 characters, the model is going over the same curve
  in one path. Real long tags, such as a row of handwriting or a dotted
  line written as one path, reach 24 new cells or more in every 500.
- **Nothing drawn.** It writes 16,000 characters with nothing drawn,
  counting from the last thing drawn or the end of `<defs>`. Photos of
  notes and plans stay under about 2,500, but a picture's `<defs>` can run
  to 13,000 with a set of glyphs or dozens of gradients, so this only backs
  up the copies. Sooner than that, 4 `<use>`s among the last 120 elements
  drawn that copy an `id` the SVG doesn't have also count: each draws
  nothing, as the model writes from shapes it only imagines, such as a font
  of letters it never made. A `<use>` inside `<defs>` or a pattern doesn't
  count, as it may copy a shape written after it. Real pictures have at most
  1.

A dense whiteboard once kept the model in `<defs>` for 2 minutes 40
seconds, writing the same note over and over under a new `id`, with
nothing drawn; the copy check now stops it 2,500 characters in. A live run
once drew the same few small boxes over and over until someone stopped it;
the same-spot check now stops it 37 seconds sooner, at the sixth pass over
one of them. Other live runs wrote a heading as a row of "$" shapes, and
whole lines as one zigzag over and over; the squiggle check stops them 18
and 45 seconds before someone did. Another made up a font of tiny letters
and set a heading with `<use>`s, half of them of letters it never made,
drawing 5 strokes in 3 minutes; the check for copies of nothing stops it 52
seconds in. The same-spot check once stopped a live run by mistake, as
it drew a chart's axes twice and wrote them bare four times more. Another
SVG drew a box four times and bare three times more, then went on to
finish the board with a note and two lines of text that the cut lost.

The driver then cuts the SVG back to just before the trouble and has the
model carry on from there with that SVG as the start of its answer. To
leave the rut, the model samples 0.3 hotter on each retry running at one
place, for its first 200 tokens, an element or two, then at 0.2 again. The heat used to last
for the rest of the drawing, and it showed: every live drawing of one
whiteboard looped while still in `<defs>`, so all of the board was drawn
at 0.5, and one drawn at 0.8 from its 7,900th character on came out as
scribbles. After copies or the same spot drawn again, one copy
stays. A row of squiggles goes whole, with any small strokes just before it
on the same line, so the model can write the words as text. After copies
of shapes never made, the cut goes before the run of `<use>`s the first of
them is in, which those that copy real shapes go with. A cut inside
`<defs>` closes it, so the model has to draw next. After copies there,
the whole set of shapes named alike but for a number goes
(`number-1`, `number-2` and so on): the model was making up a font of
blocks to stamp in place of writing. Six live drawings of one whiteboard
stamped what a cut left of such a set 4 to 162 times, and none of those
was a shape the photo has. When nothing gets drawn
there, the cut goes before the first child that copies an earlier one, or
else after the last whole child. When nothing gets drawn elsewhere, the cut
goes back to just after the last thing drawn.

An endless tag that holds a shape's line is not cut away but ended: cut
back to the last whole step of its line before it went round (or to 1,500
characters, as long as real tags get), and closed. The model then carries
on after it. Set back to before the tag, it wrote the same tag again:
three times running at one path of dots, which stopped that drawing with
three sections of eight done. Ending the tag also keeps its sound start,
which in another drawing was a chart's two axes. In `<defs>`, where a
shape draws nothing, the tag goes whole.

The driver stops the drawing at the third cut running at one place, or the
seventh in all (`RETRY` in `loops.ts`). A cut is at the same place as the
last when it falls less than 1,000 characters on from it: of the four gaps
seen between cuts, one was 94 characters and the rest 6,000 or more. The
count used to run for the whole drawing. One live drawing spent both
retries in its first 1,200 characters and stopped at its next rut, with
one section of eight drawn.

A new attempt's sketcher reads the kept SVG to catch up, and draws none of
it again. The read lines go on at the first shape drawn on the backdrop,
which a cut may take away: the new sketcher is told they are on the board,
or it would write them all a second time.

One sign needs no retry. Stuck on one step, the model writes point after
point the same step apart until its line would leave the picture: a
chart's line once ran on from the chart to the board's left edge, through
every note on the way. `src/lib/draw/runon.ts` cuts such a line where the
even steps begin. A run-on is 8 steps or more, each within a tenth of the
last one's length of it, that end a line where one step more would leave
the picture. The model also traces a real straight edge in even steps, up
to 11 of them in 210 saved drawings, but those lines end inside the
picture. There the rule cut the two run-ons, of 37 steps and 55, and no
other line.

**Placement.** The drawing gets the picture's size and goes to its right,
top-aligned, with a gap of 8% of the picture's size. Anything in the way
pushes it further right (frames don't count, their contents do). The camera
then frames both.

**Status line.** The panel's status counts what the drawing put on the
board as the feed's summary does, strokes and labels apart: "Done · 195
strokes, 49 labels in 7:07".

**Live feed.** Under its status line, the panel shows a log of the
drawing: one line for each thing that happens, made where it happens. It
makes nothing up and sends nothing on a timer. The sketcher reports what
it reads and decides through the `onEvent` hook in its options, with the
event types in `src/lib/draw/events.ts`: the canvas; each shape, with its
points, what the planner made of it, and its strokes, widths and pens;
each label, with the size the picture writes it, the size it gets and
whether it moved or shrank to clear its neighbours; each line written as
the word reader read it, each label left out for one, as unlike one or
where the photo has no writing, and each word mended; what the photo,
the repeat check and the check for restated words leave out; shapes held in
case a label writes their words again, and whether they were drawn or
left out; a line cut where the model ran on with it; a line moved from
through read words to under them; the loop guard's
cuts; and the end of the SVG. The planner tells the sketcher how it drew
each fill, or why it left a shape or a text out, through `onHow`
(`PlanHow` in `plan.ts`). The driver (`run.ts`) adds the engine's side:
the model loading, how many lines of writing the reader found, the
picture as the model reads it, the temperature,
the prompt's length, when the first text came, the speed every 3 seconds
as text arrives, and the totals. It adds its own side too: retries, each
batch it adds to the board, and the summary.

`src/lib/feed.ts` turns each event into a line with a short kind tag
(`model`, `svg`, `text`, `photo`, `skip`, `loop`, `board` or `error`),
which the panel colours from the theme's tokens. All the wording lives
there, tested in `feed.test.ts`. It builds lines only from the events'
numbers and words, never from the engine's own messages, which can hold
URLs and file names, so the feed never names a model. The driver stamps
each line with the time since the drawing started and sends new lines
with each progress report, at most every 300 ms. Past 6 lines of elements
in one report, it counts the rest into one line ("+12 more: 40 strokes,
3 labels"), so a burst never floods the panel. The panel gives each line
one row, which holds about 32 characters after the time and kind, so the
common lines say what happened in that many (a test checks them); a rare
longer one ends in an ellipsis and shows whole on hover. Without a hook
the sketcher builds no events; with one, it does no work for each point,
and a drawing takes under a millisecond longer in all. The panel keeps the
newest 200 lines, and follows new ones unless you scroll up.

**Tuning.** `npm run render -- <out-dir> <file.svg>...` streams SVG files
through the sketcher in random chunks and renders the original beside the
drawing as PNGs, with stroke counts and timings. Add `--theme light` as
needed, and `--aspect 1.5` for a 3:2 source, so a square canvas is cut to
the picture as on the board. Add `--photo source.jpg` to take pen colours
from the source picture as the extension does; it shows on the left in
place of the SVG and sets the aspect. Add `--reading reading.json`, a
`debug/reading` saved from a drawing, to write the word reader's lines
as the extension does. On 87 sample outputs of the model, a
drawing takes a median of 4 ms to plan (35 ms at most) and needs a median
of 330 strokes (2,400 at most). Reading the photo and checking the drawing
against it adds 10 to 30 ms to a drawing (up to about 70 ms the first
time, before the code warms up), spread over the drawing as the model
writes.

## Development

```bash
npm install
npm run dev          # dev server with hot reload (see "Test locally")
npm test             # Jest: SVG parsing, stroke planning, reading, placement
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
  driver/              selection, placement, drawing runs, the word
                       reader's questions, model storage
  webview/             panel, model engine and word reader: self-contained
                       functions the driver serializes into the webview
  shared/              driver ⇄ webview protocol, icons
  lib/svg/             streaming SVG parser and scene reader
  lib/read/            the word reader's lines, strips, letters and
                       reading
  lib/draw/            stroke planning, hatching, geometry, elements,
                       whose words stand, words written twice, lines run
                       on, the watch for a stuck model and the ink and
                       letters it compares
  lib/                 placement, the live feed's lines, fp and guard
                       helpers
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
- The first run downloads 2.7 GB (3.7 GB without `shader-f16`).
- Fills are drawn as strokes: Drawdy's freehand strokes have no fill.
- Colours are picked for the theme at the moment of drawing. Greys and
  blacks in drawings follow later theme changes; other colours do not.
- Pens take the photo's colour only where the model's line or label lies
  on the ink. A label that runs across several lines of writing, or a line
  that runs over several inks, keeps the model's colour. So does a line
  whose colour the photo washes out almost to grey, as thin chart lines in
  a blurry photo can be.
- The photo can drop a line the model made up only where no ink runs along
  it. A zigzag beside a real chart line finds ink there and stays, and so
  do tick marks through writing the word reader was unsure of. Made-up
  fills that lie on real ink stay too, unless they are small and the ink
  under them has another shape.
- Rotated pictures are drawn unrotated, at their unrotated size.
- Turned text is laid level, so long turned labels can overlap their
  neighbours.
- Labels keep clear of strokes drawn before them, not after: a line the
  model draws later can still cross a word.
- The word reader gets a letter wrong now and then, most often in
  numbers ("8.5" for 18.5) and in small or blurred writing. A line it is
  sure of is written as read all the same, unless the model spells the
  word right but for a letter the reader doubted. It reads print and neat
  handwriting; a scrawl it doubts is left to the model.
- The model now and then misreads a word, leaves out a line, or writes
  words as pen strokes rather than text. Strokes under a label of the
  model's go only when 4 or more lie on its letters, so a stray letter or
  two can stay, and words neither reader wrote as text stay strokes.
- A shape that looks like writing shows up a few elements late, while the
  sketcher waits to see whether the model writes its words as text too.
- The model sometimes makes up a font of tiny shapes and writes numbers
  such as "#1" with `<use>`s of it, which draw as small marks. Nothing
  tells such a row apart from rating stars or dots, so it stays.
