/**
 * Which tests a pull request runs (plan 132 W9,
 * scripts/kernel/affected-tests.mjs): a change confined to the packages
 * beside the kernel runs the tests it can reach; any other change runs all.
 */
import { describe, expect, it } from 'vitest';
import { affectedTests } from '../../scripts/kernel/affected-tests.mjs';

describe('affected tests', () => {
    it('runs everything for a change to the kernel, the tests, or anything outside the packages', () => {
        expect(affectedTests(['packages/kernel/src/core/kernel.ts'])).toBe('all');
        expect(affectedTests(['packages/kernel-dxf/src/dxfApi.ts', 'tests/test-setup/editLane.ts'])).toBe('all');
        expect(affectedTests(['package-lock.json'])).toBe('all');
        expect(affectedTests([])).toBe('all');
    });

    it('runs a change to the DXF package\'s own tests and the checks of the whole tree, not the full suite', () => {
        const tests = affectedTests(['packages/kernel-dxf/src/dxfApi.ts']);
        expect(tests).not.toBe('all');
        const list = tests as string[];
        expect(list).toContain('packages/kernel-dxf/src/dxf.test.ts');
        expect(list).toContain('tests/core/kernelPackage.guard.test.ts');
        expect(list.length).toBeLessThan(50);
        expect(list.filter((f) => f.startsWith('packages/kernel-ifc/'))).toEqual([]);
    });

    it('runs the tests of the packages that depend on a changed one', () => {
        const list = affectedTests(['packages/kernel-stl/src/index.ts']) as string[];
        expect(list.some((f) => f.startsWith('packages/kernel-mcp/'))).toBe(true);
    });
});
