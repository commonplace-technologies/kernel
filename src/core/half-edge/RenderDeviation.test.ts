/**
 * The render-deviation seam (decision 2026-10-21, "Relative 1e-3"):
 * the chord sag is 1e-3 of each curve's own size, so a curve and a copy of
 * it scaled by any factor tessellate to the same count; the viewport caps
 * it by the model's size (`1000 · linear`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { tessellateHalfEdge } from './EdgeTessellation';
import { cylinder } from './RevolvedSolids.testutil';
import {
    OWN_SIZE_DEVIATION,
    curveSize,
    deviationOf,
    displayDeviationFor,
    displayDeviationRule,
    edgeDeviation,
    renderDeviationFor,
    sizeDeviation,
    surfaceSize,
} from './RenderDeviation';
import { RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';

const SCALES = [1e-3, 1, 1e3] as const;

function arcEdges(mesh: HalfEdgeMesh): HalfEdge[] {
    return [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc');
}

describe('render deviation seam', () => {
    it('is 1e-3 of the size, and positive for a degenerate size', () => {
        expect(RENDER_DEVIATION_REL).toBe(1e-3);
        expect(renderDeviationFor(2)).toBeCloseTo(2e-3, 15);
        expect(renderDeviationFor(0)).toBeGreaterThan(0);
        expect(renderDeviationFor(Number.NaN)).toBeGreaterThan(0);
    });

    it('the display variant takes the finer of own and 1000 · linear', () => {
        expect(displayDeviationFor(10)).toBeCloseTo(1e-2, 15);
        expect(displayDeviationFor(10, 1e-6)).toBeCloseTo(1e-3, 15);
        expect(displayDeviationFor(0.1, 1e-6)).toBeCloseTo(1e-4, 15);
        expect(sizeDeviation(displayDeviationRule(1e-6), 10)).toBeCloseTo(1e-3, 15);
        expect(sizeDeviation(displayDeviationRule(), 10)).toBeCloseTo(1e-2, 15);
        expect(sizeDeviation(0.25, 10)).toBe(0.25);
    });

    it('an arc edge is sized by its radius, and both halves read the same', () => {
        const mesh = cylinder(2, 1);
        const arcs = arcEdges(mesh);
        expect(arcs.length).toBeGreaterThan(0);
        for (const h of arcs) {
            expect(curveSize(h)).toBeCloseTo(2, 12);
            expect(deviationOf(h)).toBe(deviationOf(h.twin!));
            expect(edgeDeviation(OWN_SIZE_DEVIATION, h)).toBe(deviationOf(h));
        }
        expect(surfaceSize([...mesh.faces.values()][0])).toBeGreaterThan(0);
    });

    it('a circle tessellates to the same count at 1e-3×, 1× and 1e3×', () => {
        const counts = SCALES.map((s) => {
            const mesh = cylinder(s, s);
            return arcEdges(mesh).map((h) => tessellateHalfEdge(h, deviationOf(h), mesh).length).sort();
        });
        expect(counts[0]).toEqual(counts[1]);
        expect(counts[2]).toEqual(counts[1]);
        // About 71 chords per full turn (5.1° each).
        const perTurn = counts[1].reduce((a, n) => a + n - 1, 0) / 2 / 2;
        expect(perTurn).toBeGreaterThanOrEqual(64);
        expect(perTurn).toBeLessThanOrEqual(80);
    });

    it('a 1.5 mm hole is a circle, not a square', () => {
        const mesh = cylinder(1.5e-3, 2e-2);
        for (const h of arcEdges(mesh)) {
            const pts = tessellateHalfEdge(h, deviationOf(h), mesh);
            expect(pts.length - 1).toBeGreaterThanOrEqual(16);
            for (let i = 0; i + 1 < pts.length; i++) {
                const mid = new Vector3().addVectors(pts[i], pts[i + 1]).multiplyScalar(0.5);
                const r = Math.hypot(mid.x, mid.y);
                expect(1.5e-3 - r).toBeLessThanOrEqual(1.5e-6 * (1 + 1e-9));
            }
        }
    });
});
