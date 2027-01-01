/**
 * scripts/check-public-text.mjs on a pull request's commits and on the merge
 * queue's: it checks every commit the pull request adds and none that main
 * already has, and it checks the squash commit the queue would land.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '../../scripts/check-public-text.mjs');
// A text the check refuses: an issue number with no repository. Built in
// pieces so this file does not carry it.
const FLAGGED = ['Fixes the count (as ', '#', '1710 did).'].join('');

let dir: string;
const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@example.com' } }).trim();
const commit = (file: string, message: string) => {
    writeFileSync(path.join(dir, file), `${file}\n`);
    git('add', file);
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
};
const check = (...args: string[]) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, PR_TITLE: 'A title', PR_BODY: 'A description.', PR_BRANCH: 'topic' } });
    return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
};

beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'public-text-'));
    git('init', '-q', '-b', 'main');
    commit('a.txt', 'First');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A pull request's test merge: its branch merged onto main as main is now. */
function testMerge(branch: string) {
    git('checkout', '-q', '--detach', 'main');
    git('merge', '-q', '--no-ff', '-m', `Merge ${branch} into main`, branch);
}

describe('check-public-text --pr', () => {
    it('leaves out commits main gained after the pull request\'s base', () => {
        const base = git('rev-parse', 'HEAD');
        git('checkout', '-q', '-b', 'topic');
        commit('b.txt', 'A clean change');
        git('checkout', '-q', 'main');
        commit('c.txt', `Landed earlier\n\n${FLAGGED}`);
        testMerge('topic');
        const r = check('--pr', base);
        expect(r.out).toContain('clean');
        expect(r.ok).toBe(true);
    });

    it('still refuses a commit the pull request adds', () => {
        const base = git('rev-parse', 'HEAD');
        git('checkout', '-q', '-b', 'topic');
        commit('b.txt', `A change\n\n${FLAGGED}`);
        git('checkout', '-q', 'main');
        commit('c.txt', 'Landed earlier');
        testMerge('topic');
        const r = check('--pr', base);
        expect(r.ok).toBe(false);
        expect(r.out).toContain('private issue number');
    });

    it('refuses the title and description', () => {
        const base = git('rev-parse', 'HEAD');
        const r = spawnSync(process.execPath, [SCRIPT, '--pr', base], { cwd: dir, encoding: 'utf8', env: { ...process.env, PR_TITLE: 'A title', PR_BODY: FLAGGED, PR_BRANCH: 'topic' } });
        expect(r.status).not.toBe(0);
        expect(`${r.stderr}`).toContain('pull request description');
    });
});

describe('check-public-text --commits (the merge queue)', () => {
    it('refuses a squash commit whose message the check refuses', () => {
        const base = git('rev-parse', 'HEAD');
        commit('b.txt', `A change (#1770)\n\n## What changes\n\nThe count moves\n${FLAGGED}`);
        const r = check('--commits', base);
        expect(r.ok).toBe(false);
        expect(r.out).toContain('private issue number');
    });

    it('passes a clean squash commit', () => {
        const base = git('rev-parse', 'HEAD');
        commit('b.txt', 'A change (#1770)\n\nThe count moves.');
        expect(check('--commits', base).ok).toBe(true);
    });
});
