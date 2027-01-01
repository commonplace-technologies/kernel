// A file for scripts/mutation/run.mjs to sample in tests/scripts/mutationRun.test.ts.
// Nothing imports it. Each line below is one kind of site, or a place
// the sampler must leave alone.
import { join } from 'node:path';

export type Pair = { a: number; b: number };
export interface Limits {
    low: 0;
    high: 1;
}

declare function record(name: string): void;

export function sample(p: Pair, names: string[]): boolean {
    const label = 'sum of ' + names.length;
    if (p.a < p.b) {
        record(label);
        return true;
    }
    const scaled = p.a * 3;
    const first = names[0];
    record(join(first, String(scaled)));
    return false;
}
