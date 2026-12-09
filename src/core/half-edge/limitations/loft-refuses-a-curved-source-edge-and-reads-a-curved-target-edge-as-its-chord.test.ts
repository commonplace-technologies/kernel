// Regression for docs/limitations/retired/loft-refuses-a-curved-source-edge-and-reads-a-curved-target-edge-as-its-chord.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import type { ArcCurve } from '../EdgeCurve';
import { validateMesh } from '../MeshValidator';
import { loftFaceToProfile } from '../Loft';
import { loftSourceRejection, loftTargetRejection } from '../LoftTargets';

// ─────────────────────────────────────────────────────────────────────
// CLOSED 2026-10-18. Loft took line-edged SOURCE
// profiles only (`non-line-edge`, the L1a limit) and read a TARGET
// profile as its corner positions, so an arc on the target was lofted to
// as its chord; past the tool, the builder cloned a curved source's arc
// at the SOURCE's height onto the moved top. Now both ends take curved
// edges, the top loop is given the target's curves (or the source's
// moved by a translate), and anything else throws before the mesh
// changes.
// ─────────────────────────────────────────────────────────────────────
describe('regression: Loft refused a curved source edge and read a curved target edge as its chord — CLOSED 2026-10-18', () => {
    function quad(mesh: HalfEdgeMesh, z: number): Face {
        const v0 = mesh.addVertex(new Vector3(-1, -1, z));
        let prev = v0;
        for (const [x, y] of [[1, -1], [1, 1], [-1, 1]]) prev = mesh.makeEdgeVertex(prev, new Vector3(x, y, z)).vertex;
        return mesh.makeFaceEdge(prev, v0).face!;
    }

    /** The unit square at height `z` with its +x side bowed out to the arc through all four corners. */
    function bowed(mesh: HalfEdgeMesh, z: number): Face {
        const v0 = mesh.addVertex(new Vector3(-1, -1, z));
        const v1 = mesh.makeEdgeVertex(v0, new Vector3(1, -1, z)).vertex;
        const v2 = mesh.addVertex(new Vector3(1, 1, z));
        const arc: ArcCurve = {
            type: 'arc', center: new Vector3(0, 0, z), normal: new Vector3(0, 0, 1), radius: Math.SQRT2,
            startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, -1, 0).normalize(),
        };
        mesh.makeArcEdge(v1, v2, arc);
        const v3 = mesh.makeEdgeVertex(v2, new Vector3(-1, 1, z)).vertex;
        const face = mesh.makeFaceEdge(v3, v0).face;
        if (!face) throw new Error('fixture: bowed square not formed');
        expect(mesh.getFaceHalfEdges(face, 'outer').some((h) => h.curve.type === 'arc')).toBe(true);
        return face;
    }

    it('a source with an arc edge is accepted by the tool', () => {
        const mesh = new HalfEdgeMesh();
        expect(loftSourceRejection(mesh, bowed(mesh, 0))).toBeNull();
    });

    it('past the tool, a curved source moved straight up carries its arc to the top\'s height', () => {
        const mesh = new HalfEdgeMesh();
        const src = bowed(mesh, 0);
        const top = mesh.getFaceVertices(src).map((v) => v.position.clone().setZ(3));
        const { topFace } = loftFaceToProfile(mesh, src, top);
        const arcs = mesh.getFaceHalfEdges(topFace, 'outer').filter((h) => h.curve.type === 'arc');
        expect(arcs).toHaveLength(1);
        expect((arcs[0].curve as ArcCurve).center.z).toBe(3);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a curved target given its curves is lofted to its arc, not its chord', () => {
        const mesh = new HalfEdgeMesh();
        const src = quad(mesh, 0);
        const tgt = bowed(mesh, 3);
        expect(loftTargetRejection(mesh, tgt)).toBeNull();
        const corners = mesh.getFaceVertices(tgt).map((v) => v.position.clone());
        const tv = mesh.getFaceVertices(tgt);
        const curves = tv.map((v) => mesh.getFaceHalfEdges(tgt, 'outer').find((h) => h.twin?.vertex === v)!.curve);
        const { topFace } = loftFaceToProfile(mesh, src, corners, { targetCurves: curves });
        const arcs = mesh.getFaceHalfEdges(topFace, 'outer').filter((h) => h.curve.type === 'arc');
        expect(arcs).toHaveLength(1);
        expect((arcs[0].curve as ArcCurve).center.z).toBe(3);
    });
});
