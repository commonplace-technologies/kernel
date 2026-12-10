# @commonplace-technologies/kernel-ifc

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: IFC (ISO 16739) import.
Experimental in 0.1.

- **Import** brings a building model in as context: the walls, slabs,
  columns, doors and windows an architect works beside, modeled in other
  tools.

Extruded profiles come in as exact solids: a wall is flat faces, a round
column is the kernel's own cylinder wall, and each can be edited with the
kernel's verbs. Faceted bodies come in as the flat faces the file states.
Openings are cut with the kernel's Boolean as the file is read. Anything the
reader does not read is left out and counted with a reason; it is never
approximated.

```ts
import { loadKernel } from '@commonplace-technologies/kernel';
import { readIfc } from '@commonplace-technologies/kernel-ifc';

await loadKernel(); // once, before the first read

const read = await readIfc(bytes); // a Uint8Array
if (!read.ok) throw new Error(`${read.code}: ${read.message}`);

for (const element of read.elements) {
    // element.ifcClass ('IfcWall'), element.name, element.globalId
    for (const body of element.bodies) {
        // body.mesh is the kernel's HalfEdgeMesh, in meters;
        // body.matrix (column-major 4×4) places it in the model.
    }
}
```

- `readIfc` reads IFC2X3, IFC4 and IFC4X3 files in the ISO 10303-21
  encoding. It reads extrusions and revolutions of rectangle, circle,
  steel section (I, L, T, U, C, Z, with their fillets), trapezium,
  polyline, arc and composite profiles (with voids), faceted B-reps,
  surface models, triangulated and polygonal face sets, mapped items,
  openings (`IfcRelVoidsElement`) and half-space clippings.
  [COVERAGE.md](COVERAGE.md) lists every IFC geometry entity and what the
  reader does with it.
- `stats` counts what was read by kind, and `stats.refused` the body items
  that were not, by entity and reason. `cuts` counts the openings and
  clippings cut and those the Boolean refused; an element whose opening is
  refused is kept whole there, and said so in `ledger`.
- Spaces, opening elements themselves and annotations are not building
  elements and are left out (counted in `stats.skipped`).
- The reader follows buildingSMART's normative rules for geometry, the
  implementer agreements and propositions its Validation Service checks.
  A file that breaks one is still read, in a stated way (a repeated point
  dropped, a bent face read as triangles), and `stats.rules` counts each
  break by the rule's code (`GEM111`, `BRP003`, …).

`@commonplace-technologies/kernel` is a peer dependency.
