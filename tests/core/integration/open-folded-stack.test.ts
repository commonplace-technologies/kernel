/**
 * Opening a fold made through a folded stack. A 1 × 2 sheet is folded in
 * half (`foldLayers`), then folded again across both layers; the second
 * line is a crease in each layer, shut one at +180° and the other at
 * −180°, and the first line's two halves are shut on opposite sides too.
 * Opening the second line part way is paper's ordinary move (the stack
 * swings open as one), and `fold` must reach it. Each shut crease reads
 * ±180° alike from the panels; its stored steps say the side, and the
 * drive starts from that side, or a crease shut at −180° heading for
 * −170° reads as a turn the long way round from +180° and the drive locks.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { fold, loadKernel, validate } from '../../../packages/kernel/src/kernel/index';
import { setMeshPostconditionGate } from '../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { foldLayers } from '../../../packages/kernel/src/kernel/experimental';
import { activeMesh } from '../../../packages/kernel/src/core/verbs/VerbCore';
import { meshVerbContext } from '../../../packages/kernel/src/core/kernelApi';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

async function stack() {
    await loadKernel();
    setMeshPostconditionGate(true);
    const mesh = new HalfEdgeMesh();
    const P = [[0, 0], [1, 0], [1, 2], [0, 2]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(P[i], P[(i + 1) % 4]);
    const ctx = meshVerbContext(mesh);
    const faces = () => [...activeMesh(ctx).faces.keys()];
    const half = await foldLayers(ctx, { faceIds: faces(), layerFaceIds: faces(), from: [0.5, 0, 0], to: [0.5, 2, 0], moving: [0.8, 1, 0], kind: 'to-front' });
    expect(half.ok).toBe(true);
    const across = await foldLayers(ctx, { faceIds: faces(), layerFaceIds: faces(), from: [0, 1, 0], to: [1, 1, 0], moving: [0.3, 1.5, 0], kind: 'to-front' });
    expect(across.ok).toBe(true);
    return { ctx, faces, value: across.value! };
}

describe('opening a fold made through a stack', () => {
    it('the second line opens with the stack, whichever side each layer shut to', async () => {
        const { ctx, faces, value } = await stack();
        const line = value.creaseEdgeIds;
        expect(line).toHaveLength(2);
        expect(Math.sign(value.angles[line[0]])).toBe(-Math.sign(value.angles[line[1]]));
        for (const deg of [170, 120, 90]) {
            const r = await fold(ctx, { faceIds: faces(), angles: line.map((edgeId) => ({ edgeId, degrees: Math.sign(value.angles[edgeId]) * deg })) }, { followMarks: false });
            expect(r.ok && r.value!.outcome).toBe('reached');
        }
        expect((await validate(activeMesh(ctx))).ok).toBe(true);
    });

    it('a whole state with every crease named reaches too', async () => {
        const { ctx, faces, value } = await stack();
        const line = new Set(value.creaseEdgeIds);
        const angles = Object.entries(value.angles).map(([edgeId, d]) => ({ edgeId, degrees: line.has(edgeId) ? Math.sign(d) * 90 : d }));
        const r = await fold(ctx, { faceIds: faces(), angles }, { whole: true });
        expect(r.ok && r.value!.outcome).toBe('reached');
    });
});
