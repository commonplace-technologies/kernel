#!/usr/bin/env node
// Put a corpus run's shard summaries together (scripts/corpus/run.mjs
// CORPUS_SUMMARY files) and write the results page.
//
//   node scripts/corpus/report.mjs <summaries dir> <out dir> [<previous history.json>]
//
// Writes into <out dir>: results.json (every suite's totals and every step
// that does not pass), history.json (each run's totals, the previous
// history's runs before it, the last 120 kept), index.html (the page the
// site serves at /corpus/, in the house style) and summary.md (the same,
// for the job summary). GITHUB_SHA, GITHUB_SERVER_URL, GITHUB_REPOSITORY and
// GITHUB_RUN_ID name the commit and the run, when set.
import { bspCount, bspCountLine, bspCountTotalLine } from './bspCount.mjs';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const [inDir, outDir, previous] = process.argv.slice(2);
if (!inDir || !outDir) {
    console.error('usage: node scripts/corpus/report.mjs <summaries dir> <out dir> [<previous history.json>]');
    process.exit(2);
}
const env = process.env;

const files = [];
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.json')) files.push(p); } };
walk(inDir);

// Shards of one suite add up.
const bySuite = new Map();
// Each outcome as the page names it, in the order the page lists them.
const LABEL = { wrong: 'wrong', near: 'near the reference', unchecked: 'no usable reference', refused: 'refused', 'read-failed': 'not read', threw: 'threw', timeout: 'timed out' };
const ORDER = Object.keys(LABEL);
for (const f of files) {
    const summary = JSON.parse(readFileSync(f, 'utf8'));
    // Only a run's shard summaries: a re-run's download can also hold an earlier attempt's page files.
    if (!Array.isArray(summary) || !summary.every((s) => s && typeof s.suite === 'string' && Array.isArray(s.outcomes) && Array.isArray(s.missing))) {
        console.warn(`${f}: not a corpus summary, left out`);
        continue;
    }
    for (const s of summary) {
        const t = bySuite.get(s.suite) ?? { suite: s.suite, cases: 0, passing: 0, steps: 0, stepsOk: 0, near: 0, wrong: 0, missing: 0, regressed: [], improved: [], notPassing: [] };
        t.cases += s.cases; t.passing += s.passing; t.steps += s.steps; t.stepsOk += s.stepsOk; t.missing += s.missing.length;
        if (s.sourceDown) t.sourceDown = s.sourceDown;
        t.regressed.push(...s.regressed.map(([at, why]) => ({ at, why })));
        t.improved.push(...s.improved.map(([at, why]) => ({ at, why })));
        for (const c of s.outcomes) {
            for (const [step, o] of Object.entries(c.steps)) {
                if (o.status === 'near') t.near++;
                if (o.status === 'wrong') t.wrong++;
                if (o.status !== 'ok') t.notPassing.push({ id: c.id, step, status: o.status, detail: o.detail ?? '' });
            }
        }
        t.outcomes = [...(t.outcomes ?? []), ...s.outcomes];
        bySuite.set(s.suite, t);
    }
}
const suites = [...bySuite.values()].sort((a, b) => a.suite.localeCompare(b.suite));
// The BSP engine's answers, a line a suite and one for the night, for the scoreboard that reads this job's log.
const sha = env.GITHUB_SHA ?? null;
const bsp = suites.map((s) => bspCount(s.outcomes));
const bspLines = [...suites.map((s, k) => bspCountLine('corpus', s.suite, sha, bsp[k])), bspCountTotalLine('corpus', sha, bsp)];
for (const l of bspLines) console.log(l);
for (const s of suites) delete s.outcomes;
for (const s of suites) {
    const m = JSON.parse(readFileSync(join(ROOT, 'test-models/corpus', s.suite, 'manifest.json'), 'utf8'));
    Object.assign(s, { title: m.title ?? s.suite, homepage: m.homepage, credit: m.credit ?? m.license ?? '' });
    const at = (status) => (ORDER.includes(status) ? ORDER.indexOf(status) : ORDER.length);
    s.notPassing.sort((a, b) => at(a.status) - at(b.status) || a.id.localeCompare(b.id) || a.step.localeCompare(b.step));
}

const run = {
    date: new Date().toISOString().slice(0, 10),
    commit: env.GITHUB_SHA ?? null,
    runUrl: env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : null,
};
const history = previous && existsSync(previous) ? JSON.parse(readFileSync(previous, 'utf8')) : [];
history.push({ ...run, suites: Object.fromEntries(suites.map((s) => [s.suite, { cases: s.cases, passing: s.passing, steps: s.steps, stepsOk: s.stepsOk, near: s.near, wrong: s.wrong, regressed: s.regressed.length }])) });
while (history.length > 120) history.shift();

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'results.json'), `${JSON.stringify({ ...run, suites }, null, 1)}\n`);
writeFileSync(join(outDir, 'history.json'), `${JSON.stringify(history)}\n`);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '–');
const cell = (s) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

// The job summary.
let md = `# Model corpus, ${run.date}\n\n| Suite | Cases | Every step passes | Steps passing | Near the reference | Wrong | Regressed |\n|---|---|---|---|---|---|---|\n`;
for (const s of suites) md += `| ${s.suite}${s.sourceDown ? ' (source down)' : ''} | ${s.cases} | ${s.passing} | ${s.stepsOk} of ${s.steps} | ${s.near} | ${s.wrong} | ${s.regressed.length} |\n`;
for (const s of suites.filter((x) => x.regressed.length)) md += `\n## ${s.suite}: regressed\n\n${s.regressed.map((r) => `- \`${r.at}\`: ${cell(r.why)}`).join('\n')}\n`;
writeFileSync(join(outDir, 'summary.md'), md);

/** A suite's share of passing steps over the runs in the history, as a small line. */
function trend(suite) {
    const pts = history.map((h) => h.suites[suite]).map((t) => (t && t.steps ? t.stepsOk / t.steps : null));
    if (pts.filter((p) => p !== null).length < 2) return '';
    const w = 160, h = 28;
    const xs = (i) => (pts.length === 1 ? w : (i * w) / (pts.length - 1));
    const d = pts.map((p, i) => (p === null ? '' : `${xs(i).toFixed(1)},${(h - 2 - p * (h - 4)).toFixed(1)}`)).filter(Boolean).join(' ');
    return `<svg class="trend" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Share of steps passing, run by run"><polyline points="${d}" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
}

const rows = suites.map((s) => `<tr><td><a href="#${esc(s.suite)}">${esc(s.suite)}</a></td><td class="n">${s.cases}</td><td class="n">${s.passing}</td><td class="n">${s.stepsOk} / ${s.steps} (${pct(s.stepsOk, s.steps)})</td><td class="n">${s.near}</td><td class="n">${s.wrong}</td><td class="n${s.regressed.length ? ' bad' : ''}">${s.regressed.length}</td><td>${trend(s.suite)}</td></tr>`).join('\n');
const sections = suites.map((s) => {
    const reg = s.regressed.length ? `<h3>Regressed</h3><ul>${s.regressed.map((r) => `<li><code>${esc(r.at)}</code>: ${esc(r.why)}</li>`).join('')}</ul>` : '';
    const imp = s.improved.length ? `<h3>Improved</h3><ul>${s.improved.map((r) => `<li><code>${esc(r.at)}</code>: ${esc(r.why)}</li>`).join('')}</ul>` : '';
    const np = s.notPassing.length
        ? `<details><summary>${s.notPassing.length} steps do not pass</summary><table><thead><tr><th>Case</th><th>Step</th><th>Outcome</th></tr></thead><tbody>${s.notPassing.map((n) => `<tr><td><code>${esc(n.id)}</code></td><td><code>${esc(n.step)}</code></td><td>${esc(LABEL[n.status] ?? n.status)}${n.detail ? `: ${esc(n.detail)}` : ''}</td></tr>`).join('')}</tbody></table></details>`
        : '<p>Every step passes.</p>';
    return `<section id="${esc(s.suite)}"><h2>${esc(s.title)}</h2><p class="credit">${esc(s.credit)}${s.homepage ? ` <a href="${esc(s.homepage)}">Source</a>.` : ''}</p><p>${s.cases} cases, ${s.passing} with every step passing; ${s.stepsOk} of ${s.steps} steps pass${s.near || s.wrong ? `; ${s.near} come out near the reference and ${s.wrong} wrong` : ''}.${s.missing ? (s.sourceDown ? ` ${s.missing} cases were skipped: their source did not answer (${esc(s.sourceDown)}).` : ` ${s.missing} cases were not run: their models could not be fetched.`) : ''}</p>${reg}${imp}${np}</section>`;
}).join('\n');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Model corpus · Commonplace kernel</title>
<meta name="description" content="Public models read and edited with the Commonplace kernel every night, each step held to its recorded outcome.">
<link rel="stylesheet" href="house/tokens/commonplace.css">
<style>
body { font-family: var(--font-sans); font-size: var(--text-base); line-height: var(--leading-prose); color: var(--text-color); background: var(--bg-color); margin: 0; }
main { max-width: var(--max-width); margin: 0 auto; padding: var(--space-2xl) var(--container-pad); }
h1, h2, h3 { letter-spacing: var(--tracking-tight); line-height: 1.2; }
h2 { margin-top: var(--space-3xl); border-top: var(--rule-frame) solid var(--text-color); padding-top: var(--space-md); }
p, ul { max-width: var(--measure); }
a { color: inherit; }
table { border-collapse: collapse; width: 100%; font-size: 0.9em; }
th, td { text-align: left; padding: var(--space-xs) var(--space-sm); border-bottom: var(--hairline) solid var(--border-color); vertical-align: top; }
td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; }
td.bad { color: var(--danger); font-weight: 600; }
.credit, .meta { color: var(--text-light); }
.trend { color: var(--text-light); display: block; }
code { font-family: var(--font-mono); font-size: 0.95em; }
details { margin-top: var(--space-lg); }
summary { cursor: pointer; }
</style>
</head>
<body>
<main>
<h1>Model corpus</h1>
<p>Every night the kernel reads or builds the public models below and runs a few edits on each, through the packages' public surface as any program using them would. Each step's outcome is held to the outcome recorded before it: this page is a regression record, not a score. Where a step does not pass, it is listed below with what it missed or why the edit refused. The models are never redistributed; each suite is credited to its authors. OpenCASCADE's measures of the same models are where the reference areas and volumes come from.</p>
<p>A step that reads or builds a model passes when its area, volume and centroid agree with the reference to one part in a million and its closed shells agree in number. A step that misses by more than that but by no more than 0.1% of each measure, with the same shells and a clean validator, is listed as <em>near the reference</em>: at that size the kernel and OpenCASCADE can disagree because each measures curved, trimmed faces to a tolerance of its own, so the miss is not plainly either one's. It does not count as passing. A larger miss, a different number of shells, or a validator failure is <em>wrong</em>, and is listed first.</p>
<p class="meta">Run of ${esc(run.date)}${run.commit ? `, commit <code>${esc(run.commit.slice(0, 7))}</code>` : ''}${run.runUrl ? `. <a href="${esc(run.runUrl)}">The run's log</a>` : ''}. <a href="results.json">results.json</a>, <a href="history.json">history.json</a>. What each step does: <a href="https://github.com/commonplace-technologies/kernel/blob/main/test-models/corpus/README.md">test-models/corpus</a>.</p>
<table>
<thead><tr><th>Suite</th><th class="n">Cases</th><th class="n">Every step passes</th><th class="n">Steps passing</th><th class="n">Near the reference</th><th class="n">Wrong</th><th class="n">Regressed</th><th>Trend</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
${sections}
</main>
</body>
</html>
`;
writeFileSync(join(outDir, 'index.html'), html);
cpSync(join(ROOT, 'vendor/design-system/tokens'), join(outDir, 'house/tokens'), { recursive: true });
cpSync(join(ROOT, 'vendor/design-system/fonts'), join(outDir, 'house/fonts'), { recursive: true });
// The same lines for the nightly comment on the BSP count issue.
writeFileSync(join(outDir, 'bsp-count.txt'), `${bspLines.join('\n')}\n`);
console.log(`corpus report: ${suites.length} suites, ${suites.reduce((a, s) => a + s.cases, 0)} cases, ${suites.reduce((a, s) => a + s.regressed.length, 0)} regressed`);
