/**
 * A presence mark answers what a copy of the ids taken before the edit
 * would (`PresenceMark.ts`), without copying them.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { addedSince, markPresence } from './PresenceMark';
import { JournalMap } from './KernelJournal';

function box(mesh: HalfEdgeMesh, x: number): void {
    addCuboidShell(mesh, { min: new Vector3(x, 0, 0), max: new Vector3(x + 1, 1, 1) });
}

describe('a presence mark', () => {
    it('answers as the copied ids would, for faces kept, added and removed', () => {
        const mesh = new HalfEdgeMesh();
        box(mesh, 0);
        expect(mesh.faces).toBeInstanceOf(JournalMap);
        const copy = new Set(mesh.faces.keys());
        const mark = markPresence(mesh, 'faces');
        box(mesh, 3);
        const doomed = [...mesh.faces.values()][1];
        mesh.deleteEntities(new Set([doomed.id]));
        for (const id of mesh.faces.keys()) expect(mark.has(id)).toBe(copy.has(id));
        expect(addedSince(mesh, 'faces', mark).map((f) => f.id)).toEqual([...mesh.faces.keys()].filter((id) => !copy.has(id)));
        expect(addedSince(mesh, 'faces', mark)).toHaveLength(6);
        mark.release();
    });

    it('counts an id removed and entered again as there before', () => {
        const mesh = new HalfEdgeMesh();
        box(mesh, 0);
        const face = [...mesh.faces.values()][2];
        const mark = markPresence(mesh, 'faces');
        mesh.faces.delete(face.id);
        mesh.faces.set(face.id, face);
        expect(mark.has(face.id)).toBe(true);
        expect(addedSince(mesh, 'faces', mark)).toEqual([]);
        mark.release();
        // Released: the map stops recording what it removes.
        expect((mesh.faces as JournalMap<never>).graves).toBeNull();
    });

    it('keeps recording removals while another mark is open', () => {
        const mesh = new HalfEdgeMesh();
        box(mesh, 0);
        const a = markPresence(mesh, 'halfEdges');
        const b = markPresence(mesh, 'halfEdges');
        a.release();
        a.release();
        expect((mesh.halfEdges as JournalMap<never>).graves).not.toBeNull();
        b.release();
        expect((mesh.halfEdges as JournalMap<never>).graves).toBeNull();
    });

    it('answers across a reload as a copy of the ids would', () => {
        const mesh = new HalfEdgeMesh();
        box(mesh, 0);
        const json = mesh.toJSON();
        const was = [...mesh.faces.keys()];
        const mark = markPresence(mesh, 'faces');
        box(mesh, 5);
        const made = [...mesh.faces.keys()].filter((id) => !was.includes(id));
        mesh.fromJSON(json);
        for (const id of was) expect(mark.has(id)).toBe(true);
        expect(mark.removed()).toEqual([]);
        mesh.fromJSON({ vertices: [], halfEdges: [], faces: [] });
        expect(mark.removed()).toEqual(was);
        expect(made.some((id) => mark.has(id))).toBe(false);
        mark.release();
    });
});
