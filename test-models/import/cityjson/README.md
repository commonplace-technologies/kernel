# CityJSON test files

From the CityJSON specification's example datasets
(github.com/cityjson/specs, `example-datasets/`, commit f5c7306),
dedicated to the public domain under CC0 1.0 (`LICENSE`). Unchanged.

- `cube`, `csol`, `msol`, `msurface`, `torus`, `tetra_1flip`, `twocube`:
  `simplegeom/` (a box; two unit cubes as a CompositeSolid, touching; two
  apart as a MultiSolid; five surfaces; a cube with a hole through it; a
  tetrahedron with one face turned over; one object as two cubes).
- `example`: `example.json` from `dummy-values`, CityJSON 1.0 with semantics, a
  geometry template, levels of detail, appearances and surfaces that are not
  flat or have repeated corners.
