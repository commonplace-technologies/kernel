/**
 * A marched curve ends where it leaves an edge both surfaces share, not
 * where its last step happened to land on that edge.
 *
 * Two walls stand on one parabola, `a(t) = (t, 4t(1 − t), 0)`, and lean
 * apart along it: `a(u) + v·(−0.8, 0, 1)` and `a(s) + t·(0.8, 0, 1)`. They
 * meet along the parabola, and where `v = t` and `u − s = 1.6v`, a chord
 * parallel to x, so `u + s = 1`: a curve that leaves the parabola at its
 * top, `t = 1/2`, where both walls are tangent.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { offSharedEdge } from './SharedEdgeRun';

const TOL = 1e-9;
const rail = (t: number) => new Vector3(t, 4 * t * (1 - t), 0);

function wall(lean: number, turn: (p: Vector3) => Vector3) {
    const S: SurfaceEval = {
        u0: 0, u1: 1, v0: 0, v1: 1, closedU: false, scale: 2, nodes: () => [],
        point: (u, v) => turn(rail(u).add(new Vector3(lean * v, 0, v))),
        partials: (u) => ({ su: turn(new Vector3(1, 4 - 8 * u, 0)), sv: turn(new Vector3(lean, 0, 1)) }),
    };
    return { S, wrapU: (u: number) => u };
}

/** The place itself, and a turn about each of two axes. */
const FRAMES: Array<[string, (p: Vector3) => Vector3]> = [
    ['in place', (p) => p.clone()],
    ['turned', (p) => p.clone().applyAxisAngle(new Vector3(0, 0, 1), 0.7).applyAxisAngle(new Vector3(1, 0, 0), 1.1)],
];

type End = 'boundary' | 'tangent';

describe.each(FRAMES)('offSharedEdge, %s', (_name, turn) => {
    const A = wall(-0.8, turn), B = wall(0.8, turn);
    const onCurve = (v: number) => ({ u: 0.5 + 0.8 * v, v, s: 0.5 - 0.8 * v, t: v, P: A.S.point(0.5 + 0.8 * v, v) });
    const onRail = (u: number) => ({ u, v: 0, s: u, t: 0, P: A.S.point(u, 0) });
    const branch = (nodes: Array<ReturnType<typeof onCurve>>, ends: [End, End] = ['boundary', 'boundary']) => ({ nodes, closed: false, ends });
    const top = turn(new Vector3(0.5, 1, 0));

    it.each([
        ['one step past the tangency', [0.42]],
        ['short of it', [0.53]],
        ['some way along the edge', [0.3, 0.36, 0.44]],
    ])('puts an end that landed %s at the tangency', (_where, us) => {
        const cut = offSharedEdge(A, B, branch([...us.map(onRail), onCurve(0.1), onCurve(0.3), onCurve(0.5)]), TOL);
        expect(cut.nodes).toHaveLength(4);
        expect(cut.nodes[0].P.distanceTo(top)).toBeLessThan(TOL);
        expect(cut.ends).toEqual(['tangent', 'boundary']);
        // The other way around, the last end.
        const back = offSharedEdge(A, B, branch([onCurve(0.5), onCurve(0.3), onCurve(0.1), ...us.map(onRail).reverse()]), TOL);
        expect(back.nodes[3].P.distanceTo(top)).toBeLessThan(TOL);
        expect(back.ends).toEqual(['boundary', 'tangent']);
    });

    it('leaves a curve clear of the edge, and the edge itself, as they are', () => {
        const clear = branch([onCurve(0.1), onCurve(0.3), onCurve(0.5)]);
        expect(offSharedEdge(A, B, clear, TOL)).toBe(clear);
        const edge = branch([onRail(0.1), onRail(0.3), onRail(0.8)]);
        expect(offSharedEdge(A, B, edge, TOL)).toBe(edge);
    });
});
