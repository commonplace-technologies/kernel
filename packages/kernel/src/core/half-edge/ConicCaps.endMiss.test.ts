/**
 * A conic piece whose ends lie off it by more than the piece is long keeps
 * its chord: its ends do not say which side of the chord it bulges to.
 * Fuzz hunt d51db0e2ea (run 73): a box corner on a cylinder ruling, met by
 * a face 1.9e-7 rad off the cylinder's axis, gave an ellipse 1.3e7 across
 * whose piece turns 1.7e-7 while one end vertex stands 4e-7 off it. Its cap
 * was read on the center's side of the chord, a strip half the cylinder
 * wide, so the face read the point beside its edge as outside it.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { EllipseCurve } from './EdgeCurve';
import { conicCaps, inOddCaps, type LoopFrame2D } from './ConicCaps';
import type { Point2D } from './PointInLoop2D';

const ELLIPSE: EllipseCurve = {
    type: 'ellipse', center: new Vector3(1.5, 5285472.350568072, 3),
    axisU: new Vector3(0, 6606836.230678336, 1.25), axisV: new Vector3(1.25, 0.7216878364870319, 0),
    startAngle: 2.498091544796509, sweepAngle: 1.651573375838211e-7,
};

/** The face's frame: its plane through its first corner, square to its corners' Newell normal. */
function faceFrame(): LoopFrame2D {
    const n = new Vector3(-9.14734117e-8, 2.13959867e-7, -1).normalize();
    const o = new Vector3(2.2500002125565177, 3.1443378126667, 2.0000001594174233);
    const u = new Vector3(2, 3, 2.0000003).sub(o);
    u.addScaledVector(n, -u.dot(n)).normalize();
    const v = n.clone().cross(u);
    return { u, v, n, to2D: (p) => { const r = p.clone().sub(o); return [r.dot(u), r.dot(v)]; } };
}

describe('conic caps', () => {
    it('a piece shorter than its ends\' miss off the ellipse keeps its chord', () => {
        const frame = faceFrame();
        const start = new Vector3(2.25, 3.799038105676658, 2); // on the ellipse
        const end = new Vector3(2.2500002125565177, 3.1443378126667, 2.0000001594174233); // 4e-7 off its end
        const poly: Point2D[] = [frame.to2D(start), frame.to2D(end), frame.to2D(new Vector3(1.5, 3.866, 2.0000003))];
        const caps = conicCaps(poly, (i) => (i === 1 ? ELLIPSE : undefined), () => 1, frame);
        expect(caps).toHaveLength(0);
        for (const p of [new Vector3(2, 3.5, 2), new Vector3(1.99, 4, 2)]) {
            const [x, y] = frame.to2D(p);
            expect(inOddCaps(x, y, caps)).toBe(false);
        }
    });

    it('a piece whose ends lie on its ellipse keeps its cap', () => {
        const frame = faceFrame();
        const at = (t: number): Vector3 => ELLIPSE.center.clone()
            .addScaledVector(ELLIPSE.axisU, Math.cos(t)).addScaledVector(ELLIPSE.axisV, Math.sin(t));
        // A quarter turn of the same ellipse: its ends on it to rounding.
        const e: EllipseCurve = { ...ELLIPSE, startAngle: Math.PI / 2, sweepAngle: Math.PI / 4 };
        const a = at(Math.PI / 2), b = at(3 * Math.PI / 4);
        const caps = conicCaps([frame.to2D(a), frame.to2D(b), frame.to2D(ELLIPSE.center)], (i) => (i === 1 ? e : undefined), () => 1, frame);
        expect(caps).toHaveLength(1);
    });
});
