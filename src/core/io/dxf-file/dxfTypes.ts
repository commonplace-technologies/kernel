/**
 * A flat drawing as DXF holds it: lines, arcs, circles, elliptic arcs,
 * splines (NURBS), polylines with bulges and text, each on a named layer,
 * in the file's unit. What `writeDxf` writes and `readDxf` reads.
 * @internal
 */
import type { LengthUnit } from '../../kernelShapes';

/**
 * A point of the drawing, `[x, y]`.
 * @internal
 */
export type DxfPoint = readonly [number, number];

/**
 * A length unit a drawing is in (DXF `$INSUNITS`): `unitless` when the
 * file states none.
 * @internal
 */
export type DxfUnits = 'unitless' | LengthUnit;

/**
 * An entity of the drawing. Angles are radians, counterclockwise from +x.
 * - `arc`: from `startAngle` counterclockwise to `endAngle`.
 * - `ellipse`: `majorAxis` is the vector from the center to the end of
 *   the major axis, `ratio` the minor axis's length over the major's; the
 *   arc runs counterclockwise from `startParam` to `endParam`, where the
 *   point at parameter `t` is `center + cos t · major + sin t · minor`
 *   (minor the major turned a quarter counterclockwise, times `ratio`).
 * - `spline`: a NURBS curve: `degree`, clamped `knots`, `controls` and
 *   `weights` (all 1 when left out).
 * - `polyline`: `bulges[i]` is the bulge of the piece from point `i` to
 *   the next (`tan` of a quarter of its arc's turn, positive
 *   counterclockwise; 0 or left out, straight).
 * - `text`: centered on `at`, `height` tall, turned `angle`.
 * @internal
 */
export type DxfEntity =
    | { kind: 'line'; layer: string; from: DxfPoint; to: DxfPoint }
    | { kind: 'circle'; layer: string; center: DxfPoint; radius: number }
    | { kind: 'arc'; layer: string; center: DxfPoint; radius: number; startAngle: number; endAngle: number }
    | { kind: 'ellipse'; layer: string; center: DxfPoint; majorAxis: DxfPoint; ratio: number; startParam: number; endParam: number }
    | { kind: 'spline'; layer: string; degree: number; knots: readonly number[]; controls: readonly DxfPoint[]; weights?: readonly number[] }
    | { kind: 'polyline'; layer: string; points: readonly DxfPoint[]; bulges?: readonly number[]; closed: boolean }
    | { kind: 'text'; layer: string; at: DxfPoint; height: number; angle: number; text: string };

/**
 * A layer: its name, its AutoCAD color index (1 red … 7 white/black; 7
 * when left out), the name of its line type (`Continuous`, `DASHED`,
 * `DASHDOT` or `DOT`; `Continuous` when left out), its line weight in
 * millimeters (written as the nearest of DXF's standard weights; the
 * reader's default when left out), and `plot: false` for a layer that
 * shows but does not print (guides, registration, construction lines).
 * @internal
 */
export interface DxfLayer {
    name: string;
    color?: number;
    lineType?: 'Continuous' | 'DASHED' | 'DASHDOT' | 'DOT';
    lineWeight?: number;
    plot?: false;
}

/**
 * A flat drawing: its unit, its layers (a layer an entity names that is
 * not listed is written with the defaults) and its entities.
 * @internal
 */
export interface DxfDrawing {
    units: DxfUnits;
    layers: DxfLayer[];
    entities: DxfEntity[];
}
