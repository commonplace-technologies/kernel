/**
 * A plane's section of a patch that crosses itself: the patch holds a
 * line of the plane (`v = V0`) and another branch crosses it at a slope
 * of 0.15 in `(u, v)`, at `u = 1/2`, on a line of every march grid (ABC
 * 0007-00077468: the push's subtract refused
 * `imprint:surface-kind-unsupported`, the traced curve turning from one
 * branch onto the other). Each branch on each side is a curve of its own,
 * ending at the crossing, on the plane all along.
 *
 * Or the line is an edge of the patch, the patch tangent to the plane all
 * along it, and the branch leaves it partway (ABC 00063470: a push's wall on
 * the rim a twisted side meets the flat top at squarely, refused
 * `imprint:imprint-refused`, the traced curve turning onto the rim).
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { NurbsSurfaceBicubic } from './NurbsSurfaceMath';
import { intersectPlaneFace } from './PlaneFaceIntersection';

const V0 = 0.3, SLOPE = 0.15;

/** z = SLOPE·(u − ½)(v − V0) + (v − V0)², over x = u, y = v: its Bézier controls (degree 1 in u and 2 in v, raised to 3). */
function crossingPatch(): NurbsSurfaceBicubic {
    const lin = [-V0, 1 / 3 - V0, 2 / 3 - V0, 1 - V0];
    const sq = [V0 * V0, V0 * V0 - (2 * V0) / 3, 1 / 3 - (4 * V0) / 3 + V0 * V0, 1 - 2 * V0 + V0 * V0];
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(i / 3, j / 3, SLOPE * (i / 3 - 0.5) * lin[j] + sq[j]));
    return {
        degreeU: 3, degreeV: 3, uCount: 4, vCount: 4, controls, weights: new Array(16).fill(1),
        knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

it('a section crossing itself is four curves, each ending at the crossing, on the plane', () => {
    const face = new HalfEdgeMesh().makeNurbsSurfaceBicubicFace(crossingPatch());
    expect(face).toBeTruthy();
    const res = intersectPlaneFace({ point: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1) }, face!);
    expect(res.kind).toBe('intersection');
    if (res.kind !== 'intersection') return;
    const X = new Vector3(0.5, V0, 0);
    expect(res.curves).toHaveLength(4);
    for (const c of res.curves) {
        const ends = [c.point(0), c.point(1)];
        expect(Math.min(...ends.map((p) => p.distanceTo(X)))).toBeLessThan(1e-9);
        let off = 0, turn = 0;
        const ps = Array.from({ length: 65 }, (_, i) => c.point(i / 64));
        for (const p of ps) off = Math.max(off, Math.abs(p.z));
        for (let i = 2; i < ps.length; i++) turn = Math.max(turn, ps[i - 1].clone().sub(ps[i - 2]).angleTo(ps[i].clone().sub(ps[i - 1])));
        expect(off).toBeLessThan(1e-10);
        // Each one branch: straight in the plane, so no turn at all.
        expect(turn).toBeLessThan(1e-3);
    }
});

const U0 = 0.53, LEAN = 0.2;
/** Turned and moved off the axes, so that the edge lies in the plane to rounding only, as an imported one does. */
const TURN = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7).setPosition(0.4, -0.3, 0.2);

/** z = v²·(u − U0 − LEAN·v) over x = u, y = v, or with u and v changed over; `far`, the edge at the parameter's end instead of its start. */
function edgePatch(swap: boolean, far: boolean): NurbsSurfaceBicubic {
    const sq = [0, 0, 1 / 3, 1], cu = [0, 0, 0, 1];
    const at = (i: number, j: number): Vector3 => {
        const y = far ? 3 - j : j;
        return new Vector3(i / 3, y / 3, (i / 3 - U0) * sq[y] - LEAN * cu[y]).applyMatrix4(TURN);
    };
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(swap ? at(j, i) : at(i, j));
    return { ...crossingPatch(), controls };
}

/** A tenth of the weld of a model this size. */
const AT_TOLERANCE = 1e-7;

describe.each([[false, false], [false, true], [true, false], [true, true]])('a branch leaving an edge the plane is tangent along (swapped %s, far edge %s)', (swap, far) => {
    it('ends on the edge where it leaves it', () => {
        const face = new HalfEdgeMesh().makeNurbsSurfaceBicubicFace(edgePatch(swap, far))!;
        const res = intersectPlaneFace({ point: new Vector3().applyMatrix4(TURN), normal: new Vector3(0, 0, 1).transformDirection(TURN) }, face);
        expect(res.kind).toBe('intersection');
        if (res.kind !== 'intersection') return;
        const back = TURN.clone().invert(), read = (c: { point(s: number): Vector3 }, t: number): Vector3 => c.point(t).clone().applyMatrix4(back);
        const X = new Vector3(U0, 0, 0), top = new Vector3(U0 + LEAN, 1, 0);
        const branches = res.curves.filter((c) => read(c, 0.5).y > 1e-3);
        expect(branches).toHaveLength(1);
        const ps = Array.from({ length: 65 }, (_, i) => read(branches[0], i / 64));
        const [from, to] = ps[0].y < ps[64].y ? [ps[0], ps[64]] : [ps[64], ps[0]];
        expect(from.distanceTo(X)).toBeLessThan(AT_TOLERANCE);
        expect(to.distanceTo(top)).toBeLessThan(AT_TOLERANCE);
        for (const p of ps) {
            expect(Math.abs(p.z)).toBeLessThan(1e-10);
            expect(Math.abs(p.x - U0 - LEAN * p.y)).toBeLessThan(1e-6);
        }
        // The rest is the edge.
        for (const c of res.curves) if (c !== branches[0]) for (const t of [0, 0.3, 1]) expect(Math.abs(read(c, t).y)).toBeLessThan(AT_TOLERANCE);
    });
});
