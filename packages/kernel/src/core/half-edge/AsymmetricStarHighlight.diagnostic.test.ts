/**
 * Selection highlight missing on one face.
 *
 * An asymmetric pentagram (5 lines, one wing much
 * larger than the others) and selected all 6 faces. 5 face fills
 * highlight; 1 (the big upper-left wing, `31e543e0`) doesn't.
 *
 * This test loads that mesh JSON and dry-runs the same
 * tessellation pipeline the host's renderer's selection-
 * highlight pass uses. Whatever fails for 31e543e0 will fail here
 * with the failing face ID in the assertion.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { earcut } from '../math/earcut';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateFaceBoundaryAllLoops } from './EdgeTessellation';
import meshJson from './AsymmetricStarHighlight.fixture.json' with { type: 'json' };

describe('selection highlight pipeline on asymmetric star', () => {
    it('every face produces ≥3 boundary points and ≥1 earcut triangle', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(meshJson);
        expect(mesh.faces.size).toBe(6);

        const results: {
            faceId: string;
            edgeCount: number;
            cornerCount: number;
            outerPts: number;
            triangles: number;
            surfaceKind: string;
            normal: [number, number, number];
        }[] = [];

        for (const face of mesh.faces.values()) {
            const edges = mesh.getFaceHalfEdges(face);
            const cornerVerts = mesh.getFaceVertices(face);
            const allLoops = tessellateFaceBoundaryAllLoops(mesh, face);
            const outer = allLoops.outer.points;

            const normal = cornerVerts.length >= 3
                ? mesh.computePathNormal(cornerVerts)
                : new Vector3(0, 0, 1);
            const ax = Math.abs(normal.x);
            const ay = Math.abs(normal.y);
            const az = Math.abs(normal.z);
            const flat: number[] = [];
            for (const p of outer) {
                if (ax > ay && ax > az) flat.push(p.y, p.z);
                else if (ay > ax && ay > az) flat.push(p.x, p.z);
                else flat.push(p.x, p.y);
            }
            const indices = earcut(flat);

            results.push({
                faceId: face.id,
                edgeCount: edges.length,
                cornerCount: cornerVerts.length,
                outerPts: outer.length,
                triangles: indices.length / 3,
                surfaceKind: face.surface?.kind ?? 'undefined',
                normal: [normal.x, normal.y, normal.z],
            });
        }

        for (const r of results) {
            console.log(
                `Face ${r.faceId.slice(0, 8)}: edges=${r.edgeCount} corners=${r.cornerCount} outerPts=${r.outerPts} triangles=${r.triangles} surface=${r.surfaceKind} normal=(${r.normal.map((x) => x.toFixed(3)).join(',')})`,
            );
        }

        for (const r of results) {
            expect(
                r.outerPts,
                `Face ${r.faceId}: outerPts=${r.outerPts} (< 3 means highlight skips)`,
            ).toBeGreaterThanOrEqual(3);
            expect(
                r.triangles,
                `Face ${r.faceId}: earcut produced 0 triangles (highlight invisible)`,
            ).toBeGreaterThanOrEqual(1);
            expect(
                r.surfaceKind,
                `Face ${r.faceId}: surface undefined (renderer's surface.kind dispatch throws)`,
            ).not.toBe('undefined');
        }
    });
});
