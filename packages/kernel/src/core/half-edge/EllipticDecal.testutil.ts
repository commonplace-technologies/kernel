/**
 * Fixtures for decals on ELLIPTIC walls (ADR-107 slice 6): an elliptic
 * cylinder or frustum is a right one carried through an uneven scale
 * across its axis (the gizmo's own carry), so its two rails are ellipse
 * edges with the same angles. Such a wall is a general cylinder or cone:
 * developable, with no closed form, so it develops by quadrature
 * (`TorsalDevelopment`). The independent measures are the torsal ones
 * (`TorsalDecal.testutil`), which read the 3D surface only.
 * @internal
 */
import { Matrix4, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { carryGeometryWithVertices } from './CarryTransform';
import { buildMonogonSolid, perpendicular } from './DevelopedArcTrim.testutil';
import type { TorsalHost } from './TorsalDecal.testutil';

/**
 * The map `I + (k − 1)·d dᵀ` about `center`: a stretch by `k` along the
 * unit direction `d`, nothing across it.
 * @internal
 */
export function stretchAbout(center: Vector3, dir: Vector3, k: number): Matrix4 {
    const d = dir.clone().normalize();
    const s = k - 1;
    const L = new Matrix4().set(
        1 + s * d.x * d.x, s * d.x * d.y, s * d.x * d.z, 0,
        s * d.y * d.x, 1 + s * d.y * d.y, s * d.y * d.z, 0,
        s * d.z * d.x, s * d.z * d.y, 1 + s * d.z * d.z, 0,
        0, 0, 0, 1,
    );
    return new Matrix4().makeTranslation(center.x, center.y, center.z)
        .multiply(L)
        .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
}

/**
 * Apply `matrix` to every vertex of `mesh` and carry its curves, as the
 * gizmo's Scale and an instance placement do.
 * @internal
 */
export function transformWhole(mesh: HalfEdgeMesh, matrix: Matrix4): ReturnType<typeof carryGeometryWithVertices> {
    for (const v of mesh.vertices.values()) v.position.applyMatrix4(matrix);
    return carryGeometryWithVertices(mesh, new Set(mesh.vertices.keys()), matrix);
}

/**
 * One frame of the elliptic fixtures.
 * @internal
 */
export interface EllipticFrame {
    name: string;
    center: Vector3;
    axis: Vector3;
    R: number;
    H: number;
    /** Top radius over base radius (1: a cylinder). */
    taper: number;
    /** Angle of the stretch direction from `perpendicular(axis)`, about the axis. */
    stretchAngle: number;
    /** Stretch factor across the axis. */
    k: number;
    /** A decal radius that fits. */
    r: number;
}

/** @internal */
export const ELLIPTIC_FRAMES: EllipticFrame[] = [
    { name: 'elliptic cylinder, Z up at the origin', center: new Vector3(), axis: new Vector3(0, 0, 1), R: 5, H: 8, taper: 1, stretchAngle: 0, k: 1.6, r: 1.2 },
    {
        name: 'elliptic frustum, skew-rotated off-origin',
        center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79).normalize(),
        R: 5, H: 8, taper: 0.6, stretchAngle: 0.7, k: 0.7, r: 0.9,
    },
    {
        name: 'elliptic cylinder, building scale tilted off-origin',
        center: new Vector3(250, -130, 12), axis: new Vector3(-0.4, 0.3, 0.86).normalize(),
        R: 20, H: 40, taper: 1, stretchAngle: 1.1, k: 1.45, r: 5,
    },
];

/**
 * The stretch direction of a frame (perpendicular to its axis).
 * @internal
 */
export function stretchDirection(f: EllipticFrame): Vector3 {
    const e1 = perpendicular(f.axis);
    const e2 = f.axis.clone().normalize().cross(e1);
    return e1.multiplyScalar(Math.cos(f.stretchAngle)).addScaledVector(e2, Math.sin(f.stretchAngle));
}

/**
 * A right cylinder or frustum of the frame, before any stretch.
 * @internal
 */
export function rightSolid(f: EllipticFrame): { mesh: HalfEdgeMesh; wall: Face } {
    return buildMonogonSolid({ center: f.center, axis: f.axis, radius: f.R, height: f.H, scale: f.taper });
}

/**
 * The frame's elliptic solid, as a {@link TorsalHost} (center `(0.3, 0.5)`).
 * @internal
 */
export function ellipticHost(f: EllipticFrame): TorsalHost {
    const { mesh, wall } = rightSolid(f);
    const report = transformWhole(mesh, stretchAbout(f.center, stretchDirection(f), f.k));
    if (report.stretched !== 0) throw new Error('ellipticHost: the stretch was not carried');
    return { name: f.name, mesh, wall, center: [0.3, 0.5], r: f.r, scale: Math.max(f.R, f.H), solid: true };
}
