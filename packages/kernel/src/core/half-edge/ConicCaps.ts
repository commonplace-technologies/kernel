/**
 * The caps between a flat loop's chords and the arcs and ellipses they
 * stand for, so a point-in-loop test reads those curves exactly.
 *
 * A curved loop is tested through its dense boundary, whose chords cut
 * inside each arc by up to the chord sag. The region the loop bounds is
 * that chord polygon with the cap between each chord and its arc added (an
 * arc bulging out) or taken away (one bulging in): the symmetric difference
 * of the polygon and the caps, which do not overlap one another. So a point
 * is inside when it is inside the polygon XOR inside an odd number of caps.
 * A cap of a conic piece is the conic's disc cut by the chord's line, on the
 * side away from the center (the piece spans less than half a turn): exact,
 * in the coordinates that map the conic onto the unit circle. A piece of any
 * other curve keeps its chord.
 *
 * Shared by validator rule 8d (`ConicLoopContainment.conicLoopTest`) and the
 * planar branch of `pointInFaceTrimmed` (a loop drawn inside a disc lies
 * inside it, however near the rim).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import { bounds2D, pointInBoundedLoop2D, type Box2D, type Point2D } from './PointInLoop2D';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { hypot2 } from '../math/hypot';

/** `sin` of the largest angle between a conic's plane and the face's for it to be read exactly (else its chords). */
const PARALLEL_SIN = ANGULAR_RESOLUTION;

/** How many times its ends' miss off the conic (in unit-circle coordinates) a chord must span for its cap to be read. */
const CHORD_PER_END_MISS = 8;

/**
 * A conic piece's cap, in unit-circle coordinates `q = M · (p − c)`, with
 * its bounding box in the loop's 2D frame.
 * @internal
 */
export interface ConicCap {
    cx: number; cy: number;
    /** Inverse of `[U V]` (2 × 2, row-major). */
    m00: number; m01: number; m10: number; m11: number;
    ax: number; ay: number; bx: number; by: number;
    /** Sign of the center's side of the chord (`cross(b − a, 0 − a)`). */
    centerSide: number;
    minX: number; maxX: number; minY: number; maxY: number;
}

/**
 * The 2D frame a loop was projected into: `to2D(p) = [(p − o)·u, (p − o)·v]`
 * with `u`, `v` orthonormal and `n` the plane's normal.
 * @internal
 */
export interface LoopFrame2D {
    readonly to2D: (p: Vector3) => Point2D;
    readonly u: Vector3;
    readonly v: Vector3;
    readonly n: Vector3;
}

/**
 * The caps of the conic chords of a projected loop. `poly[i]` is the loop's
 * i-th boundary point; the chord `poly[i − 1] → poly[i]` (cyclically) belongs
 * to the curve `curveOf(i)` and is one of `piecesOf(i)` chords that curve was
 * cut into. A chord whose curve is not an arc or ellipse, spans too much of a
 * turn, or lies off the plane, gets no cap (its chord stands).
 * @internal
 */
export function conicCaps(
    poly: readonly Point2D[],
    curveOf: (i: number) => EdgeCurve | null | undefined,
    piecesOf: (i: number) => number,
    frame: LoopFrame2D,
): ConicCap[] {
    const { u, v, n } = frame;
    const caps: ConicCap[] = [];
    for (let i = 0; i < poly.length; i++) {
        const c = curveOf(i);
        if (!c || (c.type !== 'arc' && c.type !== 'ellipse')) continue;
        // Each piece must span under half a turn for its cap to be the side of the chord away from the center;
        // the tessellator steps evenly, so a quarter turn per piece leaves room.
        if (Math.abs(c.sweepAngle) / piecesOf(i) > Math.PI / 2) continue;
        const U = c.type === 'arc' ? c.refAxis.clone().multiplyScalar(c.radius) : c.axisU;
        const V = c.type === 'arc'
            ? c.normal.clone().cross(c.refAxis).multiplyScalar(c.radius)
            : c.axisV;
        const cn = U.clone().cross(V);
        const cnLen = cn.length();
        if (!(cnLen > 0) || cn.cross(n).length() > PARALLEL_SIN * cnLen) continue;
        const [cx, cy] = frame.to2D(c.center);
        const u0 = U.dot(u), u1 = U.dot(v), v0 = V.dot(u), v1 = V.dot(v);
        const det = u0 * v1 - v0 * u1;
        if (det === 0) continue;
        const m00 = v1 / det, m01 = -v0 / det, m10 = -u1 / det, m11 = u0 / det;
        const toUnit = (x: number, y: number): [number, number] => {
            const dx = x - cx, dy = y - cy;
            return [m00 * dx + m01 * dy, m10 * dx + m11 * dy];
        };
        const pa = poly[(i - 1 + poly.length) % poly.length], pb = poly[i];
        const [ax, ay] = toUnit(pa[0], pa[1]);
        const [bx, by] = toUnit(pb[0], pb[1]);
        // Ends read off the conic by more than a fraction of the chord between
        // them do not say which side of it the piece runs: a box corner on a
        // cylinder ruling, met by a face 1.5e-7 rad off the axis, is an
        // ellipse 1.3e7 across whose piece turns 1.7e-7 while its end vertex
        // stands 4e-7 off it (fuzz hunt d51db0e2ea, run 73). The cap was read
        // on the center's side, a strip half the cylinder wide. Its sag is
        // under the ends' miss, so its chord stands.
        const miss = Math.abs(hypot2(ax, ay) - 1) + Math.abs(hypot2(bx, by) - 1);
        if (!(hypot2(bx - ax, by - ay) > CHORD_PER_END_MISS * miss)) continue;
        const centerSide = Math.sign((bx - ax) * -ay - (by - ay) * -ax);
        if (centerSide === 0) continue;
        // The cap lies within the box of the chord's ends and the arc's midpoint, padded by the sag.
        const ml = hypot2(ax + bx, ay + by);
        if (!(ml > 0)) continue;
        const mux = (ax + bx) / ml, muy = (ay + by) / ml;
        const mx = cx + u0 * mux + v0 * muy, my = cy + u1 * mux + v1 * muy;
        const sag = hypot2(mx - (pa[0] + pb[0]) / 2, my - (pa[1] + pb[1]) / 2);
        caps.push({
            cx, cy, m00, m01, m10, m11, ax, ay, bx, by, centerSide,
            minX: Math.min(pa[0], pb[0], mx) - sag, maxX: Math.max(pa[0], pb[0], mx) + sag,
            minY: Math.min(pa[1], pb[1], my) - sag, maxY: Math.max(pa[1], pb[1], my) + sag,
        });
    }
    return caps;
}

/**
 * Whether `(px, py)` lies in an odd number of `caps`: XOR it with the chord
 * polygon's answer to read the loop's conics exactly.
 * @internal
 */
export function inOddCaps(px: number, py: number, caps: readonly ConicCap[]): boolean {
    let odd = false;
    // Indexed: the containment of every imprint sample reads this, and the
    // array iterator's result objects were a sixth of 00060833's garbage.
    for (let i = 0; i < caps.length; i++) {
        const cap = caps[i];
        if (px < cap.minX || px > cap.maxX || py < cap.minY || py > cap.maxY) continue;
        const dx = px - cap.cx, dy = py - cap.cy;
        const qx = cap.m00 * dx + cap.m01 * dy, qy = cap.m10 * dx + cap.m11 * dy;
        if (qx * qx + qy * qy >= 1) continue;
        const side = (cap.bx - cap.ax) * (qy - cap.ay) - (cap.by - cap.ay) * (qx - cap.ax);
        if (side * cap.centerSide < 0) odd = !odd;
    }
    return odd;
}

/**
 * A loop's chord polygon in a 2D frame, with its box and conic caps.
 * @internal
 */
export interface ProjectedLoop {
    poly: Point2D[];
    box: Box2D;
    caps: ConicCap[];
}

/**
 * Projects a densified loop into `frame`: `samples[k]` runs along edge `k`
 * (curve `curves[k]`) from its start to its end. Each edge's first sample is
 * the previous edge's last, so it is kept once; a closing point within
 * `sqrt(closeSq)` of the first is dropped. `null` below three points.
 * @internal
 */
export function projectLoop(
    samples: readonly (readonly Vector3[])[],
    curves: readonly (EdgeCurve | null | undefined)[],
    frame: LoopFrame2D,
    closeSq: number,
): ProjectedLoop | null {
    const poly: Point2D[] = [];
    // The edge whose chord ends at each point (the chord into point 0 closes the loop).
    const owner: number[] = [];
    samples.forEach((seq, k) => {
        for (let j = poly.length === 0 ? 0 : 1; j < seq.length; j++) { poly.push(frame.to2D(seq[j])); owner.push(k); }
    });
    if (poly.length > 1) {
        const [fx, fy] = poly[0], [lx, ly] = poly[poly.length - 1];
        const closes = (fx - lx) ** 2 + (fy - ly) ** 2 < closeSq;
        if (closes) { poly.pop(); owner.pop(); }
        owner[0] = closes ? samples.length - 1 : -1;
    }
    if (poly.length < 3) return null;
    const count = new Map<number, number>();
    for (const k of owner) count.set(k, (count.get(k) ?? 0) + 1);
    const caps = conicCaps(poly, (i) => curves[owner[i]], (i) => count.get(owner[i]) ?? 1, frame);
    return { poly, box: bounds2D(poly), caps };
}

/**
 * Whether `(px, py)` is inside `loop`, its conics read exactly.
 * @internal
 */
export function inProjectedLoop(px: number, py: number, loop: ProjectedLoop): boolean {
    return pointInBoundedLoop2D(px, py, loop.poly, loop.box) !== inOddCaps(px, py, loop.caps);
}
