// Regression for docs/limitations/retired/a-chord-laid-along-a-wire-already-at-its-end-vertex-dropped-the-wire-o.md
import { describe, it, expect } from 'vitest';
import { loadCurveIntersectionSolver } from '../../math/CurveIntersection';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ---------------------------------------------------------------------------
// RETIRED 2026-10-04: a chord laid along a wire already at its end vertex
// dropped the wire out of both sub-loops (found 2026-10-02 by rule 22)
// ---------------------------------------------------------------------------
//
// The limitations list: "A chord laid along a wire already at
// its end vertex dropped the wire out of both sub-loops".
//
// `splitFace` picks the sector a chord leaves a wire-bearing vertex
// through, and a chord that runs ALONG a wire at that vertex lies inside
// no sector: the simple-view splice ran and the wire's half-edges ended up
// on neither sub-loop. Two paths reached it. A stroke drawn over the wire
// and on past its tip: closed by ADR-108 K1, the cutter reports the
// shared stretch and the stroke chains through the tip. The auto-fold of a
// face that stopped being flat, whose fold diagonal was a direct
// `makeFaceEdge`: closed 2026-10-04, and the auto-fold itself removed on
// 2026-10-18 (no verb called it), so its case went with it. A direct
// `makeFaceEdge` laid over the wire still does it; that is outside the
// primitive's contract (documented on `makeFaceEdge`), not a gesture.
describe('regression: a chord laid along a wire at its end vertex dropped the wire from both sub-loops — CLOSED 2026-10-04', () => {
    const squareWithDiagonalWire = () => {
        const mesh = new HalfEdgeMesh();
        const at = (x: number, y: number) => mesh.addVertex(new Vector3(x, y, 1));
        const v = [at(0, 0), at(2, 0), at(2, 2), at(0, 2)];
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(v[i], v[(i + 1) % 4]);
        mesh.makeFaceEdge(v[0], at(1, 1)); // a wire along the diagonal
        return { mesh, v };
    };
    const strict = (mesh: HalfEdgeMesh) => validateMesh(mesh, undefined, { checkLoopMembership: true });

    it('the drawing path no longer reaches it: the cutter stops at the tip of a wire the stroke runs along (ADR-108 K1)', async () => {
        // The overlap answer is the curve solver's, which loads off first paint.
        await loadCurveIntersectionSolver();
        const { mesh, v } = squareWithDiagonalWire();
        const wire = mesh.findHalfEdge(v[0], [...mesh.vertices.values()].find((x) => x.position.x === 1)!)!;
        const segments = sketchDrawSegment(mesh, v[0], v[2]);
        // The stroke shares the wire's stretch (an overlap), so the chain
        // runs through the wire's tip: the wire is reused, and only tip → v2
        // is new. Until K1 the stroke went in as one edge laid over the wire.
        expect(segments).toHaveLength(2);
        expect(segments[0]).toBe(wire);
        expect(segments[0].vertex.position.toArray()).toEqual([1, 1, 1]);
        expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([5, 6, 2]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(strict(mesh)).toEqual([]);
    });
});