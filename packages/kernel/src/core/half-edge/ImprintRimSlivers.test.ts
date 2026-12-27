/**
 * `dropRimSlivers`: where a cutter's wall crosses the face beside the edge
 * it stands on a tolerance from that edge, the crossing is the edge. A
 * unit cube's top edge along x is given a tolerance; the cutter is the
 * cube's upper half with that side leaning inward, so its wall leaves the
 * cube's face from the edge.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { dropRimSlivers } from './ImprintRimSlivers';
import { twinEdges } from './ImprintTwinFaces';
import { LINE_CURVE } from './EdgeCurve';
import type { ImprintCurve } from './Imprint';

const TOL = 1e-9, TUBE = 1e-6, LEAN = 0.01;

/** The cube, the cutter, and one line on both, `deep` under the edge on the cutter's wall. */
function setUp(deep: number, tube: number | undefined, nudge = 0) {
    const box = (z0: number) => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, z0), max: new Vector3(1, 1, 1) });
        for (const f of m.faces.values()) f.surface = { kind: 'planar' };
        return m;
    };
    const a = box(0), b = box(0.5);
    for (const v of b.vertices.values()) if (v.position.y === 0 && v.position.z === 0.5) v.position.y = 0.5 * LEAN;
    for (const v of b.vertices.values()) v.position.x += nudge;
    const side = (m: HalfEdgeMesh): Face => {
        const h = [...m.halfEdges.values()].find((x) => [x, x.twin!].every((y) => y.vertex.position.z === 1 && y.vertex.position.y === 0))!;
        if (m === a) h.tol = h.twin!.tol = tube;
        return m.getFaceVertices(h.face!).every((v) => v.position.z === 1) ? h.twin!.face! : h.face!;
    };
    const line: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0, LEAN * deep, 1 - deep), end: new Vector3(1, LEAN * deep, 1 - deep) };
    const onA = new Map([[side(a), [line]]]), onB = new Map([[side(b), [line]]]);
    return { a, b, onA, onB, left: () => [...onA.values(), ...onB.values()].flat().length };
}

describe('dropRimSlivers', () => {
    it('drops a crossing far wider than the tolerance from the edge, the wall within it all the way', () => {
        // 50 tolerances down the wall, half a tolerance off the cube's face.
        const { a, b, onA, onB, left } = setUp(50 * TUBE, TUBE);
        expect(dropRimSlivers(a, b, onA, onB, TOL)).toBe(1);
        expect(left()).toBe(0);
    });

    it('keeps a crossing the wall reaches by leaving the face', () => {
        const { a, b, onA, onB, left } = setUp(200 * TUBE, TUBE);
        expect(dropRimSlivers(a, b, onA, onB, TOL)).toBe(0);
        expect(left()).toBe(2);
    });

    it("keeps a cut's way to the edge, laid from its loose end", () => {
        const { a, b, onA, onB, left } = setUp(50 * TUBE, TUBE);
        expect(dropRimSlivers(a, b, onA, onB, TOL, new Set([...onA.values()].flat()))).toBe(0);
        expect(left()).toBe(2);
    });

    it('keeps every crossing at an exact edge', () => {
        const { a, b, onA, onB } = setUp(50 * TUBE, undefined);
        expect(dropRimSlivers(a, b, onA, onB, TOL)).toBe(0);
    });
});

describe('twinEdges', () => {
    it('finds the cutter\'s copy of a face that is off by rounding, and not one further off than the band', () => {
        for (const [nudge, edges] of [[0, 4], [1e-15, 4], [1e-8, 0]] as const) {
            const { a, b } = setUp(0, undefined, nudge);
            expect(twinEdges(a, b, TOL)).toHaveLength(edges);
        }
    });
});
