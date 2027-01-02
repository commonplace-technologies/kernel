// Rule 25, the vertex ring, read to the letter: each way one stored
// successor can be wrong, with the whole of both reports (the count and
// the half-edge named first), on a box whose ring was written sound.
//
// The rule has a quick reading of a sound ring and a slower one that
// names each fault. Only the slower one reports, so every case here is a
// ring the quick reading must turn down for the report to appear at all.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

type Writable<T> = { -readonly [K in keyof T]: T[K] };

function box(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
    return mesh;
}

const ringReports = (mesh: HalfEdgeMesh) => validateMesh(mesh).filter((e) => e.startsWith('Vertex ring:'));
const at = (mesh: HalfEdgeMesh, i: number) => [...mesh.halfEdges.values()][i] as Writable<HalfEdge>;
const DIFFERS = (n: number, first: string) => `Vertex ring: ${n} half-edge(s) store a rotationNext that differs from twin.next (the face loops do not follow the ring); first: ${first}`;
const NOT_RING = (n: number, first: string) => `Vertex ring: ${n} half-edge(s) are not in a ring of their vertex (a successor that is missing or leaves another vertex, or a half-edge that is the successor of none or of several); first: ${first}`;
/** Whichever of `a` and `b` the mesh lists first. */
const earlier = (mesh: HalfEdgeMesh, a: HalfEdge, b: HalfEdge) => { for (const h of mesh.halfEdges.values()) if (h === a || h === b) return h; throw new Error('neither is in the mesh'); };

// Half-edges spread over the box, so a check that read only the first or the last would miss some.
const PLACES = [0, 5, 11, 17, 23];

describe('MeshValidator rule 25: a sound ring', () => {
    it('reports nothing on a box', () => {
        expect(ringReports(box())).toEqual([]);
    });
});

describe('MeshValidator rule 25: one stored successor gone', () => {
    it.each(PLACES)('names half-edge %i, and counts the one it no longer leads to', (i) => {
        const mesh = box();
        const h = at(mesh, i);
        const was = h.rotationNext!;
        const derived = h.twin!.next!;
        h.rotationNext = null;
        expect(ringReports(mesh)).toEqual([
            DIFFERS(1, `${h.id} (stored null, derived ${derived.id})`),
            // `h` has no successor, and `was` is now the successor of none. The missing ones are named before the counts are read.
            NOT_RING(2, `${h.id} (no successor)`),
        ]);
        expect(was.id).not.toBe(h.id);
    });

    it('says "unset" of a successor that was never written', () => {
        const mesh = box();
        const h = at(mesh, 5);
        const derived = h.twin!.next!;
        (h as { rotationNext: unknown }).rotationNext = undefined;
        expect(ringReports(mesh)).toEqual([
            DIFFERS(1, `${h.id} (stored unset, derived ${derived.id})`),
            NOT_RING(2, `${h.id} (no successor)`),
        ]);
    });
});

describe('MeshValidator rule 25: a successor that leaves another vertex', () => {
    it.each(PLACES)('names half-edge %i and the successor', (i) => {
        const mesh = box();
        const h = at(mesh, i);
        const derived = h.twin!.next!;
        // The half-edge's own twin leaves the other end of the edge.
        const wrong = h.twin!;
        expect(wrong.twin!.vertex).not.toBe(h.twin!.vertex);
        h.rotationNext = wrong;
        expect(ringReports(mesh)).toEqual([
            DIFFERS(1, `${h.id} (stored ${wrong.id}, derived ${derived.id})`),
            NOT_RING(2, `${h.id} (successor ${wrong.id} leaves another vertex)`),
        ]);
    });

    it('is caught when the successors are still one each: two half-edges that trade theirs', () => {
        const mesh = box();
        const a = at(mesh, 0);
        const b = [...mesh.halfEdges.values()].find((x) => x.twin!.vertex !== a.twin!.vertex && x.rotationNext!.twin!.vertex !== a.twin!.vertex) as Writable<HalfEdge>;
        const ra = a.rotationNext!, rb = b.rotationNext!;
        a.rotationNext = rb;
        b.rotationNext = ra;
        const first = earlier(mesh, a, b);
        const reports = ringReports(mesh);
        expect(reports).toHaveLength(2);
        expect(reports[0]).toBe(DIFFERS(2, `${first.id} (stored ${first.rotationNext!.id}, derived ${first.twin!.next!.id})`));
        // Neither successor is counted, so the two that were traded are each the successor of none as well.
        expect(reports[1]).toBe(NOT_RING(4, `${first.id} (successor ${first.rotationNext!.id} leaves another vertex)`));
    });
});

describe('MeshValidator rule 25: every successor wrong at once', () => {
    it('reports a mesh whose every half-edge leads to its own twin: one each, none at its own vertex', () => {
        const mesh = box();
        const all = [...mesh.halfEdges.values()] as Array<Writable<HalfEdge>>;
        for (const h of all) h.rotationNext = h.twin;
        const reports = ringReports(mesh);
        // Each half-edge has a bad successor and is the successor of none: named once, counted once.
        expect(reports).toEqual([
            DIFFERS(all.length, `${all[0].id} (stored ${all[0].twin!.id}, derived ${all[0].twin!.next!.id})`),
            NOT_RING(all.length, `${all[0].id} (successor ${all[0].twin!.id} leaves another vertex)`),
        ]);
    });
});

describe('MeshValidator rule 25: a successor that is not in the mesh', () => {
    it.each(PLACES)('names half-edge %i and the stranger, even one that leaves the right vertex', (i) => {
        const mesh = box();
        const h = at(mesh, i);
        const was = h.rotationNext!;
        const derived = h.twin!.next!;
        // A half-edge the mesh does not hold, which would pass for one leaving this vertex.
        const stranger = { id: 'stranger', twin: { vertex: h.twin!.vertex }, rotationNext: null, next: null, face: null } as unknown as HalfEdge;
        h.rotationNext = stranger;
        const reports = ringReports(mesh);
        expect(reports[0]).toBe(DIFFERS(1, `${h.id} (stored stranger, derived ${derived.id})`));
        expect(reports[1]).toBe(NOT_RING(2, `${h.id} (successor stranger is not in the mesh)`));
        expect(reports).toHaveLength(2);
        expect(was).toBeDefined();
    });

    it('names one that carries the id of a half-edge the mesh does hold', () => {
        const mesh = box();
        const h = at(mesh, 11);
        const was = h.rotationNext!;
        const double = { id: was.id, twin: { vertex: h.twin!.vertex }, rotationNext: null, next: null, face: null } as unknown as HalfEdge;
        h.rotationNext = double;
        expect(ringReports(mesh)).toEqual([
            DIFFERS(1, `${h.id} (stored ${was.id}, derived ${h.twin!.next!.id})`),
            NOT_RING(2, `${h.id} (successor ${was.id} is not in the mesh)`),
        ]);
    });
});

describe('MeshValidator rule 25: a half-edge that is the successor of two', () => {
    it.each(PLACES)('counts both ends of the fault at half-edge %i: the one led to twice and the one led to by none', (i) => {
        const mesh = box();
        const h = at(mesh, i);
        const none = h.rotationNext!;
        const twice = none.rotationNext!;
        expect(twice).not.toBe(h);
        expect(twice.twin!.vertex).toBe(h.twin!.vertex);
        const derived = h.twin!.next!;
        h.rotationNext = twice;
        const first = earlier(mesh, none, twice);
        expect(ringReports(mesh)).toEqual([
            DIFFERS(1, `${h.id} (stored ${twice.id}, derived ${derived.id})`),
            NOT_RING(2, `${first.id} (the successor of ${first === twice ? 2 : 0} half-edges)`),
        ]);
    });

    it('counts a half-edge led to three times once, and the two led to by none', () => {
        const mesh = box();
        const h = at(mesh, 0);
        const a = h.rotationNext! as Writable<HalfEdge>;
        const b = a.rotationNext! as Writable<HalfEdge>;
        expect(b.rotationNext).toBe(h);
        // All three of the vertex's half-edges lead to `h`.
        h.rotationNext = h;
        a.rotationNext = h;
        const reports = ringReports(mesh);
        expect(reports[1]).toMatch(/^Vertex ring: 3 half-edge\(s\) are not in a ring of their vertex/);
        const first = [...mesh.halfEdges.values()].find((x) => x === h || x === a || x === b)!;
        expect(reports[1]).toBe(NOT_RING(3, `${first.id} (the successor of ${first === h ? 3 : 0} half-edges)`));
    });
});

describe('MeshValidator rule 25: the face loops do not follow the ring', () => {
    it('counts every half-edge that disagrees and names the first the mesh lists', () => {
        const mesh = box();
        // Turn one vertex's ring the other way: a ring still, and not the one the loops follow.
        const h = at(mesh, 0);
        const a = h.rotationNext! as Writable<HalfEdge>;
        const b = a.rotationNext! as Writable<HalfEdge>;
        h.rotationNext = b;
        b.rotationNext = a;
        a.rotationNext = h;
        const first = [...mesh.halfEdges.values()].find((x) => x === h || x === a || x === b)!;
        expect(ringReports(mesh)).toEqual([
            DIFFERS(3, `${first.id} (stored ${first.rotationNext!.id}, derived ${first.twin!.next!.id})`),
        ]);
    });

    it('is not checked when the caller turns the rule off', () => {
        const mesh = box();
        at(mesh, 0).rotationNext = null;
        expect(validateMesh(mesh, undefined, { checkRotationRing: false }).filter((e) => e.startsWith('Vertex ring:'))).toEqual([]);
    });
});
