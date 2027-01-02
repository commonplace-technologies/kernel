/**
 * Point-in-loop for a FLAT face's boundary loop with arcs and ellipses in
 * it, read off the curves themselves rather than off their chords.
 *
 * Rule 8d asks whether a hole lies inside the outer loop. A curved outer
 * loop is read through its dense boundary ({@link densifyLoop}), whose
 * chords cut inside each arc by up to the chord sag. A hole that comes
 * nearer the rim than that sag (a gear whose tooth tips run 15 µm inside a
 * 28 mm disc, ABC 00060961) tested "outside" although it is inside.
 *
 * The region a loop bounds is its chord polygon XOR the caps between its
 * chords and its conics ({@link conicCaps}).
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { SurfaceTrimUnresolved, type ArcCurve } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';
import { bounds2D, pointInBoundedLoop2D, type Point2D } from './PointInLoop2D';
import { FACE_PLANARITY, ZERO_LENGTH } from '../math/tolerances/halfEdge';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { conicCaps, inOddCaps } from './ConicCaps';
import { hypot2 } from '../math/hypot';

/**
 * A point-in-loop test for a flat loop in the plane through its boundary with
 * unit or non-unit `normal`, reading its arcs and ellipses exactly. `null`
 * when the loop has a surface trim that cannot be evaluated or fewer than
 * three boundary points (the caller keeps its own reading).
 * @internal
 */
export function conicLoopTest(edges: readonly HalfEdge[], normal: Vector3): ((p: Vector3) => boolean) | null {
    // The dense boundary, as densifyLoop makes it, with the edge each chord belongs to.
    const pts: Vector3[] = [];
    const owner: number[] = [];
    try {
        edges.forEach((h, k) => {
            if (h.curve && h.curve.type !== 'line') {
                const s = tessellateHalfEdge(h, OWN_SIZE_DEVIATION);
                for (let i = 1; i < s.length; i++) { pts.push(s[i]); owner.push(k); }
                if (s.length === 1) { pts.push(s[0]); owner.push(k); }
            } else {
                pts.push(h.vertex.position.clone()); owner.push(k);
            }
        });
    } catch (err) {
        if (err instanceof SurfaceTrimUnresolved) return null;
        throw err;
    }
    if (pts.length < 3) return null;
    const n = normal.clone();
    if (!(n.lengthSq() > 0)) return null;
    n.normalize();
    const origin = pts[0];
    const u = pts[1].clone().sub(origin);
    const uLen = u.length();
    // ADR-083: zero sentinel — guards the division, not a size test.
    if (uLen < ZERO_LENGTH) return null;
    u.divideScalar(uLen);
    const v = n.clone().cross(u);
    const rel = new Vector3();
    const to2D = (p: Vector3): Point2D => { rel.copy(p).sub(origin); return [rel.dot(u), rel.dot(v)]; };
    const poly = pts.map(to2D);
    const box = bounds2D(poly);

    const pieces = new Map<number, number>();
    for (const k of owner) pieces.set(k, (pieces.get(k) ?? 0) + 1);
    const caps = conicCaps(poly, (i) => edges[owner[i]].curve, (i) => pieces.get(owner[i])!, { to2D, u, v, n });

    return (p: Vector3) => {
        const [px, py] = to2D(p);
        return pointInBoundedLoop2D(px, py, poly, box) !== inOddCaps(px, py, caps);
    };
}

/**
 * Where a straight segment `p → q` crosses the conic piece of `curve` from
 * `a` to `b` (two points on it, less than half a turn apart), read off the
 * conic itself: rule 8e tests a curved edge through its chords, which run
 * inside the arc by up to the sag, so a straight edge passing between the
 * chord and the arc read as a crossing (a gear's tooth flank beside its
 * disc's rim). `undefined` when `curve` is not an arc or ellipse (the caller
 * keeps its chord reading); `null` when the segment does not cross the
 * piece. A segment that only touches the conic (a double root) does not cross it.
 * @internal
 */
function segmentCrossesConicPiece(
    curve: HalfEdge['curve'], a: Vector3, b: Vector3, p: Vector3, q: Vector3,
): Vector3 | null | undefined {
    if (!curve || (curve.type !== 'arc' && curve.type !== 'ellipse')) return undefined;
    const U = curve.type === 'arc' ? curve.refAxis.clone().multiplyScalar(curve.radius) : curve.axisU;
    const V = curve.type === 'arc' ? curve.normal.clone().cross(curve.refAxis).multiplyScalar(curve.radius) : curve.axisV;
    const uu = U.dot(U), vv = V.dot(V), uv = U.dot(V);
    const det = uu * vv - uv * uv;
    if (!(det > 0)) return undefined;
    const d = new Vector3();
    const toUnit = (x: Vector3): [number, number] => {
        d.copy(x).sub(curve.center);
        const du = d.dot(U), dv = d.dot(V);
        return [(du * vv - dv * uv) / det, (dv * uu - du * uv) / det];
    };
    const [ax, ay] = toUnit(a), [bx, by] = toUnit(b), [px, py] = toUnit(p), [qx, qy] = toUnit(q);
    const centerSide = (bx - ax) * -ay - (by - ay) * -ax;
    if (centerSide === 0) return undefined;
    // |p + t (q − p)|² = 1
    const ex = qx - px, ey = qy - py;
    const A = ex * ex + ey * ey, B = 2 * (px * ex + py * ey), C = px * px + py * py - 1;
    if (!(A > 0)) return null;
    const disc = B * B - 4 * A * C;
    if (!(disc > 0)) return null;
    const s = Math.sqrt(disc);
    for (const t of [(-B - s) / (2 * A), (-B + s) / (2 * A)]) {
        if (t < 0 || t > 1) continue;
        const x = px + t * ex, y = py + t * ey;
        // On the piece: on the chord's far side from the center (its ends included).
        const side = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
        if (side * centerSide <= 0) return p.clone().lerp(q, t);
    }
    return null;
}

/**
 * Rule 8e's crossing of a straight edge and an arc or ellipse, read off the
 * conic ({@link segmentCrossesConicPiece}) along the conic edge's dense
 * polyline: the crossing point, or `null` for none. `undefined` when the
 * pair is not one straight edge and one conic (the chord reading stands).
 * @internal
 */
export function conicCrossing(
    eA: HalfEdge, pa: readonly Vector3[], eB: HalfEdge, pb: readonly Vector3[],
): Vector3 | null | undefined {
    const straight = (e: HalfEdge) => !e.curve || e.curve.type === 'line';
    if (eA.curve?.type === 'arc' && eB.curve?.type === 'arc') return arcArcCrossing(eA.curve, pa, eB.curve, pb);
    const [conic, dense, line] = straight(eB) ? [eA, pa, pb] : straight(eA) ? [eB, pb, pa] : [null, null, null];
    if (!conic || !dense || !line || line.length !== 2 || straight(conic)) return undefined;
    const c = conic.curve;
    if (c.type !== 'arc' && c.type !== 'ellipse') return undefined;
    // As in conicLoopTest: each piece under half a turn, with room for uneven steps.
    if (dense.length < 2 || Math.abs(c.sweepAngle) / (dense.length - 1) > Math.PI / 2) return undefined;
    for (let i = 0; i + 1 < dense.length; i++) {
        const hit = segmentCrossesConicPiece(c, dense[i], dense[i + 1], line[0], line[1]);
        if (hit === undefined) return undefined;
        if (hit) return hit;
    }
    return null;
}

/** Whether `x`, a point on `curve`'s circle, lies on the piece `dense` traces (each step under a quarter turn). */
function onArcPiece(curve: ArcCurve, dense: readonly Vector3[], x: Vector3): boolean {
    const n = curve.normal;
    const side = (a: Vector3, b: Vector3, p: Vector3) => b.clone().sub(a).cross(p.clone().sub(a)).dot(n);
    for (let i = 0; i + 1 < dense.length; i++) {
        const centerSide = side(dense[i], dense[i + 1], curve.center);
        if (centerSide !== 0 && side(dense[i], dense[i + 1], x) * centerSide <= 0) return true;
    }
    return false;
}

/**
 * Rule 8e's crossing of two arcs in one plane, read off their circles: two
 * circles a few millionths apart (a coaxial cylinder's cap rim beside the
 * circle another cylinder imprinted on it) have chords that cross wherever
 * the sag is wider than the gap, though the circles never meet. The
 * crossing point, `null` for none (circles apart, nested, or touching at a
 * double root), `undefined` when the arcs are not in one plane, lie on one
 * circle, or are drawn in steps of a quarter turn or more (the chord
 * reading stands).
 * @internal
 */
export function arcArcCrossing(
    a: ArcCurve, pa: readonly Vector3[], b: ArcCurve, pb: readonly Vector3[],
): Vector3 | null | undefined {
    for (const [c, dense] of [[a, pa], [b, pb]] as const) {
        if (dense.length < 2 || Math.abs(c.sweepAngle) / (dense.length - 1) > Math.PI / 2) return undefined;
    }
    const size = Math.max(a.radius, b.radius);
    const offset = b.center.clone().sub(a.center);
    // One plane: parallel normals, and B's center in A's plane (both within the face's planarity band).
    if (a.normal.clone().cross(b.normal).length() > FACE_PLANARITY) return undefined;
    if (Math.abs(offset.dot(a.normal)) > FACE_PLANARITY * size) return undefined;
    const u = a.refAxis;
    const v = a.normal.clone().cross(u);
    const dx = offset.dot(u), dy = offset.dot(v);
    const d = hypot2(dx, dy);
    if (d <= RESOLUTION_REL * size && Math.abs(a.radius - b.radius) <= RESOLUTION_REL * size) return undefined; // one circle
    if (!(d > 0)) return null; // concentric, two radii: nested
    // Distance along the center line to the chord through both crossings, and half that chord.
    const along = (d * d + a.radius * a.radius - b.radius * b.radius) / (2 * d);
    const h2 = a.radius * a.radius - along * along;
    if (!(h2 > 0)) return null; // apart, nested, or touching (a double root does not cross)
    const h = Math.sqrt(h2);
    const ex = dx / d, ey = dy / d;
    for (const s of [-1, 1]) {
        const x2 = along * ex - s * h * ey, y2 = along * ey + s * h * ex;
        const x = a.center.clone().addScaledVector(u, x2).addScaledVector(v, y2);
        if (onArcPiece(a, pa, x) && onArcPiece(b, pb, x)) return x;
    }
    return null;
}
