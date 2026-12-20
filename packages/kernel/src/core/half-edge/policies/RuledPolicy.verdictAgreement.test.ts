/**
 * The ruled-face edit guard reads the same
 * twisted-or-not verdict as Buildability and the flat pattern.
 *
 * The guard's torsal screen was `RULED_TORSAL_SINE` (1e-6) while the
 * development's is 1e-9, so a Move that twisted a cylinder wall by a
 * sine between the two went through without asking, and the wall then
 * read "twisted-ruled" and unrolled as strips.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../../math/linear';
import type { HalfEdgeMesh, Vertex } from '../HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from '../HalfEdgeMesh';
import { readRuledDevelopability } from '../RuledDevelopability';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { predictVertexTranslate } from '../../verbs/predictVertexTranslate';
import { isDevelopable } from '../../analysis/Developability';
import { FRAMES, curvedWalls, round } from '../PlaneResolve.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const F = FRAMES[0];

function rimAt(mesh: HalfEdgeMesh, z: number): Vertex[] {
    return [...mesh.vertices.values()].filter((v) => Math.abs(v.position.z - z) < 1e-9);
}

describe('the edit guard and Developability give one verdict', () => {
    it.each([1e-9, 1e-8, 1e-7, 1e-6, 1e-5, 1e-3, 0.1])('a cylinder rim corner pulled out by %s', (d) => {
        const mesh = round(F, false);
        const corner = rimAt(mesh, 1)[0];
        const after = predictVertexTranslate(mesh, new Set([corner.id]), new Vector3(d, 0.7 * d, 0))!;
        for (const wall of curvedWalls(after)) {
            const reading = readRuledDevelopability(after, wall)!;
            expect({ d, guard: reading.developable }).toEqual({ d, guard: isDevelopable(wall) });
        }
    });

    it('a lifted quad reads the same in both', () => {
        for (const h of [1e-8, 1e-7, 1e-6, 2e-6, 3e-6, 1e-5, 1e-3]) {
            const mesh = new Mesh();
            const pts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, h), new Vector3(0, 1, 0)];
            const vs = pts.map((p) => mesh.addVertex(p));
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
            const face = [...mesh.faces.values()].at(-1)!;
            expect({ h, guard: readRuledDevelopability(mesh, face)!.developable }).toEqual({ h, guard: isDevelopable(face) });
        }
    });
});
