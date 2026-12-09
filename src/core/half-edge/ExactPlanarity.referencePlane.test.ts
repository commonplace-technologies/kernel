/**
 * ADR-083 Phase 1 (Family 1) degenerate-input regression — the
 * ill-conditioned FITTED plane.
 *
 * `ExactPlanarity.nearCollinearTriple.test.ts` closed the
 * exact-zero ESCAPE at the sites that measure against a Newell /
 * passed-in plane. More sites used the reference triple's plane AS
 * the fitted plane itself — `PlanarPolicy.facePlane` and
 * `RuledSurface.isEffectivelyPlanar` (and the auto-fold gate, since
 * removed with the auto-fold)
 * — and picked that triple with the first-hit `sin(θ) > 1e-9` walk. A
 * near-collinear lead `(0,0,0) (1,0,0) (2,0,ε)` spans `y = 0`,
 * perpendicular to a face lying in `z ≈ 0`, so:
 *
 *   - in-plane corners such as `(2,2,0)` measured ~2 units off plane,
 *     so a nearly flat face was judged non-planar ("curved");
 *   - PlanarPolicy flagged in-plane vertex moves as out of plane, and
 *     permitted a move to `(0.5, 0, -500)` because it lands on `y = 0`.
 *
 * The fix (`selectWellConditionedTriple`) spans the plane with a
 * diameter pair plus the corner farthest from its line.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { analyzeEditOnFace } from './FaceKindInvariantPolicy';
import { isEffectivelyPlanar } from './RuledSurface';
import {
    selectNonDegenerateTriple,
    selectWellConditionedTriple,
} from '../math/NonDegenerateTriple';


/** 2 × 2 pentagon led by a near-collinear triple lifted by `lift`. */
function leadLiftedPentagon(lift: number): Vector3[] {
    return [
        new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, lift),
        new Vector3(2, 2, 0), new Vector3(0, 2, 0),
    ];
}

/**
 * Author a real pentagon, then overwrite its loop positions in
 * `getFaceVertices` walk order, so the given lead triple is the one the
 * old walk picked (the pattern `ExactPlanarity.collinearTriple.test.ts`
 * uses).
 */
function authoredFace(positions: Vector3[], kind: 'planar' | 'ruled'): { mesh: HalfEdgeMesh; face: Face; loop: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(2, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(2, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(1, 1.5, 0));
    const { vertex: v5 } = mesh.makeEdgeVertex(v4, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v5, v1);
    expect(mesh.faces.size).toBe(1);
    const face = Array.from(mesh.faces.values())[0];
    const loop = mesh.getFaceVertices(face);
    expect(loop.length).toBe(positions.length);
    loop.forEach((v, i) => v.position.copy(positions[i]));
    if (kind === 'planar') {
        face.surface = { kind: 'planar' };
    } else {
        // Straight rails on two opposite loop edges (the only rail
        // property `isEffectivelyPlanar` reads before the plane fit).
        const hes = mesh.getFaceHalfEdges(face);
        face.surface = { kind: 'ruled', railA: hes[0], railB: hes[2] } as Face['surface'];
    }
    return { mesh, face, loop };
}

describe('selectWellConditionedTriple', () => {
    it("spans the face's plane where the first-hit walk spans a perpendicular one", () => {
        const positions = leadLiftedPentagon(0.001);
        const cross = (t: [Vector3, Vector3, Vector3]): Vector3 =>
            new Vector3().subVectors(t[1], t[0]).cross(new Vector3().subVectors(t[2], t[0])).normalize();
        // The old walk accepts the steep lead (normal ≈ ±y)…
        expect(Math.abs(cross(selectNonDegenerateTriple(positions)!).y)).toBeGreaterThan(0.99);
        // …the well-conditioned triple spans z ≈ 0.
        expect(Math.abs(cross(selectWellConditionedTriple(positions)!).z)).toBeGreaterThan(0.999);
    });

    it('returns the triple in loop order, by reference', () => {
        const positions = leadLiftedPentagon(0);
        const tri = selectWellConditionedTriple(positions)!;
        const idx = tri.map((p) => positions.indexOf(p));
        expect(idx.every((i) => i >= 0)).toBe(true);
        expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    });

    it('returns null for collinear, coincident and < 3 positions', () => {
        const line = [0, 1, 2, 3].map((x) => new Vector3(x, 0, 0));
        expect(selectWellConditionedTriple(line)).toBeNull();
        expect(selectWellConditionedTriple([1, 2, 3].map(() => new Vector3(4, 5, 6)))).toBeNull();
        expect(selectWellConditionedTriple(line.slice(0, 2))).toBeNull();
    });

    it('is scale-invariant', () => {
        for (const s of [1e-4, 1, 1e4]) {
            const positions = leadLiftedPentagon(0.001).map((p) => p.clone().multiplyScalar(s));
            expect(selectWellConditionedTriple(positions)).not.toBeNull();
        }
    });
});

describe('PlanarPolicy — near-collinear leading triple', () => {
    // Lift ≪ TOLERANCES.facePlanarity (1e-6) so the face is planar to the
    // legacy absolute tolerance too; sin(θ) of the lead ≈ 5e-8 still
    // clears the 1e-9 walk, which picked the plane y = 0.
    const lift = 1e-7;

    it(`an in-plane corner move is permitted (was confirm)`, () => {
        const { mesh, face, loop } = authoredFace(leadLiftedPentagon(lift), 'planar');
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: loop[3], delta: new Vector3(0, 1, 0) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
    });

    it(`a move 500 units below the face onto y = 0 is confirmed (was permit)`, () => {
        const { mesh, face, loop } = authoredFace(leadLiftedPentagon(lift), 'planar');
        // (1, 0, 0) → (0.5, 0, -500): exactly on the lead triple's plane.
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: loop[1], delta: new Vector3(-0.5, 0, -500) },
            mesh,
        );
        expect(result.permitted).toBe('confirm');
        expect(result.brokenInvariants[0]?.magnitude).toBeGreaterThan(499);
    });

    it('an exactly planar face keeps the exact escape for an in-plane move', () => {
        const { mesh, face, loop } = authoredFace(leadLiftedPentagon(0), 'planar');
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: loop[3], delta: new Vector3(0.3, 0.7, 0) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
    });
});

describe('RuledSurface.isEffectivelyPlanar — near-collinear leading triple', () => {
    it(`a straight-railed face ${1e-7} off flat is effectively planar (was curved)`, () => {
        const { mesh, face } = authoredFace(leadLiftedPentagon(1e-7), 'ruled');
        expect(isEffectivelyPlanar(mesh, face)).toBe(true);
    });

});
