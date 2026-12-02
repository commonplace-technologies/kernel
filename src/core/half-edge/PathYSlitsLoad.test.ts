/**
 * A saved document with ADR-058 Path Y slits loads under
 * ADR-109 phase 4.
 *
 * The fixture is the mesh JSON of a saved document (2026-05-22): what `Draw Arc × 4` produced on a dense arc
 * tangle — 15 vertices, 36 half-edges, 3 faces, one face carrying 26
 * labeled half-edges threaded through its outer loop. The validator's
 * rule 13 used to report that face as a figure-eight; an earlier fix corrected it
 * by teaching `isLoopSimple` to skip labeled slits.
 *
 * Since ADR-109 phase 4 a slit is a wire in the vertex rings and in no face
 * loop, and Path Y's label is gone. The load migration (`HalfEdgeMeshIO`
 * 5c) un-threads every labeled slit and re-sorts the vertex rings it
 * touches, so the face loops are boundaries in the data: no rule-13 report,
 * and every loop is simple without any slit allowance.
 */
import { describe, it, expect } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { isDetachedWire } from './VertexRing';
import meshJson from './PathYSlitsLoad.fixture.json' with { type: 'json' };

describe('the fixture (Path Y slits) loads with its slits detached', () => {
    it('the labeled half-edges are detached wires, and the validator is clean', () => {
        const labelled = (meshJson as { halfEdges: Array<{ id: string; innerLoopMembership?: number }> }).halfEdges
            .filter((e) => typeof e.innerLoopMembership === 'number');
        expect(labelled.length).toBeGreaterThan(20);

        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(meshJson);
        expect(mesh.vertices.size).toBe(15);
        expect(mesh.halfEdges.size).toBe(36);
        expect(mesh.faces.size).toBe(3);
        // Each labeled half-edge is a wire now, or (a slit Path Y left
        // threaded though it closed a region) a boundary between two faces.
        for (const e of labelled) {
            const h = mesh.halfEdges.get(e.id)!;
            const boundary = !!h.face && !!h.twin?.face && h.face !== h.twin.face;
            expect(isDetachedWire(h) || boundary, e.id).toBe(true);
        }
        // No edge has the same face on both sides.
        for (const h of mesh.halfEdges.values()) expect(h.face !== null && h.twin?.face === h.face).toBe(false);
        // Rule 20 apart: the saved document carries a fold, face 2d6362e0
        // covering the outside of its two neighbors (signed area −2 against
        // their +1.09 and +0.91; `SlitLoadMigration.fixtures.test.ts`
        // CARRIED_DEFECTS). The load keeps it as saved, and rule 20 reports it.
        expect(validateMesh(mesh, undefined, { checkLoopMembership: true, checkFaceLiveness: true, checkCoplanarFold: false })).toEqual([]);
        expect(validateMesh(mesh).filter((e) => e.includes('zero-dihedral fold'))).toHaveLength(2);
    });

    it('isLoopSimple returns true on every face of the fixture mesh', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(meshJson);
        for (const face of mesh.faces.values()) {
            if (face.outerLoop) expect(mesh.isLoopSimple(face.outerLoop)).toBe(true);
        }
    });

    it('a save of the loaded document carries no Path Y label and round-trips byte for byte', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(meshJson);
        const saved = mesh.toJSON();
        expect(JSON.stringify(saved)).not.toContain('innerLoopMembership');
        const again = new HalfEdgeMesh();
        again.fromJSON(saved);
        expect(JSON.stringify(again.toJSON())).toBe(JSON.stringify(saved));
    });
});
