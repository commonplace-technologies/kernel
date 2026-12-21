/**
 * A flexible fold to a whole state that driving every crease at once does
 * not reach (two flaps folded onto one base meet edge to edge on the way)
 * is folded in turn, as a rigid one is (`FoldSequence.driveToState`): the
 * flaps end stacked, with or without slipping.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { validateMesh } from '../half-edge/MeshValidator';
import { kernelQuery } from '../half-edge/KernelQuery';
import { fold } from '../verbs/foldVerb';
import { activeMesh } from '../verbs/VerbCore';
import { readFoldSheet } from './FoldSheet';
import { drawPattern } from './FoldSheet.testutil';
import { PanelContact } from './PanelContact';

describe('flexible fold to a whole state, in turn', () => {
    beforeEach(() => setMeshPostconditionGate(true));
    afterEach(() => _resetMeshPostconditionGate());

    for (const contact of ['stop', 'slip'] as const) {
        it(`stacks two flaps that meet edge to edge folded together (contact '${contact}'; was contact at ~140°)`, async () => {
            // A base 2 long with a flap 1.5 long at each end, the right one narrower.
            const { mesh } = drawPattern(
                [[-0.5, 0], [1, 0], [3, 0], [3, 0.1], [4.5, 0.1], [4.5, 0.9], [3, 0.9], [3, 1], [1, 1], [-0.5, 1]],
                [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
                [[1, 8], [3, 6]],
            );
            const ctx = meshVerbContext(mesh);
            const q = kernelQuery(mesh)!;
            const read = readFoldSheet(q, q.faceIds());
            if (!read.ok) throw new Error(read.reason);
            const angles = read.sheet.creases.map((c) => ({ edgeId: c.edgeId, degrees: 180 }));
            const r = await fold(ctx, { faceIds: q.faceIds(), angles, whole: true, allowedStrain: 0.03, contact });
            expect(r.value?.outcome).toBe('reached');
            const m = activeMesh(ctx);
            expect(validateMesh(m)).toEqual([]);
            const after = readFoldSheet(kernelQuery(m)!, kernelQuery(m)!.faceIds());
            if (!after.ok) throw new Error(after.reason);
            expect(new PanelContact(after.sheet).penetrates(Float64Array.from(after.sheet.positions))).toBe(false);
        }, 60_000);
    }
});
