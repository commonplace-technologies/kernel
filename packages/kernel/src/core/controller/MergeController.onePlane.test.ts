/**
 * Plan 080 P1: one plane test. A merge after an edit joins two faces only
 * when they lie on one plane as the planar arrangement reads it (the
 * cluster plane test, within the coincidence tolerance), so it agrees with
 * the erase's heal and the arrangement's clusters. A merge of facets (a
 * triangle soup rebuilt into faces) keeps its budget, the render
 * deviation: facets that approximate one plane become one face.
 *
 * Two triangles share the ridge (0,0,0)–(0,1,0), their far corners
 * dropped by `drop`: a fold well inside the render deviation of their size
 * and far past the coincidence tolerance.
 */
import { describe, expect, it } from 'vitest';
import { meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { MergeController } from './MergeController';

function folded(drop: number): HalfEdgeMesh {
    const p = [0, 0, 0, 0, 1, 0, -0.5, 0.5, -drop, 0.5, 0.5, -drop];
    return meshGLToHalfEdge({ numProp: 3, vertProperties: new Float64Array(p), triVerts: new Uint32Array([2, 0, 1, 0, 3, 1]) });
}

describe('one plane test for the coplanar merge (plan 080 P1)', () => {
    it('a merge after an edit keeps two faces folded by 1e-4 apart, and every corner where it was', () => {
        const mesh = folded(1e-4);
        new MergeController(mesh).mergeCoplanarFaces();
        expect(mesh.faces.size).toBe(2);
        expect([...mesh.vertices.values()].filter((v) => v.position.z !== 0)).toHaveLength(2);
    });

    it('a merge of facets joins them: they approximate one plane within the render deviation', () => {
        const mesh = folded(1e-4);
        new MergeController(mesh).mergeCoplanarFaces(undefined, undefined, { facets: true });
        expect(mesh.faces.size).toBe(1);
    });

    it('both join two faces in one plane', () => {
        for (const facets of [false, true]) {
            const mesh = folded(0);
            new MergeController(mesh).mergeCoplanarFaces(undefined, undefined, { facets });
            expect(mesh.faces.size).toBe(1);
        }
    });
});
