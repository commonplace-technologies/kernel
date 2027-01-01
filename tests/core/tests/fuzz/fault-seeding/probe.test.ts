/**
 * The fault-seeding probe (`scripts/fault-seeding/run.mjs` says how it is used): a fixed sample of
 * cases from chosen fuzz-hunt targets, each run once, and the outcome of
 * every case written to `FAULT_PROBE_OUT`. Skipped unless that is set:
 * `scripts/fault-seeding/run.mjs` runs it once on the kernel as it is and
 * once per planted fault, and a case that ran clean before and fails
 * after has caught the fault.
 *
 * Environment:
 *   FAULT_PROBE_OUT      output JSON file (required to run)
 *   FAULT_PROBE_TARGETS  comma-separated hunt target names
 *   FAULT_PROBE_CASES    cases a target (default 40)
 *   FAULT_PROBE_SEED     the sample's seed (default 1)
 *
 * The output is rewritten after every case, with the case being run named
 * in it first, so a fault that hangs the kernel shows where it hung.
 */
import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { huntTarget } from '../hunt/targets';

const OUT = process.env.FAULT_PROBE_OUT;
const TARGETS = (process.env.FAULT_PROBE_TARGETS ?? 'verbs/random,verbs/judge').split(',').filter(Boolean);
const CASES = Number(process.env.FAULT_PROBE_CASES) > 0 ? Number(process.env.FAULT_PROBE_CASES) : 40;
const SEED = Number(process.env.FAULT_PROBE_SEED) || 1;

/** One case's outcome: `null` clean, else the failure's kind and code (or rule), and its first message. */
type Outcome = null | { kind: string; code?: string; severity: string; message: string };

describe.runIf(!!OUT)('fault-seeding probe', () => {
    it(`runs ${CASES} cases of ${TARGETS.join(', ')}`, async () => {
        const out: { seed: number; cases: number; running?: string; targets: Record<string, Outcome[]> } = { seed: SEED, cases: CASES, targets: {} };
        const save = () => writeFileSync(OUT!, JSON.stringify(out));
        for (const name of TARGETS) {
            const target = huntTarget(name);
            await target.setup?.();
            const cases = fc.sample(target.arbitrary(), { numRuns: CASES, seed: SEED });
            const outcomes: Outcome[] = (out.targets[name] = []);
            for (let i = 0; i < cases.length; i++) {
                out.running = `${name}#${i}`;
                save();
                let o: Outcome;
                try {
                    const f = await target.run(cases[i]);
                    o = f ? { kind: f.kind, code: f.code ?? f.rule, severity: f.severity, message: (f.errors[0] ?? '').split('\n')[0].slice(0, 300) } : null;
                } catch (e) {
                    o = { kind: 'probe-threw', severity: 'crash', message: String(e instanceof Error ? e.message : e).split('\n')[0].slice(0, 300) };
                }
                outcomes.push(o);
            }
        }
        delete out.running;
        save();
    }, 24 * 3_600_000);
});
