#!/usr/bin/env node
// Builds the kernel package into dist-kernel/ (ADR-132; plan 132 step 4):
//
//   npm run build:kernel
//
//   dist-kernel/index.js, chunks/                    the library (config/vite.kernel.config.ts)
//   dist-kernel/step-support.js                      the kernel names the STEP package imports (plan 132 W5)
//   dist-kernel/types/                               declarations (config/tsconfig.kernel.build.json)
//   dist-kernel/package.json                         the manifest, written here
//   dist-kernel-ifc/                                 the IFC package: its library (config/vite.kernel-ifc.config.ts),
//                                                    declarations and manifest
//   dist-kernel-fold/                                the FOLD package: its library (config/vite.kernel-fold.config.ts),
//                                                    declarations and manifest
//   dist-kernel-stl/                                 the STL package: its library (config/vite.kernel-stl.config.ts),
//                                                    declarations and manifest
//   dist-kernel-dxf/                                 the DXF package: its library (config/vite.kernel-dxf.config.ts),
//                                                    declarations and manifest
//   dist-kernel-civil/                               the civil package: its library (config/vite.kernel-civil.config.ts),
//                                                    declarations and manifest
//   dist-kernel-step/                                the STEP package (plan 132 step 6b): its library
//                                                    (config/vite.kernel-step.config.ts), declarations and manifest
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
import { isCivilMember, isDxfMember, isFoldMember, isIfcMember, isMember, isStepMember, isStlMember } from '../eslint-rules/kernel-package.mjs';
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
// (src/core/math/linear, ADR-132 §4); the host reads them as such through
// the `Vec3Out` alias, and a consumer of the package reads them as the
// structural `Vec3Like` a `Vector3` is (plan 132 W3, src/core/math/Vec3Like.ts).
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
    .map((abs) => relative(join(ROOT, 'src'), abs).split(sep).join('/').replace(/\.tsx?$/, '.js'))
    .filter((rel) => existsSync(join(OUT, rel))));
assertNoEffectOnlyImports(OUT, effectFiles);

const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const { packages, stepPackage, ifcPackage, foldPackage, stlPackage, dxfPackage, civilPackage } = JSON.parse(readFileSync(join(ROOT, 'eslint-rules/kernel-package.json'), 'utf8'));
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
        // imports (src/kernel/step-support.ts). Not a supported surface.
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
        // reads one with `readMaterialLibrary`. No kernel code imports them.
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
copyFileSync(join(ROOT, 'src/kernel/README.md'), join(OUT, 'README.md'));
mkdirSync(join(OUT, 'materials'), { recursive: true });
for (const name of readdirSync(join(ROOT, 'materials')).filter((n) => n.endsWith('.json')).sort()) {
    copyFileSync(join(ROOT, 'materials', name), join(OUT, 'materials', name));
}
copyNotices(OUT);
console.log(`build-kernel-package: ${KERNEL_PACKAGE_NAME}@${manifest.version} in dist-kernel/`);

// --- The STEP package (plan 132 step 6b) --------------------------------------
// It imports the kernel package, never a second copy of the kernel: the
// library build sends an import of a kernel member to the kernel's
// `./step-support` entry (plan 132 W5), and the declarations are pointed the
// same way here.
const STEP_OUT = join(ROOT, 'dist-kernel-step');
/** The working name; plan 132 step 8 settles it. */
export const STEP_PACKAGE_NAME = '@commonplace-technologies/kernel-step';

run(bin('vite'), ['build', '-c', 'config/vite.kernel-step.config.ts', '--logLevel', 'warn']);
run(bin('tsc'), ['-p', 'config/tsconfig.kernel-step.build.json']);

assertNoEffectOnlyImports(STEP_OUT);
const walk = walkFiles;
/** The source file a declaration under `types/` was emitted from, repo-relative. */
const sourceOf = (rel) => {
    const stem = `src/${rel.replace(/\.d\.ts$/, '')}`;
    return [`${stem}.ts`, `${stem}.tsx`].find((f) => existsSync(join(ROOT, f))) ?? `${stem}.ts`;
};
const TYPES = join(STEP_OUT, 'types');
const SPEC = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.[^'"\n]*)\2/g;
for (const abs of walk(TYPES)) {
    const rel = relative(TYPES, abs).split(sep).join('/');
    if (!rel.endsWith('.d.ts')) continue;
    // tsc emits the kernel files the STEP members import too: those ship in the kernel package.
    if (!isStepMember(sourceOf(rel))) { rmSync(abs); continue; }
    const text = readFileSync(abs, 'utf8').replace(SPEC, (whole, lead, quote, spec) => {
        const target = posix.normalize(posix.join(posix.dirname(rel), spec));
        const source = sourceOf(`${target}.d.ts`);
        if (!isMember(source) || isStepMember(source)) return whole;
        return `${lead}${quote}${KERNEL_PACKAGE_NAME}/step-support${quote}`;
    });
    writeFileSync(abs, text);
}

const stepManifest = {
    name: STEP_PACKAGE_NAME,
    version: root.version,
    description: 'STEP interop for @commonplace-technologies/kernel: place catalog parts in an architectural model, send parts to fabrication.',
    private: true,
    license: KERNEL_LICENSE,
    ...PUBLISHING,
    type: 'module',
    sideEffects: false,
    exports: { '.': { types: './types/kernel-step/index.d.ts', import: './index.js' } },
    types: './types/kernel-step/index.d.ts',
    // The exact kernel version, not a range: the STEP package imports the kernel's `./step-support` names,
    // which are internal and may change in any release.
    peerDependencies: { [KERNEL_PACKAGE_NAME]: root.version, ...pick(stepPackage.packages.filter((p) => PEERS.includes(p))) },
    dependencies: pick(stepPackage.packages.filter((p) => !PEERS.includes(p))),
};
writeFileSync(join(STEP_OUT, 'package.json'), `${JSON.stringify(stepManifest, null, 2)}\n`);
copyFileSync(join(ROOT, 'src/kernel-step/README.md'), join(STEP_OUT, 'README.md'));
copyNotices(STEP_OUT);
console.log(`build-kernel-package: ${STEP_PACKAGE_NAME}@${stepManifest.version} in dist-kernel-step/`);

// --- The IFC package -----------------------------------------------------------
// Built as the STEP package is: an import of a kernel member goes to the
// kernel's `./step-support` entry. The STEP members it uses (the Part 21
// parser, the import builder and its checks) are bundled into it, so it does
// not depend on the STEP package; their declarations ship with it.
const IFC_OUT = join(ROOT, 'dist-kernel-ifc');
/** The working name, beside the STEP package's. */
export const IFC_PACKAGE_NAME = '@commonplace-technologies/kernel-ifc';

run(bin('vite'), ['build', '-c', 'config/vite.kernel-ifc.config.ts', '--logLevel', 'warn']);
run(bin('tsc'), ['-p', 'config/tsconfig.kernel-ifc.build.json']);

assertNoEffectOnlyImports(IFC_OUT);
const IFC_TYPES = join(IFC_OUT, 'types');
for (const abs of walk(IFC_TYPES)) {
    const rel = relative(IFC_TYPES, abs).split(sep).join('/');
    if (!rel.endsWith('.d.ts')) continue;
    const own = (source) => isIfcMember(source) || isStepMember(source);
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

const ifcManifest = {
    name: IFC_PACKAGE_NAME,
    version: root.version,
    description: 'IFC import for @commonplace-technologies/kernel: bring a building model in as context.',
    private: true,
    license: KERNEL_LICENSE,
    ...PUBLISHING,
    type: 'module',
    sideEffects: false,
    exports: { '.': { types: './types/kernel-ifc/index.d.ts', import: './index.js' } },
    types: './types/kernel-ifc/index.d.ts',
    // The exact kernel version, not a range: the IFC package imports the kernel's `./step-support` names,
    // which are internal and may change in any release.
    peerDependencies: { [KERNEL_PACKAGE_NAME]: root.version, ...pick(ifcPackage.packages.filter((p) => PEERS.includes(p))) },
    dependencies: pick(ifcPackage.packages.filter((p) => !PEERS.includes(p))),
};
writeFileSync(join(IFC_OUT, 'package.json'), `${JSON.stringify(ifcManifest, null, 2)}\n`);
copyFileSync(join(ROOT, 'src/kernel-ifc/README.md'), join(IFC_OUT, 'README.md'));
copyNotices(IFC_OUT);
console.log(`build-kernel-package: ${IFC_PACKAGE_NAME}@${ifcManifest.version} in dist-kernel-ifc/`);

// --- The FOLD package ----------------------------------------------------------
// Built as the IFC package is: an import of a kernel member goes to the
// kernel's `./step-support` entry, and the STEP members it uses (the import
// builder and its checks) are bundled into it with their declarations.
const FOLD_OUT = join(ROOT, 'dist-kernel-fold');
/** The working name, beside the STEP and IFC packages'. */
export const FOLD_PACKAGE_NAME = '@commonplace-technologies/kernel-fold';

run(bin('vite'), ['build', '-c', 'config/vite.kernel-fold.config.ts', '--logLevel', 'warn']);
run(bin('tsc'), ['-p', 'config/tsconfig.kernel-fold.build.json']);

assertNoEffectOnlyImports(FOLD_OUT);
const FOLD_TYPES = join(FOLD_OUT, 'types');
for (const abs of walk(FOLD_TYPES)) {
    const rel = relative(FOLD_TYPES, abs).split(sep).join('/');
    if (!rel.endsWith('.d.ts')) continue;
    const own = (source) => isFoldMember(source) || isStepMember(source);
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

const foldManifest = {
    name: FOLD_PACKAGE_NAME,
    version: root.version,
    description: 'FOLD (.fold) import and export for @commonplace-technologies/kernel: crease patterns and fold sequences in and out.',
    keywords: ['origami', 'FOLD', 'crease pattern', 'paper surfaces'],
    private: true,
    license: KERNEL_LICENSE,
    ...PUBLISHING,
    type: 'module',
    sideEffects: false,
    exports: { '.': { types: './types/kernel-fold/index.d.ts', import: './index.js' } },
    types: './types/kernel-fold/index.d.ts',
    // The exact kernel version, not a range: the FOLD package imports the kernel's `./step-support` names,
    // which are internal and may change in any release.
    peerDependencies: { [KERNEL_PACKAGE_NAME]: root.version, ...pick(foldPackage.packages.filter((p) => PEERS.includes(p))) },
    dependencies: pick(foldPackage.packages.filter((p) => !PEERS.includes(p))),
};
writeFileSync(join(FOLD_OUT, 'package.json'), `${JSON.stringify(foldManifest, null, 2)}\n`);
copyFileSync(join(ROOT, 'src/kernel-fold/README.md'), join(FOLD_OUT, 'README.md'));
copyNotices(FOLD_OUT);
console.log(`build-kernel-package: ${FOLD_PACKAGE_NAME}@${foldManifest.version} in dist-kernel-fold/`);

// --- The STL package -----------------------------------------------------------
// Built as the IFC package is: an import of a kernel member goes to the
// kernel's `./step-support` entry, and the STEP members it uses (the STEP
// reader, the import builder and its checks) are bundled into it with their
// declarations.
const STL_OUT = join(ROOT, 'dist-kernel-stl');
/** The working name, beside the STEP and IFC packages'. */
export const STL_PACKAGE_NAME = '@commonplace-technologies/kernel-stl';

run(bin('vite'), ['build', '-c', 'config/vite.kernel-stl.config.ts', '--logLevel', 'warn']);
run(bin('tsc'), ['-p', 'config/tsconfig.kernel-stl.build.json']);

assertNoEffectOnlyImports(STL_OUT);
const STL_TYPES = join(STL_OUT, 'types');
for (const abs of walk(STL_TYPES)) {
    const rel = relative(STL_TYPES, abs).split(sep).join('/');
    if (!rel.endsWith('.d.ts')) continue;
    const own = (source) => isStlMember(source) || isStepMember(source);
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

const stlManifest = {
    name: STL_PACKAGE_NAME,
    version: root.version,
    description: 'STL import and export for @commonplace-technologies/kernel: meshes read into solids with exact planes, cylinders, cones, spheres and tori fitted to their triangles, and bodies written as triangles.',
    keywords: ['STL', 'mesh', 'surface fitting', 'paper surfaces'],
    private: true,
    license: KERNEL_LICENSE,
    ...PUBLISHING,
    type: 'module',
    sideEffects: false,
    exports: { '.': { types: './types/kernel-stl/index.d.ts', import: './index.js' } },
    types: './types/kernel-stl/index.d.ts',
    // The exact kernel version, not a range: the STL package imports the kernel's `./step-support` names,
    // which are internal and may change in any release.
    peerDependencies: { [KERNEL_PACKAGE_NAME]: root.version, ...pick(stlPackage.packages.filter((p) => PEERS.includes(p))) },
    dependencies: pick(stlPackage.packages.filter((p) => !PEERS.includes(p))),
};
writeFileSync(join(STL_OUT, 'package.json'), `${JSON.stringify(stlManifest, null, 2)}\n`);
copyFileSync(join(ROOT, 'src/kernel-stl/README.md'), join(STL_OUT, 'README.md'));
copyNotices(STL_OUT);
console.log(`build-kernel-package: ${STL_PACKAGE_NAME}@${stlManifest.version} in dist-kernel-stl/`);

// --- The DXF package -----------------------------------------------------------
// An import of a kernel member goes to the kernel's `./step-support` entry;
// it bundles no STEP member.
const DXF_OUT = join(ROOT, 'dist-kernel-dxf');
/** The working name, beside the other packages'. */
export const DXF_PACKAGE_NAME = '@commonplace-technologies/kernel-dxf';

run(bin('vite'), ['build', '-c', 'config/vite.kernel-dxf.config.ts', '--logLevel', 'warn']);
run(bin('tsc'), ['-p', 'config/tsconfig.kernel-dxf.build.json']);

assertNoEffectOnlyImports(DXF_OUT);
const DXF_TYPES = join(DXF_OUT, 'types');
for (const abs of walk(DXF_TYPES)) {
    const rel = relative(DXF_TYPES, abs).split(sep).join('/');
    if (!rel.endsWith('.d.ts')) continue;
    // tsc emits the kernel files the members import too: those ship in the kernel package.
    if (!isDxfMember(sourceOf(rel))) { rmSync(abs); continue; }
    const text = readFileSync(abs, 'utf8').replace(SPEC, (whole, lead, quote, spec) => {
        const target = posix.normalize(posix.join(posix.dirname(rel), spec));
        const source = sourceOf(`${target}.d.ts`);
        if (!isMember(source) || isDxfMember(source)) return whole;
        return `${lead}${quote}${KERNEL_PACKAGE_NAME}/step-support${quote}`;
    });
    writeFileSync(abs, text);
}

const dxfManifest = {
    name: DXF_PACKAGE_NAME,
    version: root.version,
    description: 'DXF import and export for @commonplace-technologies/kernel: flat patterns written with true arcs, ellipses and splines, and drawings read back.',
    keywords: ['DXF', 'laser cutting', 'flat pattern', 'paper surfaces'],
    private: true,
    license: KERNEL_LICENSE,
    ...PUBLISHING,
    type: 'module',
    sideEffects: false,
    exports: { '.': { types: './types/kernel-dxf/index.d.ts', import: './index.js' } },
    types: './types/kernel-dxf/index.d.ts',
    // The exact kernel version, not a range: the DXF package imports the kernel's `./step-support` names,
    // which are internal and may change in any release.
    peerDependencies: { [KERNEL_PACKAGE_NAME]: root.version, ...pick(dxfPackage.packages.filter((p) => PEERS.includes(p))) },
    dependencies: pick(dxfPackage.packages.filter((p) => !PEERS.includes(p))),
};
writeFileSync(join(DXF_OUT, 'package.json'), `${JSON.stringify(dxfManifest, null, 2)}\n`);
copyFileSync(join(ROOT, 'src/kernel-dxf/README.md'), join(DXF_OUT, 'README.md'));
copyNotices(DXF_OUT);
console.log(`build-kernel-package: ${DXF_PACKAGE_NAME}@${dxfManifest.version} in dist-kernel-dxf/`);

// --- The civil package -----------------------------------------------------------
// An import of a kernel member goes to the kernel's `./step-support` entry;
// its code is kernel members, so it bundles only its entry.
const CIVIL_OUT = join(ROOT, 'dist-kernel-civil');
/** The working name, beside the other packages'. */
export const CIVIL_PACKAGE_NAME = '@commonplace-technologies/kernel-civil';

run(bin('vite'), ['build', '-c', 'config/vite.kernel-civil.config.ts', '--logLevel', 'warn']);
run(bin('tsc'), ['-p', 'config/tsconfig.kernel-civil.build.json']);

assertNoEffectOnlyImports(CIVIL_OUT);
const CIVIL_TYPES = join(CIVIL_OUT, 'types');
for (const abs of walk(CIVIL_TYPES)) {
    const rel = relative(CIVIL_TYPES, abs).split(sep).join('/');
    if (!rel.endsWith('.d.ts')) continue;
    // tsc emits the kernel files the members import too: those ship in the kernel package.
    if (!isCivilMember(sourceOf(rel))) { rmSync(abs); continue; }
    const text = readFileSync(abs, 'utf8').replace(SPEC, (whole, lead, quote, spec) => {
        const target = posix.normalize(posix.join(posix.dirname(rel), spec));
        const source = sourceOf(`${target}.d.ts`);
        if (!isMember(source) || isCivilMember(source)) return whole;
        return `${lead}${quote}${KERNEL_PACKAGE_NAME}/step-support${quote}`;
    });
    writeFileSync(abs, text);
}

const civilManifest = {
    name: CIVIL_PACKAGE_NAME,
    version: root.version,
    description: 'Civil design geometry for @commonplace-technologies/kernel: IFC 4.3 alignments (every horizontal kind, profile, cant) evaluated exactly, with stationing and the station and offset of a point.',
    keywords: ['IFC 4.3', 'alignment', 'clothoid', 'stationing', 'civil'],
    private: true,
    license: KERNEL_LICENSE,
    ...PUBLISHING,
    type: 'module',
    sideEffects: false,
    exports: { '.': { types: './types/kernel-civil/index.d.ts', import: './index.js' } },
    types: './types/kernel-civil/index.d.ts',
    // The exact kernel version, not a range: the DXF package imports the kernel's `./step-support` names,
    // which are internal and may change in any release.
    peerDependencies: { [KERNEL_PACKAGE_NAME]: root.version, ...pick(civilPackage.packages.filter((p) => PEERS.includes(p))) },
    dependencies: pick(civilPackage.packages.filter((p) => !PEERS.includes(p))),
};
writeFileSync(join(CIVIL_OUT, 'package.json'), `${JSON.stringify(civilManifest, null, 2)}\n`);
copyFileSync(join(ROOT, 'src/kernel-civil/README.md'), join(CIVIL_OUT, 'README.md'));
copyNotices(CIVIL_OUT);
console.log(`build-kernel-package: ${CIVIL_PACKAGE_NAME}@${civilManifest.version} in dist-kernel-civil/`);

// --- The MCP server package ----------------------------------------------------
// A command an MCP host starts (Claude Code, Claude Desktop, …) so an agent
// can build a model with the kernel: src/kernel-mcp/. One bundled file that
// imports the kernel and STEP packages by name, at this exact version, so it
// runs on the kernel it was tested with and never carries a second copy.
const MCP_OUT = join(ROOT, 'dist-kernel-mcp');
/** The working name; plan 132 step 8 settles it. */
export const MCP_PACKAGE_NAME = '@commonplace-technologies/kernel-mcp';
export const MCP_COMMAND = 'commonplace-kernel-mcp';
rmSync(MCP_OUT, { recursive: true, force: true });
run(bin('esbuild'), [
    'src/kernel-mcp/bin.ts',
    '--bundle',
    '--platform=node',
    '--format=esm',
    '--target=node20',
    `--outfile=${join(MCP_OUT, 'bin.js')}`,
    '--log-level=warning',
    `--external:${KERNEL_PACKAGE_NAME}`,
    `--external:${STEP_PACKAGE_NAME}`,
    '--external:zod',
]);
// The library entry (src/kernel-mcp/index.ts): the same server for a host
// that carries the messages itself, a browser worker among them. It
// imports no Node module, so it is built for any platform.
run(bin('esbuild'), [
    'src/kernel-mcp/index.ts',
    '--bundle',
    '--platform=neutral',
    '--format=esm',
    '--target=es2022',
    `--outfile=${join(MCP_OUT, 'index.js')}`,
    '--log-level=warning',
    `--external:${KERNEL_PACKAGE_NAME}`,
    `--external:${STEP_PACKAGE_NAME}`,
    '--external:zod',
]);
run(bin('tsc'), ['-p', 'config/tsconfig.kernel-mcp.build.json']);
{
    // tsc emits the kernel files the server imports too: those ship in the kernel package, which it imports by name.
    const types = join(MCP_OUT, 'types');
    const own = join(types, 'src', 'kernel-mcp');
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
        ...pick(['zod']),
    },
};
writeFileSync(join(MCP_OUT, 'package.json'), `${JSON.stringify(mcpManifest, null, 2)}\n`);
copyFileSync(join(ROOT, 'src/kernel-mcp/README.md'), join(MCP_OUT, 'README.md'));
copyNotices(MCP_OUT);
console.log(`build-kernel-package: ${MCP_PACKAGE_NAME}@${mcpManifest.version} in dist-kernel-mcp/`);
