/**
 * scripts/merge-queue/cancel-leftover-runs.mjs: it cancels a merge-queue run
 * whose group's branch is gone, and nothing else.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error A plain script, with no types.
import { cancelLeftoverRuns } from '../../scripts/merge-queue/cancel-leftover-runs.mjs';

const NOW = Date.parse('2027-01-02T08:00:00Z');
const OLD = '2027-01-02T07:00:00Z';
const branch = (pr: number, digit: string) => `gh-readonly-queue/main/pr-${pr}-${digit.repeat(40)}`;
type Run = { id: number; name: string; event: string; head_branch: string; created_at: string };
const run = (id: number, head_branch: string, more: Partial<Run> = {}): Run => ({ id, name: 'CI', event: 'merge_group', head_branch, created_at: OLD, ...more });

/** The API of a repository with these unfinished runs and branches; `posts` collects what is canceled. */
function repo(runs: Run[], branches: string[], answers: { refs?: { status: number; body: unknown }; cancel?: number } = {}) {
    const posts: string[] = [];
    const api = async (method: string, path: string) => {
        if (method === 'POST') { posts.push(path); return { status: answers.cancel ?? 202, body: null }; }
        if (path.startsWith('actions/runs?')) return { status: 200, body: { workflow_runs: path.includes('status=in_progress') ? runs : [] } };
        const prefix = path.replace('git/matching-refs/', 'refs/');
        return answers.refs ?? { status: 200, body: branches.map((b) => ({ ref: `refs/heads/${b}` })).filter((r) => r.ref.startsWith(prefix)) };
    };
    return { api, posts };
}

describe('cancelLeftoverRuns', () => {
    it('cancels the run of a dropped group and leaves the rebuilt one', async () => {
        const { api, posts } = repo([run(1, branch(7, 'a')), run(2, branch(7, 'b'))], [branch(7, 'b')]);
        expect((await cancelLeftoverRuns({ api, now: NOW })).map((r: Run) => r.id)).toEqual([1]);
        expect(posts).toEqual(['actions/runs/1/cancel']);
    });
    it('leaves runs on main, of pull requests and on other branches, though the branch is gone', async () => {
        const { api, posts } = repo([
            run(1, 'main'),
            run(2, 'topic', { event: 'pull_request' }),
            run(3, branch(7, 'a'), { event: 'pull_request' }),
            run(4, 'gh-readonly-queue/main/other'),
        ], []);
        expect(await cancelLeftoverRuns({ api, now: NOW })).toEqual([]);
        expect(posts).toEqual([]);
    });
    it('leaves its own run and one just started', async () => {
        const { api, posts } = repo([run(1, branch(7, 'a')), run(2, branch(8, 'a'), { created_at: '2027-01-02T07:59:00Z' })], []);
        await cancelLeftoverRuns({ api, now: NOW, ownRunId: '1' });
        expect(posts).toEqual([]);
    });
    it('cancels nothing when the branches cannot be read', async () => {
        for (const refs of [{ status: 404, body: null }, { status: 500, body: null }, { status: 200, body: {} }]) {
            const { api, posts } = repo([run(1, branch(7, 'a'))], [], { refs });
            await expect(cancelLeftoverRuns({ api, now: NOW })).rejects.toThrow();
            expect(posts).toEqual([]);
        }
    });
    it('goes on when a run finished before it was canceled', async () => {
        const { api, posts } = repo([run(1, branch(7, 'a')), run(2, branch(8, 'a'))], [], { cancel: 409 });
        await cancelLeftoverRuns({ api, now: NOW });
        expect(posts).toHaveLength(2);
    });
    it('only names them on a dry run', async () => {
        const { api, posts } = repo([run(1, branch(7, 'a'))], []);
        expect(await cancelLeftoverRuns({ api, now: NOW, dryRun: true })).toHaveLength(1);
        expect(posts).toEqual([]);
    });
});
