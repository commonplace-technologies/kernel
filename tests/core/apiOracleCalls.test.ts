/**
 * The API oracle's call checks (scripts/kernel/api-oracle): every public
 * verb, called with operands its schema rejects, refuses with
 * `invalid-operands`, through the verb and through `canRun`, never throws,
 * never answers with another code and leaves the model as it was. The
 * operands are built from each verb's own schema (`VERB_OPERANDS`): one
 * well-formed sample, then one change at a time (a field left out, a field
 * of the wrong type, a point as an object, a number that is not finite, a
 * field the verb does not take).
 *
 * With API_ORACLE_CALLS set, the outcomes are written there for the
 * oracle's report (`oracle.mjs --calls`).
 */
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import * as kernel from '../../packages/kernel/src/kernel/experimental';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';
import { VERB_OPERANDS } from '../../packages/kernel/src/core/kernelOperands';
import type { KernelVerbName } from '../../packages/kernel/src/core/kernelCanRun';
import '../../packages/kernel/src/core/arrangement/ArrangementFaceSync';

type Def = { type: string; [k: string]: unknown };
const defOf = (s: unknown): Def => (s as { _zod: { def: Def } })._zod.def;
const IDENTITY = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };

/** A well-formed value for `schema`: required fields only (all fields with `full`), the first option of a union. */
function sample(schema: unknown, depth = 0, full = false): unknown {
    if (depth > 12) return undefined;
    const d = defOf(schema);
    const checks = ((d.checks ?? []) as { _zod: { def: { check: string; minimum?: number; value?: number } } }[]).map((c) => c._zod.def);
    const minLength = (checks as { check: string; minimum?: number; length?: number }[]).find((c) => c.check === 'length_equals')?.length
        ?? checks.find((c) => c.check === 'min_length')?.minimum;
    switch (d.type) {
        case 'object': {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(d.shape as Record<string, unknown>)) {
                if (defOf(v).type === 'optional' && !full) continue;
                out[k] = sample(v, depth + 1, full);
            }
            return out;
        }
        case 'array': return Array.from({ length: Math.max(minLength ?? 2, 1) }, (_, i) => perturb(sample(d.element, depth + 1, full), i));
        case 'tuple': return (d.items as unknown[]).map((s, i) => perturb(sample(s, depth + 1, full), i));
        case 'number': {
            const gt = checks.find((c) => c.check === 'greater_than')?.value;
            return gt !== undefined && gt >= 1 ? gt + 1 : 1;
        }
        case 'int': return 1;
        case 'string': return 'id-1';
        case 'boolean': return false;
        case 'enum': return Object.values(d.entries as Record<string, unknown>)[0];
        case 'literal': return (d.values as unknown[])[0];
        case 'union': return sample((d.options as unknown[])[0], depth + 1, full);
        case 'optional': case 'nullable': case 'default': case 'readonly': case 'prefault': case 'nonoptional': return sample(d.innerType, depth + 1, full);
        case 'pipe': return sample(d.in, depth + 1, full);
        case 'lazy': return sample((d.getter as () => unknown)(), depth + 1);
        case 'record': return {};
        case 'custom': {
            for (const c of [new HalfEdgeMesh(), IDENTITY, IDENTITY.elements, [0, 0, 0]]) if ((schema as z.ZodType).safeParse(c).success) return c;
            return undefined;
        }
        default: return 1;
    }
}
/** Distinct numbers for the i-th item of a list, so points do not coincide. */
function perturb(v: unknown, i: number): unknown {
    if (typeof v === 'number') return v + i;
    if (Array.isArray(v) && v.every((x) => typeof x === 'number')) return v.map((x, j) => x + (j === i % v.length ? i : 0));
    return v;
}

/** One change at a time to a well-formed sample. */
function mutations(good: Record<string, unknown>): { name: string; operands: unknown }[] {
    const out: { name: string; operands: unknown }[] = [
        { name: 'a field the verb does not take', operands: { ...good, notAnOperand: 1 } },
        { name: 'operands null', operands: null },
        { name: 'operands an array', operands: [good] },
    ];
    for (const [k, v] of Object.entries(good)) {
        const { [k]: _, ...rest } = good;
        out.push({ name: `${k} left out`, operands: rest });
        if (typeof v === 'number') {
            out.push({ name: `${k} as a string`, operands: { ...good, [k]: String(v) } });
            out.push({ name: `${k} NaN`, operands: { ...good, [k]: Number.NaN } });
        } else if (typeof v === 'string') {
            out.push({ name: `${k} as a number`, operands: { ...good, [k]: 7 } });
        } else if (typeof v === 'boolean') {
            out.push({ name: `${k} as a string`, operands: { ...good, [k]: 'yes' } });
        } else if (Array.isArray(v)) {
            out.push({ name: `${k} as a string`, operands: { ...good, [k]: 'x' } });
            if (v.length === 3 && v.every((x) => typeof x === 'number')) out.push({ name: `${k} as an { x, y, z } object`, operands: { ...good, [k]: { x: v[0], y: v[1], z: v[2] } } });
            if (Array.isArray(v[0]) && (v[0] as unknown[]).length === 3) out.push({ name: `${k}[0] as an { x, y, z } object`, operands: { ...good, [k]: [{ x: 0, y: 0, z: 0 }, ...v.slice(1)] } });
        } else if (v && typeof v === 'object' && !(v instanceof HalfEdgeMesh)) {
            out.push({ name: `${k} as a number`, operands: { ...good, [k]: 7 } });
        }
    }
    return out;
}

const verbOf = (name: string): ((ctx: unknown, params: unknown) => Promise<{ ok: boolean; error?: { code: string } }>) => {
    const [a, b] = name.split('.');
    const k = kernel as unknown as Record<string, Record<string, unknown>>;
    return (b ? k[a][b] : k[a]) as never;
};
const meshSize = (m: HalfEdgeMesh) => m.faces.size + m.vertices.size + m.halfEdges.size;

/** Samples written by hand where a schema's cross-field rules defeat the builder. */
const SAMPLES: Partial<Record<KernelVerbName, Record<string, unknown>>> = { offset: { mode: 'push', faceIds: ['id-1'], distance: 1 } };

/** The amount `canRun` may be asked without, as REFUSALS.md documents it. */
const CAN_RUN_AMOUNT: Partial<Record<KernelVerbName, string>> = { revolve: 'degrees', fillet: 'radius', offset: 'distance' };

interface Outcome { verb: string; mutation: string; via: 'verb' | 'canRun'; pass: boolean; got: string }
const outcomes: Outcome[] = [];

describe('API oracle: every verb refuses ill-formed operands with invalid-operands', () => {
    for (const [verb, schema] of Object.entries(VERB_OPERANDS) as [KernelVerbName, z.ZodType][]) {
        it(verb, async () => {
            let good = (SAMPLES[verb] ?? sample(schema)) as Record<string, unknown>;
            if (!schema.safeParse(good).success) good = sample(schema, 0, true) as Record<string, unknown>;
            expect(schema.safeParse(good).success, `${verb}: the oracle could not build a well-formed sample`).toBe(true);
            const failures: string[] = [];
            for (const m of mutations(good)) {
                // Only what the schema itself rejects counts (a field left out can be optional in another union branch).
                const ill = m.name.startsWith('a field the verb') || m.name.startsWith('operands ') || m.name.endsWith('NaN') || !schema.safeParse(m.operands).success;
                if (!ill) continue;
                for (const via of ['verb', 'canRun'] as const) {
                    // canRun lets a host leave out the verb's amount (docs/kernel/REFUSALS.md, `canRun`).
                    if (via === 'canRun' && CAN_RUN_AMOUNT[verb] && m.name === `${CAN_RUN_AMOUNT[verb]} left out`) continue;
                    const ctx = new kernel.Model();
                    const mesh = meshOf(ctx);
                    let got: string;
                    try {
                        const r = via === 'verb' ? await verbOf(verb)(ctx, m.operands) : await kernel.canRun(ctx, verb, m.operands as never);
                        got = r.ok ? 'ok' : (r as { error?: { code: string }; code?: string }).error?.code ?? (r as { code?: string }).code ?? '?';
                    } catch (e) {
                        got = `thrown: ${(e as Error).message?.slice(0, 80)}`;
                    }
                    const pass = got === 'invalid-operands' && meshSize(mesh) === 0;
                    outcomes.push({ verb, mutation: m.name, via, pass, got });
                    if (!pass) failures.push(`${via}: ${m.name} -> ${got}`);
                }
            }
            expect(failures).toEqual([]);
        });
    }
    it('writes the outcomes for the oracle', () => {
        const file = process.env.API_ORACLE_CALLS;
        if (file) writeFileSync(file, `${JSON.stringify(outcomes, null, 1)}\n`);
        expect(outcomes.length).toBeGreaterThan(0);
    });
});
