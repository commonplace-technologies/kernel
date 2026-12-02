/**
 * Plan 2026-11-24 slice N3's gate: the B-spline basis (Cox–de Boor's
 * `left[j] = t − U[…]` / `right[j] = U[…] − t` recurrence) is written
 * once, in the NURBS core, and every other module asks it. A second copy
 * is how the kernel came to have three evaluators that disagreed in the
 * last bits.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const CORE = 'core/math/nurbs/NurbsCore.ts';
/** The recurrence's two lines, in any naming of the arrays and knots. */
const RECURRENCE = /\b(left|right)\w*\[\s*j\s*\]\s*=\s*(t\s*-\s*\w+\[|\w+\[[^\]]*\]\s*-\s*t\b)/;

function sources(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) out.push(...sources(p));
        else if (/\.tsx?$/.test(name) && !/\.(test|testutil)\.tsx?$/.test(name) && !name.includes('.reference.')) out.push(p);
    }
    return out;
}

describe('N3: one B-spline basis in src', () => {
    it('only the NURBS core writes the Cox–de Boor recurrence', () => {
        const found = sources(SRC)
            .filter((p) => relative(SRC, p) !== CORE)
            .filter((p) => RECURRENCE.test(readFileSync(p, 'utf8')))
            .map((p) => relative(SRC, p));
        expect(found).toEqual([]);
    });

    it('the pattern finds the core\'s own', () => {
        expect(RECURRENCE.test(readFileSync(join(SRC, CORE), 'utf8'))).toBe(true);
    });
});
