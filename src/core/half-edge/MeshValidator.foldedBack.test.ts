/**
 * Rule 43: a flat face's loop does not run back along itself
 * (`FoldedBackLoop.ts`). A loop that goes up a line and comes back down
 * it crosses itself nowhere, so rule 8g reads nothing; the face is two
 * regions joined by a bridge of no width all the same. An Offset slide
 * left one where it carried a corner along a side edge past the edge's
 * far end (ABC-0007 00077020, push of its first curved face).
 *
 * It reads at resolution, not the rule-8g band: a groove a hair over that
 * band wide is a feature. A needle triangle is rule 34's to read, an edge
 * beside its own twin rule 13's, and a caller that lets degenerate faces
 * by (`checkZeroArea: false`, the Boolean fallback's one-face-per-triangle
 * assembly) lets this by too.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepShellSpec } from './BrepShellBuilder';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';

const p = (x: number, y: number) => new Vector3(x, y, 0);

/** A sheet whose outline runs up from D to E and back down to F (`x` across) before going on. */
function sheet(x: number): BrepShellSpec {
    const vertices = [p(0, 0), p(10, 0), p(10, 10), p(5, 10), p(5, 14), p(x, 12), p(0, 10)];
    const edges = vertices.map((_, i) => ({ from: i, to: (i + 1) % vertices.length }));
    return { vertices, edges, faces: [{ surface: { kind: 'planar' }, loops: [edges.map((_, i) => ({ edge: i, reversed: false }))] }] };
}

function rule43(spec: BrepShellSpec): string[] {
    const mesh = new HalfEdgeMesh();
    const r = buildBrepShell(mesh, spec);
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
    return validateMesh(mesh, '+1', { expectClosed: false }).filter((e) => e.includes('rule 43'));
}

describe('validator rule 43: a flat face does not fold back along itself', () => {
    it('reports a loop that comes back down the line it went up', () => {
        const errors = rule43(sheet(5));
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatch(/runs back along edge/);
    });

    it('reads nothing where the loop turns off the line', () => {
        expect(rule43(sheet(4))).toEqual([]);
    });

    it('reads nothing where the loop comes back a hair over the 8g band off its line (a narrow groove)', () => {
        expect(rule43(sheet(5 - 2e-5))).toEqual([]);
    });

    it('leaves a needle triangle to rule 34', () => {
        const vertices = [p(0, 0), p(10, 0), p(4, 1e-9)];
        const edges = vertices.map((_, i) => ({ from: i, to: (i + 1) % 3 }));
        expect(rule43({ vertices, edges, faces: [{ surface: { kind: 'planar' }, loops: [edges.map((_, i) => ({ edge: i, reversed: false }))] }] })).toEqual([]);
    });

    it('is skipped where zero-area faces are let by', () => {
        const mesh = new HalfEdgeMesh();
        const r = buildBrepShell(mesh, sheet(5));
        if (isBrepShellRefusal(r)) throw new Error(r.detail);
        expect(validateMesh(mesh, '+1', { expectClosed: false, checkZeroArea: false }).filter((e) => e.includes('rule 43'))).toEqual([]);
    });

    it('reads nothing on a box', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 2, 3) });
        expect(validateMesh(mesh).filter((e) => e.includes('rule 43'))).toEqual([]);
    });
});
