/**
 * Copyright 2026 Commonplace Technologies, LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { findSolidShells } from '../half-edge/DisjointShells';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { sketchDrawSegment } from './ArrangementFaceSync';

/**
 * The last side of a leaning or pointed solid drawn line by line is a
 * provisional lid (`Face.lid`). A sheet drawn on an edge or a corner of the
 * finished solid used to take it out: the side was gone and the solid open.
 * It stays now, and goes only when a solid closes round it.
 */
type P = [number, number, number];
const draw = (mesh: HalfEdgeMesh, ...lines: P[][]): void => {
    const at = (p: P) => resolveDrawVertex(mesh, new Vector3(...p));
    for (const line of lines) {
        for (let i = 1; i < line.length; i++) {
            const a = at(line[i - 1]), b = at(line[i]);
            if (a !== b && !mesh.findHalfEdge(a, b)) sketchDrawSegment(mesh, a, b);
        }
    }
};
const solids = (mesh: HalfEdgeMesh): number[] => findSolidShells(mesh).solids.map((s) => s.size);

const TOP: P = [2, 2, 3];
const PYRAMID: P[][] = [
    [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0], [0, 0, 0]],
    [[4, 0, 0], TOP, [4, 4, 0]], [TOP, [0, 4, 0]], [TOP, [0, 0, 0]],
];
const PRISM: P[][] = [
    [[2, 2, 0], [6, 2, 0], [5, 2, -2], [2, 2, 0]], [[5, 2, -2], [5, 5, -2], [6, 5, 0], [6, 2, 0]],
    [[2, 2, 0], [2, 5, 0], [5, 5, -2], [5, 2, -2]], [[6, 2, 0], [6, 5, 0], [2, 5, 0], [2, 2, 0]],
];

describe('a sheet drawn on a finished solid', () => {
    beforeAll(async () => { await loadKernel(); });

    it.each<[string, P[][], P[], number]>([
        ['a pyramid, on its front edge', PYRAMID, [[0, 0, 0], [0, -2, 1.2], [4, -2, 1.2], [4, 0, 0]], 5],
        ['a prism, on an edge of its top', PRISM, [[2, 2, 0], [3, 2.5, -0.3], [5, 2.5, -0.3], [6, 2, 0]], 5],
    ])('%s: every side stays, and it is still a solid', (_what, solid, sheet, sides) => {
        const mesh = new HalfEdgeMesh();
        draw(mesh, ...solid);
        expect(solids(mesh)).toEqual([sides]);
        const before = [...mesh.faces.keys()];
        expect([...mesh.faces.values()].some((f) => f.lid)).toBe(true);
        draw(mesh, sheet);
        expect(before.filter((id) => !mesh.faces.has(id))).toEqual([]);
        expect(mesh.faces.size).toBe(sides + 1);
        expect(solids(mesh)).toEqual([sides]);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
