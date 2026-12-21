/**
 * A flat drawing as DXF holds it: lines, arcs, circles, elliptic arcs,
 * splines (NURBS), polylines with bulges and text, each on a named layer,
 * in the file's unit. What `writeDxf` writes and `readDxf` reads.
 * @internal
 */
import type { LengthUnit } from '@commonplace-technologies/kernel/step-support';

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
 * An entity of the drawing. Angles are degrees, counterclockwise from +x
 * (the earlier radian fields are read until 0.2.0).
 * - `arc`: from `startDegrees` counterclockwise to `endDegrees`.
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
 * - `text`: centered on `at`, `height` tall, turned `degrees`.
 * @internal
 */
export type DxfEntity =
    | {
        /** A straight line. */
        readonly kind: 'line';
        /** The name of the layer the entity is on. */
        readonly layer: string;
        /** Where the line starts. */
        readonly from: DxfPoint;
        /** Where the line ends. */
        readonly to: DxfPoint;
    }
    | {
        /** A whole circle. */
        readonly kind: 'circle';
        /** The name of the layer the entity is on. */
        readonly layer: string;
        /** The center. */
        readonly center: DxfPoint;
        /** The radius. */
        readonly radius: number;
    }
    | {
        /** An arc of a circle. */
        readonly kind: 'arc';
        /** The name of the layer the entity is on. */
        readonly layer: string;
        /** The center. */
        readonly center: DxfPoint;
        /** The radius. */
        readonly radius: number;
    } & (
        | {
            /** Where the arc starts, in degrees counterclockwise from +x. */
            readonly startDegrees: number;
            /** Where the arc ends, in degrees counterclockwise from +x. The arc runs counterclockwise from `startDegrees` to here. */
            readonly endDegrees: number;
        }
        | {
            /** The earlier name of `startDegrees`, in radians, read until 0.2.0. @deprecated Use `startDegrees`. */
            readonly startAngle: number;
            /** The earlier name of `endDegrees`, in radians, read until 0.2.0. @deprecated Use `endDegrees`. */
            readonly endAngle: number;
        }
    )
    | {
        /** An elliptic arc, or a whole ellipse. */
        readonly kind: 'ellipse';
        /** The name of the layer the entity is on. */
        readonly layer: string;
        /** The center. */
        readonly center: DxfPoint;
        /** The vector from the center to the end of the major axis. */
        readonly majorAxis: DxfPoint;
        /** The minor axis's length over the major axis's. */
        readonly ratio: number;
        /** The parameter, in radians, where the arc starts. */
        readonly startParam: number;
        /** The parameter, in radians, where the arc ends. The arc runs counterclockwise from `startParam` to here. */
        readonly endParam: number;
    }
    | {
        /** A NURBS curve. */
        readonly kind: 'spline';
        /** The name of the layer the entity is on. */
        readonly layer: string;
        /** The degree of the curve's pieces. */
        readonly degree: number;
        /** The clamped knot vector. */
        readonly knots: readonly number[];
        /** The control points. */
        readonly controls: readonly DxfPoint[];
        /** One weight for each control point. All 1 when left out. */
        readonly weights?: readonly number[];
    }
    | {
        /** A chain of straight pieces and arcs through points. */
        readonly kind: 'polyline';
        /** The name of the layer the entity is on. */
        readonly layer: string;
        /** The points, in order. */
        readonly points: readonly DxfPoint[];
        /** The bulge of the piece from each point to the next: the tangent of a quarter of its arc's turn, positive counterclockwise. Left out or 0, the piece is straight. */
        readonly bulges?: readonly number[];
        /** Whether a last piece joins the last point back to the first. */
        readonly closed: boolean;
    }
    | {
        /** A line of text. */
        readonly kind: 'text';
        /** The name of the layer the entity is on. */
        readonly layer: string;
        /** The point the text is centered on. */
        readonly at: DxfPoint;
        /** The height of the letters. */
        readonly height: number;
        /** The text. */
        readonly text: string;
    } & (
        | {
            /** How far the text is turned, in degrees counterclockwise from +x. */
            readonly degrees: number;
        }
        | {
            /** The earlier name of `degrees`, in radians, read until 0.2.0. @deprecated Use `degrees`. */
            readonly angle: number;
        }
    );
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
    /** The layer's name, which entities give as their `layer`. */
    readonly name: string;
    /** The AutoCAD color index: 1 red … 7 white or black. 7 when left out. */
    readonly color?: number;
    /** The line type. `Continuous` when left out. */
    readonly lineType?: 'Continuous' | 'DASHED' | 'DASHDOT' | 'DOT';
    /** The line weight in millimeters, written as the nearest of DXF's standard weights. The reader's default when left out. */
    readonly lineWeight?: number;
    /** `false` for a layer that shows but does not print, such as guides and construction lines. */
    readonly plot?: false;
}

/**
 * A flat drawing: its unit, its layers (a layer an entity names that is
 * not listed is written with the defaults) and its entities.
 * @internal
 */
export interface DxfDrawing {
    /** The length unit the drawing is in. */
    readonly units: DxfUnits;
    /** The layers. A layer an entity names that is not listed here is written with the defaults. */
    readonly layers: readonly DxfLayer[];
    /** The lines, arcs, curves and text of the drawing. */
    readonly entities: readonly DxfEntity[];
}
