---
title: "Sections"
---

# Sections

`section` cuts models by a plane and returns what a plan or a section
drawing needs. You get the areas to fill (an outline and its holes, per
body), the exact area of each, and the faces each outline runs along. You
also get lines where the plane crosses an open sheet. It reads the models
and changes nothing.

```ts
import { Model, draw, section } from '@commonplace-technologies/kernel';

const model = new Model();
await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] },
    height: 2.5,
});
```

## Cut a plan

A plan is a plane facing up. `normal` points toward the viewer, so
`[0, 0, 1]` looks down on the model from above.

```ts
const plan = section(model, { origin: [0, 0, 1.2], normal: [0, 0, 1] });

plan.frame;               // { origin: [0, 0, 1.2], normal: [0, 0, 1], uAxis: [1, 0, 0], vAxis: [0, 1, 0] }
plan.regions.length;      // 1
plan.regions[0].area;     // 12
plan.regions[0].holes;    // []
```

Points are written in the section's own frame. A point `[u, v]` stands
at `origin + u·uAxis + v·vAxis`. `uAxis` is horizontal and runs to the
viewer's right, and `vAxis` runs up the page. For a plan, `uAxis` is `+X`
and `vAxis` is `+Y`. For a section facing `−Y`, `uAxis` is `+X` and
`vAxis` is `+Z`.

## Read the regions

Each region is one area to fill: where the plane passes through one piece
of a solid.

| Field | Meaning |
|---|---|
| `body` | Which model it came from, by its index in what you passed (0 for one model) |
| `outline` | The region's outer boundary |
| `holes` | The holes in it |
| `area` | The area, holes taken out |

An outline or a hole has two parts:

- `pieces`: its stretches in order, one for each face it crosses. Each
  piece has the `faceId` it lies on and that face's exact `curve`. The
  curve uses the same definitions `query(model).edgeCurve` hands out: a
  `line`, an `arc`, an `ellipse`, a rational `bezier` (a parabola or
  hyperbola cut from a cone), or `on-surface` where no closed form exists.
- `points`: the loop sampled within the drawing deviation, ready to fill.
  An outline runs counter-clockwise in the frame and a hole runs clockwise.

```ts
const region = section(model, { origin: [0, 0, 1.2], normal: [0, 0, 1] }).regions[0];
for (const piece of region.outline.pieces) {
    piece.faceId;         // the face it lies on: style it by material, or select through it
    piece.curve.kind;     // 'line', for a box's four sides
}
```

A round column cuts to a true circle, not a polygon: its piece is an
`arc`. The area comes from the curves themselves, not from the points. On
curves it is integrated by Gauss–Legendre quadrature. On straight pieces
it is the shoelace formula on the corners, which is exact.

## Several models

A building is many models. Pass each with where it stands, as a
`PlacedModel`, and each region's `body` says which one it came from.

```ts
const column = new Model();
await draw.cuboid(column, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [0.3, 0, 0], [0.3, 0.3, 0], [0, 0.3, 0]] },
    height: 3,
});
const placed = [
    { model },
    { model: column, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 6, 1, 0, 1] },
];
const cut = section(placed, { origin: [0, 1.2, 0], normal: [0, -1, 0] });
cut.regions.map((r) => r.body);   // [0, 1]
```

A plane that lies exactly on a face, such as a plan cut level with the top
of a floor, gives the section just behind it, seen from the normal's
side. A plane tangent to a curved wall gives nothing there.

## Open sheets

A sheet that bounds no volume has nothing to fill. Where the plane crosses
one, the section returns `traces` instead: lines, each with its `body`,
its `pieces` and its `points`. A solid whose cut does not close is
reported the same way, as traces rather than a wrong fill.

```ts
const wall = new Model();
await draw.rectangle(wall, { corners: [[0, 5, 0], [4, 5, 0], [4, 5, 2.5], [0, 5, 2.5]] });
const withSheet = section([{ model }, { model: wall }], { origin: [0, 0, 1.2], normal: [0, 0, 1] });
withSheet.regions.length;   // 1
withSheet.traces.length;    // 1
```

## Keep a strip

`within` keeps only a strip of the plane, given as a range of `u`, of
`v`, or of both. A stepped section is built from straight runs this way:
one call for each run, each keeping its own stretch of `u`.

```ts
const left = section(model, { origin: [0, 1, 0], normal: [0, -1, 0] }, { within: { u: [0, 2] } });
const right = section(model, { origin: [0, 2, 0], normal: [0, -1, 0] }, { within: { u: [2, 4] } });
left.regions[0].area + right.regions[0].area;   // 10
```

Where the strip cuts a region, its `points` and `area` are those of the
part kept, and its `pieces` are still those of the whole outline.

## Dragging a plane

A section plane that follows the pointer calls `section` on every frame.
Between calls the kernel keeps each model's work that does not depend on
the plane, until the model changes. A drag therefore pays for the plane,
not the model. Through `section`, a plan dragged through buildingSMART's
sample duplex (12,124 faces) takes about 11 ms a cut. Through their clinic
(95,743 faces) it takes about 140 ms a cut.
