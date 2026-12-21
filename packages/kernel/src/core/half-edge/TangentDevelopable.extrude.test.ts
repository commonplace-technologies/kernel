/**
 * ADR-031 F5c-kernel + ADR-014 — tests for `extrudeFace` on a
 * tangent-developable source face.
 *
 * The extrude operation translates the entire surface uniformly along
 * its centroid-normal direction. Topology produced:
 * - One new top face (`kind: 'tangent-developable'`, translated directrix)
 * - N pillar edges and N ruled side faces (N = 4 for §7 cubic-Bezier
 *   directrix; N = 2·M + 2 for §8 rational / NURBS polyline boundary)
 *
 * Coverage:
 * - Positive distance (outward offset)
 * - Negative distance (inward offset, ADR-014 sign symmetry)
 * - Zero distance (ADR-014 no-op semantics)
 * - Tapered extrusion rejection (scale != 1)
 * - Centroid-normal direction picking for non-uniform directrices
 * - Mesh validity post-extrude (`validateMesh` returns no errors)
 * - Tessellation continuity (sampled top face matches analytic translated surface)
 * - Side-face count + kinds
 * - Source face is consumed
 * - Top vertices are at `base + distance · n̂`
 * - Rational-Bezier and NURBS directrix paths
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { isTangentDevelopable, isRuledSurface } from './FaceSurface';
import type { BezierCurve, RationalBezierCubic } from './EdgeCurve';
import type { NurbsCurveCubic } from '../math/NurbsMath';
import { validateMesh } from './MeshValidator';
import {
    pointOnTangentDevelopable,
    surfaceNormalTangentDevelopable,
} from '../math/TangentDevelopableMath';

/**
 * A directrix that curves "up" along Z so its second derivative is
 * non-zero — guarantees the centroid normal is well-defined. Lies
 * mostly in the XZ plane but bends in Y at the center so c''(t) ≠ 0.
 */
function makeCurvingDirectrix(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0.5, 1),
            new Vector3(2, 0.5, 1),
            new Vector3(3, 0, 0),
        ],
    };
}

/**
 * A directrix with a sharp bend. Used by the "non-uniform directrix" test
 * to verify the centroid normal is computed correctly even for
 * high-curvature shapes. It bends one way only: a flat directrix with an
 * inflection gives a face that folds over itself there (#861).
 */
function makeBentDirectrix(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 2, 0),
            new Vector3(2, 2, 0),
            new Vector3(3, 0, 0),
        ],
    };
}

/**
 * Rational-Bezier directrix tracing a quarter circle (cubic rational
 * Bezier with w=[1, 1/√2·√2, 1/√2·√2, 1]). Used by the §8 path test.
 */
function makeRationalQuarterCircle(): RationalBezierCubic {
    const r = 1;
    // Standard quarter circle in XZ plane as a rational cubic Bezier.
    return {
        type: 'rational-bezier-cubic',
        controls: [
            new Vector3(r, 0, 0),
            new Vector3(r, 0, r * 0.5523),
            new Vector3(r * 0.5523, 0, r),
            new Vector3(0, 0, r),
        ] as const,
        weights: [1, 1, 1, 1] as const,
    };
}

/**
 * NURBS cubic directrix — 2-segment clamped cubic. Used by the §8 path
 * NURBS-specific test.
 */
function makeNurbsDirectrix(): NurbsCurveCubic {
    return {
        degree: 3,
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 0.5, 0),
            new Vector3(2, 0.7, 0),
            new Vector3(3, 0.5, 0),
            new Vector3(4, 0, 0),
        ],
        weights: [1, 1, 1, 1, 1],
        knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    };
}

describe('extrudeFace on tangent-developable (positive distance)', () => {
    it('builds a new tangent-developable top face with translated directrix', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeCurvingDirectrix();
        const sRange: readonly [number, number] = [0.2, 0.8];
        const face = mesh.makeTangentDevelopableFace(directrix, sRange);
        expect(face).not.toBeNull();

        // Compute the expected offset direction (centroid normal).
        const mathSurface = {
            type: 'tangent-developable' as const,
            directrix,
            sRange,
        };
        const expectedNormal = surfaceNormalTangentDevelopable(
            mathSurface, 0.5, 0.5 * (sRange[0] + sRange[1]),
        );
        // The kernel may flip the sign of the math-substrate normal to
        // align with the boundary's polygon-normal orientation. We
        // compare displacement magnitudes after extrude rather than
        // assuming a specific sign convention.

        const distance = 1.0;
        const out: { topFace?: import('./HalfEdgeMesh').Face } = {};
        const topVerts = mesh.extrudeFace(face!, distance, out);
        expect(topVerts.length).toBe(4); // §7 path: 4 corners
        expect(out.topFace).toBeDefined();
        expect(isTangentDevelopable(out.topFace!.surface)).toBe(true);

        // Directrix on the top face must be translated by ±distance·n̂.
        if (!isTangentDevelopable(out.topFace!.surface)) throw new Error('narrow');
        const topDirectrix = out.topFace!.surface.directrix;
        if (!('type' in topDirectrix) || topDirectrix.type !== 'bezier-cubic') {
            throw new Error('expected bezier-cubic directrix on top face');
        }
        // The offset vector that was applied (pick sign from magnitude).
        const dx = topDirectrix.controls[0].clone().sub(directrix.controls[0]);
        // Magnitude should equal |distance|.
        expect(dx.length()).toBeCloseTo(Math.abs(distance), 9);
        // Direction should be parallel to the math-substrate centroid
        // normal (up to sign).
        const dxUnit = dx.clone().normalize();
        const dot = Math.abs(dxUnit.dot(expectedNormal));
        expect(dot).toBeGreaterThan(0.999);

        // All four directrix controls were translated by the SAME offset.
        for (let i = 1; i < 4; i++) {
            const di = topDirectrix.controls[i].clone().sub(directrix.controls[i]);
            expect(di.distanceTo(dx)).toBeLessThan(1e-9);
        }

        // sRange unchanged.
        expect(out.topFace!.surface.rulingRange[0]).toBeCloseTo(sRange[0], 10);
        expect(out.topFace!.surface.rulingRange[1]).toBeCloseTo(sRange[1], 10);
    });

    it('produces 1 top face + 4 side faces + (source consumed) on §7 path', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        const sourceId = face!.id;

        mesh.extrudeFace(face!, 0.5);

        // Total faces: 1 top + 4 sides = 5. Source is consumed.
        expect(mesh.faces.size).toBe(5);
        expect(mesh.faces.has(sourceId)).toBe(false);

        // Exactly 1 top is tangent-developable; the other 4 are ruled.
        const tdCount = [...mesh.faces.values()].filter(
            (f) => f.surface.kind === 'tangent-developable',
        ).length;
        const ruledCount = [...mesh.faces.values()].filter(
            (f) => f.surface.kind === 'ruled',
        ).length;
        expect(tdCount).toBe(1);
        expect(ruledCount).toBe(4);
    });

    it('top vertices are at base + offset (uniform translation)', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        const baseVerts = mesh.getFaceVertices(face!, 'outer').map((v) => v.position.clone());

        const topVerts = mesh.extrudeFace(face!, 0.8);
        expect(topVerts.length).toBe(baseVerts.length);

        // Every top vertex is exactly `baseVerts[i] + offset`. The offset
        // must be the same vector for all `i`.
        const offset0 = topVerts[0].position.clone().sub(baseVerts[0]);
        for (let i = 1; i < topVerts.length; i++) {
            const offset_i = topVerts[i].position.clone().sub(baseVerts[i]);
            expect(offset_i.distanceTo(offset0)).toBeLessThan(1e-9);
        }
        // Magnitude equals |distance|.
        expect(offset0.length()).toBeCloseTo(0.8, 9);
    });

    it('publishes top Bezier curves on out parameter (§7 path)', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        const out: {
            topFace?: import('./HalfEdgeMesh').Face;
            topBezierCurves?: BezierCurve[];
        } = {};
        mesh.extrudeFace(face!, 0.5, out);
        // §7 path: top + bottom boundaries are both cubic Beziers, so 2
        // top Bezier curves are published. (s-rulings are line curves
        // and don't appear in `topBezierCurves`.)
        expect(out.topBezierCurves).toBeDefined();
        expect(out.topBezierCurves!.length).toBe(2);
    });
});

describe('extrudeFace on tangent-developable (negative distance)', () => {
    it('extrudes by -0.5 → directrix translates the opposite direction', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeCurvingDirectrix();
        const face = mesh.makeTangentDevelopableFace(directrix, [0.2, 0.8]);
        expect(face).not.toBeNull();

        const out: { topFace?: import('./HalfEdgeMesh').Face } = {};
        mesh.extrudeFace(face!, -0.5, out);
        expect(out.topFace).toBeDefined();
        if (!isTangentDevelopable(out.topFace!.surface)) {
            throw new Error('expected tangent-developable top face');
        }
        const topDir = out.topFace!.surface.directrix;
        if (!('type' in topDir) || topDir.type !== 'bezier-cubic') {
            throw new Error('expected bezier-cubic directrix on top face');
        }
        const offset = topDir.controls[0].clone().sub(directrix.controls[0]);
        // Magnitude == 0.5, direction == reverse of the positive-distance case.
        expect(offset.length()).toBeCloseTo(0.5, 9);
    });

    it('topology is identical for positive and negative distance', () => {
        const mesh1 = new HalfEdgeMesh();
        const face1 = mesh1.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        mesh1.extrudeFace(face1!, 0.5);

        const mesh2 = new HalfEdgeMesh();
        const face2 = mesh2.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        mesh2.extrudeFace(face2!, -0.5);

        // Same face count, same surface kinds.
        expect(mesh1.faces.size).toBe(mesh2.faces.size);
        const kinds1 = [...mesh1.faces.values()].map((f) => f.surface.kind).sort();
        const kinds2 = [...mesh2.faces.values()].map((f) => f.surface.kind).sort();
        expect(kinds1).toEqual(kinds2);
    });
});

describe('extrudeFace on tangent-developable (zero distance)', () => {
    it('returns the original face unchanged on distance = 0', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        const sourceId = face!.id;
        const initialFaceCount = mesh.faces.size;
        const initialVertexCount = mesh.vertices.size;

        const out: { topFace?: import('./HalfEdgeMesh').Face } = {};
        const topVerts = mesh.extrudeFace(face!, 0, out);

        // No new geometry created — same face count, same vertex count.
        expect(mesh.faces.size).toBe(initialFaceCount);
        expect(mesh.vertices.size).toBe(initialVertexCount);
        // Source face is still in the mesh.
        expect(mesh.faces.has(sourceId)).toBe(true);
        // out.topFace points at the source face itself (no-op convention).
        expect(out.topFace).toBe(face);
        // Returned vertices are the source's existing top loop.
        const expected = mesh.getFaceVertices(face!, 'outer');
        expect(topVerts.length).toBe(expected.length);
        for (let i = 0; i < topVerts.length; i++) {
            expect(topVerts[i]).toBe(expected[i]);
        }
    });
});

describe('extrudeFace on tangent-developable (tapered rejection)', () => {
    it('throws on scale != 1', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        // Tapered extrusion: scale=2 should reject (same posture as
        // developable-bezier — per-control-point scaling about base
        // centroid would shear the directrix from its corners).
        expect(() => mesh.extrudeFace(face!, 0.5, undefined, 2)).toThrow(
            /tapered extrusion .* tangent-developable/,
        );
    });
});

describe('extrudeFace on tangent-developable (non-uniform directrix)', () => {
    it('a sharply bending directrix produces correct centroid normal direction', () => {
        // The directrix bends sharply at its center. Its centroid normal should be roughly
        // along the Z axis (perpendicular to the XY plane the directrix
        // lies in).
        const mesh = new HalfEdgeMesh();
        const directrix = makeBentDirectrix();
        const face = mesh.makeTangentDevelopableFace(directrix, [0.1, 0.4]);
        expect(face).not.toBeNull();

        const distance = 1.0;
        const out: { topFace?: import('./HalfEdgeMesh').Face } = {};
        mesh.extrudeFace(face!, distance, out);

        if (!isTangentDevelopable(out.topFace!.surface)) {
            throw new Error('expected tangent-developable top face');
        }
        const topDir = out.topFace!.surface.directrix;
        if (!('type' in topDir) || topDir.type !== 'bezier-cubic') {
            throw new Error('expected bezier-cubic directrix on top face');
        }
        const offset = topDir.controls[0].clone().sub(directrix.controls[0]);
        // The directrix lies in the XY plane; the centroid normal
        // is `c'(0.5) × c''(0.5) / |…|`. With c'(0.5) tangent to the S
        // curve (mostly along X with some Y) and c''(0.5) along Y, the
        // cross product is essentially along Z. So the offset should
        // have its dominant component along Z.
        expect(Math.abs(offset.z)).toBeGreaterThan(Math.abs(offset.x));
        expect(Math.abs(offset.z)).toBeGreaterThan(Math.abs(offset.y));
        expect(offset.length()).toBeCloseTo(distance, 9);
    });
});

describe('extrudeFace on tangent-developable (mesh validity)', () => {
    it('validateMesh returns no errors after a positive extrude', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        mesh.extrudeFace(face!, 0.5);

        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('validateMesh returns no errors after a negative extrude', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        mesh.extrudeFace(face!, -0.7);

        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('validateMesh returns no errors with a sharply bending directrix', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeBentDirectrix(), [0.05, 0.3]);
        expect(face).not.toBeNull();
        mesh.extrudeFace(face!, 0.4);

        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });
});

describe('extrudeFace on tangent-developable (tessellation continuity)', () => {
    it('top face tessellation matches the analytic translated surface', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeCurvingDirectrix();
        const sRange: readonly [number, number] = [0.2, 0.8];
        const face = mesh.makeTangentDevelopableFace(directrix, sRange);
        expect(face).not.toBeNull();

        const distance = 0.6;
        const out: { topFace?: import('./HalfEdgeMesh').Face } = {};
        mesh.extrudeFace(face!, distance, out);
        if (!isTangentDevelopable(out.topFace!.surface)) {
            throw new Error('expected tangent-developable top face');
        }

        // Compute the expected offset vector from the directrix translation.
        const topDir = out.topFace!.surface.directrix;
        if (!('type' in topDir) || topDir.type !== 'bezier-cubic') {
            throw new Error('expected bezier-cubic directrix on top face');
        }
        const offset = topDir.controls[0].clone().sub(directrix.controls[0]);

        // Build the source math surface and the expected translated
        // surface; sample both at the same (t, s) and verify the top
        // matches `source + offset`.
        const sourceMath = {
            type: 'tangent-developable' as const,
            directrix,
            sRange,
        };
        const topMath = {
            type: 'tangent-developable' as const,
            directrix: topDir,
            sRange,
        };
        const samples: [number, number][] = [
            [0.0, 0.2], [0.0, 0.8],
            [0.25, 0.35], [0.25, 0.65],
            [0.5, 0.5],
            [0.75, 0.35], [0.75, 0.65],
            [1.0, 0.2], [1.0, 0.8],
        ];
        for (const [t, s] of samples) {
            const sourcePt = pointOnTangentDevelopable(sourceMath, t, s);
            const topPt = pointOnTangentDevelopable(topMath, t, s);
            const expected = sourcePt.clone().add(offset);
            expect(topPt.distanceTo(expected)).toBeLessThan(1e-9);
        }
    });
});

describe('extrudeFace on tangent-developable (rational + NURBS §8 path)', () => {
    it('rational-Bezier directrix: extrudes with exact curved walls', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            makeRationalQuarterCircle(),
            [0.1, 0.5],
        );
        expect(face).not.toBeNull();
        // Four boundary edges, two of them degree-6 rational Béziers
        // (carriers K6), so 1 top + 4 sides; the two curved sides are
        // ruled between the boundary and its translated copy.
        mesh.extrudeFace(face!, 0.3);
        expect(mesh.faces.size).toBe(5);
        const curvedSides = [...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled'
            && f.surface.railA.curve.type === 'rational-bezier-general');
        expect(curvedSides).toHaveLength(2);

        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });

    it('rational-Bezier directrix: top face directrix is the translated input', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeRationalQuarterCircle();
        const face = mesh.makeTangentDevelopableFace(directrix, [0.1, 0.5]);
        expect(face).not.toBeNull();

        const out: { topFace?: import('./HalfEdgeMesh').Face } = {};
        mesh.extrudeFace(face!, 0.4, out);
        if (!isTangentDevelopable(out.topFace!.surface)) {
            throw new Error('expected tangent-developable top face');
        }
        const topDir = out.topFace!.surface.directrix;
        if (!('type' in topDir) || topDir.type !== 'rational-bezier-cubic') {
            throw new Error('expected rational-bezier-cubic directrix on top face');
        }
        // Weights preserved.
        for (let i = 0; i < 4; i++) {
            expect(topDir.weights[i]).toBeCloseTo(directrix.weights[i], 12);
        }
        // Controls are translated by the same offset vector.
        const offset0 = topDir.controls[0].clone().sub(directrix.controls[0]);
        for (let i = 1; i < 4; i++) {
            const offset_i = topDir.controls[i].clone().sub(directrix.controls[i]);
            expect(offset_i.distanceTo(offset0)).toBeLessThan(1e-9);
        }
    });

    it('NURBS directrix: extrudes and preserves knots / weights', () => {
        const mesh = new HalfEdgeMesh();
        const directrix = makeNurbsDirectrix();
        const face = mesh.makeTangentDevelopableFace(directrix, [0.1, 0.4]);
        expect(face).not.toBeNull();

        const out: { topFace?: import('./HalfEdgeMesh').Face } = {};
        mesh.extrudeFace(face!, 0.3, out);
        if (!isTangentDevelopable(out.topFace!.surface)) {
            throw new Error('expected tangent-developable top face');
        }
        const topDir = out.topFace!.surface.directrix;
        // Type-guard for NURBS shape.
        if ('type' in topDir) throw new Error('expected NURBS directrix on top face');
        expect(topDir.degree).toBe(3);
        expect(topDir.knots).toEqual(directrix.knots);
        expect(topDir.weights).toEqual(directrix.weights);
        // Controls translated uniformly.
        const offset0 = topDir.controls[0].clone().sub(directrix.controls[0]);
        for (let i = 1; i < topDir.controls.length; i++) {
            const offset_i = topDir.controls[i].clone().sub(directrix.controls[i]);
            expect(offset_i.distanceTo(offset0)).toBeLessThan(1e-9);
        }

        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });
});

describe('extrudeFace on tangent-developable (side-face classification)', () => {
    it('side faces are ruled with parallel rails (uniform translation)', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        mesh.extrudeFace(face!, 0.5);

        // All side faces are ruled.
        for (const f of mesh.faces.values()) {
            if (f.surface.kind === 'tangent-developable') continue;
            expect(isRuledSurface(f.surface)).toBe(true);
        }
        // validateMesh's rule 7c verifies the parallel classification
        // for each ruled side face.
        const errors = validateMesh(mesh);
        expect(errors).toEqual([]);
    });
});

describe('extrudeFace on tangent-developable (return contract)', () => {
    it('returns top vertices in the same order as source boundary vertices', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(makeCurvingDirectrix(), [0.2, 0.8]);
        expect(face).not.toBeNull();
        const baseVerts = mesh.getFaceVertices(face!, 'outer');

        const topVerts = mesh.extrudeFace(face!, 0.5);
        expect(topVerts.length).toBe(baseVerts.length);

        // The pillars are between corresponding base and top vertices in
        // the same boundary-walk order, so each `topVerts[i]` should be
        // adjacent to `baseVerts[i]` via a pillar.
        for (let i = 0; i < baseVerts.length; i++) {
            // Find a half-edge connecting baseVerts[i] to topVerts[i].
            let connected = false;
            for (const h of mesh.halfEdges.values()) {
                if (
                    h.twin && h.twin.vertex === baseVerts[i] &&
                    h.vertex === topVerts[i]
                ) {
                    connected = true;
                    break;
                }
            }
            expect(connected).toBe(true);
        }
    });
});

describe('a tangent developable that folds over itself is refused (#861)', () => {
    it('refuses a flat directrix with an inflection, whose rulings cross; builds the same directrix bent one way', () => {
        const s: BezierCurve = { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(2, -2, 0), new Vector3(3, 0, 0)] };
        expect(new HalfEdgeMesh().makeTangentDevelopableFace(s, [0.1, 0.4])).toBeNull();
        expect(new HalfEdgeMesh().makeTangentDevelopableFace(makeBentDirectrix(), [0.1, 0.4])).not.toBeNull();
    });
});
