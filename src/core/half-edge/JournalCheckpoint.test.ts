/**
 * Plan 070 slice 8 — a checkpoint built from the change journal equals
 * `toJSON`, shares every record the step did not change, and catches the
 * writes made in place that it reads anyway (a hole pushed into a face's list).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { checkpointFrom, checkpointId, CHECKPOINT_BASE } from './JournalCheckpoint';
import { jsonEqual } from '../commands/MeshDelta';
import { arcFromThreePoints } from '../math/ArcMath';
import { insertionSerial } from './KernelJournal';
import { setEdgeCurve } from './RadialRingCore';
import type { ArcCurve } from './EdgeCurve';

type Json = { vertices: { id: string }[]; halfEdges: { id: string }[]; faces: { id: string }[] };

function start(): { mesh: HalfEdgeMesh; read: () => readonly unknown[]; prev: Json } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    addCuboidShell(mesh, { min: new Vector3(3, 0, 0), max: new Vector3(4, 1, 1) });
    const reader = mesh.journal.listen();
    reader.read();
    return { mesh, read: () => reader.read().entities, prev: mesh.toJSON() };
}

describe('JournalCheckpoint (plan 070 slice 8)', () => {
    it('serializes what was written and shares every other record', () => {
        const { mesh, read, prev } = start();
        const v = [...mesh.vertices.values()][0];
        v.position.z += 0.25;
        const built = checkpointFrom(mesh, prev, read(), jsonEqual) as Json;
        expect(built).toEqual(mesh.toJSON());
        const shared = built.vertices.filter((r, i) => r === prev.vertices[i]).length;
        expect(shared).toBe(prev.vertices.length - 1);
        expect(built.faces.every((r, i) => r === prev.faces[i])).toBe(true);
    });

    it('keeps the order through a delete and an add', () => {
        const { mesh, read, prev } = start();
        const first = [...mesh.faces.values()][0];
        mesh.deleteEntities(new Set([first.id]));
        mesh.addVertex(new Vector3(9, 9, 9));
        const built = checkpointFrom(mesh, prev, read(), jsonEqual);
        expect(built).toEqual(mesh.toJSON());
    });

    it('sees a curve re-fitted as a new record on both halves, and refuses one written in place', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(2, 0, 0));
        const h = mesh.makeArcEdge(a, b, arcFromThreePoints(a.position, new Vector3(1, 1, 0), b.position));
        const reader = mesh.journal.listen();
        reader.read();
        const prev = mesh.toJSON();
        // The test run freezes a curve record when it is assigned.
        expect(() => { (h.curve as { radius: number }).radius *= 2; }).toThrow(TypeError);
        const arc = h.curve as ArcCurve;
        setEdgeCurve(h, { ...arc, radius: arc.radius * 2 });
        const written = reader.read().entities;
        expect(written).toContain(h);
        expect(written).toContain(h.twin);
        const built = checkpointFrom(mesh, prev, written, jsonEqual);
        expect(built).toEqual(mesh.toJSON());
        // And by index, from a checkpoint that knows the record order.
        setEdgeCurve(h, { ...arc, radius: arc.radius * 4 });
        expect(checkpointFrom(mesh, built, reader.read().entities, jsonEqual)).toEqual(mesh.toJSON());
    });

    it('sees a hole pushed into a face in place, through any alias of its list', () => {
        const { mesh, read, prev } = start();
        const [f, g] = [...mesh.faces.values()];
        const loops = f.innerLoops;
        loops.push(g.outerLoop!);
        const written = read();
        expect(written).toContain(f);
        expect(checkpointFrom(mesh, prev, written, jsonEqual)).toEqual(mesh.toJSON());
    });

    it('builds the next checkpoint from the last by index while nothing is added or removed', () => {
        const { mesh, read, prev } = start();
        // A first build walks the records and learns their order.
        const first = checkpointFrom(mesh, prev, read(), jsonEqual) as { vertices: unknown[]; faces: unknown[] };
        const v = [...mesh.vertices.values()][1];
        v.position.x += 1;
        const second = checkpointFrom(mesh, first, read(), jsonEqual) as Record<string | symbol, unknown[]>;
        expect(second).toEqual(mesh.toJSON());
        const base = (second.vertices as unknown as Record<symbol, { baseId: number; changed: number[] }>)[CHECKPOINT_BASE];
        expect(base.baseId).toBe(checkpointId(first.vertices));
        expect(base.changed).toEqual([1]);
        expect(second.faces).not.toBe(first.faces);
        expect(second.faces.every((r, i) => r === first.faces[i])).toBe(true);
    });

    it('patches a delete and an add from the last checkpoint without walking, given the serial it was read at', () => {
        const { mesh, read, prev } = start();
        const first = checkpointFrom(mesh, prev, read(), jsonEqual) as Record<string | symbol, unknown[]>;
        const since = insertionSerial();
        const face = [...mesh.faces.values()][2];
        mesh.deleteEntities(new Set([face.id]));
        mesh.addVertex(new Vector3(9, 9, 9));
        const second = checkpointFrom(mesh, first, read(), jsonEqual, since) as Record<string | symbol, unknown[]>;
        expect(second).toEqual(mesh.toJSON());
        const faces = (second.faces as unknown as Record<symbol, { baseId: number; removed: number[] }>)[CHECKPOINT_BASE];
        expect(faces.baseId).toBe(checkpointId(first.faces));
        expect(faces.removed).toEqual([2]);
        const verts = (second.vertices as unknown as Record<symbol, { baseId: number; added: number }>)[CHECKPOINT_BASE];
        expect(verts.baseId).toBe(checkpointId(first.vertices));
        expect(verts.added).toBe(1);
        // The next build patches from this one by index too.
        const v = [...mesh.vertices.values()].at(-1)!;
        const since2 = insertionSerial();
        v.position.x += 1;
        const third = checkpointFrom(mesh, second, read(), jsonEqual, since2);
        expect(third).toEqual(mesh.toJSON());
    });
});
