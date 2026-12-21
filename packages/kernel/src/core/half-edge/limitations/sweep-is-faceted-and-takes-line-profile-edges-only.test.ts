// Regression for docs/limitations/retired/sweep-is-faceted-and-takes-line-profile-edges-only.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../HalfEdgeMesh';
import type { ArcCurve } from '../EdgeCurve';
import { validateMesh } from '../MeshValidator';
import { sweepProfileAlongPath } from '../Sweep';

// ─────────────────────────────────────────────────────────────────────
// Sweep (Sweep along path) built one flat facet per
// profile edge per path station and refused a profile with a curved
// edge. CLOSED 2026-10-18: a sweep along lines and arcs is built exact
// (`SweepExact.ts`); an explicit `segments` count still asks for the
// faceted sweep.
// ─────────────────────────────────────────────────────────────────────
describe('regression: Sweep is faceted and takes line profile edges only — CLOSED 2026-10-18', () => {
    /** A quarter circle of radius 5 about z, as a wire in its own mesh, walked from +x to +y. */
    function quarterArc(): HalfEdge {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(5, 0, 0));
        const v2 = mesh.addVertex(new Vector3(0, 5, 0));
        const arc: ArcCurve = {
            type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 5,
            startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0),
        };
        const he = mesh.makeArcEdge(v1, v2, arc);
        return he.vertex === v2 ? he : he.twin!;
    }

    function square(r: number): { mesh: HalfEdgeMesh; face: Face } {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(-r, -r, 0));
        let prev = v0;
        for (const [x, y] of [[r, -r], [r, r], [-r, r]]) prev = mesh.makeEdgeVertex(prev, new Vector3(x, y, 0)).vertex;
        return { mesh, face: mesh.makeFaceEdge(prev, v0).face! };
    }

    it('an explicit segments count still sweeps the square round the arc as 4 × N one-quad strips', () => {
        const { mesh, face } = square(0.5);
        const segments = 16;
        const res = sweepProfileAlongPath(mesh, face, [quarterArc()], { segments, frameMode: 'rotation-minimizing' });
        expect(res.sideFaces.length).toBe(4 * segments);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('sweeps the square round the arc as four exact faces', () => {
        const { mesh, face } = square(0.5);
        const res = sweepProfileAlongPath(mesh, face, [quarterArc()], { frameMode: 'rotation-minimizing' });
        expect(res.sideFaces.length).toBe(4);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('sweeps a disc round the arc, with no facet', () => {
        const mesh = new HalfEdgeMesh();
        const disc = mesh.makeCircleEdge(new Vector3(), 0.5, new Vector3(0, 0, 1)).face;
        sweepProfileAlongPath(mesh, disc, [quarterArc()], { frameMode: 'rotation-minimizing' });
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const kinds = [...mesh.faces.values()].map((f) => f.surface.kind);
        expect(kinds.filter((k) => k === 'rational-bezier-bicubic-patch').length).toBeGreaterThan(0);
        expect(kinds.filter((k) => k === 'planar')).toHaveLength(2);
    });
});
