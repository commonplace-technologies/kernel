/**
 * A flat face pushed in past one leaning neighbor after another
 * (`OffsetPastEvent`): a facet of a round post read from triangles
 * (Thingi10K 100075, 24 facets), whose neighbors go away two at a time,
 * and an edge with a notch in it that comes level (Thingi10K 43287).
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
