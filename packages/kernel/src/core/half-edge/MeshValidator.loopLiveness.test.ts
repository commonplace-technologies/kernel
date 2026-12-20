/**
 * Validator rule 16 — loop liveness: every half-edge reachable from a
 * face's loop roots must exist in `mesh.halfEdges`.
 *
 * Detector-gap close: rules 2/3 walk `.next` through OBJECT pointers
 * and never consult map membership, so a loop threading through a
 * DELETED half-edge (evicted from the map, stale `.next` re-entering
 * live edges and closing) passed the validator silently. The earlier `killEdge` monogon corruption produced exactly this state and
 * `validateMesh` reported CLEAN — the motivating pin for the ADR-080
 * W13 production postcondition, whose refusals are only as good as the
 * validator's detection.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

function makeQuadFace(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    return mesh;
}

describe('MeshValidator rule 16 — loop liveness', () => {
    it('clean meshes pass', () => {
        expect(validateMesh(makeQuadFace())).toEqual([]);
    });

    it('flags an outer loop threading through a map-evicted half-edge', () => {
        const mesh = makeQuadFace();
        const face = [...mesh.faces.values()][0];
        const dead = face.outerLoop!;
        // Evict from the map WITHOUT unsplicing — the loop still closes
        // through the object pointer (the killEdge-monogon signature).
        mesh.halfEdges.delete(dead.id);
        // The dead edge's vertex pointers may still resolve; the loop
        // itself still closes. Pre-rule-16 this could validate clean.
        const errors = validateMesh(mesh);
        expect(
            errors.some(e =>
                e.includes(`outer loop half-edge ${dead.id} not found`),
            ),
        ).toBe(true);
    });

    it('flags an inner loop threading through a map-evicted half-edge', () => {
        const mesh = makeQuadFace();
        const face = [...mesh.faces.values()][0];
        // Fabricate a minimal inner-loop root that is not in the map —
        // the membership check must fire on inner loops too.
        const ghost = {
            id: 'ghost-inner',
            vertex: [...mesh.vertices.values()][0],
            twin: null,
            next: null,
            prev: null,
            face,
            curve: { type: 'line' as const },
        };
        ghost.next = ghost as never; // self-loop so the walk terminates
        face.innerLoops.push(ghost as never);

        const errors = validateMesh(mesh);
        expect(
            errors.some(e => e.includes('inner loop 0 half-edge ghost-inner not found')),
        ).toBe(true);
    });
});
