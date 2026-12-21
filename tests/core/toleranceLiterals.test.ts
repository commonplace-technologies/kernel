/**
 * The tolerance-literal ratchet (ADR-041; `eslint-rules/tolerance-literals.mjs`):
 * per file and shrink-only over the kernel's core, the packages beside it and the tests (`SCOPES`), the app's
 * files with the kernel's, and over the tolerance homes. The table itself
 * is pinned in `math/KernelTolerances.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { homeFiles, isInScope, readAllowlist, readHomesAllowlist, scanHomeLiterals, scanToleranceLiterals, toleranceLiteralsOf } from '../../eslint-rules/tolerance-literals.mjs';

describe('TOLERANCES — the tolerance-literal ratchet', () => {
    // Per file and shrink-only (eslint-rules/tolerance-literals.mjs). It
    // replaced one soft threshold over math/, half-edge/ and analysis/
    // (231 when it went, 2026-10-19), which every kernel PR had to rebase.
    const repoRoot = resolve(__dirname, '..', '..');
    const live = scanToleranceLiterals(repoRoot);
    const allowed = readAllowlist();

    it('no file holds more tolerance literals than the allowlist gives it', () => {
        const over = Object.entries(live)
            .filter(([file, n]) => n > (allowed[file] ?? 0))
            .map(([file, n]) => `${file}: ${n} (allowed ${allowed[file] ?? 0})`);
        expect(
            over,
            'A tolerance literal was added. Use a basis quantum (packages/kernel/src/core/math/tolerances/basis.ts), or name the value ' +
            'in its area\'s module under packages/kernel/src/core/math/tolerances/ with its basis; never raise a count in eslint-rules/tolerance-literals.json.',
        ).toEqual([]);
    });

    it('the allowlist is written down when a file drops literals (shrink-only)', () => {
        const stale = Object.entries(allowed)
            .filter(([file, n]) => (live[file] ?? 0) < n)
            .map(([file, n]) => `${file}: ${live[file] ?? 0} (listed ${n})`);
        expect(stale, 'Run `node eslint-rules/tolerance-literals.mjs --write` to lock the gain in.').toEqual([]);
    });

    it('scans the kernel, and leaves the homes out (sanity)', () => {
        // The named values live in the homes, which this count leaves out;
        // the homes have their own count, below.
        expect(isInScope('packages/kernel/src/core/half-edge/HalfEdgeMesh.ts')).toBe(true);
        expect(isInScope('packages/kernel/src/core/math/tolerances/halfEdge.ts')).toBe(false);
        expect(homeFiles(repoRoot)).toContain('packages/kernel/src/core/math/KernelTolerances.ts');
        expect(homeFiles(repoRoot)).not.toContain('packages/kernel/src/core/math/tolerances/basis.ts');
        const io = readFileSync(new URL('../../packages/kernel/src/core/math/tolerances/io.ts', import.meta.url), 'utf-8');
        expect(toleranceLiteralsOf(io).length).toBeGreaterThan(10);
    });

    // The homes, less the basis: a literal there is a value not stated
    // against the basis. Shrink-only too.
    const homesLive = scanHomeLiterals(repoRoot);
    const homesAllowed = readHomesAllowlist();

    it('no tolerance home holds more values off the basis than the allowlist gives it', () => {
        const over = Object.entries(homesLive)
            .filter(([file, n]) => n > (homesAllowed[file] ?? 0))
            .map(([file, n]) => `${file}: ${n} (allowed ${homesAllowed[file] ?? 0})`);
        expect(
            over,
            'A named tolerance was written as a literal. State it against the basis: decades(QUANTUM, k) or a product of ' +
            'basis names (packages/kernel/src/core/math/tolerances/basis.ts), keeping the literal as a trailing comment; never raise a count.',
        ).toEqual([]);
    });

    it('the home allowlist is written down when a home drops a literal (shrink-only)', () => {
        const stale = Object.entries(homesAllowed)
            .filter(([file, n]) => (homesLive[file] ?? 0) < n)
            .map(([file, n]) => `${file}: ${homesLive[file] ?? 0} (listed ${n})`);
        expect(stale, 'Run `node eslint-rules/tolerance-literals.mjs --write` to lock the gain in.').toEqual([]);
    });

    it('KernelTolerances.ts states every entry against the basis', () => {
        expect(homesLive['packages/kernel/src/core/math/KernelTolerances.ts'] ?? 0).toBe(0);
    });

    it('counts code, not comments', () => {
        expect(toleranceLiteralsOf('// 1e-9\n * 1e-9\nconst a = 1e-9; // 1e-6\nconst b = 64 * Number.EPSILON + 2 ** -30;')).toEqual(['1e-9', 'Number.EPSILON', '** -30']);
    });
});
