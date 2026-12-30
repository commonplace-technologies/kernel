# @commonplace-technologies/kernel-gltf

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: glTF export. Experimental in 0.2.

glTF is the Khronos Group's format for showing 3D models on the web, in AR
and in renderers. three.js, Babylon, Blender, model viewers on the web,
and AR viewers on phones read it. The writer writes binary glTF (`.glb`):
one file that holds the scene and its triangles together. Like STL and OBJ,
glTF holds triangles, not exact surfaces, so the kernel does not read it
back.

[What to expect from kernel-gltf](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-gltf/EXPECTATIONS.md)
says, in plain terms, what the package writes, what it leaves out, and how
it is tested.

```ts
import { Model, draw, loadKernel } from '@commonplace-technologies/kernel';
import { writeGltf } from '@commonplace-technologies/kernel-gltf';

await loadKernel();
const model = new Model();
await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] }, height: 3 });

const { bytes } = writeGltf([{ model }], { names: ['column'] });
// bytes is the .glb file.
```

- **Units and up.** glTF is always in meters with Y up. The kernel works in
  meters with Z up, so the writer turns the model: the file's y is the
  model's z, and the file's z is the model's y reversed. This is a
  rotation, so nothing is mirrored. There is no `units` option.
- **Placement.** Each model may carry `matrix`, a column-major 4×4
  placement, as in `writeStl` and `writeStep`.
- **Nodes.** Each model is a node with its own mesh, named from `names` in
  order (`body1`, `body2` and so on for a model given none). `name` names
  the scene. Each node stands at the middle of its model, and its corners
  are written relative to that point. A small part far from the origin
  keeps its detail, which single-precision corners would otherwise lose.
- **Triangles.** The file uses the tessellation `writeStl` uses: every face
  is triangulated over one shared sampling of its edges, so the file closes
  where the solid closes. A curved face's triangles lie within a chord
  tolerance of its surface. By default each face's own size sets it, as the
  kernel draws it. Pass `maxDeviation`, in meters, for a finer or coarser
  file.
- **Normals.** Each face has its own corners, so the edges between faces
  stay sharp. Each corner gets the angle-weighted mean of the face's
  triangle normals there (Thürmer and Wüthrich's weighting), so a curved
  face shades smooth.
- **Colors.** A face's color becomes a material named by the color's hex
  digits (`d2b48c` for tan). glTF holds colors in linear light, so the
  writer converts the sRGB color. A face with no color gets the `default`
  material, a light gray. Every material is matte and not metal.
- **Sheets.** A model that is not closed, such as a paper sheet, is drawn
  on both sides. A closed solid is drawn on its outside only.
- **What is lost.** glTF keeps triangles, so the exact surfaces and edges
  are not in the file. For those, write STEP with
  `@commonplace-technologies/kernel-step`. The `ledger` lists the triangle
  count, what glTF could not hold, any face that gave no triangles, the
  colors written, the turn to Y up and the unit.

A glTF write always succeeds, so there are no refusal codes. The files pass
the [Khronos glTF validator](https://github.com/KhronosGroup/glTF-Validator)
with no errors or warnings.

`@commonplace-technologies/kernel` is a peer dependency.
