# Model corpus

Public models, read or built with the kernel, with a few edits run on
each. Every step's outcome is kept in the suite's `record.json`, and each
run is held to that record: a step that passed and no longer does turns
the run red. The record is a regression record, not a score. Where a step
does not pass, the record says so and why, in the open.

The models are never committed. Each suite's `manifest.json` holds the
cases' names, where each model comes from, the SHA-256 of its file, and
OpenCASCADE's measures of the model. The run fetches the models (or, for
`occt-boolean`, makes them with OpenCASCADE) into a cache, and checks every
file against its pinned hash.

| Suite | Models | Cases | Credit |
|---|---|---|---|
| `occt-boolean` | OpenCASCADE's own Boolean tests whose operands are primitives: the operands are written to STEP, and the Boolean is run as a kernel edit | 1,269 | OpenCASCADE (Open Cascade SAS), LGPL-2.1 with the OCCT exception |
| `nist` | NIST's MBE PMI test parts, geometry only (STEP AP203) | 11 | NIST MBE PMI Validation and Conformance Testing Project |
| `nist-pmi` | The same parts with PMI, from several CAD systems (AP203, AP242) | 22 | NIST MBE PMI Validation and Conformance Testing Project |
| `mfcad` | Blocks with machining features (STEP) | 100 | Cao et al., IDETC-CIE 2020; MIT license |
| `abc`, `abc-0007` | Single-part STEP models from chunks 0006 and 0007 of the ABC dataset | 200, 100 | Koch et al., CVPR 2019; each model's copyright stays with its creator |
| `deepcad` | Sketch-and-extrude sequences, rebuilt with the kernel's drawing and editing verbs | 200 | Wu, Xiao and Zheng, ICCV 2021 |
| `fold` | FOLD files (`.fold`) from the FOLD specification's examples, Origami Simulator's patterns and Rabbit Ear's test files; read with `kernel-fold` | 105 | FOLD specification examples (Demaine, Ku and Lang, MIT); Origami Simulator (Amanda Ghassaei, MIT); Rabbit Ear (Amber Kraft, GPL-3.0, fetched, never copied here) |
| `thingi10k` | Parts for 3D printing from Thingiverse, as the Thingi10K dataset keeps them (STL): 80 meshes the dataset finds closed and clean and 20 it does not, from its tools, gadgets, household, hobby, learning and 3D-printing categories, licensed CC BY, CC BY-SA, public domain or BSD, at most 40,000 triangles; read with `kernel-stl` | 100 | Zhou and Jacobson, Thingi10K, 2016; each model's license is its author's on Thingiverse (the manifest names the thing, author and license), fetched, never copied here |
| `dxf` | DXF drawings from other programs: ezdxf's example and test files (made with AutoCAD, BricsCAD and others, some deliberately damaged), dxf-parser's test files, and every 13th drawing of LibreCAD's part library; read, drawn and written with `kernel-dxf` | 194 | ezdxf (Manfred Moitzi, MIT); dxf-parser (GDS Storefront Estimating, MIT); LibreCAD part library (GPL-2.0, fetched, never copied here) |
| `ifc` | buildingSMART's community sample files (IFC2X3, IFC4, IFC4X3): buildings from authoring tools, the IFC specification's own examples, NURBS samples, infrastructure; read with `kernel-ifc` | 103 | buildingSMART International community sample test files, CC-BY 4.0 (the manifest's `credit` names each set) |
| `ifc-certification` | buildingSMART's certification datasets (IFC2X3, IFC4, IFC4X3): the small scenes and specification examples that IFC software is certified against; read with `kernel-ifc` | 35 | buildingSMART International, Sample-Test-Files, CC BY 4.0 |
| `ifc-validation` | The test files of buildingSMART's validation service: small files built to pass or fail one rule each (`pass-…`, `fail-…`), many of them deliberately broken; read with `kernel-ifc`, whose reading of a failing file is a refusal with the rule's code, or the rule noted where the file can still be read as it says | 853 | buildingSMART International, ifc-gherkin-rules, MIT License |

Each manifest's `credit` gives the full citation.

## The steps

Each case runs its suite's steps through the packages' public surface,
`@commonplace-technologies/kernel` and the add-on that reads its format
(`kernel-step`, `kernel-ifc`, `kernel-fold`, `kernel-stl` or `kernel-dxf`),
with the postcondition gate on,
as a program using the packages would. Every edit runs on a fresh copy of
the model.

| Step | What it does | Passes when |
|---|---|---|
| `import` | Read the file with `readStep` (or, for `deepcad`, draw each profile with lines, arcs and circles, erase the inner loops' faces, push the profile to the extrude's depth, and combine the bodies with `unite`, `subtract` or `intersect`) | Every solid passes the validator, and the model's area, volume, volume centroid and closed shells agree with OpenCASCADE's to 1e-6 of each measure; where OpenCASCADE's measures are wrong, checked by hand, the case is listed with why in the suite's `reference-set-aside.json` and the step is `unchecked` |
| `subtract-box#i` | Subtract a box 0.4 of the solid's extent on each axis, a little off its center, from each of the first three solids | The result passes the validator and holds less volume, or the box missed the material |
| `push#i.j±` | Push two faces of each of the first three bodies (curved and flat in turn) out and in by 5% of the body's box diagonal | The result adds no validator problem, does not rebuild curved faces as flat facets, and a solid's volume moves the way it was pushed |
| `sheet` | `nist`, `abc`, `abc-0007` and `deepcad`: each body read as a sheet-metal part (`StepBody.sheet`; a DeepCAD solid through the same reading), its thickness, bends and deviation from the part in millimeters; a bent one is unfolded with its material (Fold to flat). A closed body that reads as a sheet but whose plate is not the part is named in the detail as nearly a sheet, with the reason | A sheet with bends unfolds all the way flat; a part with no sheet is `unchecked`, and one with only near sheets `refused`, so a part that stops reading as a sheet is a regression |
| `reference` | IFC suites only: each element's volume (openings cut) against IfcOpenShell's measure of the same element | Every element both readings have agrees to 0.1% (IfcOpenShell's curved faces are chords), and every element IfcOpenShell has a body for is read; fewer elements agreeing than recorded is a regression |
| `quantities` | `ifc` only: each element's volume against the net volume the file's own quantity sets give | Every element with one agrees to 1%, apart from those where IfcOpenShell's volume agrees with the kernel's: there the file's own figure departs from its geometry, and the step counts them apart |
| `placement` | IFC suites only: each element's box where it stands against IfcOpenShell's box of the same element | Each side within 1 mm plus 0.1% of the box's diagonal: a wrong axis, a lost parent placement or a unit read wrong misses by far more |
| `import` (`fold`) | Read the file with `readFold` | The sheet passes the validator, and every face the file lists is a face of the sheet |
| `state#k` | `fold` only: where the kernel places step k of the fold sequence it read (its crease angles, posed from the ground panel, as `writeFold` writes a step), against the coordinates the file records for that state, after the best rigid fit (Horn's quaternion method) | Every vertex within 1e-4 of the sheet's size, plus twice what the file's own faces stretch |
| `fold#k` | `fold` only: the kernel's Fold taking the flat sheet to step k | Fold gets there, and puts the sheet where `state#k` does; where it stops short (panels meet, or the creases lock: a crane is not rigidly foldable from flat), the step is `refused` with the reason |
| `write` | `fold` only: write the sheet with `writeFold` | The file meets the FOLD specification (every index, array length, assignment, fold-angle sign and face winding the specification states), and reads back to the same faces and fold steps |
| `import` (`thingi10k`) | Read the mesh with `readStl`, fitting exact planes, cylinders, cones, spheres and tori to it | Something is read |
| `stl-fit` | `thingi10k` only: the fitted read against the same file read as it states (`fit: false`) | Every piece was fitted, and the fitted closed solids hold the triangles' volume to 5% (a curved face's facets cut inside or bulge outside the surface fitted to them by their sag); a piece left as triangles is `refused` with the reason, a larger volume miss is `wrong` |
| `import` (`dxf`) | Read the drawing with `readDxf` | It reads as many entities of each kind as ezdxf does (blocks placed, text left out), and their box agrees with ezdxf's to 1e-4 of its diagonal; where ezdxf's reading is not the one to hold it to, checked by hand, the case is listed with why in `reference-set-aside.json` and the step is `unchecked` |
| `dxf-draw` | `dxf` only: draw the drawing into an empty model with `drawDxf`, one entity a call | Every entity is drawn exactly and the model passes the validator; an entity it cannot draw exactly (an elliptic arc, a rational spline) or a drawing verb's refusal is `refused` with the reason; past 300 s (`CORPUS_DXF_DRAW_SECONDS`) the step is `timeout`, with how far it got |
| `write` (`dxf`) | Write the drawing with `writeDxf` and read the file again | Every entity comes back the same, in the same order, its numbers to 1e-12 of their size |
| `boolean` | `occt-boolean` only: the Boolean OpenCASCADE's test runs, with the object first and the tool second | The result passes the validator, and its measures agree with OpenCASCADE's result of the same Boolean to 1e-6 |

A step comes out `ok`; `near` (the measures miss the reference by more
than the step allows but by no more than 0.1% of each, with the same closed
shells and a clean validator: at that size the kernel and OpenCASCADE can
disagree because each measures curved, trimmed faces to a tolerance of its
own, so the miss is listed apart, and it does not pass); `wrong` (a larger
miss, a different number of shells, or a validator failure, with what it
missed and by how much); `unchecked` (OpenCASCADE's own measures of the
model are unusable, or set aside as wrong, so only the validator held the step); `refused` (the
edit refused, with its code); `read-failed`, `threw`, or `timeout`. A step
recorded `near` that comes out `wrong` counts as regressed.
A step the record holds that the run does not reach at all (an earlier
step threw, or the case timed out or ended its process) counts as
regressed too, whatever the record held, so a case that stops early
cannot hide its later steps. Where that is expected, the suite's
`not-run-set-aside.json` lists the case (`"<id>"`) or the step
(`"<id> <step>"`) with why, and the step is listed apart.

## Running it

```sh
node scripts/corpus/fetch.mjs nist mfcad    # into ~/.cache/kernel-corpus (CORPUS_CACHE)
node scripts/corpus/run.mjs nist mfcad      # every suite when none is named
```

The ABC archives are 7-Zip files of about 1.2 GB each: extracting them
needs the `7z` tool, or the Python package `py7zr` (name its Python in
`CORPUS_PYTHON`). `occt-boolean` is made, not fetched: see
`scripts/corpus/occt-build.py`.

`dxf`'s manifest is written from clones of its three sources by
`scripts/corpus/dxf-manifest.mjs`, and its reference, ezdxf's reading of
each file, by `scripts/corpus/dxf-reference.py` (ezdxf is MIT and no
dependency of this repository; only the numbers are committed, in
`test-models/corpus/dxf/reference.json`). Whether another reader takes
what `writeDxf` writes is checked apart, on every pull request, by
`.github/workflows/dxf.yml`.

`fold`'s manifest is written from clones of its three sources by
`scripts/corpus/fold-manifest.mjs`. Whether another tool takes what
`writeFold` writes is checked apart, by `scripts/corpus/fold-rabbit-ear.ts`:
each file of the suite read and written back, and the written file given to
Rabbit Ear, which must find nothing wrong with it and, folding each frame's
angles itself, put the vertices where the frame does. Rabbit Ear is
GPL-3.0 and no dependency of this repository; the script's header says how
to install it beside it.

`CORPUS_ONLY=<id>,<id>` runs those cases, `CORPUS_JOBS` sets how many run
at once, `CORPUS_SHARD=<i>/<n>` runs one share of each suite, and
`CORPUS_WRITE=1` writes the run's outcomes into the record. A case marked
`"solo": true` in its manifest needs more memory than it can share: it
runs alone, after the rest, with an 8 GB heap (`CORPUS_SOLO_HEAP_MB`). A case
whose process dies under it runs again the same way, and counts as
`threw` only if it dies there too. Commit the
record with the change that moved it. `CORPUS_MAX_BYTES=<n>` runs only the
cases whose model is no larger: every pull request runs the `ifc` files up
to 3 MB this way (ifc.yml), and the nightly run takes them all.

The IFC suites' reference measures are made offline with IfcOpenShell
(LGPL-3.0, never a dependency) by `scripts/corpus/ifc-reference.py`
(`CORPUS_IFC_SUITE` names a suite other than `ifc`), and only the numbers
are committed, in each suite's `reference/`.
Its manifest is written from a clone of the sample repository by
`scripts/corpus/ifc-manifest.py`: the files are in Git LFS, and the clone's
pointer files give each one's hash and size. Where IfcOpenShell is the one
that misreads an element, checked by hand, the element is listed with why in
`reference-set-aside.json` (volumes) or `placement-set-aside.json` (boxes),
and the step counts it apart.

The `ifc` suite also checks that a read loses nothing. Its `document` step
counts the entities the file's text numbers, writes the source document
back out and reads it again, and accounts for every element with a shape.
Its `attributes` step compares each product's property sets, quantity
sets, materials, type, spatial container and classification codes, as the
document's lookup functions give them, with IfcOpenShell's reading of the
same file: `scripts/corpus/ifc-attributes.py` writes digests of
IfcOpenShell's reading to `test-models/corpus/ifc/attributes/`, and
`--show <id> <GlobalId>` prints one product's in full. IfcOpenShell does not
read the draft IFC 4.3 schemas some sample files name, so those files have
no attribute references. A disagreement where IfcOpenShell is wrong goes in
`attributes-set-aside.json`, as for volumes.

## Metamorphic checks

`npm run corpus:metamorphic -- occt-boolean` runs each two-solid Boolean
case against the kernel's own results instead of a reference: union plus
intersection must hold the operands' volume, each difference must be its
operand less the intersection, union and intersection must not depend on
operand order, and all four Booleans must give the same outcomes and
volumes after one rigid motion of the pair. A relation that breaks is a
finding whether or not OpenCASCADE's measure agrees. `MM_SEED` picks the
motions, `MM_SHIFT` how far the pair moves (in box diagonals, default 10),
`MM_SHARD=<i>/<n>` one share of the cases, and `MM_OUT=<file>` writes one
JSON line per case. Nothing is recorded yet: the run is a search, and what
it finds is filed as an issue.
