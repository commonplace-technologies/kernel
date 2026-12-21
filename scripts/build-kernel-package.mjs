#!/usr/bin/env node
// Builds the kernel package into dist-kernel/ (ADR-132; plan 132 step 4):
//
//   npm run build:kernel
//
//   dist-kernel/index.js, chunks/                    the library (config/vite.kernel.config.ts)
//   dist-kernel/step-support.js                      the kernel names the STEP package imports (plan 132 W5)
//   dist-kernel/types/                               declarations (config/tsconfig.kernel.build.json)
//   dist-kernel/package.json                         the manifest, written here
//   dist-kernel-<name>/                              each package beside the kernel (`PACKAGES_BESIDE`:
//                                                    step, ifc, fold, stl, dxf, civil): its library
//                                                    (config/vite.kernel-<name>.config.ts), declarations and manifest
//   dist-kernel-mcp/                                 the MCP server package
//
// The manifest is derived, never committed: versions and ranges come from
// the repo's package.json, the dependency list from the kernel package's
// own record (eslint-rules/kernel-package.json `packages`). `three` is an
// optional peer dependency (ADR-132 §4): only the `./three` adapter entry
// imports it; the rest are dependencies. It is `private`
// so nothing can publish it by accident: the publish workflow
// (.github/workflows/publish.yml) drops the flag from the built manifests
// and is the one place that publishes them.
//
// The kernel ships one file per source module (plan 132 W5), and its
// manifest's `"sideEffects"` lists only the files some module imports bare
// for what they register (scripts/kernel/effect-modules.mjs); the STEP
// package's says `false`. A consumer's bundler may drop any other file it
// reaches only for that file's effects, which our own build already did
// (config/vite.kernel.config.ts), so a consumer importing one function keeps that
// function's imports and the entry's registrations, not the kernel.
// `assertNoEffectOnlyImports` below fails the build when an output file
// imports another one bare and the manifest does not list it. `npm run
// test:kernel-package` runs a consumer bundled that way.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGES_BESIDE, isMember, isPackageMember } from '../eslint-rules/kernel-package.mjs';
import { effectModules } from './kernel/effect-modules.mjs';
import { deprecateDeclarations } from './kernel/deprecate-declarations.mjs';
import { rollupDeclarations } from './kernel/rollup-declarations.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'dist-kernel');
/** The working name; plan 132 step 8 settles it. */
export const KERNEL_PACKAGE_NAME = '@commonplace-technologies/kernel';
const PEERS = ['three'];

const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=8192' } });
const bin = (name) => join(ROOT, 'node_modules/.bin', name);

run(bin('vite'), ['build', '-c', 'config/vite.kernel.config.ts', '--logLevel', 'warn']);
run(bin('tsc'), ['-p', 'config/tsconfig.kernel.build.json']);

// Every name is experimental in 0.1 (decision 2026-11-13), whatever its
// tier in the host (ADR-065), so a declaration the package ships never
// says `@stability stable`.
const declarations = (dir) => readdirSync(dir).flatMap((n) => {
    const abs = join(dir, n);
    return statSync(abs).isDirectory() ? declarations(abs) : abs.endsWith('.d.ts') ? [abs] : [];
});
for (const abs of declarations(join(OUT, 'types'))) {
    const text = readFileSync(abs, 'utf8');
    const tiered = text.replace(/@stability stable\b/g, '@stability experimental (0.1)');
    if (tiered !== text) writeFileSync(abs, tiered);
}

// The points the kernel gives out are its own `Vector3`s at run time
// (packages/kernel/src/core/math/linear, ADR-132 §4); the host reads them as such through
// the `Vec3Out` alias, and a consumer of the package reads them as the
// structural `Vec3Like` a `Vector3` is (plan 132 W3, packages/kernel/src/core/math/Vec3Like.ts).
const vec3 = join(OUT, 'types/core/math/Vec3Like.d.ts');
const vec3Text = readFileSync(vec3, 'utf8');
const vec3Out = vec3Text.replace(/export type Vec3Out = Vector3;/, 'export type Vec3Out = Vec3Like;');
if (vec3Out === vec3Text) throw new Error('build-kernel-package: Vec3Like.d.ts no longer declares `export type Vec3Out = Vector3;`');
writeFileSync(vec3, vec3Out);
// A vertex's position is the kernel's to move (verbs and history own it); a
// consumer reads it, so the package declares it read-only.
const mesh = join(OUT, 'types/core/half-edge/HalfEdgeMesh.d.ts');
const meshText = readFileSync(mesh, 'utf8');
const meshOut = meshText.replace(/(export interface Vertex \{\n    (?:\/\*\*[^\n]*?\*\/ )?id: string;\n    (?:\/\*\*[^\n]*?\*\/ )?)position: Vec3Out;/, '$1readonly position: Vec3Out;');
if (meshOut === meshText) throw new Error('build-kernel-package: HalfEdgeMesh.d.ts no longer declares `Vertex.position: Vec3Out` where expected');
writeFileSync(mesh, meshOut);
// The names on their way out (scripts/kernel/deprecations.json), marked
// `@deprecated` with their replacements in the shipped declarations.
const deprecated = deprecateDeclarations(join(OUT, 'types'));
console.log(`build-kernel-package: ${deprecated.names} names and ${deprecated.members} mesh members marked deprecated`);
// One declaration file per entry, the declarations entries share in shared
// chunks (scripts/kernel/rollup-declarations.mjs). The entries are the
// manifest's below, `./step-support` included: the sibling packages' declarations import it.
const rolled = await rollupDeclarations(join(OUT, 'types'), ['index', 'core', 'step-support', 'math', 'fabrication', 'three']);
console.log(`build-kernel-package: declarations rolled up into ${rolled.entries} entry files and ${rolled.chunks} shared chunks`);

/**
 * Fail when a built file imports one of the package's own files only for
 * its effects and the manifest does not list that file in `sideEffects`
 * (`effects`, paths relative to `dir`): a consumer's bundler drops such an
 * import, and with it whatever the file registers.
 */
const assertNoEffectOnlyImports = (dir, effects = new Set()) => {
    const bare = walkFiles(dir).filter((f) => f.endsWith('.js')).flatMap((abs) =>
        [...readFileSync(abs, 'utf8').matchAll(/^import\s*(['"])(\.[^'"]+|@commonplace-technologies\/[^'"]+)\1/gm)]
            .filter((m) => !m[2].startsWith('.') || !effects.has(posix.normalize(posix.join(posix.dirname(relative(dir, abs).split(sep).join('/')), m[2]))))
            .map((m) => `${relative(ROOT, abs)} imports ${m[2]}`));
    if (bare.length > 0) {
        throw new Error(`build-kernel-package: files imported only for their effects, which a bundler drops under "sideEffects": false:\n  ${bare.join('\n  ')}`);
    }
};
const walkFiles = (dir) => readdirSync(dir).flatMap((n) => {
    const abs = join(dir, n);
    return statSync(abs).isDirectory() ? walkFiles(abs) : [abs];
});
// The built files the build kept for their effects (config/vite.kernel.config.ts,
// plan 132 W5): the manifest names them, so a consumer's bundler keeps them
// too wherever they are imported.
const effectFiles = new Set([...effectModules(ROOT)]
    .map((abs) => relative(join(ROOT, 'packages/kernel/src'), abs).split(sep).join('/').replace(/\.tsx?$/, '.js'))
    .filter((rel) => existsSync(join(OUT, rel))));
assertNoEffectOnlyImports(OUT, effectFiles);

const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const config = JSON.parse(readFileSync(join(ROOT, 'eslint-rules/kernel-package.json'), 'utf8'));
const { packages } = config;
const range = (name) => {
    const r = root.dependencies?.[name] ?? root.devDependencies?.[name];
    if (!r) throw new Error(`build-kernel-package: ${name} is in kernel-package.json but not in package.json`);
    return r;
};
const pick = (names) => Object.fromEntries(names.sort().map((n) => [n, range(n)]));
// The kernel's triangulation is pinned by its tests to earcut's output:
// earcut 3.2 triangulates differently and six of them fail, one leaving a
// STEP part's shell open (2026-11-30). A consumer
// installs whatever the range allows, so the range is one version.
if (!/^\d+\.\d+\.\d+$/.test(range('earcut'))) {
    throw new Error(`build-kernel-package: earcut is ${range('earcut')} in package.json; pin it to the version the kernel's tests pass on`);
}
const entry = (name) => ({ types: `./types/kernel/${name}.d.ts`, import: `./${name}.js` });

/**
 * The kernel's license (ADR-132: Apache-2.0, chosen 2026-11-12), not this
 * repo's own: a host's license may differ.
 */
export const KERNEL_LICENSE = 'Apache-2.0';
/**
 * The license text and the third-party notices each package ships: the
 * kernel repository's own files, at its root (a host that
 * mirrors the kernel keeps them under scripts/kernel/repo/).
 */
const SHIPPED_NOTICES = ['LICENSE', 'THIRD_PARTY_NOTICES.md'];
const noticeSource = (name) => {
    const at = [join(ROOT, 'scripts/kernel/repo', name), join(ROOT, name)].find((f) => existsSync(f));
    if (!at) throw new Error(`build-kernel-package: no ${name} (scripts/kernel/repo/${name} or ./${name})`);
    return at;
};
const copyNotices = (out) => { for (const name of SHIPPED_NOTICES) copyFileSync(noticeSource(name), join(out, name)); };

/**
 * What both manifests say about where the package comes from and what it
 * ships: the built files and declarations, the
 * license and notices, for Node 20 or later (`globalThis.crypto`). Both stay
 * `private` until the publish workflow drops the flag; `publishConfig` is what it
 * publishes with.
 */
const PUBLISHING = {
    repository: { type: 'git', url: 'git+https://github.com/commonplace-technologies/kernel.git' },
    engines: { node: '>=20' },
    files: ['**/*.js', 'types/**/*.d.ts', 'README.md', ...SHIPPED_NOTICES],
    publishConfig: { access: 'public', provenance: true },
};
const manifest = {
    name: KERNEL_PACKAGE_NAME,
    version: root.version,
    description: 'A modeling kernel for architecture based on paper surfaces: flat, ruled and developable faces that can be cut from sheet and laid flat exactly.',
    keywords: ['architecture', 'developable surfaces', 'ruled surfaces', 'paper surfaces', 'unfold', 'flat pattern', 'geometry kernel'],
    private: true,
    license: KERNEL_LICENSE,
    ...PUBLISHING,
    type: 'module',
    sideEffects: [...effectFiles].sort().map((rel) => `./${rel}`),
    exports: {
        // Every name is experimental in 0.1, so there is no second tier to
        // split off. `.` registers the lazily loaded lanes as it loads, so a
        // library user never waits; `./core` carries the same names without
        // registering them, for a host that loads each capability when it is
        // first needed (docs/kernel/LOADING.md).
        '.': entry('index'),
        './core': entry('core'),
        // For the STEP package only (plan 132 W5): the kernel names it
        // imports (packages/kernel/src/kernel/step-support.ts). Not a supported surface.
        './step-support': entry('step-support'),
        // The vector, matrix and box classes the kernel computes with.
        './math': entry('math'),
        // Cutting a face from a material: cut plans, woven and membrane
        // patterns, relief slits, and linear and sheet stock.
        './fabrication': entry('fabrication'),
        // The optional three.js adapter (ADR-132 §4): converters to three's
        // classes and tessellation geometry. The one entry that needs `three`.
        './three': entry('three'),
        // The starter material libraries, as JSON data (ADR-303): a host
        // reads one with `validateMaterialLibrary`. No kernel code imports them.
        './materials/*.json': './materials/*.json',
    },
    files: [...PUBLISHING.files, 'materials/*.json'],
    types: './types/kernel/index.d.ts',
    peerDependencies: pick(packages.filter((p) => PEERS.includes(p))),
    // Nothing but `./three` imports it, so an app without three.js installs none.
    peerDependenciesMeta: Object.fromEntries(packages.filter((p) => PEERS.includes(p)).sort().map((p) => [p, { optional: true }])),
    dependencies: pick(packages.filter((p) => !PEERS.includes(p))),
};
writeFileSync(join(OUT, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
for (const [path, target] of Object.entries(manifest.exports)) {
    if (typeof target === 'object' && !existsSync(join(OUT, target.types))) throw new Error(`build-kernel-package: ${path} names ${target.types}, which the declaration rollup did not write`);
}
copyFileSync(join(ROOT, 'packages/kernel/README.md'), join(OUT, 'README.md'));
mkdirSync(join(OUT, 'materials'), { recursive: true });
for (const name of readdirSync(join(ROOT, 'materials')).filter((n) => n.endsWith('.json')).sort()) {
    copyFileSync(join(ROOT, 'materials', name), join(OUT, 'materials', name));
}
copyNotices(OUT);
console.log(`build-kernel-package: ${KERNEL_PACKAGE_NAME}@${manifest.version} in dist-kernel/`);

// --- The packages beside the kernel ----------------------------------------
// The STEP, IFC, FOLD, STL, DXF and civil packages (PACKAGES_BESIDE,
// eslint-rules/kernel-package.mjs), built in that order and each the same
// way. None carries a second copy of the kernel: each imports it by name,
// from the kernel's `./step-support` entry (plan 132 W5, W6), which the
// library build keeps external (config/vite.kernel-beside.ts). The
// declarations tsc writes can still name a kernel file where it spells out
// an inferred type (`import("../core/…")`); those are pointed at the entry
// here. The import code the readers share (the Part 21
// parser, the STEP B-rep reader, the import builder and its checks) is kernel
// members, so it ships once, in the kernel package.
/** What each package's manifest says of it beyond its name; README.md comes from `packages/kernel-<name>/`. */
const BESIDE_MANIFESTS = {
    step: { description: 'STEP interop for @commonplace-technologies/kernel: place catalog parts in an architectural model, send parts to fabrication.' },
    ifc: { description: 'IFC import for @commonplace-technologies/kernel: bring a building model in as context.' },
    fold: {
        description: 'FOLD (.fold) import and export for @commonplace-technologies/kernel: crease patterns and fold sequences in and out.',
        keywords: ['origami', 'FOLD', 'crease pattern', 'paper surfaces'],
    },
    stl: {
        description: 'STL import and export for @commonplace-technologies/kernel: meshes read into solids with exact planes, cylinders, cones, spheres and tori fitted to their triangles, and bodies written as triangles.',
        keywords: ['STL', 'mesh', 'surface fitting', 'paper surfaces'],
    },
    dxf: {
        description: 'DXF import and export for @commonplace-technologies/kernel: flat patterns written with true arcs, ellipses and splines, and drawings read back.',
        keywords: ['DXF', 'laser cutting', 'flat pattern', 'paper surfaces'],
    },
    civil: {
        description: 'Civil design geometry for @commonplace-technologies/kernel: IFC 4.3 alignments (every horizontal kind, profile, cant) evaluated exactly, with stationing and the station and offset of a point.',
        keywords: ['IFC 4.3', 'alignment', 'clothoid', 'stationing', 'civil'],
    },
};
/** The npm name of the package beside the kernel called `name`; plan 132 step 8 settles the names. */
const besideName = (name) => `${KERNEL_PACKAGE_NAME}-${name}`;
export const STEP_PACKAGE_NAME = besideName('step');
export const STL_PACKAGE_NAME = besideName('stl');

const walk = walkFiles;
/** Removes the folders under `dir` that the kernel's declarations, removed above, left empty. */
const pruneEmptyDirs = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) pruneEmptyDirs(join(dir, e.name));
    if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
};
/** The source file a declaration under `types/` was emitted from, repo-relative (the build's rootDir is the repo). */
const sourceOf = (rel) => {
    const stem = rel.replace(/\.d\.ts$/, '');
    return [`${stem}.ts`, `${stem}.tsx`].find((f) => existsSync(join(ROOT, f))) ?? `${stem}.ts`;
};
const SPEC = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.[^'"\n]*)\2/g;

for (const { name, key } of PACKAGES_BESIDE) {
    const out = join(ROOT, `dist-kernel-${name}`);
    run(bin('vite'), ['build', '-c', `config/vite.kernel-${name}.config.ts`, '--logLevel', 'warn']);
    run(bin('tsc'), ['-p', `config/tsconfig.kernel-${name}.build.json`]);
    assertNoEffectOnlyImports(out);

    const own = (source) => isPackageMember(key, source);
    const types = join(out, 'types');
    for (const abs of walk(types)) {
        const rel = relative(types, abs).split(sep).join('/');
        if (!rel.endsWith('.d.ts')) continue;
        // tsc emits the kernel files the members import too: those ship in the kernel package.
        if (!own(sourceOf(rel))) { rmSync(abs); continue; }
        const text = readFileSync(abs, 'utf8').replace(SPEC, (whole, lead, quote, spec) => {
            const target = posix.normalize(posix.join(posix.dirname(rel), spec));
            const source = sourceOf(`${target}.d.ts`);
            if (!isMember(source) || own(source)) return whole;
            return `${lead}${quote}${KERNEL_PACKAGE_NAME}/step-support${quote}`;
        });
        writeFileSync(abs, text);
    }
    pruneEmptyDirs(types);
    // The package's own declarations, at the top of `types/` as its files are at the top of its `src/`.
    const ownTypes = join(types, 'packages', `kernel-${name}`, 'src');
    renameSync(ownTypes, join(out, 'types-own'));
    rmSync(types, { recursive: true, force: true });
    renameSync(join(out, 'types-own'), types);

    const { description, keywords } = BESIDE_MANIFESTS[name];
    const besideManifest = {
        name: besideName(name),
        version: root.version,
        description,
        ...(keywords ? { keywords } : {}),
        private: true,
        license: KERNEL_LICENSE,
        ...PUBLISHING,
        type: 'module',
        sideEffects: false,
        exports: { '.': { types: './types/index.d.ts', import: './index.js' } },
        types: './types/index.d.ts',
        // The exact kernel version, not a range: the package imports the kernel's `./step-support` names,
        // which are internal and may change in any release.
        peerDependencies: { [KERNEL_PACKAGE_NAME]: root.version, ...pick(config[key].packages.filter((p) => PEERS.includes(p))) },
        dependencies: pick(config[key].packages.filter((p) => !PEERS.includes(p))),
    };
    writeFileSync(join(out, 'package.json'), `${JSON.stringify(besideManifest, null, 2)}\n`);
    copyFileSync(join(ROOT, `packages/kernel-${name}/README.md`), join(out, 'README.md'));
    copyNotices(out);
    console.log(`build-kernel-package: ${besideManifest.name}@${besideManifest.version} in dist-kernel-${name}/`);
}

// --- The MCP server package ----------------------------------------------------
// A command an MCP host starts (Claude Code, Claude Desktop, …) so an agent
// can build a model with the kernel: packages/kernel-mcp/src/. One bundled file that
// imports the kernel, STEP and STL packages by name, at this exact version, so it
// runs on the kernel it was tested with and never carries a second copy.
const MCP_OUT = join(ROOT, 'dist-kernel-mcp');
/** The working name; plan 132 step 8 settles it. */
export const MCP_PACKAGE_NAME = '@commonplace-technologies/kernel-mcp';
export const MCP_COMMAND = 'commonplace-kernel-mcp';
rmSync(MCP_OUT, { recursive: true, force: true });
run(bin('esbuild'), [
    'packages/kernel-mcp/src/bin.ts',
    '--bundle',
    '--platform=node',
    '--format=esm',
    '--target=node20',
    `--outfile=${join(MCP_OUT, 'bin.js')}`,
    '--log-level=warning',
    `--external:${KERNEL_PACKAGE_NAME}`,
    `--external:${STEP_PACKAGE_NAME}`,
    `--external:${STL_PACKAGE_NAME}`,
    '--external:zod',
]);
// The library entry (packages/kernel-mcp/src/index.ts): the same server for a host
// that carries the messages itself, a browser worker among them. It
// imports no Node module, so it is built for any platform.
run(bin('esbuild'), [
    'packages/kernel-mcp/src/index.ts',
    '--bundle',
    '--platform=neutral',
    '--format=esm',
    '--target=es2022',
    `--outfile=${join(MCP_OUT, 'index.js')}`,
    '--log-level=warning',
    `--external:${KERNEL_PACKAGE_NAME}`,
    `--external:${STEP_PACKAGE_NAME}`,
    `--external:${STL_PACKAGE_NAME}`,
    '--external:zod',
]);
run(bin('tsc'), ['-p', 'config/tsconfig.kernel-mcp.build.json']);
{
    // tsc emits the kernel files the server imports too: those ship in the kernel package, which it imports by name.
    const types = join(MCP_OUT, 'types');
    const own = join(types, 'packages', 'kernel-mcp', 'src');
    for (const abs of walk(types)) if (!abs.startsWith(own + sep)) rmSync(abs);
    renameSync(own, join(MCP_OUT, 'types-mcp'));
    rmSync(types, { recursive: true, force: true });
    renameSync(join(MCP_OUT, 'types-mcp'), types);
    const leaked = walk(types).filter((f) => /from ['"]\.\.\//.test(readFileSync(f, 'utf8')));
    if (leaked.length > 0) throw new Error(`build-kernel-package: kernel-mcp declarations reach outside the package: ${leaked.join(', ')}`);
}
const mcpManifest = {
    name: MCP_PACKAGE_NAME,
    version: root.version,
    description: 'An MCP server for @commonplace-technologies/kernel: lets an AI agent build, check, view and export architectural models made of paper surfaces.',
    keywords: ['mcp', 'model context protocol', 'architecture', 'paper surfaces', 'developable surfaces', 'geometry kernel'],
    private: true,
    license: KERNEL_LICENSE,
    ...PUBLISHING,
    files: ['bin.js', 'index.js', 'types', 'README.md', ...SHIPPED_NOTICES],
    type: 'module',
    sideEffects: false,
    bin: { [MCP_COMMAND]: './bin.js' },
    exports: { '.': { types: './types/index.d.ts', import: './index.js' } },
    types: './types/index.d.ts',
    dependencies: {
        [KERNEL_PACKAGE_NAME]: root.version,
        [STEP_PACKAGE_NAME]: root.version,
        [STL_PACKAGE_NAME]: root.version,
        ...pick(['zod']),
    },
};
writeFileSync(join(MCP_OUT, 'package.json'), `${JSON.stringify(mcpManifest, null, 2)}\n`);
copyFileSync(join(ROOT, 'packages/kernel-mcp/README.md'), join(MCP_OUT, 'README.md'));
copyNotices(MCP_OUT);
console.log(`build-kernel-package: ${MCP_PACKAGE_NAME}@${mcpManifest.version} in dist-kernel-mcp/`);

// --- Relative imports in the declarations name their files ---------------------
// The sources import each other without extensions (`moduleResolution:
// "bundler"`), and tsc copies those specifiers into the .d.ts files as they
// are. A consumer whose tsconfig says `"moduleResolution": "nodenext"` (or
// node16), the setting TypeScript recommends for Node, refuses an
// extensionless relative import in an ES module and so sees none of the
// package's names (kernel issue https://github.com/commonplace-technologies/kernel/issues/657,
// found by scripts/kernel/clean-install.mjs). Each relative specifier is
// rewritten to the `.js` file, or the folder's `index.js`, whose declarations
// sit beside it; both module resolutions read that.
for (const dir of ['dist-kernel', ...PACKAGES_BESIDE.map(({ name }) => `dist-kernel-${name}`), 'dist-kernel-mcp']) {
    const types = join(ROOT, dir, 'types');
    let rewritten = 0;
    for (const abs of walk(types)) {
        if (!abs.endsWith('.d.ts')) continue;
        const text = readFileSync(abs, 'utf8');
        const out = text.replace(SPEC, (whole, lead, quote, spec) => {
            if (/\.(js|mjs|cjs|json)$/.test(spec)) return whole;
            const at = resolve(dirname(abs), spec);
            const target = existsSync(`${at}.d.ts`) ? `${spec}.js` : existsSync(join(at, 'index.d.ts')) ? `${spec.replace(/\/$/, '')}/index.js` : null;
            if (target === null) return whole;
            rewritten++;
            return `${lead}${quote}${target}${quote}`;
        });
        if (out !== text) writeFileSync(abs, out);
    }
    const bare = walk(types).filter((f) => f.endsWith('.d.ts')).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(SPEC)]
        .filter((m) => !/\.(js|mjs|cjs|json)$/.test(m[3])).map((m) => `${relative(ROOT, f)}: ${m[3]}`));
    if (bare.length > 0) throw new Error(`build-kernel-package: declarations import files that are not in ${dir}:\n  ${bare.slice(0, 20).join('\n  ')}`);
    console.log(`build-kernel-package: ${rewritten} relative imports in ${dir}/types name their .js files`);
}
