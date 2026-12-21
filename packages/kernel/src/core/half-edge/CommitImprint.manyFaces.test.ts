/**
 * The commit imprint's candidate test on a large closed result: a cut a
 * Boolean or the composer rebuilt from a soup makes every face and vertex
 * of the solid a subject (NIST FTC 07's inward push: 27,196 faces). Two
 * closed shells cannot cross by a commit, and a vertex pairs only with a
 * wire-only one, so the test reads neither every face against every face
 * nor every vertex against the spatial index (whose cells are at least 1:
 * on a part a few centimeters across each query returned the whole part).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { loadCommitImprint, type CommitImprintImpl } from './CommitImprintCore';

let impl: CommitImprintImpl;
beforeAll(async () => { impl = (await loadCommitImprint()).COMMIT_IMPRINT_IMPL; }, 60_000);

/** `n × n` small cuboids a little apart, as a part in meters: closed shells, no wires. */
function field(n: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            addCuboidShell(mesh, { min: new Vector3(i * 0.003, j * 0.003, 0), max: new Vector3(i * 0.003 + 0.002, j * 0.003 + 0.002, 0.002) });
        }
    }
    return mesh;
}

describe('commit imprint candidates on a solid made all of subject', () => {
    it('finds nothing to do, and queries the spatial index for no vertex', () => {
        const mesh = field(20);
        const subject = {
            faceIds: [...mesh.faces.keys()],
            vertexIds: [...mesh.vertices.keys()],
            halfEdgeIds: [],
        };
        const query = vi.spyOn(mesh.spatialIndex, 'query');
        const t0 = performance.now();
        expect(impl.hasCandidates(mesh, subject)).toBe(false);
        expect(query).not.toHaveBeenCalled();
        expect(performance.now() - t0).toBeLessThan(20_000);
    });
});
