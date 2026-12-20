/**
 * a review (2026-11-24) — `ExactRefineTrace`: what a call is matched
 * by, what a waiting pass still records, a policy refusal that stands,
 * and any other refusal run again exact-first on the base engine (no BSP
 * fallback since 2026-12-18).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import { ExactRefineTrace, PENDING_RESULT, numbersOf, type BooleanEngineLike } from './ExactBooleanRefine';
import type { BooleanResult } from './MeshBoolean';

const box = (min: [number, number, number], max: [number, number, number]) => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
};

/** A base engine that counts its calls and answers each with a copy of `a`. */
function countingEngine(): BooleanEngineLike & { calls: number } {
    const e = {
        calls: 0,
        meshUnion: (a: HalfEdgeMesh): BooleanResult => { e.calls++; return { ok: true, mesh: a }; },
        meshDifference: (a: HalfEdgeMesh): BooleanResult => { e.calls++; return { ok: true, mesh: a }; },
    };
    return e;
}

const exact = (m: HalfEdgeMesh) => ({ kind: 'exact' as const, mesh: meshToJSON(m), volume: 0, timings: {} as never });
const refused = (stage: string, reason: string) =>
    ({ kind: 'refused' as const, stage: stage as never, reason, message: '', timings: {} });

describe('ExactRefineTrace', () => {
    it('two operands a quarter turn apart are two calls, not one (they had one fingerprint)', () => {
        // Same counts, coordinate sums and sums of squares: the old fingerprint's every term.
        const host = box([-3, -3, -3], [3, 3, 3]);
        const alongX = box([-2, -1, -1], [2, 1, 1]);
        const alongY = box([-1, -2, -1], [1, 2, 1]);
        const t = new ExactRefineTrace();
        const e = t.engine(countingEngine());
        expect(e.meshDifference(host, alongX, { exactFirst: true })).toBe(PENDING_RESULT);
        const [job] = t.takeJobs();
        t.resolve(job.key, exact(alongX));
        t.beginPass();
        // The second cutter is a new job, not the first one's answer.
        expect(e.meshDifference(host, alongY, { exactFirst: true })).toBe(PENDING_RESULT);
        expect(t.takeJobs()).toHaveLength(1);
    });

    it('a disc walked the other way round is a different call', () => {
        const disc = (forward: boolean) => {
            const m = new HalfEdgeMesh();
            const { edge } = m.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
            edge.curveForward = forward;
            edge.twin!.curveForward = !forward;
            return m;
        };
        const host = box([-3, -3, -3], [3, 3, 3]);
        const t = new ExactRefineTrace();
        const e = t.engine(countingEngine());
        e.meshDifference(host, disc(true), { exactFirst: true });
        e.meshDifference(host, disc(false), { exactFirst: true });
        expect(t.takeJobs()).toHaveLength(2);
    });

    it('the words of a saved form are read, its ids are not', () => {
        const rail = (sourceKind: string, id: string) => ({ kind: 'trimmed-rail', sourceKind, railA: id, hostFaceId: id, u: [0, 1], inner: { type: 'line', railB: id } });
        expect(numbersOf(rail('ruled', 'a'))).not.toBe(numbersOf(rail('developable-bezier', 'a')));
        expect(numbersOf({ hold: 'start', t: 0 })).not.toBe(numbersOf({ hold: 'end', t: 0 }));
        expect(numbersOf(rail('ruled', 'a'))).toBe(numbersOf(rail('ruled', 'b')));
    });

    it('the same geometry rebuilt with fresh ids is the same call', () => {
        const t = new ExactRefineTrace();
        const e = t.engine(countingEngine());
        const cut = () => e.meshDifference(box([0, 0, 0], [2, 2, 2]), box([1, 1, 1], [3, 3, 3]), { exactFirst: true });
        expect(cut()).toBe(PENDING_RESULT);
        const [job] = t.takeJobs();
        t.resolve(job.key, exact(box([0, 0, 0], [1, 1, 1])));
        t.beginPass();
        const r = cut();
        expect(r.ok && r.engine?.used).toBe('exact');
        expect(t.misses).toBe(0);
    });

    it('a mirrored or moved operand is a different call', () => {
        const t = new ExactRefineTrace();
        const e = t.engine(countingEngine());
        const a = box([0, 0, 0], [2, 2, 2]);
        const b = box([1, 1, 1], [3, 3, 3]);
        const moved = box([1, 1, 1], [3, 3, 3]);
        for (const v of moved.vertices.values()) v.position.z += 2 ** -40;
        e.meshDifference(a, b, { exactFirst: true });
        e.meshDifference(a, moved, { exactFirst: true });
        expect(t.takeJobs()).toHaveLength(2);
    });

    it('a waiting pass records every exact-first call it meets, and runs no Boolean', () => {
        const base = countingEngine();
        const t = new ExactRefineTrace();
        const e = t.engine(base);
        expect(e.meshUnion(box([0, 0, 0], [1, 1, 1]), box([0.5, 0, 0], [1.5, 1, 1]), { exactFirst: true })).toBe(PENDING_RESULT);
        // An independent call in the same pass: recorded too, for the same round.
        expect(e.meshUnion(box([5, 0, 0], [6, 1, 1]), box([5.5, 0, 0], [6.5, 1, 1]), { exactFirst: true })).toBe(PENDING_RESULT);
        // A call without `exactFirst` is not run while the pass waits.
        expect(e.meshUnion(box([9, 0, 0], [10, 1, 1]), box([9.5, 0, 0], [10.5, 1, 1]))).toBe(PENDING_RESULT);
        expect(base.calls).toBe(0);
        expect(t.takeJobs()).toHaveLength(2);
        expect(t.misses).toBe(3);
    });

    it('a policy refusal stands; any other refusal goes to the base engine exact-first', () => {
        const base = countingEngine();
        const t = new ExactRefineTrace();
        const e = t.engine(base);
        const pinched = () => e.meshDifference(box([0, 0, 0], [2, 2, 2]), box([1, 1, 1], [3, 3, 3]), { exactFirst: true });
        const other = () => e.meshDifference(box([0, 0, 0], [2, 2, 2]), box([1, 1, -1], [3, 3, 3]), { exactFirst: true });
        pinched();
        other();
        const [j1, j2] = t.takeJobs();
        t.resolve(j1.key, refused('validate', 'pinched'));
        t.resolve(j2.key, refused('sew', 'open-boundary'));
        t.beginPass();
        expect(pinched()).toMatchObject({ ok: false, reason: 'non-manifold-result' });
        expect(base.calls).toBe(0);
        expect(other().ok).toBe(true);
        expect(base.calls).toBe(1);
    });

    it('a refused call is run again exact-first on the base engine, and its refusal is the answer', () => {
        const asked: (boolean | undefined)[] = [];
        const refusing: BooleanEngineLike = {
            meshUnion: (_a, _b, o): BooleanResult => { asked.push(o?.exactFirst); return { ok: false, reason: 'non-manifold-result', detail: 'seams cross' }; },
            meshDifference: (): BooleanResult => ({ ok: false, reason: 'exact-refused', detail: '' }),
        };
        const t = new ExactRefineTrace();
        const e = t.engine(refusing);
        const run = () => e.meshUnion(box([0, 0, 0], [2, 2, 2]), box([1, 1, 1], [3, 3, 3]), { exactFirst: true });
        run();
        const [job] = t.takeJobs();
        t.resolve(job.key, refused('sew', 'seams-cross'));
        t.beginPass();
        // Asked twice: the base engine's answer, then the recorded one.
        expect(run()).toMatchObject({ ok: false, reason: 'non-manifold-result' });
        expect(run()).toMatchObject({ ok: false, reason: 'non-manifold-result' });
        expect(asked).toEqual([true]);
    });
});
