// scripts/mutation/run.mjs: which sites it finds, which it leaves alone,
// and that a seed names one sample. `--list` prints the sample and runs
// nothing.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const FIXTURE = 'tests/scripts/fixtures/mutationSample.ts';

interface Site {
    line: number;
    kind: string;
    was: string;
    became: string;
}
function list(...options: string[]): { sites: number; sample: Site[] } {
    const out = execFileSync('node', ['scripts/mutation/run.mjs', FIXTURE, '--list', ...options], { cwd: ROOT, encoding: 'utf8' });
    return JSON.parse(out);
}

describe('mutation run: the sites of a file', () => {
    const all = list('--count', '100');
    const of = (kind: string) => all.sample.filter((s) => s.kind === kind).map((s) => `${s.was} -> ${s.became}`).sort();

    it('finds each kind of fault', () => {
        expect(all.sites).toBe(8);
        expect(all.sample).toHaveLength(8);
        expect(of('operator')).toEqual(['* -> /', '< -> <=']);
        expect(of('negate-if')).toEqual(['p.a < p.b -> !(p.a < p.b)']);
        expect(of('flip-return')).toEqual(['false -> true', 'true -> false']);
        expect(of('drop-call')).toEqual(['record(join(first, String(scaled))); -> ;', 'record(label); -> ;']);
        expect(of('number')).toEqual(['3 -> (3 * 2)']);
    });

    it('leaves types, imports, string concatenation and index literals alone', () => {
        const lines = readFileSync(resolve(ROOT, FIXTURE), 'utf8').split('\n');
        for (const site of all.sample) {
            const text = lines[site.line - 1];
            expect(text).not.toMatch(/^import |^export (type|interface)|^\s+(low|high): /);
            expect(text).not.toContain("'sum of '");
            expect(text).not.toContain('names[0]');
        }
    });

    it('reads a * in a named test file as any run of characters, and names no file twice', () => {
        const out = execFileSync('node', ['scripts/mutation/run.mjs', FIXTURE, '--list', '--tests', 'tests/scripts/mutation*.test.ts,tests/scripts/mutationRun.test.ts,tests/scripts/coverageReport.test.ts'], { cwd: ROOT, encoding: 'utf8' });
        expect(JSON.parse(out).tests).toEqual(['tests/scripts/mutationRun.test.ts', 'tests/scripts/mutationSummary.test.ts', 'tests/scripts/coverageReport.test.ts']);
    });

    it('--all takes every site once in file order, and the shards share them out', () => {
        const whole = list('--all').sample as (Site & { n: number })[];
        expect(whole.map((s) => s.n)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(whole.map((s) => s.line)).toEqual([...whole.map((s) => s.line)].sort((a, b) => a - b));
        const shards = [1, 2, 3].map((k) => (list('--all', '--shard', `${k}/3`).sample as (Site & { n: number })[]).map((s) => s.n));
        expect(shards).toEqual([[0, 3, 6], [1, 4, 7], [2, 5]]);
        expect(() => list('--all', '--shard', '4/3')).toThrow();
    });

    it('draws the same sample for the same seed, and no site twice', () => {
        const a = list('--count', '4', '--seed', '7');
        const b = list('--count', '4', '--seed', '7');
        expect(a.sample).toEqual(b.sample);
        expect(a.sample).toHaveLength(4);
        expect(new Set(a.sample.map((s) => `${s.line} ${s.kind} ${s.was}`)).size).toBe(4);
        const seeds = [1, 2, 3, 4, 5].map((seed) => JSON.stringify(list('--count', '4', '--seed', String(seed)).sample));
        expect(new Set(seeds).size).toBeGreaterThan(1);
    });
});
