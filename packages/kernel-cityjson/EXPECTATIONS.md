# What to expect from kernel-cityjson

## What it is, and what it isn't

`kernel-cityjson` reads CityJSON (`.city.json`, and text sequences in
`.city.jsonl`), the JSON encoding of the OGC CityGML data model for 3D city
models. It brings a city's buildings, terrain, bridges, water and trees in
as kernel bodies, with each city object's kind, attributes and hierarchy, so
a design can be placed among them.

It is an importer, not a GIS. It does not convert between map projections
or datums, does not write CityJSON, and does not read textures or materials.
It is experimental in version 0.2, and the API may change.

Two promises shape everything below:

- **Nothing is moved.** Every corner comes in where the file puts it. A
  surface that is not flat is split into triangles on its own corners
  rather than flattened, and the ledger counts each one.
- **Nothing is rounded away far from the origin.** City coordinates are
  large (a Dutch building is at about 85,000 m east, 447,000 m north). Each
  body is a mesh about its own middle, and its matrix places it about one
  origin for the file, so corners keep their millimeters.

## How we expect it to be used

- **Site context.** The buildings around a site, and the terrain under it,
  to design against, measure from and render.
- **Massing studies.** A block of LoD 1 or LoD 2 buildings, read as closed
  solids, to set a proposal beside.
- **Several tiles at once.** Read each file with the same `origin`, and
  their bodies stand in one frame.

And these jobs it is not meant for:

- **Editing a city model to publish again.** Nothing is written back.
- **Geodesy.** Which reference system a file is in is reported, not
  interpreted. Bring files to one projected system before reading them
  together.

## What you get back

`readCityJson(file, options)` returns, when it reads the file:

- `objects`: each city object's `id`, `type` (Building, BuildingPart,
  TINRelief, …), `attributes`, `parents` and `children`, and its `bodies`.
  Each body has a kernel `model` in meters about its own middle, a `matrix`
  placing it in the file's frame, whether it is `open` (a sheet, not a
  closed solid), its `lod`, and `surfaceTypes`, the semantic type of each
  face (RoofSurface, WallSurface, GroundSurface, …) where the file gives
  them.
- `origin`: the map point the frame stands about, as easting, northing and
  height in the file's unit.
- `crs`: the file's reference system, as the file names it, or null.
- `unit`, `version`, and `ledger`, which lists what was kept, changed,
  assumed and left out.

Otherwise it returns a refusal, `unreadable` or `rejected`, with a sentence
saying why.

## What it reads, and what it changes

- **Versions** 1.0, 1.1 and 2.0, as whole files or text sequences.
- **Geometry**: `MultiSurface`, `CompositeSurface`, `Solid`, `MultiSolid`,
  `CompositeSolid`, and `GeometryInstance` (a template placed by its matrix
  and reference point). Each solid of a `MultiSolid` or `CompositeSolid` is
  its own body, so two solids that share a face stay apart.
- **Level of detail**: each object's highest, or the one you pass as `lod`.
  The others are counted in the ledger.
- **Origin**: `transform.translate`, or, for a file without a transform,
  the lower corner of its points rounded down to a whole 100 units. Pass
  `origin` to choose it.
- **Units**: meters, unless you pass `unit`. The ledger says the unit was
  assumed, naming the reference system.
- **Changes**: a surface that is not flat comes in as triangles on its own
  corners; a corner stated twice in a row comes in once; a surface with
  fewer than three distinct corners is left out; neighboring faces of one
  semantic surface that lie in one plane are joined; a solid that does not
  close comes in as a sheet. Each is counted in the ledger.
- **Not read**: points (`MultiPoint`), lines (`MultiLineString`),
  appearances (textures and materials), and extensions' own geometry. Each
  is counted in the ledger.

## What it refuses, and how you'll know

- A file that is not JSON, not a CityJSON object, or a version other than
  1.x or 2.0 (`unreadable`).
- A file whose reference system gives positions in degrees, such as
  EPSG:4326 or EPSG:4979 (`rejected`): convert it to a projected system
  first.
- A text sequence without a transform, or a line that is not a
  CityJSONFeature (`unreadable`, naming the line).
- A geometry naming a vertex the file does not hold, or an instance with no
  template, reference point or matrix (`unreadable`, naming the object).
- A file with nothing to build (`rejected`).

## What to expect from real city models today

Read on files from outside, each to the end with no face lost except
surfaces with fewer than three distinct corners:

| File | City objects | Faces in the file | Closed solids |
| --- | ---: | ---: | ---: |
| Montréal (CityJSON loader sample) | 21,809 | 1,035,835 | 19,420 (89%) in 46 s |
| 3D BAG sample tiles | 98 | | 26 |
| Den Haag (cjio test file) | 12 | | 9 of 9 |
| Delft (cjio test file) | 570 | 36,270 | 0: its LoD 1 solids have no floor |

Where a file's own solids do not close (no floor, a gap between a wall and
the roof), they come in as sheets, and the ledger says how many.

## How it's tested, and how to report a file

The package's tests read the CityJSON specification's example files
(CC0, in `test-models/import/cityjson/`), and check that a body's corners,
placed by its matrix about the origin, are the file's coordinates to within
rounding at 9 km from the origin. If a file reads wrong, or is refused and
should not be, open an issue with the file or a link to it.
