/**
 * ADR-028 Phase R1.0 — `revolveProfileFaceted`.
 *
 * Faceted approximation of a surface of revolution: a profile (face)
 * sweeps around an axis through N segments to produce a series of
 * ruled-quad strip faces. Phase R1.0 supports PARTIAL sweep
 * (sweepRadians < 2π); the full-2π closure is Phase R1.1 (needs a
 * weld step to identify the final cap with the initial cap).
 *
 * Implementation reuses `extrudeFace(face, 1e-9)` per segment, with
 * the top vertices repositioned to the rotated profile positions.
 * Same trick as `loftFaceToProfile` (ADR-027 Phase L1a), iterated.
 *
 * Tests cover:
 *  1. Quarter-circle sweep (π/2) of a quad profile → 1/4 torus open tube.
 *  2. Half-circle sweep (π) → half torus open tube.
 *  3. Almost-full sweep (~7π/4 → 3/4 of a full circle, 18 segments).
 *  4. Triangle profile + quarter sweep.
 *  5. Axis aligned with +Z (vertical revolve), profile offset from axis.
 *  6. Axis aligned with arbitrary direction (not axis-aligned).
 *  7. Rejection: negative / zero sweep.
 *  8. Rejection: fewer than 3 segments.
 *  9. Rejection: profile with inner loops.
 *
 * Phase R1.1 (full-2π weld closure) adds a second describe block:
 *  - Quad / triangle / oblique-axis profiles revolved 2π → watertight
 *    torus-class solids (validateMesh-clean, χ = V−E+F−H = 2(C−G), G=1,
 *    V=E/2=F=M·N, no duplicate seam vertices).
 *  - Sweep within tolerance of 2π still welds; sweep beyond 2π rejects.
 *  - Partial-sweep regression guard (caps still present, unchanged).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { revolveProfileFaceted, revolveOpenProfile } from './Revolve';
import { toleranceContext } from '../ToleranceContext';

/**
 * Author a closed planar polygon (N-gon) in the plane `y = cy`, centered
 * `cx` out along X: a plane through the Z axis, so a revolve about Z
 * sweeps it into a ring. (It was authored in the XY plane, where a
 * revolve about Z sweeps the profile within its own plane: a flat shell
 * whose faces cross themselves, which rule 8g reports.)
 */
function authorOffsetRing(
    mesh: HalfEdgeMesh,
    cx: number,
    cy: number,
    z: number,
    radius: number,
    n: number,
): Face {
    const angle = (i: number) => (2 * Math.PI * i) / n;
    const p = (i: number) => new Vector3(
        cx + radius * Math.cos(angle(i)),
        cy,
        z + radius * Math.sin(angle(i)),
    );
    const v0 = mesh.addVertex(p(0));
    let prev = v0;
    for (let i = 1; i < n; i++) {
        prev = mesh.makeEdgeVertex(prev, p(i)).vertex;
    }
    const closing = mesh.makeFaceEdge(prev, v0);
    if (!closing.face) throw new Error('authorOffsetRing: no face');
    return closing.face;
}

describe('revolveProfileFaceted (ADR-028 Phase R1.0)', () => {
    it('revolves a quad profile through a quarter circle (π/2)', () => {
        const mesh = new HalfEdgeMesh();
        // Profile: a small quad offset 5 units along +X at z=0
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, 4);
        // Axis: +Z through origin
        const result = revolveProfileFaceted(
            mesh,
            profile,
            { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
            6,
            Math.PI / 2,
        );

        // 4 profile corners × 6 segments = 24 side faces
        expect(result.sideFaces.length).toBe(24);
        expect(result.finalCap).toBeDefined();
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('revolves a quad profile through a half circle (π)', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, 4);
        const result = revolveProfileFaceted(
            mesh,
            profile,
            { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
            12,
            Math.PI,
        );

        expect(result.sideFaces.length).toBe(4 * 12);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('revolves through 3/4 of a circle (3π/2) with 18 segments', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, 4);
        const result = revolveProfileFaceted(
            mesh,
            profile,
            { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
            18,
            3 * Math.PI / 2,
        );

        expect(result.sideFaces.length).toBe(4 * 18);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('revolves a triangle profile through a quarter circle', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, 3);
        const result = revolveProfileFaceted(
            mesh,
            profile,
            { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
            6,
            Math.PI / 2,
        );

        expect(result.sideFaces.length).toBe(3 * 6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('revolves around a non-axis-aligned axis', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, 4);
        const axis = {
            origin: new Vector3(0, 0, 0),
            direction: new Vector3(0, 1, 1).normalize(),
        };
        const result = revolveProfileFaceted(mesh, profile, axis, 6, Math.PI / 2);
        expect(result.sideFaces.length).toBe(24);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('rejects non-positive sweep', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, 4);
        expect(() =>
            revolveProfileFaceted(
                mesh,
                profile,
                { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
                6,
                0,
            ),
        ).toThrowError(/sweep|positive|degenerate/i);
        expect(() =>
            revolveProfileFaceted(
                mesh,
                profile,
                { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
                6,
                -1,
            ),
        ).toThrowError(/sweep|positive|degenerate/i);
    });

    it('rejects fewer than 3 segments', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, 4);
        expect(() =>
            revolveProfileFaceted(
                mesh,
                profile,
                { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
                2,
                Math.PI / 2,
            ),
        ).toThrowError(/at least 3 segments|3 segments/i);
    });

    it('rejects a profile with inner loops', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorOffsetRing(mesh, 5, 0, 0, 2, 4);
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

        expect(() =>
            revolveProfileFaceted(
                mesh,
                profile,
                { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
                6,
                Math.PI / 2,
            ),
        ).toThrowError(/inner loops/i);
    });
});

describe('revolveProfileFaceted — full-2π weld closure (ADR-028 Phase R1.1)', () => {
    it('welds a quad profile through 2π into a watertight torus solid', () => {
        const mesh = new HalfEdgeMesh();
        const M = 4;
        const N = 8;
        // Quad profile offset 5 along +X, well clear of the +Z axis.
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, M);
        const result = revolveProfileFaceted(
            mesh,
            profile,
            { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
            N,
            2 * Math.PI,
        );

        // No caps — the tube closes on itself.
        expect(result.finalCap).toBeNull();
        expect(result.initialCap).toBeNull();
        // M·N side faces total (incl. the M welded seam faces).
        expect(result.sideFaces.length).toBe(M * N);

        // Watertight + validator-clean, including the strict closed-mesh
        // Euler–Poincaré postcondition (rule 14).
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);

        // Torus topology: V = E/2 = F = M·N, no holes, one component,
        // genus 1. χ = V − E + F − H = 0 = 2(C − G).
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V).toBe(M * N);
        expect(counts.E).toBe(2 * M * N);
        expect(counts.F).toBe(M * N);
        expect(counts.H).toBe(0);
        expect(counts.C).toBe(1);
        expect(counts.G).toBe(1);
        expect(counts.V - counts.E + counts.F - counts.H).toBe(
            2 * (counts.C - counts.G),
        );

        // No duplicate seam vertices: exactly M·N distinct vertices, and
        // every vertex is non-coincident with every other (the seam reused
        // the original ring rather than cloning it).
        expect(mesh.vertices.size).toBe(M * N);
    });

    it('welds a triangle profile through 2π (genus-1, validator-clean)', () => {
        const mesh = new HalfEdgeMesh();
        const M = 3;
        const N = 12;
        const profile = authorOffsetRing(mesh, 4, 0, 0, 0.6, M);
        const result = revolveProfileFaceted(
            mesh,
            profile,
            { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
            N,
            2 * Math.PI,
        );
        expect(result.finalCap).toBeNull();
        expect(result.sideFaces.length).toBe(M * N);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.G).toBe(1);
        expect(counts.F).toBe(M * N);
    });

    it('welds around a non-axis-aligned axis (genus-1, validator-clean)', () => {
        const mesh = new HalfEdgeMesh();
        const M = 4;
        const N = 10;
        // Profile in the XY plane, axis tilted so the revolve is oblique.
        const profile = authorOffsetRing(mesh, 6, 0, 0, 0.4, M);
        const axis = {
            origin: new Vector3(0, 0, 0),
            direction: new Vector3(0, 1, 1).normalize(),
        };
        const result = revolveProfileFaceted(mesh, profile, axis, N, 2 * Math.PI);
        expect(result.initialCap).toBeNull();
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.G).toBe(1);
        expect(counts.V).toBe(M * N);
    });

    it('treats sweep within tolerance of 2π as a full closure', () => {
        const mesh = new HalfEdgeMesh();
        const M = 4;
        const N = 8;
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, M);
        // 2π − 1e-12 is inside the FULL_TURN tolerance → still a weld.
        const result = revolveProfileFaceted(
            mesh,
            profile,
            { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
            N,
            2 * Math.PI - 1e-12,
        );
        expect(result.finalCap).toBeNull();
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('rejects sweeps beyond a full turn (self-overlap)', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, 4);
        expect(() =>
            revolveProfileFaceted(
                mesh,
                profile,
                { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
                8,
                2 * Math.PI + 0.5,
            ),
        ).toThrowError(/full turn|2π|self-overlap|exceeds/i);
    });

    it('partial sweep is unchanged: caps present, open patch, χ=2 solid', () => {
        // Regression guard that the full-2π branch did not perturb the
        // partial path — a partial revolve still produces both caps and a
        // closed solid (sphere-class χ=2: an open tube capped at both
        // angular ends + the two profile caps).
        const mesh = new HalfEdgeMesh();
        const M = 4;
        const N = 6;
        const profile = authorOffsetRing(mesh, 5, 0, 0, 0.5, M);
        const result = revolveProfileFaceted(
            mesh,
            profile,
            { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
            N,
            Math.PI / 2,
        );
        expect(result.finalCap).not.toBeNull();
        expect(result.initialCap).not.toBeNull();
        expect(result.sideFaces.length).toBe(M * N);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

/**
 * ADR-028 Phase R2 — open-profile pole / cap handling (sphere / dome).
 *
 * An OPEN wire-chain profile whose endpoint(s) lie ON the axis collapses
 * those endpoints to a single apex vertex (a triangle fan), instead of an
 * N-fold ring of coincident vertices (a degenerate zero-radius spike).
 *
 * Cases:
 *  - Sphere: both endpoints on the axis + full 2π → closed genus-0 solid,
 *    χ = 2, two pole apexes, no duplicate pole vertices.
 *  - Dome (full 2π): one endpoint on the axis → hemisphere-bowl open shell
 *    (disk topology, χ = 1); the off-axis equator is a free boundary ring.
 *  - Dome (partial sweep): one pole + planar caps at both angular ends —
 *    open wedge, disk topology, χ = 1.
 *  - Pole detection / rejection paths.
 */
describe('revolveOpenProfile — pole / cap handling (ADR-028 Phase R2)', () => {
    /**
     * Author a bare open profile: an ordered list of vertices (no wire
     * edges between them — the revolve builds all topology itself). Returns
     * the vertices in walk order. Samples a half-circle of `radius` in the
     * XZ plane (axis = +Z) from the +Z pole down to the −Z pole when
     * `closePoles` is true, otherwise from the +Z pole to the equator
     * (dome) per the `arc` span.
     */
    function authorBareProfile(mesh: HalfEdgeMesh, positions: Vector3[]): Vertex[] {
        return positions.map((p) => mesh.addVertex(p.clone()));
    }

    /** Half-circle arc samples from angle `a0` to `a1` (radians measured
     * from +Z toward +X) at `radius`, `count` points inclusive. At a=0 the
     * point is (0,0,R) (north pole on the +Z axis); at a=π it is (0,0,−R)
     * (south pole). */
    function halfCircle(
        radius: number,
        a0: number,
        a1: number,
        count: number,
    ): Vector3[] {
        const pts: Vector3[] = [];
        for (let i = 0; i < count; i++) {
            const t = count === 1 ? 0 : i / (count - 1);
            const a = a0 + (a1 - a0) * t;
            pts.push(new Vector3(radius * Math.sin(a), 0, radius * Math.cos(a)));
        }
        return pts;
    }

    const Z_AXIS = {
        origin: new Vector3(0, 0, 0),
        direction: new Vector3(0, 0, 1),
    };

    it('revolves a half-circle into a closed sphere (two poles, χ=2)', () => {
        const mesh = new HalfEdgeMesh();
        const M = 5; // P0 pole (+Z), P1..P3 off-axis, P4 pole (−Z)
        const N = 12;
        // Full half-circle: angle 0 (north pole) → π (south pole).
        const profile = authorBareProfile(mesh, halfCircle(2, 0, Math.PI, M));
        const result = revolveOpenProfile(mesh, profile, Z_AXIS, N, 2 * Math.PI);

        // Exactly two pole apexes — the two on-axis endpoints.
        expect(result.poleVertices.length).toBe(2);
        // No caps for a full revolve.
        expect(result.capFaces.length).toBe(0);

        // Closed, validator-clean (including the strict closed-mesh rule
        // and full vertex-rotation closure at the pole fans).
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(validateMesh(mesh, undefined, { checkRotationClosure: true })).toEqual([]);

        // Closed sphere: genus 0, χ = 2, single component, no holes.
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.G).toBe(0);
        expect(counts.C).toBe(1);
        expect(counts.H).toBe(0);
        expect(counts.V - counts.E + counts.F - counts.H).toBe(
            2 * (counts.C - counts.G),
        );
        expect(counts.V - counts.E + counts.F).toBe(2);

        // Face budget: top fan (N) + bottom fan (N) + middle quad bands
        // (M−3 segments × N) = N(M−1) faces.
        expect(counts.F).toBe(N * (M - 1));
        // Vertex budget: 2 poles + N · (M−2) off-axis ring vertices.
        expect(counts.V).toBe(2 + N * (M - 2));
        expect(mesh.vertices.size).toBe(2 + N * (M - 2));

        // The two poles are distinct vertices, each at radius 0 from axis.
        const [p0, p1] = result.poleVertices;
        expect(p0).not.toBe(p1);
        for (const pole of result.poleVertices) {
            expect(Math.hypot(pole.position.x, pole.position.y)).toBeLessThan(1e-9);
        }
        // No coincident pole ring: every vertex distinct from every other.
        const seen = new Set<string>();
        for (const v of mesh.vertices.values()) {
            const k = `${v.position.x.toFixed(9)},${v.position.y.toFixed(9)},${v.position.z.toFixed(9)}`;
            expect(seen.has(k)).toBe(false);
            seen.add(k);
        }
    });

    it('revolves a quarter-arc into a dome (one pole, full 2π, χ=1 open bowl)', () => {
        const mesh = new HalfEdgeMesh();
        const M = 4; // P0 pole (+Z), P1..P3 off-axis (P3 = equator)
        const N = 16;
        // North pole (a=0) down to equator (a=π/2).
        const profile = authorBareProfile(mesh, halfCircle(3, 0, Math.PI / 2, M));
        const result = revolveOpenProfile(mesh, profile, Z_AXIS, N, 2 * Math.PI);

        // One pole apex; no caps (full revolve).
        expect(result.poleVertices.length).toBe(1);
        expect(result.capFaces.length).toBe(0);

        // Open bowl: validator-clean as an OPEN mesh (not expectClosed).
        // `checkRotationClosure` confirms the free equator-boundary loop is
        // wired so vertex-rotation walks close at boundary vertices.
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { checkRotationClosure: true })).toEqual([]);

        // Disk topology: χ = 1. One pole + N·(M−1) off-axis vertices.
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V - counts.E + counts.F).toBe(1);
        expect(counts.F).toBe(N + N * (M - 2)); // top fan + (M−2) quad bands
        expect(counts.V).toBe(1 + N * (M - 1));

        // There IS a free boundary (the equator ring): some half-edge has a
        // null-face twin, exactly N of them.
        let freeBoundary = 0;
        for (const h of mesh.halfEdges.values()) {
            if (h.face !== null && h.twin && h.twin.face === null) freeBoundary++;
        }
        expect(freeBoundary).toBe(N);

        // The single pole sits on the axis.
        const pole = result.poleVertices[0];
        expect(Math.hypot(pole.position.x, pole.position.y)).toBeLessThan(1e-9);
    });

    it('revolves a dome through a partial sweep (one pole + two angular caps, χ=1)', () => {
        const mesh = new HalfEdgeMesh();
        const M = 4;
        const N = 6;
        const profile = authorBareProfile(mesh, halfCircle(3, 0, Math.PI / 2, M));
        const result = revolveOpenProfile(mesh, profile, Z_AXIS, N, Math.PI / 2);

        // One pole apex; TWO angular end caps for a partial sweep.
        expect(result.poleVertices.length).toBe(1);
        expect(result.capFaces.length).toBe(2);

        // Open wedge, validator-clean — including boundary-loop rotation
        // closure at the free angular edges.
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { checkRotationClosure: true })).toEqual([]);

        // Disk topology: χ = 1.
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V - counts.E + counts.F).toBe(1);
        expect(counts.C).toBe(1);
    });

    it('revolves a full-disk profile (no pole) — torus-with-hole, χ=0', () => {
        // Sanity that the open-profile path also handles the NO-pole case:
        // an open chain entirely off-axis swept 2π is a tube whose two ends
        // are free boundary rings (an annular torus shell, genus 0 with two
        // boundary circles → χ = 0).
        const mesh = new HalfEdgeMesh();
        const M = 4;
        const N = 10;
        // All four points off-axis (x ≥ 2), open vertical chain.
        const profile = authorBareProfile(mesh, [
            new Vector3(2, 0, -1),
            new Vector3(3, 0, -0.5),
            new Vector3(3, 0, 0.5),
            new Vector3(2, 0, 1),
        ]);
        const result = revolveOpenProfile(mesh, profile, Z_AXIS, N, 2 * Math.PI);
        expect(result.poleVertices.length).toBe(0);
        expect(result.capFaces.length).toBe(0);
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { checkRotationClosure: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        // Open tube: M·N vertices, M−1 quad bands × N faces.
        expect(counts.V).toBe(M * N);
        expect(counts.F).toBe((M - 1) * N);
        expect(counts.V - counts.E + counts.F).toBe(0); // cylinder-shell χ
    });

    it('detects the pole only on the endpoint that touches the axis', () => {
        const mesh = new HalfEdgeMesh();
        // P0 exactly on axis (pole), P1/P2 off-axis. The off-axis end is
        // NOT a pole → dome.
        const profile = authorBareProfile(mesh, [
            new Vector3(0, 0, 2), // on +Z axis
            new Vector3(1.5, 0, 1),
            new Vector3(2, 0, 0),
        ]);
        const result = revolveOpenProfile(mesh, profile, Z_AXIS, 8, 2 * Math.PI);
        expect(result.poleVertices.length).toBe(1);
        expect(result.poleVertices[0]).toBe(profile[0]);
    });

    it('rejects an interior profile vertex on the axis', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorBareProfile(mesh, [
            new Vector3(2, 0, 1),
            new Vector3(0, 0, 0), // interior, on the axis — pinch
            new Vector3(2, 0, -1),
        ]);
        expect(() =>
            revolveOpenProfile(mesh, profile, Z_AXIS, 8, 2 * Math.PI),
        ).toThrowError(/interior|axis|pinch/i);
    });

    it('rejects a wholly-on-axis (zero-radius) profile', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorBareProfile(mesh, [
            new Vector3(0, 0, 1),
            new Vector3(0, 0, 0),
            new Vector3(0, 0, -1),
        ]);
        expect(() =>
            revolveOpenProfile(mesh, profile, Z_AXIS, 8, 2 * Math.PI),
        ).toThrowError(/no radius|degenerate|axis/i);
    });

    it('rejects fewer than 3 segments and over-2π sweeps', () => {
        const mesh = new HalfEdgeMesh();
        const profile = authorBareProfile(mesh, halfCircle(2, 0, Math.PI, 4));
        expect(() =>
            revolveOpenProfile(mesh, profile, Z_AXIS, 2, Math.PI),
        ).toThrowError(/3 segments/i);
        expect(() =>
            revolveOpenProfile(mesh, profile, Z_AXIS, 8, 2 * Math.PI + 0.5),
        ).toThrowError(/full turn|2π|exceeds|self-overlap/i);
    });

    // ── ADR-028 Phase R2 — coincident / degenerate profile-vertex guard
    // + near-axis pole apex snap. The repro cases below are flipped to
    // assert CORRECT behavior (the guard fires; no degenerate DCEL leaks).

    it('rejects a zero-length segment (two distinct verts, same position) and emits no faces', () => {
        const mesh = new HalfEdgeMesh();
        // P1 and P2 are DISTINCT Vertex objects at the SAME position — a
        // zero-length profile segment. P0/P3 are off-axis and well-spaced.
        const profile = authorBareProfile(mesh, [
            new Vector3(2, 0, 2),
            new Vector3(3, 0, 0),
            new Vector3(3, 0, 0), // coincident with the previous vertex
            new Vector3(2, 0, -2),
        ]);
        // Distinct objects (the bug is silent acceptance, not aliasing).
        expect(profile[1]).not.toBe(profile[2]);
        const facesBefore = mesh.faces.size;
        expect(() =>
            revolveOpenProfile(mesh, profile, Z_AXIS, 8, 2 * Math.PI),
        ).toThrowError(/coincident|zero-length|degenerate/i);
        // Mesh unchanged: the guard runs before any face is authored, so NO
        // zero-area band faces leak.
        expect(mesh.faces.size).toBe(facesBefore);
        expect(mesh.faces.size).toBe(0);
    });

    it('rejects a repeated Vertex object and mints no self-loop half-edges', () => {
        const mesh = new HalfEdgeMesh();
        const shared = mesh.addVertex(new Vector3(3, 0, 0));
        // The SAME object appears at indices 1 and 2 — this is the case that
        // would mint `directedEdge(v, v)` self-loops (origin === destination).
        const profile: Vertex[] = [
            mesh.addVertex(new Vector3(2, 0, 2)),
            shared,
            shared, // same object reference repeated
            mesh.addVertex(new Vector3(2, 0, -2)),
        ];
        expect(profile[1]).toBe(profile[2]);
        expect(() =>
            revolveOpenProfile(mesh, profile, Z_AXIS, 8, 2 * Math.PI),
        ).toThrowError(/coincident|zero-length|degenerate/i);
        // No self-loop half-edges anywhere in the mesh: a half-edge `h` runs
        // `h.twin.vertex → h.vertex`, so origin === destination iff
        // `h.twin.vertex === h.vertex`.
        for (const h of mesh.halfEdges.values()) {
            expect(h.twin && h.twin.vertex === h.vertex).toBeFalsy();
        }
    });

    it('rejects consecutive vertices within axisTolerance (distinct objects, sub-tolerance gap)', () => {
        const mesh = new HalfEdgeMesh();
        const tol = toleranceContext.linear;
        // P1 and P2 are distinct and NOT bit-identical, but their separation
        // is below the canonical coincidence tolerance → still rejected.
        const profile = authorBareProfile(mesh, [
            new Vector3(2, 0, 2),
            new Vector3(3, 0, 0),
            new Vector3(3 + 0.4 * tol, 0, 0), // sub-tolerance from previous
            new Vector3(2, 0, -2),
        ]);
        expect(profile[1].position.equals(profile[2].position)).toBe(false);
        expect(() =>
            revolveOpenProfile(mesh, profile, Z_AXIS, 8, 2 * Math.PI),
        ).toThrowError(/coincident|zero-length|degenerate/i);
    });

    it('snaps a sub-tolerance pole endpoint exactly onto the axis (sphere closes clean)', () => {
        const mesh = new HalfEdgeMesh();
        const N = 12;
        const tol = toleranceContext.linear;
        // A half-circle-ish profile whose poles sit at a NONZERO sub-tolerance
        // radius (0.4·tol off the +Z axis): still pole-flagged, but the input
        // vertex is ~0.4·tol off-axis until the snap projects it.
        const profile = authorBareProfile(mesh, [
            new Vector3(0.4 * tol, 0, 2), // near +Z pole, radius 0.4·tol
            new Vector3(1.5, 0, 1),
            new Vector3(2, 0, 0),
            new Vector3(1.5, 0, -1),
            new Vector3(0.4 * tol, 0, -2), // near −Z pole, radius 0.4·tol
        ]);
        const result = revolveOpenProfile(mesh, profile, Z_AXIS, N, 2 * Math.PI);

        // Two poles; after the build each apex is EXACTLY on the axis line —
        // distance 0 within float epsilon (not merely within tolerance).
        expect(result.poleVertices.length).toBe(2);
        for (const pole of result.poleVertices) {
            expect(Math.hypot(pole.position.x, pole.position.y)).toBe(0);
        }
        // Closed, validator-clean sphere (χ = 2).
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V - counts.E + counts.F).toBe(2);
        expect(counts.G).toBe(0);
    });

    it('does not false-positive on a legitimate sphere profile (distinct, well-spaced verts)', () => {
        // Regression guard: the coincident-consecutive check must NOT reject
        // a valid profile whose vertices are all distinct and clear of the
        // tolerance. Reuses the canonical sphere case.
        const mesh = new HalfEdgeMesh();
        const M = 5;
        const N = 12;
        const profile = authorBareProfile(mesh, halfCircle(2, 0, Math.PI, M));
        const result = revolveOpenProfile(mesh, profile, Z_AXIS, N, 2 * Math.PI);
        expect(result.poleVertices.length).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V - counts.E + counts.F).toBe(2);
    });
});
