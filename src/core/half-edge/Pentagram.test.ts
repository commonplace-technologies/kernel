/**
 * Pentagram authoring (self-intersecting) emits exactly the
 * minimal planar faces.
 *
 * The bug repro: a user authors 5 line segments forming a regular
 * pentagram by chaining "skip every other vertex" chords on a regular
 * pentagon's outer points. These segments cross each other at 5 interior
 * intersection points, and the planar subdivision induced by them has
 * exactly 6 minimal regions:
 *
 *   - 5 outer "point" triangles (one per star tip)
 *   - 1 inner pentagon (where the 5 lines mutually cross)
 *
 * Before the fix, the cycle-finder in `detectFace` was emitting an
 * additional 10-sided "supergraph" face whose outer loop walked the
 * pentagram's silhouette (the outer non-convex envelope of the union of
 * the 6 minimal regions). That envelope is geometrically redundant: its
 * interior is already fully partitioned into the 6 minimal faces, so
 * emitting it as a face violates the non-overlapping invariant.
 *
 * Fix: see `HalfEdgeMesh.detectFace` and the
 * `cycleEnclosesInteriorChord` predicate. After a candidate cycle is
 * detected, the kernel now checks whether the mesh contains another
 * half-edge whose endpoints both lie on the cycle's boundary and whose
 * midpoint projects strictly inside the cycle's polygon. A minimal
 * planar region cannot have such a chord — its boundary cleanly
 * separates the interior from anything else. The pentagram's
 * silhouette envelope has the inner-pentagon chords as exactly that
 * pattern, so it is rejected. This is the standard DCEL minimal-region
 * invariant from de Berg et al., *Computational Geometry: Algorithms
 * and Applications*, §2.4.
 *
 * This regression is a sibling to `NonConvexFace.test.ts`, which exercises
 * the *non*-self-intersecting star-shaped polygon (10 vertices on
 * alternating outer/inner radii) authored as a single closed wire.
 * That case asserts ONE face for the whole star outline. The pentagram
 * case here is a different topology: 5 outer vertices, 5 self-crossing
 * segments, 6 minimal faces.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/**
 * Build a regular pentagram via 5 self-crossing line segments. Returns
 * the mesh plus the 5 outer-vertex handles in clockwise order from
 * "top". Each segment is authored via `makeFaceEdgeWithCrossings`
 * — exactly what the line tool calls.
 */
function buildPentagram(outerR = 1.0): { mesh: HalfEdgeMesh } {
    const mesh = new HalfEdgeMesh();
    const N = 5;
    const outer = [];
    for (let k = 0; k < N; k++) {
        const t = (2 * Math.PI * k) / N + Math.PI / 2;
        outer.push(mesh.addVertex(new Vector3(Math.cos(t) * outerR, Math.sin(t) * outerR, 0)));
    }
    // Skip-one-vertex chord pattern: P0 → P2 → P4 → P1 → P3 → P0.
    const order = [0, 2, 4, 1, 3, 0];
    for (let i = 0; i < N; i++) {
        sketchDrawSegment(mesh, outer[order[i]], outer[order[i + 1]]);
    }
    return { mesh };
}

/**
 * Compute the area of a planar face (assumed XY-coplanar) via the
 * shoelace formula on its outer-loop vertices. Returns the absolute
 * (unsigned) area.
 */
function faceAreaXY(mesh: HalfEdgeMesh, face: Face): number {
    if (!face.outerLoop) return 0;
    const verts: Vector3[] = mesh.getFaceVertices(face, 'outer').map(v => v.position);
    let area = 0;
    for (let i = 0; i < verts.length; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        area += a.x * b.y - b.x * a.y;
    }
    return Math.abs(area) * 0.5;
}

describe('pentagram authoring (self-intersecting)', () => {
    it('5 self-crossing segments yield exactly 6 minimal faces', () => {
        const { mesh } = buildPentagram();

        // The planar subdivision has:
        //   - 5 outer vertices (the star tips)
        //   - 5 interior intersection vertices (mutual crossings)
        //   = 10 vertices total
        expect(mesh.vertices.size).toBe(10);

        // Exactly the 6 minimal planar regions, NO supergraph envelope.
        expect(mesh.faces.size).toBe(6);

        // Validator stays clean.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('no face overlaps another — sum of face areas equals the pentagram union area', () => {
        const { mesh } = buildPentagram(1.0);

        // Geometric union area of a regular pentagram with outer radius R:
        //   The pentagram = 5 point triangles + 1 inner pentagon.
        //   For a regular pentagram inscribed in a circle of radius R = 1,
        //   the closed-form area is:
        //       A = (5/2) * R^2 * tan(54°) * (1 - tan(54°)*tan(18°))^2
        //   ≈ 1.12257 for R=1.
        //   For numerical robustness we compare against the sum of face
        //   areas and verify the inner pentagon's area is consistent.
        let sum = 0;
        for (const f of mesh.faces.values()) {
            sum += faceAreaXY(mesh, f);
        }

        // The pentagram's union area (closed-form) for outer radius 1.
        // Derivation: for a regular pentagram of outer radius R = 1, the
        // inner-pentagon vertex radius is r = (sin(18°)/sin(126°))·R ≈ 0.38197.
        // Total area = 5 * (triangle on each point) + (inner pentagon).
        const R = 1.0;
        const r = R * Math.sin(Math.PI / 10) / Math.sin((7 * Math.PI) / 10);
        // Inner pentagon area: (5/2) r^2 sin(72°).
        const innerPentagon = 2.5 * r * r * Math.sin((2 * Math.PI) / 5);
        // Each star-point triangle: base = side of inner pentagon = 2 r sin(36°),
        // apex height = R - apothem of inner pentagon = R - r cos(36°).
        const innerSide = 2 * r * Math.sin(Math.PI / 5);
        const apothem = r * Math.cos(Math.PI / 5);
        const triHeight = R - apothem;
        const onePoint = 0.5 * innerSide * triHeight;
        const expectedUnion = innerPentagon + 5 * onePoint;

        // If a supergraph face were emitted, the sum would be ~2x this
        // (the envelope area equals the union area, so the sum would
        // double). Allow a tight numerical tolerance.
        expect(Math.abs(sum - expectedUnion)).toBeLessThan(1e-6);
    });

    // Without the fix this case was intermittently broken depending on
    // floating-point ordering inside `sortEdgesAtVertex`; the scale-2
    // variant reliably reproduced the bug in pre-fix runs.
    it('still emits exactly 6 minimal faces at outer radius 2 (pre-fix repro)', () => {
        const { mesh } = buildPentagram(2.0);
        expect(mesh.vertices.size).toBe(10);
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh)).toEqual([]);

        // No face is the 10-sided silhouette envelope: each face has
        // at most 5 boundary vertices (the inner pentagon is the worst
        // case; the 5 tip triangles each have 3).
        for (const f of mesh.faces.values()) {
            const n = mesh.getFaceVertices(f, 'outer').length;
            expect(n, `face ${f.id.slice(0,4)} has ${n} verts; > 5 indicates a non-minimal supergraph face`).toBeLessThanOrEqual(5);
        }
    });

    it('every interior crossing vertex lies on the boundary of exactly 3 materialized faces', () => {
        const { mesh } = buildPentagram();

        // The 5 interior intersection vertices each sit at a 4-way
        // crossing. In the COMPLETE planar subdivision they border 4
        // regions, but only 3 of those are bounded (a tip triangle on
        // each side + the inner pentagon). The 4th sector reaches the
        // unbounded exterior, which the kernel deliberately does not
        // materialize. So we expect exactly 3 incident faces per
        // interior crossing — anything other than 3 indicates a
        // missing tip / pentagon, or a spurious supergraph face
        // (the regression this file pins).
        let interiorCount = 0;
        for (const v of mesh.vertices.values()) {
            // Interior intersection vertices: not on the outer pentagon
            // ring (radius 1) — they're at radius ≈ 0.382.
            const r = Math.hypot(v.position.x, v.position.y);
            if (r > 0.5) continue;
            interiorCount++;

            // Walk the fan of outgoing half-edges around v and collect
            // the unique adjacent faces.
            const faces = new Set<string>();
            let h: HalfEdge | null = v.halfEdge;
            const start = h;
            let safety = 0;
            const cap = mesh.halfEdges.size + 1;
            while (h && safety < cap) {
                if (h.face) faces.add(h.face.id);
                if (!h.twin) break;
                h = h.twin.next;
                safety++;
                if (h === start) break;
            }
            expect(
                faces.size,
                `interior vertex at radius ${r.toFixed(3)} should be on 3 materialized faces (1 pentagon + 2 tip triangles; 4th sector is the unbounded exterior)`,
            ).toBe(3);
        }
        expect(interiorCount).toBe(5);
    });
});
