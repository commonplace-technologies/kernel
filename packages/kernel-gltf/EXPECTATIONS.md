# What to expect from kernel-gltf

![NIST's CTC 02 test part written as glTF and drawn from the file](../../docs/kernel/figures/expectations/gltf-signature.png)

*NIST's CAD test part CTC 02, read from its STEP file, written by `writeGltf`, and drawn from the `.glb` by three.js's glTF loader, an independent reader. The part has no colors of its own, so the picture gives it one.*

## What it is, and what it isn't

`kernel-gltf` writes glTF, the Khronos Group's format for showing 3D models on the web, in AR and in renderers. It writes the binary form (`.glb`): one file that holds the scene and its triangles together. three.js, Babylon, Blender, web model viewers and AR viewers on phones read it.

glTF holds triangles, not exact surfaces. A cylinder in the file is a ring of thin flat strips, drawn smooth by its normals. That is what viewers want, but nothing can be edited exactly from it, so the kernel does not read glTF back. For a file another CAD program will edit, write STEP with `kernel-step`.

It is experimental in version 0.2, and the API may change.

## How we expect it to be used

- **Showing a model on the web.** Put a design on a page with a web viewer such as three.js or `<model-viewer>`.
- **AR.** Phone AR viewers read glTF, so a client can stand a model in the room it was designed for. (iPhones' built-in AR Quick Look reads USDZ, which glTF converts to with common tools.)
- **Rendering.** Take a model to Blender or another renderer for pictures and animation.

And these jobs it is not meant for:

- **Fabrication.** Use STEP for CNC and STL or 3MF for printing. glTF has no notion of a closed solid, and fabrication tools don't read it.
- **Round trips.** A glTF file can't come back into the kernel as the model it came from.

## What you get back

`writeGltf(models, options)` returns:

- **`bytes`**, the `.glb` file.
- **A `ledger`** that lists the triangle count, what glTF could not hold, any face that gave no triangles, the colors written, the turn to Y up and the unit.

A glTF write always succeeds, so there are no refusal codes.

## What goes into the file

- **Meters, Y up.** glTF fixes both. The kernel works in meters with Z up, so the writer turns the model: the file's y is the model's z, and the file's z is the model's y reversed. A viewer shows the model standing the way it stands in the kernel.
- **One node for each model**, named from `names` (`body1`, `body2` and so on for a model given none), at the model's `matrix` placement. Each node stands at the middle of its model, and its corners are written relative to that point, so a small part far from the origin keeps its detail.
- **Triangles within a chord tolerance.** A curved face's triangles lie within a chord tolerance of its surface. By default each face's own size sets it, as the kernel draws it. Pass `maxDeviation`, in meters, for a finer or coarser file.
- **Sharp edges, smooth faces.** Each face has its own corners, so the edges between faces stay sharp, and its normals are smooth across it, so a curved face shades round.
- **Colors.** A face's color becomes a matte material, converted to the linear light glTF expects. A face with no color is light gray.
- **Sheets.** A model that is not closed, such as a paper sheet, is drawn on both sides. A closed solid is drawn on its outside only.

What is not in the file: the exact surfaces and edges, face ids, and the kernel's history. Every face is in the file unless it gave no triangles. The ledger counts any that didn't.

## What to expect from real parts today

NIST's eleven CAD test parts (CTC 01 to 05, FTC 06 to 11) were read from their STEP files and written with the default tolerance:

- **All eleven files pass the Khronos glTF validator** with no errors and no warnings.
- **No face was left out.**
- **Each solid's volume, measured from the file's triangles, is within 0.4% of the exact volume**, seven of the eleven are within 0.03%, and nine within 0.1%. The two farthest are FTC 11 (0.4%), a small part whose holes and fillets are curved throughout, and CTC 05 (0.15%). The difference is the chord tolerance: triangles cut across a curve, so they hold a little more or less than the surface does. A smaller `maxDeviation` closes it.
- **Files are 0.15 to 3.5 MB**, from 6,500 to 109,000 triangles. Writing takes from under 0.1 seconds to 2.6 seconds on one core of a cloud machine.
- **CTC 02 and CTC 05 carry a one-face sheet beside the solid**, as their STEP files do. Each is written as its own node and drawn on both sides.

## How it's tested, and how to report a file

Every file the package's tests write is checked on every pull request by the [Khronos glTF validator](https://github.com/KhronosGroup/glTF-Validator), the reference checker for the glTF specification, which shares no code with the kernel. The tests read each file back as a viewer would and check that a solid comes back closed and wound outward, with the right volume, the Y-up turn, mirrored placements, normals across curved faces, colors and two-sided sheets.

**If a file looks wrong in a viewer**, open an issue with the model (or a smaller one that shows the problem) and the viewer you used. A model that writes badly goes into the tests, so the fix stays fixed.
