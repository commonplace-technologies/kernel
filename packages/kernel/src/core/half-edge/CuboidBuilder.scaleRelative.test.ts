/**
 * ADR-083 Phase 2, Wave 1 — the prism builders' degenerate-base gate
 * (`|Newell|²` of the base, [L⁴]) is Family 5's deriver on the base's own
 * extent, at `computePathNormal`'s calibration: `1e-12` at unit extent, as
 * before.
 *
 * Before: the absolute `1e-12` refused any base under ~5e-7 in area, so a
 * 0.6 mm × 0.4 mm rectangle on a 2 mm model threw, and a 100 m × 10 µm
 * sliver (aspect 1e-7, refused at unit scale) was built.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addPolygonPrismShell, addCurvedPolygonPrismShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import type { EdgeCurveJSON } from './EdgeCurve';

const rect = (w: number, h: number): Vector3[] => [
    new Vector3(0, 0, 0), new Vector3(w, 0, 0), new Vector3(w, h, 0), new Vector3(0, h, 0),
];

const LINES: EdgeCurveJSON[] = [{ type: 'line' }, { type: 'line' }, { type: 'line' }, { type: 'line' }];

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('prism base gate at %s scale behaves as at unit scale', (_label, s) => {
    it('a 0.3 × 0.2 base (relative to the model) builds a valid prism', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addPolygonPrismShell(mesh, rect(0.3 * s, 0.2 * s), 0.1 * s);
        expect(faces).toHaveLength(6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the curved builder takes the same base', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCurvedPolygonPrismShell(mesh, rect(0.3 * s, 0.2 * s), LINES, 0.1 * s);
        expect(faces).toHaveLength(6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a sliver of aspect 1e-7 is refused as degenerate', () => {
        const mesh = new HalfEdgeMesh();
        expect(() => addPolygonPrismShell(mesh, rect(s, 1e-7 * s), 0.1 * s)).toThrow(/degenerate base/);
        expect(() => addCurvedPolygonPrismShell(new HalfEdgeMesh(), rect(s, 1e-7 * s), LINES, 0.1 * s))
            .toThrow(/degenerate base/);
    });
});
