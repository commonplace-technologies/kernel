# @commonplace-technologies/kernel-stl

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: STL import with fitted geometry,
and STL export. Experimental in 0.2.

[What to expect from kernel-stl](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-stl/EXPECTATIONS.md)
says, in plain terms, what the package reads and writes, what it changes or
refuses, and how it is tested.

STL (`.stl`) is the triangle-mesh format nearly every CAD program, 3D printer
and model repository reads and writes. It stores triangles and nothing else:
no faces, no curves, no unit. Most importers bring those triangles in as they
are, so a hole is a ring of flat strips and a fillet is a staircase of facets.

There are two ways to bring an STL file in, and which one to use is the
application's choice:

- **Fitted** (the default). The reader recovers the faces the triangles came
  from, as described below.
- **As the file states** (`fit: false`). The triangles come in as they are,
  with flat neighbors joined into one face.

Fitted, the reader recovers the faces the triangles came from. It splits the mesh
into regions and fits each one with an exact plane, cylinder, cone, sphere or
torus, then builds a solid whose faces lie on those surfaces and whose edges
are exact lines, circles, ellipses, or B-spline curves where two surfaces meet
in no conic. The kernel checks that solid as it checks a solid read from a
STEP file. A part, or a patch of a part, that no surface fits comes in as the
file's own triangles, so nothing is lost.

```ts
import { loadKernel } from '@commonplace-technologies/kernel';
import { readStl } from '@commonplace-technologies/kernel-stl';

await loadKernel(); // once, before the first read

const read = await readStl(bytes, { unit: 'mm' }); // the file as a Uint8Array
if (!read.ok) throw new Error(`${read.code}: ${read.message}`);
for (const body of read.bodies) {
  // body.model is a kernel Model, in meters.
}
// read.report.faces counts the faces by surface: { plane, cylinder, cone, sphere, torus, facet }.
// read.report.step is the fitted model as a STEP file.
```

- `readStl` reads binary and ASCII STL. STL has no unit: the numbers are read
  as millimeters unless you pass `unit` (`mm`, `cm`, `m`, `in` or `ft`).
- Corners move onto their surfaces by no more than the tolerance, except
  where the file itself puts a point off its surface by more than the
  tolerance (a curved face's straight facets cutting across the curve), or
  along a seam where two surfaces meet at a tangent (a fillet running into
  a flat face). There a point can move farther. By default the tolerance is
  a millionth of the mesh's size, and never less than the rounding of the
  file's own 32-bit numbers, which is how closely a CAD program's STL
  export holds its surfaces. An ASCII file that prints its numbers to six
  or seven digits (OpenSCAD prints six) holds them only that closely, and
  is fitted to the rounding of its last digit; where a piece does not fit
  at that, it is fitted again at the 32-bit rounding, and that reading is
  kept unless it leaves more pieces as triangles. `report.bodies` gives
  the tolerance each body was fitted to. A scanned or smoothed mesh needs
  a wider `tolerance`, in the file's unit. `report.moved` says how far the
  farthest corner moved: compare it with the tolerance.
- Spheres and tori are read exactly, but they are not paper surfaces: a
  paper surface bends one way only, and these curve two ways. Planes,
  cylinders and cones are paper surfaces.
- What the fitter does not recover: a freeform (NURBS) face comes in as
  triangles, as does a region too small to tell its surface from its
  neighbors'. `report.unfitted` names each piece brought in whole as
  triangles, and why.
- A fitted surface is a reading of the mesh, not the file's own geometry,
  and an application should say so wherever it shows or exports the body.
  `report.bodies` lists each body with `fitted` (true when its faces were
  fitted, false when it is the file's triangles) and the `tolerance` its
  corners lie within.

How it works, with the names of the methods: flat groups by region growing
with a principal component analysis plane at each step; curved regions seeded
from neighboring flat groups and fitted from the triangles' normals (the axis
of a cylinder or cone as the least eigenvector of the normals' scatter, a
sphere's center as the point nearest the normal lines, a torus from its core
circle), each fit refined by the Levenberg–Marquardt method on the corners'
distances; corners placed on all their surfaces by Gauss–Newton steps; edges
recognized as lines, circles (Kåsa fit), ellipses (a conic fit), or else
cubic Hermite B-spline curves subdivided until they lie on both surfaces.

## Fitting your own patches

`fitSurface` is the reader's fitter on its own, for an application that has
already split a triangle mesh into patches, such as a tool that cuts a scan
into paper pieces. It fits one plane, cylinder, cone, sphere or torus to a
patch and gives it back in the kernel's own surface terms (`SurfaceDef`).

```ts
import { fitSurface, largestSurfaceDistance } from '@commonplace-technologies/kernel-stl';

// points: { x, y, z }[]; triangles: [i, j, k][] into points, counterclockwise seen from outside.
const fit = fitSurface({ points, triangles }, { kind: 'cone', objective: 'minimax' });
if (fit && fit.largestDistance <= gap) {
  // fit.surface is { kind: 'cone', apex, axis, halfAngleDegrees }: one piece within the gap.
}
```

- `objective: 'least-squares'` (the default) makes the sum of the corners'
  squared distances least. `'minimax'` makes the largest distance least,
  which is the one to use when every corner must stay within a gap: a
  least-squares fit can leave one corner outside a gap that a minimax fit of
  the same kind keeps it inside. `'estimate'` returns the closed-form first
  estimate without refining it: much quicker and looser, for ranking many
  candidate patches (which pair of neighbors to merge next, say) before
  fitting the ones you keep by least squares or minimax.
- `largestDistance` and `rmsDistance` say how well it fits, in the points'
  unit. `largestSurfaceDistance(surface, points)` measures any surface of
  these kinds against any points.
- `start` refines from a surface you have, such as the fit of a smaller
  part of the patch, instead of estimating one.
- `fitSurface` returns null when the patch says nothing about that kind: a
  flat patch has no cylinder axis, for example. Every result carries
  `fitted: true`, because it is a reading of sampled points, not geometry
  from a model.

How it works: a plane is the principal component analysis of the corners. A
curved surface is estimated from the triangles' normals, as the reader does,
then refined by the Levenberg–Marquardt method on the corners' distances.
The minimax fit carries that fit through Lp fits for p = 4, 8, 16, up to
256 (the Pólya algorithm: an Lp fit tends to the minimax fit as p grows),
each by Gauss–Newton steps, and keeps the surface with the least largest
distance. It is never farther off than the least-squares fit. An Lp fit's
largest distance is within a factor n^(1/p) of the minimax one for n
corners (about 2.5% for 500 corners at p = 256); in the package's tests it
lands within 1%.

## Fitting a mesh with paper pieces

`paperFit` turns a scan or a sculpted mesh into one sheet of paper pieces:
planes, cylinders and cones, each within a gap of the mesh, joined by glued
seams. It seeks few pieces, but does not prove there is no smaller count,
and you decide where seams may go.

```ts
import { paperFit } from '@commonplace-technologies/kernel-stl';
import { unfold } from '@commonplace-technologies/kernel';

// points: { x, y, z }[]; triangles: [i, j, k][] into points, counterclockwise seen from outside.
const fit = paperFit({ points, triangles }, { gap: 0.5 });
if (fit.ok) {
  fit.pieces;          // each piece's surface, its triangles, and how far it stands from the mesh
  fit.distances;       // how far the sheet stands from the mesh, measured at every point
  fit.largestDistance; // the larger of distances.fromMesh and distances.fromSheet
  const net = unfold(fit.model, undefined, { exactOnly: true });
}
```

- `gap` is the largest distance a piece may stand from the mesh, in the
  points' unit. Two pieces' sides along a seam may run up to twice the gap
  apart, so each seam is written as a glued seam with that gap
  ([Glued seams](../../docs/kernel/PAPER.md#glued-seams)).
- `kinds` limits the surfaces a piece may be, such as `['plane']` for flat
  facets only. All three by default.
- `sharpDegrees`, in degrees (30 by default): an edge where the triangles'
  normals turn more than this is always a seam.
- `seamCost` holds a factor for each triangle side (three per triangle, side
  `k` from corner `k` to corner `k + 1`), 1 where you leave it out: below 1
  where a seam is welcome (a crease, a valley, the underside), above 1
  where it is not.
- `leaveOff` says which pieces are left off the sheet: `'narrow'` (the
  default) or `'nothing'`. See below.
- The result's `mesh` has one face per piece, except that a cylinder or cone
  piece that winds nearly all the way round its axis is cut into strips
  along straight rulings. A piece's holes are its face's inner loops, and
  a piece whose triangles meet at a corner alone is a face per side of
  that corner. It has already passed `validate`.
- A piece that cannot be one face (its outline crosses itself once its
  corners are on the surfaces), or that no plane, cylinder or cone holds
  within the gap at every point, is drawn as its own triangles, flat, and
  `asTriangles` says why. Those triangles are the mesh's own.
- A mesh with an edge shared by more than two triangles, or with no
  triangles, is refused as `'invalid-mesh'`. A triangle soup is welded at
  corners that are equal.

### What the distances measure

Every distance is measured at every point of the mesh and of the sheet, not
only at the mesh's corners: a flat side of a prism stands inside the
cylinder through its corners, however near the corners are.

- `distances.fromMesh`: the largest distance from a point of the mesh (the
  part the pieces stand for) to the sheet.
- `distances.fromSheet`: the largest distance from a point of the sheet to
  the mesh.
- `distances.outline`: the largest distance from a point of the mesh's open
  edges to the sheet's, and from a point of the sheet's open edges to the
  mesh's or to a piece left off.
- `distances.seam`: the largest distance between the two sides of a glued
  seam. Each side stands within the gap of the mesh, so this is at most
  about twice the gap.
- `distances.margin`: each value above is never under the true distance,
  and at most this much over it (about a sixteenth of the gap).
- Each piece has its own `distances.fromMesh` and `distances.fromSheet`, and
  its `largestDistance` is the larger of the two.

Where pieces meet, a corner moves into the neighbors' surfaces (within a
glued seam's gap), and a face's outline is drawn through fewer corners than
the mesh has, so a sheet can stand a little farther from the mesh than its
pieces' surfaces do. So the pieces are fitted to 90% of the gap, and again
to 80% and 70% if the sheet as drawn still measures past the gap. If none
holds, the result is the nearest sheet tried, and its `distances` (and each
piece's `largestDistance`) say by how much it stands past the gap. A seam's
two sides may each stand on either side of the mesh, so `distances.seam`
can reach twice the gap.

On the test models (spot, fandisk, the Utah teapot and the Stanford bunny,
at a gap of 2% of the model's largest side) spot, the teapot and the bunny
came within the gap at 90%, and fandisk measured 1.2 times the gap on one
cone piece. Seams opened to at most 1.66 times the gap.

### Pieces left off

By default (`leaveOff: 'narrow'`) a piece narrower than the gap (no point of
it lies more than half the gap from its own edge, or it is a sliver with no
area) is left off the sheet. It is not in `pieces`, and the sides of its
neighbors beside it are open edges of the sheet, like the mesh's own. A
narrow piece can still matter (a flange, a tab, a strip that holds two parts
together), so the result says what was left off:

- `leftOff.triangles`: the input triangles in the pieces left off, including
  any a seam split with a kept piece.
- `leftOff.area`: those pieces' share of the mesh's area, 0 to 1.
- `leftOff.pieces`: each piece left off, with its triangles, its outline
  loops on the mesh (enough to draw it), and `opensHole`: whether leaving it
  off opens a hole the mesh does not have.
- `leftOff.splitsSheet`: whether leaving them off splits the sheet into more
  parts than the mesh has.

On the test models, at a gap of 2% of the model's size, this left off at
most 2.5% of the surface. With `leaveOff: 'nothing'` every piece is kept,
narrow or not, and `leftOff` is absent. A mesh whose every piece is narrow
is refused as `'failed'` unless every piece is kept.

### How it works

After D-Charts (Julius, Kraevoy and Sheffer, 2005): seeds of a few
triangles each are merged greedily, cheapest first (hierarchical face
clustering), while the union still fits one plane, cylinder or cone within
the gap and still lies flat without overlapping. Greedy merging finds a
small count, not a proven least one. Each union is fitted by the minimax
fit above (the Pólya algorithm), which is never farther off than the
least-squares fit on the points it is fitted on; it is a local fit, so it
is not proven the least largest distance either. The union is then held to
the gap at every point of its triangles, not only at its corners: in closed
form for a plane or a cylinder (and a cone in front of its apex), and where
a point lies past the gap the surface is fitted again with that point added,
one more each round (Remez's first algorithm). The borders between the
charts are then shortened all at once by graph cut, alpha-expansion
(Boykov, Veksler and Zabih, 2001) over Dinic's maximum-flow algorithm, with
`seamCost` weighting each side, and a triangle may change charts only if
every point of it stays within the gap. Seams are cut straight through the
triangles they cross where both sides stay within the gap
(Ramer–Douglas–Peucker splitting decides where a seam bends), and a chart
that wraps round its axis is slit along one straight ruling. Each outline
is thinned by Ramer–Douglas–Peucker within a quarter of the gap, and a
corner moves only as far as it must to come within half the glue gap of
every surface that meets there (alternating projection).

The distances are measured by branch and bound on a Lipschitz bound
(the bound of Piyavskii's method, 1972, applied cell by cell): a distance
changes no faster than the point moves, so over a triangle it is at most
its value at the centroid plus the centroid's distance to the farthest
corner, and the triangle with the largest such bound is split in four
until that bound is within the margin of the largest value found. Where a
tighter bound is known it is used instead: the distance to one triangle,
to a flat patch of them, or to a plane is convex, so over a triangle it is
largest at a corner. Nearest triangles are found in a bounding volume
hierarchy. Each face of the sheet is measured as the kernel draws it, laid
on its piece's surface.

## Writing STL

`writeStl` writes kernel bodies as STL, binary by default:

```ts
import { writeStl } from '@commonplace-technologies/kernel-stl';

const { bytes, triangles } = writeStl([{ mesh }], { unit: 'mm' });
```

- The numbers are written in millimeters unless you pass `unit`. A body may
  carry `matrix`, a column-major 4×4 placement.
- A curved face becomes triangles within a chord tolerance of its surface.
  By default each face's own size sets it, as the kernel draws it; pass
  `maxDeviation`, in the file's unit, for a finer or coarser file.
- `ascii: true` writes ASCII STL. `name` goes in the file's header.
- STL keeps triangles only: the exact surfaces, the edges and the faces'
  names are not in the file. For those, write STEP with
  `@commonplace-technologies/kernel-step`.

`@commonplace-technologies/kernel` is a peer dependency.
