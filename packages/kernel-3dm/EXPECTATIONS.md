# What to expect from kernel-3dm

## What it is, and what it isn't

`kernel-3dm` reads and writes `.3dm`, the file format of Rhinoceros (Rhino), McNeel's NURBS modeler, and of the many tools built on its openNURBS toolkit. Unlike a mesh format, a `.3dm` file holds exact surfaces and curves, so a model can go to Rhino and come back without being cut into triangles.

It reads and writes. It runs on McNeel's rhino3dm (openNURBS compiled to WebAssembly), which comes with the package and loads the first time you read or write. It is experimental in version 0.2, and the API may change.

Two promises shape everything below:

- **Exact, or said.** A face comes in, or goes out, on its exact surface, or the ledger says it didn't and why. Nothing is silently faceted.
- **Whole bodies.** A Rhino object comes in whole: exact, or as facets. It is never half exact and half faceted.

## How we expect it to be used

- **Bringing a Rhino model in as context.** A site, a neighboring building, a product to design around: read it, and place your paper-surface work beside it.
- **Sending a model to Rhino.** Write what you made with the kernel, open it in Rhino, and carry on there: render it, detail it, send it to fabrication from there.
- **Round trips.** Read a file, change part of it, and write it back. Faces you didn't touch go back out on their own surfaces.

And these jobs it is not meant for:

- **Rhino's drawing objects.** Curves, points, text, dimensions, hatches and lights are counted, not read. Grasshopper definitions are not read at all.
- **SubD.** Rhino's subdivision objects are counted, not read. Convert them to NURBS in Rhino first (`ToNURBS`).
- **Materials, layers' colors and render settings.** Layers are read as names; render materials are not kept.

## What you get back

`read3dm(bytes, options)` returns, when it reads the file:

- **`bodies`**: the bodies, in meters, each with its `placements` when it is a block placed more than once.
- **`unit`**: the unit the file stated, and **`tolerance`**: its absolute tolerance, in meters.
- **`stats`**: how the faces came in: flat, exact NURBS, from Rhino's render mesh, or sampled, and for each one that came in as facets, why.
- **`ledger`**: what was kept, changed, assumed or left out, in sentences.

`write3dm(bodies, options)` returns:

- **`bytes`**: the `.3dm` file.
- **`ledger`**: what went in exactly, what changed on the way out, and what was left out.

## What it reads

- **Breps, extrusions and surfaces** come in as bodies. Flat faces are exact, with their holes. NURBS faces of degree up to 11 are exact, trimmed or not, their edges Rhino's own curves.
- **Faces that close on themselves** (a tube, a ring) are cut along the middle into two faces, joined along the cut: a NURBS face in the kernel does not meet itself along a seam. The cut is exact; the ledger counts it.
- **Meshes** come in as their triangles, each quad split in two.
- **Blocks** come in as one body, placed at each of their instances, nested or not.
- **Units.** Every body is in meters. A file that states no unit is read as millimeters, the unit most Rhino files use, and the ledger says so.

A Brep comes in as facets, from the render mesh Rhino saved with it, when one of its faces cannot be held exactly. The reasons, as `stats` counts them:

- a side of the surface across its first direction is a single point (a pole on the other two sides is held);
- a trim curve that could not be read exactly;
- faces that do not join into one shell within the file's tolerance;
- a surface of degree above 11, or one closed in both directions and trimmed (a trimmed torus).

When a file has no render mesh for such a face, the face is sampled from its surface over its trim.

## What it writes

- **One object per model.** Each model you pass is one Brep, placed by its `matrix`. A mirrored placement is turned so the Brep still faces outward. A model that came in from a mesh, every face one of its facets, goes out as a Rhino mesh.
- **Exact surfaces and curves.** Faces and edges are written on the surfaces and curves `writeStep` writes: planes; NURBS, with cylinders, cones and spheres in their exact rational forms; and B-splines the kernel fitted, where a surface has no closed form, within the tolerance.
- **Trims.** openNURBS also needs each face's boundary in the surface's own parameters. On a flat face it is exact. On a curved face each edge is found on the surface by Newton–Raphson point inversion and fitted within the file's tolerance, or written as the straight line it is along a surface parameter. Each edge records how far it lies from its faces, and the file's absolute tolerance covers the widest such gap.
- **Faces bent off their plane.** A flat face an import left a hair off its plane is written on a surface through its corners: a four-sided one on a bilinear patch, a larger one cut into triangles. One with holes, or a facet of a mesh, is written on its plane with tolerant edges, which Rhino accepts but which may not close again when read back. The ledger counts each kind.
- **Units.** Millimeters unless you pass `units` (`mm`, `cm`, `m`, `in` or `ft`). The file states its unit, so Rhino sizes the model right.
- **Checked before it is written.** Each Brep is checked with openNURBS's own validity tests. One that fails is left out, and the ledger says which and why. A write never fails as a whole.

## What it refuses, and how you'll know

`read3dm` refuses with a code and a sentence:

- **`unreadable#3dm-not-3dm`**: the bytes are not a `.3dm` file.
- **`unreadable#3dm-unparsed`**: they start like one, but openNURBS could not read them.
- **`rejected#3dm-empty`**: the file holds no objects.
- **`rejected#3dm-no-bodies`**: the file holds no surfaces, polysurfaces, extrusions or meshes, only other kinds; the sentence names them ("only curves and SubD objects").

`write3dm` never refuses. A Brep that fails openNURBS's checks is left out, and the ledger says so.

## What to expect from real files today

McNeel publishes openNURBS's example files: 153 `.3dm` files from Rhino 1 to Rhino 8, of every kind of object. They are not ours to share, so they are not in the repository; the tests use files we made. Read on a 4-core cloud machine:

- **123 files read.** The other 30 hold no bodies, only curves, points, text, annotations or SubD objects, and each is refused with a sentence that names what it holds.
- **Of the 108 files with Breps, 85 came in whole and exact**: every face flat or an exact NURBS face. In all, 4,827 of 7,477 Brep faces came in exact (65%), and the rest as facets: 2,511 from Rhino's render mesh, 139 sampled.
- **Most facets are whole Breps held back by one face.** Of the 2,650 faces that came in as facets, 2,031 did because another face of their Brep could not be held exactly; 354 for a trim curve, 181 for faces that do not join, 84 for a pole on the unheld side.
- **15 files hold only meshes**, 523,402 mesh faces in all, every one read.
- **Most files read in under a second** (median 0.8 s; 112 of 153 under 5 s). The five largest, with up to a few hundred trimmed NURBS faces each, take between 50 seconds and two and a half minutes.

Each file that read was written back out with `write3dm` and read again with `read3dm`:

- **122 files were written.** One more, a wheel, ran out of memory on a 16 GB machine before it was written. Edges that bound no face were left out of two files (2 edges in one, 85 in the other), and the ledger said so: a `.3dm` Brep holds only the edges of its faces.
- **103 came back the same**: the same bodies, every exact face exact again, every closed body closed, and volumes equal to one part in a million.
- **13 more came back within 0.1% in volume.** Each holds a body that the first read brought in as facets; read again, its facets are joined and collapsed a little differently.
- **6 did not come back whole.** Each holds a body that the first read brought in as facets. In three (a fluted cup, a drill and a solid handle), the body is written as a mesh: a face that the reader joined from many facets is split into triangles again, and a few thin triangles fold back over their neighbors. Read again, those are left out, and the body is open. In two (a disk brake and a phone), the body comes back closed when it is written alone. In the disk brake, another body's faces stray from their planes, which raises the file's one tolerance thirtyfold, and at that tolerance the small body's facets are joined differently and it opens. The sixth, the SubD Rhino logo from Rhino 6, comes back closed, but its smallest bodies move by up to 0.4% in volume.
- **Most files write in under half a second** (in an earlier run of 116 files: median 0.43 s; 97 under 5 s). The largest, with tens of thousands of facets written as Brep faces, take up to a minute and a quarter.

## Where it may differ from Rhino

- **Seams.** A face that closes on itself comes in as two faces joined along a cut. Written back, it stays two faces.
- **Parameters.** A trimmed face's surface keeps its shape but may come back with different parameters: the kernel holds NURBS surfaces clamped, and raised to degree 3 when both degrees are 3 or less.
- **Tolerances.** The file's absolute tolerance is the kernel's, scaled to the model, unless an edge lies farther from its faces than that. Rhino may report such edges with `ShowEdges`, as it would in the original file.
- **Names and layers.** Object names and layer names are kept on read; colors and materials are not. A written file has no layers.
- **Blocks.** A block placed several times comes in as one body with its placements; it goes back out as one Brep for each placement.

## How it's tested, and how to report a file

The tests read `.3dm` files we made with rhino3dm (flat and curved solids, trimmed faces, blocks, meshes, every unit), and write boxes, cylinders, cones, double cones, frustum rings and mirrored placements, checking each with openNURBS's validity tests, reading it back, and comparing volumes to nine places. Every `.3dm` file in the kernel's own test cases is read, written and read again.

**If a file reads or writes badly**, open an issue with the file (or a smaller one that shows the problem) and the Rhino version that wrote or read it. A file that goes wrong goes into the tests, so the fix stays fixed.

Rhinoceros is a registered trademark of Robert McNeel & Associates. This package is not made or endorsed by McNeel.
