/**
 * Fold fuzz find (multi-crease fuzzer, 2026-11-25; `PanelContact`): a fold that stopped
 * where two panels meet, read back for the next fold, was seen as already
 * passing through. Each panel was triangulated from its outline as seen
 * along an axis, and a folded panel seen from its back turned the other
 * way, so earcut chose other diagonals; at a panel resting on another the
 * two triangulations disagreed. `planFold` then took the sheet as through
 * itself and turned the contact check off, and the next fold carried the
 * panel through. A panel now triangulates the same way flat and folded.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { kernelQuery } from '../../../../../packages/kernel/src/core/half-edge/KernelQuery';
import { fold, MeshHistory } from '../../../../../packages/kernel/src/kernel';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { creasePattern, drawCreasePattern } from './foldPatterns';
import { readFoldSheet } from '../../../../../packages/kernel/src/core/folding/FoldSheet';
import { PanelContact } from '../../../../../packages/kernel/src/core/folding/PanelContact';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';
import '../../../../../packages/kernel/src/core/arrangement/ArrangementFaceSync';

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

it('a fold that stopped at contact, folded again, stops there: the panel resting on another does not pass through it', async () => {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh, new MeshHistory());
    drawCreasePattern(mesh, creasePattern({ kind: 'miura', nx: 3, ny: 3, shift: 0.4 })!);
    const sheet = () => {
        const q = kernelQuery(mesh)!;
        const r = readFoldSheet(q, q.faceIds());
        if (!r.ok) throw new Error(r.reason);
        return r.sheet;
    };
    const crease = (k: number) => {
        const cs = sheet().creases.filter((c) => !c.virtual);
        return cs[k % cs.length].edgeId;
    };
    const faceIds = () => [...mesh.faces.keys()];
    // The miura's panels all have one area, so the default ground (the
    // largest panel) is a tie that rounding breaks. Name the panels that
    // held still when this case was found, so the sheet stands where it did.
    const ground = (k: number) => kernelQuery(mesh)!.faceIds()[k];
    // Fold one crease shut, its panels bending (the fuzzer's minimal case).
    const shut = await fold(ctx, { faceIds: faceIds(), angles: [{ edgeId: crease(17), degrees: 180 }], groundFaceId: ground(8) }, { followMarks: false, bend: true });
    expect(shut.ok && shut.value!.outcome).toBe('reached');
    const flatContact = new PanelContact(sheet());
    // Then another until a panel comes to rest on one beside it. (Driven
    // to -90°, it stops at about -45°. It once stopped at -6°: the crease
    // shut above was read as shut to -180° from the panels, not to +180°
    // as its stored steps say, and the panel met that layer on the wrong
    // side.)
    const edge = crease(62);
    const rest = await fold(ctx, { faceIds: faceIds(), angles: [{ edgeId: edge, degrees: -90 }], groundFaceId: ground(2) }, { followMarks: false });
    expect(rest.ok && rest.value!.outcome).toBe('contact');
    // Read back, it is not through itself...
    const resting = sheet();
    expect(new PanelContact(resting).penetrates(resting.positions)).toBe(false);
    // ...so folding on stops there, and nothing passes through.
    const on = await fold(ctx, { faceIds: faceIds(), angles: [{ edgeId: edge, degrees: -150 }], groundFaceId: ground(5) }, { followMarks: false });
    if (on.ok) expect(on.value!.outcome).toBe('contact');
    else expect(on.error?.code).toBe('contact');
    const after = sheet();
    expect(flatContact.penetrates(after.positions)).toBe(false);
});
