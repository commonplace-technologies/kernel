/**
 * What a developer meets using the kernel, for the release quality report
 * (scripts/quality/README.md, "What a developer can do"). Run on a checkout:
 *
 *   TSX_TSCONFIG_PATH=config/tsconfig.app.json node --import tsx scripts/quality/usability.ts
 *
 * Prints one JSON object:
 *
 * - `tasks`: each representative task (every whole program in a package
 *   README, one that imports from a kernel package, and each program in
 *   examples/kernel/), with its lines of code
 *   (not blank, not comment) and its calls to names it imports from the
 *   kernel packages (a call or a `new`).
 * - `refusals`: the refusal codes a host can meet (each verb's own, from
 *   docs/kernel/REFUSALS.md, which a test holds to the code, and the general
 *   ones), how many have a sentence in the English message catalog, and how
 *   many of those also say what would work instead (`detail`).
 * - `catalog`: the catalog's entries, and how many have a `detail`.
 * @internal
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { MESSAGES_EN } from '../../packages/kernel/src/core/messages/messagesEn';
import { GENERAL_REFUSALS } from '../../packages/kernel/src/core/verbs/VerbCore';

const ROOT = resolve(import.meta.dirname, '../..');

interface Task { task: string; lines: number; calls: number; distinctCalls: number }

/** A program's lines of code and its calls to names imported from the kernel packages. */
export function measureProgram(task: string, source: string): Task {
    const file = ts.createSourceFile(`${task}.ts`, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const imported = new Set<string>();
    for (const s of file.statements) {
        if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
        if (!s.moduleSpecifier.text.startsWith('@commonplace-technologies/')) continue;
        const clause = s.importClause;
        if (!clause || clause.isTypeOnly) continue;
        if (clause.name) imported.add(clause.name.text);
        const named = clause.namedBindings;
        if (named && ts.isNamedImports(named)) for (const e of named.elements) if (!e.isTypeOnly) imported.add(e.name.text);
        if (named && ts.isNamespaceImport(named)) imported.add(named.name.text);
    }
    let calls = 0;
    const distinct = new Set<string>();
    const root = (e: ts.Expression): string | null => {
        while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
        return ts.isIdentifier(e) ? e.text : null;
    };
    const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
            const callee = n.expression;
            const name = root(callee);
            // A name imported from a kernel package, called directly or through its namespace (`kernel.unite(…)`).
            if (name && imported.has(name) && (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee))) {
                calls++;
                distinct.add(callee.getText(file));
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(file);
    // Lines of code: not blank, and not only a comment.
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''));
    const lines = stripped.split('\n').filter((l) => { const t = l.trim(); return t !== '' && !t.startsWith('//'); }).length;
    return { task, lines, calls, distinctCalls: distinct.size };
}

/** Every representative task: each package README's TypeScript examples, and each program in examples/kernel/. */
function tasks(): Task[] {
    const out: Task[] = [];
    const src = join(ROOT, 'packages');
    for (const dir of readdirSync(src).filter((d) => d === 'kernel' || d.startsWith('kernel-')).sort()) {
        let readme: string;
        try { readme = readFileSync(join(src, dir, 'README.md'), 'utf8'); } catch { continue; }
        // A whole program only: a block that imports from a kernel package (a fragment continues one before it).
        const blocks = [...readme.matchAll(/^```ts\n([\s\S]*?)^```/gm)].map((m) => m[1]).filter((b) => /from '@commonplace-technologies\//.test(b));
        blocks.forEach((b, i) => out.push(measureProgram(`${dir} README${blocks.length > 1 ? ` #${i + 1}` : ''}`, b)));
    }
    const examples = join(ROOT, 'examples/kernel');
    for (const f of readdirSync(examples).filter((f) => f.endsWith('.ts')).sort()) {
        out.push(measureProgram(`examples/kernel/${f}`, readFileSync(join(examples, f), 'utf8')));
    }
    return out;
}

/** Each verb's own codes, as docs/kernel/REFUSALS.md lists them (kernelRefusalsDoc.test.ts holds the page to the code). */
function verbCodes(): Map<string, string[]> {
    const page = readFileSync(join(ROOT, 'docs/kernel/REFUSALS.md'), 'utf8');
    const block = page.split('<!-- refusal-codes:begin -->')[1]?.split('<!-- refusal-codes:end -->')[0] ?? '';
    const rows = new Map<string, string[]>();
    for (const line of block.split('\n')) {
        const m = /^\| `([^`]+)` \| (.*) \|$/.exec(line.trim());
        if (m) rows.set(m[1], [...m[2].matchAll(/`([^`]+)`/g)].map((c) => c[1]));
    }
    return rows;
}

function refusals() {
    const catalog = MESSAGES_EN as Record<string, { message: string; detail?: string }>;
    const keys = Object.keys(catalog);
    /** The catalog's entries for `code` met in verb `verb`: the verb's own, else the code's, else its variants. */
    const entriesFor = (verb: string | null, code: string) => {
        if (verb && catalog[`${verb}/${code}`]) return [catalog[`${verb}/${code}`]];
        if (catalog[code]) return [catalog[code]];
        return keys.filter((k) => k.startsWith(`${code}#`)).map((k) => catalog[k]);
    };
    const pairs: { verb: string | null; code: string }[] = [];
    for (const [verb, codes] of verbCodes()) for (const code of codes) pairs.push({ verb, code });
    for (const code of GENERAL_REFUSALS) pairs.push({ verb: null, code });
    let withSentence = 0, withDetail = 0;
    const noSentence: string[] = [];
    for (const { verb, code } of pairs) {
        const e = entriesFor(verb, code);
        if (e.length) withSentence++;
        else noSentence.push(verb ? `${verb} ${code}` : code);
        if (e.length && e.every((x) => x.detail)) withDetail++;
    }
    return {
        codes: pairs.length,
        distinctCodes: new Set(pairs.map((p) => p.code)).size,
        withSentence,
        withDetail,
        noSentence: noSentence.slice(0, 40),
        catalog: { entries: keys.length, withDetail: keys.filter((k) => catalog[k].detail).length },
    };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
    process.stdout.write(`${JSON.stringify({ tasks: tasks(), refusals: refusals() })}\n`);
}
