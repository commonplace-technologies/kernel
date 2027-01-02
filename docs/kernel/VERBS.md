---
title: "Verbs, by example"
---

# Verbs, by example

One short, working snippet for each verb family. Every snippet here runs,
as `tests/core/integration/kernel-verbs-guide.test.ts`. For
the loop around them (display, picking, undo, saving), read
[Build your own modeler](BUILD_A_MODELER.md) first. For the paper
workflow (developable faces, unfolding, creases, folding, printing), read
[Paper surfaces](PAPER.md). For the ideas without the code, read
[How the kernel works, in plain language](HOW_IT_WORKS.md).

Each section's snippets run on an empty model made like this:

```ts
import {
    Model, draw, erase, fillet, intersect, loadKernel, loft,
    offset, patch, query, revolve, skin, subtract, sweep, unite,
} from '@commonplace-technologies/kernel';

await loadKernel();
const model = new Model();
const q = query(model);
```

Every verb takes the model as its first word: `draw.line(model, …)` reads
"draw a line in the model". The model keeps its own undo history, so
`undo(model)` takes back the last verb.

## Conventions

- **Points** are `[x, y, z]` tuples in the model's frame, Z up, in the
  host's units.
- **Ids.** `created` and `removed` list every vertex, half-edge and face a
  step made or took away. Many verbs also return the ids that matter in
  `value`: `draw.line` returns its `halfEdgeIds` in order, `develop` and
  `skin` return the new `faceId`, `offset` returns the selection a tool
  would leave in `ids`. An edge is named by either of its half-edge ids.
  Each kind of id has its own type, `FaceId`, `EdgeId`, `VertexId` and
  `BodyId`: all strings at run time, but a face's id passed where an
  edge's belongs does not compile. A plain string is taken anywhere, so
  ids a host stored come back as they are.
- **What became of a face.** `became.faces` has one line for each face
  the step cut, merged, made, removed, moved or reshaped: the face's id, how (`kept`,
  `split`, `merged`, `made`, `removed`) and the ids, from before the step,
  it came from in `from`. A line across a box's top gives the top
  `kept` and the new part `split` from the top; erasing the line gives
  the top `merged` from both. A face the step moved or reshaped under
  its own id is `kept` too: the same face, with a new shape or place.
  A face the step left alone has no line. `became.halfEdges` does the same for half-edges: where a
  line ends on an edge, that edge's two halves are `kept` and each gains
  a `split` piece, and erasing the line gives each half back `merged`
  from both pieces. `became.vertices` does the same for corners: a
  corner the step moved is `kept`, the corner a line makes where it ends
  on an edge is `made`, and it is `removed` when erasing the line heals
  the edge. `became.bodies` does the same for bodies, the
  separate solids, sheets and wires in the model: a box drawn into an
  empty model is `made`, a cut that parts a solid leaves one piece `kept`
  and the other `split` from it, and a line that joins two sheets leaves
  one body `merged` from both. A body's id is the id of its oldest face.
  A host that holds face, edge, corner or body ids follows them through an edit
  with `became`. A save says what became of the ids of the version the
  model was loaded from (`since`), and `diff` reads two saves the same
  way ([Save and load](SAVE_AND_LOAD.md#since-a-version)).
- **Angles.** Every angle is in degrees, and its name says so:
  `degrees` (`revolve`, `markCrease`, `fold`) or a name ending in
  `Degrees` (`sweepDegrees` of `draw.arc` about a center and a `sector`
  base).
- **Results.** Every verb resolves to a `VerbResult`: `ok`, `value`,
  `created`, `removed`, `became`, `notices`, or `ok: false` with `error.code` and a
  sentence in `error.message`, and the model unchanged
  ([Refusals](REFUSALS.md)). Testing `ok` tells TypeScript which: after
  `if (r.ok)`, `r.value` is there, and after `if (!r.ok)`, `r.error` is.
  The snippets below test `ok` only where they read `value`, to stay
  short; a host should test every result.

## Draw

```ts
await draw.line(model, { points: [[0, 0, 0], [2, 0, 0], [2, 1, 0]] });           // an open polyline: wires
await draw.line(model, { points: [[0, 2, 0], [1, 2, 0], [1, 3, 0]], closed: true }); // closed and flat: a face
await draw.rectangle(model, { corners: [[3, 0, 0], [5, 0, 0], [5, 1, 0], [3, 1, 0]] });
await draw.circle(model, { center: [7, 0, 0], radius: 0.5 });                      // in the plane square to +Z
await draw.ellipse(model, { center: [9, 0, 0], axis: [0.8, 0, 0], secondRadius: 0.4 });
await draw.arc(model, { start: [0, 5, 0], through: [1, 6, 0], end: [2, 5, 0] });
await draw.arc(model, { center: [4, 5, 0], start: [5, 5, 0], sweepDegrees: 90 }); // about a center
await draw.curve(model, { controls: [[6, 5, 0], [7, 6, 0], [8, 4, 0], [9, 5, 0]] }); // a cubic Bézier
await draw.points(model, { points: [[0, 8, 0], [1, 8, 0]] });
```

A point that lands on an existing vertex welds to it, and a point on an
edge splits it, so lines drawn across a face divide it. `draw.arc` takes
two shapes: through three points, or about a center from `start` by
`sweepDegrees`. `draw.arcTwoPoint` and `draw.arcCenterRadius` are its
earlier names, kept until 0.5.0.

A circle has one vertex. `draw.circle` takes a `start`, a point on the
circle, to say where it goes; without one the kernel places it. An arc
about a center that comes all the way round is refused (`full-turn`): draw
the circle instead, with the arc's `start`.

```ts
await draw.circle(model, { center: [11, 0, 0], radius: 0.5, start: [11, 0.5, 0] }); // its vertex at the start
```

`draw.cuboid` raises a base by a signed height: a `rectangle` base makes a
box, a `sector` base a cylinder (`sweepDegrees: 360`) or a wedge of one.

```ts
await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 10, 0], [4, 10, 0], [4, 13, 0], [0, 13, 0]] },
    height: 1,
});
await draw.cuboid(model, {
    base: { kind: 'sector', center: [8, 11, 0], rim: [9, 11, 0], normal: [0, 0, 1], sweepDegrees: 360 },
    height: 2,
});
```

## Draw on a face, then push

The most common edit in a direct modeler: draw a shape on a face, then
push the new face in or out. A shape drawn on a face divides it, and the
new face is in `created.faces`.

```ts
const box = await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] },
    height: 1,
});
const top = q.pickFace([2, 1.5, 10], [0, 0, -1])!.faceId;

// A circle on the top face, pushed down through the box: a hole.
const disc = await draw.circle(model, { center: [3, 1.5, 1], radius: 0.4, hostFaceId: top });
await offset(model, { mode: 'push', faceIds: [disc.created.faces[0]], distance: -1 });

// A square drawn in the top face's plane, pulled up: a block on the box.
const square = await draw.rectangle(model, { corners: [[0.5, 0.5, 1], [1.5, 0.5, 1], [1.5, 1.5, 1], [0.5, 1.5, 1]] });
await offset(model, { mode: 'push', faceIds: [square.created.faces[0]], distance: 0.5 });
```

A push that reaches the far side of the solid cuts through it; one short
of it makes a pocket. `draw.circle`'s `hostFaceId` also takes a curved
wall, and `draw.line`'s `surfaceHostFaceId` draws on one, as a window is
drawn on a curved wall.

## Offset

`offset` is one verb with seven modes. Each takes the ids in the field the
table names; `push`, `move`, `wall`, `inset` and `chain` take a
`distance`, `group` and `ladder` a `vector`.

| `mode` | Ids | What it does |
|---|---|---|
| `push` | `faceIds`: one face | Moves the face along its normal: out extends the solid, in carves it, through cuts it. `shear` slants the walls. Beside a face that leans, the option `sides` picks between `'follow'` (that face runs on in its plane) and `'straight'`; left out, a whole face follows and a part of one goes straight, as does a face beside one that slopes from it by a degree or less. |
| `move` | `faceIds`: one or more | Moves the faces along their normals, with their neighbors following. |
| `wall` | `faceIds`: one or more | Gives sheet faces a wall of one thickness (negative builds it behind them). |
| `inset` | `faceIds`: one flat face | Draws the face's outline again inside it (negative: outside, on the face's plane). An edge joins each corner to its copy; the option `miters: false` leaves those out, so the face and its frame are two faces, one inside the other. |
| `chain` | `edgeIds`: an open chain | Draws the offset of a flat chain of lines and arcs, joined to the chain at both ends. |
| `group` | `edgeIds` or `vertexIds`: loose ones | Moves loose edges by a `vector`, each sweeping a face to its copy; loose vertices each draw an edge. |
| `ladder` | one id in `edgeIds` or `vertexIds` | One edge sweeps a face to its copy moved by `vector`; one vertex draws an edge. |

```ts
const block = await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] },
    height: 2,
});
const lid = q.pickFace([1, 1, 10], [0, 0, -1])!.faceId;
await offset(model, { mode: 'inset', faceIds: [lid], distance: 0.2 }); // a frame round the top

const sheet = await draw.rectangle(model, { corners: [[4, 0, 0], [7, 0, 0], [7, 2, 0], [4, 2, 0]] });
await offset(model, { mode: 'wall', faceIds: sheet.created.faces, distance: 0.1 }); // a 0.1 slab

const path = await draw.line(model, { points: [[0, 5, 0], [2, 5, 0], [2, 6, 0]] });
if (path.ok) await offset(model, { mode: 'chain', edgeIds: path.value.halfEdgeIds, distance: 0.2 }); // a strip beside it

const rung = await draw.line(model, { points: [[4, 5, 0], [6, 5, 0]] });
if (rung.ok) await offset(model, { mode: 'ladder', edgeIds: [rung.value.halfEdgeIds[0]], vector: [0, 0, 1] }); // a fin
```

## Solids and surfaces from profiles

```ts
// Revolve a closed profile about an axis: a ring, 360 degrees.
const profile = await draw.line(model, { points: [[2, 0, 0], [3, 0, 0], [3, 0, 2], [2, 0, 2]], closed: true });
await revolve(model, { profile: { kind: 'face', faceId: profile.created.faces[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 });

// Loft from one profile to another.
const base = await draw.rectangle(model, { corners: [[10, 0, 0], [12, 0, 0], [12, 2, 0], [10, 2, 0]] });
const head = await draw.rectangle(model, { corners: [[10.5, 0.5, 3], [11.5, 0.5, 3], [11.5, 1.5, 3], [10.5, 1.5, 3]] });
await loft(model, { sourceFaceId: base.created.faces[0], targetFaceIds: [head.created.faces[0]] });

// Sweep a profile along a path of loose edges.
const ring = await draw.circle(model, { center: [0, 10, 0], radius: 0.2, normal: [1, 0, 0] });
const rail = await draw.line(model, { points: [[0, 10, 0], [3, 10, 0], [3, 13, 0]] });
if (rail.ok) await sweep(model, { profileFaceId: ring.created.faces[0], pathEdgeIds: rail.value.halfEdgeIds });

// Skin: the ruled face between two edges.
const a = await draw.curve(model, { controls: [[6, 10, 0], [7, 10, 1], [8, 10, 1], [9, 10, 0]] });
const b = await draw.curve(model, { controls: [[6, 12, 0], [7, 12, 1], [8, 12, 1], [9, 12, 0]] });
await skin(model, { firstRailEdgeId: a.created.halfEdges[0], secondRailEdgeId: b.created.halfEdges[0] });
```

`revolve` also takes an open chain of loose edges (`kind: 'wire'`) for a
dome or a shell. `loft` takes several targets, and guide rails in
`railEdgeIds`. `sweep` with the option `orientation: 'keep'` moves the profile
without turning it.

`sweep` moves the profile onto the start of the path and centers it there.
With the option `position: 'keep'` it sweeps the profile where it is
drawn instead, so a cornice drawn beside a roof edge stays beside it.
`'keep'` becomes the default in 0.3.0. A path that closes in a loop
sweeps a ring with mitered corners and no end caps; the path has to be
loose edges, so erase the face a closed outline fills before sweeping
along it.

```ts
// A cornice around a 12 by 8 outline, kept where it is drawn.
const outline = await draw.line(model, { points: [[0, 30, 3], [12, 30, 3], [12, 38, 3], [0, 38, 3]], closed: true });
await erase(model, { entityIds: outline.created.faces }); // keep the loop's edges
const section = await draw.line(model, { points: [[5, 29.8, 3], [5, 28.8, 3], [5, 28.8, 4], [5, 29.8, 4]], closed: true });
if (outline.ok) await sweep(model, { profileFaceId: section.created.faces[0], pathEdgeIds: outline.value.halfEdgeIds }, { position: 'keep' });
```

## Round, fill, cut and join

```ts
const cube = await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 20, 0], [2, 20, 0], [2, 22, 0], [0, 22, 0]] },
    height: 1,
});
// Round one edge of a solid: the edge nearest a ray.
const edge = q.pickEdge([1, 15, 1], [0, 1, 0], 0.01)!.edgeId;
await fillet(model, { kind: 'edge', edgeId: edge, radius: 0.2 });

// Erase a face, then fill the opening it left.
const roof = q.pickFace([1, 21, 10], [0, 0, -1])!.faceId;
const frame = q.face(roof)!.edgeIds;
await erase(model, { entityIds: [roof] });
await patch(model, { kind: 'frame', edgeIds: frame });
```

`fillet` with `firstEdgeId`, `secondEdgeId` and `radius` rounds the corner
between two lines instead. `patch` with `controls` and `weights` makes a
free bicubic patch. [Erase](ERASE.md) says what each kind of id takes with
it.

The Booleans combine the edited model with another model:

```ts
const tower = new Model();
await draw.cuboid(tower, {
    base: { kind: 'sector', center: [2, 22, 0], rim: [2.8, 22, 0], normal: [0, 0, 1], sweepDegrees: 360 },
    height: 3,
});
const joined = await unite(model, { other: tower });
if (joined.ok) joined.value.engine; // 'exact', or 'bsp' where the exact engine refused

// Refuse instead of taking the BSP engine's answer:
const strict = await subtract(model, { other: tower }, { exactOnly: true });
if (!strict.ok && strict.error.code === 'exact-refused') {
    // strict.error.message names the exact engine's refusal
}
```

`subtract` and `intersect` take the same operands. The other model is read,
not changed. Where the exact engine refuses, the BSP engine answers
instead, and its result can hold flat facets of a curved wall
(`value.faceted` counts them). With `exactOnly: true` the verb refuses
with `exact-refused` instead, as above. `imprint` cuts two faces of one model along the curve where
they cross; `merge` joins triangles into one face where they lie flat.

Solids that only touch stay separate solids. Unite two boxes that meet
along an edge, or cut an L through its inside corner, and you get two
solids, each with its own copy of the edge and its own corners there:
they sit at the same place, but nothing joins them, so moving one leaves
the other where it is. The same holds where solids touch at a single
point or along a line across a face. Solids that overlap, or meet face
to face, unite into one. An edge you drew two shells onto stays joined
through a Boolean elsewhere on them.

A model often holds many bodies: a slab and the posts standing in it,
each its own solid. `bodyIds` names the bodies a Boolean changes, by the
ids `query(model).bodies()` gives, and every other body is left as it
was. `subtract` can take its cutter from the same model
(`cutterBodyIds`), and uses it up unless you pass `keepCutter: true`;
`unite` and `intersect` join or meet the named bodies with one another.

```ts
const box = (x: number, y: number, z: number, size: [number, number], height: number) => draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[x, y, z], [x + size[0], y, z], [x + size[0], y + size[1], z], [x, y + size[1], z]] },
    height,
});
const slab = await box(0, 50, 0, [6, 4], 0.3);
const post1 = await box(1, 51, -1, [0.4, 0.4], 3);
const post2 = await box(4.5, 52.5, -1, [0.4, 0.4], 3);
const beam = await box(-0.5, 50.8, 1.3, [7, 2.3], 0.35);
const bodyOf = (made: { created: { faces: readonly string[] } }) =>
    query(model).bodies().find((b) => b.faceIds.includes(made.created.faces[0] as never))!.id;

// Cut the beam out of post 1 only; post 2 passes through it untouched.
await subtract(model, { bodyIds: [bodyOf(post1)], cutterBodyIds: [bodyOf(beam)] });
// Join the slab and post 2; post 1's two pieces stay apart.
await unite(model, { bodyIds: [bodyOf(slab), bodyOf(post2)] });
```

## Move, rotate, scale

`transformEntities` moves, rotates or scales corners, edges and faces,
and `planTransform` previews it: [Move, rotate and scale](TRANSFORM.md).
`move` moves the whole model by a matrix.

## Mirror

`mirror` reflects bodies across a plane, as a mirror shows them: a left
hand becomes a right hand. With `copy: true`, the bodies stay and their
mirror images are added (draw one half of a symmetric part, then mirror a
copy). The plane is a point on it, `origin`, and its `normal`. `bodyIds`
names the bodies to mirror, from `query(model).bodies()`; left out, the
whole model is mirrored.

```ts
import { mirror } from '@commonplace-technologies/kernel';

const bracket = await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[1, 50, 0], [3, 50, 0], [3, 51, 0], [1, 51, 0]] },
    height: 2,
});
const body = q.bodyOf(bracket.created.faces[0])!.id;
// Its mirror image across the plane x = 0, beside it.
await mirror(model, { plane: { origin: [0, 0, 0], normal: [1, 0, 0] }, bodyIds: [body], copy: true });
```

`value.bodyIds` names the mirrored bodies: the same ones when mirrored in
place, the new ones for a copy. In place, every face, edge and corner
keeps its id; a copy's are new, and `became` says which face each one
came from. Curved faces, arcs and folds are reflected with the body: a valley
fold stays a valley, and a sheet with a curved crease still folds back
flat, to the mirror image of its flat pattern. A revolved or swept solid
still follows its profile when you edit it after the mirror. A copy is a
body of its own, even where it meets the original face to face.

`mirror` refuses with `zero-normal` when the normal has no length,
`unknown-body` when an id in `bodyIds` is not a body of the model,
`shared-edge` when an edge of the bodies is shared by three or more
faces, and `would-stretch` when a curve cannot be carried exactly. The
kernel has no instances of a shared definition: an application that has
them mirrors an instance by its placement, and its definition stays as it
is.

## Color, tags and copies

`annotate` gives faces a color and tags, in one undo step. The kernel
saves them, carries them onto the pieces when a face is split, and never
reads them to decide geometry; `color: null` clears the color.
`extract` makes a new model that holds only the entities you name. If a
line or arc you leave out had split an edge by ending on it, that edge is
whole again in the copy and keeps the id of one of its pieces. `insert`
copies another model into this one, placed by a rotation and a
translation, in one undo step. Ids that are already taken come in new,
and what comes in is not cut against what is there: solids that touch or
overlap stay separate (`unite` joins them).

```ts
import { annotate, extract, insert } from '@commonplace-technologies/kernel';

const crate = await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 40, 0], [1, 40, 0], [1, 41, 0], [0, 41, 0]] },
    height: 1,
});
await annotate(model, { faceIds: crate.created.faces, color: '#b5651d', tags: ['crate'] });

const part = extract(model, { entityIds: crate.created.faces }); // a new model: the crate alone
if (part.ok) {
    // A copy two units along x.
    await insert(model, { other: part.model, matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1] } });
}
```

## In the testbed

The testbed runs scripts like these in the browser and draws the
result (`npm run testbed:kernel`). Its presets are in
[`examples/kernel/testbed/examples.ts`](../../examples/kernel/testbed/examples.ts).
Open one at `http://localhost:3310/?example=<id>`: `offset-drag` (offset
a face, drag a corner with `planTransform` and `transformEntities`, undo),
`opening` (`subtract` a window from a curved wall), `refusal` (`canRun`,
`refusalCodes` and a refused verb), `save-load` (`saveModel` and
`loadModel`), `step` (write STEP and read it back). The paper verbs have
their own presets: see [Paper](PAPER.md#in-the-testbed).
