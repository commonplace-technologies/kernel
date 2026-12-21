/**
 * The bounds of a curve piece the curve × curve solver subdivides
 * (`CurveIntersectionSolver.ts`): the box of its sample points and how far
 * they stray from its chord.
 * @internal
 */
import { Vector3 } from './linear';

/**
 * An axis-aligned box.
 * @internal
 */
export interface Box {
    min: Vector3;
    max: Vector3;
}

/**
 * The box of `points`, grown by `margin` on every side.
 * @internal
 */
export function boxOf(points: readonly Vector3[], margin: number): Box {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of points) {
        min.min(p);
        max.max(p);
    }
    min.subScalar(margin);
    max.addScalar(margin);
    return { min, max };
}

/**
 * The furthest any of `points` lies from the line through `p0`, `p1` (from `p0` when they coincide).
 * @internal
 */
export function maxDistanceFromChord(points: readonly Vector3[], p0: Vector3, p1: Vector3): number {
    const d = new Vector3().subVectors(p1, p0);
    const len2 = d.lengthSq();
    let worst = 0;
    const w = new Vector3();
    for (const p of points) {
        w.subVectors(p, p0);
        const dist2 = len2 > 0 ? w.lengthSq() - (w.dot(d) ** 2) / len2 : w.lengthSq();
        if (dist2 > worst) worst = dist2;
    }
    return Math.sqrt(Math.max(0, worst));
}
