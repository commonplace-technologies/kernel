/**
 * `computeFaceBoundingSphere` on the faces of an exact Boolean between two
 * crossing cylinders: their `surface-intersection` edges (ADR-106) are
 * bounded by the box the two surfaces' rail hulls share, so the sphere is
 * finite and holds every point of the face's boundary, inner loops
 * included. An unbounded sphere made the DeepCAD corpus's push distance
 * NaN (case 0090-00904404 at centimeter size).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeFaceBoundingSphere, paddedCurveBox, type FaceBoundingSphere } from './FaceBounds';
import { tessellateHalfEdge } from './EdgeTessellation';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { meshDifference, meshUnion, type BooleanResult } from '../bsp/MeshBoolean';
import { monogonHost } from '../bsp/TrimmedRailRefit.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** A large cylinder and a smaller one through its wall, `k` the unit. */
function crossing(k: number, origin: Vector3, tilt: number) {
    const spin = new Vector3(1, 2, 3).normalize();
    const D = (x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(spin, tilt);
    const P = (x: number, y: number, z: number) => D(x, y, z).multiplyScalar(k).add(origin);
    return {
        big: () => monogonHost('big', { radius: 5 * k, height: 8 * k, center: P(0, 0, 0), axis: D(0, 0, 1) }),
        small: () => monogonHost('small', { radius: 1.5 * k, height: 16 * k, center: P(-8, 0.4, 4.2), axis: D(1, 0, 0) }),
    };
}

const CASES = [
    { name: 'centimeter, axis-aligned', k: 0.01, origin: new Vector3(), tilt: 0 },
    { name: 'unit, rotated, off-origin', k: 1, origin: new Vector3(40, -25, 12), tilt: 0.7 },
];

function curvedResult(op: typeof meshDifference, k: number, origin: Vector3, tilt: number): HalfEdgeMesh {
    const s = crossing(k, origin, tilt);
    const r: BooleanResult = op(s.big().mesh, s.small().mesh, { refitCurvedFaces: true });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    return r.mesh;
}

describe.each(CASES)('crossing cylinders: faces with intersection edges are bounded — $name', ({ k, origin, tilt }) => {
    for (const [label, op] of [['subtract', meshDifference], ['union', meshUnion]] as const) {
        it(`${label}: a finite sphere holding every boundary point`, () => {
            const mesh = curvedResult(op, k, origin, tilt);
            let checked = 0;
            for (const f of mesh.faces.values()) {
                const hes = mesh.getFaceHalfEdges(f);
                for (const l of f.innerLoops) { let h = l; do { hes.push(h); h = h.next!; } while (h !== l); }
                if (!hes.some((h) => h.curve.type === 'surface-intersection')) continue;
                checked++;
                const s: FaceBoundingSphere = { cx: NaN, cy: NaN, cz: NaN, maxRsq: NaN };
                computeFaceBoundingSphere(f, mesh.getFaceVertices(f), s);
                expect(Number.isFinite(s.maxRsq)).toBe(true);
                // No looser than the two cylinders' joint extent.
                expect(Math.sqrt(s.maxRsq)).toBeLessThan(20 * k);
                for (const h of hes) {
                    for (const p of tessellateHalfEdge(h, 1e-4 * k, mesh)) {
                        const d2 = (p.x - s.cx) ** 2 + (p.y - s.cy) ** 2 + (p.z - s.cz) ** 2;
                        expect(d2).toBeLessThanOrEqual(s.maxRsq);
                    }
                }
            }
            expect(checked).toBeGreaterThan(0);
        }, 120_000);
    }
});

describe('paddedCurveBox on surface-intersection edges', () => {
    it('is the edge\'s hull box grown by the pad, holding every point of the curve', () => {
        const { k, origin, tilt } = CASES[1];
        const mesh = curvedResult(meshDifference, k, origin, tilt);
        let checked = 0;
        for (const h of mesh.halfEdges.values()) {
            if (h.curve.type !== 'surface-intersection') continue;
            const pad = 1e-6 * k;
            const box = paddedCurveBox(h, pad);
            expect(box).not.toBeNull();
            checked++;
            for (const p of tessellateHalfEdge(h, 1e-4 * k, mesh)) {
                expect(p.x).toBeGreaterThanOrEqual(box![0]);
                expect(p.y).toBeGreaterThanOrEqual(box![1]);
                expect(p.z).toBeGreaterThanOrEqual(box![2]);
                expect(p.x).toBeLessThanOrEqual(box![3]);
                expect(p.y).toBeLessThanOrEqual(box![4]);
                expect(p.z).toBeLessThanOrEqual(box![5]);
            }
        }
        expect(checked).toBeGreaterThan(0);
    }, 120_000);
});
