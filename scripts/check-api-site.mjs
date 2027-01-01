#!/usr/bin/env node
// Checks the generated API reference before it is published: the same
// terms as scripts/check-public-text.mjs, read from the pages' text rather
// than their markup, plus the links the generator writes itself.
//
//   npm run docs:api:kernel && node scripts/check-api-site.mjs docs/api/kernel-reference
//
// The reference's text comes from files the public text check already
// reads; this catches what the generator adds: source links that must point
// at this repository, and paths from the machine that built it.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = process.argv[2];
if (!root) {
    console.error('usage: node scripts/check-api-site.mjs <site dir>');
    process.exit(2);
}

const { patterns: terms, hashed = [], allow = [] } = JSON.parse(readFileSync(new URL('./public-text-terms.json', import.meta.url), 'utf8'));
// `prose` terms read only prose, as the public text check reads only a code
// file's comments for them: here, a page's text outside code.
const patterns = terms.map(({ name, pattern, flags, prose }) => ({ name, re: new RegExp(pattern, flags ?? ''), prose: Boolean(prose) }));
const digest = (t) => createHash('sha256').update(t).digest('hex').slice(0, 16);
const exact = new Map(hashed.filter((h) => h.case).map((h) => [h.sha256, h.name]));
const folded = new Map(hashed.filter((h) => !h.case).map((h) => [h.sha256, h.name]));
function hashedTerm(token) {
    for (const t of new Set([token, ...token.split(/[.@/-]+/)])) {
        if (!t) continue;
        const hit = exact.get(digest(t)) ?? folded.get(digest(t.toLowerCase()));
        if (hit) return hit;
    }
    return undefined;
}

const REPO = 'https://github.com/commonplace-technologies/kernel';
const URL_RE = /https?:\/\/[^\s"'<>)\]]+/g;
const LOCAL_PATH = /(?:^|[\s"'(=])(?:\/home\/|\/Users\/|\/tmp\/|\/mnt\/|[A-Z]:\\)/;
const ENTITIES = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>', nbsp: ' ' };
const decode = (s) => s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(\w+);/g, (m, n) => ENTITIES[n] ?? m);
const blank = (m) => m.replace(/[^\n]/g, '');
/** `html` with each script's text blanked (line breaks kept), found by name in any case. */
const withoutScripts = (html) => {
    const lower = html.replace(/[A-Z]/g, (c) => c.toLowerCase()); // ASCII only, so indexes match `html`
    let out = '';
    let i = 0;
    for (;;) {
        const start = lower.indexOf('<script', i);
        if (start < 0) return out + html.slice(i);
        const close = lower.indexOf('</script', start);
        const end = close < 0 ? html.length : (lower.indexOf('>', close) + 1 || html.length);
        out += html.slice(i, start) + blank(html.slice(start, end));
        i = end;
    }
};
/** `html` without its tags: everything from a `<` to the next `>` (or the end) dropped. */
const withoutTags = (html) => {
    let out = '';
    let i = 0;
    for (;;) {
        const start = html.indexOf('<', i);
        if (start < 0) return out + html.slice(i);
        const end = html.indexOf('>', start);
        out += html.slice(i, start);
        if (end < 0) return out;
        i = end + 1;
    }
};
/** A page's words: markup removed, entities decoded, line breaks kept. */
const textOf = (html) => decode(withoutTags(withoutScripts(html)));
/** The same, without code: signatures and code blocks dropped, inline code a placeholder word. */
const proseOf = (html) => textOf(html
    .replace(/<pre[\s\S]*?<\/pre>/g, blank)
    .replace(/<code[\s\S]*?<\/code>/g, (m) => `code${blank(m)}`)
    .replace(/<div class="tsd-signature[^"]*"[\s\S]*?<\/div>/g, blank));

const findings = [];
const report = (where, i, what, line) => findings.push(`${where}:${i + 1} [${what}] ${line.trim().slice(0, 160)}`);

const cut = (raw) => {
    let line = raw;
    for (const ok of allow) line = line.split(ok).join(' ');
    return line;
};

function scanText(where, text, prose) {
    const proseLines = prose.split('\n');
    text.split('\n').forEach((raw, i) => {
        const line = cut(raw);
        const words = cut(proseLines[i] ?? '');
        for (const { name, re, prose: proseOnly } of patterns) {
            if (re.test(proseOnly ? words : line)) report(where, i, name, proseOnly ? proseLines[i] : raw);
        }
        for (const token of line.match(/[A-Za-z0-9_.@/-]+/g) ?? []) {
            const name = hashedTerm(token.replace(/^[./-]+|[./-]+$/g, ''));
            if (name) report(where, i, name, raw);
        }
    });
}

function scanLinks(where, text) {
    text.split('\n').forEach((line, i) => {
        if (LOCAL_PATH.test(line)) report(where, i, 'path on the machine that built it', line);
        for (const [url] of line.matchAll(URL_RE)) {
            if (/^https?:\/\/github\.com\//.test(url) && url !== REPO && !url.startsWith(`${REPO}/`) && !url.startsWith(`${REPO}#`)) {
                report(where, i, 'link to another repository', url);
            }
            if (/\/blob\//.test(url) && !url.startsWith(`${REPO}/blob/`)) report(where, i, 'source link outside this repository', url);
        }
    });
}

function* files(dir) {
    for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) yield* files(p);
        else yield p;
    }
}

let pages = 0;
for (const file of files(root)) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    const buf = readFileSync(file);
    if (buf.includes(0)) continue; // binary
    const text = buf.toString('utf8');
    // The generator's own scripts and styles: none of their text is ours.
    // Its search and navigation data are compressed, and built from the
    // same names the pages show.
    if (rel.startsWith('assets/')) continue;
    pages++;
    scanLinks(rel, text);
    if (/\.html$/.test(rel)) scanText(rel, textOf(text), proseOf(text));
    else scanText(rel, text, text);
}

if (pages === 0) {
    console.error(`API reference check: no pages under ${root}.`);
    process.exit(1);
}
if (findings.length > 0) {
    console.error(`API reference check: ${findings.length} finding(s) in ${pages} files. Reword the source comment or document; see scripts/public-text-terms.json.`);
    for (const f of findings.slice(0, 200)) console.error(`  ${f}`);
    process.exit(1);
}
console.log(`API reference check: ${pages} files clean.`);
