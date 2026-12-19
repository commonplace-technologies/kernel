---
title: "Reading the model"
---

# Reading the model

`kernelQuery(mesh)` is the kernel's read side: what a host asks of a model
by entity id, with plain values back. Callers get ids, numbers and
`[x, y, z]` tuples, never the mesh's own objects, so nothing a read
returns can change the model or go stale under an edit. The verbs are how
a model changes; this is how it is read.

```ts
import { kernelQuery } from '@commonplace-technologies/kernel';

const q = kernelQuery(mesh); // given a value that may not be a mesh, it returns null for a non-mesh
```

A query reads the model live: make one per read or keep one for the
model's life, it never needs refreshing. Reads never throw. An unknown id,
or a question the geometry cannot answer, comes back as `null` (or
`'unknown'` for a classification).

## Ids

Ids are the kernel's own strings. They survive [save and load](SAVE_AND_LOAD.md)
and undo, and name the same entity until an edit splits or erases it;
each verb's result lists the ids it removed and created. An edge is a
pair of half-edges and is named by the smaller of their two ids (its
canonical id); every method that takes an edge id accepts either half's,
and `q.edgeIdOf(id)` gives the canonical one.

| Call | Returns |
|---|---|
| `q.counts()` | `{ faceCount, edgeCount, vertexCount }` |
| `q.faceIds()`, `q.edgeIds()`, `q.vertexIds()` | Every id of that kind |
| `q.kindOf(id)` | `'face'`, `'edge'`, `'vertex'` or `null` |
| `q.edgeIdOf(id)` | The canonical id of the edge either half names |

## Faces

`q.face(id)` returns a `FaceRecord`:

| Field | Meaning |
|---|---|
| `surface` | The surface kind the face lies on (below) |
| `flat` | The face is flat, whatever its kind (a ruled quad on straight, coplanar rails is flat) |
| `carried` | The face is a doubly curved patch carried for context, not a paper surface: carried, not guaranteed (below) |
| `normal` | The outline's unit normal, or `null` when degenerate |
| `area` | The area of a flat face, holes taken out; `null` for a curved one (use `massProperties`) |
| `outline` | The outline's vertex ids, in loop order (counter-clockwise seen from the front) |
| `holes` | Each hole's vertex ids, in loop order |
| `edgeIds` | Every edge on the boundary, holes included |
| `color`, `tags` | When it has them |
| `source` | When the surface is a reading of a triangle mesh: `kind` is `'fitted'` (fitted to the mesh, every point of it within `gap` model units) or `'faceted'` (one of its flat facets). Absent on a face drawn or built exactly; no verb reads it |

The surface kinds are the paper vocabulary and what is imported for
context: `planar`; the ruled family (`ruled`, `ruled-chain`,
`trimmed-rail`); the developable family (`developable-bezier`,
`tangent-developable`); patches (`trimmed-patch`, `host-patch`,
`rational-bezier-bicubic-patch`); and NURBS (`nurbs-surface`,
`nurbs-surface-bicubic`), carried for imported parts. Branch on `flat`
before branching on the kind: most flat faces a verb makes are `planar`,
but a quad is carried on its rails.

### Carried, not guaranteed

A face with `carried: true` is a doubly curved patch: a NURBS or Bézier
surface that came in from an imported file (or was built with
`patch`). The kernel keeps it so an imported part can sit in a model and
be cut to fit, but it is not one of the paper surfaces, and the promises
the kernel makes about paper surfaces do not hold on it.

| What you do | On a carried patch |
|---|---|
| Move, rotate, mirror, scale, any affine map | Exact: the patch's control points take the map |
| Save and load; STEP export | Exact: written as the same B-spline surface |
| `subtract`, `unite`, `intersect` against it | Exact when the exact Boolean makes the result (`value.engine` is `'exact'`): the patch is cut along its true intersection and stays a patch. Where the Boolean falls back, `value.faceted` counts the faces left as facets |
| Measure (`massProperties`) | On the patch's own surface |
| `unfold` | Never exact. With `exactOnly` it is refused (`not-exact`, `not-developable` or `failed`); without, it may be laid out in strips or gores with its stretch reported |
| `offset` push or pull | A rigid shift of the patch along its facing direction, its shape unchanged, with straight side walls; refused (`offset.patch-push-refused`, `offset.carve-not-exact`) where that does not make a valid solid. Never a true offset surface |
| `fillet` on its edges | Refused |
| `erase` | As on any face: erasing an edge takes the faces on it |

Every other face (`carried: false`) is a paper surface: flat, ruled or
developable, and the verbs' full promises apply. This contract is pinned
by `src/core/half-edge/CarriedPatches.test.ts`.

`q.neighborsOfFace(id)` gives the faces that share an edge with it.

## Edges

`q.edge(id)` returns an `EdgeRecord`:

| Field | Meaning |
|---|---|
| `start`, `end` | Vertex ids (`start` is `null` for a dangling half) |
| `curve` | The curve kind: `line`, `arc`, `ellipse`, `bezier-cubic`, `rational-bezier-cubic`, a trim on a surface, … |
| `faceIds` | The faces on the edge: none for a wire, one on a sheet's border, two inside a closed shell, one more for each further use (a fin or an inner wall on the edge) |
| `wire` | No face on either side |
| `soft` | A seam drawn smooth: its two faces read as one surface |
| `crease`, `foldSteps`, `foldStrain`, `tags` | A crease mark, its fold angles, its strain from the flat sheet after a fold with `allowedStrain`, its tags, when it has them |
| `glued` | `{ gap }` on a glued seam: its two sides match within `gap` rather than exactly ([ADR-308](../decisions/308-glued-seams.md)) |

Evaluating an edge, from its start (`t = 0`) to its end (`t = 1`):

```ts
q.edgePointAt(edgeId, 0.5);   // the point halfway along the curve
q.edgeLength(edgeId);         // along the curve, not the chord
q.edgePolyline(edgeId);       // points within the edge's own drawing deviation
```

## Vertices

`q.vertex(id)` gives its `position` and the edges and faces that meet
there; `q.position(id)` the position alone, cheaply. `q.vertexRing(id)`
lists the edges around the vertex in order, each with the faces on its two
sides, so a host can walk a fan without asking for each face.

## Surfaces

A face is evaluated over its domain: its plane's frame for a flat face,
the surface's own `(u, v)` for a curved one.

```ts
const d = q.faceDomain(faceId);              // { space: 'plane' | 'uv', u: [u0, u1], v: [v0, v1] }
q.facePointAt(faceId, u, v);                 // a point of the surface
q.faceNormalAt(faceId, u, v);                // the unit normal there, on the face's front side
q.projectToFace(faceId, [x, y, z]);          // { u, v, point, distance }: the nearest point of the surface
q.classifyPointOnFace(faceId, [x, y, z]);    // 'inside' | 'outside' | 'unknown' against the trim
q.faceTriangles(faceId);                     // the face's fill, 9 numbers a triangle
```

`projectToFace` projects onto the untrimmed surface; follow it with
`classifyPointOnFace` to know whether the point is on the face itself.

## Exact curves, surfaces and intersections

A host that snaps to a circle's center or an ellipse's foci, shows an
arc's radius, or snaps where an edge pierces a wall reads the exact
geometry here, as plain definitions. The intersections are the kernel's
own solvers, so a host snaps where the kernel would cut.

```ts
q.edgeCurve(edgeId);                 // CurveDef: line | arc | ellipse | bezier | on-surface
q.faceSurface(faceId);               // SurfaceDef: plane | cylinder | cone | sphere | torus | ruled | nurbs | other
q.intersectEdges(edgeA, edgeB);      // { crossings: [{ point, firstParameter, secondParameter, tangent }], overlaps: [{ firstParameter, secondParameter }] }
q.intersectEdgeFace(edgeId, faceId); // { points: [{ point, t, tangent, inside }], overlaps: [{ t, inside }] }
q.tangentPlane(faceId, [x, y, z]);   // { point, normal, u, v, distance }
```

`edgeCurve` runs the way the edge's record does: parameter 0 at `start`,
1 at `end`, the parameter `edgePointAt` takes. The kernel stores one curve
for both halves of an edge and walks it either way; the definition is
already turned to the record's direction.

| `kind` | Fields | The point at `t` |
|---|---|---|
| `line` | `start`, `end` | `start + t·(end − start)` |
| `arc` | `center`, `normal`, `radius`, `refAxis`, `startDegrees`, `sweepDegrees` | `center + radius·(cos θ·refAxis + sin θ·(normal × refAxis))`, `θ = startDegrees + t·sweepDegrees` (degrees) |
| `ellipse` | `center`, `axisU`, `axisV`, `startDegrees`, `sweepDegrees`; `normal`, `major`, `minor`, `phase` | `center + cos θ·axisU + sin θ·axisV`; equally `center + cos(θ − phase)·major + sin(θ − phase)·minor` |
| `bezier` | `controls`, `weights` when rational | The Bézier of degree `controls.length − 1` |
| `on-surface` | `curve` (the kind) | No closed form: a trim, a surface–surface intersection; use `edgePointAt` |

An ellipse's `axisU` and `axisV` are the conjugate semi-diameters it is
stored with and need not be perpendicular; `major` and `minor` are its
principal semi-axes, so its foci are `center ± √(|major|² − |minor|²)·major/|major|`.
A full circle or ellipse has `|sweepDegrees| = 360`. An ellipse's `phase` is
still in radians, an open [issue](https://github.com/commonplace-technologies/kernel/issues/721).

`faceSurface` is the untrimmed surface the face lies on. A face that is a
plane, a right circular cylinder or cone, a sphere or a torus is reported
as one whatever the kernel stores it as (a cylinder's wall is stored on
two circular rails), recognized to rounding and never approximated.

| `kind` | Fields |
|---|---|
| `plane` | `origin`, `normal` (front side), `uAxis`, `vAxis`: a flat face's `(u, v)` frame |
| `cylinder` | `origin` (a point on the axis), `axis` (unit), `radius` |
| `cone` | `apex`, `axis` (unit, opening away from the apex), `halfAngleDegrees` |
| `sphere` | `center`, `radius` |
| `torus` | `center`, `axis`, `majorRadius`, `minorRadius` |
| `ruled` | `railA`, `railB` (curve definitions): `S(u, v) = (1 − v)·A(u) + v·B(u)`, the face's own `(u, v)` |
| `nurbs` | `degreeU`, `degreeV`, `uCount`, `vCount`, `controls` (row-major, `i` along `u`), `weights`, `knotsU`, `knotsV` |
| `other` | `surface` (the kind): exact but no definition to hand out (a tangent developable, an offset); use `facePointAt` |

`intersectEdges` and `intersectEdgeFace` solve on the curves' and
surfaces' own definitions, within the kernel's tolerance, never on a
tessellation. Each parameter is the one `edgePointAt` takes. A contact
with parallel tangents is reported with `tangent: true`, not dropped;
an edge lying along another (or in a surface) is an overlap. A pierce
point is flagged `inside` when it lies on the face itself, within its
trim. Both return `null` when the solver has no answer: its module still
loading (`loadKernel()` loads it), or an edge that is a curve on a
surface that is gone. `intersectEdgeFace` reads only edges with a
definition of their own (not `on-surface` ones).

`tangentPlane` is the plane at the point of the untrimmed surface nearest
the one given; follow it with `classifyPointOnFace` to know whether that
point is on the face.

## Bodies

- `q.bodies()`: the connected pieces of the model (faces, edges and
  vertices joined by edges), each with `closed` when its faces bound a
  volume. `q.bodyOf(id)` is the piece that holds an entity.
- `q.classifyPointInBody([x, y, z], faceIds?)`: `'in'`, `'out'`, `'on'` or
  `'unknown'` against the solid the faces bound.
- `q.massProperties(options?)`: area, volume, centroid and inertia, per
  shell and in total, on the faces' own surfaces. `null` until its module
  has loaded; `loadKernel()` loads it.

## Picking

```ts
q.pickFace(origin, direction);         // { faceId, point, distance } | null
q.pickEdge(origin, direction, maxGap); // { edgeId, point, distance, gap } | null
```

Both take a ray in the model's frame. `pickFace` returns the first face
the ray meets on its own surface and inside its trim (a ray through a hole
goes on), passing over hidden faces. `pickEdge` returns the edge that
passes nearest the ray if within `maxGap` of it, nearest the ray first and
then nearest the origin. Both scan the model; see
[Build your own modeler](BUILD_A_MODELER.md#4-pick) for how a host uses
them.

## Unfolding

- `q.develop(faceId, options?)`: one face laid flat: exactly where its
  surface develops, or flattened with its strain stated unless
  `exactOnly`; a typed refusal when it cannot be.
- `q.unfold(faceIds?, options?)`: faces unfolded into nets, hinged along
  shared straight edges, every edge reported as a fold (with its signed
  angle) or a cut, and the faces left off with their reasons.

Both are `null` until the unfold module has loaded; `loadKernel()` loads
it. The `unfold`, `layOutNet` and `paperModel` functions build on them for
cutting sheets.
