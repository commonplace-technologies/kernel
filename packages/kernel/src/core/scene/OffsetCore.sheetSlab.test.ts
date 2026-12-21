/**
 * A push on a loose freeform sheet (a curved face with nothing joined to
 * any of its edges: a drawn patch, or a sheet of an imported surface
 * model such as ABC 00067440) makes a slab. The sheet and a copy of it
 * moved straight out along its facing direction bound it, with a ruled
 * wall along each edge: the rigid shift a freeform face on a solid gets
 * (decision 2026-11-18), on a face with no solid behind it (decision
 * 2026-12-21). Pulled out, the face moves and its back stays; pushed in,
 * the back moves and the face stays. A sheet that turns back over itself
 * along the push is refused, the mesh as it was.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { bicubicPatch } from '../verbs/bicubicPatchVerb';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';

type P = [number, number, number];

/** A dome-like patch over the unit square, rising to 0.35 along x, lower toward y = 1. */
const DOME: P[] = [];
for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) DOME.push([i / 3, j / 3, 0.35 * Math.sin((Math.PI * i) / 3) * (1 - (0.5 * j) / 3)]);

/** An arch whose sides lean out past upright: seen from above, its ends face down. */
const ARCH: P[] = [];
for (const [x, z] of [[0, 0], [-0.6, 1.6], [1.6, 1.6], [1, 0]]) for (let j = 0; j < 4; j++) ARCH.push([x, j / 3, z]);

async function sheet(controls: readonly P[], trimmed = false, offsetX = 0): Promise<{ ctx: MeshHostContext; face: Face }> {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const r = await bicubicPatch(ctx, { kind: 'bicubic', controls: controls.map(([x, y, z]) => [x + offsetX, y, z]), weights: Array(16).fill(1) });
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    const mesh = activeMesh(ctx);
    const face = [...mesh.faces.values()].at(-1)!;
    // As an imported sheet is held: the trimmed patch of its surface.
    if (trimmed && face.surface.kind === 'rational-bezier-bicubic-patch') face.surface = { kind: 'trimmed-patch', patch: face.surface, reversed: false };
    return { ctx, face };
}

const meanZ = (mesh: HalfEdgeMesh, face: Face): number => {
    const vs = mesh.getFaceVertices(face);
    return vs.reduce((s, v) => s + v.position.z, 0) / vs.length;
};

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('Offset (push) — a loose freeform sheet becomes a slab', () => {
    describe.each([['a drawn patch', false], ['a trimmed patch, as imported', true]] as const)('%s', (_, trimmed) => {
        it('pulled out: the face moves out, its back stays where the sheet was', async () => {
            const { ctx, face } = await sheet(DOME, trimmed);
            const id = face.id;
            const r = await pushFaceVerb(ctx, { faceId: id, distance: 0.25 });
            expect(r.ok).toBe(true);
            const mesh = activeMesh(ctx);
            expect(validateMesh(mesh)).toEqual([]);
            expect(mesh.faces.size).toBe(6);
            expect(computeSignedVolume(mesh)).toBeGreaterThan(0.2);
            const moved = mesh.faces.get(id)!;
            expect(meanZ(mesh, moved)).toBeGreaterThan(0.2);
            const back = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch' && f !== moved)!;
            expect(back.surface.kind === 'trimmed-patch' && back.surface.reversed).toBe(true);
            expect(meanZ(mesh, back)).toBeCloseTo(0, 9);
            expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled')).toHaveLength(4);
        }, 60_000);

        it('pushed in: the back moves, the face stays where it was', async () => {
            const { ctx, face } = await sheet(DOME, trimmed);
            const id = face.id;
            const r = await pushFaceVerb(ctx, { faceId: id, distance: -0.25 });
            expect(r.ok).toBe(true);
            const mesh = activeMesh(ctx);
            expect(validateMesh(mesh)).toEqual([]);
            expect(mesh.faces.size).toBe(6);
            expect(computeSignedVolume(mesh)).toBeGreaterThan(0.2);
            expect(meanZ(mesh, mesh.faces.get(id)!)).toBeCloseTo(0, 9);
        }, 60_000);
    });

    it('leaves the other sheets of the model as they were', async () => {
        const { ctx, face } = await sheet(DOME, true);
        const other = await bicubicPatch(ctx, { kind: 'bicubic', controls: DOME.map(([x, y, z]) => [x + 2, y, z]), weights: Array(16).fill(1) });
        expect(other.ok).toBe(true);
        const r = await pushFaceVerb(ctx, { faceId: face.id, distance: 0.25 });
        expect(r.ok).toBe(true);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(7);
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch')).toHaveLength(1);
    }, 60_000);

    it('refuses a sheet that turns back over itself along the push, and leaves it as it was', async () => {
        const { ctx, face } = await sheet(ARCH);
        const before = JSON.stringify(activeMesh(ctx).toJSON());
        const r = await pushFaceVerb(ctx, { faceId: face.id, distance: 0.25 });
        expect(r.ok).toBe(false);
        expect(r.ok ? null : r.error.code).toBe('offset.patch-push-refused');
        expect(JSON.stringify(activeMesh(ctx).toJSON())).toBe(before);
    }, 60_000);
});
