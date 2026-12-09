import { describe, expect, it, vi } from 'vitest';
import { Matrix4 } from '../math/linear';
import { MeshHistory, meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { intersect, move, subtract, unite } from './combineVerb';
import { cuboid } from './cuboidVerb';
import { offsetVerb } from './offsetVerb';
import flangeFold from '../half-edge/FrameOutsetFlangeFold.fixture.json' with { type: 'json' };

type P = [number, number, number];
const box = (x: number, size: number) => ({
    base: { shape: 'rectangle' as const, corners: [[x, 0, 0], [x + size, 0, 0], [x + size, size, 0], [x, size, 0]] as [P, P, P, P] },
    height: size,
});
async function solid(x: number, size: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    expect((await cuboid(meshVerbContext(mesh), box(x, size))).ok).toBe(true);
    return mesh;
}
const volume = (mesh: HalfEdgeMesh) => computeMassProperties(mesh).volume;

describe('Booleans and a rigid move as edits on one mesh (plan 132 step 5)', () => {
    it.each([
        ['subtract', subtract, 4],
        ['unite', unite, 12],
        ['intersect', intersect, 4],
    ] as const)('%s edits the mesh in place, validly, and undo puts it back', async (_name, verb, expected) => {
        await loadKernel();
        const mesh = await solid(0, 2);
        const other = await solid(1, 2);
        const history = new MeshHistory();
        const before = JSON.stringify(mesh.toJSON());
        const otherBefore = JSON.stringify(other.toJSON());

        const result = await verb(meshVerbContext(mesh, history), { other });
        expect(result.ok).toBe(true);
        expect(volume(mesh)).toBeCloseTo(expected, 9);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(JSON.stringify(other.toJSON())).toBe(otherBefore);

        expect(history.undo()).toBe(true);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(history.redo()).toBe(true);
        expect(volume(mesh)).toBeCloseTo(expected, 9);
    });

    it('writes the result into the mesh without a JSON round trip', async () => {
        await loadKernel();
        const mesh = await solid(0, 2);
        const other = await solid(1, 2);
        const fromJSON = vi.spyOn(mesh, 'fromJSON');
        const toJSON = vi.spyOn(HalfEdgeMesh.prototype, 'toJSON');
        try {
            const result = await subtract(meshVerbContext(mesh, new MeshHistory()), { other });
            expect(result.ok).toBe(true);
            expect(fromJSON).not.toHaveBeenCalled();
            // The history's first checkpoint of a mesh it has not seen reads it
            // whole; the Boolean's result is never written out.
            expect(toJSON.mock.contexts.filter((m) => m !== mesh)).toEqual([]);
        } finally {
            fromJSON.mockRestore();
            toJSON.mockRestore();
        }
        expect(volume(mesh)).toBeCloseTo(4, 9);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('an operand whose flange folds back onto its face is refused, never answered with the wrong volume (a fuzz find)', async () => {
        await loadKernel();
        // The fuzzer's boxes, turned 45° about z. A 3 × 0.5 × 0.5 box whose bottom face is
        // inset 1.5 outward: the ring lies in the bottom's plane, folded back onto the face
        // grown under it.
        const turned = (o: P, w: number, d: number): [P, P, P, P] => {
            const c = Math.SQRT1_2;
            const ax: P = [w * c, w * c, 0];
            const ay: P = [-d * c, d * c, 0];
            const at = (i: number, j: number): P => [o[0] + i * ax[0] + j * ay[0], o[1] + i * ax[1] + j * ay[1], o[2]];
            return [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
        };
        const mesh = new HalfEdgeMesh();
        expect((await cuboid(meshVerbContext(mesh), { base: { shape: 'rectangle', corners: turned([1, 1.5, 1], 3, 0.5) }, height: 0.5 })).ok).toBe(true);
        const bottom = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
        // Offset now refuses this outset (`offset.frame-outset-off-face`), and the kernel op
        // builds no fold since 2026-11-26 (`outsetFrame`). A document saved before carries
        // it: the fixture is that op's old result, saved.
        const inset = await offsetVerb(meshVerbContext(mesh), { mode: 'inset', faceIds: [bottom.id], edgeIds: [], vertexIds: [], distance: -1.5 });
        expect(inset.error?.code).toBe('offset.frame-outset-off-face');
        expect(mesh.offsetFace(bottom, -1.5)).toBeNull();
        mesh.fromJSON(flangeFold as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        const before = JSON.stringify(mesh.toJSON());
        // A box above it: they share no volume. The BSP engine returned this box whole.
        const above = new HalfEdgeMesh();
        expect((await cuboid(meshVerbContext(above), { base: { shape: 'rectangle', corners: turned([2.5, 0, 2.5], 0.5, 2) }, height: 2 })).ok).toBe(true);

        const result = await intersect(meshVerbContext(mesh, new MeshHistory()), { other: above });
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('invalid-operand');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('a Boolean with nothing to return is refused with the Boolean\'s reason, and the mesh is as it was', async () => {
        await loadKernel();
        const mesh = await solid(0, 1);
        const before = JSON.stringify(mesh.toJSON());
        const history = new MeshHistory();
        const far = await intersect(meshVerbContext(mesh, history), { other: await solid(10, 1) });
        expect(far.ok).toBe(false);
        expect(['disjoint', 'empty-result']).toContain(far.error?.code);
        const self = await subtract(meshVerbContext(mesh, history), { other: mesh });
        expect(self.error?.code).toBe('same-operand');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(history.canUndo()).toBe(false);
    });

    it('move carries the solid rigidly and refuses a scale', async () => {
        const mesh = await solid(0, 2);
        const history = new MeshHistory();
        const ctx = meshVerbContext(mesh, history);
        const turn = new Matrix4().makeRotationZ(Math.PI / 3).setPosition(5, -2, 1);
        expect((await move(ctx, { matrix: turn })).ok).toBe(true);
        expect(volume(mesh)).toBeCloseTo(8, 9);
        expect(computeMassProperties(mesh).centroid?.[2]).toBeCloseTo(2, 9);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);

        const scaled = await move(ctx, { matrix: new Matrix4().makeScale(2, 2, 2) });
        expect(scaled.ok).toBe(false);
        expect(scaled.error?.code).toBe('not-rigid');
        expect(volume(mesh)).toBeCloseTo(8, 9);
        expect(history.undo()).toBe(true);
        expect(computeMassProperties(mesh).centroid?.[2]).toBeCloseTo(1, 9);
    });
});
