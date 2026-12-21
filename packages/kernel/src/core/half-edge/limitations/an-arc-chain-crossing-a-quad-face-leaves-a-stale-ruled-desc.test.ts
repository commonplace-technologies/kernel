// Regression for docs/limitations/retired/an-arc-chain-crossing-a-quad-face-leaves-a-stale-ruled-desc.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from '../MeshValidator';
import { hasRails } from '../FaceSurface';
import { arcFromThreePoints } from '../../math/ArcMath';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// ─────────────────────────────────────────────────────────────────────
// CLOSED 2026-09-24. An arc chain crossing a quad face
// used to leave a stale `ruled` descriptor: a circle drawn as three arcs
// across a rectangle's edge ended with a face whose loop read
// arc, arc, line, arc still tagged `ruled` (both rails arcs, so ruling
// slot 0 was an ARC): "rulings must be straight". The W13 gate refused
// the gesture in production.
//
// Mutation site: `HalfEdgeMesh.makeArcEdge`'s face-split branch called
// `splitFace(commonFace, v1, v2)` — which derives BOTH sub-faces'
// descriptors from their loops' curve types — and only afterwards
// stamped the arc onto the new chord (`he.curve = curve`). On the third
// arc's final sub-arc, `splitFace` saw the loop as `line, line, line, arc`
// (a legitimate ruled quad with rails {chord, arc}); the stamp turned the
// chord into an arc under an already-assigned descriptor. Closed by
// passing the curve INTO `splitFace`, so the classification reads the
// real loop. Broader matrix: `RuledDescriptor.loopChange.test.ts`.
describe('regression: an arc chain crossing a quad face leaves a stale ruled descriptor', () => {
    function circleAcrossRectangleEdge(): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        const rect = [[-2, -1], [1, -1], [1, 1], [-2, 1]]
            .map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, rect[i], rect[(i + 1) % 4]);
        // Center (0.8, 0), r = 0.5: crosses the x = 1 edge at y = ±√0.21.
        // Vertices at −90°, 30°, 150° — the circle tool's frame for +Z.
        const at = (deg: number) => new Vector3(
            0.8 + 0.5 * Math.cos((deg * Math.PI) / 180),
            0.5 * Math.sin((deg * Math.PI) / 180),
            0,
        );
        const starts = [-90, 30, 150];
        const vs = starts.map((d) => mesh.addVertex(at(d)));
        for (let k = 0; k < 3; k++) {
            const d0 = starts[k];
            const arc = arcFromThreePoints(at(d0), at(d0 + 60), at(d0 + 120));
            if (!arc) throw new Error('degenerate arc fixture');
            mesh.makeArcEdgeWithCrossings(vs[k], vs[(k + 1) % 3], arc, true);
        }
        return mesh;
    }

    it('leaves every face validator-clean (no ruled face with a curved ruling)', () => {
        expect(validateMesh(circleAcrossRectangleEdge())).toEqual([]);
    });

    it('the arc-arc-line-arc face is planar, and every ruled face has straight rulings', () => {
        const mesh = circleAcrossRectangleEdge();
        // Remainder, lens inside, bulge outside.
        expect(mesh.faces.size).toBe(3);
        // The face that used to carry the stale tag: three arcs + the
        // x = 1 chord (the bulge outside the rectangle).
        const bulge = [...mesh.faces.values()].find((f) => {
            const types = mesh.getFaceHalfEdges(f, 'outer').map((h) => h.curve.type).sort();
            return types.join(',') === 'arc,arc,arc,line';
        });
        expect(bulge).toBeDefined();
        expect(bulge!.surface.kind).toBe('planar');
        for (const f of mesh.faces.values()) {
            if (!hasRails(f.surface)) continue;
            expect(mesh.canBeRuledQuad(mesh.getFaceHalfEdges(f, 'outer'))).toBe(true);
        }
        const { V, E, F, H, C } = computeEulerPoincareCounts(mesh);
        expect(C).toBe(1);
        expect(V - E + F - H).toBe(1); // still a disc-like sheet
    });
});