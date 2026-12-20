#!/usr/bin/env node
// The release quality report: correctness, refusals, speed, memory,
// interchange loss and what a developer meets, for one release against the
// one before (scripts/quality/README.md says what each number counts and
// where it comes from).
//
//   node scripts/quality/report.mjs [--release <ref>] [--since <ref>] [--out <dir>]
//                                   [--measures <file.json>] [--usability <file.json>]
//                                   [--offline] [--line]
//
// --release   the release's tag or commit (default HEAD)
// --since     the release before it (default the last tag before --release that is not a preview)
// --out       writes quality.md and quality.json there (default quality-report)
// --measures  scripts/quality/measure.mjs's output, for operation times and peak memory
// --usability scripts/quality/usability.ts's output, run on the --release checkout
// --offline   reads nothing from GitHub: the fuzz hunt and refusal issue sections are left out
// --line      prints the report as one line (the daily scoreboard reads it) instead of the summary
//
// GitHub is read with the `gh` CLI (GH_TOKEN in CI). Everything else comes
// from the repository at the two refs: the corpus records and the API surface.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { corpusTally, exactShare, pct, perMillion } from './tally.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const REPO = process.env.GITHUB_REPOSITORY ?? 'commonplace-technologies/kernel';
const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const flag = (name) => argv.includes(name);

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gitOr = (fallback, ...a) => { try { return git(...a); } catch { return fallback; } };
const gh = (path) => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 1 << 28 }));
/** Every page of a list endpoint (`--paginate` can stop after the first page). */
function ghAll(path) {
    const out = [];
    for (let page = 1; ; page++) {
        const batch = gh(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
        out.push(...batch);
        if (batch.length < 100) return out;
    }
}

const releaseRef = opt('--release', 'HEAD');
const release = git('rev-parse', `${releaseRef}^{commit}`);
/**
 * The last release before it: the newest `v` tag made before the release's
 * commit, previews (a tag with a pre-release part, such as v0.2.0-pre.0) left
 * out. Not `git describe`: a patch release cut from a branch (docs/RELEASING.md)
 * is no ancestor of main.
 */
function lastRelease() {
    const at = Date.parse(git('show', '-s', '--format=%cI', release));
    for (const line of gitOr('', 'for-each-ref', '--sort=-creatordate', '--format=%(refname:short) %(creatordate:iso-strict)', 'refs/tags/v*').split('\n')) {
        const [tag, date] = line.split(' ');
        if (!tag || tag.includes('-') || Date.parse(date) > at) continue;
        if (git('rev-parse', `${tag}^{commit}`) === release) continue;
        return tag;
    }
    return '';
}
const sinceRef = opt('--since', lastRelease());
const since = sinceRef ? git('rev-parse', `${sinceRef}^{commit}`) : null;
const dateOf = (c) => git('show', '-s', '--format=%cI', c);
const window = { release: releaseRef, releaseCommit: release, releaseDate: dateOf(release), since: sinceRef || null, sinceCommit: since, sinceDate: since ? dateOf(since) : null };
const inWindow = new Set(git('rev-list', since ? `${since}..${release}` : release).split('\n').filter(Boolean));


// ── The corpus records at a commit ───────────────────────────────────────

/** Each suite's record at `commit`: its cases' step outcomes. */
function records(commit) {
    const list = gitOr('', 'ls-tree', '--name-only', `${commit}:test-models/corpus`).split('\n').filter(Boolean);
    const out = {};
    for (const suite of list) {
        const text = gitOr(null, 'show', `${commit}:test-models/corpus/${suite}/record.json`);
        if (text) out[suite] = JSON.parse(text).cases;
    }
    return out;
}

function corpus(commit) {
    const suites = {};
    for (const [suite, cases] of Object.entries(records(commit))) suites[suite] = corpusTally(cases);
    const all = corpusTally(Object.assign({}, ...Object.entries(records(commit)).map(([s, cases]) => Object.fromEntries(Object.entries(cases).map(([id, v]) => [`${s}/${id}`, v])))));
    return { suites, all };
}

// ── The fuzz hunt, from its run log and its issues ───────────────────────

const SEVERITIES = ['wrong-result', 'invalid', 'crash', 'refusal'];
const REFUSAL_CLASSES = ['refusal:not-built', 'refusal:no-valid-answer', 'refusal:uncertain', 'refusal:bad-input'];

/** Each bucket's issue: number, state, severity label, refusal class label. */
function bucketIssues() {
    const map = new Map();
    for (const i of ghAll(`repos/${REPO}/issues?labels=fuzz-hunt&state=all`)) {
        const labels = i.labels.map((l) => l.name);
        const info = {
            number: i.number, state: i.state, stateReason: i.state_reason, closedAt: i.closed_at,
            severity: SEVERITIES.find((s) => labels.includes(`hunt:${s}`)) ?? null,
            refusalClass: REFUSAL_CLASSES.find((c) => labels.includes(c)) ?? null,
            recurred: labels.includes('recurred'),
            // The title says the failure kind: `Fuzz hunt: <op> <kind>: <reason>`.
            kind: /^Fuzz hunt: \S+ ([a-z-]+):/.exec(i.title)?.[1] ?? null,
        };
        for (const m of (i.body ?? '').matchAll(/fuzz-hunt-(?:bucket|alias): ([0-9a-f]+)/g)) map.set(m[1], info);
    }
    return map;
}

/** The hunt's runs on a commit of this release, from the `fuzz-hunt-log` issue. */
function huntRuns() {
    const logs = gh(`repos/${REPO}/issues?labels=fuzz-hunt-log&state=all&per_page=10`);
    const runs = [];
    for (const issue of logs) {
        for (const c of ghAll(`repos/${REPO}/issues/${issue.number}/comments`)) {
            const m = /```json\n([\s\S]*?)\n```/.exec(c.body ?? '');
            if (!m) continue;
            try { runs.push(JSON.parse(m[1])); } catch { /* not a run line */ }
        }
    }
    return runs;
}

function hunt() {
    const issues = bucketIssues();
    const all = huntRuns();
    const runs = all.filter((r) => inWindow.has(r.commit));
    const targets = {};
    let cases = 0, cpuSeconds = 0;
    const hits = Object.fromEntries([...SEVERITIES, 'unfiled'].map((s) => [s, 0]));
    const refusalHits = Object.fromEntries([...REFUSAL_CLASSES, 'unclassified'].map((c) => [c, 0]));
    const buckets = new Map();
    let frameHits = 0;
    // Of the wrong-result and invalid hits: those the frame check found
    // (counted in their own rate, per verbs/frame case) and those the
    // postcondition gate refused and rolled back (the caller got a refusal).
    let wrongFrame = 0, gateRefused = 0;
    for (const r of runs) {
        for (const [name, t] of Object.entries(r.targets)) {
            const x = (targets[name] ??= { cases: 0, failing: 0, cpuSeconds: 0 });
            x.cases += t.cases; x.failing += t.failing; x.cpuSeconds += t.cpuSeconds;
            cases += t.cases; cpuSeconds += t.cpuSeconds;
        }
        for (const [id, n] of Object.entries(r.hits)) {
            const issue = issues.get(id);
            const sev = r.severity?.[id] ?? issue?.severity ?? 'unfiled';
            hits[sev] = (hits[sev] ?? 0) + n;
            const kind = r.kind?.[id] ?? issue?.kind;
            if (kind === 'frame') frameHits += n;
            if (sev === 'wrong-result' || sev === 'invalid') {
                if (kind === 'frame') wrongFrame += n;
                else if (kind === 'postcondition-refused') gateRefused += n;
            }
            if (sev === 'refusal') refusalHits[issue?.refusalClass ?? 'unclassified'] += n;
            const b = buckets.get(id) ?? { id, severity: sev, hits: 0, issue: issue?.number ?? null };
            b.hits += n;
            buckets.set(id, b);
        }
    }
    const frameTarget = targets['verbs/frame'] ?? { cases: 0, failing: 0 };
    const frame = { cases: frameTarget.cases, hits: frameHits };
    // A family fixed before (its issue closed as completed) that a run of this release hit again: the triage reopened it as `recurred`.
    const recurred = [];
    for (const i of ghAll(`repos/${REPO}/issues?labels=recurred&state=all`)) {
        const events = ghAll(`repos/${REPO}/issues/${i.number}/events`).filter((e) => e.event === 'labeled' && e.label?.name === 'recurred');
        const at = events.map((e) => e.created_at).filter((d) => (!window.sinceDate || d > window.sinceDate) && d <= (flag('--now') ? new Date().toISOString() : laterOf(window.releaseDate)));
        if (at.length) recurred.push({ issue: i.number, title: i.title, at: at[0] });
    }
    return {
        runs: runs.map((r) => ({ run: r.run, date: r.date, commit: r.commit.slice(0, 7), seed: r.seed, generator: r.generator, shards: r.shards })),
        runsNotInRelease: all.length - runs.length,
        cases, cpuHours: Math.round(cpuSeconds / 360) / 10, targets,
        hits,
        rates: {
            // Wrong results the kernel returned as a success: neither a
            // frame hit (its own rate below) nor a result the gate refused.
            wrongAccepted: perMillion(hits['wrong-result'] + hits.invalid - wrongFrame - gateRefused, cases),
            // The figure reports before 0.2.0 gave: every wrong-result and
            // invalid hit, frame hits and gate refusals included.
            wrongOrInvalidAll: perMillion(hits['wrong-result'] + hits.invalid, cases),
            gateRefused: perMillion(gateRefused, cases),
            wrongResult: perMillion(hits['wrong-result'], cases),
            invalid: perMillion(hits.invalid, cases),
            crash: perMillion(hits.crash, cases),
            refusal: perMillion(hits.refusal, cases),
            unfiled: perMillion(hits.unfiled, cases),
            frameDependent: perMillion(frame.hits, frame.cases),
        },
        frame,
        wrongSplit: { frame: wrongFrame, gateRefused },
        refusalHits,
        buckets: [...buckets.values()].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || b.hits - a.hits),
        recurred,
    };
}

/** For a release that is HEAD, its window runs to now; a tag's, to its commit date plus the night's hunt. */
function laterOf(date) {
    if (releaseRef === 'HEAD' || /^origin\//.test(releaseRef) || releaseRef === 'main') return new Date().toISOString();
    return new Date(Date.parse(date) + 36 * 3600 * 1000).toISOString();
}

/** Refusal issues by class: open and closed, as of now. */
function refusalIssues() {
    const out = {};
    for (const c of REFUSAL_CLASSES) {
        const list = ghAll(`repos/${REPO}/issues?labels=${encodeURIComponent(c)}&state=all`).filter((i) => !i.pull_request);
        out[c] = { open: list.filter((i) => i.state === 'open').length, closed: list.filter((i) => i.state === 'closed').length, openIssues: list.filter((i) => i.state === 'open').map((i) => i.number).sort((a, b) => a - b) };
    }
    return out;
}

// ── The API between the two releases ─────────────────────────────────────

function surface(commit) {
    const text = gitOr(null, 'show', `${commit}:scripts/kernel/api-surface.json`);
    return text ? new Set(Object.keys(JSON.parse(text).surface)) : null;
}
/** Names still exported but deprecated: every name of every `exports` group, and each class whose members are (deprecations.json). */
function deprecated(commit) {
    const text = gitOr(null, 'show', `${commit}:scripts/kernel/deprecations.json`);
    if (!text) return 0;
    const d = JSON.parse(text);
    return (d.exports ?? []).reduce((n, g) => n + (g.names?.length ?? 0), 0) + Object.keys(d.members ?? {}).length;
}
function migration() {
    const now = surface(release);
    const before = since ? surface(since) : null;
    if (!now || !before) return null;
    const removed = [...before].filter((n) => !now.has(n));
    const added = [...now].filter((n) => !before.has(n));
    return { names: now.size, added: added.length, removed: removed.length, removedNames: removed.map((n) => n.replace(/^src\/api\//, '')).slice(0, 60), deprecated: deprecated(release), deprecatedBefore: deprecated(since) };
}

// ── Put together ─────────────────────────────────────────────────────────

const report = { window, generated: new Date().toISOString() };
report.corpus = corpus(release);
report.corpusBefore = since ? corpus(since) : null;
if (!flag('--offline')) {
    report.hunt = hunt();
    report.refusalIssues = refusalIssues();
}
const readJson = (p) => (p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);
report.measures = readJson(opt('--measures'));
report.usability = readJson(opt('--usability'));
report.migration = migration();

const fmt = (v, unit = '') => (v === null || v === undefined ? 'n/a' : `${typeof v === 'number' ? v.toLocaleString('en-US') : v}${unit}`);
const delta = (now, was) => (was === null || was === undefined ? '' : now === was ? ' (same)' : ` (${now > was ? '+' : ''}${Math.round((now - was) * 10) / 10})`);
/** What each measured step does (scripts/corpus/worker.ts). */
const OPERATION = {
    read: 'Read the STEP file into solids',
    import: 'Check what was read (validator, measures)',
    'subtract-box': 'Subtract a box from each of up to 3 solids',
    'push-faces': 'Push 2 faces of each of up to 3 solids out and in (up to 12 pushes)',
};
const mb = (b) => (b ? `${Math.round(b / 2 ** 20)} MB` : 'n/a');

function markdown(r) {
    const w = r.window;
    const L = [];
    L.push(`# Quality report: ${w.release}`, '');
    L.push(`Release ${w.release} (${w.releaseCommit.slice(0, 7)}, ${w.releaseDate.slice(0, 10)}), compared with ${w.since ?? 'nothing (first release)'}${w.sinceCommit ? ` (${w.sinceCommit.slice(0, 7)}, ${w.sinceDate.slice(0, 10)})` : ''}. Written by \`scripts/quality/report.mjs\`; scripts/quality/README.md says what each number counts.`, '');

    if (r.hunt) {
        const h = r.hunt;
        L.push('## Generated operations (fuzz hunt)', '');
        L.push(`${h.runs.length} nightly hunt runs on commits of this release: ${fmt(h.cases)} generated cases in ${fmt(h.cpuHours)} CPU-hours. Seeds ${h.runs.map((x) => x.seed).join(', ') || 'none'}; generator versions ${[...new Set(h.runs.map((x) => x.generator))].join(', ') || 'none'}. A case is one generated model and the operations run on it; a hit is a case whose outcome breaks the target's checks, sorted into a root-cause bucket.`, '');
        L.push('| Per million generated cases | |', '|---|---|');
        L.push(`| Wrong results accepted (a wrong result or an invalid model returned as a success; frame hits and gate refusals left out, below) | ${fmt(h.rates.wrongAccepted)} |`);
        L.push(`| Caught by the postcondition gate (an invalid result the gate refused and rolled back: the caller got a refusal) | ${fmt(h.rates.gateRefused)} |`);
        L.push(`| All wrong-result and invalid hits, frame hits and gate refusals included (the figure reports gave before 0.2.0) | ${fmt(h.rates.wrongOrInvalidAll)} |`);
        L.push(`| of which wrong result | ${fmt(h.rates.wrongResult)} |`);
        L.push(`| of which invalid model | ${fmt(h.rates.invalid)} |`);
        L.push(`| Crashes (threw, hung) | ${fmt(h.rates.crash)} |`);
        L.push(`| Suspect refusals (an edit the generator built to succeed was refused) | ${fmt(h.rates.refusal)} |`);
        L.push(`| Hits in buckets not filed yet (severity unknown) | ${fmt(h.rates.unfiled)} |`);
        L.push(`| Frame-dependent outcomes: the same edits, run again in a moved and turned frame, came out differently (${fmt(h.frame.hits)} hits, per million of the ${fmt(h.frame.cases)} cases of \`verbs/frame\`, the target that compares frames) | ${fmt(h.rates.frameDependent)} |`, '');
        L.push('| Target | Cases | Failing | CPU-hours |', '|---|---|---|---|');
        for (const [name, t] of Object.entries(h.targets)) L.push(`| \`${name}\` | ${fmt(t.cases)} | ${fmt(t.failing)} | ${fmt(Math.round(t.cpuSeconds / 360) / 10)} |`);
        L.push('');
        L.push(`**Recurrence.** ${h.recurred.length} failure families fixed before came back in this release's window${h.recurred.length ? `: ${h.recurred.map((x) => `https://github.com/${REPO}/issues/${x.issue}`).join(', ')}` : ''}.`, '');
    }

    L.push('## Refusals', '');
    if (r.refusalIssues) {
        L.push('Each class of refusal the exact Boolean engine still returns has an issue, labeled with why it refuses (counted as of the report date):', '');
        L.push('| Class | Open | Closed |', '|---|---|---|');
        for (const [c, v] of Object.entries(r.refusalIssues)) L.push(`| \`${c}\` | ${v.open} | ${v.closed} |`);
        L.push('');
        if (r.hunt) {
            const rh = r.hunt.refusalHits;
            L.push(`Refusal hits in the hunt by class: not built ${rh['refusal:not-built']}, no valid answer ${rh['refusal:no-valid-answer']}, uncertain ${rh['refusal:uncertain']}, bad input ${rh['refusal:bad-input']}, not classified ${rh.unclassified}.`, '');
        }
    }
    const a = r.corpus.all, b = r.corpusBefore?.all;
    L.push(`In the model corpus, ${fmt(a.status.refused ?? 0)} of ${fmt(a.steps)} steps are refused${delta(a.status.refused ?? 0, b?.status.refused ?? null)}. The most frequent codes:`, '');
    const top = Object.entries(a.refusedBy).sort((x, y) => y[1] - x[1]).slice(0, 12);
    L.push('| Code | Steps |', '|---|---|', ...top.map(([c, n]) => `| \`${c}\` | ${n}${delta(n, b?.refusedBy[c] ?? (b ? 0 : null))} |`), '');

    L.push('## Fixed corpus: correctness and the exact engine', '');
    L.push('Each suite\'s record at the release (test-models/corpus/<suite>/record.json): its steps\' outcomes on the last run that wrote it, held to OpenCASCADE\'s measures to 1e-6 of each, or `near` within 0.1%. In brackets, the change since the release before.', '');
    L.push('| Suite | Steps | ok | near | wrong | refused | other | Booleans | exact | fallback | faceted |', '|---|---|---|---|---|---|---|---|---|---|---|');
    const row = (name, t, p) => {
        const s = t.status, ps = p?.status;
        const other = t.steps - (s.ok ?? 0) - (s.near ?? 0) - (s.wrong ?? 0) - (s.refused ?? 0);
        return `| ${name} | ${fmt(t.steps)} | ${fmt(s.ok ?? 0)}${delta(s.ok ?? 0, ps ? ps.ok ?? 0 : null)} | ${fmt(s.near ?? 0)} | ${fmt(s.wrong ?? 0)}${delta(s.wrong ?? 0, ps ? ps.wrong ?? 0 : null)} | ${fmt(s.refused ?? 0)} | ${fmt(other)} | ${fmt(t.booleans.steps)} | ${fmt(exactShare(t.booleans), '%')} | ${fmt(t.booleans.fallback)} | ${fmt(t.booleans.faceted)} |`;
    };
    for (const [s, t] of Object.entries(r.corpus.suites)) L.push(row(`\`${s}\``, t, r.corpusBefore?.suites[s]));
    L.push(row('**all**', a, b), '');
    L.push(`Exact-engine success: ${fmt(a.booleans.exact)} of the ${fmt(a.booleans.steps - a.booleans.empty)} Boolean steps whose result is not empty (${fmt(exactShare(a.booleans), '%')}) pass with the exact engine's answer${delta(a.booleans.exact, b?.booleans.exact ?? null)}; ${fmt(a.booleans.empty)} more pass with an empty result. Fallback frequency: ${fmt(a.booleans.fallback)} answered by the fallback (BSP) engine${delta(a.booleans.fallback, b?.booleans.fallback ?? null)}, ${fmt(a.booleans.faceted)} with curved faces left faceted.`, '');

    L.push('## Time and memory on fixed external models', '');
    if (r.measures) {
        const m = r.measures;
        L.push(`NIST's ${m.models.nist} MBE PMI test parts and the ${m.models['occt-import']} OpenCASCADE-written STEP files in test-models/import/step/occt, each case (read, subtract a box, push faces out and in) in a process of its own, ${m.repeat} run${m.repeat > 1 ? 's' : ''} each, on ${m.machine.cpu} (${m.machine.cores} cores, ${m.machine.memoryGB} GB), Node ${m.machine.node}, at ${m.commit.slice(0, 7)}.`, '');
        L.push('| Operation | n | Median | 95th percentile | Max |', '|---|---|---|---|---|');
        for (const [op, s] of Object.entries(m.operations)) L.push(`| ${OPERATION[op] ?? `\`${op}\``} | ${s.n} | ${fmt(s.median, ' ms')} | ${fmt(s.p95, ' ms')} | ${fmt(s.max, ' ms')} |`);
        L.push('', `Peak memory of a case's process: median ${mb(m.peakRss.median)}, 95th percentile ${mb(m.peakRss.p95)}, largest ${mb(m.peakRss.max)} (${m.peakRss.maxCase}).${m.unfinished.length ? ` Did not finish: ${m.unfinished.join(', ')}.` : ''}`, '');
    } else L.push('Not measured for this report (run scripts/quality/measure.mjs and pass `--measures`).', '');

    L.push('## Interchange: what is lost', '');
    L.push(`Reading: ${fmt(a.reader.withLoss)} of ${fmt(a.reader.reads)} corpus reads left something out (${fmt(a.reader.lost)} faces or body items, each named in the reader's ledger)${delta(a.reader.lost, b?.reader.lost ?? null)}. Writing: ${fmt(a.writes.ok)} of ${fmt(a.writes.steps)} write and round-trip steps (FOLD, DXF, STL) come back as written.`, '');
    L.push('| Suite | Reads | With loss | Faces or items lost | Writes | Writes ok |', '|---|---|---|---|---|---|');
    for (const [s, t] of Object.entries(r.corpus.suites)) if (t.reader.reads || t.writes.steps) L.push(`| \`${s}\` | ${t.reader.reads} | ${t.reader.withLoss} | ${t.reader.lost} | ${t.writes.steps} | ${t.writes.ok} |`);
    L.push('');

    L.push('## What a developer can do', '');
    if (r.usability) {
        const u = r.usability;
        L.push('Representative tasks: each whole program in a package README and each program in examples/kernel/.', '');
        L.push('| Task | Lines of code | Kernel calls | Distinct |', '|---|---|---|---|', ...u.tasks.map((t) => `| ${t.task} | ${t.lines} | ${t.calls} | ${t.distinctCalls} |`), '');
        const ref = u.refusals;
        L.push(`Refusal messages: of ${ref.codes} refusal codes a host can meet (each verb's own, and the general ones), ${ref.withSentence} have a sentence in the message catalog (${fmt(pct(ref.withSentence, ref.codes), '%')}) and ${ref.withDetail} also say what would work instead (${fmt(pct(ref.withDetail, ref.codes), '%')}). The catalog holds ${ref.catalog.entries} sentences, ${ref.catalog.withDetail} with what would work instead.`, '');
    }
    L.push(`Operands refused as invalid in the corpus, which calls the packages as a host program does: ${fmt(a.invalidOperands)} of ${fmt(a.steps)} steps.`, '');
    if (r.migration) {
        const m = r.migration;
        L.push(`Migration from ${w.since}: the public surface has ${fmt(m.names)} names; ${m.added} added, ${m.removed} removed${m.removedNames.length ? ` (${m.removedNames.slice(0, 20).map((n) => `\`${n}\``).join(', ')}${m.removedNames.length > 20 ? ', …' : ''})` : ''}; ${m.deprecated} names still exported but deprecated (${m.deprecatedBefore} at ${w.since}).`, '');
    }
    L.push('Time to a first working model from a clean install is measured by the clean-install test (https://github.com/commonplace-technologies/kernel/issues/657) once it runs.', '');
    return `${L.join('\n')}\n`;
}

/** The report in one line, for the daily scoreboard. */
function line(r) {
    const a = r.corpus.all;
    const parts = [`Since ${r.window.since}`];
    if (r.hunt) {
        const h = r.hunt;
        parts.push(`hunt ${fmt(h.cases)} cases: wrong accepted ${fmt(h.rates.wrongAccepted)}/M (all wrong or invalid ${fmt(h.rates.wrongOrInvalidAll)}/M, gate caught ${fmt(h.rates.gateRefused)}/M), crashes ${fmt(h.rates.crash)}/M, refusals ${fmt(h.rates.refusal)}/M, frame-dependent ${fmt(h.rates.frameDependent)}/M, recurred ${h.recurred.length}`);
    }
    if (r.refusalIssues) parts.push(`refusal issues open: not built ${r.refusalIssues['refusal:not-built'].open}, no valid answer ${r.refusalIssues['refusal:no-valid-answer'].open}, uncertain ${r.refusalIssues['refusal:uncertain'].open}, bad input ${r.refusalIssues['refusal:bad-input'].open}`);
    parts.push(`corpus exact Booleans ${fmt(exactShare(a.booleans), '%')}, fallback ${a.booleans.fallback}, wrong steps ${a.status.wrong ?? 0}`);
    return parts.join(' · ');
}

if (flag('--line')) {
    console.log(line(report));
} else {
    const out = resolve(opt('--out', 'quality-report'));
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'quality.json'), `${JSON.stringify(report, null, 1)}\n`);
    writeFileSync(join(out, 'quality.md'), markdown(report));
    console.log(line(report));
    console.log(`written: ${join(out, 'quality.md')}, ${join(out, 'quality.json')}`);
}
