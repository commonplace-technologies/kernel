#!/usr/bin/env node
// The fuzz hunt's triage (plan items 3 and 4; tests/core/tests/fuzz/hunt/README.md).
//
//   node scripts/fuzz-hunt/triage.mjs --in <shard dir> --out <dir> [--issues] [--run-url <url>] [--max-new <n>]
//
// Reads every shard's output under --in (the hunt test's FUZZ_HUNT_OUT
// files, in any subfolders, and any `.inflight.json` a killed shard left),
// merges them by bucket id, and writes to --out:
//
//   buckets.json          the run record and every bucket, merged across shards, worst first
//   summary.md            the run in one table (the workflow shows it as the job summary)
//   guards/hunt-<id>.test.ts  a ready-to-commit guard per bucket, as `it.fails`
//
// With --issues (and GH_TOKEN, GITHUB_REPOSITORY set) it keeps one GitHub
// issue per bucket, labeled `fuzz-hunt`: a new bucket opens one (labeled
// `needs-thread`, which the fix handoff reads), a bucket already open gets
// its counts updated, and a bucket whose issue was closed as completed
// reopens it (labeled `recurred`). An issue closed as not planned stays
// closed. An open issue whose guard is on the default branch as a passing
// `it` (its fix merged) and whose bucket this run did not hit is closed as
// completed. An issue rekeyed when the key changed carries
// `<!-- fuzz-hunt-alias: <old id> -->` and answers to both ids. Each run
// also adds one JSON line to the `fuzz-hunt-log` issue (runRecord), which
// the tail metric reads. At most --max-new issues (default 15) open in one run; the rest
// wait in summary.md for the next.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GUARDS_DIR = join(ROOT_DIR, 'tests/core/tests/fuzz/hunt/guards');

const SEVERITY_ORDER = ['wrong-result', 'invalid', 'crash', 'refusal'];
const MARKER = (id) => `<!-- fuzz-hunt-bucket: ${id} -->`;

function parseArgs(argv) {
    const args = { issues: false, maxNew: 15, runUrl: '' };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--in') args.in = argv[++i];
        else if (a === '--out') args.out = argv[++i];
        else if (a === '--issues') args.issues = true;
        else if (a === '--run-url') args.runUrl = argv[++i];
        else if (a === '--max-new') args.maxNew = Number(argv[++i]);
        else throw new Error(`triage: unknown argument ${a}`);
    }
    if (!args.in || !args.out) throw new Error('triage: --in and --out are required');
    return args;
}

function walk(dir, out = []) {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (name.endsWith('.json')) out.push(full);
    }
    return out;
}

/** The shard outputs and the cases killed shards were running. */
export function readShards(dir) {
    const shards = [];
    const hung = [];
    for (const file of walk(dir)) {
        const data = JSON.parse(readFileSync(file, 'utf-8'));
        if (file.endsWith('.inflight.json')) hung.push({ file, ...data });
        else if (data && data.meta && Array.isArray(data.buckets)) shards.push({ file, ...data });
    }
    return { shards, hung };
}

const jsonSize = (v) => JSON.stringify(v).length;

/** One bucket per id, counts summed, the smallest shrunk case kept. */
export function mergeBuckets(shards, hung) {
    const merged = new Map();
    for (const s of shards) {
        for (const b of s.buckets) {
            const m = merged.get(b.id);
            if (!m) {
                merged.set(b.id, { ...structuredClone(b), shards: [s.meta.shard] });
                continue;
            }
            m.count += b.count;
            m.shards.push(s.meta.shard);
            for (const [t, n] of Object.entries(b.targets)) m.targets[t] = (m.targets[t] ?? 0) + n;
            for (const tag of b.tags) if (!m.tags.includes(tag)) m.tags.push(tag);
            if (SEVERITY_ORDER.indexOf(b.severity) < SEVERITY_ORDER.indexOf(m.severity)) m.severity = b.severity;
            if (b.smallest.size < m.smallest.size) m.smallest = b.smallest;
            if (b.shrunk && (!m.shrunk || jsonSize(b.shrunk.case) < jsonSize(m.shrunk.case))) m.shrunk = b.shrunk;
            if (b.flaky) m.flaky = true;
        }
    }
    // A shard the job timeout killed: the case it was running hung (or ran
    // past the budget). Its own bucket, keyed by target, so it files once.
    for (const h of hung) {
        const id = `hang-${h.target.replace(/[^a-z0-9]+/gi, '-')}`;
        const example = { target: h.target, seed: h.seed, index: h.index, case: h.case, size: jsonSize(h.case) };
        const m = merged.get(id);
        if (m) {
            m.count++;
            if (example.size < m.smallest.size) m.smallest = example;
            continue;
        }
        merged.set(id, {
            id, key: { kind: 'hang', op: h.target, reason: 'msg:case ran past the shard timeout', frame: '', engine: '' },
            severity: 'crash', count: 1, targets: { [h.target]: 1 }, tags: [], errors: [`started ${h.startedAt}, never finished`],
            first: example, smallest: example, shards: [],
        });
    }
    return [...merged.values()].sort((a, b) =>
        SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || b.count - a.count);
}

/** The case a guard replays: the shrunk one, else the smallest drawn. */
function guardCase(b) {
    return b.shrunk ? { target: b.shrunk.target, case: b.shrunk.case } : { target: b.smallest.target, case: b.smallest.case };
}

export function bucketTitle(b) {
    const reason = b.key.reason.replace(/^(?:code|rule|msg):/, (p) => (p === 'rule:' ? 'rule ' : ''));
    const where = b.key.frame ? ` in ${b.key.frame}` : '';
    return `Fuzz hunt: ${b.key.op} ${b.key.kind}: ${reason}${where}`.slice(0, 150);
}

/** A guard test for the bucket, as `it.fails` (the fix flips it to `it`). */
export function guardFile(b, issueUrl = '') {
    const { target, case: c } = guardCase(b);
    // JSON string literals are valid TypeScript string literals, whatever the message holds.
    const name = JSON.stringify(`hunt bucket ${b.id}: ${bucketTitle(b).replace(/^Fuzz hunt: /, '')}`);
    return [
        `// Guard for fuzz hunt bucket ${b.id}, generated by scripts/fuzz-hunt/triage.mjs.`,
        issueUrl ? `// Issue: ${issueUrl}` : `// Issue: the open \`fuzz-hunt\` issue whose body carries ${MARKER(b.id)}`,
        `// It is \`it.fails\` while the bucket reproduces. The fix's PR flips it to \`it\`.`,
        `// The test fails if the case still fails, in this bucket or another.`,
        `import { it } from 'vitest';`,
        `import { expectCleanReplay } from '../guard';`,
        ``,
        `const CASE: unknown = ${JSON.stringify(c, null, 4)};`,
        ``,
        `it.fails(${name}, async () => {`,
        `    await expectCleanReplay(${JSON.stringify(target)}, ${JSON.stringify(b.id)}, CASE);`,
        `}, 120_000);`,
        ``,
    ].join('\n');
}

/**
 * The bucket's history, kept in its issue body: totals, first and last
 * seen, how often it came back, and hits per hunt run (the last 90 runs),
 * which the tail metric reads (plan item 10).
 */
function statsBlock(b, prior, runUrl, { reopened = false } = {}) {
    const total = (prior?.total ?? 0) + b.count;
    const first = prior?.firstSeen ?? new Date().toISOString().slice(0, 10);
    const last = new Date().toISOString().slice(0, 10);
    const data = {
        total, firstSeen: first, lastSeen: last,
        reopened: (prior?.reopened ?? 0) + (reopened ? 1 : 0),
        runs: [...(prior?.runs ?? []), { run: process.env.RUN_ID ?? 'local', hits: b.count }].slice(-90),
    };
    const targets = Object.entries(b.targets).map(([t, n]) => `${t} ×${n}`).join(', ');
    return [
        '<!-- stats -->',
        `| Seen in all | First seen | Last seen | Last run | Targets (last run) |`,
        `|---|---|---|---|---|`,
        `| ${total} | ${first} | ${last} | ${runUrl ? `[run](${runUrl}) ×${b.count}` : `×${b.count}`} | ${targets} |`,
        `<!-- stats-data ${JSON.stringify(data)} -->`,
        '<!-- /stats -->',
    ].join('\n');
}

function readPriorStats(body) {
    const m = /<!-- stats-data (\{.*?\}) -->/.exec(body ?? '');
    return m ? JSON.parse(m[1]) : undefined;
}

export function issueBody(b, runUrl) {
    const { target, case: c } = guardCase(b);
    const shrunk = b.shrunk
        ? `Shrunk case (target \`${target}\`: ${b.shrunk.dropped} steps dropped, ${b.shrunk.simplified} values simplified in ${b.shrunk.runs} runs${b.shrunk.outOfBudget ? ', stopped by its budget' : ''})`
        : `Smallest drawn case, not shrunk (target \`${target}\`)`;
    const frame = b.key.frame ? `\`${b.key.frame}\`` : b.key.kind === 'invariant-violation' ? '(none: the validator caught it after the step)' : '(none)';
    const blocks = [
        [MARKER(b.id),
            'A root-cause bucket the nightly fuzz hunt found (tests/core/tests/fuzz/hunt/README.md). The hunt is separate from the gate nightly: this issue does not reset the green count.'],
        [statsBlock(b, undefined, runUrl)],
        ['| | |', '|---|---|',
            `| Severity | **${b.severity}** |`,
            `| Kind | \`${b.key.kind}\` |`,
            `| Step | \`${b.key.op}\` |`,
            `| Reason | \`${b.key.reason}\` |`,
            `| Top kernel frame | ${frame} |`,
            `| Engine | ${b.key.engine || '(not known)'} |`,
            `| Geometry tags | ${b.tags.join(', ') || '(none)'} |`,
            ...(b.flaky ? ['| Note | The drawn case did not fail the same way on re-run: nondeterministic. |'] : [])],
        ['**Messages**'],
        ['```', ...(b.shrunk?.errors ?? b.errors).map((e) => String(e).slice(0, 400)), '```'],
        [`**${shrunk}:**`],
        ['```json', JSON.stringify(c), '```'],
        [`**Guard** (commit as \`tests/core/tests/fuzz/hunt/guards/hunt-${b.id}.test.ts\`; the fix flips \`it.fails\` to \`it\`):`],
        ['```ts', guardFile(b).trimEnd(), '```'],
    ];
    if (b.stack) blocks.push(['<details><summary>Stack</summary>', '', '```', b.stack, '```', '</details>']);
    return blocks.map((lines) => lines.join('\n')).join('\n\n');
}

function gh(args, input) {
    return execFileSync('gh', args, { encoding: 'utf-8', input, stdio: ['pipe', 'pipe', 'inherit'] });
}

function ghJSON(path, method = 'GET', fields = {}) {
    const args = ['api', '-X', method, path];
    let input;
    if (method !== 'GET') {
        args.push('--input', '-');
        input = JSON.stringify(fields);
    }
    const out = gh(args, input);
    return out.trim() ? JSON.parse(out) : null;
}

function ensureLabel(repo, name, color, description) {
    try {
        ghJSON(`repos/${repo}/labels`, 'POST', { name, color, description });
    } catch { /* exists */ }
}

/** Every `fuzz-hunt` issue, open and closed, by bucket id. */
function existingIssues(repo) {
    const byId = new Map();
    for (let page = 1; ; page++) {
        const items = ghJSON(`repos/${repo}/issues?labels=fuzz-hunt&state=all&per_page=100&page=${page}`);
        for (const it of items) {
            if (it.pull_request) continue;
            for (const id of issueBucketIds(it)) byId.set(id, it);
        }
        if (items.length < 100) break;
    }
    return byId;
}

/**
 * One JSON line per hunt run on the `fuzz-hunt-log` issue: the run, its
 * seed and generator version, the CPU seconds and cases per target, and
 * the hits per bucket, including runs that found nothing. The tail metric
 * (new buckets per CPU-hour, Chao1) is computed from it.
 */
export function runRecord(shards, buckets) {
    const targets = {};
    for (const s of shards) for (const [t, st] of Object.entries(s.stats)) {
        const r = (targets[t] ??= { cases: 0, failing: 0, cpuSeconds: 0 });
        r.cases += st.cases;
        r.failing += st.failing;
        r.cpuSeconds += Math.round(st.ms / 1000);
    }
    return {
        run: process.env.RUN_ID ?? 'local',
        date: new Date().toISOString(),
        commit: shards[0]?.meta.commit ?? '',
        generator: shards[0]?.meta.generator ?? '',
        seed: shards[0]?.meta.baseSeed ?? null,
        shards: shards.length,
        targets,
        hits: Object.fromEntries(buckets.map((b) => [b.id, b.count])),
        // Each bucket's severity and failure kind (`frame` is an edit that came out differently in a moved and
        // turned frame), so a reader of the log (scripts/quality/report.mjs) needs no issue to sort the hits.
        severity: Object.fromEntries(buckets.map((b) => [b.id, b.severity])),
        kind: Object.fromEntries(buckets.map((b) => [b.id, b.key?.kind ?? null])),
    };
}

function postRunLog(repo, record) {
    ensureLabel(repo, 'fuzz-hunt-log', 'EDEDED', 'The fuzz hunt run log (one comment per run)');
    const open = ghJSON(`repos/${repo}/issues?labels=fuzz-hunt-log&state=open&per_page=1`);
    const issue = open[0] ?? ghJSON(`repos/${repo}/issues`, 'POST', {
        title: 'Fuzz hunt run log', labels: ['fuzz-hunt-log'],
        body: 'One comment per nightly fuzz hunt run, as a JSON line: run, seed, generator version, CPU seconds and cases per target, hits, severity and failure kind per bucket (tests/core/tests/fuzz/hunt/README.md). Read by the tail metric and the release quality report (scripts/quality/report.mjs). Not a bug.',
    });
    ghJSON(`repos/${repo}/issues/${issue.number}/comments`, 'POST', { body: '```json\n' + JSON.stringify(record) + '\n```' });
}

function syncIssues(buckets, { runUrl, maxNew }) {
    const repo = process.env.GITHUB_REPOSITORY;
    if (!repo) throw new Error('triage --issues: GITHUB_REPOSITORY is not set');
    ensureLabel(repo, 'fuzz-hunt', '5319E7', 'A root-cause bucket the nightly fuzz hunt found');
    ensureLabel(repo, 'needs-thread', 'FBCA04', 'A fuzz hunt bucket no fix thread has taken yet');
    ensureLabel(repo, 'recurred', 'B60205', 'A fixed fuzz hunt bucket that came back');
    for (const s of SEVERITY_ORDER) ensureLabel(repo, `hunt:${s}`, 'C5DEF5', `Fuzz hunt severity: ${s}`);
    const issues = existingIssues(repo);
    const result = { opened: [], updated: [], reopened: [], waiting: [], closed: [] };
    for (const b of buckets) {
        const issue = issues.get(b.id);
        if (!issue) {
            if (result.opened.length >= maxNew) {
                result.waiting.push(b.id);
                continue;
            }
            const created = ghJSON(`repos/${repo}/issues`, 'POST', {
                title: bucketTitle(b), body: issueBody(b, runUrl),
                labels: ['fuzz-hunt', 'needs-thread', `hunt:${b.severity}`],
            });
            b.issue = created.html_url;
            result.opened.push({ id: b.id, url: created.html_url, number: created.number });
            continue;
        }
        b.issue = issue.html_url;
        const prior = readPriorStats(issue.body);
        const reopen = issue.state === 'closed' && issue.state_reason !== 'not_planned';
        const body = (issue.body ?? '').replace(/<!-- stats -->[\s\S]*?<!-- \/stats -->/, statsBlock(b, prior, runUrl, { reopened: reopen }));
        const patch = { body };
        if (reopen) {
            patch.state = 'open';
            ghJSON(`repos/${repo}/issues/${issue.number}/labels`, 'POST', { labels: ['recurred', 'needs-thread'] });
            ghJSON(`repos/${repo}/issues/${issue.number}/comments`, 'POST', {
                body: `This bucket came back after its fix: ${b.count} case(s) in ${runUrl || 'the latest hunt run'}. Reopened. The shrunk case and guard in the body are from the earlier find; the new smallest case is:\n\n\`\`\`json\n${JSON.stringify(guardCase(b).case)}\n\`\`\``,
            });
            result.reopened.push({ id: b.id, url: issue.html_url, number: issue.number });
        } else {
            result.updated.push({ id: b.id, url: issue.html_url, number: issue.number });
        }
        ghJSON(`repos/${repo}/issues/${issue.number}`, 'PATCH', patch);
    }
    closeFixed(repo, issues, buckets, runUrl, result);
    return result;
}

/** The bucket ids an issue answers to: its own, and any it was rekeyed from. */
function issueBucketIds(issue) {
    return [...(issue.body ?? '').matchAll(/<!-- fuzz-hunt-(?:bucket|alias): ([\w-]+) -->/g)].map((m) => m[1]);
}

/**
 * Closes, as completed, an open bucket issue whose guard is committed on
 * the default branch as a plain `it` (the fix flipped it) and which this
 * run did not hit. A fix thread closes its issue when the PR merges; this
 * closes any left open. If the bucket comes back, the next run reopens it.
 */
function closeFixed(repo, issues, buckets, runUrl, result) {
    const hit = new Set(buckets.map((b) => b.id));
    const seen = new Set();
    for (const issue of issues.values()) {
        if (issue.state !== 'open' || seen.has(issue.number)) continue;
        seen.add(issue.number);
        const ids = issueBucketIds(issue);
        if (ids.some((id) => hit.has(id))) continue;
        const guard = ids.map((id) => join(GUARDS_DIR, `hunt-${id}.test.ts`)).find((f) => existsSync(f));
        if (!guard || /\bit\.fails\(/.test(readFileSync(guard, 'utf-8'))) continue;
        ghJSON(`repos/${repo}/issues/${issue.number}/comments`, 'POST', {
            body: `Closed by the fuzz hunt: the guard \`${relative(ROOT_DIR, guard)}\` is on the default branch as a passing \`it\`, and ${runUrl || 'this run'} did not hit the bucket. The hunt reopens this issue if the bucket comes back.`,
        });
        ghJSON(`repos/${repo}/issues/${issue.number}`, 'PATCH', { state: 'closed', state_reason: 'completed' });
        result.closed.push({ url: issue.html_url, number: issue.number });
    }
}

export function summary(shards, buckets, sync) {
    const cases = {};
    for (const s of shards) for (const [t, st] of Object.entries(s.stats)) {
        const c = (cases[t] ??= { cases: 0, failing: 0, ms: 0 });
        c.cases += st.cases;
        c.failing += st.failing;
        c.ms += st.ms;
    }
    const lines = [
        `## Fuzz hunt`,
        '',
        `${shards.length} shard(s), commit ${shards[0]?.meta.commit?.slice(0, 7) ?? '?'}, base seed ${shards[0]?.meta.baseSeed ?? '?'}. ${buckets.length} bucket(s).`,
        '',
        '| Target | Cases | Failing | CPU min |',
        '|---|---:|---:|---:|',
        ...Object.entries(cases).map(([t, c]) => `| ${t} | ${c.cases} | ${c.failing} | ${(c.ms / 60000).toFixed(1)} |`),
        '',
    ];
    if (buckets.length) {
        lines.push('| Bucket | Severity | Count | Title | Issue |', '|---|---|---:|---|---|');
        for (const b of buckets) lines.push(`| \`${b.id}\` | ${b.severity} | ${b.count} | ${bucketTitle(b).replace(/^Fuzz hunt: /, '').replace(/[\\|]/g, (ch) => `\\${ch}`)} | ${b.issue ?? ''} |`);
    }
    if (sync) {
        lines.push('', `Issues: ${sync.opened.length} opened, ${sync.updated.length} updated, ${sync.reopened.length} reopened, ${sync.closed.length} closed as fixed, ${sync.waiting.length} waiting for the next run (cap).`);
    }
    return lines.join('\n') + '\n';
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    const { shards, hung } = readShards(args.in);
    const buckets = mergeBuckets(shards, hung);
    const sync = args.issues ? syncIssues(buckets, args) : undefined;
    const record = runRecord(shards, buckets);
    if (args.issues) postRunLog(process.env.GITHUB_REPOSITORY, record);
    mkdirSync(join(args.out, 'guards'), { recursive: true });
    for (const b of buckets) writeFileSync(join(args.out, 'guards', `hunt-${b.id}.test.ts`), guardFile(b, b.issue));
    writeFileSync(join(args.out, 'buckets.json'), JSON.stringify({ record, buckets, sync }, null, 1));
    const md = summary(shards, buckets, sync);
    writeFileSync(join(args.out, 'summary.md'), md);
    process.stdout.write(md);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
