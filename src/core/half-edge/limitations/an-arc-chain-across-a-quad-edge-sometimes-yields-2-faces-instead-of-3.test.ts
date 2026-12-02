// Regression for docs/limitations/retired/a-circle-drawn-across-a-quad-edge-gives-2-faces-inste.md
import { describe, it, expect } from 'vitest';
import { validateMesh } from '../MeshValidator';
import { circleAcrossQuadEdge } from './shared.testutil';

// For some placements the three regions (rectangle minus the bite,
// the bite, the part of the disc outside) came back as TWO faces, and the
// default validator passed it: silently wrong topology. And the bottom-
// edge phase-60° placement left two faces claiming one loop. CLOSED
// 2026-09-24: one mechanism. At the crossing vertex the fan sort's tangent-
// plane normal came from per-corner crosses, which are the face normal only
// at a CONVEX corner; convex-for-the-lens and reflex-for-the-remainder
// canceled, and the fallback's sign followed uuid-keyed fan order, so the
// fan was sorted clockwise. `orientFanNormalByIncidentLoops` now orients it
// by the incident planar faces' vector areas. The wrong result is now also
// visible to `validateMesh` rule 20 (coplanar fold, opt-in).
// Full matrix: `FanSort.reflexOrientation.test.ts`.
describe('regression: an arc chain across a quad edge sometimes yields 2 faces instead of 3 — CLOSED 2026-09-24', () => {
    it('gives 3 faces at right-edge phase 30°, every run', { repeats: 20 }, () => {
        const mesh = circleAcrossQuadEdge(0.8, 0, 30);
        expect(mesh.faces.size).toBe(3);
        expect(validateMesh(mesh, undefined, { checkCoplanarFold: true })).toEqual([]);
    });

    it('gives 3 faces at the former coin-flip placements, every run', { repeats: 20 }, () => {
        for (const phase of [45, 60, 75, 90, 105]) {
            expect(circleAcrossQuadEdge(0.8, 0, phase).faces.size).toBe(3);
        }
        for (const phase of [0, 15, 30, 45]) {
            expect(circleAcrossQuadEdge(-0.5, -0.8, phase).faces.size).toBe(3);
        }
    });

    it('control: phase 0° gives the correct 3 faces', () => {
        for (let r = 0; r < 10; r++) {
            const mesh = circleAcrossQuadEdge(0.8, 0, 0);
            expect(mesh.faces.size).toBe(3);
            expect(validateMesh(mesh)).toEqual([]);
        }
    });
});