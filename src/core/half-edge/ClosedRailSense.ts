/**
 * Which way round do two CLOSED rails run, relative to each other?
 *
 * A ruled wall between two closed rails (a cylinder or frustum raised
 * from a circle: both rails are self-loops) has one seam ruling, the
 * pillar, and nothing else in its topology says which point of rail B a
 * point of rail A is ruled to: a self-loop's two half-edges have the same
 * origin and destination. Only two pairings keep the seam: the rails run
 * round the SAME way (the rulings never cross: a cylinder, a cone, a
 * hyperboloid), or opposite ways (every ruling crosses the others: no
 * wall anyone built).
 *
 * The pairing used to be chosen by ruling length (the shorter chord at
 * `u = 0.25`, or the smaller total). That is the same-way pairing only
 * while the wall is twisted less than a quarter turn: turn a cylinder's
 * top cap 100° and the shorter chords are the crossed ones. The sense of
 * rotation does not depend on the twist, so it is asked first; the length
 * rule is kept for rails whose planes are near perpendicular, where "the
 * same way round" stops meaning anything.
 */
import { Vector3 } from '../math/linear';

import type { EdgeCurve } from './EdgeCurve';
import { ellipseNormal } from '../math/EllipseMath';

/**
 * `|cos|` of the angle between two rails' rotation axes below which their
 * relative sense is not read (the planes are within ~6° of perpendicular).
 */
const MIN_SENSE_COS = 0.1;

/**
 * The unit axis a conic rail turns about as its own parameter grows: the
 * arc's normal, or an ellipse's derived normal `U × V / |U × V|` (ADR-107:
 * `θ` turns from `U` toward `V`, as an arc's angle turns from `refAxis`
 * toward `normal × refAxis`), times the sweep's sign. `null` for any
 * other kind, or a collapsed ellipse.
 */
function conicTurnAxis(c: EdgeCurve): Vector3 | null {
    const sign = c.type === 'arc' || c.type === 'ellipse' ? (Math.sign(c.sweepAngle) || 1) : 0;
    if (c.type === 'arc') return c.normal.clone().multiplyScalar(sign);
    if (c.type === 'ellipse') return ellipseNormal(c)?.multiplyScalar(sign) ?? null;
    return null;
}

/**
 * Do two closed conic rails (arcs or ellipses, ADR-107), each walked in
 * its own parameter `t = 0 → 1`, run round the same way? `null` when
 * either is not a conic or their planes are near perpendicular.
 * @internal
 */
export function closedArcRailsSameSense(a: EdgeCurve, b: EdgeCurve): boolean | null {
    const na = conicTurnAxis(a);
    const nb = conicTurnAxis(b);
    if (!na || !nb) return null;
    const cos = na.dot(nb);
    if (!(Math.abs(cos) >= MIN_SENSE_COS)) return null;
    return cos > 0;
}

/** Twice the vector area of a closed polyline (the last point may repeat the first). */
function ringVectorArea(ring: readonly Vector3[]): Vector3 {
    const c = new Vector3();
    for (const p of ring) c.add(p);
    c.divideScalar(ring.length);
    const area = new Vector3();
    const u = new Vector3();
    const w = new Vector3();
    for (let i = 0; i < ring.length; i++) {
        u.subVectors(ring[i], c);
        w.subVectors(ring[(i + 1) % ring.length], c);
        area.add(u.cross(w));
    }
    return area;
}

/**
 * {@link closedArcRailsSameSense} for two sampled closed rails, each in
 * its own sample order. `null` when a ring encloses no area or the planes
 * are near perpendicular.
 * @internal
 */
export function closedRingsSameSense(a: readonly Vector3[], b: readonly Vector3[]): boolean | null {
    if (a.length < 3 || b.length < 3) return null;
    const na = ringVectorArea(a);
    const nb = ringVectorArea(b);
    const scale = na.length() * nb.length();
    if (!(scale > 0)) return null;
    const cos = na.dot(nb) / scale;
    if (!(Math.abs(cos) >= MIN_SENSE_COS)) return null;
    return cos > 0;
}
