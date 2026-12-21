/**
 * A part whose JSON writes its edges' surfaces once (`curveGrids`, a part
 * with large B-spline faces) and the paths that build or replay a mesh's
 * JSON from the change journal. A checkpoint patched from such a JSON kept
 * its records' `gridRef`s and lost the table, so the Modeler's checkpoint
 * shadow read "curveGrids differs", and an undo or a speculative edit's
 * rollback read every shared surface as missing (ABC 00068663, ABC 0007
 * 00070148), and the restore that read the checkpoint without looking
 * for none threw (ABC 00068663, a push-out).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { checkpointFrom } from './JournalCheckpoint';
import { replayIntoMesh } from './MeshDeltaReplay';
import { probeOnMesh } from './LiveSpeculation';
import { insertionSerial } from './KernelJournal';
import { markRestorePoint, restoreFromSnapshot } from './RestoreInPlace';
import './JournalRestore';
import type { PatchIntersectionCurve } from './EdgeCurve';
import { SnapshotCommand } from '../commands/MeshCommands';

type Json = Record<string, unknown> & { halfEdges: { id: string }[] };

/** A bicubic NURBS net of 4 × `n` control points: a strip waved along v. */
function strip(n: number, z: number) {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < n; j++) { controls.push(new Vector3(i, j / (n - 1), z + 0.01 * Math.sin(j))); weights.push(1); }
    const knotsV = [0, 0, 0, ...Array.from({ length: n - 2 }, (_, k) => k / (n - 3)), 1, 1, 1];
    return { kind: 'nurbs-surface-bicubic' as const, surface: { degreeU: 3, degreeV: 3, uCount: 4, vCount: n, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV } };
}

/** A wire of `edges` edges, each carrying both strips by value, loaded once so its edges share each surface's arrays (as a read part's do). */
function wire(edges: number, n: number): HalfEdgeMesh {
    const built = new HalfEdgeMesh();
    const a = strip(n, 0), b = strip(n, 1);
    let v = built.addVertex(new Vector3(0, 0, 0));
    for (let k = 0; k < edges; k++) {
        const p = new Vector3(k + 1, 0, 0);
        const { edge, vertex } = built.makeEdgeVertex(v, p);
        const c: PatchIntersectionCurve = {
            type: 'patch-intersection',
            // The fixture's net is plain arrays, as a save gives it, not the kernel's surface class.
            surfaces: [{ grid: { ...a, surface: { ...a.surface } } }, { grid: { ...b, surface: { ...b.surface } } }] as unknown as PatchIntersectionCurve['surfaces'],
            nodes: [[0, 0, 0, 0], [1, 1, 1, 1]],
            points: [v.position.clone(), p.clone()],
        };
        edge.curve = c;
        edge.twin!.curve = c;
        v = vertex;
    }
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(JSON.parse(JSON.stringify(built.toJSON())));
    return mesh;
}

const gridsOf = (m: HalfEdgeMesh) => JSON.stringify([...m.halfEdges.values()].flatMap((e) => (e.curve.type === 'patch-intersection' ? e.curve.surfaces.map((s) => ('grid' in s ? s.grid : null)) : [])));

describe('the journal on a part that shares its edges\' surfaces (curveGrids)', () => {
    it('builds no checkpoint from a JSON with curveGrids: the caller takes toJSON', () => {
        const mesh = wire(80, 1000);
        const prev = mesh.toJSON() as Json;
        expect(prev.curveGrids).toBeDefined();
        const reader = mesh.journal.listen();
        reader.read();
        const since = insertionSerial();
        [...mesh.vertices.values()][0].position.z += 0.25;
        expect(checkpointFrom(mesh, prev, reader.read().entities, since)).toBeNull();
    });

    it('builds no checkpoint once a written edge takes the part past the share limit', () => {
        // 40 edges stay under the limit; a copy of the wire's surfaces on more edges takes it over.
        const mesh = wire(40, 1000);
        const prev = mesh.toJSON() as Json;
        expect(prev.curveGrids).toBeUndefined();
        const reader = mesh.journal.listen();
        reader.read();
        const since = insertionSerial();
        const curve = [...mesh.halfEdges.values()][0].curve;
        let v = [...mesh.vertices.values()].at(-1)!;
        for (let k = 0; k < 40; k++) {
            const { edge, vertex } = mesh.makeEdgeVertex(v, new Vector3(100 + k, 0, 0));
            edge.curve = curve;
            edge.twin!.curve = curve;
            v = vertex;
        }
        expect((mesh.toJSON() as Json).curveGrids).toBeDefined();
        expect(checkpointFrom(mesh, prev, reader.read().entities, since)).toBeNull();
    });

    it('replays a change into a part from a JSON whose records name their surfaces in curveGrids', () => {
        const mesh = wire(80, 1000);
        const before = gridsOf(mesh);
        const target = mesh.toJSON() as Json;
        // A record that names its surfaces by place, as the replay meets it.
        const changed = target.halfEdges[0] as { id: string; twin: string; curve?: { surfaces?: unknown[] } };
        expect(changed.curve?.surfaces?.[0]).toEqual({ gridRef: 0 });
        const twin = target.halfEdges.find((r) => r.id === changed.twin)!;
        // Both halves of the edge written back from the target's records (as an undo of a re-fit writes them).
        const changes = { halfEdges: { set: new Map([[changed.id, changed], [twin.id, twin]]), removed: new Set<string>(), reorder: false } };
        expect(replayIntoMesh(mesh, target, changes as never)).toBe(true);
        expect(gridsOf(mesh)).toBe(before);
    });

    it('rolls a speculative edit on such a part back to the same surfaces', () => {
        const mesh = wire(80, 1000);
        const before = mesh.toJSON();
        const v = [...mesh.vertices.values()][3];
        probeOnMesh(mesh, [v], (m, [w]) => { w.position.z += 1; return m.halfEdges.size; });
        expect(mesh.toJSON()).toEqual(before);
    });

    it('restores such a part to a restore point whole, without the journal', () => {
        const mesh = wire(80, 1000);
        const snapshot = mesh.toJSON() as Json;
        markRestorePoint(mesh, snapshot);
        [...mesh.vertices.values()][3].position.z += 1;
        expect(() => restoreFromSnapshot(mesh, snapshot)).not.toThrow();
        expect(mesh.toJSON()).toEqual(snapshot);
    });

    it('keeps the table when a step reads its records into its after-state again, so an undo back to it reads the same surfaces', () => {
        // A push's records read again after it (the carrier pass) dropped
        // `curveGrids`; the imprint that followed was refused and put back
        // to that state, and every shared surface read as missing (ABC 0007 00073794).
        const mesh = wire(80, 1000);
        const step = new SnapshotCommand(mesh, () => { [...mesh.vertices.values()][3].position.z += 0.25; }, 'Move');
        step.execute();
        const after = gridsOf(mesh);
        expect(step.refreshRecords()).toBe(true);
        const later = new SnapshotCommand(mesh, () => { [...mesh.vertices.values()][5].position.z += 0.25; }, 'Later');
        later.execute();
        later.undo();
        expect(gridsOf(mesh)).toBe(after);
    }, 20_000);
});
