// Regression for docs/limitations/retired/filletedgepair-dangling-loop-cleanup-on-closed-shell-faces.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts, computeSignedVolume } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { NonManifoldRejection } from '../NonManifoldSanitizer';
import { filletSolidEdge } from '../SolidEdgeFillet';
import type { ArcCurve } from '../EdgeCurve';
import { assertFilletEdgePair } from '../VertexFanSort';

// ---------------------------------------------------------------------------
// Limitation 6: a fillet on a closed shell — CLOSED 2026-10-04 (ADR-108 K9 row 3)
// ---------------------------------------------------------------------------
//
// History. The 2D corner fillet (the fillet tool's two-edge gesture) trims
// the corner of ONE face: split both legs, add the arc, delete the two
// wing stubs. On a closed shell the stubs' twins belong to the walls, so
// the delete left the walls' loops on deleted half-edges. ADR-034
// Phase 2 refused it (`NonManifoldSanitizer`'s `fillet-edge-pair` arm,
// `tag: 'manifold-edge'`), which made a fillet on a solid impossible.
//
// ADR-108 ruling 6 asked for the kernel answer. On a solid a corner is
// rounded by rounding the solid's EDGE (`SolidEdgeFillet.ts`): the edge is
// replaced by a ruled face on two arcs, tangent to both faces, and the
// end faces get the arcs. The Fillet tool rounds a selected edge of a
// solid directly, and routes the two-edge gesture on a solid's corner to
// the edge there (when that edge is square to the face, its fillet cuts
// the face in exactly the corner arc). The sanitizer arm stays as the
// kernel guard of the sketch surgery, which still cannot run on a shell.
// ---------------------------------------------------------------------------
describe('regression: a fillet on a closed shell — CLOSED 2026-10-04 (ADR-108 K9 row 3)', () => {
    const box = () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
        return mesh;
    };

    /* house-style-lint-disable-next-line radius — "rounded" names the fillet's geometry in a test title, not a UI corner */
    it('the cuboid-top corner is rounded by rounding the solid edge there', () => {
        const mesh = box();
        const corner = mesh.findVertexAt(new Vector3(0, 0, 1), 1e-9)!;
        const below = mesh.findVertexAt(new Vector3(0, 0, 0), 1e-9)!;
        const edge = mesh.findHalfEdge(below, corner)!;
        const r = 0.5;
        const result = filletSolidEdge(mesh, edge, r);
        if ('ok' in result) throw new Error(result.message);
        expect(validateMesh(mesh, '+1', {
            expectClosed: true, checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true,
        })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 10, E: 15, F: 7, H: 0, C: 1, G: 0 });
        // The top's corner is the arc the two-edge fillet draws: radius r,
        // tangent to both edges at r from the corner.
        const topArc = result.arcs.map((h) => h.curve as ArcCurve).find((a) => Math.abs(a.center.z - 1) < 1e-12)!;
        expect(topArc.radius).toBeCloseTo(r, 12);
        expect(topArc.center.distanceTo(new Vector3(r, r, 1))).toBeLessThan(1e-12);
        expect(mesh.findVertexAt(new Vector3(r, 0, 1), 1e-12)).not.toBeNull();
        expect(mesh.findVertexAt(new Vector3(0, r, 1), 1e-12)).not.toBeNull();
        expect(mesh.findVertexAt(new Vector3(0, 0, 1), 1e-9)).toBeNull();
        // Volume: the box less 1·r²(1 − π/4), to the composer soup's chords.
        const truth = 4 - r * r * (1 - Math.PI / 4);
        expect(Math.abs(computeSignedVolume(mesh) - truth)).toBeLessThan(1 * (Math.PI / 2) * r * 0.005);
    });

    it('the sketch corner surgery itself still refuses a closed shell (the kernel guard the tool routes around)', () => {
        const mesh = box();
        const corner = mesh.findVertexAt(new Vector3(0, 0, 1), 1e-9)!;
        const top = [...mesh.faces.values()].find((f) =>
            mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9))!;
        const into = mesh.getFaceHalfEdges(top).find((h) => h.vertex === corner)!;
        expect(() => assertFilletEdgePair(mesh, into, into.next!)).toThrow(NonManifoldRejection);
        expect(validateMesh(mesh)).toEqual([]);
    });
});