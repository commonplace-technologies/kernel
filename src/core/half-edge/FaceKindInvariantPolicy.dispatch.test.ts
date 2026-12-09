/**
 * ADR-043 Phase A — dispatch integration test for the
 * {@link FaceKindInvariantPolicy} registry.
 *
 * Builds a single mesh with one face of each Tier 1 kind plus the
 * two Tier 2 kinds (stubs), then verifies that `analyzeEditOnFace`
 * routes to the correct policy by checking the policy-specific
 * verdict shape on a representative edit.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import { addCuboidShell } from './CuboidBuilder';
import {
    analyzeEditOnFace,
    POLICIES,
    EditRejection,
} from './FaceKindInvariantPolicy';
import type { FaceSurfaceKind } from './FaceSurface';

describe('FaceKindInvariantPolicy.POLICIES registry', () => {
    it('exposes a policy for every FaceSurfaceKind', () => {
        const required: FaceSurfaceKind[] = [
            'planar',
            'ruled',
            'developable-bezier',
            'tangent-developable',
            'rational-bezier-bicubic-patch',
            'nurbs-surface-bicubic',
        ];
        for (const kind of required) {
            expect(POLICIES[kind]).toBeDefined();
            expect(POLICIES[kind].kind).toBe(kind);
        }
    });

    it('every policy.kind matches the registry key', () => {
        for (const [key, policy] of Object.entries(POLICIES)) {
            expect(policy.kind).toBe(key);
        }
    });
});

describe('FaceKindInvariantPolicy — dispatch routes by face.surface.kind', () => {
    it('routes a planar face to the PlanarPolicy', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        // Find the bottom face (centroid.z === 0) — its plane is z=0,
        // so a corner translate along (0, 0, 1) is perpendicular to
        // the plane and triggers the planarity violation.
        let face: Face | null = null;
        for (const f of mesh.faces.values()) {
            const centroid = new Vector3();
            let n = 0;
            let h = f.outerLoop!;
            do { centroid.add(h.vertex.position); n++; h = h.next!; } while (h !== f.outerLoop);
            centroid.divideScalar(n);
            if (Math.abs(centroid.z) < 1e-9) { face = f; break; }
        }
        if (!face) throw new Error('no bottom face');
        face.surface = { kind: 'planar' };
        const corner = face.outerLoop!.vertex;
        // A small out-of-plane translate triggers the PlanarPolicy's
        // confirm-with-planarity-violation path — a planar-specific
        // signature no other policy would produce.
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(result.permitted).toBe('confirm');
        expect(result.brokenInvariants[0].invariant).toBe('planarity');
        expect(result.resultKind).toBe('planar');
    });

    it('routes a ruled face to the RuledPolicy', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        // The first face is already kind: 'ruled' by default per ADR-003.
        const face = Array.from(mesh.faces.values())[0];
        expect(face.surface.kind).toBe('ruled');
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-face', face, delta: new Vector3(1, 0, 0) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.resultKind).toBe('ruled');
    });

    it('routes a developable-bezier face to the DevelopableBezierPolicy', () => {
        const mesh = new HalfEdgeMesh();
        const a: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 2, 0),
                new Vector3(2, 2, 0),
                new Vector3(3, 0, 0),
            ],
        };
        const b: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                a.controls[0].clone().add(new Vector3(0, 0, 1)),
                a.controls[1].clone().add(new Vector3(0, 0, 1)),
                a.controls[2].clone().add(new Vector3(0, 0, 1)),
                a.controls[3].clone().add(new Vector3(0, 0, 1)),
            ],
        };
        const va0 = mesh.addVertex(a.controls[0].clone());
        const va3 = mesh.addVertex(a.controls[3].clone());
        const railA = mesh.makeBezierEdge(va0, va3, a);
        const vb0 = mesh.addVertex(b.controls[3].clone());
        const vb3 = mesh.addVertex(b.controls[0].clone());
        const railB = mesh.makeBezierEdge(vb0, vb3, b);
        const face = mesh.makeDevelopableBezierFace(railA, railB);
        if (!face) throw new Error('failed to build developable-bezier face');
        expect(face.surface.kind).toBe('developable-bezier');
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-face', face, delta: new Vector3(1, 0, 0) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.resultKind).toBe('developable-bezier');
    });

    it('routes a tangent-developable face to the TangentDevelopablePolicy', () => {
        const mesh = new HalfEdgeMesh();
        const directrix: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 1, 0.3),
                new Vector3(2, 1, 0.7),
                new Vector3(3, 0, 1),
            ],
        };
        const face = mesh.makeTangentDevelopableFace(directrix, [0.2, 1.0]);
        if (!face) throw new Error('failed to build tangent-developable face');
        expect(face.surface.kind).toBe('tangent-developable');
        // Boundary-corner translate → reject (the TangentDevelopable-
        // specific verdict no other policy produces for this gesture).
        const corner = face.outerLoop!.vertex;
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe('tangent-developable-construction');
        expect(result.resultKind).toBe('tangent-developable');
    });

    it('routes a rational-bezier-bicubic-patch face to the RationalBezierBicubicPatchPolicy', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const face = Array.from(mesh.faces.values())[0] as Face;
        // Re-tag with a minimal valid bicubic-patch descriptor (16
        // controls + 16 weights). The geometry stays cuboid; only
        // the surface tag flips so we exercise dispatch.
        const controls: Vector3[] = [];
        const weights: number[] = [];
        for (let i = 0; i < 16; i++) {
            controls.push(new Vector3(i, 0, 0));
            weights.push(1);
        }
        face.surface = {
            kind: 'rational-bezier-bicubic-patch',
            controls,
            weights,
        };
        // Phase B: rigid translate is permitted (well-formedness preserved
        // under isometry). The userExplanation references the bicubic
        // patch's controls — a policy-specific signature no other policy
        // produces.
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-face', face, delta: new Vector3(1, 0, 0) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.userExplanation.toLowerCase()).toContain('bicubic');
        expect(result.resultKind).toBe('rational-bezier-bicubic-patch');
    });

    it('routes a nurbs-surface-bicubic face to the NurbsSurfaceBicubicPolicy', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const face = Array.from(mesh.faces.values())[0] as Face;
        // Minimal NURBS surface — 4×4 control net, clamped knots.
        const controls: Vector3[] = [];
        const weights: number[] = [];
        for (let i = 0; i < 16; i++) {
            controls.push(new Vector3(i, 0, 0));
            weights.push(1);
        }
        face.surface = {
            kind: 'nurbs-surface-bicubic',
            surface: {
                degreeU: 3,
                degreeV: 3,
                controls,
                weights,
                countU: 4,
                countV: 4,
                knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
                knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
            },
        };
        // Phase B: rigid translate is permitted (well-formedness
        // preserved under isometry). The userExplanation references the
        // NURBS controls — a policy-specific signature.
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-face', face, delta: new Vector3(1, 0, 0) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.userExplanation.toLowerCase()).toContain('nurbs');
        expect(result.resultKind).toBe('nurbs-surface-bicubic');
    });
});

describe('FaceKindInvariantPolicy.EditRejection', () => {
    it('carries the analysis on its instance and extends Error', () => {
        const mesh = new HalfEdgeMesh();
        const directrix: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                new Vector3(0, 0, 0),
                new Vector3(1, 1, 0.3),
                new Vector3(2, 1, 0.7),
                new Vector3(3, 0, 1),
            ],
        };
        const face = mesh.makeTangentDevelopableFace(directrix, [0.2, 1.0])!;
        const corner = face.outerLoop!.vertex;
        const analysis = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(analysis.permitted).toBe('reject');
        const err = new EditRejection(analysis);
        expect(err).toBeInstanceOf(Error);
        expect(err.name).toBe('EditRejection');
        expect(err.analysis).toBe(analysis);
        expect(err.message).toContain('rejected');
    });
});
