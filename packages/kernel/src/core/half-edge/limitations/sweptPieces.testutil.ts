/**
 * ADR-026 §G slice 4 — a frustum (radius 5 at the foot, 3 at the top, 8
 * tall) with a void or boss through its top rim that is not convex, for
 * the regressions that sweep it as convex pieces. Each shape is built from
 * boxes by exact Booleans; `swept` pushes its wall past the outline and
 * compares the result with the same shape built on the offset frustum.
 */
import { expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { computeSignedVolume, validateMesh } from '../MeshValidator';
import type { Face, HalfEdgeMesh } from '../HalfEdgeMesh';
import { monogonHost, localBox } from '../../bsp/TrimmedRailRefit.testutil';
import { sweepTrimmedRailFace } from '../../bsp/TrimmedRailSweep';
import { meshDifference, meshUnion } from '../../bsp/MeshBoolean';
import { emptyRefitReport } from '../../bsp/RefitReportStart';
import { planOffset } from '../OffsetPlan';

const R = 5, H = 8;
const boolean = () => ({ refitCurvedFaces: true, refitReport: emptyRefitReport(), exactFirst: true });
const frustum = (d: number) => {
    // The offset of a cone moves its radius by d / cos of its slope.
    const k = d * Math.sqrt(1 + (2 / 8) ** 2);
    return monogonHost('frustum', { radius: R + k, height: H, taper: (3 + k) / (R + k) }).mesh;
};
const box = (min: [number, number, number], max: [number, number, number]) =>
    localBox(monogonHost('frame', { radius: R, height: H }), new Vector3(...min), new Vector3(...max));
const apply = (op: typeof meshDifference, solid: HalfEdgeMesh, boxes: HalfEdgeMesh[]) => boxes.reduce((m, b) => {
    const r = op(m, b, boolean());
    if (!r.ok) throw new Error(r.detail);
    return r.mesh;
}, solid);

/**
 * A shape on the frustum offset by `d` (0: the part as drawn).
 * @internal
 */
export type SweptShape = (d: number) => HalfEdgeMesh;

/**
 * An L: two boxes, one inner corner, two convex pieces.
 * @internal
 */
export const lNotch: SweptShape = (d) => apply(meshDifference, frustum(d), [box([-1.5, 3, 6.5], [1.5, 20, 9]), box([-1.5, 3, 5], [0, 20, 9])]);
/**
 * @internal
 */
export const lBoss: SweptShape = (d) => apply(meshUnion, frustum(d), [box([-1.5, 1.5, 6.5], [1.5, 7, 10]), box([-1.5, 1.5, 5], [0, 7, 10])]);
/**
 * Stepped: a third box makes a second inner corner, so four convex pieces.
 * @internal
 */
export const steppedNotch: SweptShape = (d) => apply(meshDifference, lNotch(d), [box([-1.5, 3, 3.5], [-0.75, 20, 9])]);
/**
 * @internal
 */
export const steppedBoss: SweptShape = (d) => apply(meshUnion, lBoss(d), [box([-1.5, 1.5, 3.5], [-0.75, 7, 10])]);
/**
 * One plane at two inner corners: a notch shaped as an upside-down T (a
 * narrow slot rising from a wide one) or a U (two slots rising from a wide
 * one), and a boss with a narrow leg (a T) or two legs (a U) under a wide
 * top; no piece leaves out the plane at one corner only.
 * @internal
 */
export const tNotch: SweptShape = (d) => apply(meshDifference, frustum(d), [box([-1.5, 3, 5], [1.5, 20, 6]), box([-0.5, 3, 5], [0.5, 20, 9])]);
/**
 * @internal
 */
export const uNotch: SweptShape = (d) => apply(meshDifference, frustum(d), [box([-1.5, 3, 5], [1.5, 20, 6]), box([-1.5, 3, 5], [-0.5, 20, 9]), box([0.5, 3, 5], [1.5, 20, 9])]);
/**
 * @internal
 */
export const tBoss: SweptShape = (d) => apply(meshUnion, frustum(d), [box([-1.5, 1.5, 6.5], [1.5, 7, 10]), box([-0.5, 1.5, 5], [0.5, 7, 10])]);
/**
 * @internal
 */
export const uBoss: SweptShape = (d) => apply(meshUnion, frustum(d), [box([-1.5, 1.5, 6.5], [1.5, 7, 10]), box([-1.5, 1.5, 5], [-0.5, 7, 10]), box([0.5, 1.5, 5], [1.5, 7, 10])]);

const drawn = new Map<SweptShape, HalfEdgeMesh>();

/**
 * Push the wall of `make(0)` by `d` past its outline: the plan is the
 * sweep, the result valid, and its volume that of `make(d)`. The part as
 * drawn is built once per shape (the sweep reads it, never changes it).
 * @internal
 */
export function expectSwept(make: SweptShape, d: number): void {
    if (!drawn.has(make)) drawn.set(make, make(0));
    const mesh = drawn.get(make)!;
    const wall: Face = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail')!;
    expect(planOffset(mesh, wall, d).kind).toBe('rail-sweep');
    const r = sweepTrimmedRailFace(mesh, wall, d);
    if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    const want = computeSignedVolume(make(d));
    expect(Math.abs(computeSignedVolume(r.mesh) - want)).toBeLessThan(1e-6 * want);
}
