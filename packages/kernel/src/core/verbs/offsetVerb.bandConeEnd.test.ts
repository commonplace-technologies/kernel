/**
 * A round hole's or rod's wall pushed past the cone at its end (a
 * countersink, a chamfer): the face at the end holds its surface, so the
 * wall runs over the cone and off it (`endedSweep`). Volumes against closed
 * forms: every shape is a stack of cylinders and cone frustums.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, offset } from '../../kernel/index';
import { exactBoolean } from '../bsp/ExactBoolean';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); }, 60_000);

/** A cone frustum (or, with one radius, a cylinder) from `z` up `h`. */
const frustum = (z: number, r0: number, r1: number, h: number): HalfEdgeMesh => buildMonogonSolid({ center: new Vector3(0, 0, z), radius: r0, height: h, scale: r1 / r0 }).mesh;
const frustumVolume = (r0: number, r1: number, h: number): number => Math.PI * h * (r0 * r0 + r0 * r1 + r1 * r1) / 3;
function combined(a: HalfEdgeMesh, b: HalfEdgeMesh, op: 'union' | 'difference'): HalfEdgeMesh {
    const r = exactBoolean(a, b, op);
    if (r.kind !== 'exact') throw new Error(r.reason);
    return r.mesh;
}
/** The band of radius `r` closed round the axis. */
const wallOf = (mesh: HalfEdgeMesh, r: number): Face => [...mesh.faces.values()].find((f) => {
    const arcs = mesh.getFaceHalfEdges(f, 'outer').flatMap((h) => (h.curve.type === 'arc' ? [h.curve] : []));
    return arcs.length === 2 && arcs.every((c) => Math.abs(c.radius - r) < 1e-9);
})!;

/** The volume after the push, or the code and stops it is refused with, the mesh unchanged. */
async function pushed(mesh: HalfEdgeMesh, r: number, distance: number): Promise<number | [string, readonly number[] | undefined]> {
    const before = computeMassProperties(mesh).volume;
    const done = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wallOf(mesh, r).id], distance });
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    if (done.ok) return mesh.faces.size === 0 ? 0 : computeMassProperties(mesh).volume;
    expect(computeMassProperties(mesh).volume).toBe(before);
    return [done.error.code, done.error.stops];
}

describe('a countersunk hole', () => {
    /** A plate 10 x 10 x 2 with a hole of radius 1, opening from z = 1.5 to radius 1.5 at its top: r = z - 0.5 on the countersink. */
    const plate = (): HalfEdgeMesh => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-5, -5, 0), max: new Vector3(5, 5, 2) });
        return combined(combined(mesh, frustum(0, 1, 1, 1.5), 'difference'), frustum(1.5, 1, 1.5, 0.5), 'difference');
    };
    const left = (r: number): number => 200 - (r >= 1.5 ? 2 * Math.PI * r * r : Math.PI * r * r * (r + 0.5) + frustumVolume(r, 1.5, 1.5 - r));

    it.each([
        ['within the countersink', -0.3], ['to its rim', -0.5], ['past it: the countersink is gone', -0.8], ['far past it', -2],
        ['narrower: the countersink goes on down', 0.3], ['to its axis: the countersink goes on to a point', 1],
    ])('%s', async (_, d) => {
        expect(await pushed(plate(), 1, d)).toBeCloseTo(left(1 - d), 6);
    });

    it('past its axis is refused, its radius the stop', async () => {
        const [code, stops] = await pushed(plate(), 1, 1.4) as [string, number[]];
        expect(code).toBe('too-far');
        expect(stops).toHaveLength(1);
        expect(stops[0]).toBeCloseTo(1, 9);
    });
});

describe('a rod with a chamfer round its end (ABC 00068576)', () => {
    /** Radius 2 up to z = 3, then in to radius 1.5 at z = 3.5: r = 5 - z on the chamfer. */
    const rod = (): HalfEdgeMesh => combined(frustum(0, 2, 2, 3), frustum(3, 2, 1.5, 0.5), 'union');
    const volume = (r: number): number => (r <= 1.5 ? 3.5 * Math.PI * r * r : Math.PI * r * r * (5 - r) + frustumVolume(r, 1.5, r - 1.5));

    it.each([
        ['within the chamfer', -0.3], ['to its end', -0.5], ['past it: the end is square', -0.8], ['to its axis: the rod is gone, the chamfer with it', -2],
        ['thicker: the chamfer goes on down', 2.9], ['until the chamfer meets the other end', 3],
    ])('%s', async (_, d) => {
        expect(await pushed(rod(), 2, d)).toBeCloseTo(volume(2 + d), 6);
    });

    it('past where the chamfer meets the other end is refused, that distance the stop', async () => {
        const [code, stops] = await pushed(rod(), 2, 3.5) as [string, number[]];
        expect(code).toBe('too-far');
        expect(stops).toHaveLength(1);
        expect(stops[0]).toBeCloseTo(3, 9);
    });

    it('a cone at both ends, past both', async () => {
        const both = combined(rod(), frustum(-0.5, 1.2, 2, 0.5), 'union');
        expect(await pushed(both, 2, -1)).toBeCloseTo(4 * Math.PI, 6);
    });
});

describe('a drilled hole, its end a cone to a point (ABC 00066202)', () => {
    /** A block 10 x 10 x 6, the hole's axis 3.5 along x, drilled 1 round to z = 3 and to a point at z = 2: r = z - 2 on the point. */
    const block = (): HalfEdgeMesh => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-8.5, -5, 0), max: new Vector3(1.5, 5, 6) });
        const point = new HalfEdgeMesh(); // a cone drawn to its point closes its base itself
        point.extrudeFace(point.makeCircleEdge(new Vector3(0, 0, 3), 1, new Vector3(0, 0, -1), new Vector3(1, 0, 0)).face, 1, {}, 0);
        return combined(combined(mesh, frustum(3, 1, 1, 3), 'difference'), point, 'difference');
    };
    const hole = (r: number): number => frustumVolume(0, r, r) + Math.PI * r * r * (4 - r);

    it.each([['wider', -0.4], ['narrower', 0.5], ['to its axis', 1]])('%s, inside the block', async (_, d) => {
        expect(await pushed(block(), 1, d)).toBeCloseTo(600 - hole(1 - d), 6);
    });

    it('wider than the block\'s side is near: out through it, the point as deep as it was', async () => {
        // What lies past x = 1.5 of the hole 2 round is out in the air already: the segment of each disc, summed up the hole.
        const [r, steps] = [2, 20_000];
        let past = 0;
        for (let i = 0; i < steps; i++) {
            const at = Math.min(r, ((i + 0.5) * 4) / steps);
            if (at > 1.5) past += (at * at * Math.acos(1.5 / at) - 1.5 * Math.sqrt(at * at - 2.25)) * (4 / steps);
        }
        expect(await pushed(block(), 1, -1)).toBeCloseTo(600 - (hole(r) - past), 5);
    });
});
