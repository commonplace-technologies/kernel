# @commonplace-technologies/kernel-3mf

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: 3MF export. Experimental in 0.2.

3MF (`.3mf`, the 3D Manufacturing Format, ISO/IEC 25422) is the format 3D
printers and their slicers read in place of STL. Like STL it holds
triangles, but it also states its unit, keeps each part separate and
named, and carries colors.

```ts
import { Model, draw, loadKernel } from '@commonplace-technologies/kernel';
import { write3mf } from '@commonplace-technologies/kernel-3mf';

await loadKernel();
const model = new Model();
await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [0.2, 0, 0], [0.2, 0.1, 0], [0, 0.1, 0]] }, height: 0.3 });

const { bytes } = write3mf([{ model }], { names: ['column'] });
// bytes is the 3MF file: save it as column.3mf.
```

- **Units.** The file states its unit, millimeters unless you pass `units`
  (`mm`, `cm`, `m`, `in` or `ft`). Millimeters is the default, as in
  `writeStl`, because printers work in them; a slicer reading the file
  sizes the part right whatever the unit.
- **Placement.** Each model may carry `matrix`, a column-major 4×4
  placement, as in `writeStl` and `writeStep`.
- **Parts.** Each model is a part of its own, named from `names` in order
  (`body1`, `body2` and so on for a model given none), so a slicer lists
  them separately. `name` sets the file's title.
- **Triangles.** The file uses the tessellation `writeStl` uses: every face
  is triangulated over one shared sampling of its edges, so neighboring
  faces share their corners and a part closes where the solid closes. A
  curved face's triangles lie within a chord tolerance of its surface. By
  default each face's own size sets it, as the kernel draws it; pass
  `maxDeviation`, in the file's unit, for a finer or coarser file.
- **Closed and open.** A model that closes is written as a solid part,
  which a printer fills. A model that does not close, such as a sheet, is
  written as a surface, which a slicer may show but not fill; the `ledger`
  counts those.
- **Colors.** A face's color becomes one of the file's base materials,
  named by its hex digits (`#D2B48C` for tan). In a part with some color,
  a face with none is gray (`#CCCCCC`). A slicer shows the colors; whether
  a printer uses them is up to the printer.
- **What is lost.** 3MF keeps triangles, so the exact surfaces and edges
  are not in the file. For those, write STEP with
  `@commonplace-technologies/kernel-step`. The `ledger` lists the triangle
  count, what 3MF could not hold, any face that gave no triangles, the
  models written as surfaces, the colors written and the unit.

A 3MF write always succeeds, so there are no refusal codes. The file is
checked with the 3MF Consortium's own reader, lib3mf
(`scripts/3mf/check.py`). [What to expect](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-3mf/EXPECTATIONS.md) says, in plain
terms, what it writes, what it leaves out, and how it did on the test parts.

`@commonplace-technologies/kernel` is a peer dependency.
