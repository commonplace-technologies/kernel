/**
 * Validator rule 44 (`ShellOverlap.ts`): closed shells one step made
 * whose insides overlap are found; shells that touch, or stand apart,
 * are not.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { madeShellsOverlap, overlappingShellPair } from './ShellOverlap';
import { FRAMES, type Frame } from './PlaneResolve.testutil';

type V = [number, number, number];

/** Two boxes, each from its `min` to its `max`, in frame `f` (the boxes' corners moved by it). */
function twoBoxes(f: Frame, a: [V, V], b: [V, V]): { mesh: HalfEdgeMesh; made: Set<string> } {
    const mesh = new HalfEdgeMesh();
    for (const [min, max] of [a, b]) addCuboidShell(mesh, { min: new Vector3(...min), max: new Vector3(...max) });
    for (const v of mesh.vertices.values()) v.position.applyMatrix4(f.m);
    return { mesh, made: new Set(mesh.faces.keys()) };
}

const shellsOf = (mesh: HalfEdgeMesh) => {
    const faces = [...mesh.faces.values()];
    return [faces.slice(0, 6), faces.slice(6)];
};

describe.each(FRAMES)('rule 44: two closed shells one step made — $name', (f: Frame) => {
    it('overlapping: found, one error naming a face of each', () => {
        const { mesh, made } = twoBoxes(f, [[0, 0, 0], [2, 2, 2]], [[1, 1, 1], [3, 3, 3]]);
        expect(overlappingShellPair(mesh, shellsOf(mesh))).toEqual([0, 1]);
        const errors = madeShellsOverlap(mesh, made);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatch(/rule 44/);
    });
    it('one inside the other: found', () => {
        const { mesh, made } = twoBoxes(f, [[0, 0, 0], [4, 4, 4]], [[1, 1, 1], [2, 2, 2]]);
        expect(madeShellsOverlap(mesh, made)).toHaveLength(1);
    });
    it('face to face, or edge to edge: not an overlap', () => {
        for (const b of [[[1, 0, 0], [2, 1, 1]], [[1, 1, 0], [2, 2, 1]]] as [V, V][]) {
            const { mesh, made } = twoBoxes(f, [[0, 0, 0], [1, 1, 1]], b);
            expect(madeShellsOverlap(mesh, made)).toEqual([]);
        }
    });
    it('apart: not an overlap', () => {
        const { mesh, made } = twoBoxes(f, [[0, 0, 0], [1, 1, 1]], [[3, 0, 0], [4, 1, 1]]);
        expect(madeShellsOverlap(mesh, made)).toEqual([]);
    });
    it('a shell the step did not make is not compared: solids placed into one another stay composited', () => {
        const { mesh } = twoBoxes(f, [[0, 0, 0], [2, 2, 2]], [[1, 1, 1], [3, 3, 3]]);
        const [, second] = shellsOf(mesh);
        expect(madeShellsOverlap(mesh, new Set(second.map((x) => x.id)))).toEqual([]);
    });
});
