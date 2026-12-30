# @commonplace-technologies/kernel-3dm

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: Rhino `.3dm` import and export.
Experimental in 0.2.

`.3dm` is the file format of Rhinoceros (Rhino), McNeel's NURBS modeler,
and of the many tools built on its openNURBS toolkit. Unlike a mesh format,
it holds exact surfaces and curves, so a model can go to Rhino and come
back without being cut into triangles.

```ts
import { Model, draw, loadKernel } from '@commonplace-technologies/kernel';
import { read3dm, write3dm } from '@commonplace-technologies/kernel-3dm';

await loadKernel();
const model = new Model();
await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [0.2, 0, 0], [0.2, 0.1, 0], [0, 0.1, 0]] }, height: 0.3 });

const { bytes } = await write3dm([{ model }]);
// bytes is the .3dm file: save it as column.3dm and open it in Rhino.

const read = await read3dm(bytes);
if (read.ok) console.log(read.bodies.length, read.unit); // 1 mm
```

Both run on McNeel's [rhino3dm](https://github.com/mcneel/rhino3dm)
(openNURBS compiled to WebAssembly, MIT), a dependency of this package. It
is about 1.4 MB compressed and is loaded the first time you read or write,
not when you import the package.

## Reading

- **What comes in.** Each Brep, extrusion, surface and mesh in the file is
  a body; a block is one body, placed at each of its instances
  (`placements`). Flat faces and NURBS faces of degree up to 11 come in
  exactly, trimmed or not. A mesh comes in as its triangles.
- **Whole or facets.** A Brep comes in whole: if one of its faces cannot
  be held exactly (a degree over 11, a trim that will not close), the
  whole Brep comes in as facets from the render mesh Rhino saved with the
  file, and `stats` says why. It is never half exact and half faceted.
- **Units.** The bodies are in meters, as every reader gives them; `unit`
  says what the file stated, and `tolerance` its absolute tolerance.
- **What is not read.** Curves, points, text, dimensions, hatches, lights
  and SubD objects are counted in the `ledger`, not read. A file that
  holds nothing else is refused, and the refusal names what it holds.
- **Long files.** `signal`, `onProgress`, `onBody` and `workers` work as
  they do for `readStep` (see `serve3dmReads` for a worker).

## Writing

- **One object per model.** Each model you pass is one Brep, placed by its
  `matrix` (a column-major 4×4, as in `writeStep`). A model read in from a
  triangle mesh (every face one of its facets) goes back out as a Rhino
  mesh.
- **Exact surfaces and curves.** Faces and edges are written on the
  surfaces and curves `writeStep` writes: planes, NURBS (cylinders, cones
  and spheres as their exact rational forms), and the B-splines the
  kernel fits where a surface has no closed form, within the tolerance.
- **Trims.** openNURBS also needs each face's boundary in the surface's
  own parameters. On a flat face it is exact. On a curved face it is
  found by Newton–Raphson point inversion and fitted within the file's
  tolerance, or written as the straight line it is along a surface
  parameter; each edge records how far it lies from its trims, and the
  file's absolute tolerance covers the widest such gap.
- **Units.** Millimeters unless you pass `units` (`mm`, `cm`, `m`, `in` or
  `ft`). The file states its unit, so Rhino sizes the model right.
- **Checked before it is written.** Each Brep is checked with openNURBS's
  own validity test. One that fails is left out, and the `ledger` says
  which and why. A write never fails as a whole.

[What to expect](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-3dm/EXPECTATIONS.md)
says, in plain terms, what it reads and writes, what it changes or
refuses, and how it did on McNeel's own example files.

`@commonplace-technologies/kernel` is a peer dependency. Rhinoceros is a
registered trademark of Robert McNeel & Associates; this package is not
made or endorsed by McNeel.
