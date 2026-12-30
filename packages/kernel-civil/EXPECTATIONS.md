# What to expect from kernel-civil's LandXML reader

## What it is, and what it isn't

LandXML is the open exchange format for civil engineering and survey data
that most road and site design programs write: Civil 3D, 12d, Trimble
Business Center, Bentley's OpenRoads and many others. InfraModel, the
Finnish national profile of it, is read too.

`readLandXml` reads three things from a LandXML file:

- **Terrain surfaces.** Each TIN (triangulated irregular network) becomes a
  model with a matrix that places it, with its breaklines kept as edges.
- **Alignments.** The horizontal geometry of a road, rail or path (lines,
  arcs and spirals), its stationing, and its first design profile, as the
  same alignment `alignmentFromDesign` builds from design parameters.
- **Named points.** Each survey point's name, code, description and
  position.

It reads; it does not write. It doesn't read cross sections, corridors,
pipe networks, parcels, plan features, grid surfaces or superelevation.
Each of those is counted in the ledger when a file has it. It is
experimental in version 0.2, and the API may change.

Two promises shape everything below:

- **An alignment is read exactly or refused, with a sentence saying why.**
  The reader never stretches a segment to fit, and a refused alignment
  doesn't stop the rest of the file from being read.
- **What isn't read is counted, not dropped quietly.** The ledger counts
  every element the reader left out, and every triangle and breakline it
  couldn't use.

## How we expect it to be used

- **Designing against the site.** Bring in the existing ground and the road
  that serves a building or landscape, and design against them.
- **Reading a civil engineer's design.** Check where a driveway, path or
  road meets a building, at the stations and heights the engineer's file
  states.
- **Putting several files of one site in one frame.** Read a terrain file,
  then read the alignment file with the same `origin`, and the two line up.

And these jobs it is not meant for:

- **Map projection.** The coordinate system is reported as the file states
  it and not applied. Converting between coordinate systems belongs to a
  mapping program; a file in latitude and longitude is refused.
- **Re-triangulating a surface.** The reader uses the file's triangles as
  they are. It doesn't rebuild a TIN from points, breaklines and
  boundaries.

## What you get back

```ts
const site = await readLandXml(bytes, { origin });  // origin is optional
```

- `surfaces`: each `{ name, model, matrix }`. The model is in meters about
  the surface's own center, and the matrix places that center.
- `alignments`: each `{ name, alignment }`, or `{ name, alignment: null,
  refused }` with a sentence saying why it wasn't read.
- `points`: each `{ name, code, description, position }`.
- `origin`: east, north and height, in the file's unit, taken off every
  coordinate.
- `unit`: the file's length unit, as LandXML names it.
- `crs`: the coordinate system as the file states it (an EPSG code, else
  its WKT, else its name), or null.
- `ledger`: what was kept, changed and left out.

A file that can't be read at all comes back as `{ ok: false, error }`, with
the code `unreadable` (not XML, not LandXML, no unit or an unknown one) or
`rejected` (a geographic coordinate system).

## What it reads, and how

**Coordinates far from the origin.** Survey coordinates are often millions
of meters from their grid's origin, where a double keeps only about nine
digits after the point. So the reader subtracts the origin from each
coordinate as the file writes it, in exact decimal arithmetic, before it
becomes a number, and no digit the file wrote is lost. The default origin
is the lower corner of all the file's points, rounded down to a whole 100
units. Pass your own to put several files in one frame. Everything
returned is in meters, with x east, y north and z up. LandXML writes a
point as northing, then easting, then elevation; the reader swaps them.

**Units.** Meters, millimeters, centimeters, kilometers, feet, US survey
feet, inches and miles, for lengths and heights separately. A US survey
foot is 1200/3937 meters, not 0.3048.

**Surfaces.** Triangles hidden in the file (`i="1"`) are left out and
counted. A triangle naming a point the file doesn't have is left out and
counted. LandXML gives a triangle no side, and programs write them either
way round, so each is turned to face up. Neighbors lying in one plane are
joined into one face, except across a breakline. A breakline segment that
isn't an edge of the file's triangles changes nothing in the surface and is
counted. The build checks every face; a sliver too thin to be a face at the
kernel's tolerance is left out and counted.

**Alignments.** LandXML states each segment twice over: by its points
(start, end, center, PI) and by its length and radii. The two agree only to
the digits the file wrote. The reader builds each segment from its start,
length and radii, then turns it about its start to meet the end point the
file states. The ledger gives the largest miss left over the whole file. A
segment that misses its stated end by more than ten times the file's last
written digit, or a millimeter, whichever is larger, is refused.

Spirals: clothoid, cubic parabola, Bloss, cosine, sine, and biquadratic
(LandXML's name for the Helmert curve). Other spiral types are refused,
naming the type.

Direction attributes are not read. The LandXML schema says directions run
counterclockwise from north; some programs write clockwise azimuths
instead. Directions come from the points.

**Stations.** The start station and station equations are read. A segment
whose stated station differs from the one its place along the alignment
gives is counted, with the largest difference.

**Profiles.** The first design profile (`ProfAlign`) of each alignment is
read: grades between PVIs, with symmetric parabolas (`ParaCurve`),
unsymmetric parabolas (`UnsymParaCurve`) and circular arcs (`CircCurve`) at
them. Later design profiles and ground profiles (`ProfSurf`) are counted.

## What to expect from real files today

Tested on 44 files from six public sources (listed in
[test-models/import/landxml/README.md](../../test-models/import/landxml/README.md)
for those committed here):

| | Files | Read |
|---|---|---|
| All files | 44 | 44; none refused |
| Alignments | 18 | 18; none refused |
| Terrain surfaces | 24 | 24 built |
| Breakline segments | 50,708 | 50,699 kept as edges; 9 lie on no triangle edge |

Of 477,300 triangles, 27 were left out: slivers in one file (the Indiana
Department of Transportation's combined terrain), each thinner than the
kernel's tolerance.

Five alignments have an IFC 4.3 twin written by the same program. Each
reads within about a micrometer of its twin in plan, except one whose LandXML
file itself has a 0.48 mm gap between two of its segments.

Read and build times, in one thread on a cloud machine:

| Surface | Triangles | Time |
|---|---|---|
| InfraModel M3 terrain | 36,067 | 2.7 s |
| Civil 3D test surface S6 | 87,772 | 7.4 s |
| Civil 3D test surface S7 | 277,956 | 34 s |

## How it's tested, and how to report a file

`packages/kernel-civil/src/landXml.test.ts` builds small files that check
each rule above against known answers: alignments against
`alignmentFromDesign`, profile heights against their closed forms, and each
refusal's sentence. It also reads the committed real files.
`tests/civil/landXmlTwins.test.ts` reads two alignments and their IFC 4.3
twins and checks they agree in plan and height.

If a file reads wrong or is refused when you think it shouldn't be, open
an issue with the file, or the smallest part of it that shows the problem,
and say which program wrote it.
