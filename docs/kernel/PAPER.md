---
title: "Paper surfaces"
---

# Paper surfaces

A paper surface bends from flat stock without stretching: a plane, a
cylinder, a cone, or any developable face. Every straight line on it (a
ruling) stays straight when it lies flat, and every length on it is the
length on the page. This kernel makes such faces exactly, knows which of
its faces are paper, and lays them flat with nothing approximated. When a
face cannot lie flat exactly, it says so.

This page walks the workflow: make paper faces, lay them flat, thicken
and cut them, fold sheets on creases, turn solids into nets, and print a
model to cut out. The same ideas without code are in
[How the kernel works, in plain language](HOW_IT_WORKS.md). Every snippet here runs as
`tests/core/integration/kernel-paper-guide.test.ts`. Each section's
snippets run on an empty model made like this:

```ts
import {
    Model, checkFlatFold, develop, draw, fold, foldCurvedCrease, foldLayers, foldUpNet, layOutNet, loadKernel,
    markCrease, offset, paperModel, paperPdf, paperPageSvg, paperPagesPdf, regrain, revolve, skin,
    query, subtract, unfold, viewDrawing,
} from '@commonplace-technologies/kernel';

await loadKernel();
const model = new Model();
const q = query(model);
```

## Make paper faces

`develop` makes one developable face from a rail, a cubic Bézier's four
control points. Its `family` says how the rulings run: parallel to one
vector (a general cylinder), or through one apex (a general cone). With a
`directrix` instead, it makes the tangent developable of that curve: the
surface its tangent lines sweep.

```ts
const sail = await develop(model, {
    kind: 'rail',
    rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]],
    family: { kind: 'cylindrical', offset: [0, 0, 2] },
});
const fan = await develop(model, {
    kind: 'rail',
    rail: [[5, 0, 0], [6, 1, 0], [7, 1, 0], [8, 0, 0]],
    family: { kind: 'conic', apex: [6.5, -3, 0], scale: 0.5 },
});
const twist = await develop(model, {
    kind: 'tangent',
    directrix: [[10, 0, 0], [11, 1, 0], [12, 1, 0.5], [13, 0, 1]],
    farDistance: 0.5,
});
sail.value!.faceId; // the new face
```

Other verbs make paper faces too. A `sector` base raised by `draw.cuboid`
is a cylinder; a profile of straight lines turned by `revolve` is made of
cylinders, cones and flat rings; `offset` and the Booleans keep a paper
face on its own surface ([Verbs, by example](VERBS.md)).

## Lay faces flat

`unfold` lays faces flat (every face by default). Each piece says
whether it is `exact` and its `strain`: 0 for an exact piece. With
`exactOnly`, a face that would have to stretch is refused, never
approximated.

```ts
const panel = await develop(model, {
    kind: 'rail',
    rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]],
    family: { kind: 'cylindrical', offset: [0, 0, 2] },
});
const pattern = unfold(model, [panel.value!.faceId], { exactOnly: true });
const piece = pattern.islands[0].pieces[0];
piece.exact;   // true
piece.strain;  // 0
piece.loops;   // the outline (and any holes) on the page
piece.rulings; // the straight lines the sheet holds, on the page

// One face at a time, from the query.
const one = q.develop(panel.value!.faceId);
one?.ok; // true: this face lies flat exactly

// A ruled face between two lines that are not in one plane is twisted:
// it cannot lie flat without stretching.
const a = await draw.line(model, { points: [[5, 0, 0], [8, 0, 1]] });
const b = await draw.line(model, { points: [[5, 2, 1], [8, 2, 0]] });
const band = await skin(model, { firstRailEdgeId: a.value!.halfEdgeIds[0], secondRailEdgeId: b.value!.halfEdgeIds[0] });
unfold(model, [band.value!.faceId], { exactOnly: true }).refused[0].code; // 'not-exact'
unfold(model, [band.value!.faceId]).islands[0].pieces[0].method;           // 'strips': an approximation, marked so
```

Without `exactOnly`, a face with no exact development is laid out as
strips with score lines, and the piece says `exact: false` with its
strain. `connect: false` gives one island per face; by default faces
that share a straight edge stay hinged in one net.

### Glued seams

A model fitted to a scanned mesh is made of pieces whose surfaces agree
only within a gap. Write each seam between two such pieces with
`glued: { gap }` on both of its half-edges, and give each half its own
curve on its own face; the two halves share their end vertices.
`validate` then checks that the two sides stay within the gap of each
other and of the shared corners, instead of asking for one curve on both
faces ([ADR-308](../decisions/308-glued-seams.md)). `unfold` cuts a
glued seam, because its two sides' flat lengths can differ by up to about
the gap, unless you pass `foldGlued: { within }`: then a run of glued
edges between two faces folds, as one fold of a net, where its two flat
runs match within `within` (model units), and `shortest` leaves shorter
runs cut. `paperModel` takes the same option. `paperModel` numbers a run of glued edges between the same
two faces as one seam, with one row of flap tabs along it, and reports
both sides' flat lengths (`seam.glued.lengths`) and the run's edges
(`seam.run`).

The STL package's `paperFit` makes such a model from a triangle mesh: few
planes, cylinders and cones within a gap of it, joined by glued seams,
ready for `unfold`, with how far the sheet stands from the mesh measured at
every point ([Fitting a mesh with paper
pieces](../../packages/kernel-stl/README.md#fitting-a-mesh-with-paper-pieces)).

## Thicken and cut

A paper sheet pushed to a thickness stays paper: its far side is the
exact offset of the sheet, and the walls between them are ruled. A window
cut through the panel leaves faces on the panel's own surfaces, so every
face still lies flat.

```ts
const sheet = await develop(model, {
    kind: 'rail',
    rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]],
    family: { kind: 'cylindrical', offset: [0, 0, 2] },
});
await offset(model, { mode: 'push', faceIds: [sheet.value!.faceId], distance: 0.05 });

const cutter = new Model();
await draw.cuboid(cutter, {
    base: { kind: 'rectangle', corners: [[1.2, -1, 0.6], [1.8, -1, 0.6], [1.8, 2, 0.6], [1.2, 2, 0.6]] },
    height: 0.8,
});
await subtract(model, { other: cutter });

const parts = unfold(model, undefined, { exactOnly: true, connect: false });
parts.refused.length; // 0: every face of the cut panel lies flat exactly
```

## Grain

A four-sided ruled face has a grain: the direction its rulings run, from
one rail to the other. `regrain` flips it (`faceIds`), carries one face's
grain across its neighbors (`faceId`), or makes the whole model agree
with the faces held (`heldFaceIds`).

```ts
const railA = await draw.line(model, { points: [[0, 0, 0], [3, 0, 1]] });
const railB = await draw.line(model, { points: [[0, 2, 1], [3, 2, 0]] });
const ruled = await skin(model, { firstRailEdgeId: railA.value!.halfEdgeIds[0], secondRailEdgeId: railB.value!.halfEdgeIds[0] });
await regrain(model, { kind: 'flip', faceIds: [ruled.value!.faceId] }); // { kind: 'flip', flippedFaceCount: 1 }
```

## Crease and fold a sheet

Lines drawn across a flat sheet divide it into panels. `markCrease`
records which way each crease should fold, mountain or valley, and how
far; it is intent, not geometry. `checkFlatFold` says whether the crease
pattern can fold flat. `fold` then moves the panels rigidly: every marked
crease part of the way to its mark (`progress`), or named creases to
angles (`angles`), with the rest following as the mechanism makes them.

```ts
await draw.rectangle(model, { corners: [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]] });
const left = await draw.line(model, { points: [[1, 0, 0], [1, 2, 0]] });
const right = await draw.line(model, { points: [[2, 0, 0], [2, 2, 0]] });
const valley = left.value!.halfEdgeIds[0];
const mountain = right.value!.halfEdgeIds[0];

await markCrease(model, { edgeIds: [valley], kind: 'valley', degrees: 90 });
await markCrease(model, { edgeIds: [mountain], kind: 'mountain', degrees: 90 });
checkFlatFold(model, q.faceIds()).ok; // true

const folded = await fold(model, { faceIds: q.faceIds(), progress: 1 });
folded.value!.outcome; // 'reached'
folded.value!.angles;  // each crease's angle after the fold, degrees

await fold(model, { faceIds: q.faceIds(), angles: [{ edgeId: valley, degrees: -45 }] });
```

A fold stops short where panels would pass through each other
(the option `contact: 'stop'`, the default) and commits where it stopped, with
`outcome: 'contact'`. The option `bend: true` lets a panel of four corners or more
bend along a diagonal. `material` folds a sheet of a given thickness,
with bends of a given radius, and tests contact on the plates.

Real sheets give a little as they fold, and paper gives more than sheet
metal. The option `allowedStrain` lets a fold use that give. It is either one
fraction, the same in every direction, such as 0.002 for sheet metal or
0.02 to 0.05 for paper, or a material's stretch limits: tension and
compression along its grain and across it, the shape of a material's
`stretch`, with `grain` giving the grain's direction. Triangles and
four-sided panels may then stretch or squeeze, and four-sided panels may
twist, only as much as the fold needs and never past the limits in any
direction, so a pattern that locks with rigid panels can fold further. A
four-sided panel that changed shape is written as two flat triangles
(its new edge is in `bentEdgeIds`). The result reports the largest strain
(`strain`), how much of its limits the sheet uses (`strainUse`, 1 at the
limit) and each strained edge's strain (`edgeStrains`), and each edge
keeps its strain (`foldStrain`), so the next fold, or a fold back to flat
with the same setting, starts from the flat sheet. Panels of five sides
or more stay rigid, and `allowedStrain` does not combine with `bend` or
`material`. At 0, the default, `fold` works with rigid panels as before.

```ts
const flat = await fold(model, { faceIds: q.faceIds(), progress: 0 }, { allowedStrain: 0.03 });
flat.value!.strain;      // the largest stretch or squeeze anywhere in the sheet, at most 0.03 (here 0)
flat.value!.edgeStrains; // each strained edge's strain, by edge id
```

## Fold layers of a flat stack

Once a sheet is folded flat, origami goes on by folding some of its
layers along a line: a flap folded over, or reversed into or around the
layers it hangs from. `foldLayers` takes the line (two points on the
stack), a point on the side that moves, and faces of the layers to fold.
The line becomes a crease in each layer it folds through, and every
layer joined to the moving part past the line moves with it, as paper
would. `kind` says where the moving part goes:

- `to-front` or `to-back`: over onto the front or the back of the stack,
  seen from the front of `groundFaceId` (default the largest face);
- `inside-reverse`: turned over in between the layers it hangs from;
- `outside-reverse`: turned over around them.

```ts
// A 2 × 1 strip folded in half, its right half over onto its left.
await draw.rectangle(model, { corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] });
const spine = await draw.line(model, { points: [[1, 0, 0], [1, 1, 0]] });
const leftHalf = q.faceIds().find((f) => q.face(f)!.outline.some((v) => q.position(v)![0] === 0))!;
await fold(model, { faceIds: q.faceIds(), groundFaceId: leftHalf, angles: [{ edgeId: spine.value!.halfEdgeIds[0], degrees: -180 }] });

// The top of the folded strip, reversed inside along a slanting line.
const reversed = await foldLayers(model, {
    faceIds: q.faceIds(),
    layerFaceIds: [leftHalf],
    from: [0, 0.6, 0], to: [1, 0.4, 0],
    moving: [0.9, 0.95, 0],
    kind: 'inside-reverse',
});
reversed.value!.movedFaceIds.length; // 2: both layers of the flap turned over
reversed.value!.angles;              // each crease after the step: ±180 shut (the sign says which side), 0 flat
```

The step places the folded state; it does not move the sheet through
the fold (a reverse fold bends paper on its way). The state is checked as
a flat fold: the layer order (which layer lies on which) must exist,
or the step is refused with `not-flat-foldable`. The model keeps each
crease's fold, not the order itself, so where the folds allow more than
one order the stack is drawn in the first one found. A stack a hair off
flat, as a rigid `fold` leaves one, is laid exactly flat first. A sheet
with holes or curved sides is refused, and so is a line that crosses a
layer twice (`line-crosses-twice`).

## Fold along a curve

A sheet of two panels joined by one curved crease folds by reflection.
`foldCurvedCrease` folds an arc crease to two cones, or a cubic crease
drawn across a rectangle to two mirrored cylinders. The panels become
ruled faces between exact rails, and the folded crease unfolds to the
drawn one (`deviation`, 0 for an arc). `degrees` is the fold from flat,
positive a mountain; folding a folded crease again starts from flat, so
0 lays it flat.

```ts
await draw.rectangle(model, { corners: [[0, -1, 0], [2, -1, 0], [2, 1, 0], [0, 1, 0]] });
const crease = await draw.curve(model, { controls: [[0, 0, 0], [0.7, 0.45, 0], [1.3, -0.45, 0], [2, 0, 0]] });
const curved = await foldCurvedCrease(model, { creaseEdgeId: crease.value!.edgeIds[0], degrees: 60 });
curved.value!.family; // 'cylinders'
```

For now each panel must be a band across the crease: straight sides
along one direction and a straight edge across them, or, for an arc, a
ring sector about its center. Other outlines are refused with
`panel-shape`.

## Nets

`layOutNet` unfolds flat faces into one net drawn in the model beside
them: a face per face, a crease wherever the net is hinged, each crease
marked with the angle it had. `foldUpNet` folds a net back up and joins
its seams.

```ts
const box = await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] },
    height: 1.5,
});
const net = await layOutNet(model, { faceIds: box.created.faces, at: [4, 0, 0] });
net.value!.faceIds; // the six faces of the net, flat at z = 0
net.value!.creases; // each with the angle it folds back to

const upAgain = await foldUpNet(model, { faceIds: net.value!.faceIds });
upAgain.value!.closed; // true: the net folded back into a closed box
```

`layOutNet` with `material` lays out for a plate of a given thickness:
each fold gives up its bend deduction, so the folded plate's outside is
the part.

## Print it

`paperModel` lays faces out on pages to print, cut and glue: numbered
parts, numbered seams, glue flaps, fold lines with their angles. Sizes
on the page are millimeters; at `scale: 1` a model unit is a meter, and
the default `'fit'` picks the largest standard scale at which every part
fits a page. `paperPageSvg` writes one page as SVG, with each line type
on its own layer; `paperPdf` writes every page into one PDF.

```ts
const block = await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] },
    height: 1.5,
});
const paper = paperModel(model, block.created.faces, { paper: { size: 'A4', orientation: 'portrait' } });
paper.scale;                           // 0.04: 1:25
const svg = paperPageSvg(paper.pages[0]); // '<svg … width="210mm" …'
const pdf = paperPdf(paper, 'Block');      // '%PDF-1.4 …'
```

## Draw a view

Instructions need a picture of the model too: the assembled form, or the
step a part is glued on. `viewDrawing` draws a model from a direction
as a page in the same form as a paper model's, so the same writers print
it. Hidden surfaces are removed in object space, not with a depth
buffer: every edge and outline is put into one planar arrangement, and
each cell's front face is found by point location, a ray cast along the
view from a point inside it. Each face's visible region is filled once,
with no fill under another, and lines break exactly where a face in
front covers them. A cylinder's or cone's
outline is its true straight line. Faces drawn muted (`ghostFaceIds`, or
`ghost` on a body) still hide what is behind them, which suits the parts
already built. `faces` says where each face shows, for its label.

```ts
await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] },
    height: 1,
});
const view = viewDrawing(model, {
    direction: [-1, 1, -0.8],               // the way the camera looks, Z up
    page: { width: 297, height: 210 },      // millimeters
    hidden: 'dashed',
    style: 'diagrammatic',
    faceColors: () => '#c8968c',
});
view.faces.length;                          // 3: the faces that show, each with a point for its label
const svg = paperPageSvg(view);             // layers: color, hidden, visible
const pdf = paperPagesPdf([view], 'Block');  // '%PDF-1.4 …'
```

To draw an assembly, pass its models, each with the matrix that places
it (`{ model, matrix }`), in place of the one model.

A view takes one of four styles, the display styles of the Commonplace
House Style. `technical`, the default, draws black ink at ISO 128 pen
weights (0.35 mm for edges, 0.18 mm for hidden lines, dashed), widens
each edge a little toward its ends, and fills faces as white paper,
lit evenly. `sketching` draws the same lines by hand, wobbling and
running a little past their ends. `cad` draws every line as a hairline
and colors each body its own way. `diagrammatic` draws heavier outlines
over each face's own color, unlit. A style is plain data: copy one of
`viewStyles` and change the pens, ink, faces or effects.

## A cone, unrolled

Masons cut the stones of a conical vault from templates developed off the
cone. A cone here is a straight profile turned about an axis, and its
template is its unrolled face.

```ts
// A right triangle in the XZ plane, turned about Z: a solid cone.
const profile = await draw.line(model, { points: [[0, 0, 0], [2, 0, 0], [0, 0, 3]], closed: true });
const cone = await revolve(model, {
    profile: { kind: 'face', faceId: profile.created.faces[0] },
    axis: { from: [0, 0, 0], to: [0, 0, 1] },
    degrees: 360,
});
const templates = unfold(model, cone.created.faces, { exactOnly: true, connect: false });
templates.refused.length; // 0: the side unrolls to sectors of a disc, the base to a disc
```

## In the testbed

The testbed runs scripts like these in the browser and draws the
result (`npm run testbed:kernel`), with `showFlat()` drawing a pattern
beside the model. Open a preset at `http://localhost:3310/?example=<id>`:
`panel` (a curved panel made, thickened and laid flat), `fold`
(`markCrease`, `checkFlatFold`, `fold`), `strip` (a conic sheet and its
annular sector), `net` (`paperModel`, `paperPageSvg`, `paperPdf`,
`layOutNet`, `foldUpNet`) and `opening` (a window cut through a curved
wall, laid flat with the hole in place). Under Showcase, the paper forms
are worked end to end: `durer-nets` (eight convex solids, each unfolded in
one piece), `melencolia` (the Melencolia solid and its net),
`trompe` (a trompe after de l'Orme and its masons' templates), `screen`
(a folded screen), `lamp` (a turned floor lamp), `chair` (one ribbon of
board) and `canopy` (a blade from a curve's tangents). The presets are in
[`examples/kernel/testbed/examples.ts`](../../examples/kernel/testbed/examples.ts);
any snippet on this page also runs there as written, with `kernel` in
place of the import.
