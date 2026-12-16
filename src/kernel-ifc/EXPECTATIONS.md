# What to expect from kernel-ifc

![The Clinic building model read by kernel-ifc](../../docs/kernel/figures/expectations/ifc-signature.png)

*Clinic_Architectural.ifc, one of buildingSMART's sample files, as kernel-ifc reads it. It has 2,586 elements, and all 433 openings are cut exactly; the curved walls and arched windows stay true arcs. Walls are drawn white, windows blue and doors tan.*

## What it is, and what it isn't

`kernel-ifc` reads an IFC file and gives you its building elements as solids the Commonplace kernel can edit, along with everything else the file says about them. It exists so that a model built in another tool can come in as **context**: the walls, slabs, columns and openings you design beside.

It is an importer, and only an importer. It does not write IFC, it does not check that a file follows the standard, and it does not hold a building model of its own. The geometry goes into the kernel, and the rest of the file (property sets, materials, types, stories) stays as the file states it, for your application to use. It is experimental in version 0.1, and the API may change.

Two promises shape everything below:

- **What it reads, it reads exactly.** A wall is flat faces where the file says flat, and a round column is a true cylinder, not a polygon of many sides.
- **What it can't read exactly, it refuses, and it says so.** It never quietly swaps in an approximation. A refused element is still listed, with no body and the reason it was left out.

## How we expect it to be used

These are the jobs it is built for:

- **Designing beside an existing building.** Bring in the architect's or engineer's model, and design an addition, a fit-out, a canopy or a facade system against it. Because the bodies are exact, you snap to the true face of a wall or the true axis of a column, not to a facet near it.
- **Making parts that fit what's there.** Take an element's exact surface and work on it with kernel operations: cut it, offset it, or unfold it into flat parts. A panel that wraps a curved wall can be laid out from the wall's real cylinder.
- **Checking fit.** Use exact Booleans to ask whether a new element runs into the existing structure, and by how much. Because nothing was faceted, a near miss is not reported as a clash, and a clash is not hidden as a near miss.
- **Checking quantities.** Compute volumes and areas from the exact bodies, and compare them with the quantities the file states. That is a quick way to find a model whose numbers don't match its geometry before it goes out for pricing.
- **Picking out what you need.** Use the document's lookups to select, for example, the walls on level 2 with a given fire rating, then take just those bodies. Geometry and data join by GlobalId.
- **Running in a pipeline.** The reader is plain TypeScript with no native code and no WASM. The same code runs in a browser or in Node, so a server can import files in batch with the same results a user sees.

And these jobs it is not meant for:

- **Fast viewing of large models.** If all you need is to look at a big federated model, a display-mesh viewer will open it in a fraction of the time. Exact geometry pays off when you edit or measure it.
- **Editing IFC and saving it back.** It reads IFC and does not write it. Changes made in the kernel don't go back into the file.
- **Certifying a file.** It reads buildingSMART's geometry rules and counts the breaks, but it is not a validator. Use buildingSMART's validation service for compliance.

## What you get back

One call, `readIfc(bytes)`, returns three things:

- **Elements.** Every building element with a shape: its IFC class (`IfcWall`), its name and its GlobalId. Each comes with zero or more **bodies**, each a kernel mesh in meters plus a matrix that places it in the model. An element with no body is still in the list, and its `refused` field says why.
- **The document.** Everything else in the file, unchanged and read-only: property sets, quantities, materials, types, the story an element stands in, classifications, and every other entity. It joins to the bodies by GlobalId. The lookups (`propertySets`, `materials`, `containedIn` and others) answer the common questions, and the raw entities answer the rest.
- **The counts.** What was read, by kind. What was refused, by entity and reason. How many openings were cut. Which of buildingSMART's geometry rules the file breaks, if any.

Some things are not elements and come back with no body: spaces, the opening elements themselves, and annotations. They are counted, and they are in the document.

## Choosing what to read

You don't have to build the whole model. `readIfc(bytes, { select })` builds only the elements you choose, and an element left out costs almost nothing, because it is never built. You can choose by:

- **Class:** for example `['IfcWall', 'IfcSlab']`. A class also takes its standard-case and elemented-case forms, so `IfcWall` takes `IfcWallStandardCase`.
- **Where it stands:** a story, space, building or site, by name or GlobalId.
- **GlobalId:** a list your application already holds.
- **A box** in model coordinates, in meters. The reader works out each element's box from the file before building it. That box can be a little larger than the element, never smaller, so the box test may take in an element it doesn't quite reach, but it never drops one it does. A body swept along a path is always kept, because its box isn't known until it is built.
- **Your own test**, shown each element's class, name, GlobalId and where it stands.

![The Clinic read three ways: whole, one story, and a box](../../docs/kernel/figures/expectations/ifc-select.png)

*The Clinic read three ways. Left: the whole model. Middle: `within: ['Second Floor']`. Right: a box around one corner of the building. The box is generous, so a wall that reaches into it comes in whole.*

All the criteria you give must hold. An opening in a chosen wall is still cut, whether or not openings were chosen. Elements left out are counted in `stats.unselected`.

A good pattern for large files is to read the document first. `readIfcDocument(bytes)` builds no geometry and takes seconds. Show the user the stories and classes, then build what they pick.

## What it reads, and what "exact" means

Most elements in most building files are extrusions: a profile pushed along a direction. Those, and nearly every other kind of solid in IFC2X3, IFC4 and IFC4X3, come in exactly:

- **Extrusions and revolutions** of rectangles, circles, ellipses, steel sections (I, L, T, U, C and Z, with their fillets and sloped flanges), polylines, arcs and spline curves.
- **Swept solids:** bars and pipes (their bends are true tori), and profiles swept along a path.
- **Primitives:** blocks, pyramids, cylinders, cones and spheres.
- **Booleans:** differences, unions and intersections, and the openings that doors and windows cut. These are made with the kernel's own exact Boolean.
- **B-reps:** faces on planes, cylinders, spheres, tori and B-spline surfaces.
- **Mesh bodies** (triangulated and faceted): read as the flat faces the file states, no more and no less.
- **Curve sets:** lines and arcs come in as wires, and points as point marks, each tagged with the entity it came from.
- **Placements:** local, on a grid, and along a road or rail alignment.
- **Alignments:** the line a road or rail follows, with its spirals, gradients and cant, and solids and surfaces made of sections along one.

"Exact" means the body holds the shape the file describes, to the precision of the arithmetic. Flat faces stay flat, a circle stays a circle and an ellipse stays an ellipse. A spline stays the same spline. The reader adds no tessellation of its own.

One kind of curve has no exact form in the kernel: the spirals and graded runs of an alignment, and the edges of a solid made of sections along one. Those are fitted as cubic pieces within the file's own stated precision, and each one is counted (`stats.fittedCurvePieces`) and named in the ledger. Nothing else is fitted.

A mesh body is exact as well, though only as a mesh. If the file stores a round column as 32 flat facets, you get 32 flat facets. The reader doesn't guess at the cylinder the author meant.

[COVERAGE.md](COVERAGE.md) lists all 177 IFC geometry entities and what the reader does with each. It is generated from the code and checked by a test, so it can't drift.

## What it refuses, and how you'll know

A refusal is never silent. It shows up in three places:

- The element is still in `elements`, with no body (or fewer bodies), and `refused` gives the reason in plain words. For example: `a corner was not mitered`.
- `stats.refused` counts every refused item across the file, by entity and reason, so you can tell a user "3 of 2,586 elements were left out" and why.
- If an opening can't be cut, the wall is kept **whole** rather than wrong, and the ledger says which opening was skipped.

What is refused today, and why:

- **Shapes the file describes badly.** Examples: a B-rep whose faces don't close into a solid, a bar that runs into itself, a face whose edges miss its surface by more than the file's own precision. Other readers often draw these anyway, as best they can. This one reports them.
- **Shapes with no exact form in the kernel yet.** Surfaces of extrusion and of revolution, surfaces trimmed by a curve or a rectangle, tapered revolutions, crane-rail profiles and offset curves in space. COVERAGE.md lists all 20. Only two of them turn up in the test corpus: surfaces of linear extrusion (in 7 files) and planes trimmed by a curve (in 4).
- **Pre-release schemas.** A few sample files use draft IFC 4.3 entities (marked RC in the file header) that changed before the standard was published.

In the public test corpus (103 files, 41,930 elements read), 71 body items are refused:

- 35 are the bars of two rebar models, whose bars touch themselves;
- 22 are in pre-release IFC 4.3 files;
- the remaining 14 are in single-shape test files built to probe the edges of the standard.

Three openings in one more file can't be cut exactly, so those three walls are kept whole.

## Where it may disagree with other IFC tools

If you open the same file in another viewer, most elements will match to the millimeter. Where they don't, this is usually why:

- **Curves.** Other tools turn curves into facets for display, so their volumes and areas run slightly small. This reader keeps the true curve.
- **Bad geometry.** Where a file is broken, another tool may draw something plausible. This reader refuses it and names the reason (see above). An element missing here that appears elsewhere is usually this case.
- **Where the standard is silent.** In a few spots, IFC doesn't pin down a shape. One example is where a sloped flange's thickness is measured on I, L and T sections. There the reader follows IfcOpenShell, the most widely used open-source reader, and COVERAGE.md says so at each such spot.
- **Rule breaks.** A file that breaks one of buildingSMART's geometry rules is still read, in a stated way: a repeated point is dropped, and a bent face is read as triangles. `stats.rules` counts each break by its rule code.
- **Openings.** Openings are cut with an exact Boolean. If a cut can't be made exactly, the wall stays whole instead of coming out wrong, and the ledger says so.

The test record (below) lists every disagreement with IfcOpenShell. All but four have a known cause, and those four are in three single-shape test files from one exporter, each a B-spline profile or surface: one element's volume and three elements' positions differ. In one of them the file's own stated volume agrees with this reader. They are open, and they are listed in the record.

## Size, speed and memory

Exact geometry costs more than a display mesh, so plan for it on large files. These times were measured in Node on a four-core cloud machine:

| File | Elements | Openings cut | Read time |
|---|---:|---:|---:|
| Duplex apartment | 215 | 57 | about 5 s |
| Medical clinic, architecture | 2,586 | 433 | about 25 s |
| Esplanades | 1,958 | 636 | about 47 s |

- **Memory.** The largest file in the test corpus (a 74 MB architectural model with 3,498 elements) reads in about 72 seconds and peaks at about 2.6 GB of memory, most of it the editable bodies themselves.
- **The document** takes about seven times the file's size in memory. If you only need geometry, `readIfc(bytes, { document: false })` skips it. If you only need the data, `readIfcDocument(bytes)` builds no geometry.
- **Openings** dominate the time on files that have many of them, because each one is an exact Boolean.
- **A long read need not hold up the page.** With `signal` the read stops when you cancel it; `onProgress` hears how far it has got; `onBody` gets each element's bodies as soon as the element is final, before the read ends; and `workers` spreads the read over workers, so the page stays live.

## Coordinates and location

The reader keeps the model where the file puts it, and moves nothing.

- **Each body is in its element's own frame**, in meters, and its `matrix` places it in the model. The matrix is double precision and includes the whole placement chain. That chain includes the site, which in many files sits at survey coordinates kilometers from zero. Nothing is shifted to a shared origin, and nothing is rounded, so a building at national-grid coordinates keeps its full precision.
- **The kernel has no notion of where the world is.** Its tolerances scale with the size of what it works on, not with the distance from zero.
- **Georeferencing is carried, not applied.** `document.georeference()` returns what the file states: the map conversion to a projected coordinate system (eastings, northings, height, rotation and scale), that system's name (often an EPSG code), the site's latitude, longitude and elevation, and true north. Applying any of it is the application's choice.
- **True north is a fact about the model, not a transform.** It doesn't rotate anything.
- **The context's world coordinate system is reported, not applied.** IfcOpenShell doesn't apply it either. All 103 corpus files set it to the identity.

One practical warning for anyone displaying the bodies: GPU vertex positions are single precision, which resolves only about half a meter at 5,000 km. Keep each body in its own frame, and shift the scene by a local origin near the model. Don't bake survey coordinates into vertices.

## How it's tested, and how to report a file

The reader is tested against a public corpus of 103 IFC files: buildingSMART's sample and unit-test files, plus several full buildings. Every change runs the smaller files, and the whole corpus runs nightly. For each element, the result is checked three ways:

- against the volume and bounding box IfcOpenShell computes for it (worked out once, offline, and saved as numbers);
- against the quantities the file itself states, where it states them;
- against its own earlier result, so that a change that makes any element worse fails the build.

On the current record, 38,179 element volumes and 41,844 element boxes agree with IfcOpenShell, and 12,736 agree with the file's own figures. Every disagreement is listed with its cause, or marked open where the cause isn't known yet.

Two more suites run nightly. All 35 of buildingSMART's certification files read, and 34 agree with IfcOpenShell in full; in the last, one landscaping element is refused. Its 853 validation test files, small files built to pass or fail one rule of the validation service, all read without the reader stopping. There are also 120 generated files whose volumes are known by formula, files broken on purpose to check that the reader fails cleanly, and closed-form tests for each kind of shape.

**If a file reads wrong**, or an element is refused that you think shouldn't be, open an issue with the file (or the smallest part of it that shows the problem), the element's GlobalId, and what you expected. A file that reads wrong goes into the corpus, so the fix stays fixed.
