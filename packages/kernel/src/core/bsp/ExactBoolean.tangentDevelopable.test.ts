/**
 * A Boolean on a solid with a `tangent-developable` face: the exact
 * engine cuts it as the `trimmed-rail` face it is, as Offset holds it
 * (`DevelopableSheetOffset.tangentDevelopablesByValue`). It was skipped
 * (`skip:face-kind-unsupported`) and answered by the BSP engine's re-fit.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { exactBooleanSkipReason } from './ExactBoolean';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion } from './MeshBoolean';

beforeAll(async () => { await loadExactBooleanEngine(); }, 120_000);

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** A tangent-developable face over a curving cubic directrix, raised 0.3 and closed below. */
function slab(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const directrix: BezierCurve = { type: 'bezier-cubic', controls: [v(0, 0, 0), v(1, 0.5, 1), v(2, 0.5, 1), v(3, 0, 0)] };
    const face = mesh.makeTangentDevelopableFace(directrix, [0.2, 0.8])!;
    const twin = face.outerLoop!.twin!;
    mesh.extrudeFace(face, 0.3);
    closeBottomFromNullFaceLoop(mesh, twin);
    return mesh;
}

/** A bar across the slab's middle, through it from below to above. */
function bar(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: v(1.2, -2, -2), max: v(1.6, 3, 3) });
    return m;
}

describe('a Boolean on a solid with a tangent-developable face', () => {
    it('the solid is closed and holds the face', () => {
        const a = slab();
        expect(validateMesh(a, '+1', { expectClosed: true })).toEqual([]);
        expect([...a.faces.values()].some((f) => f.surface.kind === 'tangent-developable')).toBe(true);
        expect(exactBooleanSkipReason(a, bar(), 'difference')).toBeNull();
    });

    it('union, difference and intersection are exact and add up', () => {
        const va = computeSignedVolume(slab()), vb = computeSignedVolume(bar());
        const results = [meshUnion, meshDifference, meshIntersection].map((f) => f(slab(), bar(), { exactFirst: true }));
        const vol: number[] = [];
        for (const r of results) {
            expect(r.ok && r.engine?.used).toBe('exact');
            if (!r.ok) return;
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            vol.push(computeSignedVolume(r.mesh));
        }
        const [union, difference, intersection] = vol;
        expect(intersection).toBeGreaterThan(0);
        expect(difference + intersection).toBeCloseTo(va, 9);
        expect(union + intersection).toBeCloseTo(va + vb, 9);
    }, 120_000);
});
