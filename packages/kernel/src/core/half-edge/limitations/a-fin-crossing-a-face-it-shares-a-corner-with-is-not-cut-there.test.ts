// Regression for docs/limitations/retired/a-fin-crossing-a-face-it-shares-a-corner-with-is-not-cut-there.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../../controller/DrawCommit';
import { addOrientedCuboidShell } from '../CuboidBuilder';
import { commitImprintImplOrNull, loadCommitImprint } from '../CommitImprintCore';
import { loadRadialRing } from '../RadialRingCore';

// A fin drawn on the upright x = y = 2 of the box [0, 2]³, from z = 1 to
// the top corner, leaning in over the box: its plane (x = y) crosses the
// top face along the line from the corner (2, 2, 2) to (1, 1, 2), where
// the fin's far edge passes through the top face. The fin and the top
// face share the corner. The commit imprint used to skip every pair of
// faces that share a vertex (ADR-108 D8; plan 110 §4.3 "Not covered"),
// so the two passed through each other. Two flat faces that share one
// vertex and each reach across the other's plane are now solved
// (`SharedVertexMeet.crossesPastSharedVertex`).
describe('a fin crossing a face it shares a corner with is not cut there', () => {
    const P = (x: number, y: number, z: number) => new Vector3(x, y, z);
    const line = (m: HalfEdgeMesh, a: Vector3, b: Vector3) => {
        const v1 = resolveDrawVertex(m, a);
        const v2 = resolveDrawVertex(m, b);
        if (v1 !== v2) sketchDrawSegment(m, v1, v2);
    };
    const finOnUpright = (ps: Vector3[]) => {
        const m = new HalfEdgeMesh();
        addOrientedCuboidShell(m, [P(0, 0, 0), P(2, 0, 0), P(2, 2, 0), P(0, 2, 0)], 2);
        const before = m.toJSON();
        for (let i = 0; i < ps.length; i++) line(m, ps[i], ps[(i + 1) % ps.length]);
        const impl = commitImprintImplOrNull()!;
        const report = impl.imprintCommitted(m, impl.subjectSince(m, before));
        return { m, report };
    };
    const finThroughTop = () => finOnUpright([P(2, 2, 1), P(2, 2, 2), P(1, 1, 3), P(1, 1, 1)]);
    const topFace = (m: HalfEdgeMesh) => [...m.faces.values()].find((f) => m.getFaceVertices(f).length === 4
        && m.getFaceVertices(f).every((v) => Math.abs(v.position.z - 2) < 1e-9 && v.position.x >= -1e-9 && v.position.y >= -1e-9))!;

    beforeAll(async () => {
        await loadKernel();
        await loadCommitImprint();
        await loadRadialRing();
    }, 120_000);

    it('CLOSED 2026-10-26: the fin is cut along the line from (2, 2, 2) to (1, 1, 2), and stays joined on the upright', () => {
        const { m, report } = finThroughTop();
        expect(report.cutFaces).toBe(2);
        expect(m.findVertexAt(P(1, 1, 2), 1e-9)).not.toBeNull();
        // The fin in two pieces, above and below the top face; the box's six.
        expect(m.faces.size).toBe(8);
        const corner = m.findVertexAt(P(2, 2, 2), 1e-9)!;
        const mid = m.findVertexAt(P(1, 1, 2), 1e-9)!;
        const cut = [...m.halfEdges.values()].filter((h) => h.face && h.twin?.face
            && ((h.vertex === corner && h.twin.vertex === mid) || (h.vertex === mid && h.twin.vertex === corner)));
        expect(cut).toHaveLength(2);
        expect([...m.halfEdges.values()].some((h) => h.radialNext)).toBe(true);
        expect(validateMesh(m, '+1', { expectClosed: true, checkRadialRing: true })).toEqual([]);
        // The line stops inside the top face: there it is a free edge lying
        // on it (ADR-109), and the face is not divided (the copies are a
        // design choice, see "two sheets whose crossing stops inside one").
        expect(topFace(m)).toBeDefined();
    });

    it('survives a save and load', () => {
        const { m } = finThroughTop();
        const json = JSON.stringify(m.toJSON());
        const back = new HalfEdgeMesh();
        back.fromJSON(JSON.parse(json));
        expect(back.faces.size).toBe(8);
        expect(validateMesh(back, '+1', { expectClosed: true, checkRadialRing: true })).toEqual([]);
        expect(JSON.stringify(back.toJSON())).toBe(json);
    });

    it('control: a fin leaning out, away from the box, crosses nothing and is not cut', () => {
        const { m, report } = finOnUpright([P(2, 2, 1), P(2, 2, 2), P(3, 3, 3), P(3, 3, 1)]);
        expect(report.cutFaces).toBe(0);
        expect(m.faces.size).toBe(7);
        expect(validateMesh(m, '+1', { expectClosed: true, checkRadialRing: true })).toEqual([]);
    });

    it('control: a fin whose top edge stops inside the top face is not cut (it meets the face along that edge)', () => {
        const { m, report } = finOnUpright([P(2, 2, 1), P(2, 2, 2), P(1, 1, 2), P(1, 1, 1)]);
        expect(report.cutFaces).toBe(0);
        expect(m.faces.size).toBe(7);
        expect(validateMesh(m, '+1', { expectClosed: true, checkRadialRing: true })).toEqual([]);
    });
});
