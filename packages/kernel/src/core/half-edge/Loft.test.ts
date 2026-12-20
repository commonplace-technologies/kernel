/**
 * ADR-027 Phase L1 — Loft Tool MVP kernel function.
 *
 * `loftFaceToProfile(mesh, face, targetPositions)` skins one existing
 * face (Profile A) to a list of target corner positions (Profile B),
 * producing a closed lofted shell with N ruled-quad side strips +
 * bottom cap + top cap.
 *
 * Internally uses `extrudeFace(face, 1e-9)` to create the strip topology
 * in one atomic kernel call, then repositions the top vertices to
 * Profile B's coordinates. This avoids the `sortEdgesAtVertex` slit-
 * promotion that would bite a naive multi-call `loftBetweenEdges`
 * sequence around a ring.
 *
 * Tests cover:
 *  1. Two parallel quad rings produce a closed cube-like lofted shell.
 *  2. Two parallel triangle rings produce a closed prism shell.
 *  3. Pentagon (5-gon) and hexagon (6-gon) rings.
 *  4. Tapered profiles (top smaller than bottom) — frustum.
 *  5. Twisted profiles (top rotated relative to bottom) — twisted prism.
 *  6. Profile with inner loops → rejection.
 *  7. Mismatched vertex counts → rejection.
 *  8. Fewer than 3 corners → rejection.
 *
 * ADR-027 Phase L5 (`loftFaceThroughProfiles`) tests follow in a second
 * `describe` block: lofting THROUGH a chain of 3+ profiles via the
 * "migrate-up chain" produces a closed watertight solid with NO internal
 * membrane faces at the interior stations (the load-bearing assertion is the
 * exact face count = `bottom(1) + k·N side strips + top(1)`), plus
 * same-axis-stacked / varying-profile cases and the rejection paths.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { loftFaceToProfile, loftFaceThroughProfiles } from './Loft';
import { toleranceContext } from '../ToleranceContext';
import { arcFromThreePoints } from '../math/ArcMath';

/**
 * Smallest face area in the mesh, computed via the Newell area of each
 * face's simple outer loop. Used by the degenerate-target regression
 * tests to assert that a SUCCESSFUL loft never authored a zero-area
 * strip (the failure mode the entry-point guard prevents), since
 * `validateMesh` is topological-only and would not catch it.
 */
function minFaceArea(mesh: HalfEdgeMesh): number {
    let min = Infinity;
    for (const face of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(face);
        const newell = new Vector3(0, 0, 0);
        for (let i = 0; i < verts.length; i++) {
            const p = verts[i].position;
            const q = verts[(i + 1) % verts.length].position;
            newell.x += (p.y - q.y) * (p.z + q.z);
            newell.y += (p.z - q.z) * (p.x + q.x);
            newell.z += (p.x - q.x) * (p.y + q.y);
        }
        min = Math.min(min, newell.length() / 2); // |Newell| = 2·area
    }
    return min;
}

/**
 * Author a closed planar N-gon as a face. Vertices at
 * `(cx + r·cos θ, cy + r·sin θ, z)` for `θ_i = 2π i / N`. Returns the
 * resulting face plus its outer-loop vertex positions (the order
 * `targetPositions` for a loft must match this order).
 */
function authorRing(
    mesh: HalfEdgeMesh,
    cx: number,
    cy: number,
    z: number,
    radius: number,
    n: number,
): { face: Face; positions: Vector3[] } {
    const angle = (i: number) => (2 * Math.PI * i) / n;
    const p = (i: number) => new Vector3(
        cx + radius * Math.cos(angle(i)),
        cy + radius * Math.sin(angle(i)),
        z,
    );
    const v0 = mesh.addVertex(p(0));
    let prev = v0;
    for (let i = 1; i < n; i++) {
        prev = mesh.makeEdgeVertex(prev, p(i)).vertex;
    }
    const closingHE = mesh.makeFaceEdge(prev, v0);
    const face = closingHE.face;
    if (!face) throw new Error('authorRing: closing HE has no face');
    const outerVerts = mesh.getFaceVertices(face);
    return { face, positions: outerVerts.map((v) => v.position.clone()) };
}

describe('loftFaceToProfile (ADR-027 Phase L1)', () => {
    it('lofts a quad ring to a parallel quad target → closed cube-like shell', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        // Target positions: same XY shape, shifted up by 5.
        const targets = bottom.positions.map(
            (p) => new Vector3(p.x, p.y, p.z + 5),
        );

        const result = loftFaceToProfile(mesh, bottom.face, targets);

        expect(result.topVertices.length).toBe(4);
        expect(result.sideFaces.length).toBe(4);
        expect(mesh.faces.size).toBe(6); // bottom + top + 4 sides
        expect(validateMesh(mesh)).toEqual([]);

        // Verify the top vertices ended up at the target positions.
        for (let i = 0; i < 4; i++) {
            expect(result.topVertices[i].position.distanceTo(targets[i]))
                .toBeLessThan(1e-9);
        }
    });

    it('lofts a triangle ring (3-gon)', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 3);
        const targets = bottom.positions.map(
            (p) => new Vector3(p.x, p.y, p.z + 3),
        );

        const result = loftFaceToProfile(mesh, bottom.face, targets);

        expect(result.sideFaces.length).toBe(3);
        expect(mesh.faces.size).toBe(5);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('lofts a pentagon ring (5-gon)', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 5);
        const targets = bottom.positions.map(
            (p) => new Vector3(p.x, p.y, p.z + 4),
        );

        const result = loftFaceToProfile(mesh, bottom.face, targets);

        expect(result.sideFaces.length).toBe(5);
        expect(mesh.faces.size).toBe(7);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('lofts a hexagon ring (6-gon)', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 6);
        const targets = bottom.positions.map(
            (p) => new Vector3(p.x, p.y, p.z + 4),
        );

        const result = loftFaceToProfile(mesh, bottom.face, targets);

        expect(result.sideFaces.length).toBe(6);
        expect(mesh.faces.size).toBe(8);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('lofts a tapered profile (frustum: smaller top than bottom)', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 2, 4); // bigger bottom
        // Target: smaller, shifted up.
        const targets = bottom.positions.map(
            (p) => new Vector3(p.x * 0.5, p.y * 0.5, 4),
        );

        const result = loftFaceToProfile(mesh, bottom.face, targets);
        expect(result.sideFaces.length).toBe(4);
        expect(validateMesh(mesh)).toEqual([]);
        // Sanity: top vertices ended up at half-radius.
        for (let i = 0; i < 4; i++) {
            const horizontalDist = Math.hypot(
                result.topVertices[i].position.x,
                result.topVertices[i].position.y,
            );
            expect(horizontalDist).toBeCloseTo(1, 5); // 2 * 0.5 = 1
        }
    });

    it('lofts a twisted profile (top rotated 45° relative to bottom)', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        // Target: same shape, rotated 45° (π/4) around Z, shifted up.
        const c = Math.cos(Math.PI / 4);
        const s = Math.sin(Math.PI / 4);
        const targets = bottom.positions.map(
            (p) => new Vector3(c * p.x - s * p.y, s * p.x + c * p.y, 5),
        );

        const result = loftFaceToProfile(mesh, bottom.face, targets);

        expect(result.sideFaces.length).toBe(4);
        // Validator still clean even with the twist — the side faces
        // are ruled-quad strips whose rails are non-parallel (twisted),
        // exactly the ADR-002 Level 3 case.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('rejects a profile with inner loops', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 5, 4);
        // Author an inscribed quad hole on the bottom face.
        const corners = bottom.positions.map((p) => p.clone());
        const w0 = mesh.addVertex(corners[0].clone().lerp(corners[2], 0.25));
        const w1 = mesh.makeEdgeVertex(w0, corners[1].clone().lerp(corners[3], 0.25)).vertex;
        const w2 = mesh.makeEdgeVertex(w1, corners[2].clone().lerp(corners[0], 0.25)).vertex;
        const w3 = mesh.makeEdgeVertex(w2, corners[3].clone().lerp(corners[1], 0.25)).vertex;
        mesh.makeFaceEdge(w3, w0);
        expect(bottom.face.innerLoops.length).toBe(1);

        const targets = bottom.positions.map((p) => new Vector3(p.x, p.y, p.z + 5));
        expect(
            () => loftFaceToProfile(mesh, bottom.face, targets),
        ).toThrowError(/inner loops/i);
    });

    it('rejects mismatched vertex counts', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        const targets = [
            new Vector3(0, 0, 5),
            new Vector3(1, 0, 5),
            new Vector3(0, 1, 5),
        ]; // only 3
        expect(
            () => loftFaceToProfile(mesh, bottom.face, targets),
        ).toThrowError(/profile vertex counts mismatch|vertex counts/i);
    });

    // ── Degenerate-target guard (a generalization of the earlier
    // `revolveOpenProfile` coincident-vertex guard). `targetPositions`
    // is a LOOSE position array; `validateMesh` is topological-only and has no
    // zero-area / coincidence rule, so the guard at the builder entry point is
    // the only thing standing between a degenerate target and zero-area side
    // strips that poison normals / tessellation / area / unfold / Booleans.
    // These repros assert CORRECT behavior: the guard fires BEFORE any mesh
    // mutation (no faces leak), and valid near-degenerate inputs still build.

    it('rejects coincident ADJACENT targets (zero-length top-ring edge) and emits no faces', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        const targets = bottom.positions.map((p) => new Vector3(p.x, p.y, p.z + 5));
        // Collapse target corner 1 onto target corner 0 → the new top-ring
        // edge target0→target1 is zero-length and that side strip is zero-area.
        targets[1].copy(targets[0]);

        const facesBefore = mesh.faces.size;
        expect(
            () => loftFaceToProfile(mesh, bottom.face, targets),
        ).toThrowError(/coincident|degenerate|zero[- ]?area|zero[- ]?length/i);
        // Guard runs before extrudeFace → the source face is the only face,
        // and NO zero-area strip leaked.
        expect(mesh.faces.size).toBe(facesBefore);
    });

    it('rejects a target coincident with its PAIRED source (collapsed side quad) and emits no faces', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        const targets = bottom.positions.map((p) => new Vector3(p.x, p.y, p.z + 5));
        // Drop target corner 2 onto its PAIRED source corner 2 → the pillar
        // edge source2→target2 collapses to zero length.
        targets[2].copy(bottom.positions[2]);

        const facesBefore = mesh.faces.size;
        expect(
            () => loftFaceToProfile(mesh, bottom.face, targets),
        ).toThrowError(/coincident|degenerate|paired source|zero[- ]?length/i);
        expect(mesh.faces.size).toBe(facesBefore);
    });

    it('rejects a target coincident with the NEXT source (zero-area strip via repeated corner)', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        const targets = bottom.positions.map((p) => new Vector3(p.x, p.y, p.z + 5));
        // Drop target corner 0 onto the NEXT source corner 1. Strip 0 is then
        // (source0, source1, target1, target0=source1) — a repeated corner, so
        // a zero-area quad that the two zero-length-edge checks alone miss; the
        // Newell area-to-perimeter width test catches it.
        targets[0].copy(bottom.positions[1]);

        const facesBefore = mesh.faces.size;
        expect(
            () => loftFaceToProfile(mesh, bottom.face, targets),
        ).toThrowError(/degenerate|zero[- ]?area|coincident/i);
        expect(mesh.faces.size).toBe(facesBefore);
    });

    it('rejects SUB-TOLERANCE adjacent targets (distinct objects, gap below linear tolerance)', () => {
        const mesh = new HalfEdgeMesh();
        const tol = toleranceContext.linear;
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        const targets = bottom.positions.map((p) => new Vector3(p.x, p.y, p.z + 5));
        // target1 is a DISTINCT object a sub-tolerance distance from target0 —
        // not bit-identical, but within the canonical coincidence threshold, so
        // still rejected (mirrors the `revolveOpenProfile` guard's sub-tolerance case).
        targets[1].set(targets[0].x + 0.4 * tol, targets[0].y, targets[0].z);
        expect(targets[1].equals(targets[0])).toBe(false);

        expect(
            () => loftFaceToProfile(mesh, bottom.face, targets),
        ).toThrowError(/coincident|degenerate|zero[- ]?area|zero[- ]?length/i);
    });

    it('does NOT false-positive on a valid taper (frustum) — builds clean with positive-area strips', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 2, 4);
        const targets = bottom.positions.map((p) => new Vector3(p.x * 0.5, p.y * 0.5, 4));

        const result = loftFaceToProfile(mesh, bottom.face, targets);
        expect(result.sideFaces.length).toBe(4);
        expect(validateMesh(mesh)).toEqual([]);
        // Every authored face has area well clear of the tolerance — the guard
        // did not trip, and (proving the guard is geometrically meaningful) the
        // build genuinely has no zero-area strip.
        expect(minFaceArea(mesh)).toBeGreaterThan(toleranceContext.linear);
    });

    it('does NOT false-positive on a valid twist (90° rotation between profiles)', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        // Same shape, rotated 90° (π/2) around Z, shifted up — a strongly
        // twisted loft whose side quads are non-planar but firmly non-degenerate.
        const c = Math.cos(Math.PI / 2);
        const s = Math.sin(Math.PI / 2);
        const targets = bottom.positions.map(
            (p) => new Vector3(c * p.x - s * p.y, s * p.x + c * p.y, 5),
        );

        const result = loftFaceToProfile(mesh, bottom.face, targets);
        expect(result.sideFaces.length).toBe(4);
        expect(validateMesh(mesh)).toEqual([]);
        expect(minFaceArea(mesh)).toBeGreaterThan(toleranceContext.linear);
    });
});

describe('loftFaceThroughProfiles (ADR-027 Phase L5 — N-profile loft)', () => {
    /**
     * The load-bearing "no internal membrane" assertion. For an N-corner
     * profile lofted through a chain of `k = profilePositionsList.length`
     * segments (the face is profile 0; the list supplies profiles 1..k), a
     * MEMBRANE-FREE closed solid has EXACTLY:
     *
     *   bottom cap (1)  +  k segments × N side strips  +  top cap (1)
     *
     * faces — no extra interior faces at the intermediate stations
     * P1..P_{k-1}. If the migrate-up chain left a membrane at any interior
     * ring, `mesh.faces.size` would exceed this by one per leaked membrane.
     */
    const expectedFaceCount = (n: number, k: number) => 2 + k * n;

    /**
     * Assert that `mesh` is a CLOSED watertight solid of genus 0 with a
     * single shell, and that it carries EXACTLY the membrane-free face count
     * for an `n`-corner profile through `k` segments. χ = V − E + F − H =
     * 2(C − G) = 2 for a single-shell genus-0 solid.
     */
    function expectClosedMembraneFreeSolid(
        mesh: HalfEdgeMesh,
        n: number,
        k: number,
    ): void {
        // Validator-clean, including the strict closed-mesh Euler–Poincaré
        // postcondition (rule 14) — no open boundary edges.
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);

        const counts = computeEulerPoincareCounts(mesh);
        // Single shell, no holes, genus 0 (a closed solid loft is a
        // topological sphere — NOT a torus).
        expect(counts.C).toBe(1);
        expect(counts.H).toBe(0);
        expect(counts.G).toBe(0);
        // χ = 2.
        expect(counts.V - counts.E + counts.F - counts.H).toBe(2);
        expect(counts.V - counts.E + counts.F - counts.H).toBe(
            2 * (counts.C - counts.G),
        );

        // ── THE membrane-free assertion. The total face count is exactly
        // bottom(1) + k·N side strips + top(1); any interior membrane would
        // push this higher.
        expect(counts.F).toBe(expectedFaceCount(n, k));
        expect(mesh.faces.size).toBe(expectedFaceCount(n, k));

        // Cross-check the closed-solid vertex / edge counts predicted by the
        // migrate-up construction: (k+1) distinct rings of N vertices, and
        // (k+1)·N ring edges + k·N pillar edges = (2k+1)·N edges.
        expect(counts.V).toBe((k + 1) * n);
        expect(counts.E).toBe((2 * k + 1) * n);
    }

    it('lofts through 3 profiles (k=2 segments) → closed membrane-free solid, χ=2', () => {
        const mesh = new HalfEdgeMesh();
        const n = 4;
        const bottom = authorRing(mesh, 0, 0, 0, 1, n);
        // P1 at z=3, P2 at z=6 — a same-shape stack of squares.
        const p1 = bottom.positions.map((p) => new Vector3(p.x, p.y, 3));
        const p2 = bottom.positions.map((p) => new Vector3(p.x, p.y, 6));

        const result = loftFaceThroughProfiles(mesh, bottom.face, [p1, p2]);

        const k = 2;
        // k segments × N side strips.
        expect(result.sideFaces.length).toBe(k * n);
        // One station ring per supplied profile (P1, then P2=final cap).
        expect(result.stationVertices.length).toBe(k);
        expect(result.topVertices.length).toBe(n);
        // The final top cap landed on P2.
        for (let i = 0; i < n; i++) {
            expect(result.topVertices[i].position.distanceTo(p2[i]))
                .toBeLessThan(1e-9);
        }
        // And the interior station landed on P1 (proving P1 is a real shared
        // band, not collapsed).
        for (let i = 0; i < n; i++) {
            expect(result.stationVertices[0][i].position.distanceTo(p1[i]))
                .toBeLessThan(1e-9);
        }

        expectClosedMembraneFreeSolid(mesh, n, k);
    });

    it('lofts through 4 profiles (k=3 segments) → closed membrane-free solid, χ=2', () => {
        const mesh = new HalfEdgeMesh();
        const n = 4;
        const bottom = authorRing(mesh, 0, 0, 0, 1, n);
        const p1 = bottom.positions.map((p) => new Vector3(p.x, p.y, 2));
        const p2 = bottom.positions.map((p) => new Vector3(p.x, p.y, 4));
        const p3 = bottom.positions.map((p) => new Vector3(p.x, p.y, 6));

        const result = loftFaceThroughProfiles(mesh, bottom.face, [p1, p2, p3]);

        const k = 3;
        expect(result.sideFaces.length).toBe(k * n);
        expect(result.stationVertices.length).toBe(k);
        expectClosedMembraneFreeSolid(mesh, n, k);
    });

    it('same-axis stacked squares (3 profiles, pure vertical stack) — no membrane between the two prism segments', () => {
        // A square swept straight up through two equal stations is the case
        // most likely to leak a membrane: P1 sits exactly where a naive
        // "cap each segment" implementation would seal the interior. The
        // migrate-up chain must leave P1 as a shared band, NOT a face.
        const mesh = new HalfEdgeMesh();
        const n = 4;
        const bottom = authorRing(mesh, 0, 0, 0, 2, n);
        const mid = bottom.positions.map((p) => new Vector3(p.x, p.y, 5));
        const top = bottom.positions.map((p) => new Vector3(p.x, p.y, 10));

        const result = loftFaceThroughProfiles(mesh, bottom.face, [mid, top]);

        const k = 2;
        expect(result.sideFaces.length).toBe(k * n); // 8 side quads, not 8 + a membrane
        expectClosedMembraneFreeSolid(mesh, n, k);
        // Belt-and-suspenders: a leaked interior membrane would be a 4th
        // distinct z-plane face; assert the only horizontal caps are the two
        // ends (z=0 and z=10). Count faces whose vertices are all at one z.
        let horizontalCaps = 0;
        for (const f of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(f);
            const z0 = verts[0].position.z;
            if (verts.every((v) => Math.abs(v.position.z - z0) < 1e-9)) {
                horizontalCaps++;
            }
        }
        expect(horizontalCaps).toBe(2); // bottom + top ONLY — no membrane at z=5
    });

    it('varying-profile loft (taper → twist across 4 profiles) builds clean with positive-area strips', () => {
        const mesh = new HalfEdgeMesh();
        const n = 4;
        const bottom = authorRing(mesh, 0, 0, 0, 2, n);
        // P1: shrink (taper) and rise.
        const p1 = bottom.positions.map((p) => new Vector3(p.x * 0.6, p.y * 0.6, 3));
        // P2: grow back and rise.
        const p2 = bottom.positions.map((p) => new Vector3(p.x * 1.1, p.y * 1.1, 6));
        // P3: rotate 45° and rise (twist) — global correspondence carries the
        // same migrated ring through, so this twist does NOT accumulate into a
        // self-intersecting seam.
        const c = Math.cos(Math.PI / 4);
        const s = Math.sin(Math.PI / 4);
        const p3 = bottom.positions.map(
            (p) => new Vector3(c * p.x - s * p.y, s * p.x + c * p.y, 9),
        );

        const result = loftFaceThroughProfiles(mesh, bottom.face, [p1, p2, p3]);

        const k = 3;
        expect(result.sideFaces.length).toBe(k * n);
        expectClosedMembraneFreeSolid(mesh, n, k);
        // Proving the build is geometrically meaningful (no zero-area strip
        // sneaked through), every authored face has area clear of tolerance.
        expect(minFaceArea(mesh)).toBeGreaterThan(toleranceContext.linear);
    });

    it('lofts a triangle through 3 profiles (N=3) — membrane-free closed solid', () => {
        const mesh = new HalfEdgeMesh();
        const n = 3;
        const bottom = authorRing(mesh, 0, 0, 0, 1, n);
        const p1 = bottom.positions.map((p) => new Vector3(p.x, p.y, 2));
        const p2 = bottom.positions.map((p) => new Vector3(p.x * 0.5, p.y * 0.5, 4));

        const result = loftFaceThroughProfiles(mesh, bottom.face, [p1, p2]);
        const k = 2;
        expect(result.sideFaces.length).toBe(k * n);
        expectClosedMembraneFreeSolid(mesh, n, k);
    });

    // ── Rejection paths ──────────────────────────────────────────────────

    it('rejects fewer than 3 profiles total (only 1 target ring)', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        const p1 = bottom.positions.map((p) => new Vector3(p.x, p.y, 5));
        const facesBefore = mesh.faces.size;
        expect(
            () => loftFaceThroughProfiles(mesh, bottom.face, [p1]),
        ).toThrowError(/at least 2 target profile rings|3\+ profiles|loftFaceToProfile/i);
        // Pre-flight rejection → no mesh mutation.
        expect(mesh.faces.size).toBe(facesBefore);
    });

    it('rejects a profile with a mismatched vertex count (mid-chain)', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        const p1 = bottom.positions.map((p) => new Vector3(p.x, p.y, 3));
        const p2bad = [new Vector3(0, 0, 6), new Vector3(1, 0, 6), new Vector3(0, 1, 6)]; // only 3
        const facesBefore = mesh.faces.size;
        expect(
            () => loftFaceThroughProfiles(mesh, bottom.face, [p1, p2bad]),
        ).toThrowError(/vertex counts mismatch|equal vertex count/i);
        expect(mesh.faces.size).toBe(facesBefore);
    });

    it('rejects a face with fewer than 3 corners (lens digon)', () => {
        // A 2-corner face is authorable as an arc-arc "lens" digon: two
        // semicircles whose circles cross at 2 points bound a 2-edge face.
        // The `n < 3` guard must fire on it (it is checked before the line-
        // edge guard, so the digon's arc edges are not what trips it).
        const mesh = new HalfEdgeMesh();
        const arcA = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const vA_left = mesh.addVertex(new Vector3(-1, 0, 0));
        const vA_right = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeArcEdgeWithCrossings(vA_left, vA_right, arcA, true);
        const arcB = arcFromThreePoints(
            new Vector3(-1, 1.5, 0),
            new Vector3(0, 0.5, 0),
            new Vector3(1, 1.5, 0),
        );
        const vB_left = mesh.addVertex(new Vector3(-1, 1.5, 0));
        const vB_right = mesh.addVertex(new Vector3(1, 1.5, 0));
        mesh.makeArcEdgeWithCrossings(vB_left, vB_right, arcB, true);
        const lensFace = [...mesh.faces.values()][0];
        expect(mesh.getFaceVertices(lensFace).length).toBe(2); // digon

        // Two target rings of 2 positions each (matching the digon's count so
        // the mismatch guard does not pre-empt the <3-corner guard).
        const p1 = [new Vector3(-1, 0, 3), new Vector3(1, 0, 3)];
        const p2 = [new Vector3(-1, 0, 6), new Vector3(1, 0, 6)];
        expect(
            () => loftFaceThroughProfiles(mesh, lensFace, [p1, p2]),
        ).toThrowError(/at least 3|only 2 corners|fewer|3 for a non-degenerate/i);
    });

    it('rejects a degenerate segment (coincident adjacent targets) before any mutation', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        const p1 = bottom.positions.map((p) => new Vector3(p.x, p.y, 3));
        const p2 = bottom.positions.map((p) => new Vector3(p.x, p.y, 6));
        // Collapse P2 corner 1 onto corner 0 → zero-length top-ring edge,
        // zero-area strip in the FINAL segment.
        p2[1].copy(p2[0]);
        const facesBefore = mesh.faces.size;
        expect(
            () => loftFaceThroughProfiles(mesh, bottom.face, [p1, p2]),
        ).toThrowError(/coincident|degenerate|zero[- ]?area|zero[- ]?length/i);
        // The degeneracy is in the LAST segment, but the guard validates the
        // WHOLE chain up front → nothing leaked.
        expect(mesh.faces.size).toBe(facesBefore);
    });

    it('rejects a degenerate segment in the FIRST hop (target coincident with paired source) before any mutation', () => {
        const mesh = new HalfEdgeMesh();
        const bottom = authorRing(mesh, 0, 0, 0, 1, 4);
        const p1 = bottom.positions.map((p) => new Vector3(p.x, p.y, 3));
        const p2 = bottom.positions.map((p) => new Vector3(p.x, p.y, 6));
        // Drop P1 corner 2 onto its paired SOURCE corner 2 (on the base ring)
        // → the first segment's pillar edge collapses.
        p1[2].copy(bottom.positions[2]);
        const facesBefore = mesh.faces.size;
        expect(
            () => loftFaceThroughProfiles(mesh, bottom.face, [p1, p2]),
        ).toThrowError(/coincident|degenerate|paired source|zero[- ]?length/i);
        expect(mesh.faces.size).toBe(facesBefore);
    });
});
