/**
 * The second judge (`secondJudge.ts`) must pass right Booleans and catch
 * wrong ones the volume bounds let through: a solid in the wrong place
 * with the right volume, a shell turned inside out, a union a little too
 * large that still lies between its bounds.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { draw, intersect, move, subtract, unite } from '../../../../../packages/kernel/src/kernel';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';
import { Matrix4 } from '../../../../../packages/kernel/src/core/math/linear';
import { setMeshPostconditionGate } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { closedSoup, judgeAfter, judgeBefore, membershipBreaks, windingNumber, type Soup } from './secondJudge';

type P3 = [number, number, number];

async function box(at: P3, size: P3): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const [x, y, z] = at, [w, d, h] = size;
    const r = await draw.cuboid(meshVerbContext(m), {
        base: { kind: 'rectangle', corners: [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]] },
        height: h,
    });
    if (!r.ok) throw new Error(`box: ${r.error?.code}`);
    return m;
}

async function cylinder(at: P3, radius: number, height: number): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const r = await draw.cuboid(meshVerbContext(m), {
        base: { kind: 'sector', center: at, rim: [at[0] + radius, at[1], at[2]], normal: [0, 0, 1], sweepDegrees: 360 },
        height,
    });
    if (!r.ok) throw new Error(`cylinder: ${r.error?.code}`);
    return m;
}

/** The soup with every triangle's winding reversed: the same surface, inside out. */
function inverted(s: Soup): Soup {
    const out = new Float64Array(s);
    for (let i = 0; i < s.length; i += 9) for (let k = 0; k < 3; k++) { out[i + 3 + k] = s[i + 6 + k]; out[i + 6 + k] = s[i + 3 + k]; }
    return out;
}

const VERBS = { unite, subtract, intersect } as const;

beforeAll(() => { setMeshPostconditionGate(true); });

describe('generalized winding number', () => {
    it('is 1 inside a closed solid, 0 outside, -1 inside one turned inside out', async () => {
        const s = closedSoup(await box([0, 0, 0], [2, 2, 2]));
        expect(windingNumber(s, [1, 1, 1])).toBeCloseTo(1, 9);
        expect(windingNumber(s, [3, 1, 1])).toBeCloseTo(0, 9);
        expect(windingNumber(s, [1, 1, 1.999])).toBeCloseTo(1, 9);
        expect(windingNumber(inverted(s), [1, 1, 1])).toBeCloseTo(-1, 9);
    });

    it('reads a curved solid by its fine soup', async () => {
        const s = closedSoup(await cylinder([0, 0, 0], 1, 2));
        expect(windingNumber(s, [0.99, 0, 1])).toBeCloseTo(1, 6);
        expect(windingNumber(s, [1.01, 0, 1])).toBeCloseTo(0, 6);
    });
});

describe('the judge passes right Booleans', () => {
    for (const kind of ['unite', 'subtract', 'intersect'] as const) {
        it(`two overlapping boxes, ${kind}`, async () => {
            const a = await box([0, 0, 0], [2, 2, 2]);
            const b = await box([1, 1, 1], [2, 2, 2]);
            const before = await judgeBefore(a, b, kind, 7);
            const r = await VERBS[kind](meshVerbContext(a), { other: b });
            expect(r.ok).toBe(true);
            expect(judgeAfter(before, a, r.value)).toEqual([]);
        });
        it(`a box and a cylinder through it, ${kind}`, async () => {
            const a = await box([-1, -1, 0], [2, 2, 2]);
            const b = await cylinder([0.5, 0, -1], 0.6, 4);
            const before = await judgeBefore(a, b, kind, 11);
            const r = await VERBS[kind](meshVerbContext(a), { other: b });
            expect(r.ok).toBe(true);
            expect(judgeAfter(before, a, r.value)).toEqual([]);
        });
    }
    it('two boxes apart, subtract (the partner intersection makes nothing)', async () => {
        const a = await box([0, 0, 0], [1, 1, 1]);
        const b = await box([3, 0, 0], [1, 1, 1]);
        const before = await judgeBefore(a, b, 'subtract', 13);
        expect(before.partner).toMatchObject({ code: 'ok', volume: 0 });
        const r = await subtract(meshVerbContext(a), { other: b });
        if (r.ok) expect(judgeAfter(before, a, r.value)).toEqual([]);
        else expect(judgeAfter(before, a, undefined)).toEqual([]);
    });
});

describe('the judge catches wrong results the volume bounds let through', () => {
    it('a union moved off its place, with the right volume', async () => {
        const a = await box([0, 0, 0], [2, 2, 2]);
        const b = await box([1, 1, 1], [2, 2, 2]);
        const before = await judgeBefore(a, b, 'unite', 3);
        const r = await unite(meshVerbContext(a), { other: b });
        expect(r.ok).toBe(true);
        expect(judgeAfter(before, a, r.value)).toEqual([]);
        // The right solid, shifted by a fifth of its size: every volume check passes.
        const shifted = await move(meshVerbContext(a), { matrix: new Matrix4().makeTranslation(0.6, 0, 0) });
        expect(shifted.ok).toBe(true);
        const verdict = judgeAfter(before, a, r.value);
        expect(verdict.some((m) => m.startsWith('unite membership'))).toBe(true);
        expect(verdict.some((m) => m.includes('inclusion–exclusion'))).toBe(false);
    });

    it('a subtraction that left the cutter in place of the hole (right volume on a symmetric pair)', async () => {
        // A − B where B sits wholly inside A, against a result that is A with a hole of B's size elsewhere.
        const a = await box([0, 0, 0], [4, 2, 2]);
        const b = await box([0.5, 0.5, 0.5], [1, 1, 1]);
        const before = await judgeBefore(a, b, 'subtract', 5);
        const wrong = await box([0, 0, 0], [4, 2, 2]);
        const elsewhere = await box([2.5, 0.5, 0.5], [1, 1, 1]);
        const cut = await subtract(meshVerbContext(wrong), { other: elsewhere });
        expect(cut.ok).toBe(true);
        const verdict = judgeAfter(before, wrong, cut.value);
        expect(verdict.some((m) => m.startsWith('subtract membership'))).toBe(true);
    });

    it('a result turned inside out', async () => {
        const a = closedSoup(await box([0, 0, 0], [2, 2, 2]));
        const b = closedSoup(await box([1, 1, 1], [2, 2, 2]));
        const u = await box([0, 0, 0], [2, 2, 2]);
        await unite(meshVerbContext(u), { other: await box([1, 1, 1], [2, 2, 2]) });
        const right = closedSoup(u);
        expect(membershipBreaks('unite', a, b, right)).toEqual([]);
        expect(membershipBreaks('unite', a, b, inverted(right)).length).toBeGreaterThan(0);
    });

    it('a subtraction of a solid apart that keeps the cutter, inside out, beside the result', async () => {
        // The volume reads V(A) − V(B), inside the bounds; the inside-out shell is the tell.
        const a = closedSoup(await box([0, 0, 0], [1, 1, 1]));
        const b = closedSoup(await box([3, 0, 0], [1, 1, 1]));
        const wrong = new Float64Array(a.length + b.length);
        wrong.set(a); wrong.set(inverted(b), a.length);
        expect(membershipBreaks('subtract', a, b, a)).toEqual([]);
        expect(membershipBreaks('subtract', a, b, wrong).some((m) => m.includes('inside out'))).toBe(true);
    });

    it('a subtraction of a solid apart that adds it instead (inclusion–exclusion with an empty partner)', async () => {
        const a = await box([0, 0, 0], [1, 1, 1]);
        const b = await box([3, 0, 0], [1, 1, 1]);
        const before = await judgeBefore(a, b, 'subtract', 17);
        const wrong = await box([0, 0, 0], [1, 1, 1]);
        const r = await unite(meshVerbContext(wrong), { other: await box([3, 0, 0], [1, 1, 1]) });
        expect(r.ok).toBe(true);
        expect(judgeAfter(before, wrong, r.value).some((m) => m.startsWith('subtract inclusion–exclusion'))).toBe(true);
    });

    it('a union a little too large that still lies between its bounds', async () => {
        const a = await box([0, 0, 0], [2, 2, 2]);
        const b = await box([1, 1, 1], [2, 2, 2]);
        const before = await judgeBefore(a, b, 'unite', 9);
        // V(A) = V(B) = 8, V(A∩B) = 1: the union is 15. A result of 15.5 lies inside [8, 16].
        const wrong = await box([0, 0, 0], [2, 2, 2]);
        const r = await unite(meshVerbContext(wrong), { other: await box([1, 1, 1], [2, 2, 2.125]) });
        expect(r.ok).toBe(true);
        const verdict = judgeAfter(before, wrong, r.value);
        expect(verdict.some((m) => m.startsWith('unite inclusion–exclusion'))).toBe(true);
    });
});
