/**
 * A push in a model whose solids run through each other (Thingi10K 112421):
 * the push joins the pushed solid to the one it runs into. What both held was
 * counted twice before and once after, so the model's volume falls although
 * nothing of it is lost.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { findSolidShells } from '../half-edge/DisjointShells';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel, offset } from '../../kernel/index';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

describe('a face inside another solid of the model, pushed out', () => {
    it('out of its far side: the two are joined, and nothing is lost', async () => {
        // A bar 1 square from x = 0 to 3, its end 1 deep in a block from x = 2 to 5.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 1, 1), max: new Vector3(3, 2, 2) });
        addCuboidShell(mesh, { min: new Vector3(2, 0, 0), max: new Vector3(5, 3, 3) });
        const end = [...mesh.faces.values()].find((f) => (flatFaceNormal(mesh, f)?.normalize().x ?? 0) > 0.5 && mesh.getFaceVertices(f, 'outer').every((v) => v.position.x === 3))!;
        expect(computeSignedVolume(mesh)).toBeCloseTo(3 + 27, 9);
        expect((await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [end.id], distance: 2.5 })).ok).toBe(true);
        expect(findSolidShells(mesh).solids.length).toBe(1);
        // 2 of the bar short of the block, the block, and 0.5 out of its far side: less than the 30 counted before.
        expect(computeSignedVolume(mesh)).toBeCloseTo(2 + 27 + 0.5, 9);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
    });
});
