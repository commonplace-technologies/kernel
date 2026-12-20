/**
 * `canRun` decides everything below geometry (API style guide V13): after
 * it says yes, the commit never refuses for the call's shape
 * (`invalid-operands`), for an id the model does not have (`unknown-face`
 * and kin), or for an id that is not where its operand needs it
 * (`not-in-operand`). Those three are what a parse and a look-up can tell;
 * only building the result can tell the rest (geometry, loading, a kernel
 * bug).
 *
 * The calls are drawn by fast-check from each verb's own operand schema
 * (`VERB_OPERANDS`), with every id field filled from one pool: the faces,
 * edges and corners of a model holding a box, a flat profile and an open
 * polyline, and one id the model does not have. So most calls name real
 * things in the wrong roles, which is where a check `canRun` skips would
 * show.
 */
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import * as kernel from '../kernel/experimental';
import { VERB_OPERANDS } from './kernelOperands';
import { meshVerbContext } from './kernelApi';
import type { KernelVerbName } from './kernelCanRun';
import './arrangement/ArrangementFaceSync';

vi.setConfig({ testTimeout: 600_000 });

/** Codes a parse and a look-up can decide: `canRun`'s, never the commit's after a yes. */
const decidedByCanRun = (code: string): boolean =>
    code === 'invalid-operands' || code === 'not-in-operand' || code === 'face-not-in-mesh' || code.startsWith('unknown-');

type Def = { type: string; [k: string]: unknown };
const defOf = (s: unknown): Def => (s as { _zod: { def: Def } })._zod.def;

interface Pool {
    readonly ids: readonly string[];
    readonly points: readonly [number, number, number][];
    readonly other: HalfEdgeMesh;
}

const MATRICES = [
    { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 0, 0.25, 1] },
    { elements: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
];
const NUMBERS = [-1, 0, 0.25, 0.5, 1, 2, 45, 90, 180];

/** An arbitrary value for a zod schema, with ids and points from the pool. */
function arb(schema: unknown, pool: Pool, key = '', depth = 0): fc.Arbitrary<unknown> {
    if (depth > 10) return fc.constant(undefined);
    const d = defOf(schema);
    switch (d.type) {
        case 'object': {
            const shape = d.shape as Record<string, unknown>;
            const parts: Record<string, fc.Arbitrary<unknown>> = {};
            for (const [k, v] of Object.entries(shape)) parts[k] = arb(v, pool, k, depth + 1);
            return fc.record(parts).map((o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)));
        }
        case 'array': {
            const element = arb(d.element, pool, key, depth + 1);
            return fc.array(element, { minLength: 1, maxLength: 4 });
        }
        case 'tuple': {
            const items = d.items as unknown[];
            if (items.length === 3 && items.every((s) => defOf(s).type === 'number')) return fc.constantFrom(...pool.points);
            return fc.tuple(...items.map((s) => arb(s, pool, key, depth + 1)));
        }
        case 'number': case 'int': return fc.constantFrom(...NUMBERS);
        case 'string': return fc.constantFrom(...pool.ids);
        case 'boolean': return fc.boolean();
        case 'enum': return fc.constantFrom(...Object.values(d.entries as Record<string, unknown>));
        case 'literal': return fc.constantFrom(...(d.values as unknown[]));
        case 'union': return fc.oneof(...(d.options as unknown[]).map((o) => arb(o, pool, key, depth + 1)));
        case 'optional': return fc.option(arb(d.innerType, pool, key, depth + 1), { nil: undefined, freq: 3 });
        case 'nullable': case 'default': case 'readonly': case 'prefault': case 'nonoptional': return arb(d.innerType, pool, key, depth + 1);
        case 'pipe': return arb(d.in, pool, key, depth + 1);
        case 'record': return fc.constant({});
        case 'custom': {
            if ((schema as { safeParse: (v: unknown) => { success: boolean } }).safeParse(pool.other).success) return fc.constant(pool.other);
            if ((schema as { safeParse: (v: unknown) => { success: boolean } }).safeParse(MATRICES[0]).success) return fc.constantFrom(...MATRICES);
            return fc.constantFrom(...pool.points);
        }
        default: return fc.constant(1);
    }
}

/** A box, a flat profile beside it and an open polyline: the model every call is asked of. */
async function fixture(): Promise<HalfEdgeMesh> {
    await kernel.loadKernel();
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const ok = (r: { ok: boolean; error?: unknown }) => expect(r.ok, JSON.stringify(r.error)).toBe(true);
    ok(await kernel.draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] }, height: 1 }));
    ok(await kernel.draw.line(ctx, { points: [[4, 0, 0], [6, 0, 0], [6, 0, 1], [4, 0, 1]], closed: true }));
    ok(await kernel.draw.line(ctx, { points: [[0, 3, 0], [1, 3, 0.5], [2, 3, 0]] }));
    return mesh;
}

function poolOf(mesh: HalfEdgeMesh, other: HalfEdgeMesh): Pool {
    const ids = [...mesh.faces.keys(), ...mesh.halfEdges.keys(), ...mesh.vertices.keys(), 'no-such-id'];
    const points = [...mesh.vertices.values()].map((v) => [v.position.x, v.position.y, v.position.z] as [number, number, number]);
    points.push([1, 0.5, 1], [5, 0, 0.5], [0, 0, 5], [0, 0, 1]);
    return { ids, points, other };
}

const verbOf = (name: string): ((ctx: unknown, params: unknown) => Promise<{ ok: boolean; error?: { code: string; message: string } }>) => {
    const [a, b] = name.split('.');
    const k = kernel as unknown as Record<string, Record<string, unknown>>;
    return (b ? k[a][b] : k[a]) as never;
};

/**
 * The amounts `canRun` may be asked without (it answers for some amount):
 * a call that leaves one out is a question, not a command, so its commit
 * is not run.
 */
const ASKED_WITHOUT: Partial<Record<KernelVerbName, string>> = { offset: 'distance', revolve: 'degrees', fillet: 'radius' };

const RUNS = Number(process.env.CAN_RUN_PROPERTY_RUNS ?? 25);

describe('canRun decides everything below geometry (style guide V13)', async () => {
    const base = await fixture();
    const other = await fixture();
    for (const [verb, schema] of Object.entries(VERB_OPERANDS) as [KernelVerbName, unknown][]) {
        it(verb, async () => {
            const pool = poolOf(base, other);
            await fc.assert(
                fc.asyncProperty(arb(schema, pool), async (operands) => {
                    const mesh = base.clone();
                    const ctx = meshVerbContext(mesh);
                    const asked = await kernel.canRun(ctx, verb, operands as never);
                    if (!asked.ok) return true;
                    const amount = ASKED_WITHOUT[verb];
                    if (amount && (operands as Record<string, unknown>)[amount] === undefined) return true;
                    const done = await verbOf(verb)(meshVerbContext(mesh), operands);
                    if (done.ok || !done.error) return true;
                    if (decidedByCanRun(done.error.code)) {
                        throw new Error(`canRun said yes, then ${verb} refused ${done.error.code}: ${done.error.message}`);
                    }
                    return true;
                }),
                { numRuns: RUNS, seed: 20261220, endOnFailure: true },
            );
        });
    }
});
