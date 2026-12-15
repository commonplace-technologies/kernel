#!/usr/bin/env node
// The API oracle: scores the kernel's published surface against published
// API-design guidelines (the consensus layer) and against the kernel's own
// grammar (the house layer), so drift can be measured release by release.
// Report only: it never fails a build (ratchet.mjs is the check).
//
//   node scripts/kernel/api-oracle/oracle.mjs                 # score this checkout, print a summary
//   node scripts/kernel/api-oracle/oracle.mjs --root <dir>    # score another checkout (a release tag)
//   node scripts/kernel/api-oracle/oracle.mjs --json <file>   # write the full result
//   node scripts/kernel/api-oracle/oracle.mjs --calls <file>  # add the call checks (written by apiOracleCalls.test.ts)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect } from './collect.mjs';
import { parseCodes, score } from './rules.mjs';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const root = resolve(arg('--root') ?? join(dirname(fileURLToPath(import.meta.url)), '../../..'));
const surface = collect(root);
const refusals = join(root, 'docs/kernel/REFUSALS.md');
surface.codes = existsSync(refusals) ? parseCodes(readFileSync(refusals, 'utf8')) : [];
const callsFile = arg('--calls');
surface.calls = callsFile && existsSync(callsFile) ? JSON.parse(readFileSync(callsFile, 'utf8')) : null;
// Names deprecated at build time (scripts/kernel/deprecations.json) as well as in the sources.
const depFile = join(root, 'scripts/kernel/deprecations.json');
const buildDeprecated = (() => {
    if (!existsSync(depFile)) return 0;
    const d = JSON.parse(readFileSync(depFile, 'utf8'));
    let n = (d.exports ?? []).reduce((a, g) => a + (g.names?.length ?? 0), 0);
    // A member group deprecates every public member of a class but those it keeps.
    for (const [owner, g] of Object.entries(d.members ?? {})) {
        const keep = new Set(g.keep ?? []);
        n += [...surface.functions.map((f) => f.name), ...surface.fields.map((f) => `${f.owner}.${f.name}`)].filter((k) => k.startsWith(`${owner}.`) && !keep.has(k.slice(owner.length + 1))).length;
    }
    return n;
})();
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const result = {
    version: pkg.version, root,
    size: { entries: surface.entries.length, names: surface.names.length, functions: surface.functions.length, fields: surface.fields.length, codes: [...new Set(surface.codes.flatMap((c) => c.codes))].length, deprecated: surface.names.filter((n) => n.deprecated).length + buildDeprecated },
    ...score(surface),
};
const out = arg('--json');
if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
const pct = (x) => (x == null ? '  -  ' : `${(100 * x).toFixed(1).padStart(5)}`);
console.log(`API oracle, ruleset ${result.ruleset}: ${result.version} at ${root}`);
console.log(`  surface: ${Object.entries(result.size).map(([k, v]) => `${v} ${k}`).join(', ')}`);
console.log(`  consensus ${pct(result.consensus)}   house ${pct(result.house)}`);
for (const r of result.results) console.log(`  ${r.id.padEnd(4)} ${r.skipped ? '  skip' : pct(r.score)}  ${String(r.violationCount ?? '').padStart(4)}/${String(r.items ?? '').padEnd(5)} ${r.title}`);
