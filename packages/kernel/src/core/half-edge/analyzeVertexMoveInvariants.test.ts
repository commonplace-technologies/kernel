/**
 * ADR-043 Phase C — tests for the vertex-move invariant gate.
 *
 * `analyzeVertexMoveInvariants` is the kernel-side half of the
 * confirmation flow: given the PRE-edit mesh, the moving vertices, and
 * the delta, it folds every affected face's `analyzeEditOnFace` result
 * into a single verdict + the modal payload. These tests pin:
 *
 *  - The "no false positive" contract: valid moves (in-plane translate,
 *    rail-endpoint translate on a ruled face, no-op delta) return `null`
 *    — no modal, no spam (acceptance criterion (e)).
 *  - The "genuine break" path: pushing a planar corner out of plane
 *    returns an outcome carrying the broken `planarity` invariant, a
 *    `confirm` verdict, and the SAFE re-fit proposal as the default
 *    (criteria (a) + (c)).
 *  - Aggregation across multiple affected faces (ADR-043 multi-face).
 *  - The pure helpers `pickRefitProposal` / `faceKindLabel`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face, Vertex } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { TOLERANCES } from '../math/KernelTolerances';
import { BENT_FLAT_FACE_REASON, analyzeVertexMoveInvariants } from './analyzeVertexMoveInvariants';
import { pickRefitProposal, faceKindLabel } from './FaceKindEditRequest';
import type { EditProposal } from './FaceKindInvariantPolicy';

/** Build a unit cuboid; return the mesh + the top (+Z) face. */
function unitCuboidTop(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    let top: Face | null = null;
    for (const face of mesh.faces.values()) {
        const c = new Vector3();
        let n = 0;
        let h = face.outerLoop!;
        do { c.add(h.vertex.position); n++; h = h.next!; } while (h !== face.outerLoop);
        c.divideScalar(n);
        if (Math.abs(c.z - 1) < 1e-9) { top = face; break; }
    }
    if (!top) throw new Error('no top face');
    return { mesh, top };
}

function firstCorner(face: Face): Vertex {
    return face.outerLoop!.vertex;
}

describe('analyzeVertexMoveInvariants — no false positives', () => {
    it('returns null for a no-op (zero) delta on a planar face', () => {
        const { mesh, top } = unitCuboidTop();
        top.surface = { kind: 'planar' };
        const v = firstCorner(top);
        const out = analyzeVertexMoveInvariants(mesh, [v.id], new Vector3(0, 0, 0));
        expect(out).toBeNull();
    });

    it('returns null for an in-plane translate of a planar corner (stays planar)', () => {
        const { mesh, top } = unitCuboidTop();
        top.surface = { kind: 'planar' };
        const v = firstCorner(top);
        // Move within the z=1 plane (pure XY) — planarity preserved.
        const out = analyzeVertexMoveInvariants(mesh, [v.id], new Vector3(0.5, 0.3, 0));
        expect(out).toBeNull();
    });

    it('returns null for a rail-endpoint translate on a ruled cuboid face (permitted)', () => {
        // Cuboid faces are ruled by default (ADR-003). Every corner is a
        // rail endpoint, so the ruled policy PERMITS the translate — the
        // gate must not surface a modal.
        const { mesh, top } = unitCuboidTop();
        expect(top.surface.kind).toBe('ruled');
        const v = firstCorner(top);
        const out = analyzeVertexMoveInvariants(mesh, [v.id], new Vector3(0, 0, 0.7));
        expect(out).toBeNull();
    });

    it('returns null when the moving vertex is not incident to any flagged face', () => {
        const { mesh, top } = unitCuboidTop();
        top.surface = { kind: 'planar' };
        // A vertex id that doesn't exist → skipped entirely.
        const out = analyzeVertexMoveInvariants(mesh, ['no-such-vertex'], new Vector3(0, 0, 5));
        expect(out).toBeNull();
    });
});

describe('analyzeVertexMoveInvariants — genuine planarity break', () => {
    it('confirms an out-of-plane push; the re-fit a Move offers is never triangulation (ADR-100)', () => {
        const { mesh, top } = unitCuboidTop();
        top.surface = { kind: 'planar' };
        const v = firstCorner(top);
        // Push well out of the z=1 plane.
        const out = analyzeVertexMoveInvariants(mesh, [v.id], new Vector3(0, 0, 0.9));
        expect(out).not.toBeNull();
        const o = out!;
        // (a) states what is breaking.
        expect(o.title).toContain('planar');
        expect(o.faces).toHaveLength(1);
        const row = o.faces[0];
        expect(row.faceId).toBe(top.id);
        expect(row.fromKind).toBe('planar');
        expect(row.verdict).toBe('confirm');
        expect(row.brokenInvariants.some((b) => b.invariant === 'planarity')).toBe(true);
        // (c) the planar policy still proposes `auto-triangulate` first,
        // but a Move never offers it: by the ruling a bend is
        // re-solved, not triangulated. The next repairing proposal stands.
        expect(o.refitProposal).not.toBeNull();
        expect(o.refitProposal!.id).toBe('convert-to-ruled');
        // A hard reject all the same: applied as is the face stays
        // `planar` off its plane, which validator rule 24 refuses, so no
        // "keep as fallback" is offered, and the dialog says why.
        expect(o.hasHardReject).toBe(true);
        expect(o.refusalReason).toBe(BENT_FLAT_FACE_REASON);
    });

    it('the out-of-plane magnitude is reported on the broken invariant', () => {
        const { mesh, top } = unitCuboidTop();
        top.surface = { kind: 'planar' };
        const v = firstCorner(top);
        const push = 0.42;
        const out = analyzeVertexMoveInvariants(mesh, [v.id], new Vector3(0, 0, push));
        const planarity = out!.faces[0].brokenInvariants.find((b) => b.invariant === 'planarity');
        expect(planarity?.magnitude).toBeGreaterThan(TOLERANCES.facePlanarity);
        expect(planarity?.magnitude).toBeCloseTo(push, 5);
    });
});

describe('analyzeVertexMoveInvariants — multi-face aggregation', () => {
    it('aggregates two planar faces sharing the pushed corner into one outcome', () => {
        // Re-tag TWO faces sharing a corner vertex as planar, then push
        // that shared corner off both planes. The outcome should carry a
        // row per affected face.
        const { mesh, top } = unitCuboidTop();
        top.surface = { kind: 'planar' };
        const v = firstCorner(top);
        // Find another face that shares `v` and is NOT the top; re-tag it
        // planar too so its policy also flags the out-of-plane push.
        let other: Face | null = null;
        for (const face of mesh.faces.values()) {
            if (face === top) continue;
            if (mesh.getFaceVertices(face, 'outer').some((vv) => vv.id === v.id)) {
                other = face;
                break;
            }
        }
        expect(other).not.toBeNull();
        other!.surface = { kind: 'planar' };

        // Push the shared corner diagonally so it leaves BOTH faces'
        // planes (a cuboid corner touches three axis-aligned planes;
        // a (1,1,1) push leaves all of them).
        const out = analyzeVertexMoveInvariants(mesh, [v.id], new Vector3(1, 1, 1));
        expect(out).not.toBeNull();
        const o = out!;
        expect(o.faces.length).toBeGreaterThanOrEqual(2);
        // Both affected faces are planar and confirm.
        for (const row of o.faces) {
            expect(row.fromKind).toBe('planar');
            expect(row.verdict).toBe('confirm');
        }
        expect(o.title).toContain('2'); // "…on 2 faces."
    });
});

describe('analyzeVertexMoveInvariants — skipFace (ADR-100: flat faces are the bend re-solve\'s)', () => {
    it('a skipped face is not examined; the others still are', () => {
        const { mesh, top } = unitCuboidTop();
        top.surface = { kind: 'planar' };
        const v = firstCorner(top);
        const push = new Vector3(0, 0, 0.9);
        expect(analyzeVertexMoveInvariants(mesh, [v.id], push)).not.toBeNull();
        expect(analyzeVertexMoveInvariants(mesh, [v.id], push, { skipFace: (face) => face === top })).toBeNull();
        expect(analyzeVertexMoveInvariants(mesh, [v.id], push, { skipFace: (face) => face !== top })?.faces)
            .toHaveLength(1);
    });
});

describe('pickRefitProposal', () => {
    const mk = (id: string): EditProposal => ({ id, label: id, transformedEdit: { kind: 'delete-edge', edge: {} as never } });

    it('prefers auto-triangulate over convert-to-ruled', () => {
        const picked = pickRefitProposal([mk('convert-to-ruled'), mk('auto-triangulate')]);
        expect(picked?.id).toBe('auto-triangulate');
    });

    it('falls back to convert-to-ruled / accept-as-ruled when no triangulate', () => {
        expect(pickRefitProposal([mk('convert-to-ruled')])?.id).toBe('convert-to-ruled');
        expect(pickRefitProposal([mk('accept-as-ruled')])?.id).toBe('accept-as-ruled');
    });

    it('drops excluded ids before ranking (the Move gesture excludes auto-triangulate)', () => {
        const all = [mk('convert-to-ruled'), mk('auto-triangulate')];
        expect(pickRefitProposal(all, { exclude: ['auto-triangulate'] })?.id).toBe('convert-to-ruled');
        expect(pickRefitProposal([mk('auto-triangulate')], { exclude: ['auto-triangulate'] })).toBeNull();
    });

    it('returns null when no repairing proposal is present', () => {
        // An unknown, non-repairing proposal id is ignored.
        expect(pickRefitProposal([mk('some-unsafe-id')])).toBeNull();
        expect(pickRefitProposal([])).toBeNull();
    });
});

describe('faceKindLabel', () => {
    it('maps every kind to a human label', () => {
        expect(faceKindLabel('planar')).toBe('planar');
        expect(faceKindLabel('ruled')).toBe('ruled surface');
        expect(faceKindLabel('developable-bezier')).toBe('developable surface');
        expect(faceKindLabel('tangent-developable')).toBe('tangent-developable surface');
    });
});
