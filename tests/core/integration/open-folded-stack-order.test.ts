/**
 * Opening a fold made through a stack whose layer order the creases
 * alone do not fix. A 1 × 2 sheet has two corners folded to the front,
 * then a line across the middle folded to the front through every layer.
 * The part of one corner flap that turns over lands on the part of the
 * other that stays; the creases allow it on either side, and the layer
 * order's search took the one under it. The contact check then read the
 * stack's opening (a rigid swing of the moving layers, nothing passing
 * through) as that flap leaving through the other, and stopped at once.
 * The stored fold steps say which order the sheet was folded to
 * (`LayerHistory.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { fold, loadKernel, validate } from '../../../packages/kernel/src/kernel/index';
import { setMeshPostconditionGate } from '../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { foldLayers } from '../../../packages/kernel/src/kernel/experimental';
import { activeMesh } from '../../../packages/kernel/src/core/verbs/VerbCore';
import { kernelQuery } from '../../../packages/kernel/src/core/half-edge/KernelQuery';
import { readFoldSheet } from '../../../packages/kernel/src/core/folding/FoldSheet';
import { foldStepsOn, placeStep } from '../../../packages/kernel/src/core/folding/FoldSequence';
import { flatFoldAngles } from '../../../packages/kernel/src/core/folding/FoldedLayers';
import { layerOrder } from '../../../packages/kernel/src/core/folding/LayerOrder';
import { layerOrderFromSteps } from '../../../packages/kernel/src/core/folding/LayerHistory';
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
    const layer = async (from: number[], to: number[], moving: number[]) => {
        const r = await foldLayers(ctx, { faceIds: faces(), layerFaceIds: faces(), from: [from[0], from[1], 0], to: [to[0], to[1], 0], moving: [moving[0], moving[1], 0], kind: 'to-front' });
        expect(r.ok).toBe(true);
        return r.value!;
    };
    await layer([0.25, 0.25], [0.75, 0.75], [0.7, 0.3]);
    await layer([0.25, 1.25], [0.75, 1.75], [0.3, 1.7]);
    const line = await layer([0.75, 0.75], [0.25, 1.25], [0.65, 1.2]);
    return { ctx, faces, line };
}

describe('opening a stack whose layer order the creases leave open', () => {
    it('the stack swings open with contact on', async () => {
        const { ctx, faces, line } = await stack();
        const across = new Set(line.creaseEdgeIds);
        expect(across.size).toBe(3);
        for (const deg of [170, 120, 60]) {
            const angles = Object.entries(line.angles).map(([edgeId, d]) => ({ edgeId, degrees: across.has(edgeId) ? Math.sign(d) * deg : d }));
            const r = await fold(ctx, { faceIds: faces(), angles }, { whole: true, contact: 'stop' });
            expect(r.ok && r.value!.outcome).toBe('reached');
        }
        expect((await validate(activeMesh(ctx))).ok).toBe(true);
    });

    it('the stored steps put the layers the line moved over those that stayed', async () => {
        const { ctx, faces } = await stack();
        const q = kernelQuery(activeMesh(ctx))!;
        const read = readFoldSheet(q, faces());
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        const sheet = read.sheet;
        const steps = foldStepsOn(q, sheet)!;
        expect(steps).toHaveLength(3);
        // The two groups the last fold (the line) parted: those it moved, seen from panel 0.
        const before = placeStep(sheet, 0, steps[1])!;
        const moved = sheet.panelVertices.map((loop) => loop.some((v) => Math.hypot(before[v * 3] - sheet.positions[v * 3], before[v * 3 + 1] - sheet.positions[v * 3 + 1]) > 1e-6));
        expect(moved.filter(Boolean)).toHaveLength(3);
        const angles = flatFoldAngles(q, sheet)!;
        const up = newellUp(sheet, 0);
        // The line turned one group over onto the other as one piece: every
        // pair across the groups has the same group on top.
        const interleaved = (above: ReadonlyMap<string, number>) => {
            const tops = new Set<boolean>();
            for (const [key, top] of above) {
                const [i, j] = key.split(',').map(Number);
                if (moved[i] !== moved[j]) tops.add(moved[top]);
            }
            return tops.size > 1;
        };
        const plain = layerOrder(sheet, sheet.positions, angles, 0, { up });
        const replayed = layerOrderFromSteps(sheet, sheet.positions, angles, 0, steps, { up });
        if (plain.verdict !== 'order' || replayed.verdict !== 'order') throw new Error('no order');
        // The creases alone allow a moved flap under a flap that stayed.
        expect(interleaved(plain.above)).toBe(true);
        expect(interleaved(replayed.above)).toBe(false);
    });
});

/** Panel `p`'s front at the sheet's positions (Newell's method). */
function newellUp(sheet: { positions: Float64Array; panelVertices: readonly (readonly number[])[] }, p: number): [number, number, number] {
    const loop = sheet.panelVertices[p], P = sheet.positions;
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < loop.length; k++) {
        const a = loop[k] * 3, b = loop[(k + 1) % loop.length] * 3;
        x += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
        y += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
        z += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
    }
    const l = Math.hypot(x, y, z);
    return [x / l, y / l, z / l];
}
