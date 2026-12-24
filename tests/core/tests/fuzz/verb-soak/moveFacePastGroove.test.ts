/**
 * One face moved in place past where a face beside it closes up (fuzz hunt
 * find: a box's top moved down past the crest of a half-cylinder groove cut
 * up into it). Owner decision 2026-12-23: a move, as a push, keeps going,
 * the faces beside holding their planes, so the top moved past the crest
 * leaves what a push of it leaves.
 * Before, the move was refused ("These faces cannot be moved together").
 */
import { describe, expect, it } from 'vitest';
import { runVerbSequence, type VerbStep } from './VerbFuzzer';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { offsetParams, offsetVerb } from '../../../../../packages/kernel/src/core/verbs/offsetVerb';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/commands/MeshHistory';

// A 5 × 4 × 6 box less a half-cylinder of radius 4 along y, its axis on the box's bottom.
const GROOVED_BOX = [
    { op: 'box', root: false, at: [1, 0, 1], size: [5, 4, 6], turn: 0, jitter: 0 },
    { op: 'cylinder', root: false, at: [0, 2, 1], radius: 4, height: 5, axis: 1, wedge: 1, jitter: 0 },
    { op: 'combine', kind: 'subtract', a: 0, b: 0 },
] as unknown as VerbStep[];

async function groovedBox(): Promise<HalfEdgeMesh> {
    let host: HalfEdgeMesh | null = null;
    await runVerbSequence(GROOVED_BOX, { afterStep: (meshes, i) => { if (i === 2) host = [...meshes.values()].sort((a, b) => b.faces.size - a.faces.size)[0].clone(); } });
    if (!host) throw new Error('no grooved box');
    return host;
}

describe('a face moved past the crest of a groove beside it', () => {
    it('goes on, leaving what a push of it leaves', async () => {
        const host = await groovedBox();
        let top = -Infinity;
        for (const v of host.vertices.values()) top = Math.max(top, v.position.z);
        const face = [...host.faces.values()].find((f) => host.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - top) < 1e-9))!;
        const [moved, pushed] = [host.clone(), host.clone()];
        const m = await offsetVerb(meshVerbContext(moved), offsetParams.parse({ mode: 'move', faceIds: [face.id], distance: -2.5 }));
        const p = await offsetVerb(meshVerbContext(pushed), offsetParams.parse({ mode: 'push', faceIds: [face.id], distance: -2.5 }));
        expect(m.ok).toBe(true);
        expect(p.ok).toBe(true);
        expect(validateMesh(moved, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(moved)).toBeLessThan(computeSignedVolume(host));
        expect(computeSignedVolume(moved)).toBeCloseTo(computeSignedVolume(pushed), 9);
    }, 120_000);

    it('refused past the whole solid, says so of the move', async () => {
        const host = await groovedBox();
        let top = -Infinity;
        for (const v of host.vertices.values()) top = Math.max(top, v.position.z);
        const face = [...host.faces.values()].find((f) => host.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - top) < 1e-9))!;
        const r = await offsetVerb(meshVerbContext(host), offsetParams.parse({ mode: 'move', faceIds: [face.id], distance: -4 }));
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.message).toBe('Too far: that move would remove the whole solid.');
    }, 120_000);
});
