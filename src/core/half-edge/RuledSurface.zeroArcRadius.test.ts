/**
 * `raycastFace`'s legacy monogon fallback: an arc whose radius is under
 * the resolution of its center's coordinates is no arc, at any size
 * (plan 041 P3, class 6; `ZERO_ARC_RADIUS_REL`).
 */
import { describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { raycastFace } from './RuledSurface';
import type { ArcCurve } from './EdgeCurve';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

/**
 * A disk of radius `0.5·k` about `(1, 1, 0)·k`; with `radius`, its arc's
 * radius is then set to `radius·k` (so the planar path cannot read the
 * loop and the legacy monogon fallback decides). The ray comes down
 * `aim` of the radius (or of `k`) off the center.
 */
function disk(k: number, radius?: number, aim = 0.1) {
    const mesh = new HalfEdgeMesh();
    const center = new Vector3(1, 1, 0).multiplyScalar(k);
    const { face } = mesh.makeCircleEdge(center, 0.5 * k, new Vector3(0, 0, 1));
    if (radius !== undefined) rewriteEdgeCurve<ArcCurve>(face.outerLoop!, (c) => { c.radius = radius * k; });
    const ray = new Ray(center.clone().add(new Vector3(aim * (radius ?? 1) * k, 0, k)), new Vector3(0, 0, -1));
    return { face, vertices: mesh.getFaceVertices(face), ray };
}

describe('raycastFace: a sub-resolution arc radius is no arc, at any size', () => {
    // 1e6× and 1e9×: making the disk at ~1e6× used to take ~7 s,
    // its circle indexed into millions of unit cells.
    it.each([1e-3, 1, 1e3, 1e6, 1e9])('a disk is picked at %s× the size', (k) => {
        const { face, vertices, ray } = disk(k);
        const out = new Vector3();
        expect(raycastFace(face, vertices, ray, out)).toBe(true);
        expect(out.z / k).toBeCloseTo(0, 9);
    });

    // 1e3× is where the old absolute 1e-9 took the arc for one and picked it.
    it.each([1e-3, 1, 1e3])('an arc of radius 1e-11 of its center is not picked at %s× the size', (k) => {
        const { face, vertices, ray } = disk(k, 1e-11);
        expect(raycastFace(face, vertices, ray, new Vector3())).toBe(false);
    });
});
