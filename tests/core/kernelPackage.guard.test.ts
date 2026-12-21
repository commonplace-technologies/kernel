/**
 * The kernel package is closed (eslint-rules/kernel-package.mjs): the
 * files `kernel-package.json` names import only each other, the npm
 * packages it lists, and nothing from three outside its optional three.js
 * adapter (its math value types are its own, ADR-132 §4). That is
 * what lets the kernel be built and published on its own, ahead of the
 * host.
 *
 * Fails when:
 * - a member imports a source file that is not a member (move the import
 *   behind a registry, move the dependency into the kernel, or, when it
 *   is pure kernel code, add it to `memberFiles`);
 * - a member imports an npm package not in `packages`, or any `three`
 *   export outside `threeAdapter`;
 * - a member other than `hostEnvironment.ts` reads `process` or
 *   `localStorage`;
 * - the manifest names a file or directory that does not exist, or
 *   `config/tsconfig.kernel.json` (the standalone type check) is out of step.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    PACKAGES_BESIDE,
    config,
    hostGlobalsOf,
    leaksOf,
    memberFiles,
    scanHostGlobals,
    scanKernelPackage,
    scanPackage,
    scanStepPackage,
    threeNamesOf,
} from '../../eslint-rules/kernel-package.mjs';
import kernelBoundary from '../../eslint-rules/kernel-boundary.json';
import { kernelPathImports, stepKernelNames } from '../../scripts/kernel/step-support.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** A path as the files under config/ write it (`../src/x`), read from the repo root (`src/x`). */
const fromConfigDir = (p: string) => p.replace(/^\.\.\//, '');

describe('kernel package', () => {
    it('keeps every source in a package folder or tests/, none in a top-level src/', () => {
        // A branch made before the move adds its files under src/; scripts/kernel/workspace-move.mjs places them.
        expect(existsSync(join(repoRoot, 'src'))).toBe(false);
    });

    it('imports nothing outside itself but its listed packages', () => {
        expect(scanKernelPackage(repoRoot)).toEqual([]);
    });

    it('imports nothing from three outside its optional three.js adapter (ADR-132 §4)', () => {
        const adapter = new Set(config.threeAdapter.memberFiles);
        const bad = memberFiles(repoRoot).filter((f) => !adapter.has(f))
            .flatMap((f) => threeNamesOf(readFileSync(join(repoRoot, f), 'utf-8')).map((n) => `${f}: ${n}`));
        expect(bad).toEqual([]);
        for (const f of adapter) expect(memberFiles(repoRoot), f).toContain(f);
        // Its own value types are the boundary's: nothing about them is three's.
        expect(kernelBoundary.forbiddenPackages).toContain('three');
    });

    it('reads the host\'s globals only through hostEnvironment.ts', () => {
        expect(scanHostGlobals(repoRoot)).toEqual([]);
        expect(hostGlobalsOf("const v = process.env.X;")).toEqual(['process']);
        expect(hostGlobalsOf("if (typeof localStorage !== 'undefined') {}")).toEqual(['localStorage']);
        expect(hostGlobalsOf("// process.env.X\nconst s = 'localStorage';\nconst o = { process: 1 }; o.process;")).toEqual([]);
    });

    it('names only files and directories that exist', () => {
        for (const p of [...config.memberDirs, ...config.memberFiles]) {
            expect(existsSync(join(repoRoot, p)), p).toBe(true);
        }
        expect(new Set(config.memberFiles).size).toBe(config.memberFiles.length);
    });

    it('config/tsconfig.kernel.json type-checks exactly the members', () => {
        const text = readFileSync(join(repoRoot, 'config/tsconfig.kernel.json'), 'utf-8').replace(/^\s*\/\/.*$/gm, '');
        const tsconfig = JSON.parse(text) as { include: string[]; exclude: string[] };
        expect(tsconfig.include.map(fromConfigDir)).toEqual([
            ...config.memberDirs.map((d) => `${d}/**/*.ts`),
            ...config.memberFiles,
        ]);
        for (const f of config.excludedFiles ?? []) expect(tsconfig.exclude.map(fromConfigDir)).toContain(f);
    });

    it('ships no WebAssembly or native code: manifold-3d stays in the host', () => {
        expect(config.packages).not.toContain('manifold-3d');
        for (const f of config.excludedFiles ?? []) expect(existsSync(join(repoRoot, f)), f).toBe(true);
    });

    it('the STEP package imports only itself, the kernel package and its listed packages', () => {
        const step = config.stepPackage;
        expect(scanStepPackage(repoRoot)).toEqual([]);
        for (const p of [...step.memberDirs, ...step.memberFiles]) expect(existsSync(join(repoRoot, p)), p).toBe(true);
        expect(new Set(step.memberFiles).size).toBe(step.memberFiles.length);
        // No file is in both packages.
        expect(memberFiles(repoRoot, step).filter((f) => memberFiles(repoRoot).includes(f))).toEqual([]);
        expect(step.packages).not.toContain('three');
        const bad = memberFiles(repoRoot, step).flatMap((f) =>
            threeNamesOf(readFileSync(join(repoRoot, f), 'utf-8')).map((n) => `${f}: ${n}`));
        expect(bad).toEqual([]);
        const text = readFileSync(join(repoRoot, 'config/tsconfig.kernel-step.json'), 'utf-8').replace(/^\s*\/\/.*$/gm, '');
        expect((JSON.parse(text) as { include: string[] }).include.map(fromConfigDir)).toEqual([
            ...step.memberDirs.map((d) => `${d}/**/*.ts`),
            ...step.memberFiles,
        ]);
    });

    // Every package beside the kernel but STEP (checked above) is checked the same way.
    const readers = PACKAGES_BESIDE.filter((p) => p.name !== 'step');
    it.each(readers)('the $label package imports only itself, the kernel package and its listed packages', ({ name, key }) => {
        const group = config[key];
        expect(scanPackage(repoRoot, key)).toEqual([]);
        for (const p of [...group.memberDirs, ...group.memberFiles]) expect(existsSync(join(repoRoot, p)), p).toBe(true);
        // No file is in two packages.
        const own = memberFiles(repoRoot, group);
        const others = PACKAGES_BESIDE.filter((p) => p.key !== key).map((p) => config[p.key]);
        expect(own.filter((f) => memberFiles(repoRoot).includes(f) || others.some((o) => memberFiles(repoRoot, o).includes(f)))).toEqual([]);
        // It takes nothing from three but the math value types.
        const allowed = new Set(kernelBoundary.valueTypes);
        const bad = own.flatMap((f) => threeNamesOf(readFileSync(join(repoRoot, f), 'utf-8')).filter((n) => !allowed.has(n)).map((n) => `${f}: ${n}`));
        expect(bad).toEqual([]);
        expect(group.packages).not.toContain('manifold-3d');
        const text = readFileSync(join(repoRoot, `config/tsconfig.kernel-${name}.json`), 'utf-8').replace(/^\s*\/\/.*$/gm, '');
        expect((JSON.parse(text) as { include: string[] }).include.map(fromConfigDir)).toEqual([
            ...group.memberDirs.map((d) => `${d}/**/*.ts`),
            ...group.memberFiles,
        ]);
    });

    it('the civil package lists no npm package: the alignment math needs none', () => {
        expect(config.civilPackage.packages).toEqual([]);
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
