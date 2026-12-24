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
import { Matrix4, Vector3 } from '../math/linear';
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
import { subtract, unite } from '../kernelApi';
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

    it('carves on in the plane of the top once past the chamfer, leaving a block that stands on it', async () => {
        const mesh = prism([[0, 0], [4, 0], [4, 2], [3, 3], [2.7, 3], [2.7, 4], [0, 4]]);
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.x - 4) < 1e-9), -1.5);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The block above z = 3 whole, over a base cut back to x = 2.5.
        expect(computeSignedVolume(mesh)).toBeCloseTo((2.5 * 3 + 2.7) * 3, 9);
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

describe('push past an arm of the face narrowing to nothing', () => {
    /** A slab under the outline `top` at z = 0, 1 thick, `shift` moving its lower corners. */
    function slab(top: [number, number][], shift: (p: Vector3) => void): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, top.map(([x, y]) => new Vector3(x, y, 0)), -1);
        for (const v of mesh.vertices.values()) if (v.position.z < -0.5) shift(v.position);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        return mesh;
    }
    const TURN = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7);
    /** `mesh` turned off the axes, and its face at the middle `at`. */
    function turned(mesh: HalfEdgeMesh, at: (c: Vector3) => boolean): Face {
        const face = faceAt(mesh, at);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(TURN);
        for (const f of mesh.faces.values()) mesh.reindexFace(f);
        return face;
    }
    // An L: its foot runs out from x = 1 to 4, and the foot's far wall leans in over it, meeting y = 0 at z = 1.
    const foot = () => slab([[0, 0], [4, 0], [4, 1], [1, 1], [1, 3], [0, 3]], (p) => { if (p.y === 1) p.y = 2; });
    // A bar with a tab across its middle, one side of the tab leaning in to meet the other at z = 1.
    const tab = () => slab([[0, 0], [5, 0], [5, 1], [3, 1], [3, 3], [2, 3], [2, 1], [0, 1]], (p) => { if (p.x === 3) p.x = 4; });

    for (const square of [true, false]) {
        const say = square ? '' : ', turned off the axes';
        const pick = (mesh: HalfEdgeMesh) => (square ? faceAt : turned)(mesh, (c) => Math.abs(c.z) < 1e-9);

        it(`pulled out: the foot of an L ends in a ridge, the leg goes on${say}`, async () => {
            const mesh = foot();
            const before = computeSignedVolume(mesh);
            const r = await push(mesh, pick(mesh), 1.5);
            expect(r.ok).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(mesh)).toBeCloseTo(before + 3 * 0.5 + 3 * 1.5, 9);
        }, 60_000);

        it(`pulled out: a tab ends in a ridge, the bar goes on with one flat side again${say}`, async () => {
            const mesh = tab();
            const before = computeSignedVolume(mesh);
            const r = await push(mesh, pick(mesh), 1.5);
            expect(r.ok).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(mesh)).toBeCloseTo(before + 2 * 0.5 + 5 * 1.5, 9);
        }, 60_000);

        it(`pulled out to the ridge itself${say}`, async () => {
            const mesh = tab();
            const before = computeSignedVolume(mesh);
            const r = await push(mesh, pick(mesh), 1);
            expect(r.ok).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(mesh)).toBeCloseTo(before + 2 * 0.5 + 5, 9);
        }, 60_000);
    }

    it('pushed in: past the lower edge of a wedge beside a bar, only the bar is left', async () => {
        // The bar 5 × 1 × 2, and on its side a wedge 1 wide at the top that ends in an edge at z = −1.
        const mesh = slab([[0, 0], [5, 0], [5, 1], [0, 1]], (p) => { p.z = -2; });
        const wedge = new HalfEdgeMesh();
        addPolygonPrismShell(wedge, [[2, 0], [2, -1], [3, 0]].map(([x, z]) => new Vector3(x, 1, z)), -2);
        expect((await unite(meshVerbContext(mesh), { other: wedge })).ok).toBe(true);
        expect(computeSignedVolume(mesh)).toBeCloseTo(11, 9);
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.z) < 1e-9), -1.5);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(2.5, 9);
    }, 60_000);

    it('a face that narrows to nothing whole is still refused, the model unchanged', async () => {
        const mesh = slab([[0, 0], [5, 0], [5, 1], [0, 1]], (p) => { if (p.y === 1) p.y = 2; });
        const before = mesh.toJSON();
        const r = await push(mesh, faceAt(mesh, (c) => Math.abs(c.z) < 1e-9), 1.5);
        expect(r.error?.code).toBe('too-far');
        expect(mesh.toJSON()).toEqual(before);
    }, 60_000);
});

/** A block 4 × 3 × 4 with its edge along (4, z 4) cut off by the chamfer x + z = 6, and a slot 1 wide through the chamfer, its wall at x 3 and its floor at z 1.5 below the chamfer's lower edge. */
async function slottedChamfer(): Promise<HalfEdgeMesh> {
    const mesh = prism([[0, 0], [4, 0], [4, 2], [2, 4], [0, 4]]);
    const slot = new HalfEdgeMesh();
    addPolygonPrismShell(slot, [new Vector3(3, 1, 1.5), new Vector3(5, 1, 1.5), new Vector3(5, 2, 1.5), new Vector3(3, 2, 1.5)], 4);
    expect((await subtract(meshVerbContext(mesh), { other: slot })).ok).toBe(true);
    return mesh;
}
const chamfer = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.x + v.position.z - 6) < 1e-9))!;

describe('push of a chamfer past the floor of a slot through it', () => {
    for (const turned of [false, true]) {
        it(`the notch the slot makes closes into a window${turned ? ', turned off the axes' : ''}`, async () => {
            const mesh = await slottedChamfer();
            const face = chamfer(mesh);
            if (turned) {
                const m = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7);
                for (const v of mesh.vertices.values()) v.position.applyMatrix4(m);
                for (const f of mesh.faces.values()) mesh.reindexFace(f);
            }
            const before = computeSignedVolume(mesh);
            const r = await push(mesh, face, -Math.SQRT1_2);
            expect(r.error).toBeUndefined();
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // The wedge between x + z = 6 and 5, 3 deep, less what the slot had taken of it.
            expect(before - computeSignedVolume(mesh)).toBeCloseTo(2.5 * 3 - 0.875, 6);
            expect([...mesh.faces.values()].filter((f) => f.innerLoops.length === 1)).toHaveLength(1);
        }, 60_000);
    }

    it('short of the floor it still slides, the same solid as before', async () => {
        const mesh = await slottedChamfer();
        const before = computeSignedVolume(mesh);
        const r = await push(mesh, chamfer(mesh), -0.4 * Math.SQRT1_2);
        expect(r.ok).toBe(true);
        // From x + z = 6 to 5.6: the wedge, less the slot's strip over x 3 to 4.
        expect(before - computeSignedVolume(mesh)).toBeCloseTo(((2.4 ** 2 - 2 ** 2) / 2) * 3 - 0.4, 9);
    }, 60_000);

    it('a post standing in the slot is refused, the model unchanged', async () => {
        const mesh = await slottedChamfer();
        const post = new HalfEdgeMesh();
        addPolygonPrismShell(post, [new Vector3(3.3, 1.4, 1), new Vector3(3.6, 1.4, 1), new Vector3(3.6, 1.6, 1), new Vector3(3.3, 1.6, 1)], 1.2);
        expect((await unite(meshVerbContext(mesh), { other: post })).ok).toBe(true);
        const before = JSON.stringify(mesh.toJSON());
        const r = await push(mesh, chamfer(mesh), -Math.SQRT1_2);
        expect(r.error?.code).toBe('too-far');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, 60_000);
});
