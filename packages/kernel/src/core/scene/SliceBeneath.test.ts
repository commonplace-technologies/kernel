/**
 * A flat top pushed in past the chamfer and the riser beside it to a round
 * wall: the face goes on as one flat cut across the part, unless a ledge or
 * the crown of the round wall below faces the way it does (`sliceBeneath`).
 * Every shape is a profile in x and z drawn out 6 in y.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readStep } from '../../../../kernel-step/src/stepApi';
import { loadKernel, offset } from '../../kernel/index';
import { addCuboidShell, addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { meshOf } from '../half-edge/ModelTable';
import { validateMesh } from '../half-edge/MeshValidator';
import { draw, meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';
import { subtract } from '../verbs/combineVerb';
import { runsIntoRounding, sliceBeneath } from './SliceBeneath';

beforeAll(async () => { await loadKernel(); }, 60_000);

type At = [number, number];
const LENGTH = 6;

/** The profile through `points`, straight but for the side after point `round.after`, an arc about `round.center` turning `round.turn`. */
function bar(points: At[], round: { after: number; center: At; turn: 1 | -1 }): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh(), normal = new Vector3(0, -1, 0);
    const corners = points.map(([x, z]) => new Vector3(x, 0, z));
    const curves = corners.map((from, i): EdgeCurveJSON => {
        if (i !== round.after) return { type: 'line' };
        const center = new Vector3(round.center[0], 0, round.center[1]);
        const a = from.clone().sub(center), b = corners[(i + 1) % corners.length].clone().sub(center), radius = a.length();
        const turned = Math.atan2(a.clone().cross(b).dot(normal), a.dot(b));
        const sweepAngle = turned * round.turn > 0 ? turned : turned + round.turn * 2 * Math.PI;
        const [center3, normal3, refAxis] = [center, normal, a.multiplyScalar(1 / radius)].map((v) => v.toArray() as [number, number, number]);
        return { type: 'arc', center: center3, normal: normal3, radius, startAngle: 0, sweepAngle, refAxis };
    });
    addCurvedPolygonPrismShell(mesh, corners, curves, LENGTH);
    return mesh;
}
const topOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 4) < 1e-9))!;

/** The area of the profile the push takes away, or the code it is refused with, the mesh unchanged. */
async function taken(mesh: HalfEdgeMesh, depth: number): Promise<number | string> {
    const before = computeMassProperties(mesh).volume!;
    const done = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [topOf(mesh).id], distance: -depth });
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    const after = computeMassProperties(mesh).volume!;
    if (!done.ok) expect(after).toBe(before);
    return done.ok ? (before - after) / LENGTH : done.error.code;
}

describe('past a chamfer and a riser', () => {
    /** The chamfer from (4, 4) to (5, 3.5), the riser below it to z = 3. */
    const CHAMFER = 4.5 * 0.5;

    it('onto a cove: the cut runs out to it', async () => {
        const mesh = bar([[0, 0], [8, 0], [8, 2], [6, 2], [5, 3], [5, 3.5], [4, 4], [0, 4]], { after: 3, center: [6, 3], turn: -1 });
        // Below z = 3 the cove, x = 6 - sqrt(1 - (z - 3)^2), is 1 round.
        const h = 0.2, cove = 6 * h - (h * Math.sqrt(1 - h * h) + Math.asin(h)) / 2;
        expect(await taken(mesh, 1.2)).toBeCloseTo(CHAMFER + 5 * 0.5 + cove, 9);
    });

    it('through a window under the face: its head goes with the piece', async () => {
        const mesh = bar([[0, 0], [8, 0], [8, 2], [6, 2], [5, 3], [5, 3.5], [4, 4], [0, 4]], { after: 3, center: [6, 3], turn: -1 });
        const window = new HalfEdgeMesh();
        addCuboidShell(window, { min: new Vector3(1, -LENGTH - 1, 1), max: new Vector3(2, 1, 3.25) });
        expect((await subtract(meshVerbContext(mesh), { other: window })).ok).toBe(true);
        const h = 0.2, cove = 6 * h - (h * Math.sqrt(1 - h * h) + Math.asin(h)) / 2;
        expect(await taken(mesh, 1.2)).toBeCloseTo(CHAMFER + 5 * 0.5 + cove - 0.45, 9);
    });

    it('past a hole under the face: the hole goes with the piece', async () => {
        const mesh = bar([[0, 0], [8, 0], [8, 1], [7, 1], [5, 3], [5, 3.5], [4, 4], [0, 4]], { after: 3, center: [7, 3], turn: -1 });
        const drill = new HalfEdgeMesh();
        expect((await draw.cuboid(meshVerbContext(drill), { base: { kind: 'sector', center: [2, -LENGTH - 1, 3.2], rim: [2.2, -LENGTH - 1, 3.2], normal: [0, 1, 0], sweepDegrees: 360 }, height: LENGTH + 2 })).ok).toBe(true);
        expect((await subtract(meshVerbContext(mesh), { other: drill })).ok).toBe(true);
        // The hole ends at z = 3; the cut at 2.8 is below it, on the cove x = 7 - sqrt(4 - (z - 3)^2).
        const h = 0.2, cove = 7 * h - (h * Math.sqrt(4 - h * h) + 4 * Math.asin(h / 2)) / 2;
        expect(await taken(mesh, 1.2)).toBeCloseTo(CHAMFER + 5 * 0.5 + cove - Math.PI * 0.04, 9);
    });

    it('past the ledge the cove runs into: refused, the ledge holds its plane', async () => {
        const mesh = bar([[0, 0], [8, 0], [8, 2], [6, 2], [5, 3], [5, 3.5], [4, 4], [0, 4]], { after: 3, center: [6, 3], turn: -1 });
        expect(await taken(mesh, 2.5)).toBe('too-far');
    });

    const crowned = (): HalfEdgeMesh => bar([[0, 0], [8, 0], [8, 2], [5, 2.5], [5, 3.5], [4, 4], [0, 4]], { after: 2, center: [6.375, 1.5], turn: 1 });
    it.each([0.6, 1.3])('down the riser by %f, the round wall that stands beside it lower down left as it is', async (depth) => {
        expect(await taken(crowned(), depth)).toBeCloseTo(CHAMFER + 5 * (depth - 0.5), 9);
    });

    it('past the foot of the riser: refused, the crown of the round wall is not cut off', async () => {
        expect(await taken(crowned(), 1.7)).toBe('too-far');
    });

    it('beside a ball corner: not cut to find out (OCCT box-filleted)', async () => {
        const read = await readStep(new Uint8Array(readFileSync(join(process.cwd(), 'test-models/import/step/occt/box-filleted.step'))));
        const mesh = meshOf(read.bodies[0].model), carve = vi.spyOn(HalfEdgeMesh.prototype, 'clone');
        const top = [...mesh.faces.values()].find((f) => runsIntoRounding(mesh, f))!;
        expect(sliceBeneath(mesh, top, -1)).toBe(false);
        // The cut is tried on a copy of the part.
        expect(carve).not.toHaveBeenCalled();
        carve.mockRestore();
    });
});

describe('a ledge with a wall standing above it', () => {
    it('is told from the edges alone, before anything is cut', () => {
        const mesh = bar([[0, 0], [6, 0], [6, 4], [3, 4], [3, 6], [0, 6]], { after: -1, center: [0, 0], turn: 1 });
        const cut = vi.spyOn(HalfEdgeMesh.prototype, 'clone');
        try {
            expect(sliceBeneath(mesh, topOf(mesh), -1)).toBe(false);
            expect(cut).not.toHaveBeenCalled();
        } finally { cut.mockRestore(); }
    });
});
