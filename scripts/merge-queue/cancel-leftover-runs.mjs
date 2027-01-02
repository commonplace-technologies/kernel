#!/usr/bin/env node
// Cancels the merge queue's leftover runs (.github/workflows/queue-cleanup.yml).
//
// The queue tests each group of pull requests on a branch of its own,
// gh-readonly-queue/<base>/pr-<number>-<base commit>, and deletes the branch
// when the group merges or is dropped. A group is dropped when its checks
// take longer than the queue allows, and every group behind it is then
// rebuilt on a new branch. The old groups' runs go on, though nothing can
// merge from them, and hold the machines the new groups wait for.
//
// A run is canceled only when all of these hold:
// - a merge group started it (never a pull request's run, or one on main);
// - its branch is one of the queue's, and the API answers that the branch
//   is gone. Any other answer, or none, ends the script with nothing
//   further canceled;
// - it is older than two minutes, so that a branch just made has had time
//   to show;
// - it is not the run this script is in.
//
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=<owner>/<name> node scripts/merge-queue/cancel-leftover-runs.mjs [--dry-run]
import { pathToFileURL } from 'node:url';

const QUEUE_BRANCH = /^gh-readonly-queue\/.+\/pr-\d+-[0-9a-f]{40}$/;
const UNFINISHED = ['queued', 'in_progress', 'pending', 'waiting', 'requested'];
const MIN_AGE_MS = 2 * 60_000;

/**
 * Cancels the leftover runs and returns them. `api(method, path)` calls
 * the repository's REST API and resolves to `{ status, body }`.
 */
export async function cancelLeftoverRuns({ api, now = Date.now(), ownRunId, dryRun = false, log = () => {} }) {
    const read = async (path) => {
        const { status, body } = await api('GET', path);
        if (status !== 200) throw new Error(`GET ${path}: HTTP ${status}`);
        return body;
    };
    // The runs first, then the branches: a branch that is missing now was not merely late to be made.
    const runs = new Map();
    for (const state of UNFINISHED) {
        for (const run of (await read(`actions/runs?event=merge_group&status=${state}&per_page=100`)).workflow_runs) runs.set(run.id, run);
    }
    const canceled = [];
    for (const run of runs.values()) {
        if (run.event !== 'merge_group' || !QUEUE_BRANCH.test(run.head_branch ?? '')) continue;
        if (String(run.id) === String(ownRunId) || !(now - Date.parse(run.created_at) >= MIN_AGE_MS)) continue;
        const ref = `refs/heads/${run.head_branch}`;
        const refs = await read(`git/matching-refs/heads/${run.head_branch}`);
        if (!Array.isArray(refs)) throw new Error(`The branches named like ${run.head_branch} did not come as a list.`);
        if (refs.some((r) => r.ref === ref)) continue;
        log(`${dryRun ? 'would cancel' : 'canceling'} ${run.name} ${run.id}: ${run.head_branch} is gone`);
        if (!dryRun) {
            const { status } = await api('POST', `actions/runs/${run.id}/cancel`);
            // 409: the run finished in the meantime.
            if (status !== 202 && status !== 409) throw new Error(`Canceling run ${run.id}: HTTP ${status}`);
        }
        canceled.push(run);
    }
    return canceled;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_API_URL = 'https://api.github.com' } = process.env;
    const api = async (method, path) => {
        const res = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
            method,
            headers: { accept: 'application/vnd.github+json', ...(GITHUB_TOKEN && { authorization: `Bearer ${GITHUB_TOKEN}` }) },
        });
        const text = await res.text();
        return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    const canceled = await cancelLeftoverRuns({ api, ownRunId: GITHUB_RUN_ID, dryRun: process.argv.includes('--dry-run'), log: console.log });
    console.log(`${canceled.length} leftover run${canceled.length === 1 ? '' : 's'}.`);
}
