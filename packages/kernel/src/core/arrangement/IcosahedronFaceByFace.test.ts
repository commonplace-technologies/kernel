/**
 * Copyright 2026 Commonplace Technologies, LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { Vector3 } from '../math/linear';
import { sketchDrawSegment } from './ArrangementFaceSync';

/**
 * An icosahedron drawn face by face, one segment at a time.
 * The ninth triangle closes a section through the solid round one corner,
 * which makes that corner a solid's for a while: the tenth triangle, which
 * meets it there, stays lines. When the section goes, that triangle gets
 * its face, and the solid ends with all twenty.
 */
describe('an icosahedron drawn face by face', () => {
    beforeAll(async () => {
        await loadKernel();
        await loadCurveIntersectionSolver();
    });

    const p = 0.8090169943749475, h = 0.5;
    type P = [number, number, number];
    const triangles: [P, P, P][] = [
        [[0, -h, p], [-p, 0, h], [-h, -p, 0]],
        [[p, 0, h], [h, p, 0], [p, 0, -h]],
        [[h, -p, 0], [-h, -p, 0], [0, -h, -p]],
        [[h, -p, 0], [p, 0, -h], [0, -h, -p]],
        [[0, -h, -p], [p, 0, -h], [0, h, -p]],
        [[0, -h, p], [0, h, p], [-p, 0, h]],
        [[h, p, 0], [p, 0, -h], [0, h, -p]],
        [[0, h, p], [p, 0, h], [h, p, 0]],
        [[h, -p, 0], [p, 0, h], [0, -h, p]],
        [[-p, 0, -h], [-h, p, 0], [0, h, -p]],
        [[-h, -p, 0], [h, -p, 0], [0, -h, p]],
        [[h, p, 0], [-h, p, 0], [0, h, p]],
        [[0, h, p], [0, -h, p], [p, 0, h]],
        [[h, -p, 0], [p, 0, h], [p, 0, -h]],
        [[-p, 0, -h], [-h, p, 0], [-p, 0, h]],
        [[h, p, 0], [0, h, -p], [-h, p, 0]],
        [[-p, 0, -h], [-h, -p, 0], [0, -h, -p]],
        [[-h, p, 0], [-p, 0, h], [0, h, p]],
        [[0, -h, -p], [0, h, -p], [-p, 0, -h]],
        [[-p, 0, -h], [-h, -p, 0], [-p, 0, h]],
    ];

    it('ends with twenty faces', () => {
        const mesh = new HalfEdgeMesh();
        const at = (q: P) => resolveDrawVertex(mesh, new Vector3(...q));
        for (const t of triangles) {
            for (let i = 0; i < 3; i++) {
                const a = at(t[i]), b = at(t[(i + 1) % 3]);
                if (a !== b && !mesh.findHalfEdge(a, b)) sketchDrawSegment(mesh, a, b);
            }
        }
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(20);
    });
});
