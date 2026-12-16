# @commonplace-technologies/kernel-ifc

An interop add-on for `@commonplace-technologies/kernel`, the modeling kernel
for architecture based on paper surfaces: IFC (ISO 16739) import.
Experimental in 0.1.

[What to expect from kernel-ifc](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-ifc/EXPECTATIONS.md)
says, in plain terms, what the package reads, what it refuses, and how it
is tested.

- **Import** brings a building model in as context: the walls, slabs,
  columns, doors and windows an architect works beside, modeled in other
  tools, and with them everything else the file holds about them.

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
  encoding. It reads extrusions (tapered ones too) and revolutions of
  rectangle, circle, ellipse, steel section (I, asymmetric I, L, T, U, C, Z, with their
  fillets and sloped flanges), trapezium, center line, polyline, arc, B-spline, Bézier
  and composite curve profiles (with voids), and profiles made of several
  of these; swept disks (bars and pipes, their bends
  exact); CSG primitives (block, pyramid, cylinder, cone and sphere, the
  curved ones exact) and Boolean differences, unions and intersections; advanced B-reps
  (faces on planes, cylinders, spheres, tori and B-spline surfaces, read
  by the STEP reader's B-rep code); faceted B-reps (with voids),
  surface models, triangulated and polygonal face sets, mapped items,
  openings (`IfcRelVoidsElement`) and half-space clippings. Elements
  placed on a grid (`IfcGridPlacement`) are placed where its axes cross,
  and elements placed along an alignment (`IfcLinearPlacement`) at their
  distance along it, turned with it. Alignment curves are read in full
  (lines, arcs, every IFC 4.3 spiral and polynomial curve, gradients and
  cant), solids and surfaces made of sections along one
  (`IfcSectionedSolidHorizontal`, `IfcSectionedSurface`) are built, and
  each alignment's axis comes back as a wire body. Where the kernel has no
  exact form (a spiral, a graded run, the edges of a sectioned solid), the
  curve is fitted as cubic pieces within the file's precision, counted in
  `stats.fittedCurvePieces` and said in `ledger`.
  [COVERAGE.md](COVERAGE.md) lists every IFC geometry entity and what the
  reader does with it.
- `stats` counts what was read by kind, and `stats.refused` the body items
  that were not, by entity and reason. `cuts` counts the openings and
  clippings cut and those the Boolean refused; an element whose opening is
  refused is kept whole there, and said so in `ledger`.
- Every element with a shape is in `elements`, each with its number in
  the file (`entity`). One whose body was not read, or not built, is
  there with no bodies, and `refused` says why.
- Spaces, opening elements themselves and annotations are not building
  elements and have no bodies (counted in `stats.skipped`); they are in
  the document, like everything else in the file.
- The reader follows buildingSMART's normative rules for geometry, the
  implementer agreements and propositions its Validation Service checks.
  A file that breaks one is still read, in a stated way (a repeated point
  dropped, a bent face read as triangles), and `stats.rules` counts each
  break by the rule's code (`GEM111`, `BRP003`, …).

## The source document

The bodies hold geometry alone. Everything else in the file (property
sets, quantities, materials, types, the site, building and story an
element stands in, classifications, and every other entity) is in
`read.document`, read-only and as the file states it. The two are joined by
each element's `globalId`, which an application keeps with the bodies in
its own model.

```ts
const doc = read.document!;
for (const element of read.elements) {
    doc.propertySets(element.globalId); // [{ name: 'Pset_WallCommon', properties: [{ name: 'IsExternal', value: true, … }], … }]
    doc.quantities(element.globalId); // its quantity sets
    doc.materials(element.globalId); // a material, a layer set with thicknesses, …
    doc.typeOf(element.globalId); // its type, or null
    doc.containedIn(element.globalId); // story, building, site, project
    doc.classifications(element.globalId);
}
```

- The lookup functions above follow IFC's relationship entities for one
  element and return plain values, each with the number of the entity it
  came from. An element's type's property sets, materials and
  classifications come after its own, marked `source: 'type'`. Values are
  in the file's units and names as the file spells them.
- `doc.entity(n)`, `doc.ofType('IfcWall')`, `doc.byGlobalId(g)` and
  `doc.referencedBy(n)` reach every entity and attribute of the file, by
  position, so nothing the lookup functions leave out is out of reach.
- `doc.toPart21()` writes the document back out as an IFC file: the same
  entities, with the same numbers and values. It is equivalent to the file
  read, not the same bytes. The document does not keep the file's bytes,
  so whitespace, comments, the order of entities and each number's exact
  spelling (`1.E-05` is written `0.00001`) are not kept. An application
  that needs the original bytes, to save the file unchanged or to hash it,
  keeps the bytes it passed to `readIfc`.
- The document costs memory: about seven times the file's size (a 13 MB
  file reads to about 90 MB). `readIfc(bytes, { document: false })` reads
  the bodies alone, and `readIfcDocument(bytes)` reads the document alone,
  building no geometry.

## Choosing what to build, and where the model stands

```ts
const read = await readIfc(bytes, {
    select: { classes: ['IfcWall', 'IfcSlab'], within: ['Level 2'] },
});
```

- `select` builds only the elements it chooses: by class (`IfcWall` also
  takes `IfcWallStandardCase`), by GlobalId, by the story, space, building
  or site an element stands in (name or GlobalId), by a box in model
  meters, or by a test of your own. Each criterion given must hold. An
  element left out is never built, and is counted in `stats.unselected`.
  The box test reads each element's box from the file before the build;
  that box is never smaller than the body, so no element the box reaches
  is left out. A body swept along a path is always kept. An opening in a
  chosen element is cut whether or not openings are chosen.
- Each body is in its element's own frame, in meters; its `matrix`
  (double precision) places it, survey offsets and all. Nothing is moved
  to a shared origin. `doc.georeference()` gives what the file states
  about where the model stands on the earth: the map conversion
  (eastings, northings, height, rotation, scale), its coordinate system
  (often an EPSG code), the site's latitude, longitude and elevation, true
  north, and the context's world coordinate system. None of it is applied
  to the bodies.

`@commonplace-technologies/kernel` is a peer dependency.
