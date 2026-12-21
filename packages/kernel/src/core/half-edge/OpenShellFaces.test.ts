/**
 * The faces of open shells, read off the journal-kept boundary faces
 * (`OpenShellFaces.ts`), are those a walk of every shell finds, through
 * edits that open and close a shell. Under vitest `openShellFaces` also
 * compares itself with that walk.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { loopEdges } from './FaceOutlineMeasure';
import { openShellFaces } from './OpenShellFaces';

/** The walk `CommitImprint.shellClosure` makes, per face. */
function closedByWalk(mesh: HalfEdgeMesh): (f: Face) => boolean {
    return (start) => {
        const seen = new Set<Face>([start]);
        const stack = [start];
        while (stack.length > 0) {
            for (const h of loopEdges(mesh, stack.pop()!)) {
                const o = h.twin?.face;
                if (!o) return false;
                if (!seen.has(o)) { seen.add(o); stack.push(o); }
            }
        }
        return true;
    };
}

describe('openShellFaces', () => {
    it('follows a shell opened by a delete', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const second = addCuboidShell(mesh, { min: new Vector3(3, 0, 0), max: new Vector3(4, 1, 1) });
        expect(openShellFaces(mesh, closedByWalk(mesh))).toEqual([]);
        mesh.deleteEntities(new Set([second[0].id]));
        const open = openShellFaces(mesh, closedByWalk(mesh));
        expect(open.map((f) => f.id)).toEqual(second.slice(1).map((f) => f.id));
        mesh.fromJSON(mesh.toJSON());
        expect(openShellFaces(mesh, closedByWalk(mesh))).toHaveLength(5);
    });
});
