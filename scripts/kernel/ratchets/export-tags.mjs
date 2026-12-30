#!/usr/bin/env node
// Every top-level `export` declaration in the kernel's core, the packages beside it and tests/core (test files and `.d.ts`
// left out) carries exactly one visibility tag in its leading JSDoc:
// `@public`, `@experimental` or `@internal`. A `@public` or `@experimental`
// export also carries `@since` and `@stability`. Read-only.
//
//   node scripts/kernel/ratchets/export-tags.mjs
//
// A tag counts only at the start of a JSDoc line (after `*` or `/**`), so a
// tag named in prose or in backticks is not one. Re-export statements
// (`export { x } from`, `export * from`) need no tag: the declaration they
// reach carries it. Which names the package entries export is checked by
// `npm run check:api`; this check keeps every other export marked, so a
// host that mirrors the kernel's files can tell its own surface from the
// kernel's.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const SCOPE_DIRS = ['packages/kernel/src/core', 'packages/kernel-step/src', 'packages/kernel-ifc/src', 'packages/kernel-fold/src', 'packages/kernel-stl/src', 'packages/kernel-dxf/src', 'packages/kernel-3dm/src', 'packages/kernel-3mf/src', 'packages/kernel-gltf/src', 'packages/kernel-obj/src', 'packages/kernel-civil/src', 'packages/kernel-cityjson/src', 'tests/core'];

function collectFiles(dir) {
    const out = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
            if (entry === 'assets' || entry === 'node_modules') continue;
            out.push(...collectFiles(full));
        } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.d.ts')) {
            out.push(full);
        }
    }
    return out;
}

/** The tier tags and `@since` / `@stability` in the comments before a node. */
function readLeadingTags(sourceText, node) {
    const ranges = ts.getLeadingCommentRanges(sourceText, node.getFullStart()) ?? [];
    const tiers = new Set();
    let hasSince = false;
    let hasStability = false;
    for (const r of ranges) {
        for (const rawLine of sourceText.slice(r.pos, r.end).split('\n')) {
            const line = rawLine.replace(/`[^`]*`/g, '');
            const m = line.match(/^\s*(?:\/\*\*)?\s*\*?\s*@(public|experimental|internal|since|stability)\b/);
            if (!m) continue;
            if (m[1] === 'since') hasSince = true;
            else if (m[1] === 'stability') hasStability = true;
            else tiers.add(m[1]);
        }
    }
    return { tiers: [...tiers], hasSince, hasStability };
}

const hasExportModifier = (node) =>
    ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

function declarationNames(node) {
    if (ts.isVariableStatement(node)) {
        return node.declarationList.declarations.map((d) => (ts.isIdentifier(d.name) ? d.name.text : '<destructured>'));
    }
    if (node.name && ts.isIdentifier(node.name)) return [node.name.text];
    return ['<anonymous>'];
}

/** One file's exports: name, line, tiers, and whether `@since` / `@stability` are there. */
function scanFile(absPath) {
    const sourceText = readFileSync(absPath, 'utf8');
    const sf = ts.createSourceFile(absPath, sourceText, ts.ScriptTarget.Latest, true);
    const byName = new Map();
    for (const stmt of sf.statements) {
        if (ts.isExportDeclaration(stmt) || ts.isExportAssignment(stmt) || !hasExportModifier(stmt)) continue;
        const { tiers, hasSince, hasStability } = readLeadingTags(sourceText, stmt);
        const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
        for (const name of declarationNames(stmt)) {
            const prev = byName.get(name);
            if (prev) {
                // Overloads and declaration merging: tagged if any occurrence is.
                for (const t of tiers) if (!prev.tiers.includes(t)) prev.tiers.push(t);
                prev.hasSince ||= hasSince;
                prev.hasStability ||= hasStability;
            } else {
                byName.set(name, { name, line, tiers: [...tiers], hasSince, hasStability });
            }
        }
    }
    return [...byName.values()];
}

const problems = [];
const totals = { public: 0, experimental: 0, internal: 0, total: 0 };
for (const abs of SCOPE_DIRS.flatMap((d) => collectFiles(join(ROOT, d))).sort()) {
    const file = relative(ROOT, abs).split(sep).join('/');
    for (const e of scanFile(abs)) {
        totals.total++;
        if (e.tiers.length === 0) {
            problems.push(`${file}:${e.line}: export "${e.name}" has no visibility tag (@public, @experimental or @internal)`);
        } else if (e.tiers.length > 1) {
            problems.push(`${file}:${e.line}: export "${e.name}" carries more than one tag: ${e.tiers.map((t) => `@${t}`).join(', ')}`);
        } else {
            const tier = e.tiers[0];
            totals[tier]++;
            if ((tier === 'public' || tier === 'experimental') && (!e.hasSince || !e.hasStability)) {
                const missing = [!e.hasSince && '@since', !e.hasStability && '@stability'].filter(Boolean).join(' and ');
                problems.push(`${file}:${e.line}: @${tier} export "${e.name}" is missing ${missing}`);
            }
        }
    }
}

if (problems.length > 0) {
    console.error(`export-tags: ${problems.length} problem(s)\n`);
    for (const p of problems) console.error(`  ${p}`);
    console.error(`\nEvery top-level export in ${SCOPE_DIRS.join(', ')} carries one of @public, @experimental or @internal, on its own JSDoc line; @public and @experimental also carry @since and @stability.`);
    process.exit(1);
}
console.log(`export-tags: ${totals.total} exports (${totals.public} public, ${totals.experimental} experimental, ${totals.internal} internal), each tagged.`);
