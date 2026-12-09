/**
 * ADR-083 Phase 2, Wave 3 — the degenerate-distance gates of the prism
 * builders, Offset's plan and its in-place translation, and the frame
 * inset read the extent of the loop they move (`degenerateDistanceFloor`):
 * `1e-9 · L` (`1e-12 · L` for the inset), the old absolute floors at unit
 * extent.
 *
 * Before: a 100 m face could be pushed 5e-8 (below its own weld band, a
 * zero-thickness solid), and a 2 mm face could not be pushed 2.8e-11
 * (thirty times its weld band).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face } from './HalfEdgeMesh';
import { addCurvedPolygonPrismShell, addPolygonPrismShell } from './CuboidBuilder';
import type { EdgeCurveJSON } from './EdgeCurve';
import { planOffset } from './OffsetPlan';
import { offsetSurface } from './OffsetSurface';

const rect = (s: number): Vector3[] => [
    new Vector3(0, 0, 0), new Vector3(0.6 * s, 0, 0), new Vector3(0.6 * s, 0.8 * s, 0), new Vector3(0, 0.8 * s, 0),
];
/** The rectangle's diagonal: the extent `L` the gates read. */
const L = (s: number) => s;

const LINES: EdgeCurveJSON[] = [{ type: 'line' }, { type: 'line' }, { type: 'line' }, { type: 'line' }];

/** The top face of a 0.6 × 0.8 × 0.5 box (relative to `s`). */
function boxTop(s: number): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    const faces = addPolygonPrismShell(mesh, rect(s), 0.5 * s);
    const top = faces.find((f) => {
        const vs = mesh.getFaceVertices(f);
        return vs.every((v) => Math.abs(v.position.z - 0.5 * s) < 1e-6 * s);
    })!;
    return { mesh, top };
}

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('degenerate distances at %s scale are judged as at unit scale', (_label, s) => {
    it('a prism 5e-10 of its base\'s extent high is refused', () => {
        const d = 5e-10 * L(s);
        expect(() => addPolygonPrismShell(new HalfEdgeMesh(), rect(s), d)).toThrow(/degenerate extrusion/);
        expect(() => addCurvedPolygonPrismShell(new HalfEdgeMesh(), rect(s), LINES, d)).toThrow(/degenerate extrusion/);
    });

    it('a prism 1e-8 of its base\'s extent high is built', () => {
        const d = 1e-8 * L(s);
        expect(addPolygonPrismShell(new HalfEdgeMesh(), rect(s), d)).toHaveLength(6);
        expect(addCurvedPolygonPrismShell(new HalfEdgeMesh(), rect(s), LINES, d)).toHaveLength(6);
    });

    it('an offset 5e-10 of the face\'s extent is a degenerate no-op', () => {
        const { mesh, top } = boxTop(s);
        const plan = planOffset(mesh, top, 5e-10 * L(s));
        expect(plan.kind).toBe('reject');
        expect(plan.kind === 'reject' && plan.code).toBe('degenerate-distance');
        expect(() => offsetSurface(mesh, top, 5e-10 * L(s))).toThrow(/degenerate distance/);
    });

    it('an offset 1e-8 of the face\'s extent is planned', () => {
        const { mesh, top } = boxTop(s);
        const plan = planOffset(mesh, top, 1e-8 * L(s));
        expect(plan.kind === 'reject' && plan.code).not.toBe('degenerate-distance');
    });

    it('a frame inset 5e-13 of the face\'s extent is nothing; 1e-10 of it is made', () => {
        const a = boxTop(s);
        expect(a.mesh.offsetFace(a.top, 5e-13 * L(s))).toBeNull();
        const b = boxTop(s);
        expect(b.mesh.offsetFace(b.top, 1e-10 * L(s))).not.toBeNull();
    });
});
