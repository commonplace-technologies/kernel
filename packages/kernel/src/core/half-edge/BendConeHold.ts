/**
 * ADR-100 D5 / ADR-124 plan step 1, for cones: a flat face whose curve
 * borders a right circular cone may change plane in a kept-flat re-solve.
 * The cone holds. A corner on it slides along its ruling, the line through
 * the apex, and the face's curve becomes the section of the cone by the
 * face's new plane: an ellipse, written by `planeSectionEllipse` (the
 * projective image of the rim circle). A plane section of a cone is not on
 * the circle's parameter, so the wall cannot stay a `ruled` face between
 * that ellipse and its other rim with its rulings through the apex.
 * Instead it is held as the cone it is: a `trimmed-rail` cut of its own
 * circular rails (the form a Boolean cut through a cone leaves), so
 * `circularRailPair` still reads it as a circular cone (ADR-134 D2) for export, the paper certificate and the flat pattern.
 *
 * Pure: reads the mesh, writes nothing.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { ArcCurve, EdgeCurve } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import type { PlaneRate } from './PlaneResolve';
import { railPairOfFace } from './RailPairOfFace';
import { circularRailPair, type CircularRailPair } from '../math/RailPairCircular';
import { planeSectionEllipse } from '../math/PlaneRailSection';
import { normalizeConic, pointToEllipseAngle } from '../math/EllipseMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { TINY } from '../math/tolerances/basis';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/** A rim may not come within this fraction of the wall's length of its other rim or the apex. */
const COLLAPSED = TOLERANCES.planeResolveCollapse;
/** Points taken along the new rim for the plane fit and the area, ends excluded. */
const INTERIOR_POINTS = 7;
/** Rulings sampled to size the held surface's extent (only its extent: the rim is exact). */
const EXTENT_SAMPLES = 64;
const TWO_PI = 2 * Math.PI;
/** The held surface reaches this fraction of the rim's span past it, along the rulings. */
const HOST_PAD = 0.01;
/** Two corner angles this close (radians) are one: the rim closes round the cone. */
const SAME_ANGLE = TOLERANCES.planeResolveAgreement;

/**
 * A right circular cone wall: the frame `circularRailPair` reads off its
 * rails, its apex, and the rail pair (by value, as the face's loop walks
 * rail A).
 * @internal
 */
export interface ConeWall {
    frame: CircularRailPair;
    apex: Vector3;
    rails: { railA: ArcCurve; railB: ArcCurve };
}

/**
 * The wall as a right circular cone between two circles, or `null`.
 * @internal
 */
export function coneOf(wall: Face): ConeWall | null {
    if (wall.surface.kind !== 'ruled' || wall.innerLoops.length > 0) return null;
    const pair = railPairOfFace(wall);
    if (!pair || pair.rails.railA.type !== 'arc' || pair.rails.railB.type !== 'arc') return null;
    const m = circularRailPair(pair.rails);
    if (!m || !(Math.abs(m.rA - m.rB) > COLLAPSED * Math.max(m.rA, m.rB))) return null;
    const dz = m.zB - m.zA;
    if (!(Math.abs(dz) > 0)) return null;
    const z = m.zA - (m.rA * dz) / (m.rB - m.rA);
    const apex = new Vector3(m.ox + m.nx * z, m.oy + m.ny * z, m.oz + m.nz * z);
    return { frame: m, apex, rails: { railA: pair.rails.railA, railB: pair.rails.railB } };
}

/**
 * The ruling through `v` on a cone wall, as two planes through it that
 * hold (rate 0).
 * @internal
 */
export function coneRulingPlanes(cone: ConeWall, v: Vertex): PlaneRate[] | null {
    const d = v.position.clone().sub(cone.apex);
    if (!(d.lengthSq() > 0)) return null;
    const axis = new Vector3(cone.frame.nx, cone.frame.ny, cone.frame.nz);
    const across = new Vector3().crossVectors(d, axis);
    if (!(across.lengthSq() > 0)) return null;
    across.normalize();
    return [{ normal: across, rate: 0 }, { normal: new Vector3().crossVectors(d, across).normalize(), rate: 0 }];
}

/** The least of `a + b cos θ + c sin θ` over `θ` between `t0` and `t1`. */
function trigMin(a: number, b: number, c: number, t0: number, t1: number): number {
    const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    const f = (t: number): number => a + b * libm.cos(t) + c * libm.sin(t);
    let min = Math.min(f(lo), f(hi));
    const low = libm.atan2(c, b) + Math.PI;
    for (let k = Math.ceil((lo - low) / TWO_PI); low + TWO_PI * k <= hi; k++) min = Math.min(min, f(low + TWO_PI * k));
    return min;
}

/**
 * The cone's curve re-cut on the plane `n · x = c`: the new rim from
 * `he`'s start corner to its end corner where `at` puts them (each must be
 * on its ruling and in the plane, within `tol`), the wall held as a cut of
 * its circular rails, and points inside the new rim. `null` when the plane
 * would reach the wall's other rim or the apex, run along a ruling, or cut
 * the cone in a curve that is not an ellipse.
 * @internal
 */
export function recutCone(
    mesh: HalfEdgeMesh,
    he: HalfEdge,
    cone: ConeWall,
    plane: { n: Vector3; c: number },
    at: (v: Vertex) => Vector3,
    tol: number,
): { curve: EdgeCurve; wall: { faceId: string; surface: FaceSurface }; interior: Vector3[] } | null {
    const wall = he.twin?.face;
    if (!wall) return null;
    const { frame: m, apex, rails } = cone;
    const axis = new Vector3(m.nx, m.ny, m.nz);
    const e = new Vector3(m.ex, m.ey, m.ez), f = new Vector3(m.fx, m.fy, m.fz);
    const o = new Vector3(m.ox, m.oy, m.oz);
    const { n, c } = plane;
    // Ruling θ: A(θ) + v·(B(θ) − A(θ)), v = 0 on rail A, 1 on rail B. The
    // plane meets it at v = N(θ) / D(θ), both affine in cos θ, sin θ.
    const ne = n.dot(e), nf = n.dot(f), na = n.dot(axis);
    const N = [c - n.dot(o) - m.zA * na, -m.rA * ne, -m.rA * nf];
    const D = [(m.zB - m.zA) * na, (m.rB - m.rA) * ne, (m.rB - m.rA) * nf];
    const t0 = m.a0, t1 = m.a0 + m.w;
    // Which rim `he` is: the one its corners are on.
    const vOf = (p: Vector3): number => {
        const w = p.clone().sub(o);
        return (w.dot(axis) - m.zA) / (m.zB - m.zA);
    };
    const own = Math.round(vOf(he.vertex.position));
    if (own !== 0 && own !== 1) return null;
    const other = 1 - own;
    const vApex = m.rA / (m.rA - m.rB);
    // D keeps one sign over the span (the plane runs along no ruling).
    const s = Math.sign(D[0] + D[1] * libm.cos((t0 + t1) / 2) + D[2] * libm.sin((t0 + t1) / 2));
    if (s === 0 || !(trigMin(s * D[0], s * D[1], s * D[2], t0, t1) > 0)) return null;
    const scale = Math.max(Math.abs(D[0]) + hypot2(D[1], D[2]), TINY);
    // The new rim stays on its side of the other rim, and short of the apex.
    const side = own - other;
    const gap = (target: number, sign: number): number =>
        trigMin(sign * s * (N[0] - target * D[0]), sign * s * (N[1] - target * D[1]), sign * s * (N[2] - target * D[2]), t0, t1);
    if (!(gap(other, side) > COLLAPSED * scale)) return null;
    // The apex beyond this rim: the new rim stays short of it.
    if (Math.sign(vApex - other) === side && !(gap(vApex, -side) > COLLAPSED * scale)) return null;
    // The section, an ellipse on the plane.
    const section = planeSectionEllipse(rails, n.clone().multiplyScalar(c), n);
    if (section.kind !== 'ellipse') return null;
    const full = { type: 'ellipse' as const, ...section.ellipse, startAngle: 0, sweepAngle: TWO_PI };
    // Each corner on its ruling and on the plane.
    const corners = [he.twin!.vertex, he.vertex];
    for (const v of corners) {
        const p = at(v);
        const ray = v.position.clone().sub(apex).normalize();
        const off = p.clone().sub(apex);
        if (off.addScaledVector(ray, -off.dot(ray)).length() > tol || Math.abs(n.dot(p) - c) > tol) return null;
    }
    // The arc of the ellipse from the start corner to the end corner, on
    // the side the old rim's middle goes to.
    const angle = (p: Vector3): number => pointToEllipseAngle(full, p);
    const start = angle(at(corners[0]));
    let end = angle(at(corners[1]));
    const mid = midOf(mesh, he);
    if (!mid) return null;
    const ray = mid.clone().sub(apex);
    const hit = apex.clone().addScaledVector(ray, (c - n.dot(apex)) / n.dot(ray));
    const middle = angle(hit);
    const ccw = (x: number): number => ((x - start) % TWO_PI + TWO_PI) % TWO_PI;
    if (Math.abs(ccw(end)) < SAME_ANGLE) end = start + TWO_PI;
    const sweep = ccw(middle) < ccw(end) ? ccw(end) || TWO_PI : ccw(end) - TWO_PI;
    const curve = normalizeConic({ ...full, startAngle: start, sweepAngle: sweep });
    const interior: Vector3[] = [];
    for (let k = 1; k <= INTERIOR_POINTS; k++) {
        const th = start + (sweep * k) / (INTERIOR_POINTS + 1);
        interior.push(section.ellipse.center.clone()
            .addScaledVector(section.ellipse.axisU, libm.cos(th)).addScaledVector(section.ellipse.axisV, libm.sin(th)));
    }
    // The held surface: the cone between two of its circles that hold the
    // whole wall (its rims may pass the old ones).
    let lo = 0, hi = 1;
    for (let k = 0; k <= EXTENT_SAMPLES; k++) {
        const th = t0 + ((t1 - t0) * k) / EXTENT_SAMPLES;
        const v = (N[0] + N[1] * libm.cos(th) + N[2] * libm.sin(th)) / (D[0] + D[1] * libm.cos(th) + D[2] * libm.sin(th));
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
    }
    const pad = HOST_PAD * (hi - lo);
    lo -= pad;
    hi += pad;
    // Never as far as the apex, where the circle is a point.
    if (vApex > 1) hi = Math.min(hi, (hi + vApex) / 2);
    if (vApex < 0) lo = Math.max(lo, (lo + vApex) / 2);
    const ringAt = (v: number): ArcCurve => {
        const k = 1 + v * (m.rB / m.rA - 1);
        return { ...rails.railA, center: apex.clone().addScaledVector(rails.railA.center.clone().sub(apex), k), radius: k * rails.railA.radius };
    };
    const surface: FaceSurface = {
        kind: 'trimmed-rail',
        rails: lo === 0 && hi === 1 ? { railA: { ...rails.railA }, railB: { ...rails.railB } } : { railA: ringAt(lo), railB: ringAt(hi) },
        sourceKind: 'ruled',
    };
    return { curve, wall: { faceId: wall.id, surface }, interior };
}

/** The point halfway along a curved half-edge. */
function midOf(mesh: HalfEdgeMesh, he: HalfEdge): Vector3 | null {
    return sampleHalfEdgeUniform(he, 3, mesh)[1] ?? null;
}
