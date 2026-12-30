# What to expect from kernel-3mf

![A table written as 3MF and drawn from the file](../../docs/kernel/figures/expectations/3mf-signature.png)

*A small table made with the kernel and written by kernel-3mf, drawn from the file as the 3MF Consortium's own reader, lib3mf, reads it back. The top and the four legs are five separate, named parts, and each face keeps its color: a walnut tabletop with tan edges, and blue legs.*

## What it is, and what it isn't

`kernel-3mf` writes 3MF (`.3mf`, the 3D Manufacturing Format, ISO/IEC 25422), the format 3D printers and their slicers read in place of STL. Like STL, a 3MF file holds triangles. Unlike STL, it states its unit, keeps each part separate and named, and carries colors.

It writes. It does not read 3MF. It is experimental in version 0.2, and the API may change.

Two promises shape everything below:

- **A closed model is a closed part.** Every face is triangulated over one shared sampling of the edges, so neighboring faces meet on the same corners. A model the kernel calls closed comes out as a part with no gaps, wound outward, which is what a slicer needs before it fills a part.
- **It says what it left out.** The write always succeeds, and its `ledger` lists what changed on the way out and what 3MF could not hold.

## How we expect it to be used

- **Sending a model to a 3D printer.** Open the file in a slicer such as PrusaSlicer, Bambu Studio, Cura or Orca. Each model arrives as its own part, at the right size, whatever unit it was written in.
- **Printing several parts at once.** Write the pieces of a model, or a kit of parts, into one file, and lay them out on the build plate in the slicer.
- **Keeping colors for a multicolor print or a preview.** A face's color travels with the file.

And these jobs it is not meant for:

- **Exchange with CAD.** 3MF holds triangles, so the exact surfaces and edges are lost. Write STEP with `kernel-step` for that.
- **Showing a model on the web.** A web viewer reads glTF more easily.
- **Print settings.** Layer heights, supports, infill and filaments belong to the slicer, not to this file.

## What you get back

`write3mf(bodies, options)` returns:

- **`bytes`**: the file, a ZIP archive, ready to save as `.3mf`.
- **`ledger`**: what went in, what changed and what 3MF could not hold:
  - the number of triangles;
  - that the exact surfaces and edges are not in the file;
  - any faces that gave no triangles;
  - any models written as surfaces because they are not closed;
  - how many colors were written;
  - the unit.

## What it writes

- **Units.** The file states its unit: millimeters, unless you pass `units` (`mm`, `cm`, `m`, `in` or `ft`). A slicer reads the unit and sizes the part right.
- **Parts.** Each model you pass is a part of its own, named from `names` in order (`body1`, `body2` and so on for a model given none), and placed by its `matrix`. A mirrored placement is rewound so the part still faces outward. `name` sets the file's title.
- **Triangles.** The tessellation `writeStl` uses. A curved face's triangles lie within a chord tolerance of its surface. By default each face's own size sets it, as the kernel draws it; pass `maxDeviation`, in the file's unit, for a finer or coarser file.
- **Closed and open models.** A closed model is written as a solid part, which a slicer fills. A model that is not closed, such as a single sheet of paper, is written as a surface. A slicer may show a surface without printing it.
- **Colors.** Each face color becomes one of the file's base materials, named by its hex digits (`#D2B48C` for tan). In a part where some faces have a color, a face with none is gray (`#CCCCCC`). A part with no colors names no material, and the slicer chooses one.

## What it refuses, and how you'll know

Nothing. A 3MF write always succeeds, so there are no refusal codes. A face that gives no triangles is left out, and a model that is not closed becomes a surface. The ledger counts both.

## What to expect from real parts today

The writer was tried on the 29 STEP test parts in the repository: 28 parts that OpenCASCADE wrote for these tests (boxes with holes, fillets, cones, cylinders, spheres, tori, lofts and revolved splines, some as NURBS), and the CAx Implementor Forum's AS1 assembly. The kernel's STEP reader read 28 of them. One loft it refuses to read, so it never reached the writer. Each of the 28 was written with the default chord tolerance and read back with lib3mf in its strict mode:

- **All 28 files read with no warnings.**
- **33 parts were written:** 32 solids and one surface. The surface is a flat disc, a sheet with no thickness.
- **Every one of the 32 solids is manifold and outward-facing** by lib3mf's own test.
- **Volumes are within 0.8% of OpenCASCADE's** where OpenCASCADE gives one. Parts with only flat faces match to rounding. Curved parts differ a little, because their triangles cut across the curve: a little smaller where a surface bulges out, a little larger where a hole cuts in. The farthest is a half torus, at 0.76% under. With `maxDeviation: 0.01` (millimeters), eight of the curved parts are within 0.5%.
- **Each write took 150 milliseconds or less** on a 4-core cloud machine.
- **Files are about 1.5 to 2 times the size of a binary STL** of the same triangles, and up to 3.2 times for the smallest parts. The archive is stored, not compressed. Zipping the file again makes it smaller.

## Where it may differ from the model

- **Curved faces are triangles.** They lie within the chord tolerance of their surfaces, so a curved part's volume is a little off, as above.
- **Each placed model is a mesh of its own.** A model placed twice is written twice. The file does not use 3MF's components for repeated parts.
- **Face names and edges are not kept.** The ledger says so.
- **Colors are display colors.** The specification says a printer need not print them. Whether a multicolor printer uses them is up to the printer and the slicer.
- **No print settings or thumbnail.** The slicer adds those.

## How it's tested, and how to report a file

The tests write cubes, cylinders, a sheet, mirrored and moved placements, named parts, colors, every unit and eight of OpenCASCADE's curved STEP parts. Each file is read back twice: by the tests' own small reader, and by lib3mf, the 3MF Consortium's reference reader, which shares no code with the kernel (`python scripts/3mf/check.py`). lib3mf checks the unit, each part's name, type and triangle count, that each solid is manifold and outward-facing, its volume, and the color of each triangle.

**If a file prints or opens badly**, open an issue with the model (or a smaller one that shows the problem), the file, and the slicer and version that read it. A file that goes wrong goes into the tests, so the fix stays fixed.
