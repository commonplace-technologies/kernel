# What to expect from kernel-obj

## What it is, and what it isn't

`kernel-obj` writes OBJ (`.obj`), the Wavefront mesh format. Blender, three.js, most renderers, most model viewers and many game engines read it. An OBJ file holds triangles, the groups they belong to, and vertex normals for shading. Its colors are in a companion MTL file.

It writes only. It doesn't read OBJ files. It is experimental in version 0.2, and the API may change.

OBJ is a format for showing a model, not for building on it. Like STL it holds no exact surfaces, no edges as curves, and no unit. Use STEP (`kernel-step`) to send a model to another CAD program, and STL (`kernel-stl`) to send one to a 3D printer.

Two promises shape everything below:

- **A solid stays closed.** Neighboring faces share their corners, so a solid the kernel holds closed is written closed, with every triangle facing out.
- **What OBJ can't hold is said, not dropped quietly.** The `ledger` says the surfaces and edges are not in the file, and counts any face that gave no triangles.

## How we expect it to be used

- **Rendering and visualization.** Bring a model into Blender or another renderer, with each face its own group and curved faces shading smooth.
- **Showing a model on the web.** three.js and most web viewers read OBJ directly.
- **Handing a model to a program that reads meshes only.** Game engines, AR tools, and analysis tools that take a triangle mesh.

And these jobs it is not meant for:

- **CAD exchange.** The exact surfaces are lost. Use STEP.
- **3D printing.** Slicers read STL and 3MF. Use `kernel-stl`.
- **Bringing an OBJ file in.** There is no reader.

## What you get back

`writeObj(bodies, options)` returns:

- **`text`**: the OBJ file.
- **`materials`**: the MTL file's text, when some face has a color. Save it beside the OBJ, under the name `materialsFile` gives (`materials.mtl` unless you pass another).
- **`ledger`**: the triangle count, that the exact surfaces and edges are not in the file, any face that gave no triangles, how many faces' colors were written, and the unit.

An OBJ write always succeeds, so there are no refusals.

## What it writes

- **One object per model**, named from `names` in the order the models come. A model given no name is `body1`, `body2` and so on.
- **One group per face**, named by the face's id, so a renderer or a script can pick out a face and find it again in the model.
- **Triangles over shared corners.** It uses the tessellation `writeStl` uses: every face is triangulated over one shared sampling of its edges. A curved face's triangles lie within a chord tolerance of its surface. By default each face's own size sets that tolerance, as the kernel draws it. Pass `maxDeviation`, in the file's unit, for a finer or coarser file.
- **Vertex normals**, smooth across a face and sharp at its edges. Each corner of a face gets the angle-weighted mean of the face's triangle normals there (Thürmer and Wüthrich's weighting). A cylinder's wall shades round, and its rim stays a crisp edge.
- **Colors as materials.** A face with a color gets a material named by the color's hex digits (`d2b48c` for tan). Faces of one color share one material. A face with no color gets no material, or the `default` one once a material has been named.
- **Lengths in meters** unless you pass `units` (`mm`, `cm`, `m`, `in` or `ft`). Blender, three.js and most renderers read one OBJ unit as a meter. The file's first lines say the unit in a comment, since OBJ has no place for one.
- **Placements.** A model may carry `matrix`, a column-major 4×4 placement. A placement that mirrors the model has its triangles turned round, so they still face out.

## What to expect from real parts today

The test parts are 42 STEP files: NIST's 11 test parts, 28 parts made with OpenCASCADE, and 3 others. The kernel's STEP reader reads 41 of them, and each of those 41 was written as OBJ in millimeters:

- **Every solid closes.** That is 45 solids in 41 files. Each edge of each solid is met once in each direction, and every triangle faces out. The four sheets among the bodies (one OpenCASCADE disc, and one loose face in each of three NIST parts) are written open, as they are.
- **Outside readers agree.** [trimesh](https://trimesh.org) 5.2.6 reads each of the 36 files that hold one solid as watertight and consistently wound. [three.js](https://threejs.org)'s `OBJLoader` (r181) reads all 41 files with every triangle and a normal at every corner.
- **Volumes are within the chord tolerance.** The volume the triangles enclose is within 0.1% of the kernel's exact volume for most parts (median 0.07%), and within 0.8% for every part. The largest gap is on a half torus, whose curved faces the default tolerance draws with the fewest triangles. Pass a smaller `maxDeviation` to close the gap.
- **Size and time.** The largest part, NIST CTC 02 (663 faces), is 109,466 triangles. It writes in 1.3 seconds to a file of 8 MB. An OBJ file is about one and a half times the size of the same model's binary STL, and takes about 40% longer to write. These times are from a 4-core cloud machine.

## Where it may disagree with the original model

- **Curved faces are triangles.** They lie within the chord tolerance of the surface, not on it. Volumes and areas measured from the file are a little smaller than the exact ones on convex parts.
- **Edges are not curves.** An arc is a run of short straight segments, shared by the faces on either side of it.
- **The unit is a comment.** A program that reads the file treats the numbers as its own unit. Most read meters, which is why meters is the default, but some ask.
- **Colors are diffuse colors only.** Shininess, transparency and textures aren't written, since the kernel doesn't hold them.
- **Groups are named by face id.** A face's id is the kernel's name for it. It survives an edit that keeps the face, but not every edit.

## How it's tested, and how to report a file

On every pull request, the tests write cubes, cylinders, mirrored and placed models and colored faces, and check that each file closes, faces out, holds its volume, and names its objects, groups and materials. They also write the 28 OpenCASCADE parts and check that every solid closes and holds its volume. The NIST parts and the trimesh and three.js readings above were run by hand.

**If a file shows wrongly in another program**, open an issue with the model (or the STEP file it came from), the program and its version, and what you see. A model that writes badly becomes a test, so the fix stays fixed.
