/**
 * `ForeignLoopMembers.ts`: the faces whose loop holds another face's
 * half-edge, kept from the change journal. Two contracts: after any edit
 * the kept answer is the whole-mesh scan's, and a read after an edit walks
 * the faces the edit touched, not every face (counts, not wall-clock, as
 * the other count gates).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import {
    facesWithForeignLoopMember,
    facesWithForeignLoopMemberScan,
    foreignLoopWalkCount,
} from './ForeignLoopMembers';

/** `n` unit cuboids in a row, a little apart: closed shells, six faces each. */
function row(n: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) addCuboidShell(mesh, { min: new Vector3(i * 2, 0, 0), max: new Vector3(i * 2 + 1, 1, 1) });
    return mesh;
}

const sorted = (ids: Iterable<string>): string[] => [...ids].sort();

describe('faces with a foreign loop member, kept from the journal', () => {
    it('answers as the whole-mesh scan does, before and after edits that make and clear a foreign member', () => {
        const mesh = row(4);
        expect(sorted(facesWithForeignLoopMember(mesh))).toEqual([]);

        // A face's loop made to hold a half-edge of another face, as a broken
        // cutter left it: the loop's half-edge relabeled to another face.
        const [a, b] = [...mesh.faces.values()];
        const h = a.outerLoop!.next!;
        h.face = b;
        expect(sorted(facesWithForeignLoopMember(mesh))).toEqual(sorted(facesWithForeignLoopMemberScan(mesh)));
        expect(facesWithForeignLoopMember(mesh).has(a.id)).toBe(true);

        h.face = a;
        expect(sorted(facesWithForeignLoopMember(mesh))).toEqual([]);

        // A face split in two, and a shell added: the new faces are read.
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
        const [p, , q] = mesh.getFaceVertices(top);
        mesh.splitFace(top, p, q);
        addCuboidShell(mesh, { min: new Vector3(0, 3, 0), max: new Vector3(1, 4, 1) });
        expect(sorted(facesWithForeignLoopMember(mesh))).toEqual(sorted(facesWithForeignLoopMemberScan(mesh)));

        // A half-edge moved into another face's loop by its `next`.
        const [c, d] = [...mesh.faces.values()].slice(-2);
        const hc = c.outerLoop!;
        const keep = hc.next;
        hc.next = d.outerLoop;
        expect(sorted(facesWithForeignLoopMember(mesh))).toEqual(sorted(facesWithForeignLoopMemberScan(mesh)));
        expect(facesWithForeignLoopMember(mesh).has(c.id)).toBe(true);
        hc.next = keep;
        expect(sorted(facesWithForeignLoopMember(mesh))).toEqual(sorted(facesWithForeignLoopMemberScan(mesh)));
    });

    it('a read after an edit walks the faces the edit touched, not every face', () => {
        const mesh = row(200);
        facesWithForeignLoopMember(mesh);
        const first = foreignLoopWalkCount(mesh);
        expect(first).toBe(mesh.faces.size);

        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
        const [p, , q] = mesh.getFaceVertices(top);
        mesh.splitFace(top, p, q);
        expect(facesWithForeignLoopMember(mesh).size).toBe(0);
        const walked = foreignLoopWalkCount(mesh) - first;
        expect(walked).toBeGreaterThan(0);
        expect(walked).toBeLessThanOrEqual(8);

        // Nothing written: nothing walked.
        facesWithForeignLoopMember(mesh);
        expect(foreignLoopWalkCount(mesh) - first).toBe(walked);
    });
});
