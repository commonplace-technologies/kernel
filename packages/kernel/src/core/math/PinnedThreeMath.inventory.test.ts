/**
 * The three.js methods whose answers changed after three 0.181.2, called
 * in the shipped source: pinned, so that a result never comes to depend on
 * which three a host installs.
 *
 * Kernel code calls the copies in `PinnedThreeMath.ts` instead:
 * `matrix4Determinant`, `invertMatrix4`, `decomposeMatrix4`,
 * `rayTriangle`, `closestPointOnLine`, and `Vector3.setFromMatrixColumn`
 * for a column. `Matrix3.determinant` and `Matrix3.invert` did not change,
 * and an AST walk cannot tell a `Matrix3` from a `Matrix4`, so each such
 * call is listed here by file. A new call fails this test: use the copy,
 * or, for a `Matrix3`, add it here.
 *
 * Counted by a TypeScript AST walk of the kernel packages' source files
 * (`memberFiles` of `scripts/kernel/packages.mjs`, tests excluded), not
 * of all of `src/`: a host that keeps the kernel's files beside its own
 * calls three as it likes. Calls `x.name(…)` of the
 * methods below, in any spelling (`x.name?.(…)`, `x?.name(…)`, `x!.name (…)`). `decompose` counts only with
 * three arguments: manifold's `decompose()` takes none.
 */
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { besidePackage, memberFiles } from '../../../../../scripts/kernel/packages.mjs';

const ROOT = join(__dirname, '..', '..', '..', '..', '..');

/** Methods of `Matrix4`, `Ray`, `Line3`, `Triangle` and `Quaternion` whose answers changed after 0.181.2. */
const CHANGED = new Set([
    'determinant', 'invert', 'decompose', 'extractBasis', 'extractRotation',
    'intersectTriangle', 'closestPointToPoint', 'closestPointToPointParameter', 'slerp', 'slerpFlat',
]);

/** `file > method` → [count, why it may call three's]. */
const ALLOWED = new Map<string, [number, string]>([
    ['core/math/DevelopableChain.ts > determinant', [1, 'a Matrix3']],
    ['core/math/DevelopableChain.ts > invert', [1, 'a Matrix3']],
    ['core/math/RailPairRecognize.ts > determinant', [1, 'a Matrix3']],
    ['core/math/RailPairRecognize.ts > invert', [1, 'a Matrix3']],
    ['core/half-edge/ToleranceTighten.ts > determinant', [2, 'a Matrix3']],
    ['core/half-edge/ToleranceTighten.ts > invert', [2, 'a Matrix3']],
    ['core/half-edge/RevolutionReconcile.ts > determinant', [2, 'a Matrix3']],
    ['core/half-edge/RevolutionReconcile.ts > invert', [1, 'a Matrix3']],
    ['core/bsp/ClipToHalfSpaces.ts > invert', [1, 'a Matrix3 (the normal matrix)']],
    ['core/verbs/transformEntitiesVerb.ts > determinant', [1, 'a Matrix3 (the linear part)']],
]);

/** The kernel packages' source files, repo-relative, tests excluded. */
function sources(): string[] {
    const files = new Set([...memberFiles(ROOT), ...memberFiles(ROOT, besidePackage('step'))]);
    // packages/kernel/src/core/math/linear is the 0.181.2 classes themselves (ADR-132 §4): its calls are 0.181.2's.
    return [...files].filter((f) => /\.tsx?$/.test(f) && !/\.(test|testutil|bench)\./.test(f) && !f.endsWith('.d.ts')
        && !f.startsWith('packages/kernel/src/core/math/linear/'));
}

function count(): Map<string, number> {
    const found = new Map<string, number>();
    for (const rel of sources()) {
        const abs = join(ROOT, rel);
        const text = readFileSync(abs, 'utf8');
        if (![...CHANGED].some((m) => text.includes(m))) continue;
        const file = rel.replace(/^packages\/kernel\/src\//, '');
        const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node): void => {
            if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
                const name = node.expression.name.text;
                if (CHANGED.has(name) && (name !== 'decompose' || node.arguments.length === 3)) {
                    const key = `${file} > ${name}`;
                    found.set(key, (found.get(key) ?? 0) + 1);
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return found;
}

describe('three methods whose answers changed after 0.181.2', () => {
    it('are called in the shipped source only where listed', () => {
        const found = count();
        const unexpected = [...found].filter(([k, n]) => (ALLOWED.get(k)?.[0] ?? 0) < n);
        expect(unexpected, 'call the copy in packages/kernel/src/core/math/PinnedThreeMath.ts, or list a Matrix3 call here').toEqual([]);
        // A listed call that is gone: take it off the list.
        const stale = [...ALLOWED].filter(([k, [n]]) => (found.get(k) ?? 0) !== n).map(([k]) => k);
        expect(stale).toEqual([]);
    });
});
