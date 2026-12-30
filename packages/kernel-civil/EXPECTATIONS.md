# What to expect from kernel-civil's LandXML reader

## What it is, and what it isn't

LandXML is the open exchange format for civil engineering and survey data
that most road and site design programs write: Civil 3D, 12d, Trimble
Business Center, Bentley's OpenRoads and many others. InfraModel, the
Finnish national profile of it, is read too.

`readLandXml` reads these from a LandXML file:

- **Terrain surfaces.** Each TIN (triangulated irregular network) or grid
  becomes a model with a matrix that places it, with its breaklines kept
  as edges, and its boundaries and data points beside it.
- **Alignments.** The horizontal geometry of a road, rail or path (lines,
  arcs and spirals), its stationing, and its first design profile, as the
  same alignment `alignmentFromDesign` builds from design parameters.
  Beside it: every profile, design and ground, each as its own alignment;
  its cross sections; and its superelevation as the file states it.
- **Named points.** Each survey point's name, code, description and
  position.
- **Plan features and parcels.** Their lines and arcs, and a parcel's face.
- **Pipe networks.** Each structure and pipe as a solid.

It reads; it does not write. It doesn't read corridors (LandXML has no
corridor model, only the cross sections it reads). What it doesn't read is
counted in the ledger when a file has it. It is experimental in version
0.2, and the API may change.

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

- `surfaces`: each `{ name, model, matrix, boundaries, points }`. The model
  is in meters about the surface's own center, and the matrix places that
  center. Each boundary is `{ name, kind, model, matrix }`, its lines
  placed the same way; `points` are the data points, each `[x, y, z]`.
- `alignments`: each `{ name, alignment, profiles, sections,
  superelevation }`, `alignment` null and `refused` a sentence saying why
  when it wasn't read. Each profile is `{ name, ground, alignment }`, each
  section `{ name, station, model, matrix }`, each superelevation entry
  `{ rate, stations, adverse }`.
- `points`: each `{ name, code, description, position }`.
- `features` and `parcels`: each `{ name, model, matrix }`.
- `pipeNetworks`: each `{ name, kind, pipes, structures }`; each pipe
  `{ name, model, matrix, from, to }` and each structure `{ name, model,
  matrix }`.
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

A grid surface (`Faces` of four points) is read cell by cell: a cell whose
four corners lie in one plane, to the file's precision, stays one face;
any other is split along its shorter diagonal into two triangles, and the
ledger counts the cells split. A surface's boundaries (`Boundary`) come
back as lines and its data points (`DataPoints`) as points; neither
changes the surface, since the reader uses the file's own triangles.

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
its vertical layout: grades between PVIs, with symmetric parabolas
(`ParaCurve`), unsymmetric parabolas (`UnsymParaCurve`) and circular arcs
(`CircCurve`) at them. Every profile, the first included, also comes back
in `profiles` as its own alignment. A ground profile (`ProfSurf`) is
straight grades between its points, as the file gives nothing between
them; a gap between two of its point lists stays a gap. A point written
twice over is skipped; two heights at one station are refused.

**Cross sections.** Each section (`CrossSect`) is placed upright across
the alignment at its station, offsets positive to the right of the
direction of travel, as the schema defines them: ground lines
(`CrossSectSurf`) and design lines (`DesignCrossSectSurf`), a design line
closed when the file marks it a closed area. A skewed section, points
given by slope and distance, and a station off the alignment are counted,
not guessed.

**Superelevation.** Returned as the file states it: each entry's cross
slope as rise over run (the file writes percent), whether it is adverse,
and its stations (start and end of the runout, runoff, full
superelevation and so on). It is not turned into cant: that takes the lane
widths and the normal crown, which LandXML doesn't give.

**Plan features and parcels.** Lines and arcs are drawn as stated, joined
end to end. A parcel's closed outline makes its face; a plan feature stays
its lines. An arc whose ends are at different heights, or at different
distances from its center, is refused, and so is a spiral: the kernel
draws lines and arcs, and a spiral is neither. A segment shorter than the
weld of the whole line is kept; a point written twice in a row is left out
and counted.

**Pipe networks.** A round structure (`CircStruct`) is a cylinder as wide
as its outside (its diameter and twice its wall), from its sump to its
rim. A pipe runs from its invert at its start structure's center to its
invert at its end structure's center, the bottom of its bore on that line:
round (`CircPipe`), box (`RectPipe`) and oval (`ElliPipe`) pipes as solids
as wide as their outside, an open channel (`Channel`) as its section from
the invert up, the room the water has, and its banks not built. Diameters,
widths and heights are read in the units the file states for them, which
may differ from its length unit. A connection (`Connection`), where pipes
only join, has no body: it is kept as the point the pipes run to.

Refused, each with a sentence: a box structure (`RectStruct`), since which
way it faces is written in conventions that differ between programs; an
egg-shaped pipe (`EggPipe`), since its height and span don't fix its
shape; a curved pipe; and a section larger than its pipe is long, which
means the size is written in another unit than the one the file states.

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
| Surface boundaries | 1 | 1 |
| Surface data points | 15,256 | 15,256 |
| Ground profiles | 2 | 2 |
| Plan features and parcels | 4 | 4 |
| Pipe networks | 3 | 17 pipes and 7 structures built; 9 pipes refused |

Of 477,300 triangles, 27 were left out: slivers in one file (the Indiana
Department of Transportation's combined terrain), each thinner than the
kernel's tolerance.

The 9 pipes refused are the open ditches of one buildingSMART sample,
which states its widths and heights in meters and writes a ditch 300 deep
and 600 wide; the sample's corrected copy writes 0.3 and 0.6, and all its
pipes are built. Connections, which have no body, are counted apart: 22 in
those two files. None of the public files has a grid surface, a cross
section or superelevation, so those are checked against small files built
for the purpose.

Five alignments have an IFC 4.3 twin written by the same program. Each
reads within about a micrometer of its twin in plan, except one whose LandXML
file itself has a 0.48 mm gap between two of its segments.

Read and build times, in one thread on a cloud machine:

| Surface | Triangles | Time |
|---|---|---|
| InfraModel M3 terrain | 36,067 | 2.7 s |
| Civil 3D test surface S6 | 87,772 | 8.8 s |
| Civil 3D test surface S7 | 277,956 | 31 s |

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
