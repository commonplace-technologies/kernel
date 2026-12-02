// Regression for docs/limitations/retired/a-circle-drawn-across-a-quad-edge-gives-2-faces-inste.md
import { describe, it, expect } from 'vitest';
import { validateMesh } from '../MeshValidator';
import { circleAcrossQuadEdge } from './shared.testutil';

describe('regression: an arc chain across a quad\'s bottom edge corrupts face ownership — CLOSED 2026-09-24', () => {
    it('is validator-clean with three faces', { repeats: 20 }, () => {
        const mesh = circleAcrossQuadEdge(-0.5, -0.8, 60);
        expect(validateMesh(mesh, undefined, { checkCoplanarFold: true })).toEqual([]);
        expect(mesh.faces.size).toBe(3);
    });
});