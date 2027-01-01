---
title: "Views"
---

# Views

`view` looks at models from a direction and returns the geometry a
drawing is made of. You get every piece of every edge and silhouette, each
marked visible or hidden, and where each face shows. With a cut, you see
only what lies beyond the plane, and you also get its section. Everything
comes back in model units, in the view's own 2D frame. Pages, pens, line
weights and styles are yours to choose. It reads the models and changes
nothing.

```ts
import { Model, draw, view } from '@commonplace-technologies/kernel';

const model = new Model();
await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] },
    height: 2.5,
});
const column = new Model();
await draw.cuboid(column, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [0.3, 0, 0], [0.3, 0.3, 0], [0, 0.3, 0]] },
    height: 3,
});
const placed = [
    { model },
    { model: column, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, -2, 0, 1] },
];
```

## See a model

`direction` is the way the eye looks. `[0, 1, 0]` looks along `+Y`, at
the model's front. `[0, 0, -1]` looks straight down, as a plan does.

```ts
const front = view(model, { direction: [0, 1, 0] });

front.frame;            // { right: [1, 0, 0], up: [0, 0, 1], forward: [0, 1, 0] }
front.lines.length;     // 8
front.faces.length;     // 1
front.faces[0].area;    // 10
```

A point `p` lands in the view at `u = p · right` and `v = p · up`, and
lies `p · forward` along it. `right` is horizontal where it can be, and
`up` keeps `Z` up the view. Looking straight up or down, `up` is `Y`.
The box shows eight lines: the outlines of its front and back. Its four
edges along the view are seen end-on, as points, and are left out.

## Read the lines

Each line is one piece of an edge or of a silhouette, wholly visible or
wholly hidden.

| Field | Meaning |
|---|---|
| `body` | Which model it came from, by its index in what you passed (0 for one model) |
| `kind` | `'edge'`, with the `edgeId`; or `'silhouette'`, where a curved face turns away from the eye, with the `faceId` |
| `hidden` | Whether something lies in front of it |
| `curve` | The exact curve it lies on: the piece itself when straight; a curved edge's whole curve, in the definitions `query(model).edgeCurve` hands out |
| `points` | The piece in the view, `[u, v]`, sampled within the curve's render deviation |
| `depth` | Its nearest and farthest distance along `forward`, nearest first |

Here the column stands in front of the box. The box's top edge runs
behind it, so that edge comes back in three pieces: seen, hidden, seen.

```ts
const seen = view(placed, { direction: [0, 1, 0] });
const top = seen.lines.filter((l) => l.body === 0 && l.depth[0] === 0 && l.points.every((p) => p[1] === 2.5));
top.map((l) => l.hidden);    // [false, true, false]
```

Where a line is hidden is decided exactly. Each break lies where the
outline of what is in front crosses the line, and a curved face's true
surface decides what it hides, not its triangles. A line lying exactly on
the outline of something in front of it is seen, as drafting draws it. A
silhouette of a cylinder or a cone is its exact ruling, a `line`.

`depth` is what a plan weighs its lines by: the lines at the cut, those
below it and those overhead. Subtract the cut's own depth to measure from
the cut.

## Where faces show

`faces` says where each face is in front of everything else: an `outline`
and its `holes` in the view, the `area`, and `at`, the point farthest from
the region's edge, with that distance as `clearance`. `at` is where a
label fits best, and `clearance` says how large it can be. A face seen in
two places, split by something in front of it, comes back twice.

```ts
const faces = view(placed, { direction: [0, 1, 0] }).faces;
faces.map((f) => [f.body, f.area]);   // [[0, 6.75], [0, 2.5], [1, 0.9]]
```

The box's front face shows on both sides of the column. The regions are
found from the faces' triangles, within their render deviation, and `at`
is each region's pole of inaccessibility.

## Cut a section view

`cut` is a plane facing the eye: its normal lies along `direction`,
either way. Only what lies beyond it is seen, the areas it cuts (the
poché) hide what is behind them, and `section` is the cut itself, as
[`section`](SECTION.md) returns it, in the view's own `u` and `v`.

```ts
const plan = view(placed, { direction: [0, 0, -1], cut: { origin: [0, 0, 1.2], normal: [0, 0, 1] } });

plan.section?.regions.length;   // 2
plan.faces.length;              // 0
```

Here the plan cuts both the box and the column, so the floor lies under
the poché and no face shows. `beyond` is how far past the cut to look: a
section's far limit. Anything farther is not seen.

```ts
const near = view(placed, { direction: [0, 1, 0], cut: { origin: [0, -2.5, 0], normal: [0, 1, 0] }, beyond: 1 });
[...new Set(near.lines.map((l) => l.body))];   // [1]
```

## Keep a strip

`within` keeps only a strip of the view, a range of `u`, of `v`, or of
both, as it does for `section`. A stepped section is built from straight
runs this way: one call for each run, each with its own cut and its own
stretch of `u`.

```ts
const left = view(model, { direction: [0, 1, 0], within: { u: [0, 2] } });
left.faces[0].area;   // 5
```

Lines and faces are clipped to the strip, and a straight line's `curve`
is the part kept.

## What was not checked

`unchecked` lists what hid lines without the exact test. `bodies` are
models that could not be cut into triangles: they hide nothing. `faces`
are curved faces whose true surface could not be read: their triangles
decide what they hide, within their chord deviation. Both lists are empty
when every answer is exact, as they are here.

```ts
view(placed, { direction: [0, 1, 0] }).unchecked;   // { bodies: [], faces: [] }
```

A view of a building takes a while. On buildingSMART's sample duplex
(12,124 faces), in Node on a four-core machine, an elevation or a plan
takes 35 to 40 s.
