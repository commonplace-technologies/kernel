#!/usr/bin/env node
// The user's program's answers from every runtime, compared
// (tests/where-users-run/userProgram.ts; scripts/kernel/clean-install.mjs
// writes one file per runtime with CLEAN_INSTALL_FINGERPRINTS).
//
//   node scripts/where-users-run/compare-fingerprints.mjs <dir>
//
// Every runtime must give the same stages, the same face counts and no
// validation problem, and volumes and areas that agree to one part in a
// billion. Each runtime checked its own answers against closed forms
// already; this is the check that they agree with each other. A number that
// differs in its last bits only is reported, not failed: V8's Math is the
// same on every system, but Firefox's and Safari's are their own, and the
// kernel's answers may move by an ulp with them. A table of the differences
// goes to $GITHUB_STEP_SUMMARY when it is set.
import { appendFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'fingerprints';
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.json')) files.push(p); } };
walk(dir);
if (files.length < 2) { console.error(`compare-fingerprints: ${files.length} runtime answers in ${dir}; at least two are needed`); process.exit(1); }

const runs = files.map((f) => JSON.parse(readFileSync(f, 'utf8'))).sort((a, b) => a.runtime.localeCompare(b.runtime));
const reference = runs[0];
const failures = [];
const notes = [];
const rel = (a, b) => Math.abs(a - b) / Math.max(1, Math.abs(b));
for (const run of runs.slice(1)) {
    const stages = run.stages.map((s) => s.stage).join(',');
    if (stages !== reference.stages.map((s) => s.stage).join(',')) { failures.push(`${run.runtime}: stages ${stages}`); continue; }
    run.stages.forEach((s, i) => {
        const r = reference.stages[i];
        for (const key of ['faces', 'problems']) if (s[key] !== r[key]) failures.push(`${run.runtime}, ${s.stage}: ${key} ${s[key]}, ${reference.runtime} ${r[key]}`);
        for (const key of ['volume', 'area']) {
            if (!Number.isFinite(s[key]) || !Number.isFinite(r[key])) { failures.push(`${run.runtime}, ${s.stage}: ${key} ${s[key]}, ${reference.runtime} ${r[key]} (not a finite number)`); continue; }
            if (s[key] === r[key]) continue;
            const d = rel(s[key], r[key]);
            (d > 1e-9 ? failures : notes).push(`${run.runtime}, ${s.stage}: ${key} ${s[key]}, ${reference.runtime} ${r[key]} (relative ${d.toExponential(2)})`);
        }
        if (s.triangles !== r.triangles) notes.push(`${run.runtime}, ${s.stage}: ${s.triangles} triangles, ${reference.runtime} ${r.triangles}`);
    });
}

const lines = [
    `## The user's program in ${runs.length} runtimes`,
    '',
    ...runs.map((r) => `- ${r.runtime}`),
    '',
    failures.length === 0 ? `Every runtime agrees with ${reference.runtime} to one part in a billion.` : `**${failures.length} answers disagree:**`,
    ...failures.map((f) => `- ${f}`),
    '',
    notes.length === 0 ? 'Every number is the same to the last bit.' : `${notes.length} numbers differ in their last bits only, or in triangle counts:`,
    ...notes.map((n) => `- ${n}`),
];
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
process.exit(failures.length === 0 ? 0 : 1);
