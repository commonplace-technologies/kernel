# Sheet Parts

Turns a triangle mesh into flat parts you can cut from sheet stock and bend
back into the shape. Open an OBJ or STL file (or pick a sample), and the page
splits the model into regions, finds a bendable sheet that spans each
region's outline, lays each sheet flat, adds glue flaps, packs the parts onto
sheets, and writes a DXF file for a cutter.

```sh
npm ci
npm run sheet-parts         # http://localhost:3320
npm run build:sheet-parts   # static build in dist-sheet-parts/
```

The method follows Paul Haeberli's Lamina (2004) and his US patent
6,819,966, which lapsed in 2016. Nothing from that program is used here: the
code is written from the published description and the papers below.

## How it works

1. **Regions.** The model is split at edges sharper than the *Split at edges*
   angle by a flood fill over the triangles. Regions too small to cut are
   merged into the neighbor they share the longest border with. If you ask
   for more parts than the sharp edges give, the least flat region is split in
   two by Variational Shape Approximation (Cohen-Steiner, Alliez and Desbrun,
   2004), again until the count is reached.
2. **Outlines.** Each region's border is traced from its half-edges. A region
   with a handle, or with more than one border loop, is cut open along a
   shortest path found with Dijkstra's algorithm. Each border run between two
   corners is thinned with Ramer–Douglas–Peucker simplification, and both
   parts on a seam keep the same points, so their edges match.
3. **Spanning sheet.** The outline is spanned by the triangulation with no
   inside vertices that has the least cost, found with the dynamic program
   for optimal polygon triangulation (Klincsek, 1980) extended to polygons in
   space (Barequet and Sharir, 1995). The cost adds how far each triangle
   leans from the model's normals (fit) to how sharply neighboring triangles
   bend (bend). *Flex* sets the balance: a stiff sheet bends least, a flexible
   one follows the model closest. A triangulation with no inside vertices is
   always developable, so the result lies flat exactly.
4. **Flat part.** The triangles are laid flat in breadth-first order across
   the triangulation, placing each new corner by intersecting two circles, so
   every edge keeps its length. Bends become score lines: valley or mountain
   by the sign of the bend.
5. **Fit check.** The gap column is the largest distance from the model's
   vertices to the spanning sheet (closest point on a triangle, after
   Ericson, 2004). A part whose flat outline crosses itself is split again
   when *Split parts that will not lie flat* is on.
6. **Joins and sheets.** Seams get trapezoid glue flaps on one side,
   alternating by seam. Parts are turned to their smallest bounding box with
   rotating calipers over the convex hull (Andrew's monotone chain), then
   packed onto sheets in shelves.
7. **DXF.** Release 12 DXF, millimeters, one layer per line kind: `CUT`,
   `SCORE`, `VALLEY`, `MOUNTAIN`, `TEXT`, `SHEET`.

The steps are in `core/`, written for this page; the page draws them with the
testbed's view. `core/sheetParts.test.ts` checks the dynamic program against
brute force, that unfolding keeps lengths, that a box gives six exact
rectangles, that a tube lies flat with no gap, and that both sides of every
seam have the same length.

## Not yet

Material thickness insets, joins other than glue flaps, an assembly book in
PDF, and cut lines drawn by hand on the model.

## References

- E. Klincsek, "Minimal triangulations of polygonal domains," *Annals of
  Discrete Mathematics* 9, 1980.
- G. Barequet and M. Sharir, "Filling gaps in the boundary of a polyhedron,"
  *Computer Aided Geometric Design* 12(2), 1995.
- D. Cohen-Steiner, P. Alliez and M. Desbrun, "Variational shape
  approximation," *ACM SIGGRAPH* 2004.
- P. Haeberli, US patent 6,819,966 B1, granted 2004.
