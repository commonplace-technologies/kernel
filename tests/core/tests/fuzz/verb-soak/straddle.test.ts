/**
 * The tolerance-straddling cases (`straddle.ts`), run through the verb
 * fuzzer's checks: two solids a multiple of a named tolerance from
 * coincidence, tangency or parallelism, then a Boolean or a pull across
 * the gap.
 *
 *   - Every PR runs a fixed spread of the cases (`FUZZ_STRADDLE_EVERY`,
 *     default every 61st) and the geometry the templates build.
 *   - `FUZZ_STRADDLE_SOAK=1` (`npm run fuzz:straddle`) runs every case and
 *     reports every failure class, each minimized to its fewest steps.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { KNOWN_VERB_BUGS } from './knownVerbBugs';
import { straddleCase, straddleCases, straddleTolerances, type StraddleCase } from './straddle';
import { minimizeVerbSequence, runVerbSequence, type VerbFailure } from './VerbFuzzer';

const int = (v: string | undefined, d: number) => (v ? Number.parseInt(v, 10) : d);
const EVERY = Math.max(1, int(process.env.FUZZ_STRADDLE_EVERY, 61));
const SOAK = int(process.env.FUZZ_STRADDLE_SOAK, 0) > 0;
const OPTS = { undoRedo: true };

const known = (f: VerbFailure) => KNOWN_VERB_BUGS.some((b) => f.signature.startsWith(b.signature));
const describeCase = (c: StraddleCase) => `${c.template} ${c.verb} at ${c.sign > 0 ? '+' : '-'}${c.multiple} × ${c.kind} ${c.value} (${c.tolerance})`;
const describeFailure = (c: StraddleCase, f: VerbFailure) =>
    `${f.signature}\n  case: ${describeCase(c)}\n  step ${f.index}: ${JSON.stringify(f.step)}\n  ${f.messages.slice(0, 4).join('\n  ').slice(0, 800)}`;

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterAll(() => { _resetMeshPostconditionGate(); });

describe('tolerance-straddling cases', () => {
    it('straddles the kernel\'s named tolerances of every kind', () => {
        const tolerances = straddleTolerances();
        const kinds = new Set(tolerances.map((t) => t.kind));
        expect([...kinds].sort()).toEqual(['angle', 'length', 'relative']);
        const names = tolerances.flatMap((t) => t.names);
        for (const name of ['basis/RESOLUTION_REL', 'basis/ANGULAR_RESOLUTION', 'user/linearTolerance', 'scale-relative/WELD_REL', 'scale-relative/LINEAR_REL']) {
            expect(names, name).toContain(name);
        }
        // One case per value at 0, two (apart, overlapping) at each other multiple.
        expect(straddleCases().length).toBeGreaterThan(1000);
    });

    it('builds each template\'s solids with the gap where it says', async () => {
        // At 10× the user's linear tolerance apart, nothing welds: both solids are made, and the verb runs.
        const t = straddleTolerances().find((x) => x.names.includes('user/linearTolerance'))!;
        for (const template of ['face', 'corner', 'edge', 'tangent', 'coaxial', 'axis', 'pull-to-face', 'push-to-plane'] as const) {
            const c = straddleCase(t, 10, 1, template, 'unite');
            const { failure, outcomes } = await runVerbSequence(c.steps, OPTS);
            expect(failure && describeFailure(c, failure), template).toBeNull();
            const made = (outcomes.get('box/ok') ?? 0) + (outcomes.get('cylinder/ok') ?? 0);
            expect(made, template).toBe(2);
            if (template.startsWith('pu')) expect(outcomes.get('push/ok'), template).toBe(1);
        }
    }, 300_000);

    it(`runs one case in ${EVERY} with no new failure class`, async () => {
        const all = straddleCases();
        const fresh: string[] = [];
        for (let i = 0; i < all.length; i += EVERY) {
            const c = all[i];
            const { failure } = await runVerbSequence(c.steps, OPTS);
            if (failure && !known(failure)) fresh.push(describeFailure(c, failure));
        }
        expect(fresh, fresh.join('\n\n')).toEqual([]);
    }, 600_000);
});

describe.runIf(SOAK)('tolerance-straddling soak', () => {
    it('reports every failure class over every case', async () => {
        const classes = new Map<string, { count: number; first: VerbFailure; c: StraddleCase }>();
        const outcomes = new Map<string, number>();
        const all = straddleCases();
        for (const c of all) {
            const r = await runVerbSequence(c.steps, OPTS);
            for (const [k, v] of r.outcomes) outcomes.set(k, (outcomes.get(k) ?? 0) + v);
            if (!r.failure) continue;
            const seen = classes.get(r.failure.signature);
            if (seen) seen.count++;
            else classes.set(r.failure.signature, { count: 1, first: r.failure, c });
        }
        const fresh: string[] = [];
        for (const [sig, { count, first, c }] of classes) {
            if (known(first)) continue;
            const minimal = await minimizeVerbSequence(c.steps, sig, OPTS);
            fresh.push(`${count}× ${describeFailure(c, first)}\n  minimal: ${JSON.stringify(minimal)}`);
            console.log(`FUZZ_CLASS ${JSON.stringify({ fuzzer: 'straddle', signature: sig, kind: first.kind, count, case: describeCase(c), steps: minimal })}`);
        }
        console.log(`straddle soak: ${all.length} cases, ${classes.size} failure classes`);
        for (const [sig, { count }] of classes) console.log(`  ${count}\t${sig}`);
        console.log([...outcomes].sort().map(([k, v]) => `  ${v}\t${k}`).join('\n'));
        expect(fresh, fresh.join('\n\n')).toEqual([]);
    }, 6 * 3_600_000);
});
