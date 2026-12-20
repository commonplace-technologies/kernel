/**
 * The maps between a sweep's rings: {@link stationMap} (ring `j` to ring
 * `k`), {@link sweepConsistent} (every ring is its placed copy of ring 0)
 * and {@link curveImage} (a profile curve carried by an affine map).
 *
 * Out of `SweepReconcile.ts` and `SweepExact.ts` (which re-export them) so
 * the recorder, the reconcile and the exact refit share them without
 * importing each other (plan 132 W1: no runtime import cycles in the
 * kernel package).
 */
import { Vector3, type Matrix4 } from '../math/linear';
import { invertMatrix4 } from '../math/PinnedThreeMath';
import { conicImage } from './ConicCarry';
import { isConicCurve, type ProfileCurve } from './RevolvePatch';
import type { SweepRecord } from './SweepRecord';

/**
 * The map taking ring `j` to ring `k`.
 * @internal
 */
export function stationMap(rec: SweepRecord, k: number, j: number): Matrix4 {
    return rec.placements[k].clone().multiply(invertMatrix4(rec.placements[j].clone()));
}

/**
 * Every ring is its placed copy of ring 0, within `tol`.
 * @internal
 */
export function sweepConsistent(rec: SweepRecord, pos: readonly (readonly Vector3[])[], tol: number): boolean {
    const p = new Vector3();
    for (let k = 1; k < pos.length; k++) {
        const m = stationMap(rec, k, 0);
        for (let i = 0; i < pos[k].length; i++) {
            if (p.copy(pos[0][i]).applyMatrix4(m).distanceTo(pos[k][i]) > tol) return false;
        }
    }
    return true;
}

/**
 * A profile curve's image under an affine map (`null` if it flattens).
 * @internal
 */
export function curveImage(c: ProfileCurve, m: Matrix4): ProfileCurve | null {
    if (isConicCurve(c)) return conicImage(c, m);
    const controls = c.controls.map((p) => p.clone().applyMatrix4(m)) as [Vector3, Vector3, Vector3, Vector3];
    return { ...c, controls } as ProfileCurve;
}
