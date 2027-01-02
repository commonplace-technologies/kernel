// Rule 11, the walk round a vertex by `twin.next`, report by report and
// to the step: a half-edge with no twin, a twin that ends elsewhere, a
// walk that comes back to the wrong half-edge, a `next` that is gone, and
// a walk longer than the mesh has half-edges. Then the same on a vertex
// with more than one fan (a fin standing on a box edge), where the fault
// is in a fan the vertex's own half-edge does not lead to.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { RADIAL_FRAMES, at, boxWithFin, boxWithTwoFins, vertexAt } from './RadialFixtures.testutil';
import { collectVertexFans } from './RadialRingCore';

type Writable<T> = { -readonly [K in keyof T]: T[K] };
const w = (h: HalfEdge) => h as Writable<HalfEdge>;

/** What rule 11 says, ids written `#`. */
const report = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh)
        .filter((p) => /^Vertex \S+: rotation /.test(p))
        .map((p) => p.replace(/\bz[0-9a-z]+_[0-9a-z]+\b/g, '#'));

/** A box and the three half-edges that leave one of its corners, in the order the rule walks them. */
function corner(): { mesh: HalfEdgeMesh; v: Vertex; fan: HalfEdge[] } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
    const v = [...mesh.vertices.values()][3];
    const h0 = v.halfEdge!;
    const h1 = h0.twin!.next!;
    const h2 = h1.twin!.next!;
    expect(h2.twin!.next).toBe(h0);
    return { mesh, v, fan: [h0, h1, h2] };
}

const REVISITED = (step: number) => `Vertex #: rotation revisited half-edge # at step ${step} without closing back to # — outgoing-edge cycle does not close`;

describe('rule 11 on a box corner', () => {
    it('says nothing of the box as built', () => {
        expect(report(corner().mesh)).toEqual([]);
    });

    it('a twin that ends at another vertex, met on the second step', () => {
        const { mesh, fan } = corner();
        w(fan[1].twin!).vertex = fan[1].vertex;
        expect(report(mesh)).toContain('Vertex #: rotation reached half-edge # whose twin destination is not this vertex (got #) at step 1');
    });

    it('a half-edge with no twin, met on the second step', () => {
        const { mesh, fan } = corner();
        w(fan[1]).twin = null;
        expect(report(mesh)).toContain('Vertex #: rotation reached half-edge # with no twin at step 1');
    });

    it('a walk that comes back to its second half-edge, on the fourth step', () => {
        const { mesh, fan } = corner();
        w(fan[2].twin!).next = fan[1];
        expect(report(mesh)).toContain(REVISITED(3));
    });

    it('a next that is gone, on the third step', () => {
        const { mesh, fan } = corner();
        w(fan[2].twin!).next = null;
        expect(report(mesh)).toContain('Vertex #: rotation broken at half-edge #: .next is null at step 2');
    });
});

// With every half-edge but a few taken off the mesh's list, only the
// corner's own walk is read (a vertex whose half-edge is not listed is
// rule 6's), and the most steps the walk may take is small enough to reach.
describe('rule 11: the most steps a walk may take', () => {
    function listed(keep: number, damage: (fan: HalfEdge[]) => void): string[] {
        const { mesh, v, fan } = corner();
        damage(fan);
        const kept = new Set<HalfEdge>([fan[0]]);
        for (const h of mesh.halfEdges.values()) {
            if (kept.size === keep) break;
            if (h.vertex !== v && h.twin!.vertex !== v) kept.add(h);
        }
        for (const [id, h] of [...mesh.halfEdges]) if (!kept.has(h)) mesh.halfEdges.delete(id);
        expect(mesh.halfEdges.size).toBe(keep);
        return report(mesh).filter((p) => !p.includes('twin destination'));
    }

    it('a closed walk of three is read whole when the mesh lists one half-edge', () => {
        expect(listed(1, () => {})).toEqual([]);
    });

    it('a walk that does not close stops after two steps when the mesh lists one half-edge', () => {
        expect(listed(1, (fan) => { w(fan[2].twin!).next = fan[1]; })).toEqual([
            'Vertex #: rotation walk exceeded 2 steps without closing back to #',
        ]);
    });

    it('a walk that comes back on its last allowed step is reported as that, and not as too long', () => {
        expect(listed(2, (fan) => { w(fan[2].twin!).next = fan[1]; })).toEqual([REVISITED(3)]);
    });
});

describe('rule 11 on a vertex with more than one fan', () => {
    const f = RADIAL_FRAMES['axis-aligned'];

    it('a fault in the fin\'s fan at the foot of the shared edge', () => {
        const { mesh } = boxWithFin(f);
        expect(report(mesh)).toEqual([]);
        const v = vertexAt(mesh, at(f, 2, 2, 0));
        const fans = collectVertexFans(v, mesh.loopWalkBound(), 'test');
        expect(fans).toHaveLength(2);
        expect(fans[1]).not.toContain(v.halfEdge);
        const second = fans[1][0].twin!.next!;
        w(second.twin!).next = null;
        expect(report(mesh)).toEqual(['Vertex #: rotation broken at half-edge #: .next is null at step 1']);
    });

    it('a fault in the third fan where two fins meet', () => {
        const { mesh } = boxWithTwoFins(f);
        expect(report(mesh)).toEqual([]);
        const v = vertexAt(mesh, at(f, 2, 2, 2));
        const fans = collectVertexFans(v, mesh.loopWalkBound(), 'test');
        expect(fans).toHaveLength(3);
        const second = fans[2][0].twin!.next!;
        w(second.twin!).next = null;
        expect(report(mesh)).toEqual(['Vertex #: rotation broken at half-edge #: .next is null at step 1']);
    });
});
