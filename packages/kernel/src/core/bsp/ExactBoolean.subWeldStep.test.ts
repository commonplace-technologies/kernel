/**
 * https://github.com/commonplace-technologies/kernel/issues/1145:
 * an L-shaped block whose top was turned about the
 * inner corner's edge by π − 2e-6 (the hinge turn's old stopping angle)
 * lands 2e-6 over the plane of its foot. Its wall at x = 3 has a step 2e-6
 * high, beside a sliver triangle and a flat ruled strip: features finer
 * than the 3e-6 weld a Boolean with a unit box runs at.
 *
 * - A box across the step (its side y = 1.5 over the strip): the side's
 *   cut across the sliver triangle was a stub the imprint contracted, and
 *   the stub was the rail of a piece of the strip, so the strip was left
 *   naming an edge no longer in the mesh (`imprint:invalid`). Between two
 *   straight rails in one plane the strip is that plane, and is tagged so.
 * - A box over the whole step: the imprint put both ends of each 2e-6
 *   edge on one vertex of the box (`sew:open-boundary`); the edges under
 *   the weld are contracted and the Boolean asked again (`SubWeldEdges.ts`).
 *
 * Volumes are held to the closed form of the turn at exactly π (3 + π/2
 * less what the box takes, integrated by hand below), within the volume
 * the 2e-6 wedge can add: 2e-6 over the unit area the box covers.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Box3, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { turnSolidFaceOnEdge } from '../half-edge/HingeTurn';
import { loadRailSweep, railSweepOrNull } from '../scene/railSweepLoader';
import { meshDifference, meshIntersection, meshUnion, type BooleanResult } from './MeshBoolean';

beforeAll(async () => { await loadRailSweep(); }, 120_000);

/** The L block with its top turned about (2, 1, 1)–(2, 2, 1) by π − `gap`. */
function turnedL(gap: number): HalfEdgeMesh {
    const L = [[1, 0], [3, 0], [3, 1], [2, 1], [2, 2], [1, 2]];
    const a = new Vector3(2, 1, 1), b = new Vector3(2, 2, 1);
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
    turnSolidFaceOnEdge(mesh, top, { vertex: { position: b }, twin: { vertex: { position: a } } }, { origin: a, direction: b.clone().sub(a) }, Math.PI - gap, 8, () => railSweepOrNull() ?? 'loading' as const);
    return mesh;
}

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, new Box3(new Vector3(...min), new Vector3(...max)));
    return m;
}

/** ∫ √(1 − u²) du. */
const F = (u: number) => (u * Math.sqrt(Math.max(1 - u * u, 0)) + Math.asin(u)) / 2;
/** The turned L at exactly π: the L prism, less the half disc the foot sweeps below z = 1, with the half cylinder of the top above it. */
const L_VOLUME = 3 + Math.PI / 2;

function volumeOf(r: BooleanResult): number {
    if (!r.ok) throw new Error(`refused: ${r.reason}: ${r.detail}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeSignedVolume(r.mesh);
}

describe('a Boolean on a solid with a step 2e-6 high (#1145)', () => {
    it('a box across the step, beside the strip: union, difference and intersection build, to the closed form', () => {
        // The box (2.5, 0.5, 0.5)–(3.5, 1.5, 1.5) takes, over x in [2.5, 3]: from the foot (y in [0.5, 1]) the
        // part above z = 0.5 under the foot's groove, and from the half cylinder (y in [0.5, 1.5]) the part under z = 1.5.
        const s = Math.sqrt(3) / 2, rim = F(1) - F(s);
        const taken = (0.5 * (s - 0.5) + rim) + 0.5 * (0.5 * (1 - s) - rim);
        const b = () => box([2.5, 0.5, 0.5], [3.5, 1.5, 1.5]);
        const union = meshUnion(turnedL(2e-6), b(), { exactFirst: true });
        expect(union.ok && union.engine?.used).toBe('exact');
        expect(Math.abs(volumeOf(union) - (L_VOLUME + 1 - taken))).toBeLessThan(2e-6);
        expect(Math.abs(volumeOf(meshDifference(turnedL(2e-6), b(), { exactFirst: true })) - (L_VOLUME - taken))).toBeLessThan(2e-6);
        expect(Math.abs(volumeOf(meshIntersection(turnedL(2e-6), b(), { exactFirst: true })) - taken)).toBeLessThan(2e-6);
    }, 120_000);

    it('a box over the whole step: exact, to the closed form', () => {
        // The box (2.9, −0.5, 0.9)–(3.5, 2.5, 1.5) takes, over x in [2.9, 3]: the foot's corner above z = 0.9
        // (y in [0, 1]) and the half cylinder's edge (y in [0, 2]).
        const r = Math.sqrt(0.99);
        const taken = (0.1 * (1 - r) - (F(1) - F(r))) + 2 * (F(1) - F(0.9));
        const b = () => box([2.9, -0.5, 0.9], [3.5, 2.5, 1.5]);
        for (const [op, want] of [[meshUnion, L_VOLUME + 0.6 * 3 * 0.6 - taken], [meshDifference, L_VOLUME - taken], [meshIntersection, taken]] as const) {
            const res = op(turnedL(2e-6), b(), { exactFirst: true });
            expect(res.ok && res.engine?.used).toBe('exact');
            expect(Math.abs(volumeOf(res) - want)).toBeLessThan(2e-6);
        }
    }, 120_000);
});
