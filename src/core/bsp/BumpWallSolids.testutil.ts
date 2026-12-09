/**
 * ADR-108 K4 — a solid cylinder carrying an Offset bump (a developed circle
 * raised or recessed off its wall, ADR-026 4c-7), in three frames, with a
 * slab cutter across the bump and the closed-form volume of what is left.
 * Ground truth is the host's own geometry (axis, radius), never the
 * kernel's development or normal maps (`DevelopedDiscBump.testutil`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { perpendicular } from '../half-edge/DevelopedArcTrim.testutil';
import {
    bump,
    cylinderDevelopedDistance,
    cylinderFoot,
    imprint,
    meridian,
    signedOffset,
    type Host,
} from '../half-edge/DevelopedDiscBump.testutil';
import { TILT_AXIS, TILT_CENTER, cylinderWall, surfaceAt } from './TessellationGateway.hostPatch.testutil';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';

/** A bumped cylinder and what it is measured against.
 * @internal */
export interface BumpedCylinder {
    host: Host;
    mesh: HalfEdgeMesh;
    cap: Face;
    wall: Face;
    /** The disc's center on the wall, and its radius and offset. */
    center: Vector3;
    r: number;
    d: number;
    R: number;
    H: number;
    /** Height of the slab's lower face above the base, along the axis. */
    zc: number;
}

/** The three frames.
 * @internal */
export const BUMP_FRAMES: Array<{ name: string; R: number; H: number; center: Vector3; axis: Vector3; uv: [number, number]; r: number; d: number }> = [
    { name: 'axis-aligned', R: 5, H: 8, center: new Vector3(), axis: new Vector3(0, 0, 1), uv: [0.3, 0.45], r: 1.5, d: 1.2 },
    { name: 'rotated, off-origin', R: 5, H: 8, center: TILT_CENTER.clone(), axis: TILT_AXIS.clone(), uv: [0.3, 0.5], r: 1.5, d: 1.1 },
    {
        name: 'building scale, tilted, off-origin', R: 20, H: 40,
        center: new Vector3(310, -145, 62), axis: new Vector3(-2, 1, 0.5).normalize(), uv: [0.3, 0.5], r: 6, d: 4,
    },
];

/**
 * The cylinder of frame `k`, its disc raised by `sign · d`, and the slab
 * height `zc` (a third of the disc's radius above its center).
 * @internal
 */
export function bumpedCylinder(k: number, sign: 1 | -1): BumpedCylinder {
    const f = BUMP_FRAMES[k];
    const w = cylinderWall(f.name, f.R, f.H, f.center, f.axis);
    const host: Host = { ...w, center: f.center.clone(), axis: f.axis.clone().normalize(), rAt: () => f.R, slope: 0, outward: true };
    const center = surfaceAt(host.host, f.uv[0], f.uv[1]);
    const { disc } = imprint(host, f.uv, f.r);
    const d = sign * f.d;
    const { cap, wall } = bump(host.mesh, disc, d);
    const zc = meridian(host, center).h + f.r / 3;
    return { host, mesh: host.mesh, cap, wall, center, r: f.r, d, R: f.R, H: f.H, zc };
}

/** A box in the cylinder's own frame (`x, y` across the axis, `z` along it from the base center).
 * @internal */
export function localBox(c: BumpedCylinder, min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    const e1 = perpendicular(c.host.axis);
    const e2 = c.host.axis.clone().cross(e1);
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        v.position.copy(c.host.center.clone().addScaledVector(e1, p.x).addScaledVector(e2, p.y).addScaledVector(c.host.axis, p.z));
    }
    return mesh;
}

/** Everything at and above `zc`: the slab.
 * @internal */
export function slabAbove(c: BumpedCylinder): HalfEdgeMesh {
    const big = 3 * (c.R + Math.abs(c.d));
    return localBox(c, new Vector3(-big, -big, c.zc), new Vector3(big, big, c.H + big));
}

/** Everything below `zc`.
 * @internal */
export function slabBelow(c: BumpedCylinder): HalfEdgeMesh {
    const big = 3 * (c.R + Math.abs(c.d));
    return localBox(c, new Vector3(-big, -big, -big), new Vector3(big, big, c.zc));
}

/**
 * The volume of the bumped cylinder below `zc`, in closed form: the
 * cylinder `πR²·zc`, plus the bump's shell over the part of the disc below
 * `zc`. The shell between radius `R` and `R + d` over an area `A` of the
 * `R` cylinder holds `A·((R + d)² − R²) / (2R)`; the disc is a circle of
 * radius `r` in the unrolled wall, so `A` is that circle less the segment
 * above the line `δ = zc − h_c` from its center.
 * @internal
 */
export function volumeBelow(c: BumpedCylinder): number {
    const delta = c.zc - meridian(c.host, c.center).h;
    const r = c.r;
    const capAbove = r * r * Math.acos(delta / r) - delta * Math.sqrt(r * r - delta * delta);
    const A = Math.PI * r * r - capAbove;
    return Math.PI * c.R * c.R * c.zc + A * ((c.R + c.d) ** 2 - c.R * c.R) / (2 * c.R);
}

/** Developed distance from the disc's center to the foot of `p` on the wall.
 * @internal */
export function developedFromCenter(c: BumpedCylinder, p: Vector3): number {
    return cylinderDevelopedDistance(c.host, c.center, cylinderFoot(c.host, p));
}

export { signedOffset };
