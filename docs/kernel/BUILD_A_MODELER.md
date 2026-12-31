---
title: "Build your own modeler"
---

# Build your own modeler

A modeler on this kernel runs one loop: show the model, find what the user
points at, run a verb on it, show the change, and let the user undo. This
page walks that loop with the public API of
`@commonplace-technologies/kernel`, nothing else. Every snippet here runs,
in this order, as `tests/core/integration/kernel-build-a-modeler.test.ts`.

What the kernel does not do is listed under
[Where the kernel stops](index.md#where-the-kernel-stops): input and
snapping, scenes and rendering are the host's.

## 1. Load once, make a model

```ts
import {
    Model, draw, erase, loadKernel, loadModel, offset, planTransform, query,
    redo, saveModel, tessellate, transformEntities, undo, validate,
} from '@commonplace-technologies/kernel';
import { Matrix4 } from '@commonplace-technologies/kernel/math';

await loadKernel();

const model = new Model(); // an empty model, with its own undo history
```

`loadKernel()` loads every part of the kernel that otherwise loads on
first use (solvers, evaluators, the exact Boolean, validator rules). Await
it once before the first edit; nothing after it waits for a load (a host
with a first-frame budget loads each part as it goes instead:
[Loading](LOADING.md)). A `Model` is any number of solids, sheets, wires
and points, in one frame, Z up, unitless. It is a handle: the host names
what is in it by id, reads it through `query`, and changes it through
the verbs.

> **Frame and units.** The kernel is Z up; three.js defaults to Y up, so
> set `camera.up.set(0, 0, 1)` (or rotate the scene) before you draw. A
> model is unitless: the host says what a unit is. Where a unit has to be
> named, the kernel says which: STEP reads and writes meters, so a model
> read from STEP is in meters and one written to STEP is taken to be;
> paper output (`paperModel`, `paperPageSvg`, `paperPdf`) treats a model
> unit as a meter at `scale: 1` and sizes the page in millimeters.

The model carries its own history, the undo stack every verb on it
commits to. Keep one model per open document.

## 2. Run a verb

```ts
const box = await draw.cuboid(model, {
    base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] },
    height: 2.5,
});
if (!box.ok) console.log(box.error?.code, box.error?.message);
console.log(box.created.faces); // the six new faces' ids
```

Shapes made from parameters are members of `draw` (`draw.line`,
`draw.rectangle`, `draw.arc`, `draw.cuboid`, …). Verbs that act on
geometry already there are bare names: `offset` (push a face, inset,
wall), `develop`, `fold`, `loft`, `revolve`, `sweep`, `fillet`, `unite`,
`subtract`, `move` and the rest; the [API reference](index.md#the-api-reference)
lists them with their parameters.

Every verb resolves to a `VerbResult`:

| Field | Meaning |
|---|---|
| `ok` | It committed. |
| `value` | The verb's own answer, when it has one. |
| `error` | `{ code, message }` when it refused: `code` is a stable tag to branch on, `message` a sentence to show the user. |
| `notices` | Status lines and warnings it raised while it ran, each with a `code`. |
| `created`, `removed` | The ids of the vertices, half-edges and faces it made and removed. |

A refused verb leaves the model exactly as it was: no partial edit to
clean up, and no step on the history.

```ts
const refused = await offset(model, { mode: 'push', faceIds: ['no-such-face'], distance: 1 });
refused.ok;          // false
refused.error?.code; // a stable tag
```

Each verb's codes are a typed union (`RefusalCode<'offset'>`), so a
`switch` on `code` is checked, and `canRun(model, verb, operands)` asks
whether a verb would accept its operands before the amount is chosen,
changing nothing: [Refusals and `canRun`](REFUSALS.md).

To preview a drag or a typed value, pass `{ dryRun: true }` as a verb's
third argument: the result is the commit's, with the frame of the model
it would leave, and nothing is kept: [Dry runs](DRY_RUN.md).

## 3. Show the model

```ts
const tess = tessellate(model);
const frame = tess.frame({ curvature: false, faceDebug: false });

for (const f of frame.faces) {
    // f.face.id, f.positions and f.normals (Float32Array, x y z per vertex),
    // f.triangleVertexCount (three per triangle)
}
for (const e of frame.edges) {
    // e.id, e.points (Float64Array, x y z per point, start to end), e.soft, e.crease
}
```

Keep one tessellation per model and call `frame()` once per redraw. A frame
re-emits only what changed since the last one: `reemittedFaces` and
`reemittedEdges` name them, and `spliced` says where each record of the
last frame went, so a renderer can update its buffers in place rather
than rebuild them. Triangles follow curved surfaces within a deviation
scaled to the model; pass `linear` (from the model's tolerance context) to
draw finer.

Faces and edges carry their kernel ids, so a GPU pick buffer can be
written straight from a frame. `frame.faces[i].cornerIds` names the model
vertex under each corner slot, for a host that drags vertices.

## 4. Pick

A host turns the cursor into a ray in the model's frame (through its own
camera and, if it places the model, through the inverse of that
placement) and asks:

```ts
const q = query(model);

const hit = q.pickFace([1, 1, 10], [0, 0, -1]);
// { faceId, point: [x, y, z], distance } or null

const near = q.pickEdge([1, -0.01, 10], [0, 0, -1], 0.05);
// { edgeId, point, distance, gap } or null: the edge within 0.05 of the ray
```

`pickFace` meets each face on its own surface and inside its trim: a ray
through a window in a wall goes on to whatever is behind it. Hidden faces
are passed over. `pickEdge` takes a gap in model units; a host that wants
a pixel tolerance converts it at the hit's depth. Both scan the whole
model, which is fine at the sizes the kernel targets; a host with its own
spatial index can screen candidates first.

Then read what was picked, by id:

```ts
const roof = q.face(hit!.faceId)!;
roof.surface; // the face's surface kind
roof.flat;    // true: flat whatever its kind
roof.area;    // 12
q.neighborsOfFace(hit!.faceId); // the four walls
```

[Reading the model](QUERY.md) covers the rest of the read side: edges and
their curves, vertex rings, surface evaluation at `(u, v)`, point
classification, mass properties and unfolding.

Snapping is a host decision built on these reads. The kernel gives exact
answers (the point of an edge's curve nearest a ray, a face's normal at a
point); which of them the cursor should land on, and when, is the host's
snapping.

## 5. Edit what was picked

```ts
const pushed = await offset(model, { mode: 'push', faceIds: [hit!.faceId], distance: 0.5 });
```

Ids the host holds stay good across an edit, except for the entities the
edit removed: `pushed.removed` lists them, and `pushed.created` lists the
new ones. The face pushed here keeps its id. A host keeps its selection by
dropping the removed ids from it.

The next `frame()` re-emits only the faces and edges the push touched.

To drag what was picked, plan the move from the drag's start on every
pointer move and commit it on release:

```ts
const drag = { entityIds: [hit!.faceId], matrix: new Matrix4().makeTranslation(0, 0, 0.25) };
const plan = planTransform(model, drag);  // the model is not touched
// draw plan.preview, the result to be, while dragging
await transformEntities(model, drag);      // one undo step, the same result
```

[Move, rotate and scale](TRANSFORM.md) covers how neighbors bend, weld and
split, which ids survive, and the refusals.

To delete what was picked, erase it by id:

```ts
const erased = await erase(model, { entityIds: [hit!.faceId] }); // one undo step
erased.removed; // the ids it removed: drop them from the selection
```

An edge between two flat faces in one plane merges them; any other edge
takes its faces with it; a face goes and leaves its edges.
[Erase](ERASE.md) has the rules.

## 6. Undo and redo

```ts
undo(model); // false when there is nothing to undo
redo(model); // false when there is nothing to redo
```

Each committed verb is one step. Undo puts the model back exactly as it was
before the step, ids included, so a selection made before the step is
good again after the undo; redo puts the step back the same way. A new
verb after an undo clears the redo side. The history keeps the last 50
steps by default (`new Model({ history: new MeshHistory({ maxStackSize }) })`
keeps more or fewer).

Steps are applied to the model in place: hold on to the `Model`, not to
snapshots of it. A `query` or `tessellate` made before an undo reads the
model as it is after it.

A modeler with several models (groups, components, layers) can give them
one undo list. Make the history once and pass it to each model; a
model cloned or loaded joins it the same way:

```ts
import { MeshHistory } from '@commonplace-technologies/kernel';

const history = new MeshHistory();
const walls = new Model({ history });
const roof = walls.clone({ history }); // a copy that shares the undo list
const site = loadModel(saveModel(walls), { history }); // so does a loaded model
undo(walls); // takes back the last step on any of the three
```

Each model keeps its own record of what changed since it was loaded or
copied, so `saveModel` on one records that model's changes only.

## 7. Save and load

```ts
const text = JSON.stringify(saveModel(model));

const loaded = loadModel(JSON.parse(text));
if (loaded.ok) {
    validate(loaded.model, { expectClosed: true }).ok; // true
    query(loaded.model).face(hit!.faceId) !== null; // true: ids survive
}
```

[Save and load](SAVE_AND_LOAD.md) has the format, its version and the
refusals.

## 8. Check what you have

- `validate(model, { expectClosed: true })`: the validator's rules, with
  the entity each problem is on, and under `unchecked` any check that
  did not run because it is still loading (none after `loadKernel()`).
- `query(model).massProperties()`: area, volume, centroid and inertia,
  integrated on the faces' own surfaces.
- `query(model).bodies()`: each connected solid, sheet or wire, with its
  id and whether it is closed; `query(model).counts()`.

## Addendum: architectural modelers

A modeler for buildings draws plans and raises walls from them. Three
habits of the kernel matter for that, and a host that knows them needs no
workarounds.

### Raise walls with Wall, not Push

Draw the outline, inset it by the wall thickness, and give the border a
wall 3 high:

```ts
const building = new Model();
const plan = await draw.rectangle(building, { corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]] });
await offset(building, { mode: 'inset', faceIds: [plan.created.faces[0]], distance: 0.3 });
const floor = query(building).pickFace([3, 2, 10], [0, 0, -1])!.faceId;
const border = query(building).faceIds().filter((id) => id !== floor);
const walls = await offset(building, { mode: 'wall', faceIds: border, distance: 3 });
```

`wall` thickens the faces it is given into a closed solid: the walls get
an underside, and the floor stays where it was, joined to the walls along
their inner foot. Inset draws an edge from each old corner to its new one,
so the border is four faces; pass them all. A border drawn by hand, with
an inner outline inside the outer one, is one face, and `wall` on it gives
the same walls.

`push` on the same border would move it up and leave no face under the
walls: an open shell, because a push moves the face it is given and keeps
its neighbors where they are. A door pushed through such walls is
refused. To give a user both, a host's push tool can call `wall` when the
face it pushes lies in one plane with all its neighbors.

### Cut openings by pushing through the wall

Draw the opening on the wall's outer face and push it in by the wall's
thickness. A door runs down to the floor:

```ts
await draw.rectangle(building, { corners: [[2, 0, 0], [3, 0, 0], [3, 0, 2.1], [2, 0, 2.1]] });
const door = query(building).pickFace([2.5, -5, 1], [0, 1, 0])!.faceId;
const cut = await offset(building, { mode: 'push', faceIds: [door], distance: -0.3 });
// cut.ok: the walls stay one closed solid, 0.63 smaller
```

A push that stops short of the inner face leaves a niche; one that
reaches it, or goes past it, cuts the opening through.

### Solids that touch or overlap stay apart

Two solids that only touch, at a point, along a line or along an edge,
stay two solids. A solid moved into another is not cut where they cross
([Move, rotate and scale](TRANSFORM.md)); `unite` joins solids. An
outline drawn so that it meets a solid only at a corner stays as lines,
with no face: draw it apart from the solid, or along one of its edges.

## Where to go next

- [Verbs, by example](VERBS.md): a working snippet for each verb family.
- [Paper surfaces](PAPER.md): `develop` makes a developable surface and
  `regrain` sets the grain of a ruled one, `fold`, `markCrease` and
  `checkFlatFold` work a folded sheet, `unfold`, `layOutNet` and
  `paperModel` lay it flat for cutting.
- `@commonplace-technologies/kernel-step`, to bring catalog parts in and
  send parts to fabrication.
- The [API reference](index.md#the-api-reference), for every name and
  parameter.
