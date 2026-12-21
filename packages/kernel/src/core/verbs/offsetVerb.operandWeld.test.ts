/**
 * Offset welds at the size of what it acts on with no weld set, as it does
 * under a host's weld (ADR-083 D2). It welded at the legacy 1e-4 whatever
 * its size: a box 10 µm across, its top pushed in 0.5 µm, was refused
 * (`offset.rejected`), though the same push at 1 m (5 cm) or 1 mm (50 µm)
 * commits. The same case at each scale must come out the same.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../commands/MeshHistory';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { toleranceContext } from '../ToleranceContext';
import { cuboid } from './cuboidVerb';
import { offsetVerb } from './offsetVerb';

describe('Offset with no weld set welds at its own size', () => {
    it.each([1, 1e-3, 1e-5])('a box %s across, its top pushed in 1/20 of that', async (k) => {
        expect(toleranceContext.linearSet).toBe(false);
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        expect((await cuboid(ctx, { base: { shape: 'rectangle', corners: [[0, 0, 0], [k, 0, 0], [k, k, 0], [0, k, 0]] }, height: k })).ok).toBe(true);
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === k))!;
        const pushed = await offsetVerb(ctx, { mode: 'push', faceIds: [top.id], edgeIds: [], vertexIds: [], distance: -k / 20 });
        expect(pushed.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh) / k ** 3).toBeCloseTo(0.95, 9);
    });
});
