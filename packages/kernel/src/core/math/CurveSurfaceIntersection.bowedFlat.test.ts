/**
 * A face recorded `planar` whose curved edges bow off its corners' plane is
 * read as one plane, the one through its corners.
 *
 * A push's cutter has side strips under a patch-intersection edge, recorded
 * flat (ADR-106: such an edge is no rail), though their curved edges stand
 * up to 6.4e-5 off their corners' plane (ABC 00067966). The face's reading
 * took its normal and `d` from a fit through edge points but its frame's
 * origin from the first corner, half the bow off that fit: the face × face
 * solve cut on the plane through the origin, the imprint's on-face check
 * measured against `d` and skipped every cut as off the face, so the wall
 * stayed whole and the sew refused (unbalanced seam). The plane now passes
 * through the corner its frame starts at, the plane containment reads.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { faceModel, intersectCurveFace } from './CurveSurfaceIntersection';

const BOW = 8e-5; // the curves' middle controls: they stand 6e-5 off at their middles

/** A unit box whose top face keeps `planar` with two opposite edges bowed up. */
function bowedTop(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
    const hes = mesh.getFaceHalfEdges(top, 'outer');
    for (const h of [hes[0], hes[2]]) {
        const a = h.twin!.vertex.position, b = h.vertex.position;
        const lift = (t: number): Vector3 => a.clone().lerp(b, t).setZ(1 + BOW);
        const curve: BezierCurve = { type: 'bezier-cubic', controls: [a.clone(), lift(1 / 3), lift(2 / 3), b.clone()] };
        setEdgeCurve(h, curve);
    }
    // As the cutter's walls are (`beginFreeformShift`): recorded flat after their edges are set.
    top.surface = { kind: 'planar' };
    return { mesh, top };
}

describe('a flat face whose curved edges bow off its corners', () => {
    it('reads one plane, through its corners', () => {
        const { mesh, top } = bowedTop();
        const m = faceModel(top, { faces: mesh.faces });
        if (typeof m === 'string') throw new Error(m);
        const pl = m.plane!;
        expect(Math.abs(pl.n.dot(pl.origin) - pl.d)).toBeLessThan(1e-12);
        for (const v of mesh.getFaceVertices(top)) expect(Math.abs(pl.n.dot(v.position) - pl.d)).toBeLessThan(1e-12);
    });

    it('a line through it meets it on that plane, inside', () => {
        const { mesh, top } = bowedTop();
        const r = intersectCurveFace({ type: 'line', start: new Vector3(0.5, 0.5, 0.5), end: new Vector3(0.5, 0.5, 1.5) }, top, { faces: mesh.faces });
        if (r.kind !== 'intersection') throw new Error(r.message);
        expect(r.points).toHaveLength(1);
        expect(Math.abs(r.points[0].point.z - 1)).toBeLessThan(1e-12);
        expect(r.points[0].inside).toBe(true);
    });
});
