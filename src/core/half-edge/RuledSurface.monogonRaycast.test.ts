/**
 * ADR-026 Phase 3 step 1 — `raycastFace` admits 1-edge arc-boundary
 * (monogon) and 2-edge arc-boundary (digon) face hosts.
 *
 * Background: a Circle authored via `makeCircleEdge` is a planar
 * monogon disk — 1 vertex, 1 arc half-edge, `surface.kind === 'planar'`.
 * The legacy `raycastFace` planar-fan branch gated on
 * `vertices.length < 3 → false`, so every hover/snap raycast
 * silently missed the disk. Step 1 closes that gap by tessellating the
 * arc adaptively and fanning triangles from the rim samples to the
 * arc's center.
 *
 * The digon case mirrors the substrate (`MonogonDigon.test.ts`): two
 * arcs sharing endpoints (lens), or one arc plus one chord (half-disk).
 * Each arc edge contributes its own fan to the chord midpoint of its
 * endpoints; the union of fans approximates the lens/half-disk region.
 *
 * After this change lands, the extrude tool / the host's snapping still gate on
 * `verts.length < 3` (those gates are removed in step 2). These kernel-
 * level tests confirm the substrate is correct so step 2's tool-layer
 * gate removal isn't exposing a bug.
 */
import { describe, it, expect } from 'vitest';
import { Vector3, Ray } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { raycastFace } from './RuledSurface';
import type { ArcCurve } from './EdgeCurve';

describe('raycastFace — monogon planar disk (ADR-026 step 1)', () => {
    it('hits a planar monogon disk at the disk center', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        const vertices = mesh.getFaceVertices(face);
        // Ray from above pointing straight down at (0, 0, 0).
        const ray = new Ray(new Vector3(0, 0, 10), new Vector3(0, 0, -1));
        const out = new Vector3();
        const hit = raycastFace(face, vertices, ray, out);
        expect(hit).toBe(true);
        // Hit should be on the disk's plane (z=0) at the center.
        expect(out.x).toBeCloseTo(0, 6);
        expect(out.y).toBeCloseTo(0, 6);
        expect(out.z).toBeCloseTo(0, 6);
    });

    it('hits a planar monogon disk near the rim', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        const vertices = mesh.getFaceVertices(face);
        // Ray pointing straight down through (4.5, 0, 10).
        const ray = new Ray(new Vector3(4.5, 0, 10), new Vector3(0, 0, -1));
        const out = new Vector3();
        const hit = raycastFace(face, vertices, ray, out);
        expect(hit).toBe(true);
        expect(out.x).toBeCloseTo(4.5, 5);
        expect(out.y).toBeCloseTo(0, 5);
        expect(out.z).toBeCloseTo(0, 5);
    });

    it('misses outside the disk boundary', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        const vertices = mesh.getFaceVertices(face);
        // Ray through (5.5, 0, 10) — clearly outside the r=5 disk.
        const ray = new Ray(new Vector3(5.5, 0, 10), new Vector3(0, 0, -1));
        const out = new Vector3();
        const hit = raycastFace(face, vertices, ray, out);
        expect(hit).toBe(false);
    });

    it('hits a digon (half-disk: arc + chord)', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-1, 0, 0));
        // Build the chord first (creates a wire — no face yet).
        mesh.makeFaceEdge(v1, v2);
        // Upper semicircular arc with allowDigon → builds the digon.
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arc, false, true);
        expect(mesh.faces.size).toBe(1);
        const face = Array.from(mesh.faces.values())[0];
        const vertices = mesh.getFaceVertices(face);
        expect(vertices.length).toBe(2);

        // Ray through (0, 0.5, 10) — strictly inside the upper
        // half-disk (lens of radius 1 above the x-axis).
        const ray = new Ray(new Vector3(0, 0.5, 10), new Vector3(0, 0, -1));
        const out = new Vector3();
        const hit = raycastFace(face, vertices, ray, out);
        expect(hit).toBe(true);
        expect(out.x).toBeCloseTo(0, 5);
        expect(out.y).toBeCloseTo(0.5, 5);
        expect(out.z).toBeCloseTo(0, 5);
    });

    it('returns the nearest hit when multiple fan triangles intersect', () => {
        // Geometric robustness check: position the ray such that its
        // line passes through several fan triangles' planes. Because
        // every fan triangle lies in the disk's plane (z = 0), every
        // intersected triangle yields the same hit point — so we
        // assert the hit is at the disk plane (z = 0) and at the ray's
        // projected (x, y).
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            5,
            new Vector3(0, 0, 1),
        );
        const vertices = mesh.getFaceVertices(face);
        // Ray angled toward the disk center from above-and-offset.
        const origin = new Vector3(2, 1.5, 10);
        const target = new Vector3(2, 1.5, 0);
        const direction = target.clone().sub(origin).normalize();
        const ray = new Ray(origin, direction);
        const out = new Vector3();
        const hit = raycastFace(face, vertices, ray, out);
        expect(hit).toBe(true);
        // Disk is at z=0 so hit should be at (2, 1.5, 0).
        expect(out.x).toBeCloseTo(2, 5);
        expect(out.y).toBeCloseTo(1.5, 5);
        expect(out.z).toBeCloseTo(0, 5);
        // And the recorded distance is correct (nearest-hit semantics).
        expect(out.distanceTo(origin)).toBeCloseTo(10, 5);
    });
});
