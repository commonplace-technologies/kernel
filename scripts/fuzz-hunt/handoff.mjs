#!/usr/bin/env node
// The fix handoff for fuzz hunt buckets (plan item 7;
// tests/core/tests/fuzz/hunt/README.md, "Fix handoff").
//
//   node scripts/fuzz-hunt/handoff.mjs [--repo owner/name] [--severity crash,invalid,wrong-result] [--mark <issue>...]
//
// Lists the open `fuzz-hunt` issues still labeled `needs-thread`, worst
// first, each with the brief its fix thread starts from, as JSON on stdout.
// It also lists, with `again: true`, open issues labeled `thread-started`
// that the latest completed hunt run hit: their fix merged (or its thread
// ended) and the bucket came back without reopening, so triage left the
// label as it was. Check that no thread is still on one before starting it.
// `--severity` keeps only those severities (default: all but `refusal`,
// which waits for a batch). `--mark` swaps `needs-thread` for
// `thread-started` on the issues named, once a thread has taken them, so
// no bucket ever gets two threads.
import { execFileSync } from 'node:child_process';

const SEVERITY_ORDER = ['wrong-result', 'invalid', 'crash', 'refusal'];

function parseArgs(argv) {
    const args = { repo: process.env.GITHUB_REPOSITORY ?? 'commonplace-technologies/kernel', severity: ['wrong-result', 'invalid', 'crash'], mark: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--repo') args.repo = argv[++i];
        else if (a === '--severity') args.severity = argv[++i].split(',');
        else if (a === '--mark') while (argv[i + 1] && !argv[i + 1].startsWith('--')) args.mark.push(Number(argv[++i]));
        else throw new Error(`handoff: unknown argument ${a}`);
    }
    return args;
}

const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf-8', input, stdio: ['pipe', 'pipe', 'inherit'] });
const ghJSON = (path, method = 'GET', body) => {
    const out = gh(['api', '-X', method, path, ...(body ? ['--input', '-'] : [])], body ? JSON.stringify(body) : undefined);
    return out.trim() ? JSON.parse(out) : null;
};

/** The brief a fix thread starts from. */
export function brief(issue, severity, bucket) {
    return [
        `Fix fuzz hunt bucket ${bucket} (${severity}): ${issue.title.replace(/^Fuzz hunt: /, '')}.`,
        `Issue: ${issue.html_url}. It holds the shrunk case, the messages, the top kernel frame, the bucket's history and a ready guard test.`,
        `Deliver, in one kernel PR (up to 4 open PRs per subsystem; no stacked PRs):`,
        `1. A root-cause line in the PR and on the issue: what in the kernel is wrong, not what the fuzzer did.`,
        `2. The guard from the issue committed as tests/core/tests/fuzz/hunt/guards/hunt-${bucket}.test.ts with it.fails flipped to it, passing.`,
        `3. A hunt rerun on the branch showing the bucket is gone: Actions > Fuzz hunt > Run workflow on the branch, file_issues off, targets as the issue lists; or locally FUZZ_HUNT_TARGETS=<target> FUZZ_HUNT_MINUTES=10 npm run fuzz:hunt. Paste the summary table.`,
        `4. npm run fuzz:soak green against a same-main baseline (the gate must not lose ground).`,
        `A clean typed refusal is an acceptable fix only where a ruling already makes it the answer; say which. Close the issue as completed when the fix merges, naming the PR in the closing note; the next hunt run reopens it (labeled recurred) if the bucket comes back.`,
        `Messages: a new refusal or notice sentence goes in packages/kernel/src/core/messages/messagesEn.ts, keyed by its code, and is raised with say('<code>', {...}). A sentence written in place (a message, detail or reason value, or text passed to a refusal helper such as refuse(...)) fails check:ratchets (message-literals.mjs); text no person reads is marked /* internal */ just before it; a PR that removes such literals runs that script with --write.`,
        `Merging: a non-controversial PR (bug fix, guard or test, CI, internal refactor) goes into the merge queue once it is green. Public prose or docs, user-visible behavior that needs the owner's call, public API changes and releases wait for the owner.`,
    ].join('\n');
}

/** The id of the latest completed scheduled hunt run, as a string, or ''. */
function latestHuntRun(repo) {
    const runs = ghJSON(`repos/${repo}/actions/workflows/fuzz-hunt.yml/runs?event=schedule&status=completed&per_page=1`);
    return String(runs?.workflow_runs?.[0]?.id ?? '');
}

/** Whether the issue's run history (triage's stats-data comment) lists that run. */
export function hitIn(issue, runId) {
    const m = /<!-- stats-data (\{.*?\}) -->/.exec(issue.body ?? '');
    if (!m) return false;
    try {
        return (JSON.parse(m[1]).runs ?? []).some((r) => String(r.run) === runId && r.hits > 0);
    } catch {
        return false;
    }
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.mark.length) {
        for (const n of args.mark) {
            // A bucket that came back while still open carries `thread-started`
            // without `needs-thread`: add the one, drop the other only if it is there.
            const labels = ghJSON(`repos/${args.repo}/issues/${n}/labels`).map((l) => l.name);
            if (labels.includes('needs-thread')) ghJSON(`repos/${args.repo}/issues/${n}/labels/needs-thread`, 'DELETE');
            if (!labels.includes('thread-started')) ghJSON(`repos/${args.repo}/issues/${n}/labels`, 'POST', { labels: ['thread-started'] });
        }
        return;
    }
    const out = [];
    const lastRun = latestHuntRun(args.repo);
    for (const label of ['needs-thread', 'thread-started']) {
        for (let page = 1; ; page++) {
            const items = ghJSON(`repos/${args.repo}/issues?labels=fuzz-hunt,${label}&state=open&per_page=100&page=${page}`);
            for (const it of items) {
                if (it.pull_request) continue;
                const names = it.labels.map((l) => l.name);
                const again = label === 'thread-started';
                if (again && (names.includes('needs-thread') || !lastRun || !hitIn(it, lastRun))) continue;
                const severity = names.find((n) => n.startsWith('hunt:'))?.slice(5) ?? 'crash';
                if (!args.severity.includes(severity)) continue;
                const bucket = /<!-- fuzz-hunt-bucket: ([\w-]+) -->/.exec(it.body ?? '')?.[1] ?? '?';
                out.push({ number: it.number, url: it.html_url, title: it.title, severity, bucket, ...(again ? { again: true } : {}), brief: brief(it, severity, bucket) });
            }
            if (items.length < 100) break;
        }
    }
    out.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.number - b.number);
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
