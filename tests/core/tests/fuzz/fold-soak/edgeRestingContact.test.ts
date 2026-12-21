/**
 * Fold hunt find (bucket 5c04ec5640, `PanelContact`): a fold that stopped
 * where a panel came down edge-first on another left one corner of its
 * edge a hair (about 1e-5 of the sheet) below the other panel's plane,
 * the far corners well above it. The contact check that stopped it reads
 * the panel as split while folding (a bent panel's triangles); read back
 * with its bends drawn, the panel is split along the other diagonal, and
 * the triangle along that edge then straddled the plane. The coarser
 * "through" check took a corner only within the contact gap (1e-8 of
 * the sheet) as on the plane, so it read that hair as through too: the
 * next gesture left the pair out of the contact check altogether, and a
 * panel could then be folded down through the one it rested on. The
 * coarser check now takes a corner within its rest
 * (`FOLD_CONTACT_THROUGH_REST`) as on the plane, so the pair is tested
 * at that resolution for the next gesture, not left out.
 */
import { expect, it } from 'vitest';
import { kernelQuery } from '../../../../../packages/kernel/src/core/half-edge/KernelQuery';
import { fold, MeshHistory } from '../../../../../packages/kernel/src/kernel';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { creasePattern, drawCreasePattern } from './foldPatterns';
import { readFoldSheet, type FoldSheet } from '../../../../../packages/kernel/src/core/folding/FoldSheet';
import { PanelContact } from '../../../../../packages/kernel/src/core/folding/PanelContact';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';
import '../../../../../packages/kernel/src/core/arrangement/ArrangementFaceSync';

async function stoppedEdgeOn(): Promise<FoldSheet> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh, new MeshHistory());
    drawCreasePattern(mesh, creasePattern({ kind: 'vertex', odd: [2, 1, 6], even: [1, 1, 1] })!);
    const sheet = () => {
        const q = kernelQuery(mesh)!;
        const r = readFoldSheet(q, q.faceIds());
        if (!r.ok) throw new Error(r.reason);
        return r.sheet;
    };
    const faceIds = () => [...mesh.faces.keys()];
    const first = await fold(ctx, { faceIds: faceIds(), angles: [{ edgeId: sheet().creases[5].edgeId, degrees: -86 }] }, { followMarks: false, contact: 'stop', bend: false });
    expect(first.ok).toBe(true);
    const second = await fold(ctx, { faceIds: faceIds(), angles: [{ edgeId: sheet().creases[0].edgeId, degrees: 160 }] }, { followMarks: false, contact: 'stop', bend: true });
    expect(second.ok && (second.value as { outcome: string }).outcome).toBe('contact');
    return sheet();
}

it('a panel that stopped edge-first on another is not through it, read back however it is split', async () => {
    const s = await stoppedEdgeOn();
    expect(new PanelContact(s).penetrates(s.positions, undefined, true)).toBe(false);
});

it('the next gesture still stops that panel going down through the one it rests on', async () => {
    const s = await stoppedEdgeOn();
    // The panel whose edge rests on the ground panel, and its corner off that edge.
    const panel = s.panelVertices.findIndex((loop) => loop.length === 4 && loop.includes(1) && loop.includes(2) && loop.includes(3));
    expect(panel).toBeGreaterThanOrEqual(0);
    const contact = new PanelContact(s);
    contact.begin(s.positions);
    const down = Float64Array.from(s.positions);
    down[2 * 3 + 2] -= 0.2 * s.scale;
    expect(contact.step(down)).toBe(true);
});
