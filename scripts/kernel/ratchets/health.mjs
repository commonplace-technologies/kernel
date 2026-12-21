#!/usr/bin/env node
// The kernel packages' health numbers, each held at zero or driven down.
// Read-only unless `--write`.
//
//   node scripts/kernel/ratchets/health.mjs           # the numbers, and what is behind each
//   node scripts/kernel/ratchets/health.mjs --check   # fail if a number is above its baseline
//   node scripts/kernel/ratchets/health.mjs --write   # lower the baseline to today's numbers
//
//   cycles          runtime import cycles among members: strongly connected
//   cycleFiles      components of the static, value-level import graph.
//                   `import type`, `export type`, and imports whose every
//                   name is `type` are left out; `import()` is lazy and left
//                   out too.
//   publicThree     names imported from `three` or `zod` in the declarations
//   publicZod       a consumer's types reach from the two package entries:
//                   counted once per declaration file and name.
//   domGlobals      references the members' type-check cannot resolve without
//                   the DOM library: one per file and name. The host globals
//                   the kernel declares for itself (packages/kernel/src/kernel/host-globals.d.ts)
//                   count as resolved.
//   internalImports names the packages beside the kernel import from its
//                   `./step-support` entry that the entry does not carry, and
//                   imports they make of a kernel file by its path (plan 132
//                   W6): each would need the kernel's files, not its entries.
//   heldTests       tests beside the members that cannot run with the members
//                   alone (held-tests.mjs): a test helper that is not a
//                   member, say, or a package the kernel does not list.
//
// The baseline (health.json beside this script) only goes down. A number
// above it fails `--check`; a number below it asks for `--write` in the
// same change, so the ground gained cannot be lost later.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { config, isMember, isStepMember, memberFiles, resolveImport } from '../../../eslint-rules/kernel-package.mjs';
import { kernelPathImports, stepKernelNames, stepSupportExports } from '../step-support.mjs';
import { classifyTests } from './held-tests.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const BASELINE = join(HERE, 'health.json');
const ENTRIES = ['packages/kernel/src/kernel/index.ts', 'packages/kernel-step/src/index.ts'];
const args = new Set(process.argv.slice(2));

const kernel = memberFiles(ROOT);
const step = memberFiles(ROOT, config.stepPackage);
const members = [...new Set([...kernel, ...step])].sort();

// --- cycles -----------------------------------------------------------------

/** The members one member imports at load time. */
function runtimeImports(file) {
    const sf = ts.createSourceFile(file, readFileSync(join(ROOT, file), 'utf8'), ts.ScriptTarget.ES2022, false);
    const out = new Set();
    for (const s of sf.statements) {
        let spec;
        if (ts.isImportDeclaration(s)) {
            const c = s.importClause;
            const typeOnly = c !== undefined && (c.isTypeOnly || (c.name === undefined && c.namedBindings !== undefined
                && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0
                && c.namedBindings.elements.every((e) => e.isTypeOnly)));
            if (!typeOnly) spec = s.moduleSpecifier;
        } else if (ts.isExportDeclaration(s) && s.moduleSpecifier !== undefined) {
            const typeOnly = s.isTypeOnly || (s.exportClause !== undefined && ts.isNamedExports(s.exportClause)
                && s.exportClause.elements.length > 0 && s.exportClause.elements.every((e) => e.isTypeOnly));
            if (!typeOnly) spec = s.moduleSpecifier;
        }
        if (spec === undefined || !ts.isStringLiteral(spec)) continue;
        const t = resolveImport(ROOT, file, spec.text);
        if (t.file !== undefined && (isMember(t.file) || isStepMember(t.file))) out.add(t.file);
    }
    return [...out];
}

/** Tarjan: the components of more than one file, largest first, each sorted. */
function cyclesOf(files) {
    const edges = new Map(files.map((f) => [f, runtimeImports(f)]));
    const index = new Map(); const low = new Map(); const stack = []; const on = new Set(); const out = [];
    let n = 0;
    const visit = (v) => {
        index.set(v, n); low.set(v, n); n++; stack.push(v); on.add(v);
        for (const w of edges.get(v) ?? []) {
            if (!edges.has(w)) continue;
            if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); }
            else if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
        }
        if (low.get(v) === index.get(v)) {
            const c = [];
            let w;
            do { w = stack.pop(); on.delete(w); c.push(w); } while (w !== v);
            if (c.length > 1) out.push(c.sort());
        }
    };
    for (const f of files) if (!index.has(f)) visit(f);
    return out.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

// --- one type-check without the DOM: its unresolved names, and the declarations ---

/**
 * The members type-checked with `lib: ["ES2022"]` and the host globals
 * config/tsconfig.kernel.json declares, emitting declarations in memory. With the
 * DOM the members check clean, so every error here is a name only the DOM
 * supplies (none today: `check:kernel-package` type-checks the
 * members this way).
 */
function checkWithoutDom() {
    const parsed = ts.getParsedCommandLineOfConfigFile(join(ROOT, 'config/tsconfig.kernel.json'), {}, {
        ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')); },
    });
    const options = {
        ...parsed.options, lib: ['lib.es2022.d.ts'], types: [], noEmit: false, declaration: true, emitDeclarationOnly: true,
        incremental: false, composite: false, tsBuildInfoFile: undefined, rootDir: ROOT, outDir: join(ROOT, '.d.ts-in-memory'),
    };
    // The declaration files config/tsconfig.kernel.json lists (the host globals) come along.
    const hostDeclarations = parsed.fileNames.filter((f) => f.endsWith('.d.ts'));
    const program = ts.createProgram([...members.map((f) => join(ROOT, f)), ...hostDeclarations], options);
    const dom = new Map();
    for (const d of ts.getPreEmitDiagnostics(program)) {
        if (d.file === undefined) throw new Error(`health: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
        const file = d.file.fileName.slice(ROOT.length + 1);
        const name = d.file.text.slice(d.start, d.start + d.length);
        dom.set(`${file}: ${name}`, (dom.get(`${file}: ${name}`) ?? 0) + 1);
    }
    const declarations = new Map();
    program.emit(undefined, (name, text) => {
        if (name.endsWith('.d.ts')) declarations.set(name.slice(options.outDir.length + 1), text);
    });
    return { dom, declarations };
}

// --- three and zod in the public signatures ---------------------------------

/**
 * Every name the package entries export, with the declaration a consumer
 * sees, and the `three` and `zod` names that declaration's text uses. A
 * declaration is followed through re-exports and local imports to the
 * file that declares it; a type it names is not followed further (the
 * signature is what a consumer sees, not every type a signature reaches).
 * @param {Map<string, string>} declarations `kernel/index.d.ts` → text
 */
function publicForeignTypes(declarations) {
    const parsed = new Map();
    const parse = (file) => {
        if (!parsed.has(file)) {
            const text = declarations.get(file);
            parsed.set(file, text === undefined ? undefined : ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true));
        }
        return parsed.get(file);
    };
    const target = (from, spec) => {
        const base = `${dirname(`/${from}`)}/${spec}`.replace(/\/\.\//g, '/');
        const norm = new URL(base, 'file:///').pathname.slice(1).replace(/\.js$/, '');
        return [`${norm}.d.ts`, `${norm}/index.d.ts`].find((f) => declarations.has(f));
    };
    /** Local name → package, for the names a declaration file imports from `three` or `zod`. */
    const foreignImports = (sf) => {
        const out = new Map();
        for (const s of sf.statements) {
            if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
            const pkg = s.moduleSpecifier.text;
            if (pkg !== 'three' && pkg !== 'zod') continue;
            const c = s.importClause;
            if (c?.name) out.set(c.name.text, `${pkg}:default`);
            if (c?.namedBindings && ts.isNamespaceImport(c.namedBindings)) out.set(c.namedBindings.name.text, `${pkg}:*`);
            if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) {
                for (const e of c.namedBindings.elements) out.set(e.name.text, `${pkg}:${(e.propertyName ?? e.name).text}`);
            }
        }
        return out;
    };
    const declName = (s) => (ts.isVariableStatement(s) ? s.declarationList.declarations.map((d) => d.name.getText()) : s.name ? [s.name.getText()] : []);
    const isExported = (s) => (ts.getCombinedModifierFlags(s) & ts.ModifierFlags.Export) !== 0 || ts.isModuleDeclaration(s);

    /** The declarations of `name` as `file` exports it: [file, node] pairs. */
    const resolveExport = (file, name, seen = new Set()) => {
        const key = `${file}#${name}`;
        if (seen.has(key)) return [];
        seen.add(key);
        const sf = parse(file);
        if (sf === undefined) return [];
        const found = [];
        for (const s of sf.statements) {
            if (ts.isExportDeclaration(s)) {
                const spec = s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text : undefined;
                const to = spec?.startsWith('.') ? target(file, spec) : undefined;
                if (s.exportClause === undefined) { if (to) found.push(...resolveExport(to, name, seen)); continue; }
                if (!ts.isNamedExports(s.exportClause)) continue;
                for (const e of s.exportClause.elements) {
                    if (e.name.text !== name) continue;
                    const local = (e.propertyName ?? e.name).text;
                    if (spec !== undefined) { if (to) found.push(...resolveExport(to, local, seen)); } else found.push(...resolveLocal(file, local, seen));
                }
            } else if (isExported(s) && declName(s).includes(name)) {
                found.push([file, s]);
            }
        }
        return found;
    };
    /** A name declared or imported at the top of `file`. */
    const resolveLocal = (file, name, seen) => {
        const sf = parse(file);
        const found = [];
        for (const s of sf.statements) {
            if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text.startsWith('.')) {
                const b = s.importClause?.namedBindings;
                if (b && ts.isNamedImports(b)) {
                    for (const e of b.elements) if (e.name.text === name) found.push(...resolveExport(target(file, s.moduleSpecifier.text), (e.propertyName ?? e.name).text, seen));
                }
            } else if (!ts.isImportDeclaration(s) && !ts.isExportDeclaration(s) && declName(s).includes(name)) {
                found.push([file, s]);
            }
        }
        return found;
    };
    /** Every name `file` exports. */
    const exportsOf = (file, seen = new Set()) => {
        if (seen.has(file)) return new Set();
        seen.add(file);
        const names = new Set();
        const sf = parse(file);
        for (const s of sf?.statements ?? []) {
            if (ts.isExportDeclaration(s)) {
                if (s.exportClause === undefined) {
                    const to = ts.isStringLiteral(s.moduleSpecifier) ? target(file, s.moduleSpecifier.text) : undefined;
                    if (to) for (const n of exportsOf(to, seen)) names.add(n);
                } else if (ts.isNamedExports(s.exportClause)) {
                    for (const e of s.exportClause.elements) names.add(e.name.text);
                }
            } else if (isExported(s)) {
                for (const n of declName(s)) names.add(n);
            }
        }
        return names;
    };

    const hits = new Map(); // `three:Vector3` → Set of `entry name`
    for (const entry of ENTRIES) {
        const file = entry.replace(/\.ts$/, '.d.ts');
        if (!declarations.has(file)) throw new Error(`health: no declarations for ${entry}`);
        for (const name of exportsOf(file)) {
            // A declaration `export declare const x: typeof y` is y's signature:
            // follow `typeof` to what it names (and on, for a chain of them).
            const queue = resolveExport(file, name);
            const followed = new Set();
            while (queue.length > 0) {
                const [where, node] = queue.shift();
                if (followed.has(node)) continue;
                followed.add(node);
                const foreign = foreignImports(parse(where));
                const visit = (n) => {
                    if (ts.isTypeQueryNode(n) && ts.isIdentifier(n.exprName)) queue.push(...resolveLocal(where, n.exprName.text, new Set()));
                    if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) && ts.isStringLiteral(n.argument.literal)) {
                        const pkg = n.argument.literal.text;
                        if (pkg === 'three' || pkg === 'zod') {
                            const k = `${pkg}:${n.qualifier ? n.qualifier.getText() : '*'}`;
                            if (!hits.has(k)) hits.set(k, new Set());
                            hits.get(k).add(name);
                        }
                    }
                    if (ts.isIdentifier(n) && foreign.has(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
                        const k = foreign.get(n.text);
                        if (!hits.has(k)) hits.set(k, new Set());
                        hits.get(k).add(name);
                    }
                    ts.forEachChild(n, visit);
                };
                visit(node);
            }
        }
    }
    return hits;
}

// --- the report -------------------------------------------------------------

const cycles = cyclesOf(members);
const { dom, declarations } = checkWithoutDom();
const foreign = publicForeignTypes(declarations);
const count = (pkg) => [...foreign].filter(([k]) => k.startsWith(`${pkg}:`)).reduce((n, [, users]) => n + users.size, 0);
const carried = stepSupportExports(ROOT);
const internal = [
    ...[...stepKernelNames(ROOT)].flatMap(([file, { values, types }]) =>
        [...values, ...types].filter((n) => !carried.has(n)).map((n) => `${file}: ${n}`)),
    ...kernelPathImports(ROOT),
];
const { blocked, candidates } = classifyTests(ROOT);

const numbers = {
    cycles: cycles.length,
    cycleFiles: cycles.reduce((n, c) => n + c.length, 0),
    publicThree: count('three'),
    publicZod: count('zod'),
    domGlobals: dom.size,
    internalImports: internal.length,
    heldTests: blocked.size,
};

const verbose = !args.has('--check');
if (verbose) {
    console.log('kernel package health\n');
    console.log(`runtime import cycles: ${numbers.cycles} (${numbers.cycleFiles} files)`);
    for (const c of cycles) console.log(`  ${c.length}  ${c.map((f) => f.replace(/^packages\/kernel\/src\/core\//, '')).join(', ')}`);
    console.log(`\nthree / zod in exported declarations: ${numbers.publicThree} / ${numbers.publicZod} (name, export) pairs`);
    for (const [k, users] of [...foreign].sort((a, b) => b[1].size - a[1].size)) {
        const list = [...users].sort();
        console.log(`  ${String(users.size).padStart(4)}  ${k.padEnd(18)} ${list.slice(0, 6).join(', ')}${list.length > 6 ? ', …' : ''}`);
    }
    console.log(`\nnames only the DOM supplies: ${numbers.domGlobals} (file, name) pairs`);
    for (const [k, n] of [...dom].sort()) console.log(`  ${k.replace(/^packages\/kernel\/src\/core\//, '')}${n > 1 ? ` ×${n}` : ''}`);
    console.log(`\nkernel names the packages beside it import past ./step-support: ${numbers.internalImports}`);
    for (const f of internal) console.log(`  ${f.replace(/^packages\/kernel\/src\/core\//, '')}`);
    console.log(`\ntests beside members that cannot run with the members alone: ${numbers.heldTests} of ${candidates.size}`);
    for (const [test, why] of [...blocked].sort()) console.log(`  ${test}: ${why}`);
}

const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
const rose = Object.keys(numbers).filter((k) => numbers[k] > (baseline.numbers[k] ?? 0));
const fell = Object.keys(numbers).filter((k) => numbers[k] < (baseline.numbers[k] ?? 0));
if (args.has('--write')) {
    if (rose.length > 0 && !args.has('--allow-rise')) {
        console.error(`\nhealth: not writing, ${rose.join(', ')} rose; --allow-rise writes anyway (say why in the PR)`);
        process.exit(1);
    }
    writeFileSync(BASELINE, `${JSON.stringify({ ...baseline, numbers }, null, 4)}\n`);
    console.log('\nhealth: baseline written');
} else {
    console.log(`\n${Object.entries(numbers).map(([k, v]) => `${k} ${v}/${baseline.numbers[k] ?? 0}`).join(', ')} (now/baseline)`);
    for (const k of rose) console.error(`health: ${k} rose from ${baseline.numbers[k] ?? 0} to ${numbers[k]}; \`node scripts/kernel/ratchets/health.mjs\` lists them`);
    for (const k of fell) console.log(`health: ${k} fell to ${numbers[k]}; lower the baseline with \`node scripts/kernel/ratchets/health.mjs --write\``);
    if (rose.length > 0) process.exitCode = 1;
}
