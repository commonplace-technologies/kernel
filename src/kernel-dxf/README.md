# @commonplace-technologies/kernel-dxf

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: DXF import and export for flat
drawings. Experimental in 0.1.

[What to expect from kernel-dxf](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-dxf/EXPECTATIONS.md)
says, in plain terms, what the package reads and writes, what it leaves out
or cannot draw, and how it is tested.

DXF is the drawing exchange format AutoCAD introduced in 1982. Laser cutters,
CNC routers, plotters and almost every CAD program read it.

- **Export** writes a flat drawing as a DXF file. A page of a paper model
  comes out with its true curves: a can's lid is a CIRCLE, a cone's rim an
  ARC, a flat ellipse an ELLIPSE, and a curved edge with no closed form a
  SPLINE within a micron per meter of the part. No curve is written as
  points along it.
- **Import** reads a DXF file's model space as a flat drawing, and can draw
  it into a kernel model, where a closed outline becomes a face you can
  push into a solid.

```ts
import { Model, loadKernel, paperModel } from '@commonplace-technologies/kernel';
import { paperPageDxf, writeDxf, readDxf, drawDxf, PAGE_DXF_TEXT_BY_KIND } from '@commonplace-technologies/kernel-dxf';

await loadKernel(); // once, before the first call

// Export: each page of a paper model, in millimeters.
const paper = paperModel(model);
const written = writeDxf(paperPageDxf(paper.pages[0]));
if (written.ok) save(written.text); // written.ledger says what moved on the way out, such as a line weight
// Seam numbers on a layer of their own; guides left out; cuts at a hairline.
const toCutter = writeDxf(paperPageDxf(paper.pages[0], {
  layers: {
    ...PAGE_DXF_TEXT_BY_KIND,
    line: (l) => (l.layer === 'guide' ? null : l.layer === 'cut' ? { name: 'cut', color: 1, lineWeight: 0 } : l.layer),
  },
}));

// Import: read a file, then draw it into a model.
const read = await readDxf(fileText); // the file's text, or its bytes as a Uint8Array
if (!read.ok) throw new Error(read.message);
const plan = new Model();
const drawn = await drawDxf(plan, read.drawing); // one step of plan's history
// drawn.notDrawn counts what could not be drawn exactly; read.ledger what was not read.
```

- `writeDxf` writes AutoCAD 2000 DXF (`AC1015`), in the drawing's unit:
  LINE, CIRCLE, ARC, ELLIPSE, SPLINE (rational when weighted), LWPOLYLINE
  with bulges, and TEXT, each on its layer, with the layer's color and line
  type.
- `paperPageDxf` puts each line type of the page on its own layer: `cut`
  (red), `mountain`, `valley`, `flat`, `fold`, `score`, `guide`,
  `registration` and `text`, the names the SVG pages use. A tile page's
  parts are drawn whole, not cut at the tile's edge. `layers` chooses
  each item's layer instead, for a cutter's tool layers or a drafting
  standard: `line` from a line's type (and a fold's angle, a flap's base),
  `text` from a text's kind; return a name, a layer with its look, or
  `null` to leave the item out. `PAGE_DXF_TEXT_BY_KIND` puts part numbers
  (`text-part`) and seam numbers (`text-edge-id`) on layers of their own.
- A layer may carry `lineWeight` (millimeters, written as the nearest
  standard DXF weight) and `plot: false` (shown, never printed); `readDxf`
  reads both back.
- `readDxf` reads ASCII and binary DXF from R12 on: LINE, CIRCLE, ARC, ELLIPSE,
  SPLINE, LWPOLYLINE and POLYLINE (with bulges), TEXT and MTEXT, and
  INSERT, with each block placed: moved, scaled, turned, mirrored, nested,
  and in rows and columns. A circle that an INSERT scales unevenly becomes
  an ellipse. Entities out of the drawing's plane, hatches, dimensions and
  other types are counted in `skipped`, not read. Pass a binary file as
  its bytes, not as a string.
- `drawDxf` draws a drawing in the plane `z = 0`, in meters, with the
  kernel's own drawing verbs: lines, polylines (their bulges as arcs),
  circles, arcs, whole ellipses, and splines of degree 1 to 3 as cubic
  Béziers. Ends that meet weld, and a closed loop becomes a face. An
  elliptic arc short of a whole turn, or a rational spline, is counted in
  `notDrawn`, not drawn. A unitless drawing is read as millimeters unless
  you say otherwise.
- Tested against an independent reader: every file the tests write is read
  by [ezdxf](https://ezdxf.mozman.at) in its strict mode, audited, and
  checked entity by entity on every pull request.

`@commonplace-technologies/kernel` is a peer dependency.
