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
