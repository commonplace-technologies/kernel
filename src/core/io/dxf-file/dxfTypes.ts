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
    | { readonly kind: 'line'; readonly layer: string; readonly from: DxfPoint; readonly to: DxfPoint }
    | { kind: 'circle'; layer: string; readonly center: DxfPoint; readonly radius: number }
    | { kind: 'arc'; layer: string; center: DxfPoint; radius: number; readonly startAngle: number; readonly endAngle: number }
    | { kind: 'ellipse'; layer: string; center: DxfPoint; readonly majorAxis: DxfPoint; readonly ratio: number; readonly startParam: number; readonly endParam: number }
    | { kind: 'spline'; layer: string; readonly degree: number; readonly knots: readonly number[]; readonly controls: readonly DxfPoint[]; readonly weights?: readonly number[] }
    | { kind: 'polyline'; layer: string; readonly points: readonly DxfPoint[]; readonly bulges?: readonly number[]; readonly closed: boolean }
    | { kind: 'text'; layer: string; readonly at: DxfPoint; readonly height: number; readonly angle: number; readonly text: string };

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
    readonly name: string;
    readonly color?: number;
    readonly lineType?: 'Continuous' | 'DASHED' | 'DASHDOT' | 'DOT';
    readonly lineWeight?: number;
    readonly plot?: false;
}

/**
 * A flat drawing: its unit, its layers (a layer an entity names that is
 * not listed is written with the defaults) and its entities.
 * @internal
 */
export interface DxfDrawing {
    readonly units: DxfUnits;
    readonly layers: readonly DxfLayer[];
    readonly entities: readonly DxfEntity[];
}
