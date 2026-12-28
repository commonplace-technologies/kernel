/**
 * A flat face pushed past where its outline runs into itself and parts in
 * two (`OffsetPastEvent`, a split event of the weighted straight skeleton
 * the outline follows): each part goes on by itself (Thingi10K 1460441).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { subtract, unite } from './combineVerb';
import { pushFaceVerb } from './offsetVerb';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => { setMeshPostconditionGate(true); });
afterEach(() => { _resetMeshPostconditionGate(); });

const WIDE = 6, DEEP = 4, HIGH = 3;

/** A 6 x 4 x 3 block with notches cut in from its sides, each given where it stands in the top and moving along y by `lean` for each unit up. */
async function notched(lean: number, ...notches: [number, number][][]): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [[0, 0], [WIDE, 0], [WIDE, DEEP], [0, DEEP]].map(([x, y]) => new Vector3(x, y, 0)), HIGH);
    const way = new Vector3(0, lean, 1).normalize();
    for (const notch of notches) {
        const other = new HalfEdgeMesh();
        // Cut square across the way it leans, from well under the block to well over it.
        const ring = notch.map(([x, y]) => new Vector3(x, y, HIGH)).map((p) => p.addScaledVector(way, -12 - p.dot(way)));
        addPolygonPrismShell(other, ring, 30);
        expect((await subtract(meshVerbContext(mesh), { other })).ok).toBe(true);
    }
    return mesh;
}
const topOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()]
    .find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - HIGH) < 1e-9))!;
const facesAt = (mesh: HalfEdgeMesh, z: number): number => [...mesh.faces.values()]
    .filter((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - z) < 1e-9)).length;

/** Pushes the top by `distance`: the volume it adds or takes, and how many faces stand at its height after. */
async function push(mesh: HalfEdgeMesh, distance: number): Promise<{ by: number; tops: number }> {
    const before = computeSignedVolume(mesh);
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: topOf(mesh).id, distance });
    expect(r.error).toBeUndefined();
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return { by: computeSignedVolume(mesh) - before, tops: facesAt(mesh, HIGH + distance) };
}

/** A notch in from y = 0, coming to a point 2 in: x = 3 ± (2 − y) / 2. It takes in² / 2 of the outline, `in` how far in it comes, less what is past the far side. */
const VEE: [number, number][] = [[-2.5, -9], [8.5, -9], [3, 2]];
const veeTo = (h: number) => ((2 + h) ** 3 - 8 - Math.max(0, h - 2) ** 3) / 6;
/** One with a straight end 2 in, 1 wide. */
const SLOT: [number, number][] = [[2.5, -9], [3.5, -9], [3.5, 2], [2.5, 2]];
const slotTo = (h: number) => (h <= 2 ? 2 * h + (h * h) / 2 : 6 + 4 * (h - 2));

describe.each([['a notch that comes to a point', VEE, veeTo], ['a slot with a straight end', SLOT, slotTo]] as const)('%s, running deeper as the face goes', (_, notch, taken) => {
    // It reaches the far side, 4 away, at 2.
    it.each([1, 1.9, 2.4, 3])('out by %d', async (d) => {
        const { by, tops } = await push(await notched(1, [...notch]), d);
        expect(by).toBeCloseTo(WIDE * DEEP * d - taken(d), 9);
        expect(tops).toBe(d > 2 ? 2 : 1);
    }, 60_000);

    it.each([1, 1.9, 2.4, 2.9])('in by %d', async (d) => {
        const { by, tops } = await push(await notched(-1, [...notch]), -d);
        expect(by).toBeCloseTo(-(WIDE * DEEP * d - taken(d)), 9);
        expect(tops).toBe(d > 2 ? 2 : 1);
    }, 60_000);
});

describe('two notches that reach the far side one after the other', () => {
    it.each([1.5, 2.2, 3])('out by %d', async (d) => {
        // Points at x = 1.5, 2 in, and x = 4.5, 1.5 in, their sides half as wide: 1/4 of what the one above takes.
        const vee = (x: number, tip: number): [number, number][] => [[x - (tip + 2) / 8, -2], [x + (tip + 2) / 8, -2], [x, tip]];
        const { by, tops } = await push(await notched(1, vee(1.5, 2), vee(4.5, 1.5)), d);
        const one = (tip: number) => ((tip + d) ** 3 - tip ** 3 - Math.max(0, tip + d - DEEP) ** 3) / 24;
        expect(by).toBeCloseTo(WIDE * DEEP * d - one(2) - one(1.5), 9);
        expect(tops).toBe(d > 2.5 ? 3 : d > 2 ? 2 : 1);
    }, 60_000);
});

describe('pull a face with a pin on it out past the chamfer beside it', () => {
    /** The block of `offsetVerb.pastHoles.test.ts`, x + z = 9 on its chamfer, and a pin 1 square at x 2..3 from its top up to z = `to`. */
    async function pinned(to: number): Promise<HalfEdgeMesh> {
        const mesh = new HalfEdgeMesh(), other = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [[0, 0], [6, 0], [6, 3], [5, 4], [0, 4]].map(([x, z]) => new Vector3(x, 0, z)), -3);
        addPolygonPrismShell(other, [[2, 1], [3, 1], [3, 2], [2, 2]].map(([x, y]) => new Vector3(x, y, 2.5)), to - 2.5);
        expect((await unite(meshVerbContext(mesh), { other })).ok).toBe(true);
        return mesh;
    }
    /** The block below z = 4 + d without the pin. */
    const plain = (d: number) => 3 * (18 + ((5 + 6 - d) / 2) * (1 + d));

    // Out 3 the chamfer's plane crosses the pin: 1/2 of it stands past the plane, and over a low pin
    // a pit stays, from z = 5 up to the plane: 1.5 (decision 2026-12-28).
    it.each([[1.5, 11.5, 6], [3, 11.5, 5], [3, 5, -1.5]])('by %d, a pin up to z = %d', async (d, to, left) => {
        const mesh = await pinned(to);
        const face = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance: d });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(plain(d) + left, 9);
    }, 60_000);
});
