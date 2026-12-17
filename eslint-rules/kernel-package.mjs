/**
 * The kernel package's import closure (ADR-132, kernel-first release; plan
 *  132).
 *
 * The kernel is published on its own. Its
 * files stay where they are; `kernel-package.json` names them
 * (`memberDirs`, `memberFiles`, less `excludedFiles`) and the npm packages they may use
 * (`packages`). A member that imports a non-member source file, or a
 * package not in that list, is a LEAK: the package would not build
 * without the app. There are none, and
 * `src/core/kernelPackage.guard.test.ts` keeps it that way.
 * `node eslint-rules/kernel-package.mjs --report` prints the leaks a
 * proposed membership would have, grouped by target.
 *
 * Unlike the ADR-037 lint (`kernel-boundary.json`), which forbids named
 * app directories, this is closed-world: anything not a member is outside.
 * Static, type-only, dynamic and re-export imports all count, because a
 * type-only import still needs the file to type-check the package. Tests
 * are not members; they may drive the kernel through the app.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG_URL = new URL('./kernel-package.json', import.meta.url);

/** @type {{ memberDirs: string[], memberFiles: string[], excludedFiles?: string[], packages: string[], stepPackage: { memberDirs: string[], memberFiles: string[], packages: string[] }, threeAdapter: { memberFiles: string[] }, ifcPackage: { memberDirs: string[], memberFiles: string[], packages: string[] }, foldPackage: { memberDirs: string[], memberFiles: string[], packages: string[] }, stlPackage: { memberDirs: string[], memberFiles: string[], packages: string[] }, dxfPackage: { memberDirs: string[], memberFiles: string[], packages: string[] }, civilPackage: { memberDirs: string[], memberFiles: string[], packages: string[] } }} */
export const config = JSON.parse(readFileSync(CONFIG_URL, 'utf-8'));

/** Test code is outside the package. */
const TEST_FILE = /(\.test|\.testutil|\.bench|\.spec|\.stories|\.guard\.test)\.tsx?$|(^|\/)(tests|test-harness|test-setup)\//;

/** Every module specifier: import/export ... from, side-effect import, import(). */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"\n]+)['"]/g;

/** Comments out of a source, so an import quoted in prose is not counted. */
export function stripComments(source) {
    return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** @param {string} file repo-relative posix path */
export function isSource(file) {
    return /\.tsx?$/.test(file) && !file.endsWith('.d.ts') && !TEST_FILE.test(file);
}

/** @param {string} file repo-relative posix path */
export function isMember(file) {
    if ((config.excludedFiles ?? []).includes(file)) return false;
    return config.memberFiles.includes(file) || config.memberDirs.some((d) => file.startsWith(`${d}/`));
}

/**
 * Is `file` a member of the STEP package (plan 132 step 6)? Its members
 * may import each other and the kernel package's members.
 * @param {string} file repo-relative posix path
 */
export function isStepMember(file) {
    const step = config.stepPackage;
    return step.memberFiles.includes(file) || step.memberDirs.some((d) => file.startsWith(`${d}/`));
}

/**
 * Is `file` a member of the IFC package? Its members may import each
 * other and the kernel package's members, never the STEP package's: the
 * import code they share with it is kernel members, so no package carries
 * a copy.
 * @param {string} file repo-relative posix path
 */
export function isIfcMember(file) {
    const ifc = config.ifcPackage;
    return ifc.memberFiles.includes(file) || ifc.memberDirs.some((d) => file.startsWith(`${d}/`));
}

/**
 * Is `file` a member of the FOLD package? Its members may import each
 * other and the kernel package's members, never the STEP package's: the
 * import code they share with it is kernel members, so no package carries
 * a copy.
 * @param {string} file repo-relative posix path
 */
export function isFoldMember(file) {
    const fold = config.foldPackage;
    return fold.memberFiles.includes(file) || fold.memberDirs.some((d) => file.startsWith(`${d}/`));
}

/**
 * Is `file` a member of the STL package? Its members may import each
 * other and the kernel package's members, never the STEP package's: the
 * import code they share with it is kernel members, so no package carries
 * a copy.
 * @param {string} file repo-relative posix path
 */
export function isStlMember(file) {
    const stl = config.stlPackage;
    return stl.memberFiles.includes(file) || stl.memberDirs.some((d) => file.startsWith(`${d}/`));
}

/**
 * Is `file` a member of the DXF package? Its members may import each
 * other and the kernel package's members.
 * @param {string} file repo-relative posix path
 */
export function isDxfMember(file) {
    const dxf = config.dxfPackage;
    return dxf.memberFiles.includes(file) || dxf.memberDirs.some((d) => file.startsWith(`${d}/`));
}

/**
 * Is `file` a member of the civil package? Its members may import each
 * other and the kernel package's members.
 * @param {string} file repo-relative posix path
 */
export function isCivilMember(file) {
    const civil = config.civilPackage;
    return civil.memberFiles.includes(file) || civil.memberDirs.some((d) => file.startsWith(`${d}/`));
}

/** The npm package a bare specifier names (`three/examples/x` → `three`, `@a/b/c` → `@a/b`). */
export function packageOf(spec) {
    const parts = spec.split('/');
    return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * What a specifier names: `{ file }` for a source module (repo-relative,
 * resolved to its file when it exists), `{ pkg }` for an npm package.
 * @param {string} repoRoot
 * @param {string} from repo-relative posix path of the importing file
 * @param {string} spec
 */
export function resolveImport(repoRoot, from, spec) {
    const bare = spec.replace(/\?.*$/, '');
    let base;
    if (bare.startsWith('@/')) base = `src/${bare.slice(2)}`;
    else if (bare.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(from), bare));
    else return { pkg: packageOf(bare) };
    const stem = base.replace(/\.(m?js|tsx?)$/, '');
    for (const c of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`]) {
        const abs = join(repoRoot, c);
        if (existsSync(abs) && statSync(abs).isFile()) return { file: c };
    }
    return { file: base };
}

/**
 * The leaks of one member file, as `from -> to` lines.
 * @param {string} repoRoot
 * @param {string} file repo-relative posix path
 * @param {string} source
 * @param {{ packages: string[], isMember: (file: string) => boolean }} [world] what the file may import; the kernel package's by default
 */
export function leaksOf(repoRoot, file, source, world = { packages: config.packages, isMember }) {
    const out = new Set();
    for (const m of stripComments(source).matchAll(SPECIFIER)) {
        const target = resolveImport(repoRoot, file, m[1]);
        if (target.pkg !== undefined) {
            if (!world.packages.includes(target.pkg)) out.add(`${file} -> ${target.pkg}`);
        } else if (!world.isMember(target.file) || !isSource(target.file)) {
            out.add(`${file} -> ${target.file}`);
        }
    }
    return [...out];
}

function walk(dir, root, out) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) walk(abs, root, out);
        else out.push(relative(root, abs).split(sep).join('/'));
    }
    return out;
}

/**
 * Every non-test member file, sorted.
 * @param {string} repoRoot
 * @param {{ memberDirs: string[], memberFiles: string[], excludedFiles?: string[] }} [group] the kernel package by default
 */
export function memberFiles(repoRoot, group = config) {
    const files = new Set(group.memberFiles.filter((f) => existsSync(join(repoRoot, f))));
    for (const d of group.memberDirs) {
        if (existsSync(join(repoRoot, d))) for (const f of walk(join(repoRoot, d), repoRoot, [])) files.add(f);
    }
    const excluded = new Set(group.excludedFiles ?? []);
    return [...files].filter((f) => isSource(f) && !excluded.has(f)).sort();
}

/**
 * Every leak of the package, sorted.
 * @param {string} repoRoot
 */
export function scanKernelPackage(repoRoot) {
    return memberFiles(repoRoot)
        .flatMap((f) => leaksOf(repoRoot, f, readFileSync(join(repoRoot, f), 'utf-8')))
        .sort();
}

/**
 * Every leak of the STEP package, sorted: an import of a file that is in
 * neither package, or of an npm package it does not list.
 * @param {string} repoRoot
 */
export function scanStepPackage(repoRoot) {
    const world = { packages: config.stepPackage.packages, isMember: (f) => isStepMember(f) || isMember(f) };
    return memberFiles(repoRoot, config.stepPackage)
        .flatMap((f) => leaksOf(repoRoot, f, readFileSync(join(repoRoot, f), 'utf-8'), world))
        .sort();
}

/**
 * Every leak of the IFC package, sorted: an import of a file that is in
 * neither it nor the kernel package, or of an npm package it does not list.
 * @param {string} repoRoot
 */
export function scanIfcPackage(repoRoot) {
    const world = { packages: config.ifcPackage.packages, isMember: (f) => isIfcMember(f) || isMember(f) };
    return memberFiles(repoRoot, config.ifcPackage)
        .flatMap((f) => leaksOf(repoRoot, f, readFileSync(join(repoRoot, f), 'utf-8'), world))
        .sort();
}

/**
 * Every leak of the FOLD package, sorted: an import of a file that is in
 * neither it nor the kernel package, or of an npm package it does not list.
 * @param {string} repoRoot
 */
export function scanFoldPackage(repoRoot) {
    const world = { packages: config.foldPackage.packages, isMember: (f) => isFoldMember(f) || isMember(f) };
    return memberFiles(repoRoot, config.foldPackage)
        .flatMap((f) => leaksOf(repoRoot, f, readFileSync(join(repoRoot, f), 'utf-8'), world))
        .sort();
}

/**
 * Every leak of the STL package, sorted: an import of a file that is in
 * neither it nor the kernel package, or of an npm package it does not list.
 * @param {string} repoRoot
 */
export function scanStlPackage(repoRoot) {
    const world = { packages: config.stlPackage.packages, isMember: (f) => isStlMember(f) || isMember(f) };
    return memberFiles(repoRoot, config.stlPackage)
        .flatMap((f) => leaksOf(repoRoot, f, readFileSync(join(repoRoot, f), 'utf-8'), world))
        .sort();
}

/**
 * Every leak of the DXF package, sorted: an import of a file that is in
 * neither it nor the kernel package, or of an npm package it does not list.
 * @param {string} repoRoot
 */
export function scanDxfPackage(repoRoot) {
    const world = { packages: config.dxfPackage.packages, isMember: (f) => isDxfMember(f) || isMember(f) };
    return memberFiles(repoRoot, config.dxfPackage)
        .flatMap((f) => leaksOf(repoRoot, f, readFileSync(join(repoRoot, f), 'utf-8'), world))
        .sort();
}

/**
 * Every leak of the civil package, sorted: an import of a file that is in
 * neither it nor the kernel package, or of an npm package it does not list.
 * @param {string} repoRoot
 */
export function scanCivilPackage(repoRoot) {
    const world = { packages: config.civilPackage.packages, isMember: (f) => isCivilMember(f) || isMember(f) };
    return memberFiles(repoRoot, config.civilPackage)
        .flatMap((f) => leaksOf(repoRoot, f, readFileSync(join(repoRoot, f), 'utf-8'), world))
        .sort();
}

/**
 * The kernel member files the STEP package's members import, sorted: what
 * the kernel package must expose to it as `internal/` entries, so the STEP
 * package uses the one kernel a consumer has installed (plan 132 step 6b).
 * @param {string} repoRoot
 */
export function stepKernelImports(repoRoot) {
    const out = new Set();
    for (const file of memberFiles(repoRoot, config.stepPackage)) {
        for (const m of stripComments(readFileSync(join(repoRoot, file), 'utf-8')).matchAll(SPECIFIER)) {
            const target = resolveImport(repoRoot, file, m[1]);
            if (target.file !== undefined && isMember(target.file) && !isStepMember(target.file)) out.add(target.file);
        }
    }
    return [...out].sort();
}

/**
 * The `internal/` entry name of a kernel member: its path under `src/`, no extension.
 * @param {string} file repo-relative posix path
 */
export function internalEntryOf(file) {
    return `internal/${file.replace(/^src\//, '').replace(/\.tsx?$/, '')}`;
}

/** `import { a, type b as c } from 'three'` and `export { … } from 'three'`. */
const THREE_NAMED = /\b(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]three['"]/g;
/** `import * as T from 'three'`, `import T from 'three'`, `export * from 'three'`. */
const THREE_WHOLE = /\b(?:import\s+(?:type\s+)?(?:\*\s+as\s+\w+|\w+)|export\s+\*(?:\s+as\s+\w+)?)\s+from\s*['"]three['"]/;

/**
 * The names one source imports from `three`, with `*` for a namespace,
 * default or star import.
 * @param {string} source
 */
export function threeNamesOf(source) {
    const code = stripComments(source);
    const names = new Set();
    for (const m of code.matchAll(THREE_NAMED)) {
        for (const part of m[1].split(',')) {
            const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
            if (name) names.add(name);
        }
    }
    if (THREE_WHOLE.test(code)) names.add('*');
    return [...names];
}

/** The one member that reads the host's globals. */
export const HOST_ENVIRONMENT = 'src/core/hostEnvironment.ts';

/** A reference to `process` or `localStorage` in code (not in a property name or a string). */
const HOST_GLOBAL = /(?<![\w$.'"`])(process|localStorage)\b(?!\s*:)/g;

/** A source without its comments and string contents. @param {string} source */
function codeOf(source) {
    return stripComments(source).replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
}

/**
 * The host globals one source reads.
 * @param {string} source
 */
export function hostGlobalsOf(source) {
    const code = codeOf(source);
    return [...new Set([...code.matchAll(HOST_GLOBAL)].map((m) => m[1]))];
}

/**
 * Every member other than {@link HOST_ENVIRONMENT} that reads a host global,
 * and any member at all that touches `localStorage`, as `file: names`.
 * @param {string} repoRoot
 */
export function scanHostGlobals(repoRoot) {
    return memberFiles(repoRoot)
        .map((f) => {
            const source = readFileSync(join(repoRoot, f), 'utf-8');
            const names = f === HOST_ENVIRONMENT ? [] : hostGlobalsOf(source);
            // No member touches browser storage, hostEnvironment.ts included: a host registers its settings.
            if (!names.includes('localStorage') && /\blocalStorage\b/.test(codeOf(source))) names.push('localStorage');
            return [f, names];
        })
        .filter(([, names]) => names.length > 0)
        .map(([f, names]) => `${f}: ${names.join(', ')}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
    const stepLeaks = scanStepPackage(repoRoot);
    const live = [...scanKernelPackage(repoRoot), ...stepLeaks];
    for (const l of live) console.error(`${stepLeaks.includes(l) ? 'STEP' : 'kernel'} package leak: ${l}`);
    const hostReads = scanHostGlobals(repoRoot);
    for (const h of hostReads) console.error(`host global outside hostEnvironment.ts: ${h}`);
    if (process.argv.includes('--report')) {
        const byTarget = new Map();
        for (const l of live) {
            const to = l.split(' -> ')[1];
            byTarget.set(to, (byTarget.get(to) ?? 0) + 1);
        }
        for (const [to, n] of [...byTarget].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(4)}  ${to}`);
    }
    console.log(`${live.length} leaks from ${memberFiles(repoRoot).length} kernel and ${memberFiles(repoRoot, config.stepPackage).length} STEP member files`);
    process.exitCode = live.length + hostReads.length > 0 ? 1 : 0;
}
