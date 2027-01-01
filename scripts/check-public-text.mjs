#!/usr/bin/env node
// Checks that nothing this repository publishes names private projects,
// machines, paths or trackers: every tracked text file, and, on a pull
// request, its title, its description and its commit messages.
//
//   node scripts/check-public-text.mjs                 # the tracked files
//   node scripts/check-public-text.mjs --pr <base-sha> # also PR_TITLE, PR_BODY, PR_BRANCH and the commits the pull request adds
//   node scripts/check-public-text.mjs --commits <base-sha> # also the commits since <base-sha> (the merge queue's squash commits)
//   node scripts/check-public-text.mjs --terms <file>  # add a maintainer's private term list
//
// The terms are in scripts/public-text-terms.json. A line a term hits but
// that is fine goes in its `allow` list, as an exact substring; it is cut
// out of the line before the rest of the line is checked. Terms marked
// `prose` apply only to Markdown and to comment lines.
//
// It also refuses a reference to a file this repository does not have (a
// path or file name in a comment, a guide or a string): such a reference
// names someone's private source. `missingFileAllow` lists the patterns of
// files that are generated, or not committed, on purpose.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const readTerms = (url) => JSON.parse(readFileSync(url, 'utf8'));
const pub = readTerms(new URL('./public-text-terms.json', import.meta.url));
// A maintainer's private list (--terms <file>, same shape) adds to the public one.
const termsAt = process.argv.indexOf('--terms');
const extra = termsAt === -1 ? {} : readTerms(process.argv[termsAt + 1]);
const terms = [...pub.patterns, ...(extra.patterns ?? [])];
const hashed = [...(pub.hashed ?? []), ...(extra.hashed ?? [])];
const allow = [...pub.allow, ...(extra.allow ?? [])];
const { skipFiles, missingFileAllow, missingFileSkip } = pub;
const patterns = terms.map(({ name, pattern, flags, prose, skipFiles: notIn }) => ({ name, re: new RegExp(pattern, flags ?? ''), prose: Boolean(prose), notIn: notIn ? new RegExp(notIn) : null }));
const digest = (t) => createHash('sha256').update(t).digest('hex').slice(0, 16);
const exact = new Map(hashed.filter((h) => h.case).map((h) => [h.sha256, h.name]));
const folded = new Map(hashed.filter((h) => !h.case).map((h) => [h.sha256, h.name]));
const memo = new Map();
/** The hashed term a token or one of its pieces is, if any. */
function hashedTerm(token) {
    if (memo.has(token)) return memo.get(token);
    let hit;
    for (const t of new Set([token, ...token.split(/[.@/-]+/)])) {
        if (!t) continue;
        hit = exact.get(digest(t)) ?? folded.get(digest(t.toLowerCase()));
        if (hit) break;
    }
    memo.set(token, hit);
    return hit;
}
const skip = skipFiles.map((p) => new RegExp(p));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 });

const tracked = git('ls-files', '-z').split('\0').filter(Boolean);

// Every path suffix of every tracked file and folder.
const known = new Set();
for (const f of tracked) {
    const parts = f.split('/');
    for (let i = 0; i < parts.length; i++) {
        known.add(parts.slice(i).join('/'));
        if (i > 0) known.add(parts.slice(0, i).join('/'));
    }
}
const FILE_RE = /(?<![\w@:/.$\u2026-])(?:\.{1,2}\/)*(?:[\w.-]+\/)*[A-Za-z0-9][\w-]*(?:\.[\w-]+)*\.(?:md|ts|tsx|mts|mjs|cjs|js|json|py|wl|yml|yaml|sh|html|css)\b(?![\w(\[])/g;
const NOT_A_FILE = new Set(['three.js', 'Three.js', 'Node.js', 'node.js']);
const fileAllow = missingFileAllow.map((p) => new RegExp(p));
const fileSkip = missingFileSkip.map((p) => new RegExp(p));
const CODE = /\.(?:ts|tsx|mts|mjs|cjs|js)$/;
const HASH = /\.(?:yml|yaml|py|sh)$/;
/** Whether `ref`, written in `file`, names a file or folder this repository has. */
function resolves(ref, file) {
    if (NOT_A_FILE.has(ref) || fileAllow.some((re) => re.test(ref))) return true;
    let r = ref;
    if (/^\.{1,2}\//.test(r)) {
        const dir = file.split('/').slice(0, -1);
        const out = [...dir];
        for (const part of r.split('/')) {
            if (part === '..') out.pop();
            else if (part !== '.') out.push(part);
        }
        if (known.has(out.join('/'))) return true;
        r = r.replace(/^(?:\.{1,2}\/)+/, '');
        if (fileAllow.some((re) => re.test(r))) return true;
    }
    return known.has(r);
}
/** The parts of a line that are prose: the whole line in Markdown, JSON and plain text; comments and string literals in code. */
function proseOf(file, line) {
    const s = line.trimStart();
    if (CODE.test(file)) {
        if (/^(?:\/\/|\*|\/\*)/.test(s)) return { comment: true, text: line };
        const tail = line.match(/\s\/\/\s.*$/);
        const code = tail ? line.slice(0, tail.index) : line;
        const strings = code.match(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? [];
        return { comment: false, text: [...strings, tail ? tail[0] : ''].join(' ') };
    }
    if (HASH.test(file)) return { comment: s.startsWith('#'), text: s.startsWith('#') ? line : '' };
    return { comment: true, text: line };
}

const findings = [];
const report = (where, i, what, line) => findings.push(`${where}:${i + 1} [${what}] ${line.trim().slice(0, 160)}`);
/**
 * Checks one text. `allow` entries are cut out of a line before the rest of
 * it is checked, so an allowed phrase never shields anything else on its line.
 * `file` (a tracked path) turns on the prose-only terms and the missing-file
 * check; `namesOnly` checks the hashed names alone (commit identities).
 */
function scan(where, text, file, { namesOnly = false } = {}) {
    if (!namesOnly) scanWrapped(where, text);
    text.split('\n').forEach((raw, i) => {
        let line = raw;
        for (const ok of allow) line = line.split(ok).join(' ');
        for (const token of line.match(/[A-Za-z0-9_.@/-]+/g) ?? []) {
            const name = hashedTerm(token.replace(/^[./-]+|[./-]+$/g, ''));
            if (name) report(where, i, name, raw);
        }
        if (namesOnly) return;
        const prose = file ? proseOf(file, line) : { comment: true, text: line };
        for (const { name, re, prose: proseOnly, notIn } of patterns) {
            if (notIn && file && notIn.test(file)) continue;
            if (re.test(proseOnly && !prose.comment ? prose.text : line)) report(where, i, name, raw);
        }
        if (file && !fileSkip.some((re) => re.test(file))) {
            const text = prose.text.replace(/https?:\/\/\S*/g, '').replace(/file:\/\//g, ' ');
            for (const [ref] of text.matchAll(FILE_RE)) {
                if (!resolves(ref, file)) report(where, i, `no such file: ${ref}`, raw);
            }
        }
    });
}

/**
 * A term wrapped across a line break: consecutive comment lines (`//`, `*`,
 * `#`) are joined into one text and each pattern is tried on it; a match
 * that no single line of the block holds is reported at the block's start.
 */
function scanWrapped(where, text) {
    const lines = text.split('\n');
    const MARK = /^\s*(?:\/\/|\*|#|\/\*\*?)\s?/;
    for (let i = 0; i < lines.length; ) {
        if (!MARK.test(lines[i])) { i++; continue; }
        let j = i;
        while (j < lines.length && MARK.test(lines[j])) j++;
        if (j - i > 1) {
            const block = lines.slice(i, j).map((l) => l.replace(MARK, '').trim()).join(' ');
            for (const { name, re } of patterns) {
                { const m = block.match(re); if (m && !lines.slice(i, j).some((l) => re.test(l))) report(where, i, `${name}, across lines`, block.slice(Math.max(0, m.index - 60), m.index + 80)); }
            }
        }
        i = j;
    }
}

/** Printable runs of six or more characters in a binary file. */
const printable = (buf) => (buf.toString('latin1').match(/[\x20-\x7e]{6,}/g) ?? []).join('\n');

for (const file of tracked) {
    scan(`${file} (path)`, file);
    if (skip.some((re) => re.test(file))) continue;
    const buf = readFileSync(file);
    if (buf.includes(0)) scan(`${file} (binary)`, printable(buf));
    else scan(file, buf.toString('utf8'), file);
}

/** Checks the author, committer and message of each commit. */
function scanCommits(shas) {
    for (const sha of shas) {
        scan(`commit ${sha.slice(0, 8)} identity`, git('log', '-1', '--format=%an <%ae>%n%cn <%ce>', sha), undefined, { namesOnly: true });
        scan(`commit ${sha.slice(0, 8)}`, git('log', '-1', '--format=%B', sha));
    }
}
const revList = (...args) => git('rev-list', ...args).split('\n').filter(Boolean);
const exists = (ref) => {
    try { git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`); return true; } catch { return false; }
};

const pr = process.argv.indexOf('--pr');
if (pr !== -1) {
    const base = process.argv[pr + 1];
    scan('pull request title', process.env.PR_TITLE ?? '');
    scan('pull request description', process.env.PR_BODY ?? '');
    scan('pull request branch', process.env.PR_BRANCH ?? '');
    // Only the commits the pull request adds. A pull request's base sha can
    // be older than the main its test merge is built on, so commits already
    // on main (the merge's first parent, and origin/main when it is fetched)
    // are left out: they were checked when they landed, and a pull request
    // cannot change them.
    const landed = [base];
    if (exists('HEAD^2')) landed.push('HEAD^1');
    for (const ref of ['refs/remotes/origin/main', 'refs/heads/main']) if (exists(ref)) landed.push(ref);
    scanCommits(revList('HEAD', '--not', ...landed));
}

// The merge queue's commits: the squash commit that will land, whose
// message GitHub builds from the title and description at merge time, is
// checked here before it reaches main.
const commits = process.argv.indexOf('--commits');
if (commits !== -1) scanCommits(revList(`${process.argv[commits + 1]}..HEAD`));

if (findings.length > 0) {
    console.error(`Public text check: ${findings.length} finding(s). Reword these; see scripts/public-text-terms.json.`);
    for (const f of findings.slice(0, 5000)) console.error(`  ${f}`);
    process.exit(1);
}
console.log('Public text check: clean.');
