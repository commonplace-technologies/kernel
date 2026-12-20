/**
 * ADR-100 Phase 3 (Q4) for a corner of more than four faces
 * (`BendCornerTree.ts`): a corner whose planes will not meet becomes a
 * tree of corners, each where three planes meet, joined by new edges.
 * Before 2026-11-29 it was refused `needs-new-edge`.
 */
import { describe, expect, it } from 'vitest';
import type { HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { FRAMES, type Frame } from './PlaneResolve.testutil';
import { D, kiteRoof, vertexAt } from './BendResolve.testutil';
import { validateMesh } from './MeshValidator';
import { planarStraightNormal } from './PlaneResolve';
import { resolveMoveBend } from './BendResolve';
import { applyBendEdits } from './BendEdits';

const c = Math.cos(Math.PI / 5), h = 2 - c * c;
const deg = (k: number): number => (Math.PI * k) / 180;
/** The kite of the roof at the wall corner at 144°: that corner and the two raised middles beside it. */
const kite = (m: HalfEdgeMesh, f: Frame): Vertex[] => [
    vertexAt(m, f, Math.cos(deg(144)), Math.sin(deg(144)), 1),
    vertexAt(m, f, c * Math.cos(deg(108)), c * Math.sin(deg(108)), h),
    vertexAt(m, f, -c, 0, h),
];

describe.each(FRAMES)('a corner of five faces that cannot stay one point splits into a tree — $name', (f) => {
    it.each([[0, 0.06, -0.034], [0, 0.1, -0.05], [0.02, 0.15, -0.1]] as const)('one kite moved by (%s, %s, %s): the apex becomes three corners joined by two new edges', (x, y, z) => {
        const m = kiteRoof(f);
        expect(validateMesh(m, '+1')).toEqual([]);
        const pristine = JSON.stringify(m.toJSON());
        const ids = kite(m, f).map((v) => v.id);
        const r = resolveMoveBend(m, ids, D(f, x, y, z));
        expect(JSON.stringify(m.toJSON())).toBe(pristine);
        expect(r.kind).toBe('resolved');
        if (r.kind !== 'resolved') return;
        expect(r.splits).toHaveLength(2);
        const apex = vertexAt(m, f, 0, 0, 2);
        expect(r.splits!.every((s) => s.vertexId === apex.id)).toBe(true);
        const before = { v: m.vertices.size, e: m.halfEdges.size, f: m.faces.size };
        applyBendEdits(m, r);
        for (const [id, p] of r.positions) m.vertices.get(id)?.position.copy(p);
        // Two MEVs: two more corners and two more edges, no face made or lost.
        expect({ v: m.vertices.size, e: m.halfEdges.size, f: m.faces.size }).toEqual({ v: before.v + 2, e: before.e + 4, f: before.f });
        for (const face of m.faces.values()) expect(planarStraightNormal(m, face), `face ${face.id} is flat`).not.toBeNull();
        expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
    });
});
