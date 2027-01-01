/**
 * A march along a helix whose pitch is less than a step: one turn on, the
 * walk stands within a step of its start, heading the same way, and took
 * that for the curve closing. A push's cap crossing the far side of a
 * thread of 57 turns came out as 70 rings of one turn each (ABC 0007
 * 00076995; `passesBeside`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { SurfaceEval } from './CurveSurfaceSolve';
import { node, seedSolve, traceBranch, type MarchPair } from './FaceMarch';

const TURNS = 12, END = 2 * Math.PI * TURNS;
const surface = (u1: number, v0: number, v1: number, point: SurfaceEval['point'], partials: SurfaceEval['partials']): SurfaceEval =>
    ({ u0: 0, u1, v0, v1, closedU: false, point, partials, nodes: () => [], scale: 4 });

/** The cylinder of radius 1 about z, wound `TURNS` times by its `u`, and the helicoid about z climbing `pitch` a turn. */
function pair(pitch: number): MarchPair {
    const k = pitch / (2 * Math.PI), wrapU = (u: number) => u;
    const wall = surface(END, -1, 1 + pitch * TURNS, (u, v) => new Vector3(Math.cos(u), Math.sin(u), v),
        (u) => ({ su: new Vector3(-Math.sin(u), Math.cos(u), 0), sv: new Vector3(0, 0, 1) }));
    const ramp = surface(END, 0.5, 1.5, (u, v) => new Vector3(v * Math.cos(u), v * Math.sin(u), k * u),
        (u, v) => ({ su: new Vector3(-v * Math.sin(u), v * Math.cos(u), k), sv: new Vector3(Math.cos(u), Math.sin(u), 0) }));
    return { A: { wrapU }, B: { wrapU }, SA: wall, SB: ramp, tol: 1e-9, scale: 4 };
}

const trace = (cx: MarchPair, at: number) => {
    const { x } = seedSolve(cx, { u: at, v: 0.01, s: at, t: 1.01 });
    return traceBranch(cx, node(x, cx.SA.point(x.u, x.v)));
};
const length = (pts: readonly Vector3[]) => pts.slice(1).reduce((s, p, i) => s + p.distanceTo(pts[i]), 0);

describe('a march along a helix', () => {
    it.each([0.01, 0.05, 0.12, 0.3])('follows every turn at a pitch of %f', (pitch) => {
        const cx = pair(pitch), b = trace(cx, 20);
        expect(b.closed).toBe(false);
        expect(b.ends).toEqual(['boundary', 'boundary']);
        expect(length(b.nodes.map((n) => n.P)) / (TURNS * Math.hypot(2 * Math.PI, pitch))).toBeCloseTo(1, 1);
    });

    it('still closes a ring', () => {
        const cx = pair(0);
        // A flat ramp wound round on itself: its crossing with the wall is one circle.
        const ring = { ...cx, A: { wrapU: (u: number) => u - 2 * Math.PI * Math.floor(u / (2 * Math.PI)) }, B: { wrapU: (u: number) => u - 2 * Math.PI * Math.floor(u / (2 * Math.PI)) }, SA: { ...cx.SA, u1: 2 * Math.PI, closedU: true }, SB: { ...cx.SB, u1: 2 * Math.PI, closedU: true } };
        const b = trace(ring, 2);
        expect(b.closed).toBe(true);
        expect(length(b.nodes.map((n) => n.P))).toBeCloseTo(2 * Math.PI, 1);
    });
});
