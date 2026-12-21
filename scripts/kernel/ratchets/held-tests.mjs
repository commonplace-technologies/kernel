// Which tests beside the kernel packages' members can run with the members
// alone (`health.mjs` counts the rest as held tests).
//
// A test can run there only when every source file it imports, through any
// helper it imports, is a member, a support file below, or another test
// that can run there, and every npm package it imports is one listed
// below. A host that mirrors the kernel's files runs these tests with the
// members; a test held back by a file that is not a member does not run
// there, so the count only goes down.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';
import { config, isMember, isStepMember, memberFiles, resolveImport, stripComments } from '../../../eslint-rules/kernel-package.mjs';

/**
 * The packages a test may import: the two packages' own, the test runner,
 * and the dev dependencies used to build and test (`typescript`;
 * `fast-check` for the property tests; `manifold-3d`, which tests use as an
 * independent check that a soup is a closed solid and of its volume).
 */
const PACKAGES = new Set([...config.packages, ...config.stepPackage.packages, 'vitest', 'typescript', 'fast-check', 'manifold-3d', 'esbuild']);
/** The vitest setup files the kernel's own tests run with (`vitest.config.ts` `setupFiles`). */
export const KERNEL_TEST_SETUP = [
    'tests/test-setup/radialRing.ts', 'tests/test-setup/pinchedLoops.ts', 'tests/test-setup/coincidentFaces.ts',
    'tests/test-setup/toleranceRule.ts', 'tests/test-setup/editLane.ts', 'tests/test-setup/checkpointShadow.ts',
    'tests/test-setup/curvedSurfaceBuilders.ts', 'tests/test-setup/arrangementFill.ts', 'tests/test-setup/beforeLoadFiles.ts',
];
/** The build, checks and guides that go with the members. */
export const SUPPORT_FILES = [
    'eslint-rules/kernel-package.json', 'eslint-rules/kernel-package.mjs', 'eslint-rules/kernel-package.d.mts',
    'eslint-rules/tolerance-literals.mjs', 'eslint-rules/tolerance-literals.d.mts', 'eslint-rules/tolerance-literals.json',
    'eslint-rules/kernel-boundary.json',
    'config/tsconfig.kernel.json', 'config/tsconfig.kernel-step.json', 'config/tsconfig.kernel-step.build.json',
    'config/vite.kernel.config.ts', 'config/vite.kernel-step.config.ts', 'config/vite.kernel-testbed.config.ts',
    'scripts/build-kernel-package.mjs', 'scripts/kernel-package-smoke.mjs',
    'packages/kernel/README.md', 'packages/kernel-step/README.md',
    'docs/KERNEL_ARCHITECTURE.md',
    // What a clean clone needs to build, check and test.
    'config/tsconfig.kernel.build.json', 'config/tsconfig.kernel-docs.json', 'config/typedoc.kernel.json', 'packages/kernel/src/kernel/host-globals.d.ts',
    'scripts/kernel/effect-modules.mjs', 'scripts/kernel/effect-modules.d.mts',
    'scripts/kernel/step-support.mjs', 'scripts/kernel/all-parts.mjs', 'scripts/limitations-index.mjs',
    'scripts/kernel-bare-host.ts',
    // The surface check (`check:api`) and the spelling check (`check:docs`; each repository keeps its own baseline).
    'scripts/kernel/check-api.mjs', 'scripts/kernel/api-surface.json',
    'scripts/spelling/us-spelling.mjs', 'scripts/spelling/dictionary.mjs',
    // The testbed's build generates the editor's kernel declarations with it.
    'scripts/testbed-types.mjs',
    // How the Wolfram oracle fixtures the tests read were made, and the
    // Wolfram-free re-derivation of the predicates fixture (THIRD_PARTY_NOTICES.md).
    'scripts/wolfram-oracle/README.md', 'scripts/wolfram-oracle/predicates.wl', 'scripts/wolfram-oracle/predicates.py',
    'scripts/wolfram-oracle/ellipse.wl', 'scripts/wolfram-oracle/conics.wl',
    // The starter material libraries (materials are presets in external
    // libraries); the kernel's tests read their stock from them.
    'materials/plywood.json', 'materials/sheet-metal.json', 'materials/membrane.json', 'materials/fabric.json',
    ...KERNEL_TEST_SETUP,
];
/**
 * Tests outside the member directories that check the kernel itself (its
 * guides, its refusal page, its testbed, its package and tolerance rules):
 * they go with it when nothing they import is left behind, like the rest.
 */
export const KERNEL_TESTS = [
    'tests/core/integration/kernel-verbs-guide.test.ts', 'tests/core/integration/kernelGuideSnippets.testutil.ts',
    'tests/core/integration/kernel-testbed.test.ts', 'tests/core/integration/kernel-testbed-inspect.test.ts',
    'tests/core/integration/kernel-testbed-types.test.ts',
    'tests/core/integration/kernel-build-a-modeler.test.ts', 'tests/core/integration/kernel-paper-guide.test.ts',
    'tests/core/kernelRefusalsDoc.test.ts', 'tests/core/kernelPackage.guard.test.ts', 'tests/core/toleranceLiterals.test.ts',
];
const SUPPORT = new Set(SUPPORT_FILES);
/** The package names the kernel repo's vitest.config.ts resolves to its own entries. */
const ALIASES = new Map([
    ['@commonplace-technologies/kernel', 'packages/kernel/src/kernel/index.ts'],
    ['@commonplace-technologies/kernel/core', 'packages/kernel/src/kernel/core.ts'],
    ['@commonplace-technologies/kernel/step-support', 'packages/kernel/src/kernel/step-support.ts'],
    ['@commonplace-technologies/kernel-step', 'packages/kernel-step/src/index.ts'],
]);
const NODE = /^node:/;
// A specifier has no white space: `from' : 'into` in a test's title is not an import.
const TEST = /\.(test|testutil|bench)\.tsx?$/;

/** Every file under `dir`, repo-relative and posix. */
export const walk = (root, dir, out = []) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, e.name);
        if (e.isDirectory()) walk(root, abs, out);
        else out.push(relative(root, abs).split(sep).join('/'));
    }
    return out;
};

/**
 * The tests beside the members, split into those that can go and those
 * held back (`blocked`: test → the file or `package <name>` holding it).
 * @param {string} root the repository root
 */
export function classifyTests(root) {
    const member = (f) => isMember(f) || isStepMember(f);
    const sources = [...new Set([...memberFiles(root), ...memberFiles(root, config.stepPackage)])].sort();

    // The candidate tests: test files in a member directory, or beside a member file under its name.
    const dirs = [...config.memberDirs, ...config.stepPackage.memberDirs];
    const stems = new Set(sources.map((f) => f.replace(/\.tsx?$/, '')));
    const besides = new Set([...config.memberFiles, ...config.stepPackage.memberFiles].map((f) => dirname(f)));
    const candidates = new Set();
    // A test named after a file the package excludes tests that host file:
    // it stays with it and is not a kernel test held back.
    const excluded = new Set([...(config.excludedFiles ?? [])].map((f) => f.replace(/\.tsx?$/, '')));
    const host = [];
    for (const d of dirs) {
        if (!existsSync(join(root, d))) continue;
        for (const f of walk(root, join(root, d))) {
            if (!TEST.test(f)) continue;
            if (excluded.has(`${dirname(f)}/${f.split('/').pop().split('.')[0]}`)) host.push(f);
            else candidates.add(f);
        }
    }
    for (const f of KERNEL_TESTS) if (existsSync(join(root, f))) candidates.add(f);
    for (const d of besides) {
        if (!existsSync(join(root, d))) continue;
        for (const e of readdirSync(join(root, d))) {
            const f = `${d}/${e}`;
            // A test or test helper named after a source file (its name up to the first dot) goes with it.
            if (TEST.test(f) && stems.has(`${d}/${e.split('.')[0]}`)) candidates.add(f);
        }
    }

    /** What a test file imports: source files and packages. */
    const importsOf = (file) => {
        const out = { files: [], packages: [] };
        // The compiler's own pre-pass: real imports only, not text in a string or a comment.
        for (const { fileName: spec } of ts.preProcessFile(readFileSync(join(root, file), 'utf8'), true, true).importedFiles) {
            if (NODE.test(spec)) continue;
            if (ALIASES.has(spec)) { out.files.push(ALIASES.get(spec)); continue; }
            const t = resolveImport(root, file, spec);
            if (t.pkg !== undefined) out.packages.push(t.pkg);
            else out.files.push(t.file);
        }
        return out;
    };

    // Fixpoint: a test goes when nothing it imports is left behind.
    const imports = new Map([...candidates].map((f) => [f, importsOf(f)]));
    const blocked = new Map();
    let changed = true;
    while (changed) {
        changed = false;
        for (const [file, { files, packages }] of imports) {
            if (blocked.has(file)) continue;
            const pkg = packages.find((p) => !PACKAGES.has(p));
            const src = files.find((f) => !member(f) && !SUPPORT.has(f) && !f.startsWith('examples/kernel/') && (!candidates.has(f) || blocked.has(f)));
            const why = pkg ? `package ${pkg}` : src;
            if (why) { blocked.set(file, why); changed = true; }
        }
    }
    // A test that reads a host's planning documents (`docs/plans/`,
    // `docs/decisions/`) is held: the kernel's own docs do not carry them.
    for (const f of candidates) {
        if (blocked.has(f)) continue;
        const m = stripComments(readFileSync(join(root, f), 'utf8')).match(/['"`](docs\/(?:plans|decisions)\/[^'"`]+)['"`]/);
        if (m) blocked.set(f, m[1]);
    }
    const tests = [...candidates].filter((f) => !blocked.has(f)).sort();
    return { sources, candidates, tests, blocked, host: host.sort() };
}
