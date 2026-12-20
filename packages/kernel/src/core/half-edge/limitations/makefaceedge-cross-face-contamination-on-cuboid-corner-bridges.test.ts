// Regression for docs/limitations/retired/makefaceedge-cross-face-contamination-on-cuboid-corner-bridges.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { isDetachedWire } from '../VertexRing';

// ---------------------------------------------------------------------------
// Limitation 5: makeFaceEdge cross-face contamination — "face=B instead of A"
// ---------------------------------------------------------------------------
//
// The limitations list (pre-ADR-034): "Remaining gated failures are a third
// `makeFaceEdge` signature (face=B-instead-of-A cross-face
// contamination on cuboid-corner bridges) plus `filletEdgePair`
// dangling-loop cleanup."
//
// **Closed by ADR-034 Phase 2.** The `NonManifoldSanitizer` rejects
// closed-shell-corner diagonal bridges (where both endpoints are
// ≥3-face shell corners that share no face) before the kernel runs
// the wire-bridge path — the construction never reaches the
// `sortEdgesAtVertex` slit-promotion code that produced the
// `face=B-instead-of-A` corruption. The bug is now a **policy
// rejection** (`NonManifoldRejection` with `tag: 'manifold-vertex-fan'`),
// not silent corruption. Recovery: offset one endpoint by epsilon.
//
// **Answered structurally by ADR-109 phase 4 (2026-10-04).** The vertex
// ring is stored apart from the face loops, so the bridge is a DETACHED
// wire: in both corners' rings, in no face's `.next` chain. No face is
// touched, which is what the contamination was. The assertion below sat
// as a `NonManifoldRejection`; it now pins the wire and the untouched
// faces. Matrix: `DetachedWire.test.ts`.
// ---------------------------------------------------------------------------
describe('regression: makeFaceEdge cross-face contamination on cuboid-corner bridge', () => {
    it('cross-shell diagonal bridge is a detached wire, and no face changes (ADR-109 phase 4)', () => {
        // Minimized from the Phase-2 fuzz seed: addCuboidShell +
        // makeFaceEdge across two non-adjacent corners. The cuboid's
        // vertex list (8 corners) is ordered base-then-top, CCW; the
        // failing seed picks vertex[3] = (0, max.y, 0) (top-left of
        // base) and vertex[5] = (max.x, 0, max.z) (bottom-right of
        // top). The diagonal bridge crosses two faces of the shell.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(0.5, 0.5, 0.5),
        });
        expect(validateMesh(mesh)).toEqual([]);

        // vertex[3] = (0, 0.5, 0): top-left of base face (z=0)
        // vertex[5] = (0.5, 0, 0.5): bottom-right of top face (z=0.5)
        const a = mesh.findVertexAt(new Vector3(0, 0.5, 0), 1e-9);
        const b = mesh.findVertexAt(new Vector3(0.5, 0, 0.5), 1e-9);
        if (!a || !b) throw new Error('test setup: cuboid corners missing');

        const loops = [...mesh.faces.values()].map((f) => mesh.getFaceHalfEdges(f).map((h) => h.id).join(','));
        const h = mesh.makeFaceEdge(a, b);
        expect(isDetachedWire(h)).toBe(true);
        expect(h.face).toBeNull();
        expect(h.twin!.face).toBeNull();
        expect([...mesh.faces.values()].map((f) => mesh.getFaceHalfEdges(f).map((x) => x.id).join(','))).toEqual(loops);
        expect(validateMesh(mesh, '+1', { checkRotationClosure: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
    });
});