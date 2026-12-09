/**
 * ADR-043 Phase A — tests for the `tangent-developable` face-kind policy.
 *
 * The fixture builds a tangent-developable face from a helix-like
 * cubic Bezier directrix. The surface is `S(t, s) = c(t) + s · c'(t)`,
 * developable by construction.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { Face, Vertex } from '../HalfEdgeMesh';
import type { BezierCurve } from '../EdgeCurve';
import { analyzeEditOnFace } from '../FaceKindInvariantPolicy';
import { TANGENT_DEVELOPABLE_POLICY } from './TangentDevelopablePolicy';
import { isTangentDevelopable } from '../FaceSurface';

/**
 * Cubic Bezier directrix shaped like a helical projection. Non-collinear
 * controls so `c'(t)` is non-zero throughout and `c''(t)` is non-zero.
 */
function makeHelixDirectrix(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 1, 0.3),
            new Vector3(2, 1, 0.7),
            new Vector3(3, 0, 1),
        ],
    };
}

/**
 * Build a tangent-developable face. Returns the mesh and the face,
 * plus the directrix (deep-copied inside the face for reference).
 */
function makeTangentDevelopableTestFace(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const directrix = makeHelixDirectrix();
    const face = mesh.makeTangentDevelopableFace(directrix, [0.2, 1.0]);
    if (!face) throw new Error('failed to build tangent-developable face');
    return { mesh, face };
}

describe('TangentDevelopablePolicy — dispatcher metadata', () => {
    it('reports its own face kind', () => {
        expect(TANGENT_DEVELOPABLE_POLICY.kind).toBe('tangent-developable');
    });
});

describe('TangentDevelopablePolicy — translate-vertex', () => {
    it('rejects translation of a boundary corner vertex', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        // Pick the first vertex of the outer loop.
        const corner = face.outerLoop!.vertex;
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe('tangent-developable-construction');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });

    it('permits when the vertex is not on the face', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        const orphan = mesh.addVertex(new Vector3(100, 100, 100));
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: orphan, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('tangent-developable');
    });

    it('permits a directrix-control translation that keeps |c\'(t)| non-zero', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        if (!isTangentDevelopable(face.surface)) throw new Error('expected tangent-developable');
        // Create a synthetic Vertex at the position of the directrix's
        // first control point. The policy matches by position, not
        // identity, so this exercises the directrix-control path.
        const dir = face.surface.directrix;
        if (!('type' in dir) || dir.type !== 'bezier-cubic') throw new Error('expected bezier directrix');
        const controlPos = dir.controls[1]; // P1 — interior control
        const synthetic = mesh.addVertex(controlPos.clone());
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: synthetic, delta: new Vector3(0.1, 0, 0) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });

    it('rejects a directrix-control translation that collapses |c\'(t)| to zero', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        if (!isTangentDevelopable(face.surface)) throw new Error('expected tangent-developable');
        const dir = face.surface.directrix;
        if (!('type' in dir) || dir.type !== 'bezier-cubic') throw new Error('expected bezier directrix');
        // Move all four controls to coincide with P0 — the directrix
        // collapses to a single point and `c'(t) = 0` everywhere. The
        // single edit we drive is on P1 to make it coincide with P0;
        // the resulting |c'(t)| is dominated by P2 vs P0 / P3 vs P0
        // contributions but with P1 ≈ P0, the entry rate at t=0
        // collapses (`c'(0) = 3 (P1 - P0)`).
        const p1Pos = dir.controls[1];
        const p0Pos = dir.controls[0];
        const synthetic = mesh.addVertex(p1Pos.clone());
        const delta = new Vector3().subVectors(p0Pos, p1Pos);
        // Also need to do the same for P2 → P3 so the tangent
        // collapses across the WHOLE range, not just at t=0. The
        // simplest "collapse the directrix" is moving P1 to coincide
        // with P0, P2 to coincide with P3.
        // For this test we only move P1; the policy should still
        // detect a zero-speed sample at t=0 (where c'(0) ≈ 3(P1-P0) ≈ 0).
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: synthetic, delta },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe('tangent-developable-construction');
        expect(result.brokenInvariants[0].severity).toBe('error');
    });
});

describe('TangentDevelopablePolicy — translate-edge / translate-face / rotate-face', () => {
    it('rejects translate-edge on the face', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        const edge = face.outerLoop!;
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-edge', edge, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe('tangent-developable-construction');
    });

    it('permits a rigid translation', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-face', face, delta: new Vector3(5, 10, 15) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.resultKind).toBe('tangent-developable');
    });

    it('permits a rigid rotation', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        const result = analyzeEditOnFace(
            face,
            {
                kind: 'rotate-face',
                face,
                axis: new Vector3(0, 0, 1),
                pivot: new Vector3(0, 0, 0),
                angle: Math.PI / 3,
            },
            mesh,
        );
        expect(result.permitted).toBe('permit');
    });
});

describe('TangentDevelopablePolicy — split-face-by-edge / split-face-by-loop', () => {
    it('rejects split-face-by-edge with convert-both-halves-to-ruled', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        // Two arbitrary boundary corners; the policy rejects on shape
        // regardless of which corners are picked.
        const verts: Vertex[] = [];
        let h = face.outerLoop!;
        do { verts.push(h.vertex); h = h.next!; } while (h !== face.outerLoop);
        const result = analyzeEditOnFace(
            face,
            { kind: 'split-face-by-edge', face, fromV: verts[0], toV: verts[2] },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-both-halves-to-ruled');
    });

    it('rejects split-face-by-loop with convert-to-ruled', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'split-face-by-loop', face, innerLoopVertices: [] },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });
});

describe('TangentDevelopablePolicy — merge / delete / collapse', () => {
    it('rejects merge-faces-across-edge with convert-to-ruled', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'merge-faces-across-edge', edge: face.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });

    it('rejects delete-edge on a boundary edge', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'delete-edge', edge: face.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });

    it('rejects collapse-edge on a boundary edge', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'collapse-edge', edge: face.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });
});

describe('TangentDevelopablePolicy — userExplanation is never empty', () => {
    it('always produces a non-empty userExplanation string', () => {
        const { mesh, face } = makeTangentDevelopableTestFace();
        const corner = face.outerLoop!.vertex;
        const edge = face.outerLoop!;
        const allEdits: Array<Parameters<typeof analyzeEditOnFace>[1]> = [
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 1) },
            { kind: 'translate-edge', edge, delta: new Vector3(0, 0, 1) },
            { kind: 'translate-face', face, delta: new Vector3(1, 0, 0) },
            { kind: 'rotate-face', face, axis: new Vector3(0, 0, 1), pivot: new Vector3(0, 0, 0), angle: 0.1 },
            { kind: 'split-face-by-loop', face, innerLoopVertices: [] },
            { kind: 'merge-faces-across-edge', edge },
            { kind: 'delete-edge', edge },
            { kind: 'collapse-edge', edge },
        ];
        for (const ed of allEdits) {
            const result = analyzeEditOnFace(face, ed, mesh);
            expect(result.userExplanation.length).toBeGreaterThan(0);
        }
    });
});
