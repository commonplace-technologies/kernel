# @commonplace-technologies/kernel-civil

An add-on for `@commonplace-technologies/kernel`, the modeling kernel for
architecture based on paper surfaces: the alignments of roads, rails and
paths, so a building or a landscape can be designed against the site it
sits on. Experimental in 0.2: names and signatures can change between
releases.

An alignment is the line a road or rail follows, stated as IFC 4.3 states
it: a horizontal layout of straights, arcs and transition curves, a
vertical profile over it, and cant (superelevation) across it. This package
evaluates all three exactly, from their design parameters or from an IFC
file's curve segments.

```ts
import { alignmentFromDesign } from '@commonplace-technologies/kernel-civil';

const road = alignmentFromDesign({
  startStation: 1000,
  horizontal: [
    { kind: 'LINE', start: [0, 0], startDirection: 0, length: 50 },
    { kind: 'CLOTHOID', start: [50, 0], startDirection: 0, startRadius: 0, endRadius: 300, length: 60 },
  ],
  vertical: [
    { kind: 'PARABOLICARC', startDistAlong: 0, horizontalLength: 110, startHeight: 100, startGradient: 0.02, endGradient: -0.01 },
  ],
});

road.at(70);            // { point: [east, north], heading, curvature }
road.heightAt(70);      // { height, grade, curvature }
road.frameAt(70);       // { origin, tangent, left, up }, up turned by any cant
road.stationAt(70);     // 1070
road.nearest([60, 4]);  // { distanceAlong, station, offset (+ left), foot }
```

- **Horizontal**: every IFC 4.3 segment kind: line, circular arc, clothoid,
  cubic parabola, Helmert curve, Bloss curve, cosine curve, sine
  curve and Viennese bend, mapped to the curves IFC 4.3 defines for them.
  An IFC file's own curve segments (`makeSegment`) are read with their
  start and length given as lengths or as parameter values.
- **Vertical**: constant gradient, parabolic arc and circular arc, in
  closed form. A vertical clothoid is refused: IFC 4.3 gives it one radius,
  too few to fix it.
- **Cant**: all seven transition kinds, the left and right heights and the
  angle they make.
- **Stations**: a start station and station equations; `distancesAt`
  returns every distance that carries a station.
- **Station and offset of a point**: every foot of a perpendicular
  (`locate`), or the nearest (`nearest`).

Segments that do not meet are reported in `gaps` and `profileGaps`, never
closed. A refusal is a thrown `CivilRefusal` with a `code` and the index of
the segment at fault.

Units are meters and radians in a local plane (east, north), with headings
counterclockwise from east, as IFC states them. The package does no map
projection: convert survey coordinates to a local frame first.

## Reading LandXML

`readLandXml` reads a LandXML 1.2 file (and InfraModel, its Finnish
profile): its terrain surfaces, alignments, named points, plan features,
parcels and pipe networks.

```ts
import { readLandXml } from '@commonplace-technologies/kernel-civil';

const site = await readLandXml(bytes);
if (!site.ok) throw new Error(site.error.message);

site.surfaces;     // [{ name, model, matrix, boundaries, points }]: each TIN or grid, placed by its matrix
site.alignments;   // [{ name, alignment, profiles, sections, superelevation }], alignment null and refused if not read
site.points;       // [{ name, code, description, position }]
site.features;     // [{ name, model, matrix }]: each plan feature's lines and arcs
site.parcels;      // [{ name, model, matrix }]: each parcel's outline and face
site.pipeNetworks; // [{ name, kind, pipes, structures }]: each pipe and structure a solid
site.origin;      // [east, north, height], in the file's unit
site.unit;        // 'meter', 'foot', 'USSurveyFoot', …
site.crs;         // 'EPSG:3067', as the file states it, or null
site.ledger;      // what was kept, changed and left out
```

- **Where things are.** Survey coordinates are millions of meters from
  their grid's origin, where a double keeps only a few digits after the
  point. So the reader takes an `origin` off every coordinate as the file
  writes it, in decimal, before turning it into a number: the lower corner
  of the file's points, rounded down to a whole 100 units, unless you pass
  one (`readLandXml(bytes, { origin })`), as you would to put two files of
  one site in one frame. Everything returned is in meters from that
  origin, with x east, y north and z up. The coordinate system is reported
  as the file states it and not applied; a file in latitude and longitude
  is refused.
- **Surfaces.** Each TIN becomes a model about its own center, with a
  matrix that places it. Triangles lying in one plane are joined, except
  across a breakline, which stays an edge. Hidden triangles are left out
  and counted. A grid surface's cells are kept whole where their four
  corners lie in one plane; any other cell is split along its shorter
  diagonal, and the ledger counts those. A surface's boundaries come back
  as lines, and its data points as points.
- **Alignments.** Lines, arcs and spirals (clothoid, cubic parabola, Bloss,
  cosine, sine and biquadratic, which LandXML names for the Helmert curve)
  become the same alignment `alignmentFromDesign` builds, with the file's
  start station and station equations. The first design profile becomes
  its vertical layout: grades between PVIs, with symmetric and
  unsymmetric parabolas and circular arcs. Every profile, the first
  included, also comes back in `profiles`, as its own alignment: a design
  profile with its curves, a ground profile as straight grades between its
  points. Cross sections are placed upright across the alignment at their
  stations, offsets positive to the right. Superelevation is returned as
  the file states it, in rise over run at its stations, not turned into
  cant: the file does not give the lane widths and normal crown that would
  take. An alignment that can't be read exactly comes back with
  `alignment: null` and a sentence saying why; the rest of the file is
  still read.
- **Plan features and parcels.** Lines and arcs are drawn as they are
  stated; a parcel's closed outline also makes its face. A spiral is
  refused: the kernel draws lines and arcs, and a spiral is neither.
- **Pipe networks.** A round structure is a cylinder from its sump to its
  rim. A pipe runs from its invert at one structure's center to its invert
  at the other's: round, box and oval pipes as solids as wide as their
  outside, an open channel as its section, the room the water has. Sizes
  are read in the units the file states for them. A connection, a point
  where pipes only join, is kept as that point. A box structure (its
  direction is written in conventions that differ between programs), an
  egg-shaped pipe (its height and span don't fix its shape) and a curved
  pipe are refused, and so is a section larger than its pipe is long,
  which means the file states the wrong unit.

LandXML states each segment by its points and its length and radii, and
the two need not agree to the last digit. The reader builds each segment
from its start, length and radii, then turns it about its start to meet
the end point the file states, and the ledger gives the largest miss left.
A segment that misses its end by more than the file's precision allows
(a millimeter at least) is refused, not stretched to fit. Direction
attributes are not read: programs write them in different conventions.

See [What to expect from kernel-civil's LandXML reader](EXPECTATIONS.md).

## How exact

Transition curves are integrated by 16-point Gauss–Legendre quadrature on
pieces that turn at most a quarter radian, which is exact to a double's
precision. A cubic parabola's arc length is inverted by Newton–Raphson
iteration, and the foot of a perpendicular is found by Newton–Raphson
iteration safeguarded by bisection.

The package is checked against the buildingSMART IFC 4.3 alignment test
files, whose points it matches to within 10 nanometers. The exceptions are
the cases whose generated geometry in that set is wrong: every cubic
parabola is written as a straight line, and every vertical parabolic arc
and clothoid as a flat line. It is also checked against IfcOpenShell 0.9,
which it matches within IfcOpenShell's own integration error, about a
micrometer over 100 meters.

## Paper surfaces

A wall, barrier or fence standing upright over an alignment is a
developable surface, so it unrolls flat like any other paper surface in the
kernel. A road deck banked through a cant transition is warped, not paper.
