/**
 * A flat face pushed in past one leaning neighbor after another
 * (`OffsetPastEvent`): a facet of a round post read from triangles
 * (Thingi10K 100075, 24 facets), whose neighbors go away two at a time,
 * an edge with a notch in it that comes level (Thingi10K 43287), and
 * facets that end on a ledge level with the face (Thingi10K 60171) or
 * whose corners stand off their plane by the file's rounding (55363).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { subtract } from './combineVerb';
import { pushFaceVerb } from './offsetVerb';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => { setMeshPostconditionGate(true); });
afterEach(() => { _resetMeshPostconditionGate(); });

type Profile = [number, number][];
const DEPTH = 3;
/** A prism of the profile (x, z), `DEPTH` deep along y. */
function prism(profile: Profile): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, profile.map(([x, z]) => new Vector3(x, 0, z)), -DEPTH);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return mesh;
}
/** The face whose corners all lie at z = `top`. */
const faceAt = (mesh: HalfEdgeMesh, top: number): Face => [...mesh.faces.values()]
    .find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - top) < 1e-9))!;
/** The area of a convex profile below z = `level`. */
function areaBelow(profile: Profile, level: number): number {
    const kept = profile.flatMap(([x, z], i): Profile => {
        const [u, w] = profile[(i + 1) % profile.length];
        const cross: Profile = (z > level) !== (w > level) ? [[x + ((u - x) * (level - z)) / (w - z), level]] : [];
        return z > level ? cross : [[x, z], ...cross];
    });
    return Math.abs(kept.reduce((sum, [x, z], i) => { const [u, w] = kept[(i + 1) % kept.length]; return sum + x * w - u * z; }, 0)) / 2;
}

describe('push a facet of a round post in', () => {
    const FACETS = 96, RADIUS = 2;
    const TOP = RADIUS * Math.cos(Math.PI / FACETS);
    // Wound as the other profiles are, a facet on top.
    const post: Profile = Array.from({ length: FACETS }, (_, k) => {
        const a = Math.PI / 2 - ((2 * k + 1) * Math.PI) / FACETS;
        return [RADIUS * Math.cos(a), RADIUS * Math.sin(a)];
    });

    it.each([0.5, 1.5, 2, 3])('by %d: every facet it passes goes away', async (distance) => {
        const mesh = prism(post);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: faceAt(mesh, TOP).id, distance: -distance });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(areaBelow(post, TOP - distance) * DEPTH, 9);
        // The two ends, the face, and the facets with a part below it.
        const below = post.filter(([, z], i) => Math.min(z, post[(i + 1) % FACETS][1]) < TOP - distance - 1e-9).length;
        expect(mesh.faces.size).toBe(2 + 1 + below);
    }, 60_000);
});

describe('push out a face with a notch in its outline', () => {
    /** A prism of the profile (y, z) from `x` on, `width` wide. */
    const across = (profile: Profile, x: number, width: number): HalfEdgeMesh => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, profile.map(([y, z]) => new Vector3(x, y, z)), width);
        return mesh;
    };

    // The top at z = 2 is 10 by 8. The wall under its edge y = 0 leans in 3 for each unit up, the
    // floor of the notch at x 4..6 leans in 1 and is 1 behind it: level after half a unit.
    it.each([0.25, 0.5, 1, 1.5])('by %d: the notch goes where its floor comes level with the edge', async (d) => {
        const mesh = across([[-6, 0], [8, 0], [8, 2], [0, 2]], 0, 10);
        expect((await subtract(meshVerbContext(mesh), { other: across([[-7, -1], [-2, -1], [2, 3], [-7, 3]], 4, 2) })).ok).toBe(true);
        const before = computeSignedVolume(mesh);
        expect(before).toBeCloseTo(208, 9);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: faceAt(mesh, 2).id, distance: d });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const h = Math.min(d, 0.5);
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(10 * (8 * d - 1.5 * d * d) - 2 * (h - h * h), 9);
        expect(faceAt(mesh, 2 + d).innerLoops).toHaveLength(0);
        // Just level, the floor's two corners still stand on the edge.
        expect(mesh.getFaceVertices(faceAt(mesh, 2 + d), 'outer')).toHaveLength(d < 0.5 ? 8 : d === 0.5 ? 6 : 4);
    }, 60_000);
});

describe('push a face beside facets that lean', () => {
    /** The profile's width at height `z`, its left side straight up x = 0. */
    const areaBetween = (widths: [number, number][], from: number, to: number): number => {
        let area = 0;
        for (let i = 1; i < widths.length; i++) {
            const [[z0, w0], [z1, w1]] = [widths[i - 1], widths[i]];
            const [a, b] = [Math.max(z0, from), Math.min(z1, to)];
            const at = (z: number) => w0 + ((w1 - w0) * (z - z0)) / (z1 - z0);
            if (b > a) area += ((at(a) + at(b)) / 2) * (b - a);
        }
        return area;
    };

    // Beside the floor z = 0 of a trough, two facets rise to x = 6, z = 2, where a ledge runs out to
    // x = 8. Pulled up past it, the face goes on beside the ledge in the plane of the last facet.
    it.each([0.5, 1.5, 2.5])('out by %d, past facets that end on a ledge', async (d) => {
        const mesh = prism([[0, -2], [10, -2], [10, 5], [8, 5], [8, 2], [6, 2], [4.5, 1], [4, 0], [0, 0]]);
        const before = computeSignedVolume(mesh);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: faceAt(mesh, 0).id, distance: d });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(DEPTH * areaBetween([[0, 4], [1, 4.5], [3, 7.5]], 0, d), 9);
    }, 60_000);

    it.each([-1.5, -2.5])('in by %d, past a facet with a corner off its plane', async (d) => {
        const mesh = prism([[0, -4], [9, -4], [8, -3], [6.5, -2], [4.5, -1], [4, 0], [0, 0]]);
        for (const f of mesh.faces.values()) f.surface = { kind: 'planar' }; // as a reader of triangles makes them
        // A lower corner of the facet from z = -1 to z = -2.
        const corner = [...mesh.vertices.values()].find((v) => v.position.distanceTo(new Vector3(6.5, DEPTH, -2)) < 1e-9)!;
        corner.position.x += 2e-5;
        const before = computeSignedVolume(mesh);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: faceAt(mesh, 0).id, distance: d });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(before - computeSignedVolume(mesh)).toBeCloseTo(DEPTH * areaBetween([[-3, 8], [-2, 6.5], [-1, 4.5], [0, 4]], d, 0), 3);
    }, 60_000);

    /** The convex profile above with the corner of its first two facets, at z = -1, put `off` out of line at one end. */
    const uneven = (off: number): HalfEdgeMesh => {
        const mesh = prism([[0, -4], [9, -4], [8, -3], [6.5, -2], [4.5, -1], [4, 0], [0, 0]]);
        for (const f of mesh.faces.values()) f.surface = { kind: 'planar' };
        [...mesh.vertices.values()].find((v) => v.position.distanceTo(new Vector3(4.5, DEPTH, -1)) < 1e-9)!.position.x += off;
        return mesh;
    };
    /** The volume the face sweeps by `d` with every facet even. */
    const swept = (d: number): number => (d < 0
        ? -DEPTH * areaBetween([[-3, 8], [-2, 6.5], [-1, 4.5], [0, 4]], d, 0)
        : DEPTH * areaBetween([[0, 4], [2, 3]], 0, d));

    // Cut or grown as a straight prism, or with the facet turned, the volume was out by as much as 2.25.
    it.each([
        [2e-5, -0.5], [2e-5, -1.5], [2e-5, -2.5], [2e-5, 0.5], [2e-5, 1.5],
        [2e-4, -0.5], [2e-4, -2.5], [-2e-4, 0.5], [1e-3, 1.5],
    ])('the facet beside it %d off its plane, by %d: the facet holds its plane', async (off, d) => {
        const mesh = uneven(off);
        const before = computeSignedVolume(mesh);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: faceAt(mesh, 0).id, distance: d });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(mesh) - before - swept(d))).toBeLessThan(10 * Math.abs(off));
    }, 60_000);

    // -1.5 would leave a fin 2e-4 thick along the facet passed; 1e-2 off, no plane is the facet's.
    it.each([[2e-4, -1.5], [1e-2, -0.5], [1e-2, -1.5], [1e-2, 0.5]])('the facet beside it %d off its plane, by %d: refused', async (off, d) => {
        const mesh = uneven(off);
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: faceAt(mesh, 0).id, distance: d });
        expect(r.error?.code).toBe(off === 1e-2 ? 'cannot-build' : 'too-far');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, 60_000);
});
