/**
 * A frame inset of a face with a hole: the hole passes to the inner face
 * when the inset outline holds it clear inside, and the inset is refused
 * as too far (`offset.frame-inset-too-far`, naming the most the face
 * allows) when the frame would reach it. Before, `offsetFace` deleted the
 * face and left its hole naming it (`offset.invalid-result`).
 */
import { describe, expect, it } from 'vitest';
import { FuzzDocument, runStep, type VerbStep } from './VerbFuzzer';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';

/** A 1.5 × 1.5 face at y = 1 with a hole where a turned bar runs through it. */
const HOLED: VerbStep[] = [
    { op: 'box', root: false, at: [2, 2, 2], size: [3, 1, 3], turn: 0, jitter: 0 },
    { op: 'box', root: false, at: [3, 1, 3], size: [1, 3, 1], turn: 1, jitter: 0 },
    { op: 'combine', kind: 'unite', a: 0, b: 0 },
];

async function holedFace(): Promise<FuzzDocument> {
    const doc = new FuzzDocument();
    for (const step of HOLED) expect((await runStep(doc, step))?.result.ok).toBe(true);
    const { face } = doc.faces()[0];
    expect(face.innerLoops.length).toBe(1);
    return doc;
}

describe('frame inset of a face with a hole', () => {
    it('passes the hole to the inner face when the inset holds it', async () => {
        const doc = await holedFace();
        const { mesh } = doc.faces()[0];
        // reach 2: a quarter step, 0.125 (the hole is 0.21 in from the outline).
        const ran = await runStep(doc, { op: 'offset', mode: 'inset', face: 0, steps: 1, reach: 2 });
        expect(ran?.result.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const holed = [...mesh.faces.values()].filter((f) => f.innerLoops.length > 0);
        expect(holed.length).toBe(1);
        for (const h of mesh.getFaceHalfEdges(holed[0], 'all')) expect(h.face).toBe(holed[0]);
    });

    it('refuses an inset whose frame would reach the hole, naming the most the face allows', async () => {
        const doc = await holedFace();
        const before = doc.saved();
        const ran = await runStep(doc, { op: 'offset', mode: 'inset', face: 0, steps: 1, reach: 0 });
        expect(ran?.result.ok).toBe(false);
        expect(ran?.result.error?.code).toBe('offset.frame-inset-too-far');
        expect(ran?.result.error?.message).toMatch(/cross an opening in the face\. The most this face allows is about 0\.21/);
        expect(doc.saved()).toBe(before);
    });
});
