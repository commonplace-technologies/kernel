import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { SnapshotCommand } from '../commands/MeshCommands';
import { MeshHistory } from '../commands/MeshHistory';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { ArrangementRejection, REFUSALS, refuse } from './ArrangementRejection';

// ADR-080 Phase 3 W0 — a gate the plan marks R refuses the gesture
// instead of sending it to the legacy cascade.
describe('ArrangementRejection — the refusal channel', () => {
    it('carries the plan row, a stable tag and a toast-ready message', () => {
        for (const code of Object.keys(REFUSALS) as (keyof typeof REFUSALS)[]) {
            let caught: unknown;
            try { refuse(code); } catch (e) { caught = e; }
            expect(caught).toBeInstanceOf(ArrangementRejection);
            const r = caught as ArrangementRejection;
            expect(r.code).toBe(code);
            expect(r.tag).toBe(`arrangement-${code}`);
            expect(r.message).toMatch(/was not drawn\. \(arrangement-/);
        }
    });

    /** Wires on the sketch plane, one whose halves have lost each other (damaged input, C9). */
    function damagedSketch(): { mesh: HalfEdgeMesh; a: ReturnType<HalfEdgeMesh['addVertex']>; c: ReturnType<HalfEdgeMesh['addVertex']> } {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.makeEdgeVertex(a, new Vector3(1, 0, 0)).vertex;
        const c = mesh.makeEdgeVertex(b, new Vector3(1, 1, 0)).vertex;
        const d = mesh.addVertex(new Vector3(4, 4, 0));
        const broken = mesh.makeEdgeVertex(d, new Vector3(5, 5, 0)).edge;
        broken.twin!.twin = null;
        broken.twin = null;
        return { mesh, a, c };
    }

    it('refuses a draw on a plane holding an edge with a face on one side only', () => {
        const { mesh, a, c } = damagedSketch();
        expect(() => sketchDrawSegment(mesh, a, c)).toThrow(ArrangementRejection);
        try { sketchDrawSegment(mesh, a, c); } catch (e) { expect((e as ArrangementRejection).code).toBe('C9'); }
    });

    it('inside a command, the refusal rolls the gesture back and the history says why', () => {
        const { mesh, a, c } = damagedSketch();
        const cm = new MeshHistory();
        const before = mesh.halfEdges.size;
        expect(cm.execute(new SnapshotCommand(mesh, () => { sketchDrawSegment(mesh, a, c); }, 'Line'))).toBe(false);
        const refusal = cm.lastRefusal();
        expect(refusal?.kind).toBe('threw');
        expect(refusal?.kind === 'threw' ? refusal.error : null).toBeInstanceOf(ArrangementRejection);
        expect(mesh.halfEdges.size).toBe(before);
        expect(cm.getUndoStackSize()).toBe(0);
    });
});
