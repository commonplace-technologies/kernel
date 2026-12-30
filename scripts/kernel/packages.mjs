/**
 * The packages this repository publishes (ADR-132; plan 132 W8): one folder
 * each under `packages/`, its sources in `src/`, its committed manifest
 * `package.json`. A package is its folder: every source file under `src/`
 * that is not a test is a member, and nothing else is.
 *
 * A package is closed. A member that imports a source file outside its own
 * `src/`, or an npm package its manifest does not list among its
 * `dependencies` or `peerDependencies`, is a LEAK: the package would not
 * build on its own. There are none, and `tests/core/kernelPackage.guard.test.ts`
 * keeps it that way. The packages beside the kernel import it by name, through
 * its entries, so the kernel is one of their peer dependencies.
 * `node scripts/kernel/packages.mjs --report` prints the leaks, grouped by
 * target.
 *
 * Static, type-only, dynamic and re-export imports all count, because a
 * type-only import still needs the file to type-check the package. Tests are
 * not members; they may drive the packages through each other.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root: this file sits in scripts/kernel/. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The kernel package's npm name, which the packages beside it import it by. */
export const KERNEL_NAME = '@commonplace-technologies/kernel';

/**
 * One package: `name` is its folder's short name (`kernel`, `step`, …),
 * `dir` its folder, `src` its sources, `manifest` its package.json.
 * @param {string} name
 * @param {string} label
 */
function record(name, label) {
    const dir = name === 'kernel' ? 'packages/kernel' : `packages/kernel-${name}`;
    const manifest = JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8'));
    return Object.freeze({ name, label, dir, src: `${dir}/src`, npmName: manifest.name, manifest });
}

/** The kernel package. */
export const KERNEL = record('kernel', 'kernel');

/**
 * The packages released beside the kernel, in build order. Each is
 * `@commonplace-technologies/kernel-<name>`: its entry is
 * `packages/kernel-<name>/src/index.ts`, its build `dist-kernel-<name>/`
 * (config/vite.kernel-<name>.config.ts, config/tsconfig.kernel-<name>.build.json).
 * Their members import each other and the kernel's entries, never another
 * package's files: what two of them share is a kernel member, reached
 * through the kernel's `./step-support` entry, so no package carries a copy.
 */
export const PACKAGES_BESIDE = Object.freeze([
    record('step', 'STEP'),
    record('ifc', 'IFC'),
    record('fold', 'FOLD'),
    record('stl', 'STL'),
    record('dxf', 'DXF'),
    record('3dm', '3DM'),
    record('3mf', '3MF'),
    record('gltf', 'glTF'),
    record('obj', 'OBJ'),
    record('civil', 'civil'),
    record('cityjson', 'CityJSON'),
]);

/** The MCP server package, built last: it imports the kernel, STEP and STL packages by name. */
export const MCP = record('mcp', 'MCP');

/** Every package, in build order. */
export const PACKAGES = Object.freeze([KERNEL, ...PACKAGES_BESIDE, MCP]);

/**
 * The package beside the kernel called `name` (`step`, `ifc`, …).
 * @param {string} name
 */
export function besidePackage(name) {
    const found = PACKAGES_BESIDE.find((p) => p.name === name);
    if (!found) throw new Error(`packages: no package beside the kernel is called ${name}`);
    return found;
}

/**
 * The kernel's optional three.js adapter, its `./three` entry (ADR-132 §4):
 * the only members that import three. three is an optional peer dependency
 * of the kernel, needed only by a consumer that imports this entry.
 */
export const THREE_ADAPTER = Object.freeze(['packages/kernel/src/kernel/three.ts', 'packages/kernel/src/kernel/threeAdapter.ts']);

/**
 * The npm packages a package may import: its manifest's `dependencies` and
 * `peerDependencies`, sorted.
 * @param {{ manifest: { dependencies?: Record<string, string>, peerDependencies?: Record<string, string> } }} pkg
 */
export function dependenciesOf(pkg) {
    return [...new Set([...Object.keys(pkg.manifest.dependencies ?? {}), ...Object.keys(pkg.manifest.peerDependencies ?? {})])].sort();
}

/**
 * The packages' license (ADR-132: Apache-2.0, chosen 2026-11-12), not a
 * host's own: a host's license may differ.
 */
export const KERNEL_LICENSE = 'Apache-2.0';

/**
 * What the committed manifests get wrong, one line each; none, or the
 * build refuses to start. Every package carries the repository's version,
 * the kernel's license, and `private` until the publish workflow drops it.
 * It names the packages beside it at that exact version (the packages beside
 * the kernel import its `./step-support` names, which are internal and may
 * change in any release), and any other npm package at the range every
 * package names it by. The kernel's triangulation is pinned by its tests to
 * earcut's output: earcut 3.2 triangulates differently and six of them fail,
 * one leaving a STEP part's shell open (2026-11-30). A consumer installs
 * whatever the range allows, so earcut's range is one version.
 * @param {{ version: string, devDependencies?: Record<string, string> }} [repository] the root package.json
 */
export function manifestProblems(repository = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))) {
    const out = [];
    const workspace = new Set(PACKAGES.map((p) => p.npmName));
    const ranges = new Map();
    for (const pkg of PACKAGES) {
        const m = pkg.manifest;
        const at = `${pkg.dir}/package.json`;
        if (m.name !== (pkg.name === 'kernel' ? KERNEL_NAME : `${KERNEL_NAME}-${pkg.name}`)) out.push(`${at} is named ${m.name}`);
        if (m.version !== repository.version) out.push(`${at} is version ${m.version}, the repository ${repository.version} (npm run version:set -- ${repository.version})`);
        if (m.license !== KERNEL_LICENSE) out.push(`${at} is licensed ${m.license}, not ${KERNEL_LICENSE}`);
        if (m.private !== true) out.push(`${at} is not private: the publish workflow drops the flag`);
        for (const [name, range] of [...Object.entries(m.dependencies ?? {}), ...Object.entries(m.peerDependencies ?? {})]) {
            if (workspace.has(name)) {
                if (range !== repository.version) out.push(`${at} names ${name} at ${range}, not ${repository.version}`);
            } else if (ranges.has(name) && ranges.get(name).range !== range) {
                out.push(`${at} names ${name} at ${range}, ${ranges.get(name).at} at ${ranges.get(name).range}`);
            } else {
                ranges.set(name, { range, at });
            }
        }
    }
    // The repository builds and tests the packages with what they name, at the same range.
    for (const [name, { range, at }] of ranges) {
        const own = repository.devDependencies?.[name];
        if (own !== undefined && own !== range) out.push(`package.json names ${name} at ${own}, ${at} at ${range}`);
    }
    const earcut = ranges.get('earcut')?.range;
    if (!/^\d+\.\d+\.\d+$/.test(earcut ?? '')) out.push(`earcut is ${earcut} in the manifests; pin it to the version the kernel's tests pass on`);
    return out;
}

/** Test code is outside the package. */
const TEST_FILE = /(\.test|\.testutil|\.bench|\.spec|\.stories|\.guard\.test)\.tsx?$|(^|\/)(tests|test-harness|test-setup)\//;

/** Every module specifier: import/export ... from, side-effect import, import(). */
// A specifier has no white space: `from' : 'into` in a template string is not an import.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"\s]+)['"]/g;

/** Comments out of a source, so an import quoted in prose is not counted. */
export function stripComments(source) {
    return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** @param {string} file repo-relative posix path */
export function isSource(file) {
    return /\.tsx?$/.test(file) && !file.endsWith('.d.ts') && !TEST_FILE.test(file);
}

/**
 * Is `file` a member of `pkg`: a source under its `src/` that is not a test?
 * @param {{ src: string }} pkg
 * @param {string} file repo-relative posix path
 */
export function isPackageMember(pkg, file) {
    return file.startsWith(`${pkg.src}/`) && isSource(file);
}

/** Is `file` a member of the kernel package? @param {string} file repo-relative posix path */
export const isMember = (file) => isPackageMember(KERNEL, file);
/** Is `file` a member of the STEP package? @param {string} file repo-relative posix path */
export const isStepMember = (file) => isPackageMember(besidePackage('step'), file);
/** Is `file` a member of any package beside the kernel? @param {string} file repo-relative posix path */
export const isBesideMember = (file) => PACKAGES_BESIDE.some((p) => isPackageMember(p, file));

/**
 * The package whose folder holds `file`, if any.
 * @param {string} file repo-relative posix path
 */
export function packageOfFile(file) {
    return PACKAGES.find((p) => file.startsWith(`${p.dir}/`));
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
    if (bare.startsWith('@/')) base = `${KERNEL.src}/${bare.slice(2)}`;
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
export function leaksOf(repoRoot, file, source, world = { packages: dependenciesOf(KERNEL), isMember }) {
    const out = new Set();
    for (const m of stripComments(source).matchAll(SPECIFIER)) {
        const target = resolveImport(repoRoot, file, m[1]);
        if (target.pkg !== undefined) {
            if (!world.packages.includes(target.pkg)) out.add(`${file} -> ${target.pkg}`);
        } else if (!world.isMember(target.file) || !(isSource(target.file) || target.file.endsWith('/package.json'))) {
            out.add(`${file} -> ${target.file}`);
        }
    }
    return [...out];
}

/** Node's own modules, as `packageOf` names them. */
const NODE_MODULES = Object.freeze(['node:fs', 'node:path', 'node:readline', 'node:zlib', 'node:url', 'node:process', 'node:os', 'node:crypto']);

function walk(dir, root, out) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) walk(abs, root, out);
        else out.push(relative(root, abs).split(sep).join('/'));
    }
    return out;
}

/**
 * Every member file of `pkg`, sorted.
 * @param {string} repoRoot
 * @param {{ src: string }} [pkg] the kernel package by default
 */
export function memberFiles(repoRoot, pkg = KERNEL) {
    if (!existsSync(join(repoRoot, pkg.src))) return [];
    return walk(join(repoRoot, pkg.src), repoRoot, []).filter(isSource).sort();
}

/**
 * Every leak of `pkg`, sorted: an import of a file outside its `src/` (a
 * kernel file included: the kernel is imported by name) other than its own
 * manifest, or of an npm package its manifest does not list. Node's own
 * modules (`node:fs`) are open only to a package with a command (`bin`),
 * which runs under Node: the MCP server.
 * @param {string} repoRoot
 * @param {typeof KERNEL} [pkg] the kernel package by default
 */
export function scanPackage(repoRoot, pkg = KERNEL) {
    const node = pkg.manifest.bin === undefined ? [] : NODE_MODULES;
    const world = {
        packages: [...dependenciesOf(pkg), ...node],
        isMember: (f) => isPackageMember(pkg, f) || f === `${pkg.dir}/package.json`,
    };
    return memberFiles(repoRoot, pkg)
        .flatMap((f) => leaksOf(repoRoot, f, readFileSync(join(repoRoot, f), 'utf-8'), world))
        .sort();
}

/** @param {string} repoRoot */
export const scanKernelPackage = (repoRoot) => scanPackage(repoRoot, KERNEL);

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
export const HOST_ENVIRONMENT = 'packages/kernel/src/core/hostEnvironment.ts';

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
 * Every kernel member other than {@link HOST_ENVIRONMENT} that reads a host
 * global, and any member at all that touches `localStorage`, as `file: names`.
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
    const live = PACKAGES.flatMap((p) => scanPackage(ROOT, p).map((l) => `${p.label} package leak: ${l}`));
    for (const l of live) console.error(l);
    const hostReads = scanHostGlobals(ROOT);
    for (const h of hostReads) console.error(`host global outside hostEnvironment.ts: ${h}`);
    if (process.argv.includes('--report')) {
        const byTarget = new Map();
        for (const l of live) {
            const to = l.split(' -> ')[1];
            byTarget.set(to, (byTarget.get(to) ?? 0) + 1);
        }
        for (const [to, n] of [...byTarget].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(4)}  ${to}`);
    }
    const counts = PACKAGES.map((p) => `${memberFiles(ROOT, p).length} ${p.label}`).join(', ');
    console.log(`${live.length} leaks from the member files of ${PACKAGES.length} packages (${counts})`);
    process.exitCode = live.length + hostReads.length > 0 ? 1 : 0;
}
