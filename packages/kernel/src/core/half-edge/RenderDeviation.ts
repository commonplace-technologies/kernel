/**
 * The render deviation: the chord sag a curve or surface is tessellated at
 * (decision 2026-10-21, "Relative 1e-3").
 *
 * The sag is {@link RENDER_DEVIATION_REL} times the curve's or surface's
 * OWN size, never an absolute length: a model and a copy of it scaled by
 * any factor tessellate to the same counts, a 1.5 mm hole is a circle and
 * a 1 km arc is not cut into a thousand chords. In the kernel (Booleans,
 * cuts, sections, queries) the sag is the operand's own and nothing else,
 * so a result never depends on unrelated geometry (ADR-083 D2). The
 * viewport also caps it by the model's size
 * ({@link displayDeviationFor}: `min(own, 1000 · linear)`, study option C).
 *
 * Every value here is a function of the edge (plus, for the viewport, one
 * per-pass `linear`), so the two faces of an edge read the same samples.
 * @module
 */
import { rowEdgeScale } from './RowEdge';
import type { HalfEdge, Face } from './HalfEdgeMesh';
import type { EdgeCurve, EllipseCurve, SurfaceTrim } from './EdgeCurve';
import { ellipseBoundingBox } from '../math/EllipseMath';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { DISPLAY_DEVIATION_LINEAR_MULTIPLE, RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';
import { surfaceIntersectionNodePoints } from './SurfaceIntersectionCore';
import * as libm from '../math/fdlibm';

/**
 * The chord sag of a curve or surface of size `size` (its radius ρ, or the
 * study's size measure for non-circular geometry): `RENDER_DEVIATION_REL ·
 * size`. A size that is not a positive finite number (a degenerate curve,
 * which has no sag to resolve) reads as 1, so the result is always a
 * positive finite deviation that an adaptive tessellator can use.
 * @internal
 */
export function renderDeviationFor(size: number): number {
    return RENDER_DEVIATION_REL * (size > 0 && Number.isFinite(size) ? size : 1);
}

/**
 * The viewport's chord sag for a curve or surface of size `size`: the
 * finer of its own ({@link renderDeviationFor}) and the model-size cap
 * `DISPLAY_DEVIATION_LINEAR_MULTIPLE · linear`. With `linear` unset (a
 * test, a verb outside React) it is the curve's own.
 * @internal
 */
export function displayDeviationFor(size: number, linear?: number): number {
    const own = renderDeviationFor(size);
    return linear !== undefined && linear > 0 ? Math.min(own, DISPLAY_DEVIATION_LINEAR_MULTIPLE * linear) : own;
}

/**
 * A chord deviation as a tessellator takes it: an absolute sag in world
 * units (a number: a print chord, a test's fixed value), or a
 * {@link DeviationRule} that gives each curve and surface its own.
 * @internal
 */
export type ChordDeviation = number | DeviationRule;

/**
 * Each curve or surface at its own sag ({@link renderDeviationFor}) times
 * `fraction` (default 1: a measurement that wants finer chords than the
 * render's, an area, takes less), never coarser than `cap` (world units;
 * `Infinity` in the kernel).
 * @internal
 */
export interface DeviationRule {
    readonly cap: number;
    readonly fraction?: number;
}

/**
 * The kernel's rule: every curve and surface at its own sag, uncapped.
 * @internal
 */
export const OWN_SIZE_DEVIATION: DeviationRule = Object.freeze({ cap: Infinity });

/**
 * The viewport's rule for one pass: own sag, capped by the model's size
 * (`1000 · linear`). `linear` unset reads as {@link OWN_SIZE_DEVIATION}.
 * @internal
 */
export function displayDeviationRule(linear?: number): DeviationRule {
    return linear !== undefined && linear > 0 ? { cap: DISPLAY_DEVIATION_LINEAR_MULTIPLE * linear } : OWN_SIZE_DEVIATION;
}

/**
 * The deviation `d` gives a curve or surface of size `size`.
 * @internal
 */
export function sizeDeviation(d: ChordDeviation, size: number): number {
    if (typeof d === 'number') return d;
    return Math.min(renderDeviationFor(size) * (d.fraction ?? 1), d.cap);
}

function halfBoxDiagonal(points: Iterable<{ x: number; y: number; z: number }>): number {
    return scaleFor(points) / 2;
}

/**
 * An ellipse's size: its major radius, but no more than its minor radius
 * or twice the half box diagonal of the piece it sweeps, whichever is
 * larger. A whole, half or quarter ellipse, and a circle, keep the major
 * radius. A plane meeting a cylinder at a grazing angle cuts an ellipse
 * whose major radius is millions of times the cylinder's: a short piece of
 * it near the major vertex still bows a cylinder radius out from its
 * chord, and at the major radius's sag it was one chord (a sliver face
 * measured as no area at all, fuzz hunt 4293349a53).
 */
function ellipseWorldSize(curve: EllipseCurve): number {
    const a = Math.max(curve.axisU.length(), curve.axisV.length());
    const b = Math.min(curve.axisU.length(), curve.axisV.length());
    if (Math.abs(curve.sweepAngle) >= Math.PI) return a;
    const box = ellipseBoundingBox(curve);
    return Math.min(a, Math.max(b, box.max.distanceTo(box.min)));
}

/**
 * The size ρ of a curve in WORLD units: an arc's radius, an ellipse's
 * major radius, half the box diagonal of a Bézier's controls or of an
 * intersection curve's nodes, a developed or geodesic circle's radius.
 * `NaN` for a curve with no world size of its own: a line, or a trim
 * whose curve lives in its host's `(u, v)` square.
 * @internal
 */
export function curveWorldSize(curve: EdgeCurve): number {
    switch (curve.type) {
        case 'arc':
            return Math.abs(curve.radius);
        case 'ellipse':
            return ellipseWorldSize(curve);
        case 'bezier-cubic':
        case 'rational-bezier-cubic':
        case 'bezier-general':
        case 'rational-bezier-general':
            return halfBoxDiagonal(curve.controls);
        case 'surface-intersection':
            return halfBoxDiagonal(surfaceIntersectionNodePoints(curve));
        case 'patch-intersection':
            return halfBoxDiagonal(curve.points);
        case 'trim-rim':
            // A row edge is the size of its host surface.
            return (rowEdgeScale(curve) ?? NaN) / 2;
        case 'surface-trim': {
            const uv = curve.uvCurve;
            return uv.type === 'developed-arc' || uv.type === 'geodesic-circle' ? Math.abs(uv.radius) : NaN;
        }
        default:
            return NaN;
    }
}

/**
 * The size ρ the edge's curve is tessellated against: its world size
 * ({@link curveWorldSize}); for an open `uv-arc` trim, its radius in the
 * host's `(u, v)` square, the length its sample count is measured in
 * (`surfaceTrimSampleCount`); for a line, half its chord.
 * @internal
 */
export function curveSize(he: HalfEdge): number {
    const c = he.curve;
    if (c.type === 'surface-trim') return surfaceTrimSize(c);
    const world = curveWorldSize(c);
    if (!Number.isNaN(world)) return world;
    const a = he.twin?.vertex.position;
    return a ? a.distanceTo(he.vertex.position) / 2 : 0;
}

/**
 * The size a surface trim is tessellated against: a developed or geodesic
 * circle's world radius; an open `uv-arc`'s radius in the host's `(u, v)`
 * square (its sample count compares the deviation with that radius); 1
 * for a `uv-line`, whose count is fixed.
 * @internal
 */
export function surfaceTrimSize(c: SurfaceTrim): number {
    const uv = c.uvCurve;
    return uv.type === 'uv-line' ? 1 : Math.abs(uv.radius);
}

/**
 * The kernel's chord sag for `he`: {@link renderDeviationFor} of its own
 * size. Both halves of an edge share the curve, so they read the same.
 * @internal
 */
export function deviationOf(he: HalfEdge): number {
    return renderDeviationFor(curveSize(he));
}

/**
 * The viewport's chord sag for `he` ({@link displayDeviationFor}).
 * @internal
 */
export function displayDeviationOf(he: HalfEdge, linear?: number): number {
    return displayDeviationFor(curveSize(he), linear);
}

/**
 * The deviation `d` gives the edge `he`: `d` itself when it is a number,
 * otherwise the edge's own sag under the rule's cap.
 * @internal
 */
export function edgeDeviation(d: ChordDeviation, he: HalfEdge): number {
    return typeof d === 'number' ? d : sizeDeviation(d, curveSize(he));
}

const MAX_LOOP_WALK = 1 << 16;

/**
 * The size of a face's surface: the `scaleFor` (box diagonal) of its
 * outer loop's vertices, or twice the largest world size of a curve on
 * that loop when that is larger (a cylinder wall's corners are one seam;
 * its rails carry the radius).
 * @internal
 */
export function surfaceSize(face: Face): number {
    const start = face.outerLoop;
    if (!start) return 0;
    const pts: Array<{ x: number; y: number; z: number }> = [];
    let curve = 0;
    let he: HalfEdge | null = start;
    for (let i = 0; he && i < MAX_LOOP_WALK; i++) {
        pts.push(he.vertex.position);
        const s = curveWorldSize(he.curve);
        if (s > curve) curve = s;
        he = he.next;
        if (he === start) break;
    }
    return Math.max(scaleFor(pts), 2 * curve);
}

/**
 * The kernel's chord sag for the interior of `face`'s surface:
 * {@link renderDeviationFor} of {@link surfaceSize}.
 * @internal
 */
export function deviationOfSurface(face: Face): number {
    return renderDeviationFor(surfaceSize(face));
}

/**
 * The deviation `d` gives the interior of `face`'s surface.
 * @internal
 */
export function faceDeviation(d: ChordDeviation, face: Face): number {
    return typeof d === 'number' ? d : sizeDeviation(d, surfaceSize(face));
}

/**
 * The coarsest chord sag in `mesh`'s tessellation: the band a measurement
 * of the composed `mesh` must allow for its chords. A curved face sags by
 * its surface's deviation ({@link deviationOfSurface}); a flat one only
 * along its curved edges ({@link deviationOf}), and not at all when it
 * has none. `renderDeviationFor(0)` for a mesh with nothing that sags.
 * @internal
 */
export function meshRenderDeviation(mesh: { faces: ReadonlyMap<string, Face> }): number {
    let d = 0;
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'planar') {
            d = Math.max(d, deviationOfSurface(f));
            continue;
        }
        for (const start of [f.outerLoop, ...f.innerLoops]) {
            let he: HalfEdge | null = start;
            for (let i = 0; he && i < MAX_LOOP_WALK; i++) {
                if (he.curve.type !== 'line') d = Math.max(d, deviationOf(he));
                he = he.next;
                if (he === start) break;
            }
        }
    }
    return d > 0 ? d : renderDeviationFor(0);
}

/**
 * `linear` rounded down to a power of two, for the viewport's cap: the
 * cap and the tessellation cache key move together, and only when the
 * model's size doubles or halves, so a model that grows does not
 * re-tessellate on every commit. `undefined` when `linear` is unset.
 * @internal
 */
export function quantizedLinear(linear?: number): number | undefined {
    if (linear === undefined || !(linear > 0) || !Number.isFinite(linear)) return undefined;
    return 2 ** Math.floor(libm.log2(linear));
}
