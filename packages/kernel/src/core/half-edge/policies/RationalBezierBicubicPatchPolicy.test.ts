/**
 * ADR-043 Phase B — tests for the `rational-bezier-bicubic-patch`
 * face-kind policy.
 *
 * The fixture builds a flat 4×4 rational bicubic Bezier patch (16
 * controls on a uniform grid, all weights = 1) via
 * `HalfEdgeMesh.makeRationalBezierBicubicPatchFace`. The resulting
 * face has 4 corner vertices and 4 boundary half-edges (one rational
 * cubic Bezier per side, derived from rows / columns of the 4×4 net).
 *
 * Per ADR-043 §"Tier 2 policies", the bicubic-patch policy:
 *
 *  - Permits corner-vertex translates (the corresponding corner
 *    control of the 4×4 net updates).
 *  - Rejects non-corner boundary translates (the 4-corner-vertex
 *    construction invariant).
 *  - Rejects translate-edge (boundary edges derive from the net;
 *    translate corner vertices individually).
 *  - Permits rigid translate-face / rotate-face (well-formedness
 *    preserved under isometry).
 *  - Rejects topology-modifying edits (split, merge, delete-edge,
 *    collapse-edge) for v1 — proposal `convert-to-ruled` (or
 *    `keep-separate` for merge).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { Face } from '../HalfEdgeMesh';
import { analyzeEditOnFace } from '../FaceKindInvariantPolicy';
import { RATIONAL_BEZIER_BICUBIC_PATCH_POLICY } from './RationalBezierBicubicPatchPolicy';
import { isRationalBezierBicubicPatchFace } from '../FaceSurface';

/**
 * Build a flat 4×4 rational bicubic Bezier patch. All 16 controls
 * lie on a uniform grid in the z=0 plane; all 16 weights are 1.
 * Mirrors the `makeFlatRectanglePatch` fixture in the F5a Phase
 * 3d-kernel test file — picked here because the test only inspects
 * the descriptor / vertex topology, not the patch's geometric
 * behavior, so the simplest valid net suffices.
 */
function makeFlatPatch(): { controls: Vector3[]; weights: number[] } {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, 0));
            weights.push(1);
        }
    }
    return { controls, weights };
}

/** Build a fresh mesh + bicubic-patch face for one test. */
function makeBicubicPatchTestFace(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const { controls, weights } = makeFlatPatch();
    const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights);
    if (!face) throw new Error('failed to build rational bicubic patch face');
    if (!isRationalBezierBicubicPatchFace(face.surface)) {
        throw new Error('face surface kind mismatch');
    }
    return { mesh, face };
}

describe('RationalBezierBicubicPatchPolicy — dispatcher metadata', () => {
    it('reports its own face kind', () => {
        expect(RATIONAL_BEZIER_BICUBIC_PATCH_POLICY.kind).toBe(
            'rational-bezier-bicubic-patch',
        );
    });
});

describe('RationalBezierBicubicPatchPolicy — translate-vertex', () => {
    it('permits translation of a corner vertex (one of the 4 boundary corners)', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        // The face's outer-loop walk yields exactly 4 corner vertices
        // for a flat 4×4 patch (no internal knots).
        const corner = face.outerLoop!.vertex;
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('rational-bezier-bicubic-patch');
    });

    it('permits translation of an off-face vertex', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const orphan = mesh.addVertex(new Vector3(100, 100, 100));
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: orphan, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('rational-bezier-bicubic-patch');
    });
});

describe('RationalBezierBicubicPatchPolicy — translate-edge', () => {
    it('rejects translate-edge on the face\'s boundary', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const edge = face.outerLoop!;
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-edge', edge, delta: new Vector3(0, 0, 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe(
            'bicubic-patch-well-formedness',
        );
        expect(result.brokenInvariants[0].severity).toBe('error');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });

    it('permits translate-edge for an edge that is not on this face', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        // Author a SECOND bicubic patch face in a disjoint region of
        // the mesh, and use its boundary edge — which is unrelated to
        // `face`'s outer loop.
        const offsetControls = makeFlatPatch().controls.map(
            (c) => new Vector3(c.x + 100, c.y + 100, c.z),
        );
        const offsetWeights = makeFlatPatch().weights;
        const other = mesh.makeRationalBezierBicubicPatchFace(
            offsetControls,
            offsetWeights,
        );
        if (!other) throw new Error('failed to build second patch face');
        const foreignEdge = other.outerLoop!;
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-edge', edge: foreignEdge, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });
});

describe('RationalBezierBicubicPatchPolicy — translate-face / rotate-face (rigid)', () => {
    it('permits a rigid translation of the entire face', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-face', face, delta: new Vector3(5, 10, 15) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('rational-bezier-bicubic-patch');
        // userExplanation should reference the 16-control patch nature
        // — a policy-specific signature.
        expect(result.userExplanation.toLowerCase()).toContain('16 controls');
    });

    it('permits a rigid rotation around an arbitrary axis', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const result = analyzeEditOnFace(
            face,
            {
                kind: 'rotate-face',
                face,
                axis: new Vector3(0, 0, 1),
                pivot: new Vector3(0, 0, 0),
                angle: Math.PI / 4,
            },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        // userExplanation references the isometry-preserves-well-
        // formedness story.
        expect(result.userExplanation.toLowerCase()).toContain('isometry');
    });
});

describe('RationalBezierBicubicPatchPolicy — split-face-by-edge / split-face-by-loop', () => {
    it('rejects split-face-by-edge with convert-to-ruled proposal', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const verts: Array<{ vertex: ReturnType<HalfEdgeMesh['addVertex']> }> = [];
        let h = face.outerLoop!;
        do { verts.push({ vertex: h.vertex }); h = h.next!; } while (h !== face.outerLoop);
        const result = analyzeEditOnFace(
            face,
            {
                kind: 'split-face-by-edge',
                face,
                fromV: verts[0].vertex,
                toV: verts[2].vertex,
            },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'bicubic-patch-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });

    it('rejects split-face-by-loop with convert-to-ruled proposal', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'split-face-by-loop', face, innerLoopVertices: [] },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'bicubic-patch-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });
});

describe('RationalBezierBicubicPatchPolicy — merge-faces-across-edge', () => {
    it('rejects merge-faces-across-edge with keep-separate proposal', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'merge-faces-across-edge', edge: face.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'bicubic-patch-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('keep-separate');
    });
});

describe('RationalBezierBicubicPatchPolicy — delete-edge / collapse-edge', () => {
    it('rejects delete-edge with convert-to-ruled proposal', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'delete-edge', edge: face.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'bicubic-patch-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });

    it('rejects collapse-edge with convert-to-ruled proposal', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'collapse-edge', edge: face.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'bicubic-patch-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });
});

describe('RationalBezierBicubicPatchPolicy — userExplanation is never empty', () => {
    it('always produces a non-empty userExplanation string', () => {
        const { mesh, face } = makeBicubicPatchTestFace();
        const corner = face.outerLoop!.vertex;
        const edge = face.outerLoop!;
        const verts: Array<{ vertex: ReturnType<HalfEdgeMesh['addVertex']> }> = [];
        let h = face.outerLoop!;
        do { verts.push({ vertex: h.vertex }); h = h.next!; } while (h !== face.outerLoop);
        const allEdits: Array<Parameters<typeof analyzeEditOnFace>[1]> = [
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 1) },
            { kind: 'translate-edge', edge, delta: new Vector3(0, 0, 1) },
            { kind: 'translate-face', face, delta: new Vector3(1, 0, 0) },
            {
                kind: 'rotate-face',
                face,
                axis: new Vector3(0, 0, 1),
                pivot: new Vector3(0, 0, 0),
                angle: 0.1,
            },
            {
                kind: 'split-face-by-edge',
                face,
                fromV: verts[0].vertex,
                toV: verts[2].vertex,
            },
            { kind: 'split-face-by-loop', face, innerLoopVertices: [] },
            { kind: 'merge-faces-across-edge', edge },
            { kind: 'delete-edge', edge },
            { kind: 'collapse-edge', edge },
        ];
        for (const ed of allEdits) {
            const result = analyzeEditOnFace(face, ed, mesh);
            expect(result.userExplanation.length).toBeGreaterThan(0);
            // resultKind is preserved across all edit kinds — the
            // policy never proposes a kind change without a proposal
            // (the convert-to-ruled proposals advise the kernel to
            // re-tag, but the policy's `resultKind` reflects the
            // outcome of applying the edit unchanged).
            expect(result.resultKind).toBe('rational-bezier-bicubic-patch');
        }
    });
});
