/**
 * The holed-host frame reads its hulls by the band, not by a grid.
 *
 * `convexHull` merged hull points by rounding them to the band's grid,
 * and `hostFragmentsConformalWithHole` matched corners the same way. Two
 * copies of one corner a rounding apart, either side of a grid line, were
 * then two corners: the host's hull came out a pentagon, the frame was
 * not built, and the host fell to the per-fragment clip that strands it
 * without its hole. Copies within the coordinates' rounding are one point,
 * wherever the grid lines fall; distinct points nearer than the band stay
 * (DeepCAD 0009-00097593, 0078-00782084 carry such sub-band edges).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { buildBspTree, type BspNode, type BspPolygon } from './BspTree';
import { resolveCoplanarOnFragments, type SidedOnVerdict } from './CoplanarResolve';
import { booleanChord } from './BooleanScale';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { tessellateMeshForBsp } from './TessellationGateway';
import '../half-edge/CurvedSurfaceBuilders';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

function farTree(): BspNode {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: v(10, 10, 10), max: v(11, 11, 11) });
    return buildBspTree(tessellateMeshForBsp(mesh, 'X'))!;
}

const tri = (a: Vector3, b: Vector3, c: Vector3, n: Vector3, faceId: string, meshId: string): BspPolygon =>
    ({ vertices: [a, b, c], normal: n, sourceFace: { meshId, faceId, sourceKind: 'planar' } });

describe('holed host: hull corners by the band', () => {
    for (const shift of [0, 1]) {
        it(shift ? 'a host corner given twice, a hair apart across a grid line, is one corner' : 'the plain host', () => {
            const band = booleanChord();
            const x = 0.5 * band; // a grid line of the old rounding
            const hair = 4 * Number.EPSILON * shift; // copies a few units in the last place apart
            const c0a = v(x - hair, x + hair, 1), c0b = v(x + hair, x - hair, 1);
            const up = v(0, 0, 1), down = v(0, 0, -1);
            const host = [
                tri(c0a, v(4, 0, 1), v(4, 4, 1), up, 'A-top', 'A'),
                tri(c0b, v(4, 4, 1), v(0, 4, 1), up, 'A-top', 'A'),
            ];
            const hole = [
                tri(v(1, 1, 1), v(3, 3, 1), v(3, 1, 1), down, 'B-bot', 'B'),
                tri(v(1, 1, 1), v(1, 3, 1), v(3, 3, 1), down, 'B-bot', 'B'),
            ];
            const on: SidedOnVerdict[] = [
                ...host.map((polygon) => ({ side: 'A' as const, verdict: { kind: 'on' as const, polygon, onFront: false } })),
                ...hole.map((polygon) => ({ side: 'B' as const, verdict: { kind: 'on' as const, polygon, onFront: true } })),
            ];
            const tree = farTree();
            const kept = resolveCoplanarOnFragments(on, tree, tree, 'union');
            // The windowpane frame: four trapezoids of the host, none from the hole.
            expect(kept.map((p) => `${p.sourceFace?.faceId}/${p.vertices.length}`)).toEqual(Array(4).fill('A-top/4'));
        });
    }
});
