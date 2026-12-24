# What to expect from kernel-stl

![A 3D-printing STL read as the file states and fitted](../../docs/kernel/figures/expectations/stl-signature.png)

*A battery case from Thingi10K (model 135363, by walter on Thingiverse, CC BY-SA), read two ways. On the left it is read as the file states (`fit: false`): each curved wall is a band of thin flat strips. On the right it is fitted: the blue faces are exact curved surfaces fitted to those strips.*

## What it is, and what it isn't

`kernel-stl` reads STL (`.stl`), the triangle-mesh format that nearly every CAD program, 3D printer and model repository reads and writes. STL stores triangles and nothing else: no faces, no curves and no unit. Most importers bring those triangles in as they are, so a drilled hole becomes a ring of flat strips and a fillet becomes a staircase of facets.

This reader tries to recover the faces the triangles came from. It splits the mesh into regions, fits each one with an exact plane, cylinder, cone, sphere or torus, and builds a solid whose faces lie on those surfaces. The kernel then checks that solid as it checks one read from a STEP file. Where no surface fits, the file's own triangles come in instead.

So there are two ways to import, and you choose with each read:

- **Fitted** (the default): the faces recovered as exact surfaces, with the file's triangles wherever no surface fits. Planes, cylinders and cones are paper surfaces, so a fitted part can be edited and unfolded as paper. Spheres and tori are exact, but they are not paper.
- **As the file states** (`fit: false`): the original triangles, with flat neighbors joined into one face. Nothing moves.

Which one a user sees, or whether they get a setting for it, is up to the application.

It also writes STL, with writeStl, from any kernel body. It is experimental in version 0.1, and the API may change.

Two promises shape everything below:

- **Nothing is lost.** Every part, or patch of a part, that the fitter can't recover comes in as the file's own triangles. The worst case is an ordinary STL import.
- **It tells you how far it moved.** Fitting moves the file's corners onto exact surfaces, nearly always by less than the tolerance, and `report.moved` says how far the farthest one went. A point moves farther in two cases. Where the file itself puts a point off its surface by more than the tolerance, as where a curved face's straight facets cut across the curve, the point moves onto the surface by at least that much. And where two surfaces meet at a tangent, as a fillet runs into a flat face, the place they meet can lie far along their contact from the file's point, so a point on the seam between them can move farther than the tolerance. Compare `report.moved` with the tolerance to see whether either happened.
- **It says which bodies are a reading of the mesh.** Every fitted body is reported as fitted, with the tolerance its corners lie within (`report.bodies`). Its surfaces are the reader's interpretation of the triangles, not geometry the file contains, and an application should say so wherever it shows or exports the body.

## How we expect it to be used

- **Bringing in parts that only exist as STL.** Many manufacturers and model sites offer STL alone. A fixture or bracket read this way comes in with true holes and true round faces to snap to and measure from.
- **Fitting things to a part.** An exact cylinder gives a hole's real axis and diameter, which a faceted ring of strips can't.
- **Turning an STL into a STEP file.** The fitted model comes back as a STEP file too (`report.step`), for tools that want surfaces.
- **Plain mesh import.** `fit: false` brings the triangles in as they are, with flat neighbors joined into one face. That is quicker, and right for a mesh that was never made from surfaces.

And these jobs it is not meant for:

- **Scans and sculpted shapes.** A scanned or organic mesh has few planes and cylinders to find. Most of it will come in as triangles, so use `fit: false` or expect that.
- **Freeform surfaces.** A NURBS face from the original CAD model comes in as triangles. The fitter recovers planes, cylinders, cones, spheres and tori, not freeform surfaces.

## What you get back

`readStl(bytes, options)` returns:

- **Bodies**, each a kernel mesh in meters.
- **A report** with:
  - `faces`: the faces by kind (planes, cylinders, cones, spheres, tori, and facets);
  - `moved`: how far the farthest corner moved;
  - `bodies`: for each body, whether it was fitted and the tolerance its corners lie within;
  - `unfitted`: each piece that came in as triangles, and why;
  - `step`: the fitted model as a STEP file.

## What it reads, and what "fitted" means

- **Binary and ASCII STL.**
- **Units.** STL has none, so the numbers are read as millimeters unless you pass `unit` (`mm`, `cm`, `m`, `in` or `ft`).
- **Tolerance.** By default, the tolerance is a millionth of the mesh's size, and never less than the rounding of the file's own 32-bit numbers. That is how closely a CAD program's STL export holds its surfaces. A scanned or smoothed mesh needs a wider `tolerance`, given in the file's unit.

"Fitted" means a face lies exactly on a plane, cylinder, cone, sphere or torus, and every corner of the file that falls on that face lies within the tolerance of it. Edges come out as exact lines, circles and ellipses. Where two surfaces meet in a curve that is no conic, the edge is a B-spline that lies on both surfaces.

## What it refuses, and how you'll know

The reader never refuses a file it can parse. It falls back instead:

- **A region too small to tell its surface from its neighbors'** stays as triangles.
- **A region whose corners can't be placed on all their surfaces** goes back to its flat facets, so that one bad fillet doesn't cost the whole part.
- **A shell that fails the kernel's checks** keeps the file's triangles.

`report.unfitted` names every piece that came in as triangles, and why.

![An enclosure fitted only in part](../../docs/kernel/figures/expectations/stl-partly-fitted.png)

*An enclosure fitted in part (Pi Command Center by adafruit on Thingiverse, Thingi10K 110717, CC BY-SA). The bosses and blocks are fitted (planes white, cylinders blue). The base and walls kept the file's triangles (salmon), and `report.unfitted` says why.*

## What to expect from real parts today

The reader was tried on NIST's eleven test parts, tessellated by the kernel from their STEP files and read back. How the parts were tessellated matters, so here are two meshes of the same parts.

From the kernel's own triangles (the mesh its Booleans work on, in millimeters):

- **Five of eleven came back fitted whole:** CTC 01, CTC 03 and FTC 06, 09 and 11. On CTC 03, 52 of the 53 cylinders read as cylinders and the last as a torus.
- **The other six came back fitted in part.** The reader splits them into far more regions than the source had faces, so those pieces keep their triangles.

From an STL file written by `writeStl` (within 0.01 mm of the surfaces):

- **Four came back fitted whole:** CTC 01, FTC 09 and FTC 11 with no triangles left, and CTC 03, where 50 of its 53 cylinders read as cylinders and the other three as two tori and a few flat facets.
- **The other seven kept their triangles.** Corners where two tangent surfaces meet don't read back as a shell that passes the checks.

The nightly NIST suite reads five of these parts back this way and holds each one to its record.

Better splitting of large parts into regions, and corners where tangent surfaces meet, are the next work. On a part like those, expect planes and simple holes to fit, and the rest to stay as triangles.

It was also tried on 100 parts made for 3D printing, drawn from Thingi10K, a research collection of Thingiverse models under open licenses:

- **54 were fitted whole.**
- **46 kept some or all of their pieces as the file's triangles.**
- **None came back with a fitted volume more than 5% off the file's own.**
- **2 were refused on both paths.** Those meshes fold back on themselves with no thickness, so the kernel's model checker rejects them whether they are fitted or not.

![All 100 Thingi10K parts, colored by how they read](../../docs/kernel/figures/expectations/stl-thingi10k-100.png)

*All 100 Thingi10K parts as read on 12 December 2026, when 51 were fitted whole: 51 fitted whole first, then 18 fitted in part, then 29 kept as the file's triangles, and the two refused last. White faces are fitted planes, blue faces fitted curved surfaces, salmon the file's own triangles (inside a fitted part too, where a region went back to them), and gray the two refused meshes as their files draw them.*

## Where it may disagree with the original model

- **A face can be read as the wrong kind** when the triangles can't tell them apart. A short cylinder with few facets, for example, can fit a torus as well. The report shows what was fitted.
- **Sizes are within the tolerance, not to the original's precision.** STL rounds every corner to a 32-bit number, and the reader can't get back what that rounding lost.
- **Seams and small details** the STL export smoothed away don't come back.

## How it's tested, and how to report a file

The reader is tested on shapes whose surfaces are known exactly: cylinders, spheres and tori written as STL, in ASCII and binary, in several units, and read back to their own surfaces. It is also tested on NIST's test parts, tessellated and read back, and on 100 Thingi10K print parts, as described above.

**If a part reads badly**, open an issue with the file (or a smaller part that shows the problem) and what the original model has. A file that reads badly goes into the tests, so the fix stays fixed.
