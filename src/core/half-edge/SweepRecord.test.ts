/**
 * ADR-091 band 4 — a Sweep along a path follows its profile, and a direct
 * edit re-fits it first, by the Revolve's rule. See `SweepRecord.ts`.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { sweepProfileAlongPath } from './Sweep';
import { captureSweeps, reconcileSweeps } from './SweepRecord';
import { stationMap } from './SweepReconcile';
import type { ArcCurve } from './EdgeCurve';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { validateMesh } from './MeshValidator';

function quadProfile(mesh: HalfEdgeMesh, r: number): Face {
    const v0 = mesh.addVertex(new Vector3(-r, -r, 0));
    const v1 = mesh.makeEdgeVertex(v0, new Vector3(r, -r, 0)).vertex;
    const v2 = mesh.makeEdgeVertex(v1, new Vector3(r, r, 0)).vertex;
    const v3 = mesh.makeEdgeVertex(v2, new Vector3(-r, r, 0)).vertex;
    const closing = mesh.makeFaceEdge(v3, v0);
    if (!closing.face) throw new Error('no profile face');
    return closing.face;
}

/** A path of lines in a throwaway mesh, closed back to its start when asked. */
function linePath(points: Vector3[], closed = false): HalfEdge[] {
    const m = new HalfEdgeMesh();
    const edges: HalfEdge[] = [];
    const start = m.addVertex(points[0].clone());
    let prev = start;
    for (let i = 1; i < points.length; i++) {
        const { edge, vertex } = m.makeEdgeVertex(prev, points[i].clone());
        edges.push(edge);
        prev = vertex;
    }
    if (closed) edges.push(m.makeFaceEdge(prev, start, true));
    return edges;
}

const L_PATH = [new Vector3(0, 0, 0), new Vector3(10, 0, 0), new Vector3(10, 10, 0)];
const SQUARE = [new Vector3(0, 0, 0), new Vector3(10, 0, 0), new Vector3(10, 10, 0), new Vector3(0, 10, 0)];

function swept(points = L_PATH, closed = false) {
    const mesh = new HalfEdgeMesh();
    const face = quadProfile(mesh, 1);
    const cmds = new MeshHistory();
    // The faceted sweep's record (one station per path edge, asked for:
    // with no count, a polygon along a polyline is swept exact and mitered,
    // `SweepExactRecord.test.ts`).
    const path = linePath(points, closed);
    cmds.execute(new SnapshotCommand(mesh, () => { sweepProfileAlongPath(mesh, face, path, path.length); }, 'Sweep'));
    expect(mesh.records.sweeps.size).toBe(1);
    const [id, rec] = [...mesh.records.sweeps][0];
    return { mesh, cmds, id, rec };
}

/** Is every ring the placed copy of ring 0? */
function isSweep(mesh: HalfEdgeMesh, id: string): boolean {
    const rec = mesh.records.sweeps.get(id)!;
    const at = (vid: string) => mesh.vertices.get(vid)!.position;
    return rec.rings.every((ring, k) => {
        const m = stationMap(rec, k, 0);
        return ring.every((vid, i) => at(rec.rings[0][i]).clone().applyMatrix4(m).distanceTo(at(vid)) < 1e-6);
    });
}

describe('ADR-091 band 4 — a sweep follows its profile', () => {
    it('records one ring per station: N + 1 on an open path, N on a closed one', () => {
        expect(swept().rec.rings).toHaveLength(3);
        expect(swept(SQUARE, true).rec.rings).toHaveLength(4);
        const { mesh, id } = swept();
        expect(isSweep(mesh, id)).toBe(true);
    });

    it('a start-cap vertex moved in its plane: every other ring re-fits to its placed copy', () => {
        const { mesh, cmds, id, rec } = swept();
        const at = (k: number, i: number) => mesh.vertices.get(rec.rings[k][i])!;
        const lastBefore = at(2, 1).position.clone();
        const inPlane = at(0, 1).position.clone().sub(at(0, 0).position).multiplyScalar(0.25);
        cmds.execute(new SnapshotCommand(mesh, () => { at(0, 1).position.add(inPlane); }, 'Move'));
        expect(mesh.records.sweeps.has(id)).toBe(true);
        expect(isSweep(mesh, id)).toBe(true);
        // The end cap's copy moved by the same step, turned with the path.
        expect(at(2, 1).position.distanceTo(lastBefore)).toBeCloseTo(inPlane.length(), 6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the end cap moved whole along the path, or turned about its center: a station moved, not the profile, so nothing else moves', () => {
        const turn = new Matrix4().makeRotationY(0.3);
        for (const motion of ['slide', 'turn'] as const) {
            const { mesh, cmds, id, rec } = swept();
            const ring = (k: number) => rec.rings[k].map((vid) => mesh.vertices.get(vid)!);
            const others = [...ring(0), ...ring(1)].map((v) => [v, v.position.clone()] as const);
            const end = ring(2);
            const c = end.reduce((sum, v) => sum.add(v.position), new Vector3()).divideScalar(end.length);
            const target = end.map((v) => (motion === 'slide'
                ? v.position.clone().add(new Vector3(0, 2, 0))
                : v.position.clone().sub(c).applyMatrix4(turn).add(c)));
            cmds.execute(new SnapshotCommand(mesh, () => { end.forEach((v, i) => v.position.copy(target[i])); }, 'Offset faces'));
            // The record no longer holds, and what the edit did stands.
            expect(mesh.records.sweeps.has(id)).toBe(false);
            for (const [v, p] of others) expect(v.position.distanceTo(p)).toBeLessThan(1e-12);
            end.forEach((v, i) => expect(v.position.distanceTo(target[i])).toBeLessThan(1e-12));
        }
    });

    it('a ring moved whole: the reconcile says why it demotes', () => {
        const { mesh, id, rec } = swept();
        const baseline = captureSweeps(mesh);
        for (const vid of rec.rings[2]) mesh.vertices.get(vid)!.position.y += 2;
        expect(reconcileSweeps(mesh, baseline)).toEqual([{ id, outcome: 'demoted', reason: 'station-moved' }]);
    });

    it('an edit to the middle ring of a closed tube makes that ring the profile', () => {
        const { mesh, cmds, id, rec } = swept(SQUARE, true);
        const ring = rec.rings[2].map((vid) => mesh.vertices.get(vid)!);
        const c = ring.reduce((s, v) => s.add(v.position), new Vector3()).divideScalar(ring.length);
        cmds.execute(new SnapshotCommand(mesh, () => {
            for (const v of ring) v.position.sub(c).multiplyScalar(1.5).add(c);
        }, 'Scale'));
        expect(mesh.records.sweeps.has(id)).toBe(true);
        expect(isSweep(mesh, id)).toBe(true);
        const r0 = rec.rings[0].map((vid) => mesh.vertices.get(vid)!.position);
        expect(r0[0].distanceTo(r0[2])).toBeCloseTo(2 * Math.SQRT2 * 1.5, 6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the whole solid moved, turned or scaled: the placements are carried with it', () => {
        const { mesh, cmds, id } = swept();
        const m = new Matrix4().makeRotationZ(0.7).premultiply(new Matrix4().makeTranslation(3, -2, 5)).multiply(new Matrix4().makeScale(2, 2, 2));
        cmds.execute(new SnapshotCommand(mesh, () => {
            for (const v of mesh.vertices.values()) v.position.applyMatrix4(m);
        }, 'Move'));
        expect(mesh.records.sweeps.has(id)).toBe(true);
        expect(isSweep(mesh, id)).toBe(true);
    });

    it('two rings edited differently: no re-fit explains it, so it demotes and moves nothing', () => {
        const { mesh, cmds, id, rec } = swept();
        const a = mesh.vertices.get(rec.rings[0][1])!;
        const b = mesh.vertices.get(rec.rings[2][1])!;
        const bAfter = b.position.clone().add(new Vector3(0, 0, 0.3));
        cmds.execute(new SnapshotCommand(mesh, () => {
            a.position.z += 0.2;
            b.position.z += 0.3;
        }, 'Move'));
        expect(mesh.records.sweeps.has(id)).toBe(false);
        expect(b.position.distanceTo(bAfter)).toBeLessThan(1e-12);
    });

    it('a curved edge round a ring: the re-fit would not re-derive it, so it demotes', () => {
        const { mesh, id, rec } = swept();
        const baseline = captureSweeps(mesh);
        const v = mesh.vertices.get(rec.rings[0][1])!;
        const h = [...mesh.halfEdges.values()].find((e) => e.vertex === v && e.twin)!;
        const arc: ArcCurve = {
            type: 'arc', center: new Vector3(), normal: new Vector3(1, 0, 0), radius: 1,
            startAngle: 0, sweepAngle: 0.5, refAxis: new Vector3(0, 1, 0),
        };
        h.curve = arc;
        v.position.y += 0.1;
        expect(reconcileSweeps(mesh, baseline)).toEqual([{ id, outcome: 'demoted', reason: 'curved-wall' }]);
        expect(mesh.records.sweeps.has(id)).toBe(false);
    });

    it('undo and redo restore the record with the geometry', () => {
        const { mesh, cmds, id, rec } = swept();
        cmds.execute(new SnapshotCommand(mesh, () => {
            mesh.vertices.get(rec.rings[0][1])!.position.z += 0.2;
            mesh.vertices.get(rec.rings[2][1])!.position.z += 0.3;
        }, 'Move'));
        expect(mesh.records.sweeps.has(id)).toBe(false);
        cmds.undo();
        expect(mesh.records.sweeps.has(id)).toBe(true);
        cmds.redo();
        expect(mesh.records.sweeps.has(id)).toBe(false);
    });

    it('saves and loads; a save without sweeps is unchanged, and a malformed record loads none', () => {
        const { mesh, id } = swept();
        const json = mesh.toJSON();
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(json)));
        const back = copy.records.sweeps.get(id)!;
        expect(back.rings).toEqual(mesh.records.sweeps.get(id)!.rings);
        expect(back.placements.map((m) => m.elements)).toEqual(mesh.records.sweeps.get(id)!.placements.map((m) => m.elements));

        const plain = new HalfEdgeMesh();
        quadProfile(plain, 1);
        expect('sweeps' in plain.toJSON()).toBe(false);
        const reload = new HalfEdgeMesh();
        reload.fromJSON({ ...json, sweeps: [{ id: 'bad', placements: [[1]], rings: [['nope']] }] });
        expect(reload.records.sweeps.size).toBe(0);
    });
});
