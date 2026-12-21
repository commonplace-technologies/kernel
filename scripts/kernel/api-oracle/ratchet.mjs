#!/usr/bin/env node
// The API oracle's ratchet: closes the loop between the oracle and the code.
// Every rule's violations on this checkout are compared with
// baseline.json, which lists the ones the kernel still has today. The list
// only shrinks: a new violation fails, and so does a listed one that is now
// fixed (--write takes it off), so each fix is recorded as it lands.
//
//   node scripts/kernel/api-oracle/ratchet.mjs           # check (CI runs this)
//   node scripts/kernel/api-oracle/ratchet.mjs --write   # record today's violations
//
// The call checks (C14) are not here: tests/core/apiOracleCalls.test.ts fails
// on its own when a bad call is not refused.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect } from './collect.mjs';
import { RULESET, parseCodes, score } from './rules.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
const BASELINE = join(here, 'baseline.json');
const surface = collect(root);
surface.codes = parseCodes(readFileSync(join(root, 'docs/kernel/REFUSALS.md'), 'utf8'));
surface.calls = null;
const key = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
const now = Object.fromEntries(score(surface).results.filter((r) => !r.skipped).map((r) => [r.id, [...new Set(r.violations.map(key))].sort()]));

if (process.argv.includes('--write')) {
    const comment = 'API oracle violations the kernel still has. Shrink-only: scripts/kernel/api-oracle/ratchet.mjs fails on a new violation, and on a listed one that is fixed (--write takes it off).';
    writeFileSync(BASELINE, `${JSON.stringify({ $comment: comment, ruleset: RULESET, rules: now }, null, 2)}\n`);
    const n = Object.values(now).reduce((a, v) => a + v.length, 0);
    console.log(`api-oracle ratchet: wrote baseline (${n} violations, ruleset ${RULESET})`);
    process.exit(0);
}

const base = JSON.parse(readFileSync(BASELINE, 'utf8'));
const problems = [];
if (base.ruleset !== RULESET) problems.push(`baseline is for ruleset ${base.ruleset}, rules are ${RULESET}: run with --write`);
for (const [id, list] of Object.entries(now)) {
    const was = new Set(base.rules[id] ?? []);
    for (const v of list) if (!was.has(v)) problems.push(`${id} new: ${v}`);
    const is = new Set(list);
    for (const v of was) if (!is.has(v)) problems.push(`${id} fixed: ${v} (run with --write to take it off)`);
}
if (problems.length) {
    console.error(`api-oracle ratchet: ${problems.length} change(s) against ${BASELINE.slice(root.length + 1)}`);
    for (const p of problems.slice(0, 200)) console.error(`  ${p}`);
    if (problems.length > 200) console.error(`  ... and ${problems.length - 200} more`);
    process.exit(1);
}
const left = Object.values(now).reduce((a, v) => a + v.length, 0);
console.log(`api-oracle ratchet: OK (${left} violations left in the baseline)`);
