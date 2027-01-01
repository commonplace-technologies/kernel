#!/usr/bin/env node
// The kernel's public surface check (`npm run check:api`):
//
//   node scripts/kernel/check-api.mjs           # check: exit 1 on any problem
//   node scripts/kernel/check-api.mjs --write   # record today's surface in api-surface.json
//
// 1. Every top-level export of a member of the two packages
//    (packages/kernel/src and the packages beside it) carries exactly one visibility tag
//    in its leading JSDoc: @public, @experimental or @internal. A @public or
//    @experimental export also carries @since and @stability.
// 2. The entries re-export by name, each name from the file that declares
//    it, and only names with the entry's tag: `packages/kernel/src/api/kernel.ts` the
//    @public names, `packages/kernel/src/kernel/experimental.ts`, `packages/kernel-step/src/index.ts`,
//    `packages/kernel-ifc/src/index.ts`, `packages/kernel-fold/src/index.ts`, `packages/kernel-stl/src/index.ts`,
//    `packages/kernel-dxf/src/index.ts`, `packages/kernel-3dm/src/index.ts`, `packages/kernel-3mf/src/index.ts`, `packages/kernel-gltf/src/index.ts`,
//    `packages/kernel-civil/src/index.ts` and
//    `packages/kernel/src/kernel/math.ts` @experimental ones (an
//    experimental entry may also carry a @public name). `packages/kernel-mcp/src/index.ts` is
//    frozen by name, tier not checked.
// 3. Each name scripts/kernel/deprecations.json deprecates is still
//    exported by the entry it names.
// 4. The surface is frozen: the names the entries export, with their tier
//    and the file that declares each, equal `scripts/kernel/api-surface.json`.
//    A change to the public API changes that file in the same pull request
//    (`--write`), so a reviewer sees it.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { KERNEL, PACKAGES_BESIDE, memberFiles } from './packages.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SURFACE = 'scripts/kernel/api-surface.json';
/** Each entry and the one tier its names have. */
const ENTRIES = [
    { file: 'packages/kernel/src/api/kernel.ts', tier: 'public' },
    { file: 'packages/kernel/src/kernel/experimental.ts', tier: 'experimental' },
    { file: 'packages/kernel-step/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-ifc/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-fold/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-stl/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-dxf/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-3dm/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-3mf/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-gltf/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-obj/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-civil/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel-cityjson/src/index.ts', tier: 'experimental' },
    { file: 'packages/kernel/src/kernel/three.ts', tier: 'experimental' },
    { file: 'packages/kernel/src/kernel/math.ts', tier: 'experimental' },
    { file: 'packages/kernel/src/kernel/fabrication.ts', tier: 'experimental' },
    { file: 'packages/kernel/src/kernel/loaders.ts', tier: 'experimental' },
    // Frozen by name only, tier not checked: the MCP server's library
    // entry, whose files are not kernel package members.
    { file: 'packages/kernel-mcp/src/index.ts', tier: null },
];
const DEPRECATIONS = 'scripts/kernel/deprecations.json';
const posix = (p) => p.split(sep).join('/');

/** Tier tags and @since / @stability in a node's leading JSDoc, in tag position only. */
function leadingTags(text, node) {
    const tiers = new Set();
    let since = false;
    let stability = false;
    for (const r of ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []) {
        for (const raw of text.slice(r.pos, r.end).split('\n')) {
            const m = raw.replace(/`[^`]*`/g, '').match(/^\s*(?:\/\*\*)?\s*\*?\s*@(public|experimental|internal|since|stability)\b/);
            if (!m) continue;
            if (m[1] === 'since') since = true;
            else if (m[1] === 'stability') stability = true;
            else tiers.add(m[1]);
        }
    }
    return { tiers, since, stability };
}

const exported = (node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
const namesOf = (node) => (ts.isVariableStatement(node)
    ? node.declarationList.declarations.map((d) => (ts.isIdentifier(d.name) ? d.name.text : '<destructured>'))
    : [node.name && ts.isIdentifier(node.name) ? node.name.text : '<anonymous>']);

/** `file#name` → { tiers, since, stability, line } for every top-level export declaration of the members. */
function scanMembers() {
    const out = new Map();
    const files = [...new Set([KERNEL, ...PACKAGES_BESIDE].flatMap((p) => memberFiles(ROOT, p)))].filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
    for (const file of files) {
        const text = readFileSync(join(ROOT, file), 'utf8');
        const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
        for (const stmt of sf.statements) {
            if (!exported(stmt)) continue;
            const tags = leadingTags(text, stmt);
            const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
            for (const name of namesOf(stmt)) {
                const key = `${file}#${name}`;
                const prev = out.get(key);
                if (!prev) out.set(key, { ...tags, tiers: new Set(tags.tiers), line });
                else {
                    // Overloads and declaration merging: tagged if any occurrence is.
                    for (const t of tags.tiers) prev.tiers.add(t);
                    prev.since ||= tags.since;
                    prev.stability ||= tags.stability;
                }
            }
        }
    }
    return out;
}

const STEP_SUPPORT_ENTRY = '@commonplace-technologies/kernel/internal';
const STEP_SUPPORT = 'packages/kernel/src/kernel/internal.ts';
let stepSupport;
/** The kernel file each name the `./internal` entry re-exports comes from. */
function stepSupportFiles() {
    if (stepSupport) return stepSupport;
    stepSupport = new Map();
    const text = readFileSync(join(ROOT, STEP_SUPPORT), 'utf8');
    for (const m of text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
        const file = `${posix(relative(ROOT, resolve(ROOT, dirname(STEP_SUPPORT), m[2])))}.ts`;
        for (const n of m[1].split(',')) if (n.trim()) stepSupport.set(n.trim().split(/\s+as\s+/).pop(), file);
    }
    return stepSupport;
}

/** An entry's named re-exports: [{ name, from, line }]; a problem for anything else. */
function reexportsOf(entry, problems) {
    const text = readFileSync(join(ROOT, entry), 'utf8');
    const sf = ts.createSourceFile(entry, text, ts.ScriptTarget.Latest, true);
    const out = [];
    for (const stmt of sf.statements) {
        const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
        if (ts.isImportDeclaration(stmt) && !stmt.importClause) continue; // a side-effect import names nothing
        if (!ts.isExportDeclaration(stmt) || !stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)
            || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) {
            problems.push(`${entry}:${line}: an entry re-exports by name only`);
            continue;
        }
        const spec = stmt.moduleSpecifier.text;
        // A name a package beside the kernel takes from the kernel's `./internal`
        // entry (plan 132 W6) is declared in the kernel file the entry takes it from.
        const viaEntry = spec === STEP_SUPPORT_ENTRY ? stepSupportFiles() : undefined;
        const from = viaEntry ? undefined : `${posix(relative(ROOT, resolve(ROOT, dirname(entry), spec)))}.ts`;
        for (const el of stmt.exportClause.elements) {
            if (el.propertyName) problems.push(`${entry}:${line}: "${el.propertyName.text}" is renamed; a public name keeps its declared name`);
            const file = viaEntry ? viaEntry.get(el.name.text) : from;
            if (file === undefined) problems.push(`${entry}:${line}: "${el.name.text}" is not in ${STEP_SUPPORT_ENTRY}`);
            else out.push({ name: el.name.text, from: file, line });
        }
    }
    return out;
}

export function checkApi() {
    const problems = [];
    const members = scanMembers();
    for (const [key, e] of members) {
        const [file, name] = key.split('#');
        if (e.tiers.size !== 1) {
            problems.push(`${file}:${e.line}: export "${name}" has ${e.tiers.size === 0 ? 'no visibility tag' : `${e.tiers.size} tags`} (one of @public, @experimental, @internal)`);
            continue;
        }
        const [tier] = e.tiers;
        if (tier !== 'internal' && (!e.since || !e.stability)) problems.push(`${file}:${e.line}: @${tier} export "${name}" needs @since and @stability`);
    }
    const surface = {};
    for (const { file: entry, tier } of ENTRIES) {
        const seen = new Set();
        for (const r of reexportsOf(entry, problems)) {
            const e = members.get(`${r.from}#${r.name}`);
            const actual = e && e.tiers.size === 1 ? [...e.tiers][0] : undefined;
            // A stable name keeps its promise wherever it is exported, so an
            // experimental entry may also carry one (`./math` carries `Vector3Like`).
            const fits = actual === tier || (tier === 'experimental' && actual === 'public');
            if (tier !== null && !fits) problems.push(`${entry}:${r.line}: "${r.name}" from ${r.from} is ${actual ? `@${actual}` : 'not a tagged export of a member'}; this entry carries @${tier} names only`);
            if (seen.has(r.name)) problems.push(`${entry}:${r.line}: "${r.name}" is exported twice`);
            seen.add(r.name);
            surface[`${entry} ${r.name}`] = `${actual ?? 'untagged'} ${r.from}`;
        }
    }
    // Every deprecated name is still exported where deprecations.json says,
    // with its replacement named (scripts/build-kernel-package.mjs marks it).
    const deprecations = JSON.parse(readFileSync(join(ROOT, DEPRECATIONS), 'utf8'));
    for (const group of deprecations.exports) {
        if (!group.use) problems.push(`${DEPRECATIONS}: a group names no replacement ("use")`);
        for (const name of group.names) {
            if (!(`${group.entry} ${name}` in surface)) problems.push(`${DEPRECATIONS}: "${name}" is not exported by ${group.entry}`);
        }
    }
    return { problems, surface: Object.fromEntries(Object.entries(surface).sort(([a], [b]) => (a < b ? -1 : 1))) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { problems, surface } = checkApi();
    const n = Object.keys(surface).length;
    if (process.argv.includes('--write')) {
        const doc = {
            $comment: 'The kernel packages\' public surface: each name an entry exports, with its tier and the file that declares it. Written by `node scripts/kernel/check-api.mjs --write`; `npm run check:api` fails when the entries differ from it, so a change to the API shows here in review.',
            surface,
        };
        writeFileSync(join(ROOT, SURFACE), `${JSON.stringify(doc, null, 2)}\n`);
        console.log(`check-api: wrote ${SURFACE} (${n} names)`);
    } else {
        const frozen = JSON.parse(readFileSync(join(ROOT, SURFACE), 'utf8')).surface;
        for (const k of Object.keys(surface)) if (!(k in frozen)) problems.push(`${k.replace(' ', ': ')} is new to the public surface (${SURFACE}; --write records it)`);
        for (const k of Object.keys(frozen)) if (!(k in surface)) problems.push(`${k.replace(' ', ': ')} left the public surface (${SURFACE}; --write records it)`);
        for (const k of Object.keys(surface)) if (k in frozen && frozen[k] !== surface[k]) problems.push(`${k.replace(' ', ': ')} changed: ${frozen[k]} -> ${surface[k]}`);
    }
    if (problems.length > 0) {
        console.error(`check-api: ${problems.length} problem(s)`);
        for (const p of problems) console.error(`  ${p}`);
        process.exit(1);
    }
    console.log(`check-api: OK, ${n} names in the entries, each tagged as its entry says`);
}
