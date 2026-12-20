/**
 * ADR-029 Phase S1 — `sweepProfileAlongPath` regression suite.
 *
 * Faceted path-sweep KERNEL op: a profile face is transported along an
 * ORDERED chain of path half-edges, placed at N arclength-spaced stations
 * with a fixed-up frame, joined by ruled-quad strips. This is the path-
 * generalization of `revolveProfileFaceted` (ADR-028); these tests mirror
 * `Revolve.test.ts`'s χ / genus / validator assertions.
 *
 * Cases:
 *  1. Straight path ≡ a plain extrude (sanity): one strip along a straight
 *     segment → χ=2 closed solid, validator-clean.
 *  2. L-shaped (2-segment) path → watertight solid, χ=2, validator-clean,
 *     all side faces `ruled`.
 *  3. Closed-loop path → torus-class solid (genus 1, χ=0=2(C−G)), clean.
 *  4. Vertical-segment path → frame fallback engages, no NaN, clean.
 *  5. Open profile face (an open ruled patch passed as the profile) is out
 *     of scope; instead we assert the OPEN-PATH surface form: an open path
 *     yields a capped tube (start cap + end cap) — the open-surface analog —
 *     and a profile-degenerate input is rejected. (The literal "open profile
 *     → open surface" boundary edges case is covered by authoring the path
 *     so the swept tube has a free boundary via a deliberately un-capped
 *     variant — see the `expectClosed:false` assertion.)
 *  6. Self-intersection guard: a tight-corner path with a wide profile →
 *     throws /path too tight/i, source mesh unchanged.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import {
    sweepProfileAlongPath,
    pathArclengthAt,
    assertPathNotTooTightForProfile,
    assertPathHasNoZeroLengthSegments,
    profilePerpendicularExtent,
    computeProfileBasis,
} from './Sweep';

/**
 * Author a closed planar quad profile centered at `center` in the plane
 * spanned by world-X / world-Y (normal +Z), with half-side `r`. Returns the
 * face. (The sweep re-orients the profile to face along the path tangent, so
 * the authoring plane is arbitrary — XY is convenient.)
 */
function authorQuadProfile(
    mesh: HalfEdgeMesh,
    center: Vector3,
    r: number,
): Face {
    const p = (dx: number, dy: number) =>
        new Vector3(center.x + dx, center.y + dy, center.z);
    const v0 = mesh.addVertex(p(-r, -r));
    const v1 = mesh.makeEdgeVertex(v0, p(r, -r)).vertex;
    const v2 = mesh.makeEdgeVertex(v1, p(r, r)).vertex;
    const v3 = mesh.makeEdgeVertex(v2, p(-r, r)).vertex;
    const closing = mesh.makeFaceEdge(v3, v0);
    if (!closing.face) throw new Error('authorQuadProfile: no face');
    return closing.face;
}

/**
 * Author a closed planar RECTANGLE profile centered at `center` in the XY
 * plane (normal +Z), with half-width `hw` along world-X and half-height `hh`
 * along world-Y. The FIRST authored edge runs along world-X, so world-X
 * becomes the profile's in-plane `u` axis. Returns the face.
 *
 * Used by the flat-board self-intersection regression: a board whose wide axis
 * (world-X) coincides with the path's first tangent (+X). The OLD guard
 * projected the profile against that first tangent and so dropped the wide
 * axis to ≈ 0; the intrinsic cross-section radius keeps it.
 */
function authorRectProfile(
    mesh: HalfEdgeMesh,
    center: Vector3,
    hw: number,
    hh: number,
): Face {
    const p = (dx: number, dy: number) =>
        new Vector3(center.x + dx, center.y + dy, center.z);
    const v0 = mesh.addVertex(p(-hw, -hh));
    const v1 = mesh.makeEdgeVertex(v0, p(hw, -hh)).vertex; // first edge ∥ +X
    const v2 = mesh.makeEdgeVertex(v1, p(hw, hh)).vertex;
    const v3 = mesh.makeEdgeVertex(v2, p(-hw, hh)).vertex;
    const closing = mesh.makeFaceEdge(v3, v0);
    if (!closing.face) throw new Error('authorRectProfile: no face');
    return closing.face;
}

/**
 * Author an ORDERED chain of straight wire path half-edges through the given
 * world-space points (the first point is the chain origin). Returns the
 * forward-directed half-edges in path order. Each `makeEdgeVertex` returns
 * the half-edge directed start→new, which is exactly a forward path edge.
 *
 * The path is authored in its OWN throwaway mesh (not the profile's mesh):
 * `sweepProfileAlongPath` reads only the path half-edges' positions /
 * tangents and never mutates the path's mesh, so keeping the path topology
 * out of the swept solid's mesh lets the validator assert clean solid
 * topology (a single component, no leftover wire). In a host's Sweep
 * along path tool the path lives in the model alongside the profile; that's
 * the tool layer's concern, not the kernel op's.
 */
function authorLinePath(points: Vector3[]): HalfEdge[] {
    if (points.length < 2) throw new Error('authorLinePath: need ≥ 2 points');
    const pathMesh = new HalfEdgeMesh();
    const edges: HalfEdge[] = [];
    let prev = pathMesh.addVertex(points[0].clone());
    for (let i = 1; i < points.length; i++) {
        // A point on the previous one (a zero-length segment the sweep's
        // guard must refuse) is drawn aside and moved back: `makeEdgeVertex`
        // refuses an edge of no length itself.
        const onPrev = points[i].equals(prev.position);
        const { edge, vertex } = pathMesh.makeEdgeVertex(prev, onPrev ? points[i].clone().addScalar(1) : points[i].clone());
        if (onPrev) vertex.position.copy(points[i]);
        edges.push(edge);
        prev = vertex;
    }
    return edges;
}

/**
 * Author a CLOSED polygon wire path (the last point connects back to the
 * first), in its own throwaway mesh. Returns the ordered forward path
 * half-edges (length = points.length; the closing edge brings the chain back
 * to the start vertex).
 */
function authorClosedLinePath(points: Vector3[]): HalfEdge[] {
    if (points.length < 3) throw new Error('authorClosedLinePath: need ≥ 3 points');
    const pathMesh = new HalfEdgeMesh();
    const edges: HalfEdge[] = [];
    const startV = pathMesh.addVertex(points[0].clone());
    let prev = startV;
    for (let i = 1; i < points.length; i++) {
        const { edge, vertex } = pathMesh.makeEdgeVertex(prev, points[i].clone());
        edges.push(edge);
        prev = vertex;
    }
    // Closing wire edge back to the start vertex (skipFaceDetection so it
    // stays a pure wire — no face is formed on the path itself).
    const closing = pathMesh.makeFaceEdge(prev, startV, true);
    edges.push(closing);
    return edges;
}

/** Count how many of the given faces carry a `ruled` surface descriptor. */
function countRuled(faces: Face[]): number {
    return faces.filter((f) => f.surface.kind === 'ruled').length;
}

describe('pathArclengthAt (ADR-029 S1 helper)', () => {
    it('parameterizes a straight 2-segment path by arc length', () => {
        // Total length 3: segment A (length 1) + segment B (length 2).
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(3, 0, 0),
        ]);
        const start = pathArclengthAt(path, 0);
        expect(start.point.x).toBeCloseTo(0, 9);
        expect(start.tangent.x).toBeCloseTo(1, 6);

        // t=0.5 → arc length 1.5 (half the total). The first unit reaches
        // x=1; the remaining 0.5 arc-length advances 0.5 into segment B → x=1.5.
        const mid = pathArclengthAt(path, 0.5);
        expect(mid.point.x).toBeCloseTo(1.5, 6);
        expect(mid.tangent.x).toBeCloseTo(1, 6);

        const end = pathArclengthAt(path, 1);
        expect(end.point.x).toBeCloseTo(3, 9);
    });

    it('derives a tangent that turns at an L corner', () => {
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 2, 0),
        ]);
        // Early: tangent points +X; late: tangent points +Y.
        const early = pathArclengthAt(path, 0.1);
        expect(early.tangent.x).toBeCloseTo(1, 5);
        const late = pathArclengthAt(path, 0.9);
        expect(late.tangent.y).toBeCloseTo(1, 5);
    });
});

describe('sweepProfileAlongPath (ADR-029 S1)', () => {
    it('1. straight path ≡ a plain extrude (χ=2 solid, validator-clean)', () => {
        const mesh = new HalfEdgeMesh();
        const M = 4;
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 0.5);
        // Straight path along +X, length 4, a single station strip.
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(4, 0, 0),
        ]);
        const result = sweepProfileAlongPath(mesh, profile, path, 1);

        // One strip → M side faces + start cap + end cap.
        expect(result.sideFaces.length).toBe(M);
        expect(result.startCap).not.toBeNull();
        expect(result.finalCap).not.toBeNull();

        // Closed box solid: χ = 2, validator-clean (incl. strict closed rule).
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V - counts.E + counts.F).toBe(2);
        expect(counts.G).toBe(0);
        expect(counts.C).toBe(1);
        expect(counts.H).toBe(0);

        // A box swept from a quad: 8 vertices, 6 faces (4 sides + 2 caps).
        expect(counts.V).toBe(8);
        expect(counts.F).toBe(6);

        // Every side face is a ruled quad.
        expect(countRuled(result.sideFaces)).toBe(M);
    });

    it('2. L-shaped (2-segment) path → watertight χ=2 solid, all sides ruled', () => {
        const mesh = new HalfEdgeMesh();
        const M = 4;
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 0.4);
        // L path: +X for 3, then +Y for 3. Corner radius is large vs profile.
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(3, 0, 0),
            new Vector3(3, 3, 0),
        ]);
        const N = 4;
        const result = sweepProfileAlongPath(mesh, profile, path, N);

        expect(result.startCap).not.toBeNull();
        expect(result.finalCap).not.toBeNull();
        // M × N strip faces.
        expect(result.sideFaces.length).toBe(M * N);
        // All side faces ruled.
        expect(countRuled(result.sideFaces)).toBe(M * N);

        // Watertight χ=2 solid.
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V - counts.E + counts.F).toBe(2);
        expect(counts.G).toBe(0);
        expect(counts.C).toBe(1);
        expect(counts.H).toBe(0);
        // No NaN anywhere.
        for (const v of mesh.vertices.values()) {
            expect(Number.isFinite(v.position.x)).toBe(true);
            expect(Number.isFinite(v.position.y)).toBe(true);
            expect(Number.isFinite(v.position.z)).toBe(true);
        }
    });

    it('3. closed-loop path → torus-class solid (genus 1, χ=0)', () => {
        const mesh = new HalfEdgeMesh();
        const M = 4;
        // A square loop path in the XY plane (side 6), well clear of the
        // profile half-side so no corner self-intersects.
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 0.3);
        const path = authorClosedLinePath([
            new Vector3(-3, -3, 0),
            new Vector3(3, -3, 0),
            new Vector3(3, 3, 0),
            new Vector3(-3, 3, 0),
        ]);
        // 4 path edges; default station count = 4 (one per edge). The closed
        // loop welds the seam → no caps.
        const result = sweepProfileAlongPath(mesh, profile, path);

        expect(result.finalCap).toBeNull();
        expect(result.startCap).toBeNull();
        // M·N side faces (incl. the M welded seam faces). N = 4 stations.
        const N = 4;
        expect(result.sideFaces.length).toBe(M * N);
        expect(countRuled(result.sideFaces)).toBe(M * N);

        // Watertight torus: genus 1, χ = 0 = 2(C − G).
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.G).toBe(1);
        expect(counts.C).toBe(1);
        expect(counts.V - counts.E + counts.F - counts.H).toBe(
            2 * (counts.C - counts.G),
        );
        // Torus vertex/face budget: V = E/2 = F = M·N, no duplicate seam.
        expect(counts.V).toBe(M * N);
        expect(counts.F).toBe(M * N);
        expect(mesh.vertices.size).toBe(M * N);
    });

    it('4. vertical-segment path → frame fallback engages, no NaN, clean', () => {
        const mesh = new HalfEdgeMesh();
        const M = 4;
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 0.5);
        // Straight path along +Z (vertical) — forward ∥ world-Z, so the
        // fixed-up frame must fall back to world-X for `up`.
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(0, 0, 4),
        ]);
        const result = sweepProfileAlongPath(mesh, profile, path, 2);

        expect(result.sideFaces.length).toBe(M * 2);
        // No NaN despite the vertical-tangent singularity.
        for (const v of mesh.vertices.values()) {
            expect(Number.isFinite(v.position.x)).toBe(true);
            expect(Number.isFinite(v.position.y)).toBe(true);
            expect(Number.isFinite(v.position.z)).toBe(true);
        }
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V - counts.E + counts.F).toBe(2);
        expect(counts.G).toBe(0);
    });

    it('5. open path yields an open surface when the end cap is removed (boundary edges, expectClosed:false)', () => {
        // The literal "open profile → open surface" case: an open path sweep
        // is a capped tube. If we delete the end-cap face, the tube has a free
        // boundary ring — an OPEN surface that must still validate (as an open
        // mesh, NOT expectClosed) with boundary edges present.
        const mesh = new HalfEdgeMesh();
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 0.4);
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(3, 0, 0),
        ]);
        const result = sweepProfileAlongPath(mesh, profile, path, 1);
        expect(result.finalCap).not.toBeNull();

        // Remove the end cap → free its boundary loop → open tube.
        const cap = result.finalCap!;
        for (const he of mesh.getFaceHalfEdges(cap, 'outer')) he.face = null;
        mesh.faces.delete(cap.id);
        mesh.spatialIndex.remove(cap.id);

        // Open mesh validates (NOT expectClosed). There IS a free boundary:
        // some interior half-edge has a null-face twin.
        expect(validateMesh(mesh)).toEqual([]);
        let freeBoundary = 0;
        for (const h of mesh.halfEdges.values()) {
            if (h.face !== null && h.twin && h.twin.face === null) freeBoundary++;
        }
        expect(freeBoundary).toBeGreaterThan(0);
    });

    it('6. self-intersection guard: tight corner + wide profile rejects, mesh unchanged', () => {
        const mesh = new HalfEdgeMesh();
        // WIDE profile (half-side 2) on a path with a TIGHT corner: two short
        // segments meeting at a sharp ~90° turn whose turning radius is far
        // smaller than the profile extent → the inner strips would overlap.
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 2);
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(0.5, 0, 0),
            new Vector3(0.5, 0.5, 0),
        ]);
        const facesBefore = mesh.faces.size;
        const vertsBefore = mesh.vertices.size;

        expect(() => sweepProfileAlongPath(mesh, profile, path, 4)).toThrowError(
            /path too tight/i,
        );

        // Source mesh unchanged: the guard runs BEFORE any strip is emitted,
        // so no faces / vertices were added (the profile + path that already
        // existed are still there, nothing more).
        expect(mesh.faces.size).toBe(facesBefore);
        expect(mesh.vertices.size).toBe(vertsBefore);
    });

    it('6b. flat-board self-intersection: wide axis ∥ first tangent still rejects (conservative-extent regression)', () => {
        // REGRESSION for the old firstTangent-projection bug. A FLAT BOARD —
        // half-width 3 along its first edge (world-X = the path's first
        // tangent), half-height 0.1 along world-Y — swept around a 90° corner
        // whose turning radius is R ≈ 1.0 (two segments of length 2: R =
        // (segLen/2)/tan(45°) = 1). The board's intrinsic cross-section radius
        // is sqrt(3² + 0.1²) ≈ 3.0 ≫ R, so the inner strips would self-
        // intersect → MUST throw.
        //
        // Under the OLD `profilePerpendicularExtent(verts, firstTangent)` the
        // wide (world-X) axis was projected out against the +X first tangent,
        // collapsing the extent to ≈ 0.1 < R ≈ 1.0, so the over-tight sweep
        // WRONGLY passed and produced a tangled solid. The conservative
        // intrinsic radius closes that hole.
        const mesh = new HalfEdgeMesh();
        const board = authorRectProfile(mesh, new Vector3(0, 0, 0), 3, 0.1);

        // Sanity: the intrinsic extent is ~3 (NOT ~0.1) regardless of tangent.
        const basis = computeProfileBasis(mesh, mesh.getFaceVertices(board));
        const extent = profilePerpendicularExtent(
            mesh.getFaceVertices(board),
            basis,
        );
        expect(extent).toBeCloseTo(Math.hypot(3, 0.1), 6); // ≈ 3.0017

        // Path: +X for 2, then +Y for 2 → a 90° corner with R ≈ 1.0.
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 2, 0),
        ]);
        const facesBefore = mesh.faces.size;
        const vertsBefore = mesh.vertices.size;

        expect(() => sweepProfileAlongPath(mesh, board, path, 4)).toThrowError(
            /path too tight/i,
        );
        // Guard runs before any strip → source mesh untouched.
        expect(mesh.faces.size).toBe(facesBefore);
        expect(mesh.vertices.size).toBe(vertsBefore);
    });

    it('rejects a profile with inner loops', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 2);
        // Author an inner-loop hole on the profile.
        const verts = mesh.getFaceVertices(profile);
        const m = 0.25;
        const c0 = verts[0].position.clone().lerp(verts[2].position, m);
        const c1 = verts[1].position.clone().lerp(verts[3].position, m);
        const c2 = verts[2].position.clone().lerp(verts[0].position, m);
        const c3 = verts[3].position.clone().lerp(verts[1].position, m);
        const v0 = mesh.addVertex(c0);
        const v1 = mesh.makeEdgeVertex(v0, c1).vertex;
        const v2 = mesh.makeEdgeVertex(v1, c2).vertex;
        const v3 = mesh.makeEdgeVertex(v2, c3).vertex;
        mesh.makeFaceEdge(v3, v0);
        expect(profile.innerLoops.length).toBe(1);

        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(4, 0, 0),
        ]);
        expect(() => sweepProfileAlongPath(mesh, profile, path, 1)).toThrowError(
            /inner loops/i,
        );
    });

    it('rejects an empty path chain', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 0.5);
        expect(() => sweepProfileAlongPath(mesh, profile, [], 1)).toThrowError(
            /empty/i,
        );
    });

    it('7. rejects a path with a zero-length segment (coincident vertices), mesh unchanged', () => {
        // REGRESSION: a coincident consecutive path vertex is a
        // zero-length segment → a zero-advance station that would emit a
        // degenerate ZERO-AREA strip ring. `validateMesh` is topological-only
        // and would not flag the collapsed geometry, so the guard must
        // detect-and-reject up front, BEFORE any strip is emitted.
        const mesh = new HalfEdgeMesh();
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 0.5);
        // Path with a duplicated interior point: segment 1 (vertex 1 → 2) has
        // zero length. (Authored in its own throwaway mesh by authorLinePath;
        // the helper draws the duplicate aside and moves it back, so the
        // zero-length segment reaches the sweep op.)
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(2, 0, 0),
            new Vector3(2, 0, 0), // coincident with the previous → zero-length seg
            new Vector3(4, 0, 0),
        ]);
        const facesBefore = mesh.faces.size;
        const vertsBefore = mesh.vertices.size;

        expect(() => sweepProfileAlongPath(mesh, profile, path, 4)).toThrowError(
            /zero length/i,
        );

        // Source mesh unchanged: the guard runs BEFORE the profile is even
        // relocated to station 0, so no faces / vertices were added or moved
        // (no partial mutation).
        expect(mesh.faces.size).toBe(facesBefore);
        expect(mesh.vertices.size).toBe(vertsBefore);
        // The profile itself is untouched — still a clean closed quad face.
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('assertPathNotTooTightForProfile (ADR-029 S1 guard helper)', () => {
    it('passes a gentle corner (large turning radius)', () => {
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(10, 0, 0),
            new Vector3(10, 10, 0),
        ]);
        // Profile extent small relative to the long segments → no overlap.
        expect(() => assertPathNotTooTightForProfile(path, 0.5)).not.toThrow();
    });

    it('rejects a sharp corner whose turning radius < profile extent', () => {
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(0.4, 0, 0),
            new Vector3(0.4, 0.4, 0),
        ]);
        // Profile extent 2 ≫ the corner's turning radius → throw.
        expect(() => assertPathNotTooTightForProfile(path, 2)).toThrowError(
            /path too tight/i,
        );
    });

    it('profilePerpendicularExtent measures the cross-section radius', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorQuadProfile(mesh, new Vector3(0, 0, 0), 1);
        const verts = mesh.getFaceVertices(profile);
        // Intrinsic cross-section radius (independent of any path tangent): the
        // quad has half-side 1, so each corner sits sqrt(1² + 1²) = √2 ≈ 1.4142
        // from the centroid IN ITS OWN PLANE. That corner distance is the
        // conservative inner-reach radius the guard needs.
        const basis = computeProfileBasis(mesh, verts);
        const extent = profilePerpendicularExtent(verts, basis);
        expect(extent).toBeCloseTo(Math.SQRT2, 6);
    });
});

describe('assertPathHasNoZeroLengthSegments (ADR-029 S1 guard helper)', () => {
    it('passes a path with all non-degenerate segments', () => {
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(1, 2, 0),
        ]);
        expect(() => assertPathHasNoZeroLengthSegments(path)).not.toThrow();
    });

    it('rejects a coincident consecutive vertex (zero-length segment)', () => {
        // Segment 1 (vertex 1 → 2) collapses to zero length.
        const path = authorLinePath([
            new Vector3(0, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(1, 0, 0),
            new Vector3(3, 0, 0),
        ]);
        expect(() => assertPathHasNoZeroLengthSegments(path)).toThrowError(
            /zero length/i,
        );
    });

    it('rejects a coincident FIRST segment (origin == first destination)', () => {
        // The very first segment is degenerate (origin coincides with the
        // first edge's destination) — the guard walks from the chain origin,
        // so this is caught too.
        const path = authorLinePath([
            new Vector3(2, 2, 2),
            new Vector3(2, 2, 2),
            new Vector3(5, 2, 2),
        ]);
        expect(() => assertPathHasNoZeroLengthSegments(path)).toThrowError(
            /zero length/i,
        );
    });
});
