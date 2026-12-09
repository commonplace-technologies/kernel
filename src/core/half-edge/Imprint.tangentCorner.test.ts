/**
 * A wire leaving a corner of a solid's face along a round tangent to the
 * side it meets lies in the face when the round bends away from it.
 *
 * NIST CTC 01: a pocket pushed up into a slotted part meets the end face
 * where a slot's inner side runs into a round. The pocket's wall cuts the
 * face up that side and on from the round's foot: a wire leaving the
 * corner straight on, along the round's own tangent. The wedge test at
 * that closed fan read the wire on the face's side and called it outside,
 * so the chord that closes the pocket's outline stayed a wire: the face
 * was not divided and the solid's Euler count went half-integer.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCurvedPolygonPrismShell } from './CuboidBuilder';
import { edgeCurveToJSON, type EdgeCurveJSON } from './EdgeCurve';
import { arcFromThreePoints } from '../math/ArcMath';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { imprint } from './Imprint';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

describe('a wire leaving along a tangent round, then a chord to the outline', () => {
    for (const s of [1, 1e-2, 40]) {
        it(`at size ${s}: the chord divides the face`, () => {
            const mesh = new HalfEdgeMesh();
            const P = (x: number, y: number, z = 0) => new Vector3(x * s, y * s, z * s);
            // A plate whose outline runs down the side x = 0 from a quarter
            // round (center (−0.5, 1), radius 0.5) tangent to it at (0, 1).
            const corners = [P(0, 0), P(1, 0), P(1, 1.75), P(1, 2), P(-2, 2), P(-2, 1.5), P(-0.5, 1.5), P(0, 1)];
            const line: EdgeCurveJSON = { type: 'line' };
            const round = edgeCurveToJSON(arcFromThreePoints(P(-0.5, 1.5), P(-0.5 + 0.5 * Math.SQRT1_2, 1 + 0.5 * Math.SQRT1_2), P(0, 1)));
            const curves = corners.map((_, i) => (i === 6 ? round : line));
            addCurvedPolygonPrismShell(mesh, corners, curves, 0.5 * s);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            const cap = [...mesh.faces.values()].find((f) => f.surface.kind === 'planar'
                && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) <= 1e-9 * s))!;
            expect(cap).toBeDefined();
            const faces0 = mesh.faces.size;
            const live = (): Face[] => [...mesh.faces.values()].filter((f) => f === cap || f.surface.kind === 'planar');
            // The wall's foot: from inside the face down onto the corner.
            imprint(mesh, [{ curve: { type: 'line' }, start: P(0, 1.75), end: P(0, 1) }], live());
            expect(mesh.faces.size).toBe(faces0);
            // The chord from its top to the outline closes a piece.
            imprint(mesh, [{ curve: { type: 'line' }, start: P(0, 1.75), end: P(1, 1.75) }], live());
            expect(mesh.faces.size).toBe(faces0 + 1);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        });
    }
});
