/**
 * The lazily loaded parts' registry (`kernelPart.ts`): one
 * load however many callers, a failed load retried, a part a test
 * unregistered loaded again, and `loadKernelParts` loading parts that
 * other parts' loads declare, or naming the ones that never register.
 *
 * Plus the guard: every `import()` in a kernel package member sits in a
 * file that declares a part, so `loadKernel()` cannot miss a new one.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { memberFiles, stripComments } from '../../../../eslint-rules/kernel-package.mjs';
import { kernelPart, kernelPartNames, loadKernelParts, unloadedKernelParts } from './kernelPart';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

describe('kernelPart', () => {
    it('loads once for overlapping callers and says when it has loaded', async () => {
        let calls = 0;
        const part = kernelPart('test:once', async () => ++calls);
        expect(part.partName).toBe('test:once');
        expect(part.loaded()).toBe(false);
        expect(unloadedKernelParts()).toContain('test:once');
        const [a, b] = await Promise.all([part(), part()]);
        expect([a, b, calls]).toEqual([1, 1, 1]);
        expect(part.loaded()).toBe(true);
        expect(await part()).toBe(1);
        expect(unloadedKernelParts()).not.toContain('test:once');
    });

    it('forgets a failed load, so the next call loads again', async () => {
        let calls = 0;
        const part = kernelPart('test:retry', async () => {
            calls++;
            if (calls === 1) throw new Error('fetch failed');
            return 'ok';
        });
        await expect(part()).rejects.toThrow('fetch failed');
        expect(part.loaded()).toBe(false);
        expect(await part()).toBe('ok');
        expect(calls).toBe(2);
    });

    it('loads again once its registration has been cleared', async () => {
        let registered = false;
        let calls = 0;
        const part = kernelPart('test:reset', async () => { calls++; registered = true; }, () => registered);
        await part();
        registered = false;
        expect(part.loaded()).toBe(false);
        await part();
        expect([registered, calls]).toEqual([true, 2]);
    });

    it('loadKernelParts loads the parts a load declares, and names a part that never registers', async () => {
        let inner = false;
        kernelPart('test:outer', async () => {
            kernelPart('test:inner', async () => { inner = true; });
        });
        await loadKernelParts();
        expect(inner).toBe(true);
        expect(kernelPartNames()).toEqual(expect.arrayContaining(['test:outer', 'test:inner']));
        expect(unloadedKernelParts()).toEqual([]);

        kernelPart('test:never', async () => undefined, () => false);
        await expect(loadKernelParts()).rejects.toThrow('Kernel parts loaded but not registered: test:never');
        kernelPart('test:never', async () => undefined); // leave the registry loadable for other files
        await loadKernelParts();
    });
});

/**
 * Members with an `import()` that is not a part of their own, and why.
 */
const NOT_A_PART: Record<string, string> = {
    // The worker's module, imported in-thread only where there is no Worker,
    // and awaited by the one async call that needs it.
    'packages/kernel/src/core/bsp/ExactBooleanWorkerBridge.ts': 'in-thread fallback for the worker, awaited where used',
    // The import itself; `railSweepLoader.ts` is the part that loads it.
    'packages/kernel/src/core/scene/railSweepImport.ts': 'imported through the rail-sweep part',
};

/**
 * Whether `file` loads a module at run time: an `import('…')` that is not
 * a type (`typeof import('…')`, `import('…').TypeName`).
 */
function hasDynamicImport(file: string): boolean {
    const code = stripComments(readFileSync(join(repoRoot, file), 'utf-8')).replace(/typeof\s+import\(/g, '');
    return /\bimport\(\s*['"][^'"]+['"]\s*\)(?!\.[A-Z])/.test(code);
}

describe('every lazy load in the kernel package is a declared part', () => {
    it('no member has an import() outside a file that declares a part', () => {
        const bad = memberFiles(repoRoot).filter((f) =>
            hasDynamicImport(f) && !readFileSync(join(repoRoot, f), 'utf-8').includes('kernelPart(') && !(f in NOT_A_PART));
        expect(bad).toEqual([]);
    });

    it('the exemptions still have an import()', () => {
        for (const f of Object.keys(NOT_A_PART)) expect(hasDynamicImport(f), f).toBe(true);
    });
});
