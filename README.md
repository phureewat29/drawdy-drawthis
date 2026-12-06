# Draw This!

**Turn a photo of your notes into a drawing you can edit.**

An extension for
<a href="https://drawdy.io"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/drawdy-logo-dark.svg"><img src=".github/assets/drawdy-logo-light.svg" alt="Drawdy" height="22"></picture></a>,
the free whiteboard where people and AI draw together.

Take a photo of the whiteboard after a meeting, or of a page in your
notebook, and put it on your Drawdy board. Draw This! draws it again beside
the photo, one stroke at a time, while you watch. Lines become pen strokes
you can move and recolour, boxes, circles and arrows become Drawdy's own,
and words become text you can edit.

<p align="center"><img src=".github/assets/demo.gif" width="480" alt="A photo of a whiteboard about 10X content is selected on a Drawdy board and Draw This! is pressed. Its title, checklist, mind maps and chart are drawn again beside it, stroke by stroke, while the panel logs each step."></p>

## How it works

![1. Select a photo: a whiteboard, a page of notes, a sketch or a floor plan. 2. Press Draw This!: it draws the photo again beside it, stroke by stroke, on your board. 3. Edit what it drew: lines are pen strokes and words are text, so you can move, recolour or retype them.](.github/assets/how-it-works.png)

## Made for

- **Whiteboard notes**: bring a meeting's notes, boxes and arrows onto your
  board, ready to edit.
- **Paper notes and sketches**: a page of a notebook, or a sketch on the
  back of a printout.
- **Floor plans and CAD drawings**: walls stay bold, dimension lines stay
  fine, and room names and sizes become text.
- **Chalkboards and diagrams**: formulas, graphs and labelled figures,
  redrawn in the board's hand-drawn look.

## What it does

### Draws it again, beside the photo

Select a picture and press **Draw This!**. The drawing appears to the right
of the photo, at the same size, and fills in as you watch. A page of notes
takes about a minute. Press **Stop** at any time and keep what is drawn so
far. **Remove** takes the drawing off the board.

### Strokes you can move, words you can edit

Every line is an ordinary Drawdy pen stroke: move it, recolour it or erase
it. Boxes, circles and arrows become Drawdy's own, so you can resize a box
or point an arrow somewhere else. Every word is text, so double-click one
to fix it. A note written over
several lines keeps its lines and the space between them. Raised and
lowered numbers stay that way, as in x² or H₂O, and CAD symbols such as ⌀
come through.

Lines keep their weight, so a plan's walls stay bold and its dimension
lines fine. Areas in a strong colour are hatched. Pale ones, such as a
room's floor, get an outline.

### Reads the words first

Before it draws, Draw This! reads the photo's writing with a word reader
of its own, which takes a few seconds. The lines it is sure of go on the
board at once, as text, where the photo has them. The picture model then
draws the rest and writes the words the reader was unsure of. Words of
the model's that are nothing like the letters the reader saw there are
left out: the model made them up. So are words of four letters or more
where the reader saw no writing at all. A doubtful line left without words is
still written at the end. Where the reader doubts one letter of a word and
the model spells the word the same but for that letter, the word on the
board is corrected.

### Leaves out what's around the notes

Draw This! skips the paper or whiteboard itself, its frame, the marker
tray, the desk and a notebook's ruled lines. It skips marks too faint to
see, such as wood grain, too.

On plain paper or a whiteboard, it checks each line against the photo and
leaves out any line the photo doesn't show. Bars, dots or blocks the
picture model draws in place of words it has read are left out, and a line
it draws through a heading goes under the heading, where the photo has it.
A line the picture model draws twice goes onto the board once. A line it runs on with, step after even
step to the picture's edge, is cut where those steps began. A word it
writes both as pen strokes and as text goes on once, as text.

### Picks pens that show

Black and grey become Drawdy's own ink: dark on a light board and light on
a dark one, and it follows if you switch themes. White chalk becomes the
same ink. Other colours keep their hue, made lighter or darker just enough
to show.

Where the photo shows a pen's colour clearly, the drawing takes that
colour, so red marker comes out red.

### Shows what it is doing

While it draws, a live log under **Stop** lists each step as it happens:
the model loading and how fast it writes, the lines of writing read from
the photo, each line and word the model draws and what that becomes, what
it leaves out and why, and each batch of strokes it adds to the board. The log stays when the drawing ends, until you draw
again or press **Remove**.

### Try again if it slips

Now and then it misreads a word or leaves out a line. Fix it by hand, or
press **Draw This!** again: each attempt comes out a little different.

## Getting started

1. Open a board on [Drawdy](https://drawdy.io) and click the **Draw This!**
   button on its right edge.
2. The first time, it asks to download its picture model and word reader,
   about 2.7 GB. This happens once; after that it opens right away. If the
   download stops, it picks up where it left off.
3. Select a photo on the board and press **Draw This!**.

You can also right-click a picture and choose **Extension → Draw This!**.

## Good to know

- Needs WebGPU: use an up-to-date Chrome or Edge on a computer. It works
  best with 16 GB of memory.
- A busy picture, such as a full CAD sheet, can take 10 minutes or more,
  but its main shapes appear in the first few. Press **Stop** when you have
  enough.
- The first drawing of a session also waits for the model to load.
- Select something other than one picture, such as a few shapes, and it
  redraws how they look.
- The drawing's strokes are grouped: click one to select them all.
- Undo takes the drawing away a few strokes at a time, in the batches they
  arrived in.
- If the model starts going round in circles, or writes on with nothing to
  draw, Draw This! sets it back to just before and lets it carry on. A
  line it cannot end is ended for it. After two tries at one place, or
  six in all, it stops there.
- The model gives its memory back after 15 minutes without a drawing.
- To free the 2.7 GB, click **Remove download** at the bottom of the panel.

## Permissions

- **Board**: to read the selected picture and add the drawing.
- **Interface**: to show its panel, button and menu.
- **Storage**: to keep the download on your device, so it happens only
  once. If you deny it, Draw This! still works, but downloads again each
  session.

## Privacy

Draw This! reads your photos on your own computer and sends them nowhere.
Its only network requests download public files once: the picture model
and the word reader from Hugging Face, each at a fixed version, and their
runtime from jsDelivr, checked against a pinned fingerprint.

Building or curious how it works? See the
[developer guide](docs/development.md).

MIT licensed.
