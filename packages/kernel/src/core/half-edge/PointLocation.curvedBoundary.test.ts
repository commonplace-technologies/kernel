/**
 * `isFaceOuterLoopPlanar` must judge the whole boundary, not just the
 * corners — the digon-cylinder-band case.
 *
 * A half-disk extruded into a solid has a side band whose FOUR CORNERS
 * are exactly coplanar (they are the two arcs' endpoints, all on the
 * seam plane) while the wall itself bulges a full radius off that plane.
 * The corner-only planarity check called that face planar, so
 * `pointInFaceTrimmedTriState` routed it to the planar ray-cast branch,
 * which then reported every genuinely-on-surface point as OUTSIDE the
 * face. Consequences:
 *
 *  - `detectFace` could not route a loop drawn on a curved band as an
 *    inner loop, so a user could not author a window on a cylinder wall
 *    by drawing — it had to be punched explicitly with `punchHole`;
 *  - the offset tool shares the predicate as its planarity
 *    gate, and `isFaceOuterLoopPlanar`'s own docstring already claimed
 *    "half-disk extrude sides fail this test and are correctly refused",
 *    which was untrue.
 *
 * The pre-existing monogon short-circuit (a self-loop rail with a
 * non-line curve) is unchanged and still covers the degenerate-corner
 * case; this adds the digon case, which has perfectly good corners.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { isFaceOuterLoopPlanar } from './PointLocation';
import { isEffectivelyPlanar } from './RuledSurface';
import { sampleHalfEdgeUniform } from './EdgeTessellation';

const R = 5, H = 8;
const onCyl = (t: number, z: number) =>
    new Vector3(R * Math.cos(t), R * Math.sin(t), z);

function digonCylinder(): { mesh: HalfEdgeMesh; band: Face; cap: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(R, 0, H));
    const v2 = mesh.addVertex(new Vector3(-R, 0, H));
    const arc = (s: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, H), normal: new Vector3(0, 0, 1),
        radius: R, startAngle: s, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(v1, v2, arc(0));
    mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = Array.from(mesh.faces.values())[0];
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -H);
    closeBottomFromNullFaceLoop(mesh, bot);
    const band = Array.from(mesh.faces.values()).find(
        (f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f) &&
            sampleHalfEdgeUniform((f.surface as { railA: HalfEdge }).railA, 3)[1].y > 0,
    )!;
    const cap = Array.from(mesh.faces.values()).find(
        (f) => f.surface.kind === 'planar',
    )!;
    return { mesh, band, cap };
}

describe('isFaceOuterLoopPlanar — curved boundary edges', () => {
    it('the digon band has coplanar CORNERS but is not a planar face', () => {
        const { mesh, band } = digonCylinder();
        // The premise: all four corners really do lie in y = 0.
        const corners = mesh.getFaceVertices(band, 'outer');
        expect(corners.length).toBe(4);
        for (const c of corners) expect(Math.abs(c.position.y)).toBeLessThan(1e-12);
        // …and the wall really does bulge a full radius off that plane.
        const mid = sampleHalfEdgeUniform(
            (band.surface as { railA: HalfEdge }).railA, 3,
        )[1];
        expect(Math.abs(mid.y)).toBeCloseTo(R, 9);

        expect(isFaceOuterLoopPlanar(mesh, band, 1e-6)).toBe(false);
    });

    it('an arc-bounded PLANAR cap is still planar (the arcs lie in its plane)', () => {
        const { mesh, cap } = digonCylinder();
        expect(isFaceOuterLoopPlanar(mesh, cap, 1e-6)).toBe(true);
    });

    it('a straight-edged face is unaffected', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.makeEdgeVertex(a, new Vector3(10, 0, 0)).vertex;
        const c = mesh.makeEdgeVertex(b, new Vector3(10, 10, 0)).vertex;
        const d = mesh.makeEdgeVertex(c, new Vector3(0, 10, 0)).vertex;
        mesh.makeFaceEdge(d, a);
        const face = Array.from(mesh.faces.values())[0];
        expect(isFaceOuterLoopPlanar(mesh, face, 1e-6)).toBe(true);
    });

    it('containment on the band now answers for on-surface points', () => {
        const { mesh, band } = digonCylinder();
        for (const p of [
            onCyl(Math.PI / 2, 4), onCyl(Math.PI / 3, 3),
            onCyl((2 * Math.PI) / 3, 5),
        ]) {
            expect(mesh.pointInFaceTrimmed(p, band)).toBe(true);
        }
        // A point off the wall is still outside.
        expect(mesh.pointInFaceTrimmed(new Vector3(0, 0, 4), band)).toBe(false);
    });

    it('detectFace now routes a window DRAWN on a curved band as an inner loop', () => {
        const { mesh, band } = digonCylinder();
        const corners = [
            onCyl(Math.PI / 3, 3), onCyl((2 * Math.PI) / 3, 3),
            onCyl((2 * Math.PI) / 3, 5), onCyl(Math.PI / 3, 5),
        ];
        const v0 = mesh.addVertex(corners[0]);
        const v1 = mesh.makeEdgeVertex(v0, corners[1]).vertex;
        const v2 = mesh.makeEdgeVertex(v1, corners[2]).vertex;
        const v3 = mesh.makeEdgeVertex(v2, corners[3]).vertex;
        mesh.makeFaceEdge(v3, v0);

        // Pre-fix this was 0: the containment test failed for every
        // vertex, so the loop became a coincident face instead of a hole.
        expect(mesh.faces.get(band.id)!.innerLoops.length).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
