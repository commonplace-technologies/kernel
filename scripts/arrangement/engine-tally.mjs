#!/usr/bin/env node
/**
 * Plan 080 P0: which engine decides each flat face, counted over a test run.
 *
 *   node scripts/arrangement/engine-tally.mjs [vitest paths and options…]
 *
 * Runs `vitest run` (the whole suite when no path is given) with
 * `ENGINE_TALLY_OUT` set, so `tests/test-setup/engineTally.ts` writes each
 * test file's tallies (`packages/kernel/src/core/arrangement/EngineTally.ts`), then prints
 * the totals: how many faces each engine wrote, the share of draws and
 * erases that reached the legacy paths, and how often the coplanar merge
 * and the cluster plane test disagree. `--json <file>` also writes the
 * totals and the per-file counts. Test failures are reported, not fatal:
 * the counts are what the run is for.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const args = process.argv.slice(2);
let jsonOut = null;
const jsonAt = args.indexOf('--json');
if (jsonAt >= 0) {
    jsonOut = args[jsonAt + 1];
    args.splice(jsonAt, 2);
}
const out = mkdtempSync(join(tmpdir(), 'engine-tally-'));
const run = spawnSync('npx', ['vitest', 'run', ...(args.length ? args : ['packages', 'tests'])], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, ENGINE_TALLY_OUT: out },
});

const totals = {};
const files = [];
for (const name of readdirSync(out)) {
    const { file, counts } = JSON.parse(readFileSync(join(out, name), 'utf-8'));
    if (Object.keys(counts).length === 0) continue;
    files.push({ file: relative(process.cwd(), file), counts });
    for (const [k, n] of Object.entries(counts)) totals[k] = (totals[k] ?? 0) + n;
}
rmSync(out, { recursive: true, force: true });

const n = (k) => totals[k] ?? 0;
const pct = (a, b) => (b > 0 ? `${((100 * a) / b).toFixed(1)}%` : '–');
const rows = (pairs) => pairs.map(([k, v]) => `| ${k} | ${v} |`).join('\n');
const draws = n('draw:routed') + n('draw:plain');
const erases = n('erase:routed') + n('erase:wire') + n('erase:kill') + n('erase:legacy');
const legacyErase = Object.entries(totals).filter(([k]) => k.startsWith('erase:legacy:'));
const plane = Object.entries(totals).filter(([k]) => k.startsWith('plane:'));
const facets = Object.entries(totals).filter(([k]) => k.startsWith('plane-facets:'));
const judged = plane.reduce((s, [, v]) => s + v, 0);
const disagree = n('plane:yes-no') + n('plane:no-yes');

console.log(`
## Engine tally (${files.length} test files with counts)

| Faces written by | Calls |
|---|---|
${rows([
    ['the arrangement (`runSync`)', n('arrangement')],
    ['face tracing (`rebuildFaceRegion`)', n('face-region')],
    ['the imprint, flat face (one stretch)', n('imprint-stretch:flat')],
    ['the imprint, curved face (one stretch)', n('imprint-stretch:curved')],
    ['a merge after an edit, through the arrangement', n('merge:arrangement')],
    ['a merge after an edit, by killing the edge', n('merge:kill')],
])}

| Path | Count | Share |
|---|---|---|
| draws with a piece drawn as a plain line | ${n('draw:plain')} of ${draws} | ${pct(n('draw:plain'), draws)} |
| erases taken as free wires | ${n('erase:wire')} of ${erases} | ${pct(n('erase:wire'), erases)} |
| erases that killed faces and merged none | ${n('erase:kill')} of ${erases} | ${pct(n('erase:kill'), erases)} |
| erases that reached \`legacyEraseEdges\` | ${n('erase:legacy')} of ${erases} | ${pct(n('erase:legacy'), erases)} |
| face pairs a merge after an edit and the cluster plane test judge differently | ${disagree} of ${judged} | ${pct(disagree, judged)} |

| Merge – cluster test | Pairs |
|---|---|
${rows(plane.sort())}
${rows(facets.sort())}

| Erases that reached \`legacyEraseEdges\`, by the edges asked for | Erases |
|---|---|
${rows(legacyErase.sort((a, b) => b[1] - a[1]))}
`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ totals, files }, null, 2));
if (run.status !== 0) console.log(`(vitest exited ${run.status}: some tests failed; the counts above include them.)`);
