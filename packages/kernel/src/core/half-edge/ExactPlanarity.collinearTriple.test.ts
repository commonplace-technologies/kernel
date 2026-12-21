/**
 * ADR-083 Phase 1 (Family 1) degenerate-input regression — the
 * collinear reference triple.
 *
 * The exact-sign planarity gates shipped in an earlier change seeded
 * `orient3d` with the loop's FIRST THREE vertices. With a collinear
 * triple (a T-vertex from `splitEdge` or the ADR-083 Family-4
 * edge-interior weld leading the loop), `orient3d(v0, v1, v2, p)` is
 * identically ±0 for EVERY `p` (two dependent rows in the determinant),
 * so every vertex took the "exactly coplanar" skip and a grossly
 * non-planar loop was declared planar. (The auto-fold gate, since
 * removed with the auto-fold, shared the hole in its legacy branch.)
 *
 * The fix routes every gate through
 * `selectNonDegenerateTriple` (packages/kernel/src/core/math/NonDegenerateTriple.ts) —
 * the `sin(θ)` degeneracy walk extracted from `PlanarPolicy.facePlane`
 * — falling back to the distance-band-only check when the loop has no
 * non-collinear triple at all.
 *
 * Canonical repro: a pentagon whose bottom edge carries a T-vertex
 * (corners (0,0,0), (1,0,0), (2,0,0) — collinear) and whose remaining
 * corners sit ±0.5 out of plane — ~16× the 1% scale-relative planarity
 * band, and 5 orders past the old absolute tolerances.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { isFaceOuterLoopPlanar, pointInFaceTrimmedTriState } from './PointLocation';
import { isLoopPlanar } from './MeshValidator';
import { selectNonDegenerateTriple } from '../math/NonDegenerateTriple';

/** Pentagon with a collinear leading triple, grossly NON-planar. */
function nonPlanarPentagon(): Vector3[] {
    return [
        new Vector3(0, 0, 0),
        new Vector3(1, 0, 0), // T-vertex: collinear with its neighbors
        new Vector3(2, 0, 0),
        new Vector3(2, 1, 0.5),
        new Vector3(0, 1, -0.5),
    ];
}

/** Same T-vertex pentagon, genuinely planar (all z = 0). */
function planarPentagon(): Vector3[] {
    return [
        new Vector3(0, 0, 0),
        new Vector3(1, 0, 0),
        new Vector3(2, 0, 0),
        new Vector3(2, 1, 0),
        new Vector3(0, 1, 0),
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

/**
 * Minimal mesh stub for the PointLocation gates: a single planar-surface
 * face whose outer loop is `positions`, with straight (line-curve)
 * half-edges. Mirrors the shape `isFaceOuterLoopPlanar` /
 * `pointInPlanarFaceTriState` actually consume.
 */
function stubFace(positions: Vector3[]): { mesh: HalfEdgeMesh; face: Face } {
    const verts = positions.map((position) => ({ position }));
    const halfEdges = positions.map((_, i) => {
        const origin = positions[i];
        const dest = positions[(i + 1) % positions.length];
        return {
            curve: { type: 'line' },
            vertex: { position: dest },
            twin: { vertex: { position: origin } },
        };
    }) as unknown as HalfEdge[];
    const mesh = {
        getFaceVertices: () => verts,
        getFaceHalfEdges: () => halfEdges,
        computePathNormal: (vs: { position: Vector3 }[]) =>
            newellNormal(vs.map((v) => v.position)),
    } as unknown as HalfEdgeMesh;
    const face = { surface: { kind: 'planar' }, innerLoops: [] } as unknown as Face;
    return { mesh, face };
}


describe('selectNonDegenerateTriple', () => {
    it('skips a collinear leading pair and returns the first spanning triple', () => {
        const p = nonPlanarPentagon();
        const tri = selectNonDegenerateTriple(p);
        expect(tri).not.toBeNull();
        // (p0, p1, p2) is collinear, so the walk lands on (p0, p2, p3).
        expect(tri![0]).toBe(p[0]);
        expect(tri![1]).toBe(p[2]);
        expect(tri![2]).toBe(p[3]);
    });

    it('returns the leading triple untouched when it already spans', () => {
        const p = planarPentagon().slice(2); // (2,0,0), (2,1,0), (0,1,0)
        const tri = selectNonDegenerateTriple(p);
        expect(tri).toEqual([p[0], p[1], p[2]]);
    });

    it('returns null for a fully collinear loop and for < 3 positions', () => {
        const line = [
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(3, 0, 0),
        ];
        expect(selectNonDegenerateTriple(line)).toBeNull();
        expect(selectNonDegenerateTriple(line.slice(0, 2))).toBeNull();
        expect(selectNonDegenerateTriple([])).toBeNull();
    });
});

describe('isFaceOuterLoopPlanar — collinear leading triple (PointLocation)', () => {
    it('rejects the non-planar pentagon (was falsely planar pre-fix)', () => {
        const { mesh, face } = stubFace(nonPlanarPentagon());
        expect(isFaceOuterLoopPlanar(mesh, face, 1e-6)).toBe(false);
    });

    it('still accepts the genuinely planar T-vertex pentagon', () => {
        const { mesh, face } = stubFace(planarPentagon());
        expect(isFaceOuterLoopPlanar(mesh, face, 1e-6)).toBe(true);
    });
});

describe('pointInPlanarFaceTriState — collinear leading triple (PointLocation)', () => {
    // Centroid-ish sample: inside the pentagon's 2D projection, so the
    // pre-fix code (every planarity check skipped via orient3d ≡ 0)
    // fell through to the 2D point-in-polygon test and answered
    // 'inside' for a face 0.5 world-units out of plane.
    const query = new Vector3(1, 0.5, 0);

    it('non-planar pentagon is rejected as outside (was inside pre-fix)', () => {
        const { mesh, face } = stubFace(nonPlanarPentagon());
        expect(pointInFaceTrimmedTriState(mesh, query, face)).toBe('outside');
    });

    it('planar T-vertex pentagon still contains its centroid', () => {
        const { mesh, face } = stubFace(planarPentagon());
        expect(pointInFaceTrimmedTriState(mesh, query, face)).toBe('inside');
    });
});

describe('isLoopPlanar — collinear leading triple (MeshValidator H4 gate)', () => {
    it('rejects the non-planar pentagon (was falsely planar pre-fix)', () => {
        const positions = nonPlanarPentagon();
        const verts = positions.map((position) => ({ position }));
        expect(isLoopPlanar(verts, newellNormal(positions))).toBe(false);
    });

    it('still accepts the genuinely planar T-vertex pentagon', () => {
        const positions = planarPentagon();
        const verts = positions.map((position) => ({ position }));
        expect(isLoopPlanar(verts, newellNormal(positions))).toBe(true);
    });
});
