# @commonplace-technologies/kernel-obj

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: OBJ export. Experimental in 0.2.

[What to expect from kernel-obj](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-obj/EXPECTATIONS.md)
says, in plain terms, what the package writes, what it leaves out, and how
it is tested.

OBJ (`.obj`) is the Wavefront mesh format. Blender, three.js, most renderers
and most model viewers read it. It holds triangles, the faces they belong
to, and vertex normals for shading, with colors in a companion MTL file.
Like STL it holds no exact surfaces and no unit.

```ts
import { Model, draw, loadKernel } from '@commonplace-technologies/kernel';
import { writeObj } from '@commonplace-technologies/kernel-obj';

await loadKernel();
const model = new Model();
await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] }, height: 3 });

const { text, materials } = writeObj([{ model }], { names: ['column'] });
// text is the OBJ file. materials, when some face has a color, is the MTL file it names.
```

- **Units.** The numbers are written in meters unless you pass `units`
  (`mm`, `cm`, `m`, `in` or `ft`). Meters is the default because Blender,
  three.js and most renderers read one OBJ unit as a meter. STL defaults to
  millimeters, as slicers read it.
- **Placement.** Each model may carry `matrix`, a column-major 4×4
  placement, as in `writeStl` and `writeStep`.
- **Objects and groups.** Each model is an object, named from `names` in
  order (`body1`, `body2` and so on for a model given none). Each face is a
  group named by its face id, so a renderer can pick out a face.
- **Triangles.** The file uses the tessellation `writeStl` uses: every face
  is triangulated over one shared sampling of its edges, so neighboring
  faces share their corners and the file closes where the solid closes. A
  curved face's triangles lie within a chord tolerance of its surface. By
  default each face's own size sets it, as the kernel draws it; pass
  `maxDeviation`, in the file's unit, for a finer or coarser file.
- **Normals.** Each corner of a face gets the angle-weighted mean of the
  face's triangle normals there (Thürmer and Wüthrich's weighting). A curved
  face shades smooth, and the edges between faces stay sharp.
- **Colors.** A face with a color gets a material named by the color's hex
  digits (`d2b48c` for tan) in `materials`, the MTL file's text. The OBJ
  names that file as `materials.mtl` unless you pass `materialsFile`; save
  the two side by side. A face with no color gets no material, or the
  `default` one once a material has been named.
- **What is lost.** OBJ keeps triangles, so the exact surfaces and edges
  are not in the file. For those, write STEP with
  `@commonplace-technologies/kernel-step`. The `ledger` lists the triangle
  count, what OBJ could not hold, any face that gave no triangles, the
  colors written and the unit.

An OBJ write always succeeds, so there are no refusal codes.

`@commonplace-technologies/kernel` is a peer dependency.
