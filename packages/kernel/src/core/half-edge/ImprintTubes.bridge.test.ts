/**
 * ADR-126 D4, `bridgeTubeGaps`: where two curves of a cutter's flat face
 * end on a tolerant edge of the other operand too far apart to be one
 * point, the face gets a line between the ends, so the edge's run there
 * (a seam on the operand that has it) has a partner. A unit cube's edge
 * along x is given a tolerance; a box's side at x = 0.5 meets the cube's
 * two faces at that edge in two lines, here ending a little apart on it,
 * each off the edge within its tube (as two curves solved on two
 * surfaces up to the tube apart do).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { bridgeTubeGaps } from './ImprintTubes';
import { LINE_CURVE } from './EdgeCurve';
import type { ImprintCurve } from './Imprint';

const TOL = 1e-9;
const TUBE = 1e-6;

const at = (h: HalfEdge, p: Vector3) => h.vertex.position.equals(p);

function setUp(e1: Vector3, e2: Vector3, minY = -1) {
    const a = new HalfEdgeMesh();
    addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const h = [...a.halfEdges.values()].find((x) => at(x, new Vector3(1, 0, 0)) && at(x.twin!, new Vector3(0, 0, 0)))!;
    h.tol = h.twin!.tol = TUBE;
    const b = new HalfEdgeMesh();
    addCuboidShell(b, { min: new Vector3(0.5, minY, -1), max: new Vector3(2, 2, 2) });
    const side = [...b.faces.values()].find((f) => b.getFaceHalfEdges(f, 'outer').every((x) => x.vertex.position.x === 0.5))!;
    // The side's lines with the cube's faces y = 0 (h's one side) and z = 0 (the other).
    const c1: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0.5, 0, 1), end: e1 };
    const c2: ImprintCurve = { curve: LINE_CURVE, start: e2, end: new Vector3(0.5, 1, 0) };
    const onFaceY0 = (f: Face) => a.getFaceHalfEdges(f, 'outer').every((x) => x.vertex.position.y === 0);
    const [fy, fz] = onFaceY0(h.face!) ? [h.face!, h.twin!.face!] : [h.twin!.face!, h.face!];
    const onA = new Map<Face, ImprintCurve[]>([[fy, [c1]], [fz, [c2]]]);
    const onB = new Map<Face, ImprintCurve[]>([[side, [c1, c2]]]);
    return { a, b, onA, onB, side };
}

describe('bridgeTubeGaps (ADR-126 D4)', () => {
    it('joins two ends on a tolerant edge, too far apart to weld, by a line on the cutter\'s face', () => {
        const e1 = new Vector3(0.5, 0, 6e-7), e2 = new Vector3(0.5, 6e-7, 0);
        const { a, b, onA, onB, side } = setUp(e1, e2);
        expect(bridgeTubeGaps(a, b, [onA, onB], TOL)).toBe(1);
        const added = onB.get(side)![2];
        expect(added.curve.type).toBe('line');
        expect([added.start, added.end]).toEqual([e1, e2]);
        // The operand with the edge has it already: nothing is added there.
        expect([...onA.values()].map((l) => l.length)).toEqual([1, 1]);
    });

    it('joins them on a freeform face too (ABC 0007 00072680)', () => {
        const e1 = new Vector3(0.5, 0, 6e-7), e2 = new Vector3(0.5, 6e-7, 0);
        const { a, b, onA, onB, side } = setUp(e1, e2);
        // The side as a bicubic patch over [-1, 2] in y and z.
        const controls = [-1, 0, 1, 2].flatMap((y) => [-1, 0, 1, 2].map((z) => new Vector3(0.5, y, z)));
        const knots = [0, 0, 0, 0, 1, 1, 1, 1];
        const surface = { degreeU: 3 as const, degreeV: 3 as const, uCount: 4, vCount: 4, controls, weights: controls.map(() => 1), knotsU: knots, knotsV: knots };
        side.surface = { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface }, reversed: false };
        expect(bridgeTubeGaps(a, b, [onA, onB], TOL)).toBe(1);
        expect([onB.get(side)![2].start, onB.get(side)![2].end]).toEqual([e1, e2]);
    });

    it('leaves ends alone where one is outside the edge\'s tube', () => {
        const { a, b, onA, onB, side } = setUp(new Vector3(0.5, 0, 6e-7), new Vector3(0.5, 3e-6, 0));
        expect(bridgeTubeGaps(a, b, [onA, onB], TOL)).toBe(0);
        expect(onB.get(side)).toHaveLength(2);
    });

    it('leaves an exact edge alone', () => {
        const { a, b, onA, onB } = setUp(new Vector3(0.5, 0, 6e-7), new Vector3(0.5, 6e-7, 0));
        for (const h of a.halfEdges.values()) h.tol = undefined;
        expect(bridgeTubeGaps(a, b, [onA, onB], TOL)).toBe(0);
    });

    it('joins an end to the corner where the face\'s own edge runs in at the tolerant edge (ABC-0007 00079111)', () => {
        // The box starts at y = 6e-7: its upright edge at x = 0.5 meets the cube at (0.5, 6e-7, 0), where the line
        // of the box's front with z = 0 ends. That line is not one of the side's, whose own cut ends 8e-7 away.
        const corner = new Vector3(0.5, 6e-7, 0), end = new Vector3(0.5, 0, 6e-7);
        const { a, b, onA, onB, side } = setUp(end, corner, 6e-7);
        const front: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(1, 6e-7, 0), end: corner };
        const [cut] = onB.get(side)!;
        onB.set(side, [cut]);
        for (const [f, l] of onA) if (!l.includes(cut)) onA.set(f, [front]);
        expect(bridgeTubeGaps(a, b, [onA, onB], TOL)).toBe(1);
        const added = onB.get(side)![1];
        expect([added.start, added.end]).toEqual([end, corner]);
    });
});
