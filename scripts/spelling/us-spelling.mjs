#!/usr/bin/env node
// American spelling, held.
//
//   node scripts/spelling/us-spelling.mjs --check           # exit 1 on a new UK spelling
//   node scripts/spelling/us-spelling.mjs --fix [path...]   # rewrite the prose in place
//   node scripts/spelling/us-spelling.mjs --write-baseline  # record what stays (below)
//
// `npm run check:docs` runs --check. A UK spelling (`colour`, `centre`,
// `behaviour`, `normalise`, `modelling`, `grey`, `licence`, ...; the list is
// dictionary.mjs) fails it in prose: a comment, a string with a space in it,
// a regular expression, JSX text, or Markdown outside code. `--fix` rewrites
// those to the American form. It leaves alone what is a name, not prose:
// an identifier (`centreOf`), a single-word string (`'cancelled'`, a saved
// key), anything in backticks, a path or URL, a JSDoc `@param` name, and a
// hyphenated word that is a file's name.
//
// What stays is recorded in us-spelling.baseline.json:
//   - `names`: the identifiers and keys that still carry a UK spelling.
//     Renaming one is a code change of its own (a public API name or a key
//     in a saved file cannot just be renamed), so --check does not ask for
//     it; it fails only on a NEW name with a UK spelling. Written as an
//     object, `names` maps each kept name to why it stays (a name another
//     standard fixes, a deprecated alias, a key old files still carry);
//     --check then also fails on a name with no reason and on a name that
//     no longer occurs. --write-baseline keeps the reasons it finds and
//     leaves a new name's reason empty for its author to fill in. A
//     baseline whose `names` is a plain list asks for no reasons.
//   - `prose`: per file, the UK words kept on purpose, chiefly the titles of
//     published works quoted as published ("Offsetting operations in solid
//     modelling", 1986) and quotations. --check fails when a file has more.
// Both only shrink: re-run --write-baseline after renaming a name.
//
// Out of scope (OUT_OF_SCOPE): vendored code, filed legal records, contracts
// mirrored verbatim from elsewhere, test models and data (.json).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UK_TO_US } from './dictionary.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = join(ROOT, 'scripts/spelling/us-spelling.baseline.json');
const require = createRequire(join(ROOT, 'package.json'));
const ts = require('typescript');

// A host app that carries this script lists its own out-of-scope directories
// in `scripts/spelling/out-of-scope.host.json` (an array of path prefixes).
const HOST_SCOPE = join(ROOT, 'scripts/spelling/out-of-scope.host.json');
const HOST_DIRS = existsSync(HOST_SCOPE) ? JSON.parse(readFileSync(HOST_SCOPE, 'utf8')) : [];
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DIRS = ['vendor/', 'test-models/', 'scripts/spelling/', ...HOST_DIRS].map(escapeRe).join('|');
const OUT_OF_SCOPE = new RegExp(`^(${DIRS})|(^|/)package-lock\\.json$|\\.json$`);
const NO_ANCHOR_FIX = new RegExp(`vendor/|^https?:${HOST_DIRS.length ? '|' + HOST_DIRS.map(escapeRe).join('|') : ''}`);
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;
const TEXT = /\.(md|mmd|txt|ya?ml|sh|py|toml|css|rs|svg)$|(^|\/)NOTICE$/;

const PHRASES = [[/\banti-clockwise\b/gi, 'counterclockwise']];
const TOKEN_CH = /[A-Za-z0-9_./\\\-:#@$]/;
const CODEY = /\b(const|let|var|function|return|import|export)\s|=>|;\s*$|\)\s*\{/m;

/** Every tracked file in scope. */
export function trackedFiles() {
    return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
        .split('\n').filter((f) => f && !OUT_OF_SCOPE.test(f) && (CODE.test(f) || TEXT.test(f)));
}

let segments = null;
/** Path segments in the repo: a hyphenated token equal to one is a name, not prose. */
function pathSegments() {
    if (segments) return segments;
    segments = new Set();
    for (const f of execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n')) {
        for (const seg of f.split('/')) {
            segments.add(seg.toLowerCase());
            segments.add(seg.replace(/\.[^.]*$/, '').toLowerCase());
        }
    }
    return segments;
}

function caseLike(src, rep) {
    if (src === src.toLowerCase()) return rep;
    if (src === src.toUpperCase()) return rep.toUpperCase();
    if (src[0] === src[0].toUpperCase() && src.slice(1) === src.slice(1).toLowerCase()) return rep[0].toUpperCase() + rep.slice(1);
    return null; // mixed case: an identifier
}

/** Rewrites the UK words of a run of prose; pushes each change onto `changes`. */
function convertText(text, changes, { skipParamNames = false, keys = false } = {}) {
    for (const [re, rep] of PHRASES) {
        text = text.replace(re, (m) => {
            changes.push([m, rep]);
            return m[0] === m[0].toUpperCase() ? rep[0].toUpperCase() + rep.slice(1) : rep;
        });
    }
    const guarded = [];
    const guard = (re) => { for (const m of text.matchAll(re)) guarded.push([m.index, m.index + m[0].length]); };
    guard(/``[^`]*``|`[^`\n]*`/g);
    guard(/\{@(link|linkcode|linkplain)[^}]*\}/g);
    guard(/https?:\/\/[^\s)>\]'"]+/g);
    if (keys) guard(/(["'])[\w-]+\1/g); // a quoted single word is a key
    if (skipParamNames) guard(/@(param|property|prop|typedef|callback|template|arg|argument)\s+(\{[^}]*\}\s*)?\[?[\w.$]+/g);
    const isGuarded = (i, j) => guarded.some(([a, b]) => i < b && j > a);
    return text.replace(/[A-Za-z]+/g, (w, idx) => {
        const rep = UK_TO_US.get(w.toLowerCase());
        if (!rep) return w;
        const before = text[idx - 1] ?? ' ';
        const after = text[idx + w.length] ?? ' ';
        if (/[0-9_$]/.test(before) || /[0-9_$]/.test(after)) return w;
        if (isGuarded(idx, idx + w.length)) return w;
        let a = idx;
        while (a > 0 && TOKEN_CH.test(text[a - 1])) a--;
        let b = idx + w.length;
        while (b < text.length && TOKEN_CH.test(text[b])) b++;
        const run = text.slice(a, b).replace(/[.:,]+$/, '').replace(/^#+/, '');
        if (/^-/.test(run) || /[/\\_@$]/.test(run) || /\.[A-Za-z]/.test(run) || /:\w/.test(run) || /#\w/.test(run)) return w;
        if (run.includes('-') && (pathSegments().has(run.toLowerCase()) || /^[a-z0-9]+(-[a-z0-9]+){2,}$/.test(run) && /[0-9]/.test(run))) return w;
        const r = caseLike(w, rep);
        if (!r) return w;
        changes.push([w, r]);
        return r;
    });
}

function convertCode(file, src, changes) {
    const kind = file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX
        : /\.(ts|mts|cts)$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind);
    const edits = [];
    const seen = new Set();
    const comments = (ranges) => {
        for (const r of ranges ?? []) {
            if (seen.has(r.pos)) continue;
            seen.add(r.pos);
            const t = src.slice(r.pos, r.end);
            const n = convertText(t, changes, { skipParamNames: true });
            if (n !== t) edits.push([r.pos, r.end, n]);
        }
    };
    const replace = (start, end) => {
        const raw = src.slice(start, end);
        const n = convertText(raw, changes);
        if (n !== raw) edits.push([start, end, n]);
    };
    const isName = (node) => {
        const p = node.parent;
        if (!p) return false;
        return ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p)
            || (ts.isCallExpression(p) && (p.expression.kind === ts.SyntaxKind.ImportKeyword
                || (ts.isIdentifier(p.expression) && p.expression.text === 'require')))
            || ts.isLiteralTypeNode(p) || (ts.isPropertyAssignment(p) && p.name === node)
            || ts.isPropertySignature(p) || (ts.isElementAccessExpression(p) && p.argumentExpression === node);
    };
    const visit = (node) => {
        comments(ts.getLeadingCommentRanges(src, node.pos));
        comments(ts.getTrailingCommentRanges(src, node.end));
        const k = node.kind;
        if (k === ts.SyntaxKind.StringLiteral || k === ts.SyntaxKind.NoSubstitutionTemplateLiteral) {
            const start = node.getStart(sf);
            const end = node.getEnd();
            const body = src.slice(start + 1, end - 1);
            const prose = (/\s/.test(body) || /^[A-Z][a-z]+[.!?:]?$/.test(body)) && !CODEY.test(body);
            if (prose && !isName(node)) replace(start + 1, end - 1);
            return;
        }
        if (k === ts.SyntaxKind.TemplateHead || k === ts.SyntaxKind.TemplateMiddle || k === ts.SyntaxKind.TemplateTail) {
            const start = node.getStart(sf);
            if (!CODEY.test(src.slice(start, node.getEnd()))) replace(start, node.getEnd());
            return;
        }
        if (k === ts.SyntaxKind.RegularExpressionLiteral) {
            const start = node.getStart(sf);
            const body = src.slice(start, node.getEnd());
            replace(start + 1, start + body.lastIndexOf('/'));
            return;
        }
        if (k === ts.SyntaxKind.JsxText) { replace(node.pos, node.getEnd()); return; }
        for (const c of node.getChildren(sf)) visit(c);
    };
    visit(sf);
    comments(ts.getLeadingCommentRanges(src, sf.endOfFileToken.pos));
    edits.sort((a, b) => b[0] - a[0]);
    let out = src;
    let floor = Infinity;
    for (const [s, e, n] of edits) {
        if (e > floor) continue;
        out = out.slice(0, s) + n + out.slice(e);
        floor = s;
    }
    return out;
}

function convertMarkdown(src, changes) {
    const lines = src.split('\n');
    let fence = null;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        const fm = l.match(/^\s*(```+|~~~+)/);
        if (fm) {
            if (!fence) fence = fm[1][0];
            else if (fm[1][0] === fence) fence = null;
            continue;
        }
        if (fence) continue;
        if (/^\s{4,}\S/.test(l) && i > 0 && lines[i - 1].trim() === '') continue; // indented code
        // A link target is a path: keep it, but follow a renamed heading in its #fragment.
        const parts = [];
        let last = 0;
        for (const m of l.matchAll(/\]\(([^)\s]*)([^)]*)\)|^\s*\[[^\]]+\]:\s*\S+/g)) {
            parts.push([l.slice(last, m.index), true]);
            let target = m[0];
            if (m[1] !== undefined) {
                const hash = m[1].indexOf('#');
                if (hash >= 0 && !NO_ANCHOR_FIX.test(m[1])) {
                    const frag = m[1].slice(hash + 1);
                    const nf = frag.split('-').map((p) => UK_TO_US.get(p) ?? p).join('-');
                    if (nf !== frag) {
                        changes.push([frag, nf]);
                        target = `](${m[1].slice(0, hash + 1)}${nf}${m[2]})`;
                    }
                }
            }
            parts.push([target, false]);
            last = m.index + m[0].length;
        }
        parts.push([l.slice(last), true]);
        lines[i] = parts.map(([t, prose]) => (prose ? convertText(t, changes) : t)).join('');
    }
    return lines.join('\n');
}

const hashComments = (src, changes) => src.split('\n').map((l) => {
    const m = l.match(/^(\s*#|.*?\s#)(?!!)(.*)$/);
    if (!m || /['"]/.test(m[1])) return l;
    return m[1] + convertText(m[2], changes);
}).join('\n');

/** The file with its prose in American spelling, and the words changed. */
export function convertSource(file, src) {
    const changes = [];
    let out = src;
    if (CODE.test(file)) out = convertCode(file, src, changes);
    else if (/\.md$/.test(file)) out = convertMarkdown(src, changes);
    else if (/\.(mmd|txt)$|(^|\/)NOTICE$/.test(file)) out = convertText(src, changes);
    else if (/\.ya?ml$/.test(file)) {
        // Comments, and the prose a workflow shows: a name, a description, an echo.
        out = hashComments(src, changes).replace(/^(\s*(?:-\s+)?(?:name|description):\s*)(.*)$|^(\s*echo\s+)(["'].*)$/gm,
            (m, k1, v1, k2, v2) => (k1 ? k1 + convertText(v1, changes, { keys: true }) : k2 + convertText(v2, changes, { keys: true })));
    }
    else if (/\.py$/.test(file)) {
        // Comments, docstrings and strings with a space in them.
        out = hashComments(src, changes).replace(/("""|''')[\s\S]*?\1|f?("|')(?:[^"'\\\n]|\\.)*\s(?:[^"'\\\n]|\\.)*\3/g,
            (m) => convertText(m, changes, { keys: true }));
    } else if (/\.(sh|toml)$/.test(file)) out = hashComments(src, changes);
    else if (/\.svg$/.test(file)) {
        // Text between tags (a title, a description, a label), not styles or attributes.
        out = src.replace(/(<style[\s\S]*?<\/style>)|>([^<]+)</g, (m, style, text) => (style ? m : `>${convertText(text, changes)}<`));
    }
    else if (/\.css$/.test(file)) out = src.replace(/\/\*[\s\S]*?\*\//g, (c) => convertText(c, changes));
    else if (/\.rs$/.test(file)) {
        out = src.split('\n').map((l) => {
            const i = l.indexOf('//');
            return i < 0 ? l : l.slice(0, i) + convertText(l.slice(i), changes);
        }).join('\n');
    }
    return { out, changes };
}

/** Identifiers, keys and other names in `text` that carry a UK spelling. */
export function ukNames(text) {
    const names = new Set();
    for (const [tok] of text.matchAll(/[A-Za-z0-9_$]+/g)) {
        const parts = tok.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_$0-9]+/);
        if (parts.some((p) => p && UK_TO_US.has(p.toLowerCase()))) names.add(tok);
    }
    return names;
}

const QUICK = new RegExp(`(${['colour', 'centre', 'neighbour', 'behaviour', 'metre', 'mitre', 'fibre', 'litre', 'is(e|ed|es|ing|ation|er)\\b',
    'ys(e|ed|ing)\\b', 'lled', 'lling', 'ller', 'our', 'grey', 'licen', 'storey', 'kerb', 'mould', 'whilst', 'amongst', 'learnt',
    'spelt', 'artefact', 'ageing', 'judgement', 'acknowledgement', 'manoeuv', 'scept', 'catalogu', 'analogu', 'programme',
    'aluminium', 'defence', 'offence', 'practis', 'clockwise', 'maths', 'cheque', 'tyre', 'plough', 'cosy', 'draught',
    'aeroplane', 'sulphur', 'mediaeval', 'encyclopaed', 'speciali', 'orientat', 'fulfil', 'enrol', 'instal', 'skilful',
    'wilful', 'distil', 'focuss', 'benefitt', 'gaol', 'pyjama', 'moustache', 'jewel', 'counsell'].join('|')})`, 'i');

/** Scans the repo: prose UK words per file, and every UK name. */
export function scan(files = trackedFiles()) {
    const prose = {};
    const names = new Map();
    for (const f of files) {
        let src;
        try { src = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
        if (!QUICK.test(src)) continue;
        const { out, changes } = convertSource(f, src);
        if (changes.length) prose[f] = changes;
        for (const n of ukNames(out)) if (!names.has(n)) names.set(n, f);
    }
    return { prose, names };
}

function readBaseline() {
    try { return JSON.parse(readFileSync(BASELINE, 'utf8')); } catch { return { names: [], prose: {} }; }
}

/** The baseline's `names` for `found`: a list as before, or each name with the reason already recorded for it. */
function writtenNames(found, previous) {
    if (Array.isArray(previous ?? [])) return found;
    return Object.fromEntries(found.map((n) => [n, previous[n] ?? '']));
}

/** Problems with a baseline whose `names` give reasons: a kept name with none, or one that no longer occurs. */
export function reasonProblems(kept, names) {
    if (Array.isArray(kept ?? [])) return [];
    const problems = [];
    for (const [n, why] of Object.entries(kept)) {
        if (typeof why !== 'string' || why.trim() === '') problems.push(`us-spelling.baseline.json: say why ${n} keeps its UK spelling`);
        if (!names.has(n)) problems.push(`us-spelling.baseline.json: ${n} no longer occurs; drop it (--write-baseline)`);
    }
    return problems;
}

function main(argv) {
    if (argv.includes('--fix')) {
        const paths = argv.filter((a) => !a.startsWith('--'));
        const files = paths.length ? trackedFiles().filter((f) => paths.some((p) => f === p || f.startsWith(p.replace(/\/?$/, '/')))) : trackedFiles();
        let n = 0;
        for (const f of files) {
            const p = join(ROOT, f);
            const src = readFileSync(p, 'utf8');
            const { out, changes } = convertSource(f, src);
            if (out !== src) { writeFileSync(p, out); n++; console.log(`${f}: ${changes.map(([a, b]) => `${a}→${b}`).join(', ')}`); }
        }
        console.log(`${n} file(s) rewritten. Check the diff for quoted titles of published works and restore them as published.`);
        return 0;
    }
    const { prose, names } = scan();
    if (argv.includes('--write-baseline')) {
        const baseline = {
            $comment: 'Written by `node scripts/spelling/us-spelling.mjs --write-baseline`; see that file. Shrink-only: a new UK name or more UK prose in a file fails `npm run check:docs`; each kept name says why it stays.',
            names: writtenNames([...names.keys()].sort(), readBaseline().names),
            prose: Object.fromEntries(Object.entries(prose).sort().map(([f, c]) => [f, c.length])),
        };
        writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
        console.log(`us-spelling: baseline written (${Object.keys(baseline.names).length} names, ${Object.keys(baseline.prose).length} files with kept prose).`);
        return 0;
    }
    const baseline = readBaseline();
    const known = new Set(Array.isArray(baseline.names ?? []) ? baseline.names : Object.keys(baseline.names));
    const problems = [];
    for (const [f, changes] of Object.entries(prose)) {
        const allowed = baseline.prose[f] ?? 0;
        if (changes.length > allowed) {
            problems.push(`${f}: UK spelling in prose: ${changes.map(([a, b]) => `${a} (${b})`).join(', ')}`);
        }
    }
    for (const [n, f] of names) if (!known.has(n)) problems.push(`${f}: new name with a UK spelling: ${n}`);
    problems.push(...reasonProblems(baseline.names, names));
    if (problems.length) {
        console.error(problems.join('\n'));
        console.error(`\nus-spelling: ${problems.length} problem(s). The repo is in American English: color, center, behavior, `
            + 'neighbor, normalize, modeling, gray, license. `node scripts/spelling/us-spelling.mjs --fix <path>` rewrites the prose; '
            + 'name new identifiers in American spelling. A title of a published work quoted as published may stay: '
            + 're-run with --write-baseline and say why in the PR.');
        return 1;
    }
    console.log(`us-spelling: ok (${known.size} names kept, see us-spelling.baseline.json).`);
    return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
