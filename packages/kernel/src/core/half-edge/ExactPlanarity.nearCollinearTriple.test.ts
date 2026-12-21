/**
 * ADR-083 Phase 1 (Family 1) degenerate-input regression — the
 * NEAR-collinear reference triple.
 *
 * The sibling suite (`ExactPlanarity.collinearTriple.test.ts`) closed the
 * EXACTLY collinear case by picking the reference triple with the
 * `sin(θ) > 1e-9` walk. That walk still accepts a triple that is only
 * nearly collinear, and such a triple spans a plane that can be steep
 * against the face: corners `(0,0,0) (1,0,0) (2,0,1e-7)` span `y = 0`,
 * perpendicular to a face lying in `z ≈ 0`. The gates skipped their
 * distance band whenever `orient3d` put a point EXACTLY on that plane, so
 *
 *   - `pointInPlanarFaceTriState` classified `(0.5, 0, -500)` as 'inside'
 *     a 2 × 2 pentagon (observed 2026-09-16, surfaced earlier), and
 *   - `isFaceOuterLoopPlanar` / `MeshValidator.isLoopPlanar` called a
 *     20 × 20 face planar with a corner a full unit (≈ 3.5 × the band)
 *     off its plane, because that corner also sits on `y = 0`.
 *
 * The fix (`selectExactPlaneTriple`) only lets the exact zero decide when
 * EVERY corner is exactly on the triple's plane — i.e. when that plane is
 * the face's plane. Otherwise every point is decided by the band.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { isFaceOuterLoopPlanar, pointInFaceTrimmedTriState } from './PointLocation';
import { isLoopPlanar } from './MeshValidator';
import { selectExactPlaneTriple, selectNonDegenerateTriple } from '../math/NonDegenerateTriple';

/** Author a face by edges, in the given corner order. */
function buildFace(corners: Vector3[]): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(corners[0]);
    let prev = v0;
    for (let i = 1; i < corners.length; i++) {
        prev = mesh.makeEdgeVertex(prev, corners[i]).vertex;
    }
    mesh.makeFaceEdge(prev, v0);
    expect(mesh.faces.size).toBe(1);
    return { mesh, face: Array.from(mesh.faces.values())[0] };
}

/**
 * 2 × 2 pentagon, ~planar (one corner lifted 1e-7, inside the
 * `FACE_PLANARITY_REL · L` band), near-collinear lead.
 */
function liftedPentagon(lift = 1e-7): Vector3[] {
    return [
        new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, lift),
        new Vector3(2, 2, 0), new Vector3(0, 2, 0),
    ];
}

/** Same pentagon, exactly planar, still led by a near-collinear triple. */
function exactPentagon(): Vector3[] {
    return [
        new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0.001, 0),
        new Vector3(2, 2, 0), new Vector3(0, 2, 0),
    ];
}

/**
 * 20 × 20 face whose bottom edge carries a near-collinear leading triple
 * and a spike corner `(3, 0, 1)` — exactly on the triple's `y = 0` plane,
 * a full unit off the face's plane. The remaining corners are within the
 * band, so only the escaped spike makes the loop non-planar.
 */
function spikedSquare(): Vector3[] {
    return [
        new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, 1e-7),
        new Vector3(3, 0, 1), new Vector3(4, 0, 0), new Vector3(20, 0, 0),
        new Vector3(20, 20, 0), new Vector3(0, 20, 0),
    ];
}

function newellNormal(positions: Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < positions.length; i++) {
        const a = positions[i];
        const b = positions[(i + 1) % positions.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.normalize();
}

/** Planar-surface stub over `positions` (the shape the planarity gate reads). */
function stubMesh(positions: Vector3[]): { mesh: HalfEdgeMesh; face: Face } {
    const verts = positions.map((position) => ({ position }));
    const mesh = {
        getFaceVertices: () => verts,
        computePathNormal: (vs: { position: Vector3 }[]) => newellNormal(vs.map((v) => v.position)),
    } as unknown as HalfEdgeMesh;
    const face = { surface: { kind: 'planar' }, innerLoops: [] } as unknown as Face;
    return { mesh, face };
}

describe('selectExactPlaneTriple', () => {
    it('rejects a near-collinear triple whose plane the loop does not lie in', () => {
        const positions = liftedPentagon();
        // The degeneracy walk accepts the steep leading triple…
        expect(selectNonDegenerateTriple(positions)).not.toBeNull();
        // …but it is not the loop's plane, so it is no exact oracle.
        expect(selectExactPlaneTriple(positions)).toBeNull();
    });

    it('returns the triple when every corner is exactly on its plane', () => {
        const positions = exactPentagon();
        expect(selectExactPlaneTriple(positions)).toEqual(selectNonDegenerateTriple(positions));
    });

    it('returns null for a collinear loop', () => {
        expect(selectExactPlaneTriple([
            new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, 0),
        ])).toBeNull();
    });
});

describe('pointInPlanarFaceTriState — near-collinear leading triple', () => {
    for (const z of [-5, -50, -500]) {
        it(`a point ${-z} units below the face, on the triple's plane, is outside (was inside)`, () => {
            const { mesh, face } = buildFace(liftedPentagon());
            expect(pointInFaceTrimmedTriState(mesh, new Vector3(0.5, 0, z), face)).toBe('outside');
        });
    }

    it('on-face points of the ~planar pentagon stay inside', () => {
        const { mesh, face } = buildFace(liftedPentagon());
        expect(pointInFaceTrimmedTriState(mesh, new Vector3(1, 1, 0), face)).toBe('inside');
        expect(pointInFaceTrimmedTriState(mesh, new Vector3(1, 1, 5e-8), face)).toBe('inside');
    });

    it('an exactly planar face keeps the exact escape — on-plane inside, far off-plane outside', () => {
        const { mesh, face } = buildFace(exactPentagon());
        expect(pointInFaceTrimmedTriState(mesh, new Vector3(1, 1, 0), face)).toBe('inside');
        expect(pointInFaceTrimmedTriState(mesh, new Vector3(0.5, 0, -500), face)).toBe('outside');
    });
});

describe('isFaceOuterLoopPlanar — near-collinear leading triple', () => {
    it('rejects a corner a unit off a 20 × 20 face that sits on the triple plane (was planar)', () => {
        const { mesh, face } = stubMesh(spikedSquare());
        expect(isFaceOuterLoopPlanar(mesh, face, 1e-6)).toBe(false);
    });

    it('the ~planar and exactly planar pentagons stay planar', () => {
        for (const positions of [liftedPentagon(), exactPentagon()]) {
            const { mesh, face } = stubMesh(positions);
            expect(isFaceOuterLoopPlanar(mesh, face, 1e-6)).toBe(true);
        }
    });
});

describe('decision 2026-10-16: these checks keep facePlanarity, as 1e-6 × size', () => {
    it('a 2 × 2 pentagon with a corner 0.001 off is not planar (the 1% band called it planar)', () => {
        const positions = liftedPentagon(0.001);
        const { mesh, face } = stubMesh(positions);
        expect(isFaceOuterLoopPlanar(mesh, face, 1e-6)).toBe(false);
        expect(isLoopPlanar(positions.map((position) => ({ position })), newellNormal(positions))).toBe(false);
    });

    it('a caller that asks for a looser band than facePlanarity keeps it', () => {
        const { mesh, face } = stubMesh(liftedPentagon(0.001));
        expect(isFaceOuterLoopPlanar(mesh, face, 0.01)).toBe(true);
    });
});

describe('isLoopPlanar — near-collinear leading triple (MeshValidator H4 gate)', () => {
    it('rejects the spiked square (was planar)', () => {
        const positions = spikedSquare();
        expect(isLoopPlanar(positions.map((position) => ({ position })), newellNormal(positions))).toBe(false);
    });

    it('the ~planar and exactly planar pentagons stay planar', () => {
        for (const positions of [liftedPentagon(), exactPentagon()]) {
            expect(isLoopPlanar(positions.map((position) => ({ position })), newellNormal(positions))).toBe(true);
        }
    });
});
