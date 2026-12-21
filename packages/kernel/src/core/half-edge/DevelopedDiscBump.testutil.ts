/**
 * Shared fixtures and INDEPENDENT measures for the ADR-026 4c-7 disc-bump
 * tests (`DevelopedDiscBump.test.ts`, `TessellationGateway.discBump.test.ts`).
 *
 * Every measure here is closed-form in the host's own geometry — the axis,
 * the radius, the cone line — and never reads the kernel's development or
 * normal maps, so a wrong map cannot confirm itself. Callers must
 * `await loadHostPatchImpl()` first.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { perpendicular } from './DevelopedArcTrim.testutil';
import {
    cylinderWall,
    digonBand,
    frustumWall,
    TILT_AXIS,
    TILT_CENTER,
    type Wall,
} from '../bsp/TessellationGateway.hostPatch.testutil';
import type { DevelopedArcTrim } from './EdgeCurve';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';

/**
 * A wall plus the closed-form description of its host surface: a
 * cylinder or a cone frustum about `axis` through `center`. `rAt(h)` is
 * the host's radius at axial height `h` above `center`; `slope` is
 * `dR/dh`.
 * @internal
 */
export interface Host extends Wall {
    center: Vector3;
    axis: Vector3;
    rAt: (h: number) => number;
    slope: number;
    /** The host's front faces away from the axis (all fixtures do). */
    outward: true;
}

function withAxis(w: Wall, center: Vector3, axis: Vector3, rAt: (h: number) => number, slope: number): Host {
    return { ...w, center, axis: axis.clone().normalize(), rAt, slope, outward: true };
}

/** @internal */
export const HOSTS: Array<{ make: () => Host; center: [number, number]; r: number; d: number }> = [
    {
        make: () => withAxis(cylinderWall('monogon cylinder', 5, 8), new Vector3(), new Vector3(0, 0, 1), () => 5, 0),
        center: [0.3, 0.45], r: 1.5, d: 1.2,
    },
    {
        make: () => withAxis(digonBand(5, 8), new Vector3(), new Vector3(0, 0, 1), () => 5, 0),
        center: [0.5, 0.5], r: 1.8, d: 1,
    },
    {
        make: () => withAxis(frustumWall(5, 8, 0.6), new Vector3(), new Vector3(0, 0, 1), (h) => 5 + (3 - 5) * (h / 8), -2 / 8),
        center: [0.3, 0.5], r: 1.2, d: 0.9,
    },
    {
        make: () => withAxis(
            cylinderWall('monogon cylinder, rotated + off-origin', 5, 8, TILT_CENTER, TILT_AXIS),
            TILT_CENTER, TILT_AXIS, () => 5, 0,
        ),
        center: [0.3, 0.5], r: 1.5, d: 1.1,
    },
    {
        make: () => withAxis(
            cylinderWall('monogon cylinder, building scale', 20, 40, new Vector3(250, -130, 12)),
            new Vector3(250, -130, 12), new Vector3(0, 0, 1), () => 20, 0,
        ),
        center: [0.3, 0.5], r: 6, d: 4,
    },
];

/**
 * `(ρ, h)`: distance from the axis and height along it.
 * @internal
 */
export function meridian(host: Host, p: Vector3): { rho: number; h: number } {
    const q = p.clone().sub(host.center);
    const h = q.dot(host.axis);
    q.addScaledVector(host.axis, -h);
    return { rho: q.length(), h };
}

/**
 * Signed distance of `p` from the host surface along its outward normal
 * (the meridian-plane distance to the generatrix line).
 * @internal
 */
export function signedOffset(host: Host, p: Vector3): number {
    const { rho, h } = meridian(host, p);
    return (rho - host.rAt(h)) / Math.hypot(1, host.slope);
}

/**
 * The foot of `p` on the host surface along the host normal (meridian
 * plane), for a cylinder: the same angle and height at radius `R`.
 * @internal
 */
export function cylinderFoot(host: Host, p: Vector3): Vector3 {
    const q = p.clone().sub(host.center);
    const h = q.dot(host.axis);
    const radial = q.addScaledVector(host.axis, -h);
    return host.center.clone().addScaledVector(host.axis, h).add(radial.setLength(host.rAt(h)));
}

/**
 * Developed (arc-length) distance between two points ON a cylinder host,
 * by an independent unroll: `hypot(R·Δθ, Δh)`.
 * @internal
 */
export function cylinderDevelopedDistance(host: Host, p: Vector3, q: Vector3): number {
    const e1 = perpendicular(host.axis);
    const e2 = host.axis.clone().cross(e1);
    const ang = (x: Vector3) => {
        const d = x.clone().sub(host.center);
        return Math.atan2(d.dot(e2), d.dot(e1));
    };
    let dth = ang(q) - ang(p);
    dth -= 2 * Math.PI * Math.round(dth / (2 * Math.PI));
    return Math.hypot(host.rAt(0) * dth, meridian(host, q).h - meridian(host, p).h);
}

/**
 * Area enclosed by a closed ring lying on the COAXIAL cylinder of radius
 * `Rc`, by unrolling it to `(Rc·θ, h)` (θ unwrapped along the ring) and
 * taking the shoelace area — the area on that cylinder, exact up to the
 * ring's chord budget.
 * @internal
 */
export function unrolledRingArea(host: Host, ring: readonly Vector3[], Rc: number): number {
    const e1 = perpendicular(host.axis);
    const e2 = host.axis.clone().cross(e1);
    let prev: number | null = null;
    const pts = ring.map((x) => {
        const d = x.clone().sub(host.center);
        let th = Math.atan2(d.dot(e2), d.dot(e1));
        if (prev !== null) th += 2 * Math.PI * Math.round((prev - th) / (2 * Math.PI));
        prev = th;
        return [Rc * th, d.dot(host.axis)] as const;
    });
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i];
        const [x1, y1] = pts[(i + 1) % pts.length];
        s += x0 * y1 - x1 * y0;
    }
    return Math.abs(s) / 2;
}

/**
 * Imprint the case's decal and return its disc.
 * @internal
 */
export function imprint(host: Host, center: [number, number], r: number): { disc: Face; trim: DevelopedArcTrim } {
    const res = imprintDevelopedCircle(host.mesh, host.host, center, r);
    if (res.trim.uvCurve.type !== 'developed-arc') throw new Error('imprint: not a developed arc');
    return { disc: res.disc, trim: res.trim as DevelopedArcTrim };
}

/**
 * The faces a bump built: the cap (`out.topFace`) and the wall (the face
 * across the cap's rim).
 * @internal
 */
export function bump(mesh: HalfEdgeMesh, disc: Face, d: number): { cap: Face; wall: Face; capEdge: HalfEdge } {
    const out: { topFace?: Face } = {};
    mesh.extrudeFace(disc, d, out);
    const cap = out.topFace!;
    const capEdge = cap.outerLoop!;
    return { cap, wall: capEdge.twin!.face!, capEdge };
}
