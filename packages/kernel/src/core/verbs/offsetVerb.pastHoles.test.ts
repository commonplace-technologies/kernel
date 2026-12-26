/**
 * A flat face with a hole in it pushed past a leaning neighbor
 * (`pushHoledFacePast`): the solid is the one the face without the hole
 * gives, less the hole, which is cut on through what is grown and stops at
 * the leaning wall where that wall crosses it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCurvedPolygonPrismShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { subtract, unite } from './combineVerb';
import { cuboid } from './cuboidVerb';
import { pushFaceVerb } from './offsetVerb';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => { setMeshPostconditionGate(true); });
afterEach(() => { _resetMeshPostconditionGate(); });

/** A block 6 × 3 × 4 with one top edge chamfered: x + z = 9 on the chamfer. */
const CHAMFERED: [number, number][] = [[0, 0], [6, 0], [6, 3], [5, 4], [0, 4]];
const DEPTH = 3, TOP = 4;

/** The block with a pin 1 across at x 2..3, y 1..2, from z = `from` on up past its top, cut out of it or joined to it. */
async function block(shape: 'square' | 'round', combine: typeof subtract | typeof unite, from: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh(), pin = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, CHAMFERED.map(([x, z]) => new Vector3(x, 0, z)), -DEPTH);
    if (shape === 'square') addPolygonPrismShell(pin, [[2, 1], [3, 1], [3, 2], [2, 2]].map(([x, y]) => new Vector3(x, y, from)), 9);
    else expect((await cuboid(meshVerbContext(pin), { base: { kind: 'sector', center: [2.5, 1.5, from], rim: [3, 1.5, from], normal: [0, 0, 1], sweepDegrees: 360 }, height: 9 })).ok).toBe(true);
    expect((await combine(meshVerbContext(mesh), { other: pin })).ok).toBe(true);
    return mesh;
}
const topOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()]
    .find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - TOP) < 1e-9))!;
/** The block without the pin, its top moved by `d`. */
const plain = (d: number): number => {
    const top = TOP + d;
    return DEPTH * (top <= 3 ? 6 * top : 18 + ((6 + 9 - top) / 2) * (top - 3));
};
const AREA = { square: 1, round: Math.PI / 4 };

async function pushed(mesh: HalfEdgeMesh, distance: number): Promise<number> {
    expect(topOf(mesh).innerLoops).toHaveLength(1);
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: topOf(mesh).id, distance });
    expect(r.error).toBeUndefined();
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(mesh).volume!;
}

describe.each(['square', 'round'] as const)('push a chamfered block\'s top with a %s hole in it', (shape) => {
    // Pushed out 3, the chamfer's plane runs over the hole, which it opens at z = 6.5 on the axis.
    it.each([[-0.5, 3.5], [-1.2, 2.8], [-2, 2], [0.5, 4.5], [1.5, 5.5], [3, 6.5]])('through, by %d', async (d, height) => {
        expect(await pushed(await block(shape, subtract, -1), d)).toBeCloseTo(plain(d) - AREA[shape] * height, 9);
    }, 60_000);

    it.each([[-1.2, 0.3], [-2, 0], [3, 4]])('1.5 deep, by %d', async (d, deep) => {
        expect(await pushed(await block(shape, subtract, 2.5), d)).toBeCloseTo(plain(d) - AREA[shape] * deep, 9);
    }, 60_000);
});

describe.each(['square', 'round'] as const)('push a chamfered block\'s top with a %s pin standing in it', (shape) => {
    it.each([-1.2, -2])('by %d: the pin stays, and stands on the pushed face', async (d) => {
        expect(await pushed(await block(shape, unite, 2.5), d)).toBeCloseTo(plain(d) + AREA[shape] * (7.5 - d), 9);
    }, 60_000);
});

describe('push the flat side of a round bar\'s segment, with a pin standing in it, down into a bore', () => {
    // The bar runs along y, radius 2; what is left of it is z ≤ −1, and a round bore, 0.15 in radius about z = −1.45, runs through it (ABC 00066815).
    const LENGTH = 3, RADIUS = 2, PIN_TOP = 1, BORE = 0.15;
    /** The part of a circle of `radius` past a chord `h` from its center. */
    const segment = (radius: number, h: number): number => radius ** 2 * Math.acos(h / radius) - h * Math.sqrt(radius ** 2 - h ** 2);
    const box = (x: number, y: [number, number], z: [number, number]): HalfEdgeMesh => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [[-x, z[0]], [x, z[0]], [x, z[1]], [-x, z[1]]].map(([a, c]) => new Vector3(a, y[0], c)), y[0] - y[1]);
        return mesh;
    };
    it('the bar\'s wall keeps its radius, and the bore opens', async () => {
        const mesh = new HalfEdgeMesh(), bore = new HalfEdgeMesh();
        // Its round wall in two halves, from one edge of the flat side down to z = −2 and up to the other.
        const arc = (startAngle: number) => ({ type: 'arc', center: [0, 0, 0], normal: [0, -1, 0], radius: RADIUS, startAngle, sweepAngle: -Math.PI / 3, refAxis: [0, 0, -1] }) as const;
        const corners = [[Math.sqrt(3), -1], [0, -RADIUS], [-Math.sqrt(3), -1]].map(([x, z]) => new Vector3(x, 0, z));
        addCurvedPolygonPrismShell(mesh, corners, [arc(Math.PI / 3), arc(0), { type: 'line' }], LENGTH);
        expect((await cuboid(meshVerbContext(bore), { base: { kind: 'sector', center: [0, -1, -1.45], rim: [BORE, -1, -1.45], normal: [0, 1, 0], sweepDegrees: 360 }, height: 5 })).ok).toBe(true);
        expect((await subtract(meshVerbContext(mesh), { other: bore })).ok).toBe(true);
        expect((await unite(meshVerbContext(mesh), { other: box(0.3, [1, 2], [-1.1, PIN_TOP]) })).ok).toBe(true);
        const side = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1 && mesh.getFaceHalfEdges(f, 'outer').every((h) => h.curve.type === 'line') && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z + 1) < 1e-9))!;
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: side.id, distance: -0.4 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The part of the bore above the pushed face is still there under the pin.
        const above = segment(BORE, 0.05);
        const expected = LENGTH * (segment(RADIUS, 1.4) - (Math.PI * BORE ** 2 - above)) + 0.6 * (PIN_TOP + 1.4) - above;
        expect(computeMassProperties(mesh).volume!).toBeCloseTo(expected, 6);
    }, 60_000);
});

// A straight prism or shaft would let go of the wall that leans.
describe('push a face with a hole past where the wall that leans beside it runs out', () => {
    // A tube's end, its outer rim chamfered 1 × 1 (ABC-0007 00071409): the prism left the chamfer standing round the cut.
    it('a tube\'s end in past the chamfer round it: the chamfer goes (`RoundEndPast`)', async () => {
        const mesh = new HalfEdgeMesh();
        const tip = new HalfEdgeMesh(), bore = new HalfEdgeMesh();
        for (const [m, radius, z, height] of [[mesh, 4, 0, 5], [tip, 4, 5, 1], [bore, 2, -1, 9]] as const) {
            expect((await cuboid(meshVerbContext(m), { base: { kind: 'sector', center: [0, 0, z], rim: [radius, 0, z], normal: [0, 0, 1], sweepDegrees: 360 }, height })).ok).toBe(true);
        }
        // The tip's upper rim drawn in to radius 3 makes its wall the chamfer.
        const rim = [...tip.halfEdges.values()].find((h) => h.curve.type === 'arc' && h.vertex.position.z === 6)!;
        rim.vertex.position.multiply(new Vector3(0.75, 0.75, 1));
        setEdgeCurve(rim, { ...(rim.curve as ArcCurve), radius: 3 });
        expect((await unite(meshVerbContext(mesh), { other: tip })).ok).toBe(true);
        expect((await subtract(meshVerbContext(mesh), { other: bore })).ok).toBe(true);
        expect(computeMassProperties(mesh).volume!).toBeCloseTo(Math.PI * (16 * 5 + 37 / 3 - 4 * 6), 6);
        const end = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 6) < 1e-9))!;
        expect((await pushFaceVerb(meshVerbContext(mesh), { faceId: end.id, distance: -2 })).ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(mesh).volume!).toBeCloseTo(Math.PI * (16 - 4) * 4, 6);
    }, 60_000);

    // A frame whose opening is beveled, half a unit out for each unit up (ABC-0007 00075056): pulled out by 2 the bevels
    // reach the frame's edge, 1 away on the three sides it is centered on. `width` 9 leaves the fourth side 2 away.
    const frame = async (width: number): Promise<{ mesh: HalfEdgeMesh; front: string }> => {
        const mesh = new HalfEdgeMesh(), opening = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [[0, 0], [width, 0], [width, 2], [0, 2]].map(([x, z]) => new Vector3(x, 0, z)), -8);
        addPolygonPrismShell(opening, [[2, 2], [6, 2], [6, 6], [2, 6]].map(([x, y]) => new Vector3(x, y, -1)), 5);
        expect((await subtract(meshVerbContext(mesh), { other: opening })).ok).toBe(true);
        for (const v of mesh.vertices.values()) {
            const { x, y, z } = v.position;
            if (z === 2 && x > 0 && x < width && y > 0 && y < 8) v.position.set(4 + (x - 4) * 1.5, 4 + (y - 4) * 1.5, z);
        }
        const front = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 2))!;
        expect(front.innerLoops).toHaveLength(1);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        return { mesh, front: front.id };
    };

    /** What a frame `width` wide grows by when pulled out by `d`: its outline's prism less the opening's frustum, and past 2 the strip left beside it. */
    const growth = (width: number, d: number): number => {
        const half = (t: number): number => 3 + t / 2, first = Math.min(d, 2);
        const square = (8 / 3) * (half(first) ** 3 - 27);
        return width * 8 * first - square + (d > 2 ? 8 * ((width - 8) * (d - 2) - (d - 2) ** 2 / 4) : 0);
    };

    it.each([[8, 1.5], [8, 2], [9, 1.5], [9, 2], [9, 3], [9, 4]])('a frame %d wide out by %d, its beveled opening opening on in its planes', async (width, d) => {
        const { mesh, front } = await frame(width);
        const before = computeMassProperties(mesh).volume!;
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: front, distance: d });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(mesh).volume! - before).toBeCloseTo(growth(width, d), 6);
    }, 60_000);

    it.each([[8, 2], [9, 4]])('a frame %d wide out past where its opening has taken the whole face, at %d: refused, that its stop', async (width, last) => {
        const { mesh, front } = await frame(width);
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: front, distance: last + 0.5 });
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops).toHaveLength(1);
        expect(r.error!.stops![0]).toBeCloseTo(last, 9);
    }, 60_000);
});
