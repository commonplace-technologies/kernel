/**
 * A push past the first face or edge beside it that would close up, where
 * every wall beside the face stands square to it.
 * Up to that distance the slide and the prism the face sweeps are one
 * solid, so past it the push carves on (in) or grows on (out) instead of
 * refusing. Beside a wall that leans off the face, pushed in, the frustum
 * the slide sweeps is carved on past it: the faces beside hold their
 * planes, and one the face passes goes away (owner decision 2026-12-23).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { pushFaceParams, pushFaceVerb } from './offsetVerb';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

/** A prism of the profile (x, z) drawn in the plane y = 0, 3 deep along y. */
function prism(profile: [number, number][]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, profile.map(([x, z]) => new Vector3(x, 0, z)), -3);
    return mesh;
}

function faceAt(mesh: HalfEdgeMesh, at: (c: Vector3) => boolean): Face {
    const found = [...mesh.faces.values()].find((f) => {
        const vs = mesh.getFaceVertices(f, 'outer');
        return at(vs.reduce((c, v) => c.add(v.position), new Vector3()).multiplyScalar(1 / vs.length));
    });
    if (!found) throw new Error('no such face');
    return found;
}

async function push(mesh: HalfEdgeMesh, face: Face, distance: number) {
    return pushFaceVerb(meshVerbContext(mesh), pushFaceParams.parse({ faceId: face.id, distance }));
}

// A block 4 wide, its left half 2 high and its right half 1 high.
const STEP: [number, number][] = [[0, 0], [4, 0], [4, 1], [2, 1], [2, 2], [0, 2]];

describe('push past a step beside it', () => {
    it('carves on past the low top: the step turns round', async () => {
        const mesh = prism(STEP);
        const before = computeSignedVolume(mesh);
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.z - 2) < 1e-9), -1.5);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(before - 2 * 1.5 * 3, 9);
        let top = -Infinity;
        for (const v of mesh.vertices.values()) if (v.position.x < 2 - 1e-9) top = Math.max(top, v.position.z);
        expect(top).toBeCloseTo(0.5, 9);
    }, 60_000);

    it('grows on past the high top', async () => {
        const mesh = prism(STEP);
        const before = computeSignedVolume(mesh);
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.z - 1) < 1e-9 && c.x > 2), 1.5);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(before + 2 * 1.5 * 3, 9);
    }, 60_000);

    it('carves a side past the step above it, leaving the upper block over the cut', async () => {
        const mesh = prism(STEP);
        const before = computeSignedVolume(mesh);
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.x - 4) < 1e-9), -3);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(before - 3 * 1 * 3, 9);
    }, 60_000);

    it('still slides short of the step, the same solid as before', async () => {
        const mesh = prism(STEP);
        const faces = mesh.faces.size;
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.z - 2) < 1e-9), -0.5);
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(faces);
    }, 60_000);
});

describe('push past a chamfer beside it', () => {
    // A block 4 wide and 3 high, its top right edge cut back by a 45° chamfer 1 across.
    const CHAMFER: [number, number][] = [[0, 0], [4, 0], [4, 2], [3, 3], [0, 3]];

    it('carves on past the chamfer: the chamfer goes away, the top and bottom hold their planes', async () => {
        const mesh = prism(CHAMFER);
        const before = computeSignedVolume(mesh);
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.x - 4) < 1e-9), -1.5);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(before - (11.5 - 2.5 * 3) * 3, 9);
        for (const v of mesh.vertices.values()) {
            expect(v.position.x).toBeLessThan(2.5 + 1e-9);
            expect(v.position.z).toBeLessThan(3 + 1e-9);
        }
    }, 60_000);

    it('is refused where carrying the chamfer on would cut a block standing beyond it', async () => {
        // The face's top corner runs on along the top once the chamfer is gone, under the block:
        // the frustum would cut the block along the chamfer's plane, which its path never does.
        const mesh = prism([[0, 0], [4, 0], [4, 2], [3, 3], [2.7, 3], [2.7, 4], [0, 4]]);
        const before = mesh.toJSON();
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.x - 4) < 1e-9), -1.5);
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
        expect(mesh.toJSON()).toEqual(before);
    }, 60_000);
});

describe('push past a leaning step beside it', () => {
    // The step of STEP with its riser leaning: from (2.5, 1) on the low top up to (2, 2) on the high top.
    const LEANING: [number, number][] = [[0, 0], [4, 0], [4, 1], [2.5, 1], [2, 2], [0, 2]];

    it('carves on past the low top, the cut wall going on in the riser\'s plane', async () => {
        const mesh = prism(LEANING);
        const before = computeSignedVolume(mesh);
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.z - 2) < 1e-9), -1.5);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The frustum x ≤ 3 − z / 2 for z from 0.5 to 2, 3 deep.
        expect(computeSignedVolume(mesh)).toBeCloseTo(before - 3.5625 * 3, 9);
    }, 60_000);

    it('grows on past the high top, the grown wall going on in the riser\'s plane over it', async () => {
        const mesh = prism(LEANING);
        const before = computeSignedVolume(mesh);
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.z - 1) < 1e-9 && c.x > 2.5), 1.5);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The frustum x ≥ 3 − z / 2 for z from 1 to 2.5, 3 deep, all of it air before.
        expect(computeSignedVolume(mesh)).toBeCloseTo(before + 2.8125 * 3, 9);
    }, 60_000);
});

describe('pull past an edge of the face shrinking away', () => {
    it('grows on, the corner left running up where the walls either side of the lost edge meet', async () => {
        // A slab 1 thick under a 2 × 2 top cut back at one corner (x + y = 3.5); the cut's wall leans
        // out going up (x + y = 3.5 + z), so the cut's edge on the top shrinks to nothing at z = 0.5.
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [[0, 0], [2, 0], [2, 1.5], [1.5, 2], [0, 2]].map(([x, y]) => new Vector3(x, y, 0)), -1);
        for (const v of mesh.vertices.values()) {
            const p = v.position;
            if (p.z < -0.5 && p.x === 2 && p.y === 1.5) p.y = 0.5;
            if (p.z < -0.5 && p.x === 1.5 && p.y === 2) p.x = 0.5;
        }
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const before = computeSignedVolume(mesh);
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.z) < 1e-9), 1);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Up to z = 0.5 the cut top, 4 − (0.5 − z)² / 2; above it the whole 2 × 2.
        expect(computeSignedVolume(mesh)).toBeCloseTo(before + (2 - 0.125 / 6) + 2, 9);
        expect([...mesh.vertices.values()].some((v) => v.position.distanceTo(new Vector3(2, 2, 1)) < 1e-9)).toBe(true);
    }, 60_000);
});
