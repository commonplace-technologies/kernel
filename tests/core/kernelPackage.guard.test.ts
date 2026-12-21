/**
 * Each package is closed (scripts/kernel/packages.mjs, plan 132 W8): the
 * member files under its `src/` import only each other, the npm packages
 * its committed manifest lists, and nothing from three outside the
 * kernel's optional three.js adapter (its math value types are its own,
 * ADR-132 §4). That is what lets each package be built and published on
 * its own.
 *
 * Fails when:
 * - a member imports a source file outside its package's `src/` (the
 *   packages beside the kernel import it by name, through its entries);
 * - a member imports an npm package its manifest does not list, or any
 *   `three` export outside the kernel's three.js adapter;
 * - a member other than `hostEnvironment.ts` reads `process` or
 *   `localStorage`;
 * - the manifests disagree with the repository's version or each other,
 *   or `packages/` holds a folder that is not a package;
 * - a package's TypeScript project (`packages/<name>/tsconfig.json`) is out of
 *   step with its folder, or references other than the packages its manifest names.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    KERNEL,
    PACKAGES,
    PACKAGES_BESIDE,
    THREE_ADAPTER,
    dependenciesOf,
    hostGlobalsOf,
    leaksOf,
    manifestProblems,
    memberFiles,
    scanHostGlobals,
    scanPackage,
    threeNamesOf,
} from '../../scripts/kernel/packages.mjs';
import kernelBoundary from '../../eslint-rules/kernel-boundary.json';
import { kernelPathImports, stepKernelNames } from '../../scripts/kernel/step-support.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** A package's tsconfig.json, its comments dropped. */
const tsconfigOf = (dir: string) => JSON.parse(readFileSync(join(repoRoot, dir, 'tsconfig.json'), 'utf-8').replace(/^\s*\/\/.*$/gm, '')) as {
    extends: string; compilerOptions: { rootDir: string }; include: string[]; references?: { path: string }[];
};

describe('the packages', () => {
    it('keeps every source in a package folder or tests/, none in a top-level src/', () => {
        expect(existsSync(join(repoRoot, 'src'))).toBe(false);
    });

    it('are the folders under packages/, each with its manifest, and the root\'s workspaces', () => {
        const folders = readdirSync(join(repoRoot, 'packages'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `packages/${e.name}`).sort();
        expect(folders).toEqual(PACKAGES.map((p) => p.dir).sort());
        const root = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf-8')) as { workspaces: string[]; dependencies?: object };
        expect(root.workspaces).toEqual(['packages/*']);
        // What the packages use, their manifests list; the root lists only what builds and tests them.
        expect(root.dependencies).toBeUndefined();
    });

    it('agree with the repository\'s version and each other', () => {
        expect(manifestProblems()).toEqual([]);
        expect(manifestProblems({ version: '9.9.9' })).toContain(`packages/kernel/package.json is version ${KERNEL.manifest.version}, the repository 9.9.9 (npm run version:set -- 9.9.9)`);
    });

    it.each(PACKAGES)('the $label package imports only itself and what its manifest lists', (pkg) => {
        expect(memberFiles(repoRoot, pkg).length).toBeGreaterThan(0);
        expect(scanPackage(repoRoot, pkg)).toEqual([]);
        // Nothing ships WebAssembly or native code: manifold-3d stays with a host.
        expect(dependenciesOf(pkg)).not.toContain('manifold-3d');
    });

    it('fails a package whose manifest drops a dependency it imports', () => {
        const { earcut: _, ...rest } = KERNEL.manifest.dependencies ?? {};
        const without = { ...KERNEL, manifest: { ...KERNEL.manifest, dependencies: rest } };
        expect(scanPackage(repoRoot, without).filter((l) => l.endsWith(' -> earcut')).length).toBeGreaterThan(0);
    });

    it('the kernel imports nothing from three outside its optional three.js adapter (ADR-132 §4)', () => {
        const adapter = new Set(THREE_ADAPTER);
        const bad = memberFiles(repoRoot).filter((f) => !adapter.has(f))
            .flatMap((f) => threeNamesOf(readFileSync(join(repoRoot, f), 'utf-8')).map((n) => `${f}: ${n}`));
        expect(bad).toEqual([]);
        for (const f of adapter) expect(memberFiles(repoRoot), f).toContain(f);
        // Its own value types are the boundary's: nothing about them is three's.
        expect(kernelBoundary.forbiddenPackages).toContain('three');
        expect(KERNEL.manifest.peerDependenciesMeta?.three?.optional).toBe(true);
    });

    it.each(PACKAGES_BESIDE)('the $label package takes nothing from three but the math value types', (pkg) => {
        const allowed = new Set(kernelBoundary.valueTypes);
        const bad = memberFiles(repoRoot, pkg).flatMap((f) => threeNamesOf(readFileSync(join(repoRoot, f), 'utf-8'))
            .filter((n) => pkg.name === 'step' || !allowed.has(n)).map((n) => `${f}: ${n}`));
        expect(bad).toEqual([]);
        expect(dependenciesOf(pkg)).not.toContain('three');
    });

    it('the kernel reads the host\'s globals only through hostEnvironment.ts', () => {
        expect(scanHostGlobals(repoRoot)).toEqual([]);
        expect(hostGlobalsOf("const v = process.env.X;")).toEqual(['process']);
        expect(hostGlobalsOf("if (typeof localStorage !== 'undefined') {}")).toEqual(['localStorage']);
        expect(hostGlobalsOf("// process.env.X\nconst s = 'localStorage';\nconst o = { process: 1 }; o.process;")).toEqual([]);
    });

    it.each(PACKAGES)('the $label package type-checks as a project of its own, referencing the packages it depends on', (pkg) => {
        const tsconfig = tsconfigOf(pkg.dir);
        expect(tsconfig.extends).toBe('../../config/tsconfig.package.json');
        expect(tsconfig.compilerOptions.rootDir).toBe('src');
        expect(tsconfig.include[0]).toBe('src/**/*.ts');
        const workspace = new Map(PACKAGES.map((p) => [p.npmName, p.dir]));
        const expected = dependenciesOf(pkg).filter((d) => workspace.has(d)).map((d) => `../${workspace.get(d)!.split('/')[1]}`).sort();
        expect((tsconfig.references ?? []).map((r) => r.path).sort()).toEqual(expected);
        const solution = JSON.parse(readFileSync(join(repoRoot, 'config/tsconfig.packages.json'), 'utf-8').replace(/^\s*\/\/.*$/gm, '')) as { references: { path: string }[] };
        expect(solution.references.map((r) => r.path)).toContain(`../${pkg.dir}`);
    });

    it('the civil package needs nothing but the kernel: the alignment math is its own', () => {
        expect(dependenciesOf(PACKAGES_BESIDE.find((p) => p.name === 'civil')!)).toEqual([KERNEL.npmName]);
    });

    it('has an experimental entry, and its main entry is the lane-free twin plus the lanes', () => {
        // `npm run check:api` (scripts/kernel/check-api.mjs) checks that each
        // name the entries export carries the entry's tag, against the
        // recorded surface.
        const names = (file: string) => [...readFileSync(join(repoRoot, file), 'utf-8')
            .replace(/\/\/.*$/gm, '')
            .matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)]
            .flatMap(([, list]) => list.split(',').map((n) => n.trim()).filter(Boolean));
        expect(names('packages/kernel/src/kernel/experimental.ts').length).toBeGreaterThan(0);
        // The entry is its lane-free twin after registering the lazily loaded
        // lanes (its first-paint rule) and holding every part statically
        // (packages/kernel/src/kernel/allParts.ts); the twin is the
        // kernel sub-barrel and the experimental entry, and registers
        // nothing. The twin adds the loaders, which the main entry needs
        // none of.
        const text = (file: string) => readFileSync(join(repoRoot, file), 'utf-8').replace(/\/\/.*$/gm, '').replace(/\n+/g, '\n').trim();
        expect(text('packages/kernel/src/kernel/index.ts')).toBe("import '../core/kernel';\nimport './allParts';\nexport * from '../api/kernel';\nexport * from './experimental';");
        expect(text('packages/kernel/src/kernel/core.ts')).toBe("export * from '../api/kernel';\nexport * from './experimental';\nexport * from './loaders';");
        expect(text('packages/kernel/src/kernel/experimental.ts')).not.toMatch(/^import\s*['"]/m);
    });

    it('the STEP package\'s entry exports readStep, and reaches the kernel by name', () => {
        const names = (file: string) => [...readFileSync(join(repoRoot, file), 'utf-8')
            .replace(/\/\/.*$/gm, '')
            .matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)]
            .flatMap(([, list]) => list.split(',').map((n) => n.trim()).filter(Boolean));
        expect(names('packages/kernel-step/src/index.ts')).toContain('readStep');
        // The kernel files its `./step-support` entry takes names from: kernel members only, never a package's own files.
        const reached = [...stepKernelNames(repoRoot).keys()];
        expect(reached.length).toBeGreaterThan(0);
        expect(reached.filter((f) => !memberFiles(repoRoot).includes(f))).toEqual([]);
        // No package beside the kernel imports a kernel file by its path (plan 132 W6).
        expect(kernelPathImports(repoRoot)).toEqual([]);
    });

    it('counts static, type-only, dynamic and re-export imports, not comments', () => {
        const file = 'packages/kernel/src/core/half-edge/Example.ts';
        const leaks = (src: string) => leaksOf(repoRoot, file, src);
        // Host modules (which need not exist): each import of one is a leak.
        expect(leaks("import { HostScene } from '../scene/HostScene';")).toEqual([
            expect.stringMatching(/^packages\/kernel\/src\/core\/half-edge\/Example\.ts -> packages\/kernel\/src\/core\/scene\/HostScene/),
        ]);
        expect(leaks("import type { HostCommand } from '@/core/commands/HostCommand';")).toHaveLength(1);
        expect(leaks("const m = await import('../../config/hostProfile');")).toHaveLength(1);
        expect(leaks("export { hostStore } from '../../store/hostStore';")).toHaveLength(1);
        expect(leaks("import { create } from 'zustand';")).toEqual(['packages/kernel/src/core/half-edge/Example.ts -> zustand']);
        expect(leaks("import { HalfEdgeMesh } from './HalfEdgeMesh';")).toEqual([]);
        expect(leaks("import { Vector3 } from 'three';")).toEqual([]);
        expect(leaks("// see import { x } from '../scene/HostScene'\n/* from '../store/x' */")).toEqual([]);
    });

    it('reads every name imported from three', () => {
        expect(threeNamesOf("import { Vector3, type Matrix4 as M } from 'three';")).toEqual(['Vector3', 'Matrix4']);
        expect(threeNamesOf("import * as THREE from 'three';")).toEqual(['*']);
        expect(threeNamesOf("import { Mesh } from 'three';")).toEqual(['Mesh']);
    });
});
