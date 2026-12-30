/**
 * The tolerance-literal ratchet (ADR-041; plan 041 P0).
 *
 * A tolerance written as a literal at its call site (`1e-9`, `64 *
 * Number.EPSILON`, `2 ** -30`) is a decision the tolerance model does not
 * state. The model's homes are `packages/kernel/src/core/math/KernelTolerances.ts`,
 * `packages/kernel/src/core/math/ScaleRelativeTolerance.ts`, `packages/kernel/src/core/ToleranceContext.ts`,
 * `packages/kernel/src/core/ToleranceModel.ts` and `packages/kernel/src/core/math/tolerances/`;
 * `describeToleranceModel()` lists them. Every other file in scope is
 * counted, per file, and the contract is SHRINK-ONLY:
 *
 * - `tolerance-literals.json` holds each file's count when it was last
 *   written. A file may not exceed its count, and a file not listed may
 *   hold none.
 * - A file whose count dropped must be written down too, so a gain cannot
 *   be spent again: `node eslint-rules/tolerance-literals.mjs --write`.
 * - `tests/core/toleranceLiterals.test.ts` checks both.
 *
 * Counted: non-comment code in non-test `.ts` / `.tsx` files under
 * `src/core`, except a host's snapping and schema code (scoring thresholds, not
 * geometry; ADR-041 "What's NOT in scope"). A trailing `//` comment is
 * not code. `--report` prints the counts by class (underflow guard,
 * rounding, resolution, fit, coarse) and by directory.
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALLOWLIST_URL = new URL('./tolerance-literals.json', import.meta.url);
/**
 * A host repository's own part of the allowlist (optional, same shape):
 * `excludedDirs` and `files` for its files under {@link SCOPES}, so the
 * kernel's allowlist names only the kernel's files.
 */
const HOST_ALLOWLIST_URL = new URL('./tolerance-literals.host.json', import.meta.url);
const readJson = (url) => {
    try {
        return JSON.parse(readFileSync(url, 'utf-8'));
    } catch {
        return {};
    }
};

/** Where the ratchet looks, relative to the repository root: the kernel's core, the packages beside it, and the repository's tests. */
export const SCOPES = ['packages/kernel/src/core', 'packages/kernel-step/src', 'packages/kernel-ifc/src', 'packages/kernel-fold/src', 'packages/kernel-stl/src', 'packages/kernel-dxf/src', 'packages/kernel-3dm/src', 'packages/kernel-3mf/src', 'packages/kernel-gltf/src', 'packages/kernel-obj/src', 'packages/kernel-civil/src', 'packages/kernel-cityjson/src', 'tests/core'];
/** The allowlist's `excludedDirs`: a host's own folders under {@link SCOPES} that are not geometry. */
function hostExcludedDirs() {
    return [...(readJson(ALLOWLIST_URL).excludedDirs ?? []), ...(readJson(HOST_ALLOWLIST_URL).excludedDirs ?? [])];
}
/** Directories under {@link SCOPES} that are not geometry. */
// packages/kernel/src/core/math/linear is three.js r181's math, ported unchanged (ADR-132 §4):
// its few epsilons are three's own, kept so results match three to the bit.
export const EXCLUDED_DIRS = ['src/core/schema', 'packages/kernel/src/core/math/linear', ...hostExcludedDirs()];
/**
 * fdlibm's functions, ported unchanged (`docs/PORTABILITY.md`): their literals are the
 * coefficients and split constants of its approximations, not tolerances.
 */
export const EXCLUDED_FILES = ['fdlibm.ts', 'fdlibmExpLog.ts', 'fdlibmBits.ts'].map((f) => `packages/kernel/src/core/math/${f}`);
/** The tolerance model's own homes: where a tolerance value belongs. */
export const HOMES = [
    'packages/kernel/src/core/math/KernelTolerances.ts',
    'packages/kernel/src/core/math/ScaleRelativeTolerance.ts',
    'packages/kernel/src/core/ToleranceContext.ts',
    'packages/kernel/src/core/ToleranceModel.ts',
];
/** A directory of homes: the basis and each area's named tolerances. */
export const HOME_DIR = 'packages/kernel/src/core/math/tolerances';

const LITERAL = /\b\d+(?:\.\d+)?e-\d+\b|\bNumber\.EPSILON\b|\*\*\s*-\s*\d+/g;

/** The tolerance literals of one line of code, comments stripped. */
function literalsOfLine(line) {
    const trimmed = line.trim();
    if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) return [];
    const code = trimmed.replace(/\s\/\/.*$/, '');
    return code.match(LITERAL) ?? [];
}

/** The tolerance literals of `source`, in order. */
export function toleranceLiteralsOf(source) {
    const out = [];
    for (const line of source.split('\n')) out.push(...literalsOfLine(line));
    return out;
}

/** Is `file` (repository-relative, `/`-separated) in scope? */
export function isInScope(file) {
    if (!SCOPES.some((d) => file.startsWith(`${d}/`))) return false;
    if (!/\.tsx?$/.test(file) || /\.d\.ts$/.test(file)) return false;
    if (/\.test\.tsx?$/.test(file) || /\.testutil\.tsx?$/.test(file)) return false;
    if (file.includes('/tests/fuzz/') || file.includes('/__tests__/')) return false;
    if (EXCLUDED_DIRS.some((d) => file.startsWith(`${d}/`))) return false;
    return !EXCLUDED_FILES.includes(file) && !HOMES.includes(file) && !file.startsWith(`${HOME_DIR}/`);
}

function walk(dir, out) {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else out.push(full);
    }
    return out;
}

/** Every in-scope file with at least one literal, and its count. */
export function scanToleranceLiterals(repoRoot) {
    const counts = {};
    for (const full of SCOPES.filter((d) => existsSync(join(repoRoot, d))).flatMap((d) => walk(join(repoRoot, d), []))) {
        const file = relative(repoRoot, full).split(sep).join('/');
        if (!isInScope(file)) continue;
        const n = toleranceLiteralsOf(readFileSync(full, 'utf-8')).length;
        if (n > 0) counts[file] = n;
    }
    return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

/** The committed allowlist: file → the count it may not exceed. */
export function readAllowlist() {
    return { ...JSON.parse(readFileSync(ALLOWLIST_URL, 'utf-8')).files, ...(readJson(HOST_ALLOWLIST_URL).files ?? {}) };
}

/** The basis itself: its quanta are the literals everything else is stated against. */
export const BASIS_FILE = `${HOME_DIR}/basis.ts`;

/**
 * The tolerance model's homes, less the basis: where a named value lives.
 * A literal there is a value not stated against the basis (plan 041 §3): a stated value is written
 * `decades(QUANTUM, k)` or a product of basis names, and keeps its old
 * literal only in a trailing comment, which is not counted.
 */
export function homeFiles(repoRoot) {
    const dir = readdirSync(join(repoRoot, HOME_DIR))
        .map((name) => `${HOME_DIR}/${name}`)
        .filter((file) => /\.ts$/.test(file) && !/\.test\.ts$/.test(file) && file !== BASIS_FILE);
    return [...HOMES, ...dir].sort();
}

/** Every home with at least one value not stated against the basis, and its count. */
export function scanHomeLiterals(repoRoot) {
    const counts = {};
    for (const file of homeFiles(repoRoot)) {
        const n = toleranceLiteralsOf(readFileSync(join(repoRoot, file), 'utf-8')).length;
        if (n > 0) counts[file] = n;
    }
    return counts;
}

/** The committed home allowlist: home → the unbased values it may not exceed. */
export function readHomesAllowlist() {
    return JSON.parse(readFileSync(ALLOWLIST_URL, 'utf-8')).homes ?? {};
}

/**
 * The class of one literal, for `--report` and the plan's inventory:
 * `A` an underflow guard, `B` a rounding bound, `B/C` a zero sentinel,
 * `C` resolution, `D` fit / approximation, `E` coarse, angular or policy.
 */
export function classOf(literal) {
    if (literal.includes('EPSILON')) return 'B';
    const power = literal.startsWith('**')
        ? Math.round(Number(literal.replace(/[^\d]/g, '')) * Math.log10(2))
        : Number(literal.split('e-')[1]) - Math.log10(Number(literal.split('e-')[0]));
    if (power >= 18) return 'A';
    if (power >= 13) return 'B';
    if (power >= 10) return 'B/C';
    if (power >= 8) return 'C';
    if (power >= 5) return 'D';
    return 'E';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
    const live = scanToleranceLiterals(repoRoot);
    const homes = scanHomeLiterals(repoRoot);
    const total = Object.values(live).reduce((a, b) => a + b, 0);
    if (process.argv.includes('--write')) {
        // A file the host's part lists stays there; every other file is the kernel's.
        const host = readJson(HOST_ALLOWLIST_URL);
        const hostListed = new Set(Object.keys(host.files ?? {}));
        const pick = (keep) => Object.fromEntries(Object.entries(live).filter(([f]) => keep(hostListed.has(f))));
        const own = pick((h) => !h);
        const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
        const ownDirs = readJson(ALLOWLIST_URL).excludedDirs ?? [];
        const doc = {
            $comment: 'The tolerance-literal ratchet (eslint-rules/tolerance-literals.mjs says what it is for). SHRINK-ONLY: each file may hold at most its count of tolerance literals; a file not listed may hold none. Regenerate after removing literals: node eslint-rules/tolerance-literals.mjs --write. Never raise a count to admit a new literal: name it in packages/kernel/src/core/math/tolerances/ (a basis quantum, or a constant whose JSDoc states its basis) or in TOLERANCES instead. `homes` counts, the same way and shrink-only, the values in the tolerance homes not stated against the basis (literals outside basis.ts): state a new value as decades(QUANTUM, k) or a product of basis names. A host repository lists its own files in tolerance-literals.host.json.',
            ...(ownDirs.length > 0 ? { excludedDirs: ownDirs } : {}),
            total: sum(own),
            files: own,
            homes,
        };
        writeFileSync(ALLOWLIST_URL, `${JSON.stringify(doc, null, 2)}\n`);
        if (hostListed.size > 0) {
            const theirs = pick((h) => h);
            writeFileSync(HOST_ALLOWLIST_URL, `${JSON.stringify({ ...host, total: sum(theirs), files: theirs }, null, 2)}\n`);
        }
        const unbased = Object.values(homes).reduce((a, b) => a + b, 0);
        console.log(`tolerance-literals.json: ${Object.keys(own).length} files, ${sum(own)} literals; ${unbased} unbased values in the homes${hostListed.size > 0 ? `; host part: ${Object.keys(live).length - Object.keys(own).length} files` : ''}`);
    }
    if (process.argv.includes('--report')) {
        const byClass = {};
        const byDir = {};
        for (const file of Object.keys(live)) {
            const dir = file.split('/').slice(0, 3).join('/');
            for (const lit of toleranceLiteralsOf(readFileSync(join(repoRoot, file), 'utf-8'))) {
                const c = classOf(lit);
                byClass[c] = (byClass[c] ?? 0) + 1;
                byDir[dir] = (byDir[dir] ?? 0) + 1;
            }
        }
        console.log(`total ${total}`);
        for (const [c, n] of Object.entries(byClass).sort()) console.log(`  class ${c}: ${n}`);
        for (const [d, n] of Object.entries(byDir).sort((a, b) => b[1] - a[1])) console.log(`  ${d}: ${n}`);
    }
}
