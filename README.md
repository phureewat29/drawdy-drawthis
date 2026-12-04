# Draw This!

**Select a picture and watch it get redrawn beside it, stroke by stroke.**

Draw This! looks at a picture on your board and draws it again next to the
original, by hand: outlines, hatching or paint, and handwritten labels for
any text it reads. The drawing appears live, a shape at a time, and every
stroke is an ordinary Drawdy pen stroke you can move, recolour or erase. It
runs in your browser.

## Made for

- **Whiteboard sessions**: turn a screenshot, chart or photo into a sketch
  you can mark up.
- **Diagrams and charts**: redraw a pasted figure in the board's own
  hand-drawn look, with its labels as editable text.
- **Teaching and explaining**: draw a picture out in front of everyone,
  then annotate it.
- **Just for fun**: see how your photo looks as a hatched drawing.

## How to use it

1. Select a picture on the board.
2. Click the **Draw This!** button on the right edge of the board.
3. Pick a style and press **Draw it**.

The drawing appears to the right of the picture, at the same size, in a
free spot. Press **Stop** at any time; what is drawn so far stays. When it
is done, **Remove** takes it off the board.

You can also right-click a picture and choose **Extension → Draw This!**. It
draws in the style you last picked.

Select something other than a single picture, such as a few shapes, and
Draw This! redraws how the selection looks.

## Styles

- **Sketch**: outlines only, like a pencil sketch.
- **Hatch**: outlines, with diagonal hatching to fill the shapes. The default.
- **Paint**: dense strokes that fill every shape with its colour.

## Colours

Draw This! picks pens that show on your board. It tells drawings and photos
apart by itself:

- In a **drawing**, such as a diagram, chart or line art, black and grey
  become Drawdy's own ink: dark on a light board, light on a dark one. It
  follows the board if you switch themes later.
- A **photo** keeps its colours. Any that would vanish into the board, such
  as deep shadows on a dark board, are lightened just enough to show, and a
  large area the board already shows, such as a black night sky on a dark
  board, is left out.

## Getting started

The first time, Draw This! asks to download its picture model, about 2.5 GB.
It downloads once and stays on this device, so later sessions start right
away. An interrupted download picks up where it stopped. To free the space,
click **Remove download** at the bottom of the panel.

## Good to know

- Needs WebGPU: use an up-to-date Chrome or Edge on a computer. A computer
  with 16 GB of memory works best.
- A diagram takes about a minute to draw. A detailed photo can take 15
  minutes or more, though its main shapes appear in the first few: press
  **Stop** whenever you have enough. The first drawing of a session also
  waits for the model to load.
- The drawing's strokes are grouped: click one to select them all.
- Undo removes the drawing a few strokes at a time, in the batches they
  arrived in.
- The model gives its memory back after 15 minutes without a drawing.

## Permissions

- **Board**: to read the selected picture and add the drawing.
- **Interface**: for the panel, its button and the right-click menu.
- **Storage**: to keep the download on this device. If you deny it, Draw This!
  still works, but downloads the model again each session.

## Privacy

Your pictures never leave your browser. The only network requests download
public files once: the picture model from Hugging Face, at a fixed version,
and its runtime from jsDelivr, checked against a pinned fingerprint.

For how it works and how to build it, see the
[developer guide](docs/development.md).
