/**
 * A polyline drawn just inside a disc's rim. Two readings
 * took the rim by its chords:
 *
 * - `resolveDrawVertex` split the arc at the cursor point, not at the
 *   arc's nearest point, so a corner within the weld band of the rim left
 *   the sub-arcs' ends off their vertex (validator rule 4c).
 * - Validator rule 20 (coplanar fold) read each arc on five samples, so a
 *   thin face between a chain of lines and the arc it runs inside read as
 *   wound the wrong way round and was reported folded on its neighbor.
 *
 * Outside the weld band the polygon is a hole, however near the rim.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { arcFromThreePoints, pointOnArc } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { sketchDrawCurve, sketchDrawSegment } from './ArrangementFaceSync';

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

const P = (x: number, y: number) => new Vector3(x, y, 0);
const polar = (r: number, deg: number) => P(r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180));

/** A circle of radius `r` about the origin, drawn as three arcs (the Circle tool's form when it meets geometry). */
function circle(mesh: HalfEdgeMesh, r: number): void {
    const starts = [-83, 37, 157];
    const vs = starts.map((d) => resolveDrawVertex(mesh, polar(r, d)));
    for (let k = 0; k < 3; k++) {
        const arc = arcFromThreePoints(polar(r, starts[k]), polar(r, starts[k] + 60), polar(r, starts[k] + 120));
        if (!arc) throw new Error('fixture: degenerate arc');
        sketchDrawCurve(mesh, vs[k], vs[(k + 1) % 3], arc, true);
    }
}

function closedPolygon(mesh: HalfEdgeMesh, pts: readonly Vector3[]): void {
    const vs = pts.map((p) => resolveDrawVertex(mesh, p));
    for (let i = 0; i < vs.length; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % vs.length]);
}

describe('a polyline drawn just inside a disc’s rim', () => {
    it('a corner within the weld band of the rim splits the arc on the arc', () => {
        const mesh = new HalfEdgeMesh();
        circle(mesh, 1);
        const inset = 1 - activeWeldTolerance() / 2;
        closedPolygon(mesh, [0, 1, 2, 3, 4, 5].map((k) => polar(inset, k * 60)));
        expect(validateMesh(mesh)).toEqual([]);
        for (const h of mesh.halfEdges.values()) {
            if (h.curve.type !== 'arc') continue;
            const [s, e] = [pointOnArc(h.curve, 0), pointOnArc(h.curve, 1)];
            const [a, b] = [h.twin!.vertex.position, h.vertex.position];
            expect(Math.min(s.distanceTo(a) + e.distanceTo(b), s.distanceTo(b) + e.distanceTo(a))).toBeLessThan(1e-9);
        }
    });

    it('a thin face between a chain of lines and the arc it runs inside is wound as its neighbor', () => {
        // Ends on the rim at 0° and 150°, corners every 15° at 0.99 R: the
        // face between the chain and the arc is under 0.04 of the disc's π,
        // and the arc from 37° to 150° bows past the chain on five samples.
        const mesh = new HalfEdgeMesh();
        circle(mesh, 1);
        const vs = [];
        for (let d = 0; d <= 150; d += 15) vs.push(resolveDrawVertex(mesh, polar(d === 0 || d === 150 ? 1 : 0.99, d)));
        for (let i = 0; i + 1 < vs.length; i++) sketchDrawSegment(mesh, vs[i], vs[i + 1]);
        expect(mesh.faces.size).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('outside the weld band the polygon is a hole, however near the rim', () => {
        const mesh = new HalfEdgeMesh();
        const r = 1000;
        circle(mesh, r);
        // 1e-6 R inside the rim: ten times the weld band here.
        closedPolygon(mesh, Array.from({ length: 24 }, (_, k) => polar(r * (1 - 1e-6), k * 15)));
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(2);
        expect([...mesh.faces.values()].reduce((n, f) => n + f.innerLoops.length, 0)).toBe(1);
    });
});
