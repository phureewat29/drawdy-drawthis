# Changelog

## 1.0.3

- The setup screen says that a model redraws the photo, and its button
  reads **Download model**.

## 1.0.2

- transformers.js now loads through an import map that pins its hash, so
  the browser itself refuses any other file. If it cannot load, reload the
  page to try again.

## 1.0.1

- Every download now goes through one request that fetches only the
  model's and word reader's pinned files and transformers.js, and refuses
  any other address.

## 1.0.0

- First version. Select a photo of a whiteboard, a page of notes, a CAD
  drawing or a floor plan, and watch it get redrawn beside it with freehand
  strokes, live, as its picture model writes.
- Nothing to set: each part of the picture is drawn the way it needs. Lines
  keep their weight, narrow filled shapes such as writing and walls are
  filled in, strong areas are hatched and pale ones outlined, and a
  picture's own hatching keeps its slant and spacing where the photo shows
  it. The paper or board, its frame, the desk and a notebook's ruled lines
  are left out, and so are marks too faint to see.
- Leaves out lines the photo doesn't show, on plain paper or a whiteboard. A
  line the model draws twice goes down once, and words it writes both as pen
  strokes and as text go down once, as text. Bars, dots or blocks it draws
  in place of words read from the photo are left out, a small solid mark
  must match the shape of the photo's ink, and an underline it draws through
  a heading goes under it.
- Reads the photo's writing first, in a few seconds, with a word reader of
  its own. Lines it is sure of go on the board at once, as text, where the
  photo has them; the model writes the ones it doubts, where its words are
  like the letters read there. Words nothing like them are left out as made
  up, and so are words where the photo has no writing. A doubtful line left
  without words is written at the end. A word with a letter the reader
  doubts is corrected on the board when the model spells it the same but for
  that letter. Strokes the model draws over a read word, a letter at a time,
  are left out. Words beside a checkbox, a bullet or an arrow start after
  it, not on it.
- Text becomes handwriting text, sized so words don't overlap, with raised
  and lowered numbers written as x² or H₂O and CAD symbols such as ⌀. A note
  written over several lines keeps its lines and the space between them.
- Pens suit the board's theme. Black, grey and white chalk become Drawdy's
  own ink, so they show on light and dark boards alike; other colours are
  lightened or darkened just enough to show. Where the photo shows a pen's
  colour clearly, the drawing takes it.
- Even pen widths. Pens grow gently with the picture's size, and a stroke
  keeps its width from end to end.
- Boxes, circles and arrows go on the board as Drawdy's own shapes and
  arrows, so they move, resize and restyle as one. A hand-drawn box that
  leans a little still counts.
- When the model goes round in circles, even with a new name on each copy,
  keeps drawing over the same spot, even inside one long line, scribbles a
  line of text as one squiggle over and over, or writes on with nothing to
  draw, even copies of shapes it never made, it is set back to just before
  to carry on, up to two times at one place and six in all. A line it runs
  on with, step after even step to the picture's edge, is cut where those
  steps began.
- A simple panel: **Draw This!**, then **Stop** or **Remove**. Right-click a
  picture for **Extension → Draw This!**.
- A live log under **Stop** shows each step of a drawing as it happens: the
  model loading and writing, each line and word it reads and what that
  becomes, the lines of writing read from the photo, what it leaves out and
  why, and each batch it adds to the board.
- The picture model and word reader download once, resume if interrupted
  and can be removed from the panel.
