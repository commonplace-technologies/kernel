// Regression for docs/limitations/retired/a-sheet-closed-on-a-solid-s-edge-is-not-attached-to-it.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../../controller/DrawCommit';
import { addOrientedCuboidShell } from '../CuboidBuilder';

describe('regression: a sheet closed on a solid\'s edge is not attached to it (decision 2026-10-14; radial-edge ADR) — CLOSED 2026-10-15 (ADR-110 phase 4)', () => {
    // A rectangle standing on a box's upright edge closed as a separate
    // sheet with its own copy of the edge (the interim ruling,
    // option B); moving the box's edge left the sheet where it was. Since
    // ADR-110 phase 4 the drawing path joins it onto the edge as a new use
    // (SheetOnSharedEdge.ts → RadialEdgeOps.addEdgeUse): its corners there
    // are the box's vertices, so it moves with them.
    const t = (20 * Math.PI) / 180;
    const fin = () => {
        const mesh = new HalfEdgeMesh();
        addOrientedCuboidShell(mesh, [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 2, 0), new Vector3(0, 2, 0)], 2);
        const boxFaces = new Set(mesh.faces.keys());
        const ps = [new Vector3(2, 2, 0.5), new Vector3(2, 2, 2), new Vector3(2 + 1.2 * Math.sin(t), 2 - 1.2 * Math.cos(t), 2), new Vector3(2 + 1.2 * Math.sin(t), 2 - 1.2 * Math.cos(t), 0.5)];
        const vs = ps.map((p) => resolveDrawVertex(mesh, p));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % 4]);
        const sheet = [...mesh.faces.values()].find((f) => !boxFaces.has(f.id))!;
        const corner = [...mesh.vertices.values()].find((v) => v.position.distanceTo(new Vector3(2, 2, 2)) < 1e-12)!;
        return { mesh, sheet, corner };
    };

    it('the fin is joined: one vertex at the box\'s corner, a stored ring on the upright, no record left', () => {
        const { mesh, sheet, corner } = fin();
        expect([...mesh.vertices.values()].filter((v) => v.position.distanceTo(new Vector3(2, 2, 2)) < 1e-12)).toHaveLength(1);
        expect(mesh.getFaceVertices(sheet)).toContain(corner);
        expect(mesh.getFaceHalfEdges(sheet).filter((h) => h.attachedToEdgeId)).toHaveLength(0);
        expect(mesh.getFaceHalfEdges(sheet).filter((h) => h.radialNext)).toHaveLength(1);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkRadialRing: true, checkComplexCounts: true })).toEqual([]);
    });

    it('moves the sheet\'s edge with the box\'s edge (was it.fails until ADR-110 phase 4)', () => {
        const { mesh, sheet, corner } = fin();
        corner.position.add(new Vector3(0, 0, 0.5));
        expect(mesh.getFaceVertices(sheet).some((v) => Math.abs(v.position.z - 2.5) < 1e-12)).toBe(true);
    });
});