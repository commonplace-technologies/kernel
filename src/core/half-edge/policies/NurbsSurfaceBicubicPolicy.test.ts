/**
 * ADR-043 Phase B — tests for the `nurbs-surface-bicubic` face-kind
 * policy.
 *
 * Two fixtures:
 *  - 4×4 NURBS surface (no internal knots) — boundary loop has 4
 *    half-edges and 4 corner vertices. Exercises the simple case
 *    matching a single rational bicubic Bezier patch.
 *  - 5×4 NURBS surface (1 internal u-knot at 0.5, 0 internal v-knots)
 *    — boundary has 6 half-edges (2 along v=0, 1 along u=1, 2 along
 *    v=1, 1 along u=0) and 6 vertices (4 corners + 2 interior
 *    boundary seams). Exercises the non-corner boundary-vertex
 *    permit path.
 *
 * Per ADR-043 §"Tier 2 policies", the NURBS-surface policy:
 *
 *  - Permits corner-vertex translates (corner controls update).
 *  - Permits non-corner boundary-vertex translates (the
 *    corresponding boundary controls along the same edge of the net
 *    re-fit; the application path is Phase C's responsibility).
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
import { NURBS_SURFACE_BICUBIC_POLICY } from './NurbsSurfaceBicubicPolicy';
import { isNurbsSurfaceBicubicFace } from '../FaceSurface';
import type { NurbsSurfaceBicubic } from '../../math/NurbsSurfaceMath';

/**
 * Build a flat 4×4 NURBS surface (planar in z=0). No internal knots,
 * so the boundary loop is a single rational cubic Bezier per side —
 * exactly four corner vertices on the boundary.
 *
 * Mirrors the `makeFlatNurbs4x4` fixture in the ADR-035 face test;
 * picked for the same reason (it's the simplest valid 4×4 NURBS).
 */
function makeFlatNurbs4x4(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, 0));
            weights.push(1);
        }
    }
    return {
        degreeU: 3,
        degreeV: 3,
        controls,
        weights,
        countU: 4,
        countV: 4,
        knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
        knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

/**
 * Build a 5×4 NURBS surface with one internal knot at u=0.5. The
 * surface is a flat rectangle (z=0 everywhere); the internal knot
 * adds an interior seam vertex on the v=0 and v=1 boundaries. After
 * authoring the face, the boundary loop has 6 half-edges and 6
 * vertices: 4 corners + 2 non-corner seams (one on v=0, one on v=1).
 */
function makeFlatNurbs5x4(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, 0));
            weights.push(1);
        }
    }
    return {
        degreeU: 3,
        degreeV: 3,
        controls,
        weights,
        countU: 5,
        countV: 4,
        knotsU: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
        knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

/** Build a fresh mesh + NURBS face for one test using the 4×4 fixture. */
function makeNurbs4x4TestFace(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const surface = makeFlatNurbs4x4();
    const face = mesh.makeNurbsSurfaceBicubicFace(surface);
    if (!face) throw new Error('failed to build NURBS 4×4 face');
    if (!isNurbsSurfaceBicubicFace(face.surface)) {
        throw new Error('face surface kind mismatch');
    }
    return { mesh, face };
}

/** Build a fresh mesh + NURBS face using the 5×4 fixture. */
function makeNurbs5x4TestFace(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const surface = makeFlatNurbs5x4();
    const face = mesh.makeNurbsSurfaceBicubicFace(surface);
    if (!face) throw new Error('failed to build NURBS 5×4 face');
    if (!isNurbsSurfaceBicubicFace(face.surface)) {
        throw new Error('face surface kind mismatch');
    }
    return { mesh, face };
}

describe('NurbsSurfaceBicubicPolicy — dispatcher metadata', () => {
    it('reports its own face kind', () => {
        expect(NURBS_SURFACE_BICUBIC_POLICY.kind).toBe('nurbs-surface-bicubic');
    });
});

describe('NurbsSurfaceBicubicPolicy — translate-vertex (4×4 surface, corner vertices only)', () => {
    it('permits translation of a corner vertex', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const corner = face.outerLoop!.vertex;
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('nurbs-surface-bicubic');
        // userExplanation should reference the corner control update.
        expect(result.userExplanation.toLowerCase()).toContain('corner');
    });

    it('permits translation of an off-face vertex', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const orphan = mesh.addVertex(new Vector3(100, 100, 100));
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: orphan, delta: new Vector3(0, 0, 1) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });
});

describe('NurbsSurfaceBicubicPolicy — translate-vertex (5×4 surface, non-corner boundary vertices)', () => {
    it('permits translation of a non-corner boundary vertex (poly-Bezier seam)', () => {
        const { mesh, face } = makeNurbs5x4TestFace();
        // The 5×4 NURBS has a non-trivial boundary loop. Walk the
        // boundary and find a vertex that is NOT one of the four
        // corners (i.e., not at the integer-coordinate corners of the
        // (i, j) net). For our fixture, corners sit at:
        //   v00 = (0, 0, 0),  v10 = (4, 0, 0),
        //   v11 = (4, 3, 0),  v01 = (0, 3, 0).
        // The two seam vertices sit at the v=0 and v=3 boundary at
        // u=0.5 — but the boundary curve is a NURBS, so the actual seam
        // position is the NURBS surface sample at (u, v) = (0.5, 0)
        // (or (0.5, 3)). For a flat rectangle the sample is just
        // (2, 0, 0) and (2, 3, 0) — the seam vertices sit at x=2 along
        // the v=0 and v=3 boundaries.
        const allVerts: ReturnType<HalfEdgeMesh['getFaceVertices']> =
            mesh.getFaceVertices(face, 'outer');
        const cornerPositions = [
            new Vector3(0, 0, 0),
            new Vector3(4, 0, 0),
            new Vector3(4, 3, 0),
            new Vector3(0, 3, 0),
        ];
        const seam = allVerts.find((v) =>
            !cornerPositions.some((c) => v.position.distanceTo(c) < 1e-9),
        );
        if (!seam) throw new Error('expected at least one non-corner boundary vertex');
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: seam, delta: new Vector3(0, 0, 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('nurbs-surface-bicubic');
        // userExplanation should reference non-corner / boundary control.
        expect(result.userExplanation.toLowerCase()).toContain('boundary');
    });

    it('permits translation of a corner vertex on the 5×4 surface', () => {
        const { mesh, face } = makeNurbs5x4TestFace();
        // Find a vertex at (0, 0, 0) — the v00 corner.
        const allVerts = mesh.getFaceVertices(face, 'outer');
        const corner = allVerts.find(
            (v) => v.position.distanceTo(new Vector3(0, 0, 0)) < 1e-9,
        );
        if (!corner) throw new Error('expected v00 corner');
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        // The corner vs non-corner path produces different explanations;
        // the corner path mentions "corner" explicitly.
        expect(result.userExplanation.toLowerCase()).toContain('corner');
    });
});

describe('NurbsSurfaceBicubicPolicy — translate-edge', () => {
    it('rejects translate-edge on the face\'s boundary', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const edge = face.outerLoop!;
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-edge', edge, delta: new Vector3(0, 0, 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe(
            'nurbs-surface-well-formedness',
        );
        expect(result.brokenInvariants[0].severity).toBe('error');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });

    it('permits translate-edge for an edge that is not on this face', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        // Author a SECOND NURBS face elsewhere; use its boundary edge.
        const offsetSurface = makeFlatNurbs4x4();
        const offsetControls = offsetSurface.controls.map(
            (c) => new Vector3(c.x + 100, c.y + 100, c.z),
        );
        const other = mesh.makeNurbsSurfaceBicubicFace({
            ...offsetSurface,
            controls: offsetControls,
        });
        if (!other) throw new Error('failed to build second NURBS face');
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

describe('NurbsSurfaceBicubicPolicy — translate-face / rotate-face (rigid)', () => {
    it('permits a rigid translation of the entire face', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'translate-face', face, delta: new Vector3(5, 10, 15) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('nurbs-surface-bicubic');
        expect(result.userExplanation.toLowerCase()).toContain('nurbs');
    });

    it('permits a rigid rotation around an arbitrary axis', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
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
        expect(result.userExplanation.toLowerCase()).toContain('isometry');
    });
});

describe('NurbsSurfaceBicubicPolicy — split-face-by-edge / split-face-by-loop', () => {
    it('rejects split-face-by-edge with convert-to-ruled proposal', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const verts = mesh.getFaceVertices(face, 'outer');
        const result = analyzeEditOnFace(
            face,
            {
                kind: 'split-face-by-edge',
                face,
                fromV: verts[0],
                toV: verts[2],
            },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'nurbs-surface-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });

    it('rejects split-face-by-loop with convert-to-ruled proposal', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'split-face-by-loop', face, innerLoopVertices: [] },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'nurbs-surface-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });
});

describe('NurbsSurfaceBicubicPolicy — merge-faces-across-edge', () => {
    it('rejects merge-faces-across-edge with keep-separate proposal', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'merge-faces-across-edge', edge: face.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'nurbs-surface-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('keep-separate');
    });
});

describe('NurbsSurfaceBicubicPolicy — delete-edge / collapse-edge', () => {
    it('rejects delete-edge with convert-to-ruled proposal', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'delete-edge', edge: face.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'nurbs-surface-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });

    it('rejects collapse-edge with convert-to-ruled proposal', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const result = analyzeEditOnFace(
            face,
            { kind: 'collapse-edge', edge: face.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants[0].invariant).toBe(
            'nurbs-surface-well-formedness',
        );
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('convert-to-ruled');
    });
});

describe('NurbsSurfaceBicubicPolicy — userExplanation is never empty', () => {
    it('always produces a non-empty userExplanation string', () => {
        const { mesh, face } = makeNurbs4x4TestFace();
        const corner = face.outerLoop!.vertex;
        const edge = face.outerLoop!;
        const verts = mesh.getFaceVertices(face, 'outer');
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
                fromV: verts[0],
                toV: verts[2],
            },
            { kind: 'split-face-by-loop', face, innerLoopVertices: [] },
            { kind: 'merge-faces-across-edge', edge },
            { kind: 'delete-edge', edge },
            { kind: 'collapse-edge', edge },
        ];
        for (const ed of allEdits) {
            const result = analyzeEditOnFace(face, ed, mesh);
            expect(result.userExplanation.length).toBeGreaterThan(0);
            // resultKind is preserved across all edit kinds.
            expect(result.resultKind).toBe('nurbs-surface-bicubic');
        }
    });
});
