/**
 * ADR-091 band 4 — a Loft's resampled points follow their profile's
 * corners (decision 2026-10-16: re-fit first). See `LoftResample.ts`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { loftFaceToProfile } from './Loft';
import { recordLoftResamples } from './RecordLoftResample';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { validateMesh } from './MeshValidator';

function square(mesh: HalfEdgeMesh): Face {
    const pts = [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 2, 0), new Vector3(0, 2, 0)];
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    return mesh.makeFaceEdge(prev, v0).face!;
}

/** A square lofted to a pentagon: the square gains one point on an edge. */
function lofted() {
    const mesh = new HalfEdgeMesh();
    const face = square(mesh);
    const cmds = new MeshHistory();
    let recorded = 0;
    cmds.execute(new SnapshotCommand(mesh, () => {
        const corners = mesh.getFaceVertices(face).map((v) => v.position.clone());
        const edge = mesh.getFaceHalfEdges(face, 'outer').find((h) =>
            h.vertex.position.distanceTo(new Vector3(2, 0, 0)) < 1e-9 || h.twin!.vertex.position.distanceTo(new Vector3(2, 0, 0)) < 1e-9)!;
        const a = edge.twin!.vertex.position;
        const b = edge.vertex.position;
        mesh.splitEdge(edge, a.clone().lerp(b, 0.25));
        const ring = mesh.getFaceVertices(face).map((v) => new Vector3(v.position.x * 0.8 + 0.2, v.position.y * 0.8 + 0.2, 3));
        const { sideFaces } = loftFaceToProfile(mesh, face, ring);
        recorded = recordLoftResamples(mesh, sideFaces, corners);
    }, 'Loft'));
    const [id, r] = [...mesh.records.loftResamples][0];
    return { mesh, cmds, id, r, recorded };
}

describe('ADR-091 band 4 — a loft\'s resampled points follow their corners', () => {
    it('records the added point at its fraction along the edge', () => {
        const { recorded, r } = lofted();
        expect(recorded).toBe(1);
        expect(r.t === 0.25 || Math.abs(r.t - 0.75) < 1e-12).toBe(true);
    });

    it('a corner moved: the point keeps its fraction between the corners (re-fit)', () => {
        const { mesh, cmds, id, r } = lofted();
        const a = mesh.vertices.get(r.a)!;
        cmds.execute(new SnapshotCommand(mesh, () => { a.position.add(new Vector3(1, -1, 0)); }, 'Move'));
        const expected = a.position.clone().lerp(mesh.vertices.get(r.b)!.position, r.t);
        expect(mesh.vertices.get(id)!.position.distanceTo(expected)).toBeLessThan(1e-9);
        expect(mesh.records.loftResamples.has(id)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the point moved itself: its own edit wins and it is ordinary geometry', () => {
        const { mesh, cmds, id } = lofted();
        const v = mesh.vertices.get(id)!;
        const x = v.position.x;
        cmds.execute(new SnapshotCommand(mesh, () => { v.position.add(new Vector3(0.3, 0, 0)); }, 'Move'));
        expect(mesh.records.loftResamples.has(id)).toBe(false);
        expect(v.position.x).toBeCloseTo(x + 0.3, 9);
    });

    it('the whole solid moved: the point moved with it and stays recorded', () => {
        const { mesh, cmds, id } = lofted();
        cmds.execute(new SnapshotCommand(mesh, () => {
            for (const v of mesh.vertices.values()) v.position.add(new Vector3(5, 5, 5));
        }, 'Move'));
        expect(mesh.records.loftResamples.has(id)).toBe(true);
    });

    it('saves, loads and undoes with the geometry', () => {
        const { mesh, cmds, id } = lofted();
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(copy.records.loftResamples.get(id)).toEqual(mesh.records.loftResamples.get(id));
        const v = mesh.vertices.get(id)!;
        cmds.execute(new SnapshotCommand(mesh, () => { v.position.x += 0.3; }, 'Move'));
        expect(mesh.records.loftResamples.has(id)).toBe(false);
        cmds.undo();
        expect(mesh.records.loftResamples.has(id)).toBe(true);
    });
});
