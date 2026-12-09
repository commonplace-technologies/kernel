/**
 * ADR-091 band 4 — a Revolve follows its profile, and a direct edit
 * re-fits it first (decision 2026-10-16). See `RevolutionRecord.ts`.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { revolveProfileFaceted, revolveOpenProfile } from './Revolve';
import { recordRevolve, revolutionAngles } from './RecordRevolution';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { validateMesh } from './MeshValidator';

const AXIS = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };

/** A quad profile in the XZ plane, off the Z axis. */
function profileFace(mesh: HalfEdgeMesh): Face {
    const pts = [new Vector3(4, 0, 0), new Vector3(6, 0, 0), new Vector3(6, 0, 1), new Vector3(4, 0, 1)];
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    const closing = mesh.makeFaceEdge(prev, v0);
    if (!closing.face) throw new Error('no profile face');
    return closing.face;
}

function revolved(sweep: number, segments = 4) {
    const mesh = new HalfEdgeMesh();
    const face = profileFace(mesh);
    const cmds = new MeshHistory();
    cmds.execute(new SnapshotCommand(mesh, () => {
        const profile = mesh.getFaceVertices(face).map((v) => v.position.clone());
        revolveProfileFaceted(mesh, face, AXIS, segments, sweep);
        expect(recordRevolve(mesh, profile, AXIS, segments, sweep)).not.toBeNull();
    }, 'Revolve'));
    const [id, rec] = [...mesh.records.revolutions][0];
    return { mesh, cmds, id, rec };
}

/** Is every ring the turned copy of ring 0? */
function isRevolution(mesh: HalfEdgeMesh, id: string): boolean {
    const rec = mesh.records.revolutions.get(id)!;
    const o = rec.axis.origin;
    return rec.rings.every((ring, k) => {
        const m = new Matrix4().makeTranslation(o.x, o.y, o.z)
            .multiply(new Matrix4().makeRotationAxis(rec.axis.direction, rec.angles[k]))
            .multiply(new Matrix4().makeTranslation(-o.x, -o.y, -o.z));
        return ring.every((vid, i) => mesh.vertices.get(rec.rings[0][i])!.position.clone().applyMatrix4(m)
            .distanceTo(mesh.vertices.get(vid)!.position) < 1e-6);
    });
}

describe('ADR-091 band 4 — a revolve follows its profile', () => {
    it('records one ring per step: segments + 1 for a partial sweep, segments for a full turn', () => {
        expect(revolved(Math.PI / 2).rec.rings).toHaveLength(5);
        expect(revolved(2 * Math.PI, 6).rec.rings).toHaveLength(6);
        expect(revolutionAngles(4, Math.PI)).toEqual([0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4, Math.PI]);
    });

    it('a profile vertex moved: every other ring re-fits to the turned copy (re-fit first)', () => {
        const { mesh, cmds, id, rec } = revolved(Math.PI / 2);
        const v = mesh.vertices.get(rec.rings[0][1])!;
        cmds.execute(new SnapshotCommand(mesh, () => { v.position.add(new Vector3(1, 0, 0.5)); }, 'Move'));
        expect(mesh.records.revolutions.has(id)).toBe(true);
        expect(isRevolution(mesh, id)).toBe(true);
        // The last ring's copy of that vertex is the moved one turned a quarter.
        const last = mesh.vertices.get(rec.rings[4][1])!.position;
        expect(last.x).toBeCloseTo(0, 6);
        expect(last.y).toBeCloseTo(7, 6);
        expect(last.z).toBeCloseTo(0.5, 6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('an edit to a middle ring makes that ring the profile', () => {
        const { mesh, cmds, id, rec } = revolved(2 * Math.PI, 6);
        const v = mesh.vertices.get(rec.rings[3][2])!;
        cmds.execute(new SnapshotCommand(mesh, () => { v.position.multiplyScalar(1.2); }, 'Move'));
        expect(mesh.records.revolutions.has(id)).toBe(true);
        expect(isRevolution(mesh, id)).toBe(true);
        expect(mesh.vertices.get(rec.rings[3][2])!.position.length()).toBeGreaterThan(6.5);
    });

    it('the whole solid moved, turned or scaled: the axis is carried with it', () => {
        const { mesh, cmds, id } = revolved(Math.PI);
        const m = new Matrix4().makeRotationX(0.4).premultiply(new Matrix4().makeTranslation(3, -2, 5)).multiply(new Matrix4().makeScale(2, 2, 2));
        cmds.execute(new SnapshotCommand(mesh, () => {
            for (const v of mesh.vertices.values()) v.position.applyMatrix4(m);
        }, 'Move'));
        const rec = mesh.records.revolutions.get(id)!;
        expect(rec.axis.origin.distanceTo(new Vector3().applyMatrix4(m))).toBeLessThan(1e-6);
        expect(rec.axis.direction.distanceTo(new Vector3(0, 0, 1).transformDirection(m))).toBeLessThan(1e-6);
        expect(isRevolution(mesh, id)).toBe(true);
    });

    it('two rings edited differently: no re-fit explains it, so it demotes to plain geometry', () => {
        const { mesh, cmds, id, rec } = revolved(Math.PI / 2);
        const a = mesh.vertices.get(rec.rings[0][1])!;
        const b = mesh.vertices.get(rec.rings[2][1])!;
        const bBefore = b.position.clone();
        cmds.execute(new SnapshotCommand(mesh, () => {
            a.position.add(new Vector3(0.5, 0, 0));
            b.position.add(new Vector3(0, 0, 0.3));
        }, 'Move'));
        expect(mesh.records.revolutions.has(id)).toBe(false);
        // Demoting moves nothing: the edit stands as made.
        expect(b.position.distanceTo(bBefore.add(new Vector3(0, 0, 0.3)))).toBeLessThan(1e-12);
    });

    it('the profile moved off its plane through the axis is no profile: it demotes, and nothing else moves', () => {
        // A revolve's end face moved along its normal. Turning the
        // moved ring re-fitted every other ring off the axis plane and left the arcs behind.
        const { mesh, cmds, id, rec } = revolved(Math.PI / 2);
        const others = rec.rings.slice(1).flat().map((vid) => [vid, mesh.vertices.get(vid)!.position.clone()] as const);
        cmds.execute(new SnapshotCommand(mesh, () => {
            for (const vid of rec.rings[0]) mesh.vertices.get(vid)!.position.y -= 0.3;
        }, 'Move'));
        expect(mesh.records.revolutions.has(id)).toBe(false);
        for (const [vid, p] of others) expect(mesh.vertices.get(vid)!.position.distanceTo(p)).toBe(0);
    });

    it('one station turned about the axis slides alone: its angle follows, no other ring moves', () => {
        // An Offset move of a face beside a full revolve slid a station's
        // corners along the turned wall; re-deriving every other ring from
        // it turned them all and left their arcs behind (fuzz hunt bucket a039bd23a4).
        const { mesh, cmds, id, rec } = revolved(2 * Math.PI, 6);
        const delta = 0.2;
        const others = rec.rings.filter((_, k) => k !== 3).flat().map((vid) => [vid, mesh.vertices.get(vid)!.position.clone()] as const);
        const spin = new Matrix4().makeRotationZ(delta);
        cmds.execute(new SnapshotCommand(mesh, () => {
            for (const vid of rec.rings[3]) mesh.vertices.get(vid)!.position.applyMatrix4(spin);
        }, 'Move'));
        expect(mesh.records.revolutions.has(id)).toBe(true);
        const after = mesh.records.revolutions.get(id)!;
        expect(after.angles[3]).toBeCloseTo(rec.angles[3] + delta, 9);
        expect(isRevolution(mesh, id)).toBe(true);
        for (const [vid, p] of others) expect(mesh.vertices.get(vid)!.position.distanceTo(p)).toBe(0);
        cmds.undo();
        expect(mesh.records.revolutions.get(id)!.angles[3]).toBeCloseTo(rec.angles[3], 12);
        cmds.redo();
        expect(mesh.records.revolutions.get(id)!.angles[3]).toBeCloseTo(rec.angles[3] + delta, 9);
    });

    it('a slide along the axis keeps the record without moving anything else', () => {
        const { mesh, cmds, id } = revolved(Math.PI / 2);
        cmds.execute(new SnapshotCommand(mesh, () => {
            for (const v of mesh.vertices.values()) v.position.z += 2;
        }, 'Move'));
        expect(mesh.records.revolutions.has(id)).toBe(true);
        expect(isRevolution(mesh, id)).toBe(true);
    });

    it('undo and redo restore the record with the geometry', () => {
        const { mesh, cmds, id, rec } = revolved(Math.PI / 2);
        const a = mesh.vertices.get(rec.rings[0][1])!.id;
        const b = mesh.vertices.get(rec.rings[2][1])!.id;
        cmds.execute(new SnapshotCommand(mesh, () => {
            mesh.vertices.get(a)!.position.x += 0.5;
            mesh.vertices.get(b)!.position.z += 0.3;
        }, 'Move'));
        expect(mesh.records.revolutions.has(id)).toBe(false);
        cmds.undo();
        expect(mesh.records.revolutions.has(id)).toBe(true);
        cmds.redo();
        expect(mesh.records.revolutions.has(id)).toBe(false);
    });

    it('saves and loads; a save without revolutions is unchanged and loads none', () => {
        const { mesh, id } = revolved(Math.PI / 2);
        const json = mesh.toJSON();
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(json)));
        expect(copy.records.revolutions.get(id)?.rings).toEqual(mesh.records.revolutions.get(id)!.rings);

        const plain = new HalfEdgeMesh();
        profileFace(plain);
        expect('revolutions' in plain.toJSON()).toBe(false);
        const reload = new HalfEdgeMesh();
        reload.fromJSON({ ...json, revolutions: [{ id: 'bad', origin: [0, 0, 0], direction: [0, 0, 1], angles: [0], rings: [['nope']] }] });
        expect(reload.records.revolutions.size).toBe(0);
    });

    it('an open profile with a pole on the axis: the pole may slide along the axis, not off it', () => {
        const mesh = new HalfEdgeMesh();
        const p0 = mesh.addVertex(new Vector3(0, 0, 2));
        const p1 = mesh.makeEdgeVertex(p0, new Vector3(3, 0, 1)).vertex;
        const p2 = mesh.makeEdgeVertex(p1, new Vector3(3, 0, 0)).vertex;
        const cmds = new MeshHistory();
        cmds.execute(new SnapshotCommand(mesh, () => {
            const verts = [p0, p1, p2];
            const profile = verts.map((v) => v.position.clone());
            for (const h of [...mesh.halfEdges.values()]) if (mesh.halfEdges.has(h.id)) mesh.deleteEntities(new Set([h.id]));
            revolveOpenProfile(mesh, verts, AXIS, 8, 2 * Math.PI);
            expect(recordRevolve(mesh, profile, AXIS, 8, 2 * Math.PI)).not.toBeNull();
        }, 'Revolve'));
        const [id, rec] = [...mesh.records.revolutions][0];
        const pole = mesh.vertices.get(rec.rings[0][0])!;
        expect(rec.rings.every((r) => r[0] === pole.id)).toBe(true);

        cmds.execute(new SnapshotCommand(mesh, () => { pole.position.z = 3; }, 'Move'));
        expect(mesh.records.revolutions.has(id)).toBe(true);

        cmds.execute(new SnapshotCommand(mesh, () => { pole.position.x = 0.5; }, 'Move'));
        expect(mesh.records.revolutions.has(id)).toBe(false);
    });
});
