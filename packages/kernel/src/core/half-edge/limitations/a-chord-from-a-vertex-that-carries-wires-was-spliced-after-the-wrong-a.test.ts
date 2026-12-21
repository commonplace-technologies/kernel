// Regression for docs/limitations/retired/a-chord-from-a-vertex-that-carries-wires-was-spliced-after-the-wrong-a.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// RETIRED 2026-10-02: a T drawn stem-first did not divide the face
// ---------------------------------------------------------------------------
//
// The limitations list: "A chord from a vertex that carries
// wires was spliced after the wrong arrival, or not at all".
//
// Legacy draw path (`makeFaceEdgeWithCrossings`, which the arrangement
// route falls back to when it declines). A bar across a face drawn in two halves, with a dead-end stem
// attached at the middle vertex before the second half: the face's
// threaded loop visits that vertex twice, `splitFace` found it on neither
// the simple loop nor as a degree-1 slit tip, and its `detectFace`
// fallback left F 1 — the face's loop running round one half, the other
// half's half-edges still labeled with the face. Rules 1–17 passed it;
// rule 22 (loop membership) now reports that shape. Matrix:
// `SplitFace.sectorArrival.test.ts`.
describe('regression: a T drawn stem-first across a face did not divide it (legacy draw path) — CLOSED 2026-10-02', () => {
    const drawT = (order: number[], z: number) => {
        const mesh = new HalfEdgeMesh();
        const draw = (a: [number, number], b: [number, number]) => {
            const pa = new Vector3(a[0], a[1], z), pb = new Vector3(b[0], b[1], z);
            sketchDrawSegment(mesh, 
                mesh.findVertexAt(pa, 1e-6) ?? mesh.addVertex(pa),
                mesh.findVertexAt(pb, 1e-6) ?? mesh.addVertex(pb),
            );
        };
        const ring: [number, number][] = [[0, 0], [4, 0], [4, 1], [4, 3], [0, 3], [0, 1]];
        for (let i = 0; i < ring.length; i++) draw(ring[i], ring[(i + 1) % ring.length]);
        const t: [[number, number], [number, number]][] = [[[0, 1], [2, 1]], [[2, 1], [4, 1]], [[2, 1], [2, 2]]];
        for (const i of order) draw(...t[i]);
        return mesh;
    };

    it('half the bar, the stem, then the other half: two faces (z = 1, and z = 0 on the legacy cutter)', () => {
        for (const z of [1, 0]) {
            const mesh = drawT([0, 2, 1], z);
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([8, 9, 2]);
            expect(validateMesh(mesh, undefined, { checkRotationClosure: true })).toEqual([]);
        }
    });

    it('rule 22 reports a face whose labeled half-edges are on none of its loops', () => {
        const mesh = drawT([0, 1, 2], 1);
        expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
        // The undivided T's shape: one face, its loop round one half,
        // the other half's half-edges still naming it.
        const [a, b] = [...mesh.faces.values()];
        for (const h of mesh.getFaceHalfEdges(b)) h.face = a;
        mesh.faces.delete(b.id);
        expect(validateMesh(mesh, undefined, { checkLoopMembership: false })).toEqual([]);
        // On by default since 2026-11-24.
        const errors = validateMesh(mesh);
        expect(errors.some((e) => e.includes('lie on none of its loops'))).toBe(true);
    });
});