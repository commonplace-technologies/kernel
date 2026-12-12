# @commonplace-technologies/kernel-stl

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: STL import with fitted geometry,
and STL export. Experimental in 0.1.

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
  // body.mesh is the kernel's HalfEdgeMesh, in meters.
}
// read.report.faces counts the faces by surface: { plane, cylinder, cone, sphere, torus, facet }.
// read.report.step is the fitted model as a STEP file.
```

- `readStl` reads binary and ASCII STL. STL has no unit: the numbers are read
  as millimeters unless you pass `unit` (`mm`, `cm`, `m`, `in` or `ft`).
- No corner moves farther than the tolerance. By default that is a millionth
  of the mesh's size, and never less than the rounding of the file's own
  32-bit numbers, which is how closely a CAD program's STL export holds its
  surfaces. A scanned or smoothed mesh needs a wider `tolerance`, in the
  file's unit. `report.moved` says how far the farthest corner moved.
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
