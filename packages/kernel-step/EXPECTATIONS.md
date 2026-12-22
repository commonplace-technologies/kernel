# What to expect from kernel-step

![NIST test part CTC 01 read by kernel-step](../../docs/kernel/figures/expectations/step-signature.png)

*NIST's test part CTC 01, read from its STEP file by kernel-step. Its planes, cylinders and cones come in exact, with its holes, slots and the engraved NIST letters.*

## What it is, and what it isn't

`kernel-step` reads and writes STEP files (ISO 10303-21: AP203, AP214 and AP242). It exists for two jobs at the edge of an architectural model:

- **Import** brings in manufactured parts as **context**: the things an architect buys from a catalog rather than models, such as plumbing fixtures, hardware, furniture and equipment, drawn in a mechanical CAD tool.
- **Export** sends parts made with the kernel to **fabrication**, such as cabinet parts to a CNC shop or panels to a cutter.

It is not a general-purpose STEP translator, and the kernel is not a general-purpose B-rep kernel. It reads geometry only: product structure and placements come in, but PMI, tolerances, materials and assembly constraints do not. It is experimental in version 0.1, and the API may change.

Two promises shape everything below:

- **What it reads, it reads exactly where it can.** Planes stay planes, cylinders, cones, spheres and tori stay true surfaces, and B-spline surfaces stay the same splines.
- **Where it can't, it tells you.** A body that fails the kernel's checks comes in as flat facets, or not at all, and `ledger` says which and why. Nothing is approximated without being reported.

## How we expect it to be used

- **Placing catalog parts in a design.** Drop a manufacturer's sink, door handle or light fitting into the model, so that the design is drawn around the real part.
- **Measuring and fitting against a part.** Read a part's exact faces to snap to, to check clearances against, or to cut an opening that fits it.
- **Sending kernel parts to a shop.** Write the panels, shelves and frames you made with the kernel as exact solids that CAM software reads, with curved walls as true cylinders and cones.
- **Moving a part between tools.** Read a STEP file, make a small edit, and write it back for the next tool in the chain.

And these jobs it is not meant for:

- **Mechanical design data.** PMI (dimensions, tolerances, datums), materials and feature history are not read. A STEP file is read as shapes.
- **Large assemblies as working geometry.** A whole machine of thousands of parts will read, but slowly, and the kernel is built for architecture, not for editing that.
- **Repairing bad files.** The reader does not heal a broken shell. It refuses it, or brings it in as facets, and says so.

## What you get back

One call, `readStep(bytes)`, returns:

- **Bodies.** Each closed shell is a solid, and each open shell is a sheet. Every body is a kernel mesh in meters, carrying the name of the product it came from.
- **Sheet-metal parts as sheets.** A solid that reads exactly as bent or flat sheet metal (two skins a constant thickness apart, joined by bends) also comes back as a sheet that folds into it, with its material: thickness, inside bend radius and K-factor. The sheet's plate must lie on the file's solid to within 2% of the thickness; a part that comes near but not that near is read only as a solid, and the ledger says so. Turn this off with `sheets: false`.
- **Placements.** Each body has one or more placements: a matrix for each place the file's assembly puts it. A part used several times in an assembly is built once and placed several times.
- **The file's unit and precision**, as the file states them.
- **The file's own checks.** Many STEP files state each part's volume, area and centroid. Where they do, the reader measures what it built against them and reports the result.
- **The ledger.** A list, in plain sentences, of what the file held and was not carried over. That covers colors (counted, not kept), bodies on surfaces the reader doesn't read, shells that came in as facets, and anything else left out.

`writeStep(bodies)` returns the file's text and a summary that counts the faces and edges written exactly, fitted, or left out.

## What it reads, and what "exact" means

- **Analytic faces:** planes, cylinders, cones, spheres and tori. Cylinder and cone walls become the kernel's own ruled faces.
- **Freeform faces:** B-spline and rational B-spline surfaces, surfaces of linear extrusion and of revolution, and offset surfaces.
- **Edges:** lines, polylines, circles, ellipses and B-spline curves.
- **Faceted and tessellated bodies:** faceted B-reps and AP242 tessellated solids and shells come in as the triangles and polygons they state.
- **Units:** millimeters, meters, inches, feet and the rest of the SI prefixes, in degrees or radians.

"Exact" means the body holds the surfaces the file describes, to the file's own stated precision. The reader adds no tessellation to a body it reads whole.

## What it refuses, and how you'll know

The reader checks every shell it builds: that it closes, that its faces meet their neighbors along their edges, and that its volume and area agree with the file's own figures where the file gives them.

- **A shell that fails the checks comes in as flat facets.** The facets are sampled from the shell's own faces, so the shape is right to the eye, but the faces are flat, not curved. The ledger counts each shell that came in this way. If a whole model fails, it is refused, and nothing is built.
- **A body on a surface kind the reader doesn't read** is left out, and the ledger counts it by surface kind.
- **A file that isn't STEP** is refused with a sentence that says why.

In the public test corpus, nearly every part reads whole:

- all 100 machining-feature blocks (MFCAD);
- 9 of NIST's 11 test parts exactly, and the other 2 within 0.1% of the reference measures;
- 217 of 300 single-file models from the ABC dataset exactly, and 40 more within 0.1%.

![The eleven NIST test parts as kernel-step reads them](../../docs/kernel/figures/expectations/step-nist-parts.png)

*The eleven NIST test parts, each read from its STEP file by kernel-step.*

Of the other 43 ABC models, 24 come in more than 0.1% off the reference measures, 15 are refused because what was read failed its checks, 3 don't finish within the test's time and memory limits, and 1 has no reliable reference measure. Each one is listed in the record with what it missed and by how much.

## Where it may disagree with other CAD tools

- **Measures of curved faces.** Two tools measure a curved, trimmed face's area or volume to their own tolerances, so small differences (under 0.1%) are expected.
- **Bad shells.** A file whose faces don't quite meet may open in another tool and come in here as facets, or not at all.
- **Colors and names.** Colors are counted but not kept: the kernel colors by tag. Part names are kept.

## What export writes

- **AP242 by default**, AP214 on request, in meters or the unit you choose.
- **Each face on its own surface.** Flat faces are written as planes, and the kernel's ruled faces as true cylinders and cones, so CAM software sees the real geometry. Other curved faces are written as B-spline surfaces, exactly where the kernel holds them exactly, and fitted within the stated tolerance where it doesn't.
- **The summary counts what was written exactly, what was fitted, and what was left out**, and the file states its tolerance.
- **A paper face written to STEP comes back as a paper face.** STEP has no way to say that a face lays flat, so the reader recognizes one: a B-spline surface that is ruled and whose rulings do not twist comes back as the kernel's paper face (a tangent developable comes back as one), and unfold lays it flat exactly. A file from another tool that approximates a paper face with a different surface still reads as a plain B-spline surface.

![A canopy blade written to STEP and read back, beside the flat pattern made from the read-back blade](../../docs/kernel/figures/expectations/step-fabrication.png)

*A canopy blade made as a tangent developable, written to STEP and read back by kernel-step (left), and the flat pattern unfold makes from that read-back blade, with the rulings drawn in (right).*

## Size, speed and memory

Exact reading is not instant. On NIST's test parts, a few hundred kilobytes each with 10 to 660 faces, reading takes from a fraction of a second to about 30 seconds per part on a four-core cloud machine. Most of that time goes into checking each shell. A long read need not hold up the page. With `signal` the read stops when you cancel it; `onProgress` hears how far it has got; `onBody` gets each body as soon as it is final, before the read ends; and `workers` runs the whole read on a worker, so the page stays live. A single large part still takes as long on a worker as it does on the page.

## How it's tested, and how to report a file

The reader runs nightly against public corpora: NIST's MBE PMI parts, the MFCAD machining-feature blocks, 300 models from the ABC dataset, and 1,269 Boolean cases built from OpenCASCADE's test suite. On each model it checks:

- that the import passes the kernel's validator and matches the model's reference measures;
- that a box can be subtracted from it;
- that its faces can be pushed in and out without breaking it.

Each outcome is kept in a regression record, so a change that makes any model worse fails the build. Every miss is listed in the open, with what it missed and by how much.

**If a file reads wrong**, or a body comes in as facets that you think shouldn't, open an issue with the file (or the smallest part of it that shows the problem) and what you expected. A file that reads wrong goes into the tests, so the fix stays fixed.
