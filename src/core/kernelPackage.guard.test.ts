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
    config,
    hostGlobalsOf,
    leaksOf,
    memberFiles,
    scanHostGlobals,
    scanKernelPackage,
    scanFoldPackage,
    scanStlPackage,
    scanDxfPackage,
    scanCivilPackage,
    scanIfcPackage,
    scanStepPackage,
    stepKernelImports,
    threeNamesOf,
} from '../../eslint-rules/kernel-package.mjs';
import kernelBoundary from '../../eslint-rules/kernel-boundary.json';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** A path as the files under config/ write it (`../src/x`), read from the repo root (`src/x`). */
const fromConfigDir = (p: string) => p.replace(/^\.\.\//, '');

describe('kernel package', () => {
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

    it('the IFC package imports only itself, the STEP and kernel packages and its listed packages', () => {
        const ifc = config.ifcPackage;
        expect(scanIfcPackage(repoRoot)).toEqual([]);
        for (const p of [...ifc.memberDirs, ...ifc.memberFiles]) expect(existsSync(join(repoRoot, p)), p).toBe(true);
        // No file is in two packages.
        const own = memberFiles(repoRoot, ifc);
        expect(own.filter((f) => memberFiles(repoRoot).includes(f) || memberFiles(repoRoot, config.stepPackage).includes(f))).toEqual([]);
        // It takes nothing from three but the math value types.
        const allowed = new Set(kernelBoundary.valueTypes);
        const bad = own.flatMap((f) => threeNamesOf(readFileSync(join(repoRoot, f), 'utf-8')).filter((n) => !allowed.has(n)).map((n) => `${f}: ${n}`));
        expect(bad).toEqual([]);
        expect(ifc.packages).not.toContain('manifold-3d');
        const text = readFileSync(join(repoRoot, 'config/tsconfig.kernel-ifc.json'), 'utf-8').replace(/^\s*\/\/.*$/gm, '');
        expect((JSON.parse(text) as { include: string[] }).include.map(fromConfigDir)).toEqual([
            ...ifc.memberDirs.filter((d) => d !== 'src/kernel-ifc').map((d) => `${d}/**/*.ts`),
            ...ifc.memberFiles,
            'src/kernel-ifc/index.ts',
        ]);
    });

    it('the FOLD package imports only itself, the STEP and kernel packages and its listed packages', () => {
        const fold = config.foldPackage;
        expect(scanFoldPackage(repoRoot)).toEqual([]);
        for (const p of [...fold.memberDirs, ...fold.memberFiles]) expect(existsSync(join(repoRoot, p)), p).toBe(true);
        // No file is in two packages.
        const own = memberFiles(repoRoot, fold);
        expect(own.filter((f) => memberFiles(repoRoot).includes(f) || memberFiles(repoRoot, config.stepPackage).includes(f) || memberFiles(repoRoot, config.ifcPackage).includes(f))).toEqual([]);
        // It takes nothing from three but the math value types.
        const allowed = new Set(kernelBoundary.valueTypes);
        const bad = own.flatMap((f) => threeNamesOf(readFileSync(join(repoRoot, f), 'utf-8')).filter((n) => !allowed.has(n)).map((n) => `${f}: ${n}`));
        expect(bad).toEqual([]);
        expect(fold.packages).not.toContain('manifold-3d');
        const text = readFileSync(join(repoRoot, 'config/tsconfig.kernel-fold.json'), 'utf-8').replace(/^\s*\/\/.*$/gm, '');
        expect((JSON.parse(text) as { include: string[] }).include.map(fromConfigDir)).toEqual([
            ...fold.memberDirs.filter((d) => d !== 'src/kernel-fold').map((d) => `${d}/**/*.ts`),
            ...fold.memberFiles,
            'src/kernel-fold/index.ts',
        ]);
    });

    it('the STL package imports only itself, the STEP and kernel packages and its listed packages', () => {
        const stl = config.stlPackage;
        expect(scanStlPackage(repoRoot)).toEqual([]);
        for (const p of [...stl.memberDirs, ...stl.memberFiles]) expect(existsSync(join(repoRoot, p)), p).toBe(true);
        // No file is in two packages.
        const own = memberFiles(repoRoot, stl);
        expect(own.filter((f) => memberFiles(repoRoot).includes(f) || memberFiles(repoRoot, config.stepPackage).includes(f) || memberFiles(repoRoot, config.ifcPackage).includes(f) || memberFiles(repoRoot, config.foldPackage).includes(f))).toEqual([]);
        // It takes nothing from three but the math value types.
        const allowed = new Set(kernelBoundary.valueTypes);
        const bad = own.flatMap((f) => threeNamesOf(readFileSync(join(repoRoot, f), 'utf-8')).filter((n) => !allowed.has(n)).map((n) => `${f}: ${n}`));
        expect(bad).toEqual([]);
        expect(stl.packages).not.toContain('manifold-3d');
        const text = readFileSync(join(repoRoot, 'config/tsconfig.kernel-stl.json'), 'utf-8').replace(/^\s*\/\/.*$/gm, '');
        expect((JSON.parse(text) as { include: string[] }).include.map(fromConfigDir)).toEqual([
            ...stl.memberDirs.filter((d) => d !== 'src/kernel-stl').map((d) => `${d}/**/*.ts`),
            ...stl.memberFiles,
            'src/kernel-stl/index.ts',
        ]);
    });

    it('the DXF package imports only itself, the kernel package and its listed packages', () => {
        const dxf = config.dxfPackage;
        expect(scanDxfPackage(repoRoot)).toEqual([]);
        for (const p of [...dxf.memberDirs, ...dxf.memberFiles]) expect(existsSync(join(repoRoot, p)), p).toBe(true);
        // No file is in two packages.
        const own = memberFiles(repoRoot, dxf);
        const others = [config.stepPackage, config.ifcPackage, config.foldPackage, config.stlPackage];
        expect(own.filter((f) => memberFiles(repoRoot).includes(f) || others.some((o) => memberFiles(repoRoot, o).includes(f)))).toEqual([]);
        // It takes nothing from three but the math value types.
        const allowed = new Set(kernelBoundary.valueTypes);
        const bad = own.flatMap((f) => threeNamesOf(readFileSync(join(repoRoot, f), 'utf-8')).filter((n) => !allowed.has(n)).map((n) => `${f}: ${n}`));
        expect(bad).toEqual([]);
        expect(dxf.packages).not.toContain('manifold-3d');
        const text = readFileSync(join(repoRoot, 'config/tsconfig.kernel-dxf.json'), 'utf-8').replace(/^\s*\/\/.*$/gm, '');
        expect((JSON.parse(text) as { include: string[] }).include.map(fromConfigDir)).toEqual([
            ...dxf.memberDirs.filter((d) => d !== 'src/kernel-dxf').map((d) => `${d}/**/*.ts`),
            ...dxf.memberFiles,
            'src/kernel-dxf/index.ts',
        ]);
    });

    it('the civil package imports only itself and the kernel package', () => {
        const civil = config.civilPackage;
        expect(scanCivilPackage(repoRoot)).toEqual([]);
        for (const p of [...civil.memberDirs, ...civil.memberFiles]) expect(existsSync(join(repoRoot, p)), p).toBe(true);
        // No file is in two packages.
        const own = memberFiles(repoRoot, civil);
        const others = [config.stepPackage, config.ifcPackage, config.foldPackage, config.stlPackage, config.dxfPackage];
        expect(own.filter((f) => memberFiles(repoRoot).includes(f) || others.some((o) => memberFiles(repoRoot, o).includes(f)))).toEqual([]);
        // Its code lists no npm package: the alignment math needs none.
        expect(civil.packages).toEqual([]);
        const text = readFileSync(join(repoRoot, 'config/tsconfig.kernel-civil.json'), 'utf-8').replace(/^\s*\/\/.*$/gm, '');
        expect((JSON.parse(text) as { include: string[] }).include.map(fromConfigDir)).toEqual([
            ...civil.memberDirs.filter((d) => d !== 'src/kernel-civil').map((d) => `${d}/**/*.ts`),
            ...civil.memberFiles,
            'src/kernel-civil/index.ts',
        ]);
    });

    it('has an experimental entry, and its main entry is the lane-free twin plus the lanes', () => {
        // `npm run check:api` (scripts/kernel/check-api.mjs) checks that each
        // name the entries export carries the entry's tag, against the
        // recorded surface.
        const names = (file: string) => [...readFileSync(join(repoRoot, file), 'utf-8')
            .replace(/\/\/.*$/gm, '')
            .matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)]
            .flatMap(([, list]) => list.split(',').map((n) => n.trim()).filter(Boolean));
        expect(names('src/kernel/experimental.ts').length).toBeGreaterThan(0);
        // The entry is its lane-free twin after registering the lazily loaded
        // lanes (its first-paint rule) and holding every part statically
        // (src/kernel/allParts.ts); the twin is the
        // kernel sub-barrel and the experimental entry, and registers
        // nothing. The twin adds the loaders, which the main entry needs
        // none of.
        const text = (file: string) => readFileSync(join(repoRoot, file), 'utf-8').replace(/\/\/.*$/gm, '').replace(/\n+/g, '\n').trim();
        expect(text('src/kernel/index.ts')).toBe("import '../core/kernel';\nimport './allParts';\nexport * from '../api/kernel';\nexport * from './experimental';");
        expect(text('src/kernel/core.ts')).toBe("export * from '../api/kernel';\nexport * from './experimental';\nexport * from './loaders';");
        expect(text('src/kernel/experimental.ts')).not.toMatch(/^import\s*['"]/m);
    });

    it('the STEP package\'s entry exports readStep, and reaches the kernel through its members', () => {
        const names = (file: string) => [...readFileSync(join(repoRoot, file), 'utf-8')
            .replace(/\/\/.*$/gm, '')
            .matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)]
            .flatMap(([, list]) => list.split(',').map((n) => n.trim()).filter(Boolean));
        expect(names('src/kernel-step/index.ts')).toContain('readStep');
        // What the kernel build exposes to it as `internal/` entries: kernel members only, never its own files.
        const reached = stepKernelImports(repoRoot);
        expect(reached.length).toBeGreaterThan(0);
        expect(reached.filter((f) => !memberFiles(repoRoot).includes(f))).toEqual([]);
    });

    it('counts static, type-only, dynamic and re-export imports, not comments', () => {
        const file = 'src/core/half-edge/Example.ts';
        const leaks = (src: string) => leaksOf(repoRoot, file, src);
        // Host modules (which need not exist): each import of one is a leak.
        expect(leaks("import { HostScene } from '../scene/HostScene';")).toEqual([
            expect.stringMatching(/^src\/core\/half-edge\/Example\.ts -> src\/core\/scene\/HostScene/),
        ]);
        expect(leaks("import type { HostCommand } from '@/core/commands/HostCommand';")).toHaveLength(1);
        expect(leaks("const m = await import('../../config/hostProfile');")).toHaveLength(1);
        expect(leaks("export { hostStore } from '../../store/hostStore';")).toHaveLength(1);
        expect(leaks("import { create } from 'zustand';")).toEqual(['src/core/half-edge/Example.ts -> zustand']);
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
