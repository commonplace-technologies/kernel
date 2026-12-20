#!/usr/bin/env node
// File-size ratchet. Read-only unless `--write`.
//
//   node scripts/kernel/ratchets/file-size.mjs           # check
//   FILE_SIZE_BASE=HEAD^1 node scripts/kernel/ratchets/file-size.mjs
//                                                        # check this change only
//   node scripts/kernel/ratchets/file-size.mjs --write   # lower entries to today's sizes
//
// No source file under src/ (tests left out) may pass MAX_LINES lines. The
// files that already do are listed in file-size.json beside this script,
// each with a size it may shrink below but not pass. When one shrinks,
// `--write` lowers its entry (or drops it under the cap), so the gain is
// kept. A listed file that must grow means part of it moves out first.
//
// Two changes can each pass and still fail together: one lowers an entry,
// the other grows the same file. With FILE_SIZE_BASE set to a git revision
// (CI: the first parent of the merge commit, the branch being merged
// into), a file fails only when this change grows it: its limit is the
// larger of its entry (or the cap) and its size at the base. Without
// FILE_SIZE_BASE, or when the base cannot be read, the check is the strict
// one against the entries alone.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const ENTRIES = join(HERE, 'file-size.json');
const MAX_LINES = 1000;

function* sources(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) yield* sources(p);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) yield p;
    }
}

const count = (text) => (text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0));

// The base revision's size of a file, or undefined when there is no base,
// the base cannot be read, or the file is new.
const BASE = process.env.FILE_SIZE_BASE || '';
let baseReadable = false;
if (BASE) {
    try {
        execFileSync('git', ['rev-parse', '--verify', '--quiet', `${BASE}^{commit}`], { cwd: ROOT, stdio: 'ignore' });
        baseReadable = true;
    } catch {
        console.log(`file-size: base ${BASE} is not available; checking against the entries alone.`);
    }
}
const baseLines = (f) => {
    if (!baseReadable) return undefined;
    try {
        return count(execFileSync('git', ['show', `${BASE}:${f}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }));
    } catch {
        return undefined;
    }
};

const entries = JSON.parse(readFileSync(ENTRIES, 'utf8'));
const listed = entries.files;
const sizes = new Map();
for (const p of ['packages', 'tests'].flatMap((d) => [...sources(join(ROOT, d))])) sizes.set(relative(ROOT, p).split(sep).join('/'), count(readFileSync(p, 'utf8')));

if (process.argv.includes('--write')) {
    const next = {};
    for (const [f, cap] of Object.entries(listed)) {
        const n = sizes.get(f);
        if (n !== undefined && n > MAX_LINES) next[f] = Math.min(cap, n);
    }
    entries.files = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(ENTRIES, `${JSON.stringify(entries, null, 2)}\n`);
    console.log(`file-size: ${Object.keys(next).length} file(s) over ${MAX_LINES} lines listed.`);
    process.exit(0);
}

const errors = [];
const lowerable = [];
const carried = [];
for (const [f, n] of sizes) {
    const cap = listed[f];
    const limit = cap ?? MAX_LINES;
    if (n > limit) {
        const was = baseLines(f);
        if (was !== undefined && n <= was) {
            carried.push(`${f} (${n} lines, ${cap === undefined ? 'over the cap' : `entry ${cap}`}; ${was} at the base)`);
        } else if (cap === undefined) {
            errors.push(`${f}: ${n} lines, over the ${MAX_LINES}-line cap. Split it before it lands.`);
        } else {
            errors.push(`${f}: ${n} lines, ${n - cap} more than its ${cap}-line entry. Move code out of it rather than raising the entry.`);
        }
    } else if (cap !== undefined && n < cap) {
        lowerable.push(f);
    }
}
if (carried.length > 0) {
    console.log(`file-size: over their entry already at the base and not grown by this change:\n  ${carried.join('\n  ')}`);
}
for (const f of Object.keys(listed)) if (!sizes.has(f)) lowerable.push(f);

if (lowerable.length > 0) {
    console.log(`file-size: ${lowerable.length} entry(ies) can be lowered or dropped; run \`node scripts/kernel/ratchets/file-size.mjs --write\`.`);
}
if (errors.length > 0) {
    for (const e of errors) console.error(`::error::${e}`);
    process.exit(1);
}
console.log(`file-size: ${sizes.size} source files; ${Object.keys(listed).length} listed over ${MAX_LINES} lines; none grew.`);
