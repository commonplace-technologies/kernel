// Regression for docs/limitations/retired/adr-100-phase-1-a-move-that-would-bend-a-flat-face-re-solves-one-ring.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { resolveMoveBend } from '../BendResolve';
import { FRAMES as BEND_FRAMES, box as bendBox, round } from '../PlaneResolve.testutil';
import { D as bendDelta, holedBox, house as bendHouse, roofedBox, vertexAt as bendVertexAt } from '../BendResolve.testutil';

// ---------------------------------------------------------------------------
// ADR-100 Phase 1 — the bend re-solve's scope
// ---------------------------------------------------------------------------
// The limitations list: "ADR-100 Phase 1 — a Move that would bend a flat face re-solves
// one ring of flat, degree-3 geometry; everything else is refused, typed".
describe('regression: ADR-100 Phase 1 — a bending Move re-solves one ring of flat faces; degree > 3, holes and curved neighbors are refused', () => {
    // Rotated, tilted and off-origin: an axis-aligned box hides plane-fit errors.
    const f = BEND_FRAMES[1];
    const reasonOf = (m: HalfEdgeMesh, ids: string[], d: Vector3): string => {
        const pristine = JSON.stringify(m.toJSON());
        const r = resolveMoveBend(m, ids, d);
        // Whatever the answer, the mesh is as it was.
        expect(JSON.stringify(m.toJSON())).toBe(pristine);
        return r.kind === 'refused' ? r.rejection.reason : r.kind;
    };

    it('positive control: a box corner lifted off its top is re-solved, and the top stays one plane', () => {
        const m = bendBox(f);
        const v = bendVertexAt(m, f, 1, 1, 1);
        const r = resolveMoveBend(m, [v.id], bendDelta(f, 0, 0, 0.3));
        expect(r.kind).toBe('resolved');
        if (r.kind !== 'resolved') return;
        for (const [id, p] of r.positions) m.vertices.get(id)!.position.copy(p);
        expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
        for (const face of m.faces.values()) expect(m.isFaceOuterLoopPlanar(face, 1e-9)).toBe(true);
    });

    it('retired 2026-10-26 (Phase 2): four planes at a corner stay one point, so the pyramid-roofed box corner re-solves', () => {
        const m = roofedBox(f);
        expect(reasonOf(m, [bendVertexAt(m, f, 1, 1, 0).id], bendDelta(f, 0.3, 0, 0))).toBe('resolved');
    });

    it('retired 2026-10-26 (Phase 2): a face with a hole changes plane with it', () => {
        const m = holedBox(f);
        expect(reasonOf(m, [bendVertexAt(m, f, 1, 1, 1).id], bendDelta(f, 0, 0, 0.3))).toBe('resolved');
    });

    it('curved-neighbor: a cone cap\'s corner lifted off its ruling (D5; a flat face with an arc edge holds or tilts on a cylinder since 2026-11-28, on a cone since 2026-11-29)', () => {
        const m = round(f, false, 0.5);
        expect(reasonOf(m, [bendVertexAt(m, f, 0.5, 0, 1).id], bendDelta(f, 0, 0, 0.3))).toBe('curved-neighbor');
    });

    it('positive control: a roof plane slid along the ridge keeps its shape and leans the gables (Q2, decision 2026-10-17)', () => {
        const m = bendHouse(f);
        const roof = [...m.faces.values()].find((face) => {
            const vs = m.getFaceVertices(face, 'outer');
            return vs.length === 4 && vs.includes(bendVertexAt(m, f, 0, 0, 2)) && vs.includes(bendVertexAt(m, f, 1, 0, 1));
        })!;
        const ids = m.getFaceVertices(roof, 'outer').map((v) => v.id);
        // Refused `nothing-to-move` until the ruling (Option A held the
        // gables, so a face slid in its own plane could not move).
        expect(reasonOf(m, ids, bendDelta(f, 0, 0.5, 0))).toBe('resolved');
        // Along its own normal the same face bends nothing: the plain translate.
        expect(reasonOf(m, ids, bendDelta(f, 0.2, 0, 0.2))).toBe('translate');
    });
});
