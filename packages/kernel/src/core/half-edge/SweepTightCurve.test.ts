/**
 * ADR-108 Layer 4 — a sweep kept past a turn tighter than its profile
 * along a Bézier or an ellipse is followed along arcs within `1e-4` of the
 * curve (`SweepArcSpline.ts`), each arc a piece of its own and each tight
 * one a revolve across its axis (`SweepTightTurn.ts`): separate closed
 * shells, valid, crossing nothing, whose union is the set of points the
 * profile passes through as it is carried along the curve without
 * rolling.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { FRAMES, type Frame } from './PlaneResolve.testutil';
import { arcSplineOf } from './SweepArcSpline';
import { nearestPointOnArc } from '../math/ArcMath';
import { CASES, checkTightSweep, loadTightSweep, TIGHT_SWEEP_TIMEOUT } from './SweepTightCurve.testutil';

// The cases are split over this file and three siblings
// (`SweepTightCurve.*.test.ts`), each about a quarter of the time, so no
// one file holds a CI shard for ten minutes: the first three cases in the
// first frame here, the other four in `.firstFrameRest`, and the cases
// checked in every frame in `.secondFrame` and `.thirdFrame`.
beforeAll(loadTightSweep);

describe('the arcs an ellipse or Bézier path edge is followed along', () => {
    it('stand within the fit of the curve, tangent to one another, from its start to its end', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 10)), b = mesh.addVertex(new Vector3(1, 0, 10));
        const ctl: [Vector3, Vector3, Vector3, Vector3] = [new Vector3(0, 0, 10), new Vector3(0, 0, 10.7), new Vector3(1, 0, 10.7), new Vector3(1, 0, 10)];
        let he = mesh.makeBezierEdge(a, b, { type: 'bezier-cubic', controls: ctl }, true);
        if (he.vertex !== b) he = he.twin!;
        const legs = arcSplineOf(he, 1e-4)!;
        expect(legs.length).toBeGreaterThan(1);
        expect(legs[0].from.distanceTo(a.position)).toBe(0);
        expect(legs.at(-1)!.to.distanceTo(b.position)).toBe(0);
        for (let i = 1; i < legs.length; i++) expect(legs[i].from.distanceTo(legs[i - 1].to)).toBeLessThan(1e-9);
        for (let k = 0; k <= 400; k++) {
            const t = k / 400, m = 1 - t;
            const p = ctl[0].clone().multiplyScalar(m * m * m).addScaledVector(ctl[1], 3 * m * m * t).addScaledVector(ctl[2], 3 * m * t * t).addScaledVector(ctl[3], t * t * t);
            const d = Math.min(...legs.map((l) => (l.arc ? nearestPointOnArc(l.arc, p).distance : p.distanceTo(l.from))));
            expect(d).toBeLessThanOrEqual(1e-4);
        }
    });
});

describe.each([FRAMES[0]])('a sweep past a tight Bézier or ellipse turn — $name', (f: Frame) => {
    it.each(CASES.slice(0, 3))('$name: closed shells, valid, crossing nothing, holding what the profile sweeps', ({ profile, steps }) => checkTightSweep(f, profile, steps), TIGHT_SWEEP_TIMEOUT);
});
