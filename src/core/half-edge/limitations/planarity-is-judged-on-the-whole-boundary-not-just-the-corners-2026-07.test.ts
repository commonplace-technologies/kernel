// Regression for docs/limitations/retired/planarity-is-judged-on-the-whole-boundary-not-just-the-corners-2026-07.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type HalfEdge } from '../HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { sampleHalfEdgeUniform } from '../EdgeTessellation';
import type { ArcCurve } from '../EdgeCurve';
import { isEffectivelyPlanar } from '../RuledSurface';
import { isFaceOuterLoopPlanar } from '../PointLocation';
import { canFrameInset } from '../../scene/OffsetOperands';

// ---------------------------------------------------------------------------
// Planarity is judged on the whole boundary, not just the corners (2026-07-26)
// ---------------------------------------------------------------------------
// Retired 2026-11-28. The fix is `curvedBoundaryLiesInPlane` inside
// `isFaceOuterLoopPlanar`, and every reader that asks "is this face flat?"
// asks it (the Offset gates, the point-in-face router, Circle / Ellipse /
// imprint placement, the construction plane, hosted openings, bend); the
// full suite is `PointLocation.curvedBoundary.test.ts`.
describe('regression: planarity is judged on the whole boundary, not just the corners (2026-07-26)', () => {
    // A half-disc extruded into a solid: the curved side is a digon band
    // whose four corners lie exactly in the seam plane y = 0 while the wall
    // bulges a full radius off it.
    const R = 5, H = 8;
    const onCyl = (t: number, z: number) => new Vector3(R * Math.cos(t), R * Math.sin(t), z);
    const digonBand = () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(R, 0, H));
        const v2 = mesh.addVertex(new Vector3(-R, 0, H));
        const arc = (s: number): ArcCurve => ({
            type: 'arc', center: new Vector3(0, 0, H), normal: new Vector3(0, 0, 1),
            radius: R, startAngle: s, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
        });
        mesh.makeArcEdge(v1, v2, arc(0));
        mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
        const disk = [...mesh.faces.values()][0];
        const bot = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, -H);
        closeBottomFromNullFaceLoop(mesh, bot);
        const band = [...mesh.faces.values()].find(
            (f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f)
                && sampleHalfEdgeUniform((f.surface as { railA: HalfEdge }).railA, 3)[1].y > 0,
        )!;
        return { mesh, band };
    };

    it('the band\'s corners are coplanar, yet the face is not planar', () => {
        const { mesh, band } = digonBand();
        const corners = mesh.getFaceVertices(band, 'outer');
        expect(corners).toHaveLength(4);
        for (const c of corners) expect(Math.abs(c.position.y)).toBeLessThan(1e-12);
        expect(isFaceOuterLoopPlanar(mesh, band, 1e-6)).toBe(false);
    });

    it('a point on the wall is inside the band, and a point off it is not', () => {
        const { mesh, band } = digonBand();
        expect(mesh.pointInFaceTrimmed(onCyl(Math.PI / 2, 4), band)).toBe(true);
        expect(mesh.pointInFaceTrimmed(new Vector3(0, 0, 4), band)).toBe(false);
    });

    it('the Offset frame-inset gate, which reads that predicate, refuses the band', () => {
        const { mesh, band } = digonBand();
        expect(canFrameInset(mesh, band)).toBe(false);
    });
});
