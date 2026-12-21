/**
 * Plan 202 K7 §6 rule 5: a rigid fold keeps its
 * sheet; a vertex dragged, a scale or a shear does not, and says so.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { kernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet } from './FoldSheet';
import { halvedSquare } from './FoldSheet.testutil';
import { threeFolds } from './FoldSequence.testutil';
import { SHEET_ISOMETRY_LOSS, certifyFoldIsometry, checkSheetIsometry, sheetReferenceOf } from './SheetIsometry';

function referenceOf(q: ReturnType<typeof kernelQuery>) {
    const read = readFoldSheet(q!, q!.faceIds());
    if (!read.ok) throw new Error(read.reason);
    return sheetReferenceOf(read.sheet);
}

describe('sheet isometry', () => {
    it('keeps a sheet through every state a rigid fold reaches', () => {
        const { states } = threeFolds();
        const ref = referenceOf(states[0]);
        for (const q of states) expect(checkSheetIsometry(ref, q).status).toBe('kept');
    });

    it('certifies a Fold, and a reference taken mid-fold is the flat one', () => {
        const { states } = threeFolds();
        const cert = certifyFoldIsometry(states[0], states[4], states[0].faceIds());
        expect(cert.ok).toBe(true);
        // Taken at a folded state, the reference still accepts the flat sheet.
        const mid = referenceOf(states[2]);
        expect(checkSheetIsometry(mid, states[0]).status).toBe('kept');
    });

    it('states the loss when a vertex is dragged, naming the corner', () => {
        const { mesh, q } = halvedSquare();
        const ref = referenceOf(q);
        const moved = mesh.clone();
        const v = [...moved.vertices.values()].find((x) => x.position.x === 1 && x.position.y === 1)!;
        v.position.add(new Vector3(0, 0, 0.3));
        const verdict = checkSheetIsometry(ref, kernelQuery(moved)!);
        expect(verdict.status).toBe('lost');
        if (verdict.status !== 'lost') return;
        expect(verdict.loss).toBe(SHEET_ISOMETRY_LOSS);
        expect(ref.vertexIds).toContain(verdict.worst.vertexId);
    });

    it('states the loss for a scale and for a shear that keeps every side', () => {
        const { mesh, q } = halvedSquare();
        const ref = referenceOf(q);
        const scaled = mesh.clone();
        for (const v of scaled.vertices.values()) v.position.multiplyScalar(1.01);
        const s = checkSheetIsometry(ref, kernelQuery(scaled)!);
        expect(s.status === 'lost' && s.worst.kind).toBe('side');
        // A rhombus from each square half: sides kept, corners not.
        const sheared = mesh.clone();
        for (const v of sheared.vertices.values()) v.position.x += 0.05 * v.position.y;
        const r = checkSheetIsometry(ref, kernelQuery(sheared)!);
        expect(r.status).toBe('lost');
    });

    it('keeps a sheet moved or turned as a whole', () => {
        const { mesh, q } = halvedSquare();
        const ref = referenceOf(q);
        const turned = mesh.clone();
        const axis = new Vector3(1, 2, 3).normalize();
        for (const v of turned.vertices.values()) v.position.applyAxisAngle(axis, 0.7).add(new Vector3(5, -2, 1));
        expect(checkSheetIsometry(ref, kernelQuery(turned)!).status).toBe('kept');
    });

    it('does not judge a sheet whose panels changed', () => {
        const { q } = halvedSquare();
        const ref = referenceOf(q);
        const other = { ...ref, panelIds: [...ref.panelIds.slice(1), 'no-such-face'] };
        expect(checkSheetIsometry(other, q).status).toBe('sheet-changed');
    });
});
