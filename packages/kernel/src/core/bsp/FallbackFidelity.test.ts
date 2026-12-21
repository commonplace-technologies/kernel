/**
 * A facet-free fallback answer is held to the exact operands before it is
 * kept (`fallbackFidelity`), is marked `used: 'refitted'` when the re-fit
 * changed a face, and `exactOnly` never returns one. The exact engine is
 * made to refuse here by a stand-in, as in `kernelApi.booleans.test.ts`.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { fallbackFidelity } from './FallbackFidelity';
import { loadExactBooleanEngine, meshDifference, meshUnion } from './MeshBoolean';
import { digonHost, localBox } from './TrimmedRailRefit.testutil';
import sliver from './FallbackFidelity.sliver.fixture.json';
import { emptyRefitReport } from './RefitReportStart';

const refuse = { on: false };
vi.mock('./ExactBoolean', async (importOriginal) => {
    const real = await importOriginal<typeof import('./ExactBoolean')>();
    return {
        ...real,
        exactBoolean: (...args: Parameters<typeof real.exactBoolean>) => refuse.on
            ? { kind: 'refused', stage: 'imprint', reason: 'stand-in', message: 'A stand-in refusal.', timings: {} }
            : real.exactBoolean(...args),
    };
});

afterEach(() => { refuse.on = false; });
beforeAll(async () => { await loadExactBooleanEngine(); });

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(...min), max: new Vector3(...max) });
    return mesh;
}

describe('fallbackFidelity', () => {
    it('passes the exact answer', () => {
        const a = box([0, 0, 0], [2, 2, 2]), b = box([1, 0, 0], [3, 2, 2]);
        const r = meshDifference(a, b, { exactFirst: true });
        expect(r.ok && r.engine?.used).toBe('exact');
        if (!r.ok) return;
        expect(fallbackFidelity('difference', a, b, r.mesh)).toBeNull();
    });

    it('refuses an answer whose volume the operands rule out', () => {
        const a = box([0, 0, 0], [2, 2, 2]), b = box([1, 0, 0], [3, 2, 2]);
        // A difference can hold no more than A: 12 > 8.
        expect(fallbackFidelity('difference', a, b, box([0, 0, 0], [3, 2, 2]))?.code).toBe('fidelity:volume');
    });

    it('refuses an answer of the right volume off both operands', () => {
        const a = box([0, 0, 0], [2, 2, 2]), b = box([1, 0, 0], [3, 2, 2]);
        const moved = box([0, 0, 0], [1, 2, 2]);
        bakeRigidTransform(moved, new Matrix4().makeTranslation(0.25, 0.25, 0.25));
        expect(computeSignedVolume(moved)).toBeCloseTo(4, 9);
        expect(fallbackFidelity('difference', a, b, moved)?.code).toBe('fidelity:off-surface');
    });
});

describe('the fallback answer on the engine report', () => {
    // A cylinder of radius 5, height 8, with a box taking a bite out of one side.
    const operands = () => {
        const host = digonHost(5, 8);
        return { a: host.mesh, b: localBox(host, new Vector3(3, -2, -1), new Vector3(7, 2, 9)) };
    };

    it('exactOnly refuses where the fallback would answer', () => {
        const { a, b } = operands();
        refuse.on = true;
        const r = meshDifference(a, b, { exactFirst: true, exactOnly: true });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.reason).toBe('exact-refused');
        expect(r.engine?.used).not.toBe('refitted');
    });

    it('a kept fallback answer with re-fitted faces is marked refitted and holds to the operands', () => {
        const { a, b } = operands();
        refuse.on = true;
        const r = meshDifference(a, b, { exactFirst: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.engine?.used).toBe('refitted');
        expect(fallbackFidelity('difference', a, b, r.mesh)).toBeNull();
    });
});

describe('a re-fitted face against the operand face it came from', () => {
    const copy = (m: HalfEdgeMesh): HalfEdgeMesh => { const c = new HalfEdgeMesh(); c.fromJSON(m.toJSON()); return c; };
    const answer = () => {
        const host = digonHost(5, 8);
        const a = host.mesh, b = localBox(host, new Vector3(3, -2, -1), new Vector3(7, 2, 9));
        refuse.on = true;
        const report = emptyRefitReport();
        const r = meshDifference(a, b, { exactFirst: true, refitReport: report });
        refuse.on = false;
        if (!r.ok) throw new Error(r.detail);
        expect(report.refitted.length).toBeGreaterThan(0);
        return { a, b, mesh: r.mesh, refitted: report.refitted };
    };

    it('passes a face on its own source surface', () => {
        const { a, b, mesh, refitted } = answer();
        expect(fallbackFidelity('difference', a, b, mesh, refitted)).toBeNull();
    });

    it('refuses a face whose source surface lies elsewhere (a cylinder of another axis)', () => {
        const { a, b, mesh, refitted } = answer();
        // The same faces, ids and kinds, the cylinder moved 0.01 sideways: the re-fitted wall is off it.
        const moved = copy(a);
        bakeRigidTransform(moved, new Matrix4().makeTranslation(0.01, 0, 0));
        expect(fallbackFidelity('difference', a, b, mesh, refitted, { A: moved, B: b })?.code).toBe('fidelity:surface-parameters');
    });

    it('refuses a face re-fitted as a kind its source does not re-fit as', () => {
        const { a, b, mesh, refitted } = answer();
        const other = copy(a);
        const [{ source }] = refitted;
        const from = other.faces.get(source.slice(source.indexOf('|') + 1))!;
        // A grid surface's face where the source is a rail pair's.
        from.surface = { ...from.surface, kind: 'trimmed-patch' } as unknown as typeof from.surface;
        expect(fallbackFidelity('difference', a, b, mesh, refitted, { A: other, B: b })?.code).toBe('fidelity:surface-kind');
    });

    it('refuses a face whose source the answer does not name', () => {
        const { a, b, mesh, refitted } = answer();
        expect(fallbackFidelity('difference', a, b, mesh, refitted.map((x) => ({ ...x, source: 'A|no-such-face' })))?.code).toBe('fidelity:source-unknown');
    });
});

describe('a flat sliver of the soup', () => {
    const load = (json: unknown) => { const m = new HalfEdgeMesh(); m.fromJSON(json as Parameters<HalfEdgeMesh['fromJSON']>[0]); return m; };

    it('is read by its edges where no point inside it can be sampled', () => {
        // Thingi10K 40921: the union's BSP answer holds a flat face too thin
        // to sample inside; refusing it for that refused a good push.
        const r = meshUnion(load(sliver.a), load(sliver.b), { exactFirst: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.engine?.fallbackRefusal).toBeUndefined();
    }, 120_000);
});
