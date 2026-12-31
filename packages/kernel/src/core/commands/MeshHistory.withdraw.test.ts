/**
 * `MeshHistory.withdraw`: a step taken back as though it had never run,
 * as a verb does when its imprint cannot land (`CommitImprintStep.ts`,
 * `imprintOrTakeBack`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { SnapshotCommand } from './MeshCommands';
import { MeshHistory } from './MeshHistory';

const boxAt = (mesh: HalfEdgeMesh, x: number, name: string) =>
    new SnapshotCommand(mesh, () => { addCuboidShell(mesh, { min: new Vector3(x, 0, 0), max: new Vector3(x + 1, 1, 1) }); }, name);

describe('MeshHistory.withdraw', () => {
    it('undoes the newest step and keeps it on neither stack', () => {
        const mesh = new HalfEdgeMesh();
        const history = new MeshHistory();
        history.execute(boxAt(mesh, 0, 'A'));
        const b = boxAt(mesh, 3, 'B');
        history.execute(b);
        expect(mesh.faces.size).toBe(12);
        expect(history.withdraw(b)).toBe(true);
        expect(mesh.faces.size).toBe(6);
        expect(history.recentSteps(5)).toEqual(['A']);
        expect(history.canRedo()).toBe(false);
    });

    it('changes nothing for a step that is not the newest', () => {
        const mesh = new HalfEdgeMesh();
        const history = new MeshHistory();
        const a = boxAt(mesh, 0, 'A');
        history.execute(a);
        history.execute(boxAt(mesh, 3, 'B'));
        expect(history.withdraw(a)).toBe(false);
        expect(mesh.faces.size).toBe(12);
        expect(history.undoCount()).toBe(2);
    });

    it('puts back the redo steps the withdrawn step cleared', () => {
        const mesh = new HalfEdgeMesh();
        const history = new MeshHistory();
        history.execute(boxAt(mesh, 0, 'A'));
        history.undo();
        const b = boxAt(mesh, 3, 'B');
        history.execute(b);
        expect(history.canRedo()).toBe(false);
        history.withdraw(b);
        expect(mesh.faces.size).toBe(0);
        expect(history.redo()).toBe(true);
        expect(history.recentSteps(5)).toEqual(['A']);
        expect(mesh.faces.size).toBe(6);
    });

    it('takes back a step folded from two, both parts', () => {
        const mesh = new HalfEdgeMesh();
        const history = new MeshHistory();
        history.execute(boxAt(mesh, 0, 'A'));
        history.execute(boxAt(mesh, 3, 'A (imprint)'));
        const merged = history.groupTop(2, 'A');
        expect(merged).not.toBeNull();
        expect(history.withdraw(merged!)).toBe(true);
        expect(mesh.faces.size).toBe(0);
        expect(history.undoCount()).toBe(0);
    });
});
