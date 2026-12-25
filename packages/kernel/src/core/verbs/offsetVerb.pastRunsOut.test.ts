/**
 * A flat face pushed past where a facet beside it runs out over part of its
 * width only, or a little sooner at one end than at the other
 * (`OffsetCornerEvent`, `OffsetPastEvent`): a bar joined to the facet
 * partway along (Thingi10K 55363), a facet with a twist, split in two
 * triangles where it meets the next, and a groove that opens in a wall
 * (both Thingi10K 59080).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { subtract, unite } from './combineVerb';
import { pushFaceVerb } from './offsetVerb';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => { setMeshPostconditionGate(true); });
afterEach(() => { _resetMeshPostconditionGate(); });

const DEPTH = 3;
/** A prism of the profile (x, z) from y = `from`, `deep` along y. */
function prism(profile: readonly (readonly [number, number])[], from = 0, deep = DEPTH): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, profile.map(([x, z]) => new Vector3(x, from, z)), -deep);
    expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
    return mesh;
}
const box = (x: readonly [number, number], y: readonly [number, number], z: readonly [number, number]): HalfEdgeMesh =>
    prism([[x[0], z[0]], [x[1], z[0]], [x[1], z[1]], [x[0], z[1]]], y[0], y[1] - y[0]);
const faceAt = (mesh: HalfEdgeMesh, z: number): Face => [...mesh.faces.values()]
    .find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - z) < 1e-9))!;
async function push(mesh: HalfEdgeMesh, distance: number): Promise<number> {
    const before = computeSignedVolume(mesh);
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: faceAt(mesh, 0).id, distance });
    expect(r.error).toBeUndefined();
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeSignedVolume(mesh) - before;
}

// A boss with its top at z = 0: its side leans out 2 for 1 from x = 4 to x = 6 at z = -1, and 1 for 2 from there on.
const BOSS = [[0, -4], [7.5, -4], [6, -1], [4, 0], [0, 0]] as const;
/** The volume of the boss above z = `-d`. */
const above = (d: number): number => DEPTH * (d <= 1 ? 4 * d + d * d : 5 + 6 * (d - 1) + (d - 1) ** 2 / 4);

describe('push past a facet a bar joins partway along', () => {
    // The bar stands on the upper facet from z = -0.75 down, over a third of its width.
    const barred = async (): Promise<HalfEdgeMesh> => {
        const mesh = prism(BOSS);
        expect((await unite(meshVerbContext(mesh), { other: box([3, 12], [1, 2], [-4, -0.75]) })).ok).toBe(true);
        return mesh;
    };
    it.each([0.5, 1.5, 2, 3])('in by %d: the bar is cut on in the plane of the facet', async (d) => {
        // Past z = -1 the plane of the upper facet runs out over the lower one, 1.5 more for each unit: that much of the bar goes too.
        const bar = (z: number): number => (z <= 0.75 ? 0 : (4 + 2 * z) - (z <= 1 ? 4 + 2 * z : 6 + (z - 1) / 2));
        const extra = d <= 1 ? 0 : (bar(d) * (d - 1)) / 2;
        expect(await push(await barred(), -d)).toBeCloseTo(-above(d) - extra, 9);
    });
});

describe('push past a facet that runs out sooner at one end', () => {
    // The lower edge of the upper facet falls 0.02 from one end to the other, in its plane; the lower facet, twisted by that, is two triangles.
    const DROP = 0.02;
    const twisted = (): HalfEdgeMesh => {
        const at = [...BOSS.map(([x, z]) => [x, 0, z]), ...BOSS.map(([x, z]) => (z === -1 ? [x + 2 * DROP, DEPTH, z - DROP] : [x, DEPTH, z]))];
        const [quad, n] = [(a: number, b: number, c: number, d: number) => [a, b, c, a, c, d], BOSS.length];
        const sides = BOSS.flatMap((_, i) => { const j = (i + 1) % n; return quad(i, i + n, j + n, j); });
        const caps = [[0, 1, 2], [0, 2, 3], [0, 3, 4]].flatMap(([a, b, c]) => [a, b, c, a + n, c + n, b + n]);
        const solid = (tris: number[]) => meshGLToHalfEdge({ numProp: 3, vertProperties: new Float64Array(at.flat()), triVerts: new Uint32Array(tris) }, { mergeCoplanar: true });
        const mesh = solid([...sides, ...caps]);
        return computeSignedVolume(mesh) > 0 ? mesh : solid([...sides, ...caps].map((_, k, all) => all[k % 3 === 0 ? k : k % 3 === 1 ? k + 1 : k - 1]));
    };
    it.each([0.5, 1.01, 1.5, 2.5])('in by %d', async (d) => {
        const mesh = twisted(), rest = twisted();
        expect((await subtract(meshVerbContext(rest), { other: box([-1, 20], [-1, DEPTH + 1], [-d, 1]) })).ok).toBe(true);
        const want = computeSignedVolume(rest) - computeSignedVolume(mesh);
        expect(await push(mesh, -d)).toBeCloseTo(want, 9);
    });
});

describe('push past facets twisted all round', () => {
    // A convex body in four rings of three corners. The corners of the second ring slide along the slants above it, those of the third
    // stand off their level, so every wall below the second ring is two triangles, no two rings' edges level.
    const [SLIDES, OFFS] = [[0.0121, -0.0033, -0.0138], [-0.0054, 0.012, -0.0144]];
    const twistedAllRound = (): HalfEdgeMesh => {
        const ring = (radius: number, z: number): Vector3[] => [0, 1, 2].map((k) => new Vector3(1.232 * radius * Math.cos(3.133 + (k * 2 * Math.PI) / 3), radius * Math.sin(3.133 + (k * 2 * Math.PI) / 3), z));
        const top = ring(1.518, 0);
        const rings = [top, ring(2.286, -1).map((p, k) => p.lerp(top[k], SLIDES[k])), ring(2.813, -2).map((p, k) => p.setZ(-2 + OFFS[k])), ring(3, -3)];
        const at = rings.flat(), tris: number[] = [], within: number[] = [];
        const add = (plane: number, ...corners: number[]) => { tris.push(...corners); within.push(plane); };
        add(0, 0, 1, 2);
        add(1, 9, 11, 10);
        for (let band = 0; band < 3; band++) for (let k = 0; k < 3; k++) {
            const [a, b, c, d] = [3 * band + k, 3 * band + 3 + k, 3 * band + 3 + ((k + 1) % 3), 3 * band + ((k + 1) % 3)], plane = 2 + 6 * band + 2 * k;
            const n = at[b].clone().sub(at[a]).cross(at[c].clone().sub(at[a]));
            // Split the way that bulges out; the first band is flat.
            if (band === 0 || at[d].clone().sub(at[a]).dot(n) < 0) { add(plane, a, b, c); add(band === 0 ? plane : plane + 1, a, c, d); }
            else { add(plane, a, b, d); add(plane + 1, b, c, d); }
        }
        const mesh = meshGLToHalfEdge({ numProp: 3, vertProperties: new Float64Array(at.flatMap((p) => p.toArray())), triVerts: new Uint32Array(tris) }, { mergeCoplanar: true, mergeWithin: new Uint32Array(within) });
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(2 + 3 + 12);
        return mesh;
    };
    it.each([0.5, 1, 1.4, 2.3])('in by %d: all of it above goes', async (d) => {
        const mesh = twistedAllRound(), rest = twistedAllRound();
        expect((await subtract(meshVerbContext(rest), { other: box([-9, 9], [-9, 9], [-d, 1]) })).ok).toBe(true);
        const want = computeSignedVolume(rest) - computeSignedVolume(mesh);
        expect(await push(mesh, -d)).toBeCloseTo(want, 8);
    });
});

describe('pull up past a groove that opens in the wall beside', () => {
    // A step's floor, open to the front (y = 0); the wall at its end leans back from x = 4 to x = 4.2 at z = 1 and stands upright from there, where its front edge falls back in a slope.
    const grooved = async (): Promise<HalfEdgeMesh> => {
        const mesh = box([0, 9], [0, DEPTH], [-2, 0]);
        expect((await unite(meshVerbContext(mesh), { other: prism([[4, 0], [9, 0], [9, 6], [4.2, 6], [4.2, 1]]) })).ok).toBe(true);
        const slope = new HalfEdgeMesh();
        addPolygonPrismShell(slope, [[-1, 0], [2, 3], [-1, 3]].map(([y, z]) => new Vector3(3.9, y, z)), 6);
        expect((await subtract(meshVerbContext(mesh), { other: slope })).ok).toBe(true);
        return mesh;
    };
    it.each([0.5, 1.5, 2.5, 4])('out by %d: straight up, flush with the front', async (d) => {
        expect(await push(await grooved(), d)).toBeCloseTo(DEPTH * (d <= 1 ? 4 * d + d * d / 10 : 4.1 + 4.2 * (d - 1)), 9);
    });
});
