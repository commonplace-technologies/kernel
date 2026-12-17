/**
 * The Offset verb's wall on developable sheets (`OffsetWallDevelopable`):
 * a sheet from Make Developable takes its wall as one undo step, and so
 * does a Developable Brush chain (`OffsetWallDevelopableChain`).
 */
import { describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { developableBrush, developableBrushParams, makeDevelopable, makeDevelopableParams } from './developableVerb';
import { offsetParams, offsetVerb } from './offsetVerb';

describe('Offset wall verb on developable sheets', () => {
    const doc = () => {
        const mesh = new HalfEdgeMesh();
        return { mesh, ctx: meshVerbContext(mesh) };
    };
    const wall = (ctx: ReturnType<typeof meshVerbContext>, faceIds: string[], distance: number) =>
        offsetVerb(ctx, offsetParams.parse({ mode: 'wall', faceIds, distance }));

    it('a sheet from Make Developable: the wall is one undo step and keeps the sheet selected', async () => {
        const { mesh, ctx } = doc();
        const made = await makeDevelopable(ctx, makeDevelopableParams.parse({
            kind: 'rail',
            rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0.5], [3, 0, 1]], family: { kind: 'cylindrical', offset: [0, 0, 2] },
        }));
        expect(made.ok).toBe(true);
        const [sheet] = [...mesh.faces.keys()];
        const r = await wall(ctx, [sheet], 0.07);
        expect(r.error).toBeUndefined();
        expect(r.value?.ids).toEqual([sheet]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(6);
        ctx.commandManager.undo();
        expect([...mesh.faces.keys()]).toEqual([sheet]);
    });

    it('a Developable Brush chain takes its wall on the cone\'s outer side as one undo step, and the inner side is refused', async () => {
        const { mesh, ctx } = doc();
        // A cylinder piece, then a cone piece, sharing a ruling (`DevelopableChain.testutil` cylinderThenCone).
        const brush = await developableBrush(ctx, developableBrushParams.parse({
            railA: [[0, 0, 0], [2 / 3, 0, 0], [4 / 3, 4 / 3, 0], [2, 4, 0]],
            railB: [[0, 0, 1], [1 / 3, 0, 1], [2 / 3, 1 / 3, 1], [1, 1, 1]],
        }));
        expect(brush.value?.kind).toBe('chain');
        const ids = brush.value!.faceIds;
        const inner = await wall(ctx, ids, -0.05);
        expect(inner.ok).toBe(false);
        expect(inner.error?.message).toMatch(/^Offset: on this side of the sheet a cone piece's offset folds over itself.*other side/);
        expect([...mesh.faces.keys()]).toEqual(ids);
        const r = await wall(ctx, ids, 0.05);
        expect(r.error).toBeUndefined();
        expect(r.value?.ids).toEqual(ids);
        expect(validateMesh(mesh)).toEqual([]);
        // The two pieces, their copies, a wall over each of the five free
        // edges, and the cone of normals over the cone's lifted apex.
        expect(mesh.faces.size).toBe(2 + 2 + 5 + 1);
        ctx.commandManager.undo();
        expect([...mesh.faces.keys()]).toEqual(ids);
    });
});
