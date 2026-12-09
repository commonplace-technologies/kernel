/**
 * The join pass's candidates for a face's copy (`copyCandidates`): read
 * from an index made once, not by scanning every face for each face it
 * joins (ABC 00067941, 83k faces).
 */
import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { copyCandidates, shellLabels } from './CommitImprintMemo';

describe('copyCandidates', () => {
    it('finds the faces at the same corners, in mesh order, and nothing far off', () => {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < 50; i++) addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 1, 1, 1) });
        // A second box exactly on the 20th: each of its faces has a copy.
        addCuboidShell(mesh, { min: new Vector3(60, 0, 0), max: new Vector3(61, 1, 1) });
        const faces = [...mesh.faces.values()];
        const lookup = copyCandidates(mesh, 1e-6);
        const copy = faces[faces.length - 1];
        const found = lookup(mesh.getFaceHalfEdges(copy, 'outer'));
        // The face itself and the 20th box's face at the same corners, in that order.
        expect(found).toContain(copy);
        expect(found.length).toBe(2);
        expect(faces.indexOf(found[0])).toBeLessThan(faces.indexOf(found[1]));
        const far = lookup(mesh.getFaceHalfEdges(faces[0], 'outer'));
        expect(far).toEqual([faces[0]]);
    });

    it('leaves out a face removed after the index was made', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const [f] = mesh.faces.values();
        const loop = mesh.getFaceHalfEdges(f, 'outer');
        const lookup = copyCandidates(mesh, 1e-6);
        mesh.deleteEntities(new Set([f.id]));
        expect(lookup(loop)).toEqual([]);
    });
});

describe('shellLabels', () => {
    it('reads two boxes as two shells, each read once however often it is asked', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const a = [...mesh.faces.values()];
        addCuboidShell(mesh, { min: new Vector3(3, 0, 0), max: new Vector3(4, 1, 1) });
        const b = [...mesh.faces.values()].filter((f) => !a.includes(f));
        const shells = shellLabels(mesh);
        const reads = vi.spyOn(mesh, 'getConnectedComponent');
        for (const x of a) for (const y of b) expect(shells.sameShell(x, y)).toBe(false);
        for (const x of a) for (const y of a) expect(shells.sameShell(x, y)).toBe(true);
        expect(reads).toHaveBeenCalledTimes(2);
    });

    it('a face removed from a shell leaves the rest one shell (the labels need no reset)', () => {
        // What the join pass relies on: the faces round a removed face stay
        // joined at its corners.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const [p, ...rest] = [...mesh.faces.values()];
        mesh.deleteEntities(new Set([p.id]));
        const fresh = mesh.getConnectedComponent(rest[0].id);
        expect(rest.every((f) => fresh.has(f.id))).toBe(true);
    });
});
