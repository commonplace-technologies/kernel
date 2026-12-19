/**
 * Kernel issue 262, for a revolve: a profile across its axis is revolved
 * as one closed shell for each side of the axis (`RevolveAcrossAxis.ts`).
 * Past half a turn the side beyond the axis sweeps back into the near
 * side's, and the verb unites the two before it commits; at half a turn
 * or less they only touch, and stay two. Before, the two were committed
 * as they were and the volume counted the overlap twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

describe.each(FRAMES)('a revolve across its axis (issue 262) — $name', (f: Frame) => {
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
