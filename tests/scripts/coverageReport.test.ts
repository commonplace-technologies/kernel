// scripts/coverage/report.mjs: shards merged, the counts, and the ratchet.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const at = (line: number) => ({ start: { line, column: 0 }, end: { line, column: 10 } });

/** One file's record in a shard report: which of its 4 statements, 2 functions and 2 branch sides ran. */
function record(s: number[], f: number[], b: number[]) {
    return {
        statementMap: { 0: at(1), 1: at(2), 2: at(3), 3: at(4) },
        fnMap: { 0: { name: 'a', loc: at(1) }, 1: { name: 'b', loc: at(3) } },
        branchMap: { 0: { type: 'if', locations: [at(2), at(3)] } },
        s: Object.fromEntries(s.map((n, i) => [i, n])),
        f: Object.fromEntries(f.map((n, i) => [i, n])),
        b: { 0: b },
    };
}
/** A file of 20 statements, none run. */
function unrun() {
    const ids = Array.from({ length: 20 }, (_, i) => i);
    return { statementMap: Object.fromEntries(ids.map((i) => [i, at(i + 1)])), fnMap: {}, branchMap: {}, s: Object.fromEntries(ids.map((i) => [i, 0])), f: {}, b: {} };
}

function shards(...reports: Record<string, unknown>[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'coverage-report-'));
    reports.forEach((report, i) => {
        mkdirSync(join(dir, `shard-${i + 1}`));
        writeFileSync(join(dir, `shard-${i + 1}`, 'coverage-final.json'), JSON.stringify(report));
    });
    return dir;
}
function run(dir: string, ...options: string[]) {
    const out = join(dir, 'out');
    const result = spawnSync('node', ['scripts/coverage/report.mjs', '--in', dir, '--out', out, ...options], { cwd: ROOT, encoding: 'utf8' });
    const counts = result.status === 2 ? null : JSON.parse(readFileSync(join(out, 'counts.json'), 'utf8'));
    return { status: result.status, stderr: result.stderr, stdout: result.stdout, counts };
}
function baseline(dir: string, counts: Record<string, unknown>): string {
    const path = join(dir, 'baseline.json');
    writeFileSync(path, JSON.stringify(counts));
    return path;
}

const A = '/runner/work/kernel/packages/kernel/src/core/made-up/A.ts';
const TEST = '/runner/work/kernel/packages/kernel/src/core/made-up/A.test.ts';
const HELPER = '/runner/work/kernel/packages/kernel/src/core/made-up/A.testutil.ts';
const NEW_REL = ['packages', 'kernel-made-up', 'src', 'New'].join('/') + '.ts';
const NEW = `/elsewhere/${NEW_REL}`;

describe('coverage report', () => {
    it('counts a statement, function or branch as run when any shard ran it', () => {
        const dir = shards({ [A]: record([1, 0, 0, 0], [1, 0], [1, 0]) }, { [A]: record([0, 2, 0, 0], [0, 0], [0, 3]) });
        const { status, counts } = run(dir);
        expect(status).toBe(0);
        expect(counts).toEqual({ statementsNeverRun: 2, functionsNeverCalled: 1, branchesNeverTaken: 0, throwsNeverRun: 0, filesNeverRun: [] });
    });

    it('leaves tests and their helpers out, and lists a file no test runs', () => {
        const dir = shards({ [A]: record([1, 1, 1, 1], [1, 1], [1, 1]), [TEST]: unrun(), [HELPER]: unrun(), [NEW]: unrun() });
        const { counts } = run(dir);
        expect(counts.statementsNeverRun).toBe(20);
        expect(counts.filesNeverRun).toEqual([NEW_REL]);
    });

    it('refuses shard reports that hold no source file', () => {
        expect(run(shards({})).status).toBe(2);
        expect(run(shards({ [TEST]: unrun() })).status).toBe(2);
    });

    it('refuses one empty shard report beside a full one', () => {
        expect(run(shards({ [A]: record([1, 1, 1, 1], [1, 1], [1, 1]) }, {})).status).toBe(2);
        expect(run(shards({ [A]: record([1, 1, 1, 1], [1, 1], [1, 1]) }, { [TEST]: unrun() })).status).toBe(2);
    });

    it('passes the check inside the slack, fails past it', () => {
        const dir = shards({ [A]: record([1, 0, 0, 0], [1, 0], [1, 0]) });
        const held = { statementsNeverRun: 0, functionsNeverCalled: 0, branchesNeverTaken: 0, throwsNeverRun: 0, filesNeverRun: [] };
        expect(run(dir, '--check', '--baseline', baseline(dir, held)).status).toBe(0);

        const many = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`/r/packages/kernel/src/core/made-up/F${i}.ts`, { ...unrun(), statementMap: Object.fromEntries(Array.from({ length: 19 }, (_, j) => [j, at(j + 1)])), s: Object.fromEntries(Array.from({ length: 19 }, (_, j) => [j, 0])) }]));
        const worse = shards(many);
        const failed = run(worse, '--check', '--baseline', baseline(worse, held));
        expect(failed.status).toBe(1);
        expect(failed.stderr).toContain('statementsNeverRun is 285');
    });

    it('fails the check at once when a file joins the files no test runs', () => {
        const dir = shards({ [A]: record([1, 1, 1, 1], [1, 1], [1, 1]), [NEW]: unrun() });
        const held = { statementsNeverRun: 20, functionsNeverCalled: 0, branchesNeverTaken: 0, throwsNeverRun: 0, filesNeverRun: [] };
        const failed = run(dir, '--check', '--baseline', baseline(dir, held));
        expect(failed.status).toBe(1);
        expect(failed.stderr).toContain(`${NEW_REL} is new to the files no test runs`);
        const known = { ...held, filesNeverRun: [NEW_REL] };
        expect(run(dir, '--check', '--baseline', baseline(dir, known)).status).toBe(0);
    });
});
