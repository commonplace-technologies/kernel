/**
 * Rule 8e: two edges of one loop that run along each other. A hole loop
 * that goes out along a line and comes back on it (Thingi10K 110356: the
 * BSP engine's coplanar merge folded a sliver of a self-intersecting
 * mesh's base into the hole round it) crosses itself nowhere, so the
 * segment test, which calls such edges parallel and stops, saw nothing.
 * With the weld a Boolean sets for its operands it called them parallel
 * even 1e-5 apart, the engine's own check passed the result, and a check
 * at the default tolerance afterwards found the loop crossing itself.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepShellSpec } from './BrepShellBuilder';
import { validateMesh } from './MeshValidator';
import { toleranceContext } from '../ToleranceContext';
import { getCollinearOverlap } from '../math/MathUtils';

const p = (x: number, y: number) => new Vector3(x, y, 0);

/** A square sheet with a hole whose loop runs A → B, back past A's end to C, forward again to D, then round: `lift` is how far C and D sit off line AB. */
function sheet(lift: number): BrepShellSpec {
    const vertices = [
        p(-10, -10), p(10, -10), p(10, 10), p(-10, 10), // 0–3 outer
        p(-5, 0), p(5, 0), p(-4, lift), p(4.9, 2 * lift), p(4.9, 3), p(-6, 3), // 4–9 the hole: A B C D E F
    ];
    const ring = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ from: from + i, to: from + ((i + 1) % n) }));
    const edges = [...ring(0, 4), ...ring(4, 6).map((e) => ({ from: e.from, to: 4 + ((e.from - 4 + 1) % 6) }))];
    const use = (edge: number) => ({ edge, reversed: false });
    return {
        vertices, edges,
        faces: [{ surface: { kind: 'planar' }, loops: [[0, 1, 2, 3].map(use), [4, 5, 6, 7, 8, 9].map(use)] }],
    };
}

function errorsOf(spec: BrepShellSpec): string[] {
    const mesh = new HalfEdgeMesh();
    const r = buildBrepShell(mesh, spec);
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
    return validateMesh(mesh, '+1', { expectClosed: false });
}

const runsAlong = (errs: string[]) => errs.some((e) => /innerLoops\[0\] edge \S+ runs along innerLoops\[0\] edge/.test(e));

describe('rule 8e: a loop that runs along itself', () => {
    afterEach(() => toleranceContext.resetLinear());

    it('is invalid when the edges lie on one line', () => {
        expect(runsAlong(errorsOf(sheet(0)))).toBe(true);
    });

    it('is invalid when they are within the linear tolerance of each other, however wide it is', () => {
        // The weld a Boolean sets for its operands (`withOperandWeld`).
        expect(runsAlong(toleranceContext.withLinear(6e-5, () => errorsOf(sheet(1e-5))))).toBe(true);
    });

    it('under a weld the host set from a much larger model, judges the loop at its own size', () => {
        // Local tolerance (ADR-083 D2): the host's weld is a ceiling; an
        // 11-unit hole is judged at a millionth of 11 units, so a sliver
        // 1e-5 to 2e-5 wide is a thin hole, not an overlap.
        toleranceContext.update({ linearTolerance: 6e-5 });
        expect(runsAlong(errorsOf(sheet(1e-5)))).toBe(false);
        expect(runsAlong(errorsOf(sheet(1e-6)))).toBe(true);
    });

    it('is a thin hole, not an overlap, when they are further apart than the tolerance', () => {
        expect(runsAlong(errorsOf(sheet(1e-5)))).toBe(false);
    });
});

describe('getCollinearOverlap', () => {
    it('finds the middle of the shared span', () => {
        expect(getCollinearOverlap(p(0, 0), p(4, 0), p(5, 0), p(2, 0), 1e-6)?.toArray()).toEqual([3, 0, 0]);
    });

    it('is null for segments end to end, or apart, or crossing', () => {
        expect(getCollinearOverlap(p(0, 0), p(2, 0), p(2, 0), p(4, 0), 1e-6)).toBeNull();
        expect(getCollinearOverlap(p(0, 0), p(2, 0), p(0, 1e-3), p(2, 1e-3), 1e-6)).toBeNull();
        expect(getCollinearOverlap(p(0, 0), p(2, 0), p(1, -1), p(1, 1), 1e-6)).toBeNull();
    });
});
