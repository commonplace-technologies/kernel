/**
 * Two faces crossing along the edge one of them ends on (a push's side wall
 * raised along the edge two patches of a thread's side share; ABC 0007
 * 00071608). Every step of the march lies on that face's bound and strays
 * past it by rounding. Read as leaving the face there, a step that left the
 * other face took a point behind it for its end, and the crossing was
 * traced past its end and back over itself (`heldOnBound`).
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { Vector3 } from './linear';
import { faceFaceCurvesNow } from './FaceFaceIntersection';

const AXIS = new Vector3(1, 2, 3).normalize();
/** The profile both faces hold: y = x² / 4 at z = 0, about `AXIS` by `turn`. */
const at = (x: number, turn: number) => new Vector3(x, x * x / 4, 0).applyAxisAngle(AXIS, turn);

/** The profile over `xs`, carried along `way` from `zs[0]` to `zs[1]`, as one bicubic patch. */
function carried(xs: readonly [number, number], zs: readonly [number, number], way: Vector3, turn: number): Face {
    const [a, b] = xs, controls: Vector3[] = [];
    // The cubic Bézier controls of x and x² over [a, b].
    const x = [a, (2 * a + b) / 3, (a + 2 * b) / 3, b], x2 = [a * a, a * (a + 2 * b) / 3, b * (2 * a + b) / 3, b * b];
    for (let u = 0; u < 4; u++) for (let v = 0; v < 4; v++) {
        controls.push(new Vector3(x[u], x2[u] / 4, 0).addScaledVector(way, zs[0] + (zs[1] - zs[0]) * v / 3).applyAxisAngle(AXIS, turn));
    }
    const face = new HalfEdgeMesh().makeRationalBezierBicubicPatchFace(controls, controls.map(() => 1));
    if (!face) throw new Error('no face');
    return face;
}

describe('a march along a bound', () => {
    it.each(Array.from({ length: 24 }, (_, k) => 0.1 + 0.25 * k))('ends where the other face does, turned %f', (turn) => {
        const side = carried([-1, 1], [0, 1], new Vector3(0, 0.2, 1), turn);
        const wall = carried([-0.63, 0.71], [-0.5, 0.4], new Vector3(0.1, 1, 0.3), turn);
        const r = faceFaceCurvesNow(side, wall);
        if (r.kind !== 'intersection') throw new Error(r.kind);
        expect(r.curves).toHaveLength(1);
        const [c] = r.curves, pts = Array.from({ length: 65 }, (_, k) => c.point(k / 64));
        const length = pts.slice(1).reduce((s, p, k) => s + p.distanceTo(pts[k]), 0);
        const want = Array.from({ length: 65 }, (_, k) => at(-0.63 + 1.34 * k / 64, turn)).reduce((s, p, k, all) => (k ? s + p.distanceTo(all[k - 1]) : 0), 0);
        expect(length).toBeCloseTo(want, 3);
        for (const x of [-0.63, 0.71]) expect(Math.min(pts[0].distanceTo(at(x, turn)), pts[64].distanceTo(at(x, turn)))).toBeLessThan(1e-7);
    });
});
