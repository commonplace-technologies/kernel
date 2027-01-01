// scripts/mutation/summary.mjs: every listed target must report, and a
// file's share of noticed faults may not fall past its baseline's slack.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const TARGETS: string[] = JSON.parse(readFileSync(join(ROOT, 'scripts/mutation/targets.json'), 'utf8')).targets.map((t: { file: string }) => t.file);

function result(file: string, noticed: number, planted = 10) {
    const results = Array.from({ length: planted }, (_, i) => ({ line: i + 1, kind: 'operator', was: '<', became: '<=', verdict: i < noticed ? 'noticed' : 'survived' }));
    return { file, tests: 1, sites: 100, planted, noticed, survived: planted - noticed, cleanSeconds: 1, results };
}
function reports(...all: ReturnType<typeof result>[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'mutation-summary-'));
    all.forEach((r, i) => writeFileSync(join(dir, `r${i}.json`), JSON.stringify(r)));
    return dir;
}
function run(dir: string, ...options: string[]) {
    const r = spawnSync('node', ['scripts/mutation/summary.mjs', '--in', dir, ...options], { cwd: ROOT, encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
function baseline(dir: string, shares: Record<string, number>): string {
    const path = join(dir, 'held.txt');
    writeFileSync(path, JSON.stringify(shares));
    return path;
}

describe('mutation summary', () => {
    it('reports the share noticed and lists the survivors', () => {
        const dir = reports(...TARGETS.map((file) => result(file, 7)));
        const { status, stdout } = run(dir, '--check', '--baseline', join(dir, 'none'));
        expect(status).toBe(0);
        expect(stdout).toContain(`${7 * TARGETS.length} of ${10 * TARGETS.length} planted faults were noticed by a test (70%)`);
        expect(stdout).toContain('- line 8, operator: `<`');
    });

    it('fails the check when a listed target has no result', () => {
        const dir = reports(...TARGETS.slice(1).map((file) => result(file, 7)));
        const failed = run(dir, '--check', '--baseline', join(dir, 'none'));
        expect(failed.status).toBe(1);
        expect(failed.stderr).toContain(`${TARGETS[0]}: no result`);
        expect(run(dir, '--check', '--any', '--baseline', join(dir, 'none')).status).toBe(0);
    });

    it('counts a target that planted no fault as having no result', () => {
        const dir = reports(result(TARGETS[0], 0, 0), ...TARGETS.slice(1).map((file) => result(file, 7)));
        expect(run(dir, '--check', '--baseline', join(dir, 'none')).status).toBe(1);
    });

    it('holds each share with ten points of slack', () => {
        const dir = reports(...TARGETS.map((file) => result(file, 6)));
        const held = (share: number) => baseline(dir, Object.fromEntries(TARGETS.map((file) => [file, share])));
        expect(run(dir, '--check', '--baseline', held(0.7)).status).toBe(0);
        const failed = run(dir, '--check', '--baseline', held(0.75));
        expect(failed.status).toBe(1);
        expect(failed.stderr).toContain('60% of faults noticed, below its baseline 75%');
    });

    it('checks no share of a sample the baseline does not hold, but still wants every target', () => {
        const dir = reports(...TARGETS.map((file) => ({ ...result(file, 2), seed: 77 })));
        const held = baseline(dir, Object.fromEntries(TARGETS.map((file) => [file, 0.9])));
        expect(run(dir, '--check', '--baseline', held).status).toBe(1);
        const fresh = run(dir, '--check', '--no-baseline', '--baseline', held, '--title', 'Fresh sample');
        expect(fresh.status).toBe(0);
        expect(fresh.stdout).toContain('## Fresh sample');
        expect(fresh.stdout).toContain('Seed 77.');
        const part = reports(result(TARGETS[0], 2));
        expect(run(part, '--check', '--no-baseline').status).toBe(1);
        expect(run(dir, '--write', '--no-baseline', '--baseline', held).status).toBe(2);
    });

    it('fails the check when a listed target has no baseline entry', () => {
        const dir = reports(...TARGETS.map((file) => result(file, 6)));
        const partial = baseline(dir, Object.fromEntries(TARGETS.slice(1).map((file) => [file, 0.6])));
        const failed = run(dir, '--check', '--baseline', partial);
        expect(failed.status).toBe(1);
        expect(failed.stderr).toContain(`${TARGETS[0]}: no baseline entry`);
        expect(run(dir, '--check', '--any', '--baseline', partial).status).toBe(0);
    });
});
