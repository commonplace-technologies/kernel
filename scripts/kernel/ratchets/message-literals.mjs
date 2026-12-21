#!/usr/bin/env node
// Refusal and notice sentences written in place, the text a person reads
// that a translator cannot reach yet. Read-only unless `--write`.
//
//   node scripts/kernel/ratchets/message-literals.mjs           # the counts, by file and by shape
//   node scripts/kernel/ratchets/message-literals.mjs --lines   # ... with each literal
//   node scripts/kernel/ratchets/message-literals.mjs --check   # fail if a file's count rose
//   node scripts/kernel/ratchets/message-literals.mjs --write   # lower the baseline to today's counts
//
// A message literal is a string or template of two or more words that is
//
//   - the value of a `message`, `detail`, `reason` or `why` property,
//   - an entry in a code-to-sentence table (a `Record<…, string>`, or a
//     constant whose name says MESSAGES),
//   - an argument to `new VerbOperandError(…)` or to a `…Rejection` or
//     `…Refusal` constructor, or
//   - what a function that builds sentences returns (`…Sentence`,
//     `…Message`, `sayWhy`, `describe…`, `…Said`), or
//   - an argument to any other call or `new`, such as a `refuse(…)` helper
//     or a reader's `new IfcUnsupported(entity, why)`, unless the callee is
//     one of INTERNAL_CALLEES below (errors for programmers, logs, schema
//     descriptions, and string and collection methods).
//
// Internal text, which a person never reads (a check's measurements, a
// reason that only reaches a log or a result's `cause`), stays in English
// in place: mark it with a `/* internal */` comment just before the
// literal. Marked literals are not counted; `--internal` lists them.
//
// Its shape is `static` (one fixed sentence), `template` (values inserted),
// `concat` (glued with `+`) or `conditional` (chosen by `?:`). Errors thrown
// for programmers (`new Error(…)`), the MCP package's tool descriptions and
// test files are left out: they stay in English.
//
// These move into the English message catalog (`packages/kernel/src/core/messages/`,
// keyed by refusal code; a sentence is raised with `say(code, params)`),
// which this count leaves out. So the counts only go down: a file's count
// above its baseline (message-literals.json beside this script) fails
// `--check` (run by `npm run check:ratchets`), and a count below it asks
// for `--write` in the same change.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const BASELINE = join(HERE, 'message-literals.json');
const SCOPES = ['packages', 'tests'];
// `packages/kernel/src/core/messages` is the catalog itself: its sentences are where they belong.
const LEFT_OUT_DIRS = new Set(['tests', 'test-setup', 'kernel-mcp', 'node_modules', 'assets', 'messages']);
const PROPERTIES = new Set(['message', 'detail', 'reason', 'why']);
const SENTENCE_FUNCTION = /[Ss]entence|[Mm]essage|^sayWhy$|^describe|Said$/;
// Callees whose text arguments are not read by a person: errors thrown for
// programmers (their sentence reaches a person only through a catalog
// refusal, with this text as `cause`), logs, zod `describe` (the schema and
// MCP tool descriptions, which stay in English), and string and collection
// methods (their arguments are data, not sentences).
const INTERNAL_CALLEES = /^(Error|TypeError|RangeError|\w*Corruption|\w*Mismatch|\w*Debug|debug|log|info|warn|error|trace|describe|push|unshift|add|set|get|has|delete|includes|startsWith|endsWith|indexOf|lastIndexOf|split|join|replace|replaceAll|match|matchAll|test|padStart|padEnd|concat|slice|localeCompare|RegExp)$/;
const args = new Set(process.argv.slice(2));

const rel = (f) => relative(ROOT, f).split(sep).join('/');
const isTestFile = (name) => /\.(test|testutil|spec)\.ts$/.test(name) || name.endsWith('.d.ts');

function collectFiles(dir) {
    const out = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
            if (!LEFT_OUT_DIRS.has(entry)) out.push(...collectFiles(full));
        } else if (entry.endsWith('.ts') && !isTestFile(entry)) {
            out.push(full);
        }
    }
    return out;
}

/** The shape of a text expression, or null when it is not text. */
function shapeOf(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return 'static';
    if (ts.isTemplateExpression(node)) return 'template';
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return 'concat';
    if (ts.isConditionalExpression(node)) return 'conditional';
    return null;
}

/** Two words or more: a sentence or a piece of one, not a code. */
const isProse = (text) => /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(text);

/**
 * Whether the text `node` writes holds prose: its own words, not the code
 * around them (`e instanceof Error ? e.message : String(e)` writes none).
 */
function writesProse(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return isProse(node.text);
    if (ts.isTemplateExpression(node)) return isProse([node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' '));
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return writesProse(unwrap(node.left)) || writesProse(unwrap(node.right));
    if (ts.isConditionalExpression(node)) return writesProse(unwrap(node.whenTrue)) || writesProse(unwrap(node.whenFalse));
    return false;
}

function unwrap(node) {
    let n = node;
    while (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n))) n = n.expression;
    return n;
}

/** Every message literal in one file. */
function scanFile(absPath) {
    const sourceText = readFileSync(absPath, 'utf8');
    const sf = ts.createSourceFile(absPath, sourceText, ts.ScriptTarget.Latest, true);
    const found = [];
    const internal = [];
    const counted = new Set();
    const add = (node) => {
        const shape = shapeOf(node);
        if (!shape || counted.has(node)) return;
        counted.add(node);
        const marked = /\/\*\s*internal\s*\*\/\s*$/.test(sourceText.slice(node.getFullStart(), node.getStart(sf)));
        const text = node.getText(sf).replace(/\s+/g, ' ');
        if (!writesProse(node)) return;
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        (marked ? internal : found).push({ line, shape, text: text.length > 120 ? `${text.slice(0, 117)}...` : text });
    };
    const visit = (node) => {
        if (ts.isVariableDeclaration(node) && node.initializer) {
            const init = unwrap(node.initializer);
            const name = node.name.getText(sf);
            const type = node.type ? node.type.getText(sf) : '';
            if (ts.isObjectLiteralExpression(init) && (/MESSAGE/i.test(name) || /Record<[^>]*,\s*string>/.test(type))) {
                for (const p of init.properties) if (ts.isPropertyAssignment(p)) add(p.initializer);
                return;
            }
        }
        if (ts.isPropertyAssignment(node) && PROPERTIES.has(node.name.getText(sf))) add(node.initializer);
        if (ts.isNewExpression(node) && node.arguments?.length) {
            const callee = node.expression.getText(sf);
            if (callee === 'VerbOperandError' || /(Rejection|Refusal)$/.test(callee)) for (const a of node.arguments) add(a);
        }
        if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments?.length) {
            const callee = node.expression.getText(sf).replace(/\s+/g, '').replace(/^.*\./, '');
            if (!INTERNAL_CALLEES.test(callee)) for (const a of node.arguments) add(unwrap(a));
        }
        if (ts.isReturnStatement(node) && node.expression) {
            let fn = node.parent;
            while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
            const name = fn?.name ? fn.name.getText(sf) : '';
            if (SENTENCE_FUNCTION.test(name)) add(node.expression);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return { found, internal };
}

/** Every file's message literals, keyed by repository path. */
export function messageLiterals() {
    return scanAll().byFile;
}

/** Every file's message literals, and its literals marked internal. */
function scanAll() {
    const byFile = {};
    const internalByFile = {};
    for (const abs of SCOPES.flatMap((d) => collectFiles(join(ROOT, d))).sort()) {
        const { found, internal } = scanFile(abs);
        if (found.length) byFile[rel(abs)] = found;
        if (internal.length) internalByFile[rel(abs)] = internal;
    }
    return { byFile, internalByFile };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const { byFile, internalByFile } = scanAll();
    if (args.has('--internal')) {
        const n = Object.values(internalByFile).reduce((s, l) => s + l.length, 0);
        console.log(`internal text: ${n} literals marked /* internal */ in ${Object.keys(internalByFile).length} files`);
        for (const [f, list] of Object.entries(internalByFile)) {
            console.log(`  ${f}`);
            for (const l of list) console.log(`         ${l.line} ${l.text}`);
        }
        process.exit(0);
    }
    const counts = Object.fromEntries(Object.entries(byFile).map(([f, list]) => [f, list.length]));
    const total = Object.values(counts).reduce((s, n) => s + n, 0);
    if (args.has('--write')) {
        const body = {
            $comment: 'Refusal and notice sentences written in place, per file, counted by node scripts/kernel/ratchets/message-literals.mjs. They only go down as sentences move into the message catalog. `--check` fails when one rises; `--write` lowers them.',
            total,
            files: counts,
        };
        writeFileSync(BASELINE, `${JSON.stringify(body, null, 4)}\n`);
        console.log(`message literals: baseline written, ${total} in ${Object.keys(counts).length} files`);
    } else if (args.has('--check')) {
        const base = JSON.parse(readFileSync(BASELINE, 'utf8')).files;
        const rose = Object.entries(counts).filter(([f, n]) => n > (base[f] ?? 0));
        const fell = Object.entries(base).filter(([f, n]) => (counts[f] ?? 0) < n);
        if (rose.length) {
            console.error('message literals: these files gained a sentence written in place. Put it in the message catalog instead:');
            for (const [f, n] of rose) {
                console.error(`  ${f}: ${base[f] ?? 0} -> ${n}`);
                for (const l of byFile[f]) console.error(`      ${l.line} ${l.text}`);
            }
            process.exit(1);
        }
        if (fell.length) {
            console.error('message literals: counts fell. Run `node scripts/kernel/ratchets/message-literals.mjs --write` and commit the lower baseline:');
            for (const [f, n] of fell) console.error(`  ${f}: ${n} -> ${counts[f] ?? 0}`);
            process.exit(1);
        }
        console.log(`message literals: ${total}, none added`);
    } else {
        const shapes = {};
        for (const list of Object.values(byFile)) for (const l of list) shapes[l.shape] = (shapes[l.shape] ?? 0) + 1;
        console.log(`message literals: ${total} in ${Object.keys(counts).length} files`);
        console.log(`  by shape: ${Object.entries(shapes).map(([s, n]) => `${s} ${n}`).join(', ')}\n`);
        for (const [f, list] of Object.entries(byFile).sort((a, b) => b[1].length - a[1].length)) {
            console.log(`  ${String(list.length).padStart(3)}  ${f}`);
            if (args.has('--lines')) for (const l of list) console.log(`         ${l.line} [${l.shape}] ${l.text}`);
        }
    }
}
