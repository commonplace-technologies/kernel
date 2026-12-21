/**
 * Two arcs crossing at an end of one, placed on the other's circle within
 * the length band but past the closed form's angle (ABC 00068911).
 */
import { beforeAll, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { intersectCurves, loadCurveIntersectionSolver } from './CurveIntersection';
import { pointOnArc } from './ArcMath';
import type { ArcCurve } from '../half-edge/EdgeCurve';

beforeAll(async () => { await loadCurveIntersectionSolver(); });

const arc = (cx: number, cy: number, startAngle: number, sweepAngle: number): ArcCurve => ({
    type: 'arc', center: new Vector3(cx, cy, 0), normal: new Vector3(0, 0, 1), radius: 1, startAngle, sweepAngle, refAxis: new Vector3(1, 0, 0),
});
const ref = (c: ArcCurve) => ({ curve: c, start: pointOnArc(c, 0), end: pointOnArc(c, 1) });

it('an arc ending 1e-6 short of the other arc it crosses meets it at its end', () => {
    // Circles about (0,0) and (1,1) cross at (1,0) and (0,1); the first
    // arc stops 1e-6 before (0,1), where the second starts.
    const a1 = arc(0, 0, 0, Math.PI / 2 - 1e-6), a2 = arc(1, 1, Math.PI, Math.PI / 2);
    const r = intersectCurves(ref(a1), ref(a2), { tol: 1e-5 });
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.crossings.map((c) => [c.tA, c.tB].map((t) => Math.round(t)))).toEqual([[0, 1], [1, 0]]);
    expect(r.crossings[1].point.distanceTo(new Vector3(0, 1, 0))).toBeLessThan(1e-5);
});

it('an end further off the other arc than the band is no contact', () => {
    const a1 = arc(0, 0, 0, Math.PI / 2 - 1e-3), a2 = arc(1, 1, Math.PI, Math.PI / 2);
    const r = intersectCurves(ref(a1), ref(a2), { tol: 1e-5 });
    expect(r.kind === 'ok' ? r.crossings.length : -1).toBe(1);
});
