/**
 * Solids a mesh file writes touching along an edge, with one set of
 * points: each solid's two triangles at the edge pair off, and both come
 * in closed, apart along the edge (`wedgePairs.ts`).
 */
import { describe, expect, it } from 'vitest';
import { buildDefinitions } from './buildFromImportIR';
import type { ImportFace, ImportIR, Vec3 } from './ImportIR';
import { validateMesh } from '../../half-edge/MeshValidator';

const ir = (faces: ImportFace[]): ImportIR => ({
    irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
    definitions: [{ id: 'd', name: 'Part', faces }],
});

/** A box's six faces as triangles, wound counterclockwise seen from outside. */
function box(lo: Vec3, hi: Vec3): ImportFace[] {
    const p = (i: number): Vec3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    return quads.flatMap(([a, b, c, d]) => [{ outer: [p(a), p(b), p(c)] }, { outer: [p(a), p(c), p(d)] }]);
}

describe('buildDefinitions: solids that touch along an edge', () => {
    it('reads two boxes edge to edge as two closed solids, apart along the edge', () => {
        const faces = [...box([0, 0, 0], [1, 1, 1]), ...box([1, 1, 0], [2, 2, 1])];
        const [b] = buildDefinitions(ir(faces), { allowOpen: true });
        expect(b.status).toBe('built');
        expect(b.open).toBe(false);
        expect(b.cutEdges ?? 0).toBe(0);
        expect([...b.mesh!.halfEdges.values()].filter((h) => !h.face)).toHaveLength(0);
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
        // The edge at x = y = 1 is two edges, one each.
        const onEdge = [...b.mesh!.vertices.values()].filter((v) => v.position.x === 1 && v.position.y === 1);
        expect(onEdge).toHaveLength(4);
    });

    it('reads two boxes face to face, sharing an edge of the face, as two closed solids', () => {
        // The lower box's side at x = 1 lies on the taller box's side: at their shared edge
        // two triangles leave at one angle.
        const faces = [...box([0, 0, 0], [1, 1, 1]), ...box([1, 0, 0], [2, 1, 2])];
        const [b] = buildDefinitions(ir(faces), { allowOpen: true });
        expect(b.status).toBe('built');
        expect(b.open).toBe(false);
        expect([...b.mesh!.halfEdges.values()].filter((h) => !h.face)).toHaveLength(0);
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });

    it.each([0.1, 0.3, 0.7, 1.1, 2.3])('reads them so turned %f radians and written in 32 bits, whichever side rounds ahead', (turn) => {
        const c = Math.cos(turn), s = Math.sin(turn);
        // About the upright axis, then about a level one.
        const written = ([x, y, z]: Vec3): Vec3 => {
            const v = x * s + y * c;
            return [x * c - y * s + 3, v * c - z * s + 7, v * s + z * c + 5].map(Math.fround) as Vec3;
        };
        // Three steps of a stair, each side on the next one's: two edges where the sides' triangles leave together.
        const faces = [...box([0, 0, 0], [1, 1, 1]), ...box([1, 0, 0], [2, 1, 2]), ...box([2, 0, 0], [3, 1, 3])]
            .map((f) => ({ outer: f.outer.map((p) => written(p as Vec3)) }));
        const [b] = buildDefinitions(ir(faces), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: false });
        expect(b.cutEdges ?? 0).toBe(0);
        expect([...b.mesh!.halfEdges.values()].filter((h) => !h.face)).toHaveLength(0);
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });

    it('cuts the edge as before where the windings do not say which triangles pair', () => {
        const faces = [...box([0, 0, 0], [1, 1, 1]), ...box([1, 1, 0], [2, 2, 1]).map((f) => ({ outer: [...f.outer].reverse() }))];
        const [b] = buildDefinitions(ir(faces), { allowOpen: true });
        expect(b.cutEdges).toBeGreaterThan(0);
    });
});
