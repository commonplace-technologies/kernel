/**
 * The fuzz soak of 28 November 2026 (seed 3), two fold finds.
 *
 * (a) A bent fold that stopped where panels meet left a panel's corner a
 * hair (2e-5) past another's plane. Read back with its bends drawn as
 * edges, the sheet splits its panels into other triangles, and the contact
 * check, which draws each triangle in by a hair, read the pair as through:
 * the fuzzer flagged it, and the next fold would have left the pair out of
 * its contact check and could carry the panel through. Now a panel's
 * inner sides (a diagonal of its split, a bend not drawn) are not drawn
 * in, and a pair crossing only at the check's resolution when a fold
 * begins is checked at a coarser one instead of being left out.
 *
 * (b) Redo of a Fold, replayed in place, differed from the snapshot. Near
 * a flat state the solver's Newton closure could land a crease a whole
 * number of turns away (read at 478620°), or a hair past ±180°; the Fold
 * stored that in the crease's fold steps, which the model drops as no
 * angle when read back, so the snapshot held what the mesh could not. The
 * solver keeps each crease on the turn it closed from, and the record is
 * held to ±180°.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { setShadowMismatchHandler, type ShadowMismatch } from '../../../../../packages/kernel/src/core/commands/KernelCheckpoint';
import { kernelQuery } from '../../../../../packages/kernel/src/core/half-edge/KernelQuery';
import { fold, MeshHistory } from '../../../../../packages/kernel/src/kernel';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { readFoldSheet } from '../../../../../packages/kernel/src/core/folding/FoldSheet';
import { PanelContact } from '../../../../../packages/kernel/src/core/folding/PanelContact';
import { creasePattern, drawCreasePattern, type PatternSpec } from './foldPatterns';
import { runFoldSequence, type FoldSequence } from './FoldFuzzer';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';
import '../../../../../packages/kernel/src/core/arrangement/ArrangementFaceSync';

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

const MIURA: PatternSpec = { kind: 'miura', nx: 4, ny: 3, shift: 0.2 };

it('(a) a bent fold stopped at contact is not read back as through, and the next fold does not carry the panel through', async () => {
    const minimal: FoldSequence = {
        pattern: MIURA,
        steps: [
            { op: 'fold', crease: 24, degrees: 14, followMarks: false, contact: 'stop', bend: false },
            { op: 'fold', crease: 28, degrees: -66, followMarks: true, contact: 'stop', bend: true },
        ],
    };
    const run = await runFoldSequence(minimal);
    expect(run.outcomes).toEqual(['fold reached', 'fold contact']);
    expect(run.failure?.signature ?? null).toBeNull();

    // Fold on from there, the same crease further and back past it.
    for (const degrees of [-120, -180, 60]) {
        const on = await runFoldSequence({ ...minimal, steps: [...minimal.steps, { op: 'fold', crease: 28, degrees, followMarks: false, contact: 'stop', bend: false }] });
        expect(on.failure?.signature ?? null, `${degrees}°`).toBeNull();
    }
});

it('(a) the read-back sheet: no pair is through by more than the check resolves, and none is left out of the next fold', async () => {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh, new MeshHistory());
    drawCreasePattern(mesh, creasePattern(MIURA)!);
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
    expect((await fold(ctx, { faceIds: faceIds(), angles: [{ edgeId: crease(24), degrees: 14 }] }, { followMarks: false, contact: 'stop', bend: false })).ok).toBe(true);
    const r = await fold(ctx, { faceIds: faceIds(), angles: [{ edgeId: crease(28), degrees: -66 }] }, { followMarks: false, contact: 'stop', bend: true });
    expect(r.ok && r.value!.outcome).toBe('contact');
    const after = sheet();
    const contact = new PanelContact(after);
    expect(contact.penetrates(after.positions, undefined, true)).toBe(false);
    // A gesture beginning here tests every pair: a step that stays put is not stopped.
    contact.begin(after.positions);
    expect(contact.step(after.positions)).toBe(false);
});

it('(b) Fold redo replays in place as the snapshot has it', async () => {
    const found: ShadowMismatch[] = [];
    const previous = setShadowMismatchHandler((m) => { found.push(m); });
    const sequences: FoldSequence[] = [
        // A crease closed 1329½ turns away: stored as 478620°.
        { pattern: { kind: 'vertex', odd: [6, 4], even: [3, 2] }, steps: [{ op: 'undo' }, { op: 'fold', crease: 28, degrees: -90, followMarks: true, contact: 'pass', bend: false }, { op: 'fold', crease: 1, degrees: -165, followMarks: false, contact: 'stop', bend: false }] },
        // A crease folded shut read a hair past 180°.
        { pattern: { kind: 'waterbomb', nx: 2, ny: 2 }, steps: [{ op: 'fold', crease: 18, degrees: -180, followMarks: true, contact: 'stop', bend: true }, { op: 'fold', crease: 3, degrees: -30, followMarks: true, contact: 'stop', bend: false }, { op: 'fold', crease: 8, degrees: -30, followMarks: true, contact: 'pass', bend: false }, { op: 'mark', creases: [2, 35, 0], kinds: [1], degrees: 45 }] },
        { pattern: { kind: 'lines', w: 4, d: 2, lines: [[0.3125, 0.875], [0.8125, 0.046875], [0.6875, 0.875]] }, steps: [{ op: 'mark', creases: [61, 39, 2, 16, 55, 23], kinds: [1, 1, 0], degrees: 90 }, { op: 'mark', creases: [21], kinds: [0, 0, 0, 1], degrees: 90 }, { op: 'file' }, { op: 'fold', crease: 14, degrees: -95, followMarks: true, contact: 'stop', bend: false }, { op: 'fold', crease: 15, degrees: 116, followMarks: true, contact: 'stop', bend: false }] },
    ];
    try {
        for (const sequence of sequences) {
            const run = await runFoldSequence(sequence);
            expect(run.failure?.signature ?? null, JSON.stringify(sequence.pattern)).toBeNull();
        }
    } finally {
        // Hand the shadow back to the setup's handler (tests/test-setup/checkpointShadow.ts).
        setShadowMismatchHandler(previous);
    }
    expect(found.map((m) => `${m.shadow} on ${m.command} (${m.action}): ${m.message}`)).toEqual([]);
});
