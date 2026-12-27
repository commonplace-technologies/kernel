/**
 * A flat face pushed in beside a round one it runs into without a crease (a
 * rounded edge, a slab's round end): it stays one flat face and cuts the
 * rounding back, and past the rounding leaves a sharp corner, as it does
 * beside a chamfer (`runsIntoRounding`). Areas of the profile against closed
 * forms.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, offset } from '../../kernel/index';
import { exactBoolean } from '../bsp/ExactBoolean';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); }, 60_000);

const HEIGHT = 4;
function prism(corners: [number, number][]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, corners.map(([x, y]) => new Vector3(x, y, 0)), HEIGHT);
    return mesh;
}
const cylinder = (x: number, y: number, radius: number): HalfEdgeMesh => buildMonogonSolid({ center: new Vector3(x, y, 0), radius, height: HEIGHT }).mesh;
function combined(a: HalfEdgeMesh, b: HalfEdgeMesh, op: 'union' | 'difference'): HalfEdgeMesh {
    const r = exactBoolean(a, b, op);
    if (r.kind !== 'exact') throw new Error(r.reason);
    return r.mesh;
}
/** A block 6 x 3 with the edge at (0, 3) rounded to radius 1. */
const rounded = (): HalfEdgeMesh => combined(prism([[0, 0], [6, 0], [6, 3], [0, 3]]), combined(prism([[0, 2], [1, 2], [1, 3], [0, 3]]), cylinder(1, 2, 1), 'difference'), 'difference');
/** A slab 6 x 3 with a half round end of radius 1.5 at x = 6. */
const roundEnd = (): HalfEdgeMesh => combined(prism([[0, 0], [6, 0], [6, 3], [0, 3]]), cylinder(6, 1.5, 1.5), 'union');
/** Half the part of a circle of `radius` within `depth` of its top. */
const halfCap = (radius: number, depth: number): number => (radius * radius * Math.acos(1 - depth / radius) - (radius - depth) * Math.sqrt(2 * radius * depth - depth * depth)) / 2;

/** The area of the profile the push of the flat face at `axis` = `at` takes away. */
async function taken(mesh: HalfEdgeMesh, axis: 'x' | 'y', at: number, depth: number, sides?: 'straight'): Promise<number> {
    const before = computeMassProperties(mesh).volume!;
    const face = [...mesh.faces.values()].find((f) => flatFaceNormal(mesh, f) && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position[axis] - at) < 1e-9))!;
    const done = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [face.id], distance: -depth }, sides && { sides });
    expect(done.ok).toBe(true);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return (before - computeMassProperties(mesh).volume!) / HEIGHT;
}

describe('a side beside a rounded edge', () => {
    it.each([
        ['part of the way into the rounding', 0.5, 2 * 0.5 + halfCap(1, 0.5), 7],
        ['to the end of the rounding', 1, 2 + halfCap(1, 1), 6],
        ['past it: a sharp corner', 1.6, 3 * 1.6 - (1 - Math.PI / 4), 6],
    ])('%s', async (_, depth, area, faces) => {
        const mesh = rounded();
        expect(await taken(mesh, 'x', 0, depth)).toBeCloseTo(area, 9);
        expect(mesh.faces.size).toBe(faces);
    });

    it('asked for straight, it leaves the rounding', async () => {
        expect(await taken(rounded(), 'x', 0, 0.5, 'straight')).toBeCloseTo(1, 9);
    });
});

describe('a slab\'s top beside its round end', () => {
    it.each([[0.5], [1.5]])('pushed in by %s', async (depth) => {
        expect(await taken(roundEnd(), 'y', 3, depth)).toBeCloseTo(6 * depth + halfCap(1.5, depth), 9);
    });
});
