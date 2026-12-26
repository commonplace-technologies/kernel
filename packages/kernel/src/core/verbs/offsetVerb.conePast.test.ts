/**
 * A countersink, or the chamfer round a rod's end, pushed past where the
 * faces at its ends run out: each holds its surface, so the cone goes on over
 * the hole's wall or the rod's and off its far end, over the face it stands on
 * down to the axis, or, pushed the other way, until it narrows to the circle
 * where the two meet (`endedSweep`). Volumes against closed forms.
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
/** The band between two circles of different radii. */
const coneOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => {
    const arcs = mesh.getFaceHalfEdges(f, 'outer').flatMap((h) => (h.curve.type === 'arc' ? [h.curve] : []));
    return arcs.length === 2 && Math.abs(arcs[0].radius - arcs[1].radius) > 0.1;
})!;

/** The volume after the cone goes `along` the axis (it leans 45 degrees), or the code and stops it is refused with, the mesh unchanged. */
async function pushed(mesh: HalfEdgeMesh, along: number): Promise<number | [string, readonly number[] | undefined]> {
    const before = computeMassProperties(mesh).volume;
    const done = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [coneOf(mesh).id], distance: along / Math.SQRT2 });
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    if (done.ok) return computeMassProperties(mesh).volume!;
    expect(computeMassProperties(mesh).volume).toBe(before);
    return [done.error.code, done.error.stops];
}

describe('a countersink', () => {
    /** A plate 10 x 10 x 2 with a hole of radius 1, opening from z = 1.5 to radius 1.5 at its top. */
    const plate = (): HalfEdgeMesh => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-5, -5, 0), max: new Vector3(5, 5, 2) });
        return combined(combined(mesh, frustum(0, 1, 1, 1.5), 'difference'), frustum(1.5, 1, 1.5, 0.5), 'difference');
    };
    it.each([
        ['deeper into the hole', -1, Math.PI * 0.5 + frustumVolume(1, 2.5, 1.5)],
        ['to the plate\'s far side', -1.5, frustumVolume(1, 3, 2)],
        ['past it: the hole\'s wall is gone', -2, frustumVolume(1.5, 3.5, 2)],
        ['out until it narrows to the hole\'s rim', 0.5, 2 * Math.PI],
    ])('%s', async (_, along, hole) => {
        expect(await pushed(plate(), along)).toBeCloseTo(200 - hole, 6);
    });

    it('out past the rim is refused, the way to it the stop', async () => {
        expect(await pushed(plate(), 0.8)).toEqual(['too-far', [expect.closeTo(0.5 / Math.SQRT2, 9)]]);
    });

    it('out through the side of the plate', async () => {
        // At the top the cone is 5.5 across its half, past the sides at 5; the plate is cut there and stays one solid.
        const mesh = plate();
        expect(await pushed(mesh, -4)).toBeLessThan(200 - frustumVolume(3.5, 5, 1.5));
    });
});

describe('the chamfer round a rod\'s end', () => {
    /** Radius 2 up to z = 3, then down to 1.5 at z = 3.5. */
    const rod = (): HalfEdgeMesh => combined(frustum(0, 2, 2, 3), frustum(3, 2, 1.5, 0.5), 'union');
    it.each([
        ['down to a narrower end', -1, 8 * Math.PI + frustumVolume(2, 0.5, 1.5)],
        ['past the end face: the rod comes to a point', -2, 4 * Math.PI + frustumVolume(2, 0, 2)],
        ['past the rod\'s wall: a cone is left', -4, frustumVolume(1, 0, 1)],
        ['out until it narrows to the corner', 0.5, 14 * Math.PI],
    ])('%s', async (_, along, volume) => {
        expect(await pushed(rod(), along)).toBeCloseTo(volume, 6);
    });

    it('out past the corner is refused, the way to it the stop', async () => {
        expect(await pushed(rod(), 1)).toEqual(['too-far', [expect.closeTo(0.5 / Math.SQRT2, 9)]]);
    });

    it('on a flanged rod: past its wall the cone stops on the flange', async () => {
        // A flange of radius 4 below z = 0: the cone, r = 1 at z = 0, does not go on into it.
        const flanged = combined(rod(), frustum(-1, 4, 4, 1), 'union');
        expect(await pushed(flanged, -4)).toBeCloseTo(16 * Math.PI + frustumVolume(1, 0, 1), 6);
    });
});
