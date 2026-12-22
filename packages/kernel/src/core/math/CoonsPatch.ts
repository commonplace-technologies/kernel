/**
 * ADR-117 D2 — the bilinearly blended Coons fill of four boundary curves,
 * as an exact rational bicubic patch (the `rational-bezier-bicubic-patch`
 * face kind's 4 × 4 net).
 *
 * Each side is a rational cubic (a line or a cubic Bézier raised to one,
 * an arc of less than a half-turn through its rational quadratic) put in
 * standard form: end weights 1, by the reparametrization `w_i → w_i·cⁱ`
 * and a scale. The four then agree at the corners in homogeneous
 * coordinates, and the fill
 *
 *   C(u, v) = R_v(u, v) + R_u(u, v) − B(u, v)
 *
 * (`R_v` the ruled blend of the bottom and top sides in `v`, `R_u` that of
 * the left and right in `u`, `B` the bilinear blend of the corners), taken
 * on the homogeneous points `(w·P, w)`, is a rational bicubic whose four
 * boundaries are exactly the four sides. It is a patch only when every
 * weight of its net comes out positive; four arc sides of equal angle θ
 * give an inner weight `2q − 1`, `q = (1 + 2 cos(θ/2)) / 3`, which is
 * positive below θ ≈ 151°.
 *
 * Pure math: no mesh. The builder that puts the net on a frame's edges is
 * ADR-117 D3.
 * @internal
 */
import { Vector3 } from './linear';
import type { EdgeCurve, RationalBezierCubic } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { arcFromThreePoints, pointOnArc } from './ArcMath';
import { degreeElevateQuadraticToCubic } from './RationalBezierMath';
import { ANGULAR_RESOLUTION, RESOLUTION_REL } from './tolerances/basis';
import * as libm from './fdlibm';

/**
 * Why a frame has no Coons patch.
 * @internal
 */
export type CoonsRefusal =
    /** A side is a curve the fill does not take in v1 (ADR-117 D2). */
    | 'unsupported-side'
    /** An arc side turns a half-turn or more: no one rational quadratic. */
    | 'arc-too-wide'
    /** The sides do not meet end to end at four corners. */
    | 'corners-do-not-meet'
    /** A weight of the net is not positive: the frame needs a split (D2). */
    | 'weight-not-positive';

/**
 * A 4 × 4 net, row-major `controls[i * 4 + j]`, `i` along `u`, `j` along `v`.
 * @internal
 */
export interface CoonsNet {
    controls: Vector3[];
    weights: number[];
}

/**
 * A frame's net, or why it has none.
 * @internal
 */
export type CoonsResult = { kind: 'net'; net: CoonsNet } | { kind: 'refused'; reason: CoonsRefusal };

/**
 * The four sides, each running in its parameter's direction.
 * @internal
 */
export interface CoonsFrame {
    /** `S(u, 0)`, from corner (0, 0) to (1, 0). */
    bottom: RationalBezierCubic;
    /** `S(1, v)`, from (1, 0) to (1, 1). */
    right: RationalBezierCubic;
    /** `S(u, 1)`, from (0, 1) to (1, 1). */
    top: RationalBezierCubic;
    /** `S(0, v)`, from (0, 0) to (0, 1). */
    left: RationalBezierCubic;
}

/**
 * An edge's curve as a rational cubic running from `from` to `to`; `null`
 * when the kind is not one the fill takes (`unsupported-side`) or an arc
 * turns half a turn or more (`arc-too-wide`).
 * @internal
 */
export function sideAsRationalCubic(
    curve: EdgeCurve, from: Vector3, to: Vector3,
): RationalBezierCubic | CoonsRefusal {
    let c: RationalBezierCubic;
    switch (curve.type) {
        case 'line':
            c = {
                type: 'rational-bezier-cubic',
                controls: [from.clone(), from.clone().lerp(to, 1 / 3), from.clone().lerp(to, 2 / 3), to.clone()],
                weights: [1, 1, 1, 1],
            };
            return c;
        case 'bezier-cubic':
        case 'rational-bezier-cubic': {
            const [p0, p1, p2, p3] = curve.controls;
            c = {
                type: 'rational-bezier-cubic',
                controls: [p0.clone(), p1.clone(), p2.clone(), p3.clone()],
                weights: curve.type === 'rational-bezier-cubic' ? curve.weights : [1, 1, 1, 1],
            };
            break;
        }
        case 'arc': {
            const half = Math.abs(curve.sweepAngle) / 2;
            if (half >= Math.PI / 2 - ANGULAR_RESOLUTION) return 'arc-too-wide';
            const p0 = pointOnArc(curve, 0);
            const pm = pointOnArc(curve, 0.5);
            const p2 = pointOnArc(curve, 1);
            // The tangents at the ends meet on the ray through the arc's
            // midpoint, at radius r / cos(θ/2).
            const p1 = pm.clone().sub(curve.center).divideScalar(libm.cos(half)).add(curve.center);
            c = degreeElevateQuadraticToCubic({
                type: 'rational-bezier-quadratic', controls: [p0, p1, p2], weights: [1, libm.cos(half), 1],
            });
            break;
        }
        default:
            return 'unsupported-side';
    }
    // Run it from `from`: the end nearer `from` is its start.
    const [a, , , d] = c.controls;
    if (a.distanceToSquared(to) < a.distanceToSquared(from) && d.distanceToSquared(from) < d.distanceToSquared(to)) {
        c = {
            type: 'rational-bezier-cubic',
            controls: [c.controls[3], c.controls[2], c.controls[1], c.controls[0]],
            weights: [c.weights[3], c.weights[2], c.weights[1], c.weights[0]],
        };
    }
    return c;
}

/**
 * The same curve with end weights 1: `w_i → w_i·cⁱ` with `c³ = w₀ / w₃`
 * (a reparametrization, the image unchanged), then every weight over `w₀`.
 * @internal
 */
export function standardForm(c: RationalBezierCubic): RationalBezierCubic {
    const [w0, w1, w2, w3] = c.weights;
    const k = libm.cbrt(w0 / w3);
    return {
        type: 'rational-bezier-cubic',
        controls: c.controls,
        weights: [1, (w1 * k) / w0, (w2 * k * k) / w0, (w3 * k * k * k) / w0],
    };
}

type H = [number, number, number, number];
const lift = (p: Vector3, w: number): H => [p.x * w, p.y * w, p.z * w, w];

/**
 * The Coons net of a frame (ADR-117 D2), or why there is none.
 * @internal
 */
export function coonsNet(frame: CoonsFrame): CoonsResult {
    const bottom = standardForm(frame.bottom);
    const right = standardForm(frame.right);
    const top = standardForm(frame.top);
    const left = standardForm(frame.left);
    const c00 = bottom.controls[0], c10 = bottom.controls[3], c01 = top.controls[0], c11 = top.controls[3];
    const size = Math.max(c00.distanceTo(c11), c10.distanceTo(c01));
    const meet = RESOLUTION_REL * size;
    if (!(size > 0)
        || left.controls[0].distanceTo(c00) > meet || left.controls[3].distanceTo(c01) > meet
        || right.controls[0].distanceTo(c10) > meet || right.controls[3].distanceTo(c11) > meet) {
        return { kind: 'refused', reason: 'corners-do-not-meet' };
    }
    const hB = bottom.controls.map((p, i) => lift(p, bottom.weights[i]));
    const hT = top.controls.map((p, i) => lift(p, top.weights[i]));
    const hL = left.controls.map((p, j) => lift(p, left.weights[j]));
    const hR = right.controls.map((p, j) => lift(p, right.weights[j]));
    const corner = [lift(c00, 1), lift(c10, 1), lift(c01, 1), lift(c11, 1)];
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        const s = i / 3;
        for (let j = 0; j < 4; j++) {
            const t = j / 3;
            const q: H = [0, 0, 0, 0];
            for (let k = 0; k < 4; k++) {
                // A linear blend raised to degree 3 is its value at the thirds.
                const ruledV = (1 - t) * hB[i][k] + t * hT[i][k];
                const ruledU = (1 - s) * hL[j][k] + s * hR[j][k];
                const bilinear = (1 - s) * (1 - t) * corner[0][k] + s * (1 - t) * corner[1][k]
                    + (1 - s) * t * corner[2][k] + s * t * corner[3][k];
                q[k] = ruledV + ruledU - bilinear;
            }
            if (!(q[3] > 0)) return { kind: 'refused', reason: 'weight-not-positive' };
            controls.push(new Vector3(q[0] / q[3], q[1] / q[3], q[2] / q[3]));
            weights.push(q[3]);
        }
    }
    return { kind: 'net', net: { controls, weights } };
}

/**
 * ADR-117 D6 — the translation surface `a(u) + b(v) − a(0)` of two sides
 * that share their start, as an exact rational bicubic: weights
 * `wa_i · wb_j`, controls `Pa_i + Pb_j − a(0)`. The Coons blend gives this
 * surface only when both sides are polynomial; with a rational side (an
 * arc) its interior leaves it, so a frame whose opposite sides are
 * translates is filled with this net instead.
 * @internal
 */
export function translationNet(a: RationalBezierCubic, b: RationalBezierCubic): CoonsNet {
    const sa = standardForm(a), sb = standardForm(b);
    const origin = sa.controls[0];
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(sa.controls[i].clone().add(sb.controls[j]).sub(origin));
            weights.push(sa.weights[i] * sb.weights[j]);
        }
    }
    return { controls, weights };
}

/** The largest distance of a control of `frame` from the plane of its corners, or `Infinity` with no plane. */
function offPlane(frame: CoonsFrame): number {
    const c00 = frame.bottom.controls[0], c10 = frame.bottom.controls[3], c01 = frame.top.controls[0], c11 = frame.top.controls[3];
    // The plane through the corners' centroid, normal to the diagonals.
    const n = c11.clone().sub(c00).cross(c01.clone().sub(c10));
    if (n.lengthSq() === 0) return Infinity;
    n.normalize();
    const o = c00.clone().add(c10).add(c01).add(c11).multiplyScalar(1 / 4);
    let worst = 0;
    for (const c of [frame.bottom, frame.right, frame.top, frame.left]) {
        for (const p of c.controls) worst = Math.max(worst, Math.abs(p.clone().sub(o).dot(n)));
    }
    return worst;
}

/** Whether `b` is `a` moved by one vector, with the same weights. */
function isTranslate(a: RationalBezierCubic, b: RationalBezierCubic, within: number): boolean {
    const sa = standardForm(a), sb = standardForm(b);
    const d = sb.controls[0].clone().sub(sa.controls[0]);
    for (let i = 0; i < 4; i++) {
        if (Math.abs(sa.weights[i] - sb.weights[i]) > RESOLUTION_REL * Math.max(1, sa.weights[i])) return false;
        if (sb.controls[i].clone().sub(sa.controls[i]).sub(d).length() > within) return false;
    }
    return true;
}

/**
 * ADR-117 D6 — which buildable class a frame's fill falls in, by its sides'
 * geometry alone: `planar` (every control in one plane), `translation`
 * (the bottom and top are translates, and so are the left and right), or
 * `doubly-curved`. A frame with two straight opposite sides (the ruled
 * row) is told by its edges' kinds, so the face builder decides it before
 * this (`PatchFill`).
 * @internal
 */
export function frameClass(frame: CoonsFrame): 'planar' | 'translation' | 'doubly-curved' {
    const c00 = frame.bottom.controls[0], c11 = frame.top.controls[3], c10 = frame.bottom.controls[3], c01 = frame.top.controls[0];
    const within = RESOLUTION_REL * Math.max(c00.distanceTo(c11), c10.distanceTo(c01));
    if (offPlane(frame) <= within) return 'planar';
    if (isTranslate(frame.bottom, frame.top, within) && isTranslate(frame.left, frame.right, within)) return 'translation';
    return 'doubly-curved';
}

// ─── The guided split (ADR-117 D2, option A) ─────────────────────

/**
 * A rational cubic split at `t` by de Casteljau on its homogeneous
 * points: two rational cubics whose union is the curve exactly.
 * @internal
 */
export function splitRationalCubicAt(c: RationalBezierCubic, t: number): [RationalBezierCubic, RationalBezierCubic] {
    let row: H[] = c.controls.map((p, i) => lift(p, c.weights[i]));
    const left: H[] = [row[0]];
    const right: H[] = [row[3]];
    while (row.length > 1) {
        const next: H[] = [];
        for (let i = 0; i + 1 < row.length; i++) {
            next.push(row[i].map((x, k) => (1 - t) * x + t * row[i + 1][k]) as H);
        }
        row = next;
        left.push(row[0]);
        right.unshift(row[row.length - 1]);
    }
    const drop = (hs: H[]): RationalBezierCubic => ({
        type: 'rational-bezier-cubic',
        controls: hs.map((h) => new Vector3(h[0] / h[3], h[1] / h[3], h[2] / h[3])) as unknown as RationalBezierCubic['controls'],
        weights: hs.map((h) => h[3]) as unknown as RationalBezierCubic['weights'],
    });
    return [drop(left), drop(right)];
}

/** A rational cubic's point at `t`. */
function rationalCubicAt(c: RationalBezierCubic, t: number): Vector3 {
    const s = 1 - t;
    const b = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    const p = new Vector3();
    let w = 0;
    for (let i = 0; i < 4; i++) {
        p.addScaledVector(c.controls[i], b[i] * c.weights[i]);
        w += b[i] * c.weights[i];
    }
    return p.divideScalar(w);
}

/** How far a side turns: the angle between its end tangents (an arc's sweep). */
function sideTurn(c: RationalBezierCubic): number {
    const a = c.controls[1].clone().sub(c.controls[0]);
    const b = c.controls[3].clone().sub(c.controls[2]);
    return a.lengthSq() > 0 && b.lengthSq() > 0 ? a.angleTo(b) : 0;
}

/**
 * Which pair of opposite sides a split divides: `u` the bottom and top
 * (the divider runs across them, in `v`), `v` the left and right.
 * @internal
 */
export type CoonsSplitPair = 'u' | 'v';

/**
 * The pair whose wider side turns more: the one a split divides first.
 * @internal
 */
export function widerPair(frame: CoonsFrame): CoonsSplitPair {
    const u = Math.max(sideTurn(frame.bottom), sideTurn(frame.top));
    const v = Math.max(sideTurn(frame.left), sideTurn(frame.right));
    return u >= v ? 'u' : 'v';
}

/**
 * The center of the frame's Coons fill, in Cartesian form: `S(½, ½)` of
 * the bilinearly blended patch, `½·(the four sides' midpoints) − ¼·(the
 * four corners)`. Defined for any frame, whatever its net's weights.
 * @internal
 */
export function coonsCenter(frame: CoonsFrame): Vector3 {
    const mid = rationalCubicAt(frame.bottom, 0.5).add(rationalCubicAt(frame.top, 0.5))
        .add(rationalCubicAt(frame.left, 0.5)).add(rationalCubicAt(frame.right, 0.5));
    const corners = frame.bottom.controls[0].clone().add(frame.bottom.controls[3])
        .add(frame.top.controls[0]).add(frame.top.controls[3]);
    return mid.multiplyScalar(0.5).addScaledVector(corners, -0.25);
}

/**
 * ADR-117 D2 (option A) — a frame divided in two across one pair of
 * opposite sides: both split at their midpoints, and a divider from the
 * one midpoint to the other. The divider is the arc through the two
 * midpoints and the frame's Coons center (`coonsCenter`), or the line
 * when the three are in line, so it is an exact edge (R1). `halves` are
 * the two four-sided frames, in the pair's order (the `u` pair: the half
 * at `u < ½` first; the `v` pair: `v < ½` first), each with the divider
 * as one side.
 * @internal
 */
export interface CoonsSplit {
    pair: CoonsSplitPair;
    /** The divider as an edge curve, from `from` to `to`. */
    divider: EdgeCurve;
    from: Vector3;
    to: Vector3;
    halves: [CoonsFrame, CoonsFrame];
}

/**
 * {@link CoonsSplit} of `frame` across `pair`, or why there is none: a
 * divider that would turn a half-turn or more (`arc-too-wide`).
 * @internal
 */
export function splitCoonsFrame(frame: CoonsFrame, pair: CoonsSplitPair): CoonsSplit | CoonsRefusal {
    const [a, b] = pair === 'u' ? [frame.bottom, frame.top] : [frame.left, frame.right];
    const from = rationalCubicAt(a, 0.5);
    const to = rationalCubicAt(b, 0.5);
    const through = coonsCenter(frame);
    const spread = from.distanceTo(to);
    const off = through.clone().sub(from).cross(to.clone().sub(from)).length() / Math.max(spread, Number.MIN_VALUE);
    let divider: EdgeCurve = LINE_CURVE;
    if (off > RESOLUTION_REL * spread) {
        try {
            divider = arcFromThreePoints(from, through, to);
        } catch {
            divider = LINE_CURVE;
        }
    }
    const side = sideAsRationalCubic(divider, from, to);
    if (typeof side === 'string') return side;
    const [a0, a1] = splitRationalCubicAt(a, 0.5);
    const [b0, b1] = splitRationalCubicAt(b, 0.5);
    const halves: [CoonsFrame, CoonsFrame] = pair === 'u'
        ? [{ bottom: a0, right: side, top: b0, left: frame.left }, { bottom: a1, right: frame.right, top: b1, left: side }]
        : [{ bottom: frame.bottom, right: b0, top: side, left: a0 }, { bottom: side, right: b1, top: frame.top, left: a1 }];
    return { pair, divider, from, to, halves };
}
