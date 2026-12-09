/**
 * A part copied from its own records equals the clone of the whole mesh
 * with the rest deleted (`PartCopy.ts`; under vitest `copyPart` also
 * compares the two itself), and declines what it cannot copy that way.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { copyPart, copyPartOrClone } from './PartCopy';

function closure(mesh: HalfEdgeMesh, faces: readonly Face[]): Set<string> {
    const keep = new Set<string>();
    for (const f of faces) {
        keep.add(f.id);
        for (const h of mesh.getFaceHalfEdges(f)) {
            keep.add(h.id);
            keep.add(h.vertex.id);
            if (h.twin) { keep.add(h.twin.id); keep.add(h.twin.vertex.id); }
        }
    }
    return keep;
}

function cloneAndDelete(mesh: HalfEdgeMesh, keep: ReadonlySet<string>): HalfEdgeMesh {
    const copy = mesh.clone();
    const outside = new Set<string>();
    for (const map of [copy.faces, copy.halfEdges, copy.vertices]) for (const id of map.keys()) if (!keep.has(id)) outside.add(id);
    copy.deleteEntities(outside);
    return copy;
}

describe('copyPart', () => {
    it('copies one loose shell of several as the clone with the rest deleted would hold it', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const second = addCuboidShell(mesh, { min: new Vector3(3, 0, 0), max: new Vector3(4, 2, 1) });
        addCuboidShell(mesh, { min: new Vector3(6, 0, 0), max: new Vector3(7, 1, 3) });
        const keep = closure(mesh, second);
        const before = mesh.toJSON();
        const copy = copyPart(mesh, keep);
        expect(copy).not.toBeNull();
        expect(copy!.toJSON()).toEqual(cloneAndDelete(mesh, keep).toJSON());
        expect(copy!.faces.size).toBe(6);
        expect(mesh.toJSON()).toEqual(before);
    });

    it('declines part of a shell, whose edges refer to faces left out, and the fallback clones', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const keep = closure(mesh, faces.slice(0, 2));
        expect(copyPart(mesh, keep)).toBeNull();
        expect(copyPartOrClone(mesh, keep).toJSON()).toEqual(cloneAndDelete(mesh, keep).toJSON());
    });
});
