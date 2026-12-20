/**
 * Carriers cost what an edit touches: undo and redo keep every carrier
 * the step did not change as the object it was, and moving the root of a
 * large alias class off its plane leaves the rest of the class standing,
 * held by its next eldest member (ADR-310).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { SnapshotCommand } from '../commands/MeshCommands';
import { MeshHistory } from '../commands/MeshHistory';
import { loadReplayStep } from '../commands/MeshCommands';
import { carrierTableToJSON } from './CarrierTable';

const recordOfFace = (mesh: HalfEdgeMesh, f: Face): unknown => (carrierTableToJSON(mesh.records.carriers).carriers as { id: string }[]).find((r) => r.id === mesh.records.carriers.ofFace.get(f.id));

function field(n: number): { mesh: HalfEdgeMesh; history: MeshHistory } {
    const mesh = new HalfEdgeMesh();
    const history = new MeshHistory();
    history.execute(new SnapshotCommand(mesh, () => {
        for (let i = 0; i < n; i++) addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 2, 2, 1) });
    }, 'Field'));
    return { mesh, history };
}

const tops = (mesh: HalfEdgeMesh): Face[] => [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5));
const raise = (mesh: HalfEdgeMesh, f: Face, dz: number) => new SnapshotCommand(mesh, () => { for (const v of mesh.getFaceVertices(f)) v.position.z += dz; }, 'Raise');

describe('carriers cost what an edit touches', () => {
    beforeAll(async () => { await loadReplayStep(); });

    it('undo and redo keep the carriers a step did not change', () => {
        const { mesh, history } = field(20);
        const top = tops(mesh)[5];
        history.execute(raise(mesh, top, 0.5));
        const before = mesh.records.carriers;
        const moved = before.ofFace.get(top.id)!;
        history.undo();
        history.redo();
        const after = mesh.records.carriers;
        expect(after.carriers.size).toBe(before.carriers.size);
        let same = 0;
        for (const [id, c] of before.carriers) {
            if (id === moved) continue;
            expect(after.carriers.get(id), id).toBe(c);
            same++;
        }
        expect(same).toBe(before.carriers.size - 1);
        expect(after.carriers.get(moved)).toEqual(before.carriers.get(moved));
    });

    it('a one-face edit saves the carrier arrays as the last ones with only its records replaced', () => {
        const { mesh, history } = field(20);
        const top = tops(mesh)[5];
        history.execute(raise(mesh, top, 0.5));
        const was = carrierTableToJSON(mesh.records.carriers) as Record<string, unknown[]>;
        history.execute(raise(mesh, top, 0.25));
        const now = carrierTableToJSON(mesh.records.carriers) as Record<string, unknown[]>;
        const base = (a: unknown[]) => (a as { [k: symbol]: { changed: number[] } | undefined })[Symbol.for('commonplace.checkpoint.base')];
        expect(base(now.carriers)?.changed).toHaveLength(1);
        expect(now.carrierOfFace).toBe(was.carrierOfFace);
        const changed = now.carriers.filter((r, i) => r !== was.carriers[i]);
        expect(changed).toEqual([recordOfFace(mesh, top)]);
    });

    it('moving the root of a class off its plane leaves the rest of the class held by its next eldest', () => {
        const { mesh, history } = field(20);
        const t = () => mesh.records.carriers;
        const ids = tops(mesh).map((f) => t().ofFace.get(f.id)!);
        const root = t().plane(ids[0])!.alias!;
        expect(ids.every((id) => t().plane(id)!.alias === root)).toBe(true);
        const rootFace = tops(mesh).find((f) => t().ofFace.get(f.id) === root)!;
        history.execute(raise(mesh, rootFace, 0.5));
        const rest = ids.filter((id) => id !== root);
        const next = t().plane(rest[0])!.alias!;
        expect(next).not.toBe(root);
        expect(rest.every((id) => t().plane(id)!.alias === next)).toBe(true);
        expect(t().plane(root)!.alias).toBeUndefined();
        // Back on the plane, the eldest holds the class again.
        history.execute(raise(mesh, rootFace, -0.5));
        expect(ids.every((id) => t().plane(id)!.alias === root)).toBe(true);
    });
});
