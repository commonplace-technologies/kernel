/**
 * For a revolve: a profile across its axis is revolved
 * as one closed shell for each side of the axis (`RevolveAcrossAxis.ts`).
 * Past half a turn the side beyond the axis sweeps back into the near
 * side's, and the verb unites the two before it commits; at half a turn
 * or less they only touch, and stay two. Before, the two were committed
 * as they were and the volume counted the overlap twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { findSolidShells } from '../half-edge/DisjointShells';
import { madeShellsOverlap } from '../half-edge/ShellOverlap';
import { FRAMES, P, type Frame } from '../half-edge/PlaneResolve.testutil';
import { revolveVerb } from './revolveVerb';
import { activeMesh } from './VerbCore';

vi.setConfig({ testTimeout: 120_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

/**
 * The rectangle x ∈ [−1, 2], z ∈ [0, 1] (y = 0) revolved `degrees` about
 * the z axis, in frame `f`. The near side (radius 2) sweeps the angles
 * [0, θ], the far side (radius 1) [π, π + θ]. Past half a turn they
 * share 2(θ − π) of angle, at the far side's radius: the union's volume
 * is 2θ + θ/2 − (θ − π) (the height is 1).
 */
const unionVolume = (theta: number) => 2 * theta + theta / 2 - Math.max(0, theta - Math.PI);

describe.each(FRAMES)('a revolve across its axis — $name', (f: Frame) => {
    it.each([
        { degrees: 90, shells: 2 },
        { degrees: 180, shells: 2 },
        { degrees: 270, shells: 1 },
        { degrees: 360, shells: 1 },
    ])('$degrees°: $shells closed shell(s), none overlapping, the union\'s volume', async ({ degrees, shells }) => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const vs = ([[-1, 0, 0], [2, 0, 0], [2, 0, 1], [-1, 0, 1]] as const).map(([x, y, z]) => mesh.addVertex(P(f, x, y, z)));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4], i < 3);
        const profile = [...mesh.faces.values()].at(-1)!;
        const r = await revolveVerb(ctx, {
            profile: { kind: 'face', faceId: profile.id },
            axis: { from: P(f, 0, 0, 0).toArray() as [number, number, number], to: P(f, 0, 0, 1).toArray() as [number, number, number] },
            degrees,
        });
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(findSolidShells(mesh).solids.length).toBe(shells);
        expect(madeShellsOverlap(mesh, new Set(mesh.faces.keys()))).toEqual([]);
        expect(computeSignedVolume(mesh) / f.s ** 3).toBeCloseTo(unionVolume((degrees * Math.PI) / 180), 6);
    });
});

/**
 * An L (x ∈ [0, 3] for z ∈ [0, 1], x ∈ [0, 1] up to z = 3, in the plane
 * y = 0) turned about its inner edge x = 1, z ∈ [1, 3], whose line also
 * crosses the bottom arm at (1, 0, 0). The outline meets the axis along
 * that edge and at that one point: two places, one piece on each side.
 * The left piece sweeps a cylinder of radius 1 and height 3, the right
 * one of radius 2 and height 1; past half a turn they share radius 1 over
 * the height 1.
 */
describe.each(FRAMES)('an L turned about its own inner edge — $name', (f: Frame) => {
    const lVolume = (theta: number) => (3 * theta) / 2 + (4 * theta) / 2 - Math.max(0, theta - Math.PI);
    it.each([
        { degrees: 90, shells: 2 },
        { degrees: 360, shells: 1 },
    ])('$degrees°: built, $shells closed shell(s), the union\'s volume', async ({ degrees, shells }) => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const corners = [[0, 0, 0], [3, 0, 0], [3, 0, 1], [1, 0, 1], [1, 0, 3], [0, 0, 3]] as const;
        const vs = corners.map(([x, y, z]) => mesh.addVertex(P(f, x, y, z)));
        for (let i = 0; i < vs.length; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % vs.length], i < vs.length - 1);
        const profile = [...mesh.faces.values()].at(-1)!;
        const r = await revolveVerb(ctx, {
            profile: { kind: 'face', faceId: profile.id },
            axis: { from: P(f, 1, 0, 1).toArray() as [number, number, number], to: P(f, 1, 0, 3).toArray() as [number, number, number] },
            degrees,
        });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(findSolidShells(mesh).solids.length).toBe(shells);
        expect(computeSignedVolume(mesh) / f.s ** 3).toBeCloseTo(lVolume((degrees * Math.PI) / 180), 6);
    });
});

it('a tool-fuzz profile on the ground turned about its own edge, whose line crosses it once more: built', async () => {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const corners = [
        [-5.500000000000001, -2.5, 0], [4.000000000000001, -1, 0], [3.8326129851051194, 0.060117761000914816, 0],
        [-2.472834185995638, 0.414416642872435, 0], [-5.097472924187727, 0, 0], [-4.902472348731297, 0.710725781597779, 0],
        [-5.980090866728799, 0.540575489282384, 0],
    ] as const;
    const vs = corners.map(([x, y, z]) => mesh.addVertex(new Vector3(x, y, z)));
    for (let i = 0; i < vs.length; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % vs.length], i < vs.length - 1);
    const profile = [...mesh.faces.values()].at(-1)!;
    const r = await revolveVerb(ctx, {
        profile: { kind: 'face', faceId: profile.id },
        axis: { from: [-5.097472924187727, 0, 0], to: [-4.902472348731297, 0.710725781597779, 0] },
        degrees: 90,
    });
    expect(r.error).toBeUndefined();
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    expect(findSolidShells(mesh).solids.length).toBe(2);
});

/**
 * A U (x ∈ [−2, 2], z ∈ [0, 3], its notch x ∈ [−1, 1] down to z = 1, in
 * the plane y = 0) turned about the line z = 2 along x, which crosses both
 * arms: the outline meets the axis four times. Above the axis the arms'
 * tops (x ∈ [−2, −1] and [1, 2], one unit high); below it the U's base,
 * two units deep, less the notch's foot, one unit deep and two wide. A
 * full turn sweeps 16π − 2π below, the notch's foot a hollow inside it
 * (the solid's second shell), and the arms sweep inside it; through a
 * quarter turn the arms stand apart from the base: θ/2 · (2 + 14).
 */
describe.each(FRAMES)('a U whose arms its axis crosses — $name', (f: Frame) => {
    const uVolume = (theta: number) => (theta >= 2 * Math.PI ? 14 * Math.PI : (theta / 2) * 16);
    it.each([
        { degrees: 90, shells: 3 },
        { degrees: 360, shells: 2 },
    ])('$degrees°: built, $shells closed shell(s), the solid of revolution\'s volume', async ({ degrees, shells }) => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const corners = [[-2, 0, 0], [2, 0, 0], [2, 0, 3], [1, 0, 3], [1, 0, 1], [-1, 0, 1], [-1, 0, 3], [-2, 0, 3]] as const;
        const vs = corners.map(([x, y, z]) => mesh.addVertex(P(f, x, y, z)));
        for (let i = 0; i < vs.length; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % vs.length], i < vs.length - 1);
        const profile = [...mesh.faces.values()].at(-1)!;
        const r = await revolveVerb(ctx, {
            profile: { kind: 'face', faceId: profile.id },
            axis: { from: P(f, -5, 0, 2).toArray() as [number, number, number], to: P(f, 5, 0, 2).toArray() as [number, number, number] },
            degrees,
        });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(findSolidShells(mesh).solids.length).toBe(shells);
        expect(computeSignedVolume(mesh) / f.s ** 3).toBeCloseTo(uVolume((degrees * Math.PI) / 180), 6);
    });
});

/**
 * A U (x ∈ [0, 2], z ∈ [0, 3], its notch x ∈ [1, 2], z ∈ [1, 2], in the
 * plane y = 0) turned about the line x = 2, along which both its prongs
 * end: the outline meets the axis along two stretches, with the notch
 * between them. Its solid of revolution is the outer run's less the
 * notch's (a hollow inside it on a full turn): by Pappus's centroid
 * theorem θ · (6 · 1 − 1 · ½). Before, the revolve built one shell whose
 * stations each kept their own copy of the corners on the axis, joined by
 * edges of no length, with the wrong volume.
 */
describe.each(FRAMES)('a U whose prongs end on its axis — $name', (f: Frame) => {
    it.each([
        { degrees: 90, shells: 1, up: 1 },
        { degrees: 90, shells: 1, up: -1 },
        { degrees: 200, shells: 1, up: 1 },
        { degrees: 360, shells: 2, up: 1 },
    ])('$degrees° (axis $up): built, $shells closed shell(s), the solid of revolution\'s volume', async ({ degrees, shells, up }) => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const corners = [[0, 0, 0], [2, 0, 0], [2, 0, 1], [1, 0, 1], [1, 0, 2], [2, 0, 2], [2, 0, 3], [0, 0, 3]] as const;
        const vs = corners.map(([x, y, z]) => mesh.addVertex(P(f, x, y, z)));
        for (let i = 0; i < vs.length; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % vs.length], i < vs.length - 1);
        const profile = [...mesh.faces.values()].at(-1)!;
        const [from, to] = up > 0 ? [P(f, 2, 0, 0), P(f, 2, 0, 3)] : [P(f, 2, 0, 3), P(f, 2, 0, 0)];
        const r = await revolveVerb(ctx, {
            profile: { kind: 'face', faceId: profile.id },
            axis: { from: from.toArray() as [number, number, number], to: to.toArray() as [number, number, number] },
            degrees,
        });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(findSolidShells(mesh).solids.length).toBe(shells);
        expect(computeSignedVolume(mesh) / f.s ** 3).toBeCloseTo(((degrees * Math.PI) / 180) * 5.5, 6);
    });
});
