/**
 * `withoutUnevenSeams`: where the partnered seams already meet evenly at
 * every corner, tolerant edges that close no loop are no seams.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { pairEvenly, withoutUnevenSeams, type SeamReach } from './SeamParity';

const TOL = 1e-8;

/** A unit cube, the loops of its foot and its top, and the upright edges, tolerant to `tol`. */
function cube(tol?: number) {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    if (tol !== undefined) for (const h of mesh.halfEdges.values()) h.tol = tol;
    const one = [...mesh.halfEdges.values()].filter((h) => h.id < h.twin!.id);
    const level = (h: HalfEdge, z: number) => h.vertex.position.z === z && h.twin!.vertex.position.z === z;
    return {
        mesh, foot: one.filter((h) => level(h, 0)), top: one.filter((h) => level(h, 1)),
        uprights: one.filter((h) => h.vertex.position.z !== h.twin!.vertex.position.z),
    };
}

describe('withoutUnevenSeams', () => {
    const left = (lonely: HalfEdge[], paired: HalfEdge[], other = cube(), otherLonely: HalfEdge[] = [], reach: SeamReach = { on: (_p, tube) => tube > 0, shared: [] }) =>
        withoutUnevenSeams(lonely, [...paired, ...lonely], other.mesh, otherLonely, reach, TOL);

    it('drops a tolerant edge that runs from a closed cut to nowhere, or to another closed cut', () => {
        const c = cube(1e-6);
        expect(left([c.uprights[0]], c.foot)).toEqual([]);
        expect(left([c.uprights[0]], [...c.foot, ...c.top])).toEqual([]);
    });

    it('keeps an edge known exactly', () => {
        const c = cube();
        expect(left([c.uprights[0]], c.foot)).toHaveLength(1);
    });

    it('keeps an edge that lies on the other solid from one shared face to another, and no other', () => {
        const c = cube(1e-6), [h] = c.uprights, foot = (p: Vector3) => Math.abs(p.z), top = (p: Vector3) => Math.abs(p.z - 1);
        const kept = (shared: SeamReach['shared']) => left([h], [...c.foot, ...c.top], cube(), [], { on: () => true, shared });
        expect(kept([foot, top])).toEqual([h]);
        expect(kept([foot])).toEqual([]);
    });

    it('keeps the edge that closes a cut, and a closed loop with no partner at all', () => {
        const c = cube(1e-6);
        expect(left([c.foot[0]], c.foot.slice(1))).toHaveLength(1);
        expect(left(c.top, c.foot)).toHaveLength(4);
    });

    it('keeps an edge at whose end the other operand has a cut still to be made', () => {
        const c = cube(1e-6), other = cube();
        expect(left([c.uprights[0]], c.foot, other, other.foot)).toHaveLength(1);
    });
});

describe('pairEvenly, of two solids with the same edges', () => {
    const paired = (grazing: boolean, shared: SeamReach['shared'] = []) => {
        const seams = ({ foot, top, uprights }: ReturnType<typeof cube>) => [...foot, ...top, uprights[0]];
        const a = cube(1e-6), b = cube(1e-6), reach: SeamReach = { on: () => true, shared };
        return { a, partners: pairEvenly(a.mesh, seams(a), b.mesh, seams(b), reach, reach, TOL, grazing).partners };
    };

    it('leaves out the edge between two closed cuts, where three meet at either end', () => {
        const { a, partners } = paired(true);
        expect(partners).toHaveLength(8);
        expect(partners.some((p) => p.a === a.uprights[0])).toBe(false);
    });

    it('keeps it until asked, and where it ends on a shared face', () => {
        expect(paired(false).partners).toHaveLength(9);
        expect(paired(true, [(p) => Math.abs(p.z)]).partners).toHaveLength(9);
    });
});
