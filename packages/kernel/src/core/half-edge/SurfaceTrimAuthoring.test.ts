/**
 * ADR-026 Phase 4 — authoring emits `SurfaceTrim` on ruled hosts
 * (kernel level).
 *
 * Phase 4 wants the "draw a window on a curved wall" gesture to produce
 * curvature-following edges. On a vertical-ruling cylinder:
 *
 *   - a HORIZONTAL rectangle edge (constant z, spanning an angular `u`
 *     range) bends across the surface → its straight chord deviates from
 *     the cylinder → it becomes a `SurfaceTrim` (`uv-line`) whose
 *     tessellation follows the curvature;
 *   - a VERTICAL rectangle edge (constant angle, spanning z) IS a
 *     surface ruling → already straight in 3D → it stays an exact
 *     `LineCurve`.
 *
 * This file drives the KERNEL authoring primitives the line tool uses —
 * `makeFaceEdgeWithCrossings` (topology + ADR-006 H2 inner-loop routing)
 * followed by `retagEdgeAsSurfaceTrim` (Phase 4 curve-kind upgrade) —
 * mirroring `CylinderInnerLoop.test.ts`'s authoring sequence. The
 * line tool gesture itself is covered in a host test.
 *
 * Acceptance (per ADR-026 Phase 4):
 *   1. The two horizontal edges are `surface-trim` (`uv-line`,
 *      `hostFaceId` = the side face) and tessellate ON the cylinder
 *      (curved, radius R), not as flat chords.
 *   2. The two vertical edges stay `line` (rulings, straight in 3D).
 *   3. The inscribed loop attaches to the host as an inner loop (H2).
 *   4. `validateMesh` is clean; Euler–Poincaré holds.
 *   5. The emitted `SurfaceTrim`'s `hostFaceId` resolves and the curve
 *      round-trips through save/load (Phase-3 JSON).
 *   6. A rectangle drawn on a PLANAR face stays all-`LineCurve` (no
 *      false-positive SurfaceTrim).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { closeBottomFromNullFaceLoop, addPolygonPrismShell } from './CuboidBuilder';
import { isSurfaceTrim, edgeCurveToJSON, edgeCurveFromJSON } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

/**
 * Build a monogon cylinder (axis +Z, base disk at z=0, top at z=H) via
 * `makeCircleEdge` + `extrudeFace`, returning the single ruled side face
 * (full-circle arc rails). Same construction as `CylinderInnerLoop.test.ts`.
 */
function buildCylinder(radius: number, height: number): {
    mesh: HalfEdgeMesh;
    sideFace: Face;
} {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(
        new Vector3(0, 0, 0),
        radius,
        new Vector3(0, 0, 1),
    );
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, height);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    let sideFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        let edgeCount = 0;
        let h = f.outerLoop!;
        const start = h;
        do {
            edgeCount++;
            h = h.next!;
            if (edgeCount > 20) break;
        } while (h !== start);
        if (edgeCount === 4 && f.surface.kind === 'ruled') sideFace = f;
    }
    if (!sideFace) throw new Error('test setup: cylinder side face not formed');
    return { mesh, sideFace };
}

/** Distance of a point from the +Z axis (the cylinder radius). */
function radial(p: Vector3): number {
    return Math.hypot(p.x, p.y);
}

/**
 * Author a 4-vertex rectangle on a host face using the SAME kernel calls
 * the line tool makes — chain `makeFaceEdgeWithCrossings` through the four
 * corners and `retagEdgeAsSurfaceTrim` every produced segment against the
 * host. Returns the four directed corner→corner half-edges in order.
 */
function authorRectangle(
    mesh: HalfEdgeMesh,
    host: Face,
    corners: [Vector3, Vector3, Vector3, Vector3],
): HalfEdge[] {
    const verts = corners.map((p) => mesh.addVertex(p));
    const before = new Set(mesh.faces.keys());
    const edges: HalfEdge[] = [];
    for (let i = 0; i < 4; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % 4];
        const segs = sketchDrawSegment(mesh, a, b);
        // Re-resolve the host each time (its loop changed when the
        // previous edges were added); the id is stable.
        const liveHost = mesh.faces.get(host.id)!;
        for (const s of segs) retagEdgeAsSurfaceTrim(mesh, s, liveHost);
        // The directed corner→corner half-edge is the first segment (no
        // crossings in these clean fixtures).
        edges.push(segs[0]);
    }
    // As the Line tool does (LineDraw): the pane on the wall is a host-patch.
    tagWindowPanesAsHostPatch(mesh, mesh.faces.get(host.id)!, [...mesh.faces.values()].filter((f) => !before.has(f.id)));
    return edges;
}

const R = 3;
const H = 4;

describe('ADR-026 Phase 4 — rectangle on a cylinder emits SurfaceTrim', () => {
    /**
     * Window rectangle in cylindrical coords:
     *   horizontal edges at z=1 and z=3 (θ: π/4 → 3π/4)
     *   vertical edges at θ=π/4 and θ=3π/4 (z: 1 → 3)
     * Corner order v0→v1→v2→v3:
     *   v0 (θ=π/4,  z=1) → v1 (θ=3π/4, z=1)  HORIZONTAL (bottom)
     *   v1 (θ=3π/4, z=1) → v2 (θ=3π/4, z=3)  VERTICAL  (ruling)
     *   v2 (θ=3π/4, z=3) → v3 (θ=π/4,  z=3)  HORIZONTAL (top)
     *   v3 (θ=π/4,  z=3) → v0 (θ=π/4,  z=1)  VERTICAL  (ruling, closing)
     */
    const corners = (): [Vector3, Vector3, Vector3, Vector3] => [
        new Vector3(R * Math.cos(Math.PI / 4), R * Math.sin(Math.PI / 4), 1),
        new Vector3(R * Math.cos(3 * Math.PI / 4), R * Math.sin(3 * Math.PI / 4), 1),
        new Vector3(R * Math.cos(3 * Math.PI / 4), R * Math.sin(3 * Math.PI / 4), 3),
        new Vector3(R * Math.cos(Math.PI / 4), R * Math.sin(Math.PI / 4), 3),
    ];

    it('horizontal edges become surface-trim (uv-line, host=side face); vertical edges stay line', () => {
        const { mesh, sideFace } = buildCylinder(R, H);
        const [bottom, rightRuling, top, leftRuling] = authorRectangle(
            mesh, sideFace, corners(),
        );

        // Horizontal (bottom, top) → SurfaceTrim, uv-line, host = side face.
        for (const he of [bottom, top]) {
            expect(isSurfaceTrim(he.curve)).toBe(true);
            if (!isSurfaceTrim(he.curve)) continue;
            expect(he.curve.uvCurve.type).toBe('uv-line');
            expect(he.curve.hostFaceId).toBe(sideFace.id);
            // Twin shares the SAME object reference.
            expect(he.twin!.curve).toBe(he.curve);
        }

        // Vertical (rulings) → plain line (chord is exactly on the surface).
        for (const he of [rightRuling, leftRuling]) {
            expect(he.curve.type).toBe('line');
        }
    });

    it('horizontal SurfaceTrim edges tessellate ON the cylinder curvature, not as flat chords', () => {
        const { mesh, sideFace } = buildCylinder(R, H);
        const [bottom, , top] = authorRectangle(mesh, sideFace, corners());

        for (const he of [bottom, top]) {
            // Resolve via the mesh so the surface-trim path engages.
            const poly = tessellateHalfEdge(he, undefined, mesh);
            expect(poly.length).toBeGreaterThan(4);

            // Every sample lies on the cylinder (radius R) at a constant
            // wall height (the horizontal edge is at constant z).
            const z0 = poly[0].z;
            for (const p of poly) {
                expect(radial(p)).toBeCloseTo(R, 4);
                expect(p.z).toBeCloseTo(z0, 4);
            }

            // Genuinely curved: arc length meaningfully exceeds the chord.
            let arcLen = 0;
            for (let i = 1; i < poly.length; i++) {
                arcLen += poly[i].distanceTo(poly[i - 1]);
            }
            const chord = poly[0].distanceTo(poly[poly.length - 1]);
            expect(arcLen).toBeGreaterThan(chord + 0.1);

            // The midpoint bulges off the straight chord (toward the
            // surface) by a visible sagitta.
            const mid = poly[Math.floor(poly.length / 2)];
            const chordMid = new Vector3()
                .addVectors(poly[0], poly[poly.length - 1])
                .multiplyScalar(0.5);
            expect(mid.distanceTo(chordMid)).toBeGreaterThan(1e-2);
        }
    });

    it('the vertical ruling edges tessellate to straight 2-point chords on the surface', () => {
        const { mesh, sideFace } = buildCylinder(R, H);
        const [, rightRuling, , leftRuling] = authorRectangle(
            mesh, sideFace, corners(),
        );
        for (const he of [rightRuling, leftRuling]) {
            // Plain line → tessellation is exactly origin + dest.
            const poly = tessellateHalfEdge(he, undefined, mesh);
            expect(poly.length).toBe(2);
            // Both endpoints on the cylinder; the chord is axis-parallel
            // (the ruling), so radial is constant along it.
            expect(radial(poly[0])).toBeCloseTo(R, 5);
            expect(radial(poly[1])).toBeCloseTo(R, 5);
            // Same angle at both ends (vertical ruling).
            expect(Math.atan2(poly[0].y, poly[0].x))
                .toBeCloseTo(Math.atan2(poly[1].y, poly[1].x), 5);
        }
    });

    it('the inscribed loop attaches to the host as an inner loop (ADR-006 H2); mesh stays valid', () => {
        const { mesh, sideFace } = buildCylinder(R, H);
        const facesBefore = mesh.faces.size;
        authorRectangle(mesh, sideFace, corners());

        // A new face (the rectangle plug) was created.
        expect(mesh.faces.size).toBeGreaterThan(facesBefore);
        // The cylinder side face gained exactly one inner loop.
        const sideFresh = mesh.faces.get(sideFace.id)!;
        expect(sideFresh.innerLoops.length).toBe(1);
        // Validator clean (twin pairing, face loops, surface-trim host
        // resolution + endpoints-on-surface all included).
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('Euler–Poincaré holds after authoring the window loop', () => {
        const { mesh, sideFace } = buildCylinder(R, H);
        authorRectangle(mesh, sideFace, corners());
        // The validator embeds the Euler–Poincaré / boundary-consistency
        // checks; a clean result is the invariant assertion.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the emitted SurfaceTrim hostFaceId resolves and round-trips through save/load (Phase-3 JSON)', () => {
        const { mesh, sideFace } = buildCylinder(R, H);
        const [bottom] = authorRectangle(mesh, sideFace, corners());
        expect(isSurfaceTrim(bottom.curve)).toBe(true);
        if (!isSurfaceTrim(bottom.curve)) return;

        // hostFaceId resolves on the live mesh.
        expect(mesh.faces.get(bottom.curve.hostFaceId)).toBeTruthy();

        // The curve value round-trips through the Phase-3 edge-curve JSON.
        const back = edgeCurveFromJSON(edgeCurveToJSON(bottom.curve));
        expect(back).toEqual(bottom.curve);

        // The WHOLE mesh round-trips: a surface-trim edge survives a
        // full mesh save/load (`toJSON` / `fromJSON`, the SnapshotCommand
        // path), its host still resolves, and the loaded mesh validates
        // clean.
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(mesh.toJSON());
        const trims = [...loaded.halfEdges.values()].filter((h) =>
            isSurfaceTrim(h.curve),
        );
        expect(trims.length).toBeGreaterThan(0);
        for (const h of trims) {
            if (!isSurfaceTrim(h.curve)) continue;
            expect(loaded.faces.get(h.curve.hostFaceId)).toBeTruthy();
        }
        expect(validateMesh(loaded)).toEqual([]);
    });
});

describe('ADR-026 Phase 4 — no false-positive SurfaceTrim on planar hosts', () => {
    /**
     * Build a faceted prism (planar quad side walls) and inscribe a
     * rectangle on one side face. Because the wall is PLANAR (no rails),
     * `retagEdgeAsSurfaceTrim` must leave every edge a `LineCurve`.
     */
    it('a rectangle drawn on a planar (faceted) side face stays all-LineCurve', () => {
        const mesh = new HalfEdgeMesh();
        const N = 24;
        const r = 4;
        const corners: Vector3[] = [];
        for (let i = 0; i < N; i++) {
            const t = (i / N) * Math.PI * 2;
            corners.push(new Vector3(r * Math.cos(t), r * Math.sin(t), 0));
        }
        addPolygonPrismShell(mesh, corners, 4);

        // Find the +X-facing planar side quad (centroid angle ≈ π/N).
        const targetTheta = Math.PI / N;
        let sideFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(f);
            if (verts.length !== 4) continue;
            const cx = verts.reduce((s, v) => s + v.position.x, 0) / 4;
            const cy = verts.reduce((s, v) => s + v.position.y, 0) / 4;
            const cz = verts.reduce((s, v) => s + v.position.z, 0) / 4;
            if (Math.abs(cz - 2) < 0.5
                && Math.abs(Math.atan2(cy, cx) - targetTheta) < 0.1
                && Math.hypot(cx, cy) > 0.5) {
                sideFace = f;
                break;
            }
        }
        expect(sideFace).not.toBeNull();
        // A faceted side quad is FLAT. It may be tagged as an all-line
        // `ruled` quad (which exposes a rail pair) — that is the point:
        // even though `hasRails` is true and the re-tag logic engages,
        // the chord lies exactly ON the flat surface (deviation ≈ 0), so
        // the ruling-vs-curving decision keeps every edge a `LineCurve`.
        // This is the no-false-positive guarantee for flat geometry.

        // Inscribe a rectangle strictly inside the planar face.
        const verts = mesh.getFaceVertices(sideFace!);
        const p00 = verts[0].position;
        const p10 = verts[1].position;
        const p11 = verts[2].position;
        const p01 = verts[3].position;
        const bilin = (s: number, t: number): Vector3 =>
            new Vector3()
                .addScaledVector(p00, (1 - s) * (1 - t))
                .addScaledVector(p10, s * (1 - t))
                .addScaledVector(p11, s * t)
                .addScaledVector(p01, (1 - s) * t);
        const rect: [Vector3, Vector3, Vector3, Vector3] = [
            bilin(0.2, 0.25),
            bilin(0.8, 0.25),
            bilin(0.8, 0.75),
            bilin(0.2, 0.75),
        ];
        const edges = authorRectangle(mesh, sideFace!, rect);

        // EVERY rectangle edge stayed a plain line — no false positives.
        for (const he of edges) {
            expect(he.curve.type).toBe('line');
            expect(isSurfaceTrim(he.curve)).toBe(false);
        }
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a rectangle drawn on a genuinely planar host (no rails) stays all-LineCurve', () => {
        // Build a large flat sketch quad in the XY plane (kind 'planar' or
        // an all-line ruled quad — either way `retagEdgeAsSurfaceTrim`
        // must keep lines). Then inscribe a small rectangle inside it.
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(10, 0, 0));
        const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(10, 10, 0));
        const { vertex: d } = mesh.makeEdgeVertex(c, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(d, a);
        const host = [...mesh.faces.values()][0];

        const rect: [Vector3, Vector3, Vector3, Vector3] = [
            new Vector3(3, 3, 0),
            new Vector3(7, 3, 0),
            new Vector3(7, 7, 0),
            new Vector3(3, 7, 0),
        ];
        const edges = authorRectangle(mesh, host, rect);
        for (const he of edges) {
            expect(he.curve.type).toBe('line');
        }
        // The host face has an inner loop; everything stays valid.
        const hostFresh = mesh.faces.get(host.id)!;
        expect(hostFresh.innerLoops.length).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('a flat quad tagged ruled carries no surface trim (found by the tool fuzzer)', () => {
    // A flat four-sided face is tagged `ruled` (ADR-003). Its bilinear
    // (u, v) is not affine unless the quad is a parallelogram, so a
    // `uv-line` between two points of it bows off their chord and was kept
    // as a trim; the next split of the outline re-tagged the face `planar`
    // and left the trim on a host with no rail pair (rule 15).
    it('a line drawn on it stays a line', () => {
        const mesh = new HalfEdgeMesh();
        const corners = [new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(5, 3, 0), new Vector3(1, 2, 0)]
            .map((p) => mesh.addVertex(p));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(corners[i], corners[(i + 1) % 4]);
        const quad = [...mesh.faces.values()][0];
        expect(quad.surface.kind).toBe('ruled');
        const a = mesh.addVertex(new Vector3(1.5, 0.5, 0));
        const b = mesh.addVertex(new Vector3(3.5, 2, 0));
        const [seg] = sketchDrawSegment(mesh, a, b);
        expect(mesh.surfaceTrimForChord(a.position, b.position, quad)).toBeNull();
        expect(retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(quad.id)!)).toBe(false);
        expect(seg.curve.type).toBe('line');
        expect(validateMesh(mesh)).toEqual([]);
    });
});
