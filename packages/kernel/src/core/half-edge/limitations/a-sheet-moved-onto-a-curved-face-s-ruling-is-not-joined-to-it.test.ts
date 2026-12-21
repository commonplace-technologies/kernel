// Regression for docs/limitations/retired/a-sheet-moved-onto-a-curved-face-s-ruling-is-not-joined-to-it.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { sketchDrawCurve, sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../../controller/DrawCommit';
import { closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { commitImprintImplOrNull, loadCommitImprint } from '../CommitImprintCore';
import { collectRadialRing, loadRadialRing } from '../RadialRingCore';
import type { ArcCurve } from '../EdgeCurve';

// A cylinder of radius 1 and height 2, and a sheet drawn apart from it
// then moved against it. The commit imprint (`landSheetEdges`) used to
// land only straight edges along straight edges between flat faces, or
// across flat faces (plan 110 §4.3 "Not covered"):
// - a rectangle with an edge along the wall's ruling through (0, 1): the
//   wall was cut along the ruling, but the join was refused, because a
//   cut wall (a trimmed rail face) read its normal off its outline, which
//   gave both pieces one angle at the ruling (`RadialEdgeOps.frontNormalNear`);
// - a quarter annulus with its inner arc along the top rim: not landed at
//   all (and the imprint noted the two faces as overlapping).
// Each is now one edge with a stored radial ring: the sheet's edge a use
// of it (ADR-110 D3), on the edge's own vertices.
describe('a sheet moved onto a curved face\'s ruling is not joined to it', () => {
    const P = (x: number, y: number, z: number) => new Vector3(x, y, z);
    const line = (m: HalfEdgeMesh, a: Vector3, b: Vector3) => {
        const v1 = resolveDrawVertex(m, a);
        const v2 = resolveDrawVertex(m, b);
        if (v1 !== v2) sketchDrawSegment(m, v1, v2);
    };
    const cylinder = () => {
        const m = new HalfEdgeMesh();
        const { face: disk } = m.makeCircleEdge(P(0, 0, 0), 1, P(0, 0, 1), P(1, 0, 0));
        const bottom = disk.outerLoop!.twin!;
        m.extrudeFace(disk, 2);
        closeBottomFromNullFaceLoop(m, bottom);
        return m;
    };
    /** Move everything with x > 4 by −dx (vertices and arc centers), then commit. */
    const moveAndCommit = (m: HalfEdgeMesh, dx: number) => {
        const before = m.toJSON();
        for (const v of m.vertices.values()) if (v.position.x > 4) v.position.x -= dx;
        for (const h of m.halfEdges.values()) {
            if (h.curve.type === 'arc' && h.curve.center.x > 4) h.curve = { ...h.curve, center: h.curve.center.clone().setX(h.curve.center.x - dx) };
        }
        m.fromJSON(m.toJSON());
        const impl = commitImprintImplOrNull()!;
        return impl.imprintCommitted(m, impl.subjectSince(m, before));
    };
    const onRuling = (m: HalfEdgeMesh) => [...m.halfEdges.values()].filter((h) => {
        const a = h.twin!.vertex.position;
        const b = h.vertex.position;
        return [a, b].every((p) => Math.abs(p.x) < 1e-9 && Math.abs(p.y - 1) < 1e-9);
    });
    const rectangleOnRuling = () => {
        const m = cylinder();
        const corners = [P(5, 1, 0), P(5, 1, 2), P(5, 2, 2), P(5, 2, 0)];
        for (let i = 0; i < corners.length; i++) line(m, corners[i], corners[(i + 1) % corners.length]);
        const report = moveAndCommit(m, 5);
        return { m, report };
    };
    const arc = (c: Vector3, r: number, a0: number, sweep: number): ArcCurve => ({
        type: 'arc', center: c, normal: P(0, 0, 1), radius: r, startAngle: 0, sweepAngle: sweep, refAxis: P(Math.cos(a0), Math.sin(a0), 0),
    });
    const flangeOnRim = () => {
        const m = cylinder();
        const C = P(10, 0, 2);
        const v = (p: Vector3) => resolveDrawVertex(m, p);
        sketchDrawCurve(m, v(P(11, 0, 2)), v(P(10, 1, 2)), arc(C.clone(), 1, 0, Math.PI / 2));
        sketchDrawSegment(m, v(P(10, 1, 2)), v(P(10, 2, 2)));
        sketchDrawCurve(m, v(P(10, 2, 2)), v(P(12, 0, 2)), arc(C.clone(), 2, Math.PI / 2, -Math.PI / 2));
        sketchDrawSegment(m, v(P(12, 0, 2)), v(P(11, 0, 2)));
        const report = moveAndCommit(m, 10);
        return { m, report };
    };

    beforeAll(async () => {
        await loadKernel();
        await loadCommitImprint();
        await loadRadialRing();
    }, 120_000);

    it('CLOSED 2026-10-26: the sheet is joined on the ruling as a new use (one edge, a ring of three)', () => {
        const { m, report } = rectangleOnRuling();
        expect(report.cutFaces).toBe(1);
        expect(report.joins).toBe(1);
        // Two uses on one pair of vertices: the wall's two pieces, and the
        // sheet's (its free side kept as the use's other half).
        const ruling = onRuling(m);
        expect(ruling).toHaveLength(4);
        expect(new Set(ruling.map((h) => h.vertex)).size).toBe(2);
        const faced = ruling.find((h) => h.face && h.twin?.face)!;
        expect(new Set(collectRadialRing(faced, m.loopWalkBound(), 'test').map((h) => h.face?.id))).toEqual(
            new Set(ruling.filter((h) => h.face).map((h) => h.face!.id)));
        expect(collectRadialRing(faced, m.loopWalkBound(), 'test')).toHaveLength(3);
        expect(validateMesh(m, '+1', { checkRadialRing: true })).toEqual([]);
    });

    it('the joined ruling survives a save and load', () => {
        const { m } = rectangleOnRuling();
        const json = JSON.stringify(m.toJSON());
        const back = new HalfEdgeMesh();
        back.fromJSON(JSON.parse(json));
        expect(onRuling(back)).toHaveLength(4);
        expect(new Set(onRuling(back).map((h) => h.vertex)).size).toBe(2);
        expect(validateMesh(back, '+1', { checkRadialRing: true })).toEqual([]);
        expect(JSON.stringify(back.toJSON())).toBe(json);
    });

    it('CLOSED 2026-10-26: a flange moved against the top rim is joined along the stretch of the rim it covers', () => {
        const { m, report } = flangeOnRim();
        expect(report.joins).toBe(1);
        expect(report.notes).toEqual([]);
        const flange = [...m.faces.values()].find((f) => m.getFaceVertices(f).some((v) => v.position.distanceTo(P(2, 0, 2)) < 1e-9))!;
        const inner = m.getFaceHalfEdges(flange).find((h) => h.curve.type === 'arc' && (h.curve as ArcCurve).radius === 1)!;
        expect(inner).toBeDefined();
        const ring = collectRadialRing(inner, m.loopWalkBound(), 'test');
        // The wall, the cap and the flange.
        expect(new Set(ring.map((h) => h.face)).size).toBe(3);
        // The rim is split where the flange's arc ends, into two edges of
        // two halves each, and the flange's arc is a use of one of them.
        const rimArcs = [...m.halfEdges.values()].filter((h) => h.curve.type === 'arc' && Math.abs((h.curve as ArcCurve).radius - 1) < 1e-9
            && Math.abs((h.curve as ArcCurve).center.z - 2) < 1e-9);
        expect(rimArcs).toHaveLength(6);
        expect(new Set(rimArcs.map((h) => h.vertex))).toEqual(new Set([m.findVertexAt(P(1, 0, 2), 1e-9), m.findVertexAt(P(0, 1, 2), 1e-9)]));
        expect(validateMesh(m, '+1', { checkRadialRing: true })).toEqual([]);
    });
});
