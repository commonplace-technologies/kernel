/**
 * A bore through a plate whose top is square to the bore's axis and whose
 * bottom is not: its wall is a cylinder with a circle for one rail and an
 * ellipse, the bottom's section, for the other. Its push was refused at
 * any distance (#949: DeepCAD 0057-00576154). The sweep now reads the wall
 * between two circles (`railPairAsCircles`).
 *
 * Ground truth: a cylinder cut square at one end and aslant through its
 * axis's foot at the other holds `π r² L`, `L` the axis from end to foot;
 * a push of the wall adds or takes the annulus over the same `L`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { draw, offset, subtract, validate } from '@commonplace-technologies/kernel';
import { computeMassProperties, meshVerbContext } from '../kernelApi';
import { kernelQuery } from './KernelQuery';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { findSolidShells } from './DisjointShells';
import { loadKernel } from '../kernelLoad';
import { railPairAsCircles } from './RailPairCircles';
import { sweepTrimmedRailFace } from '../bsp/TrimmedRailSweep';
import { Vector3 } from '../math/linear';
import type { RailPairValue } from '../math/RailPairEval';

const R = 0.5, TOP = 2, LEAN = 0.5;
const AXIS = [Math.sin(LEAN), 0, Math.cos(LEAN)] as const;
/** The bore's axis from the plate's top to its bottom. */
const L = TOP / Math.cos(LEAN);
/** A plate 6 wide and 6 deep, its top square to the axis through (0, 0, TOP). */
const PLATE = 6 * 6 * TOP;

async function prism(points: [number, number, number][], along: [number, number, number], length: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.line(ctx, { points: [...points, points[0]] })).ok).toBe(true);
    const q = kernelQuery(mesh);
    const f = q.faceIds()[0];
    const n = q.face(f)!.normal!;
    const s = Math.sign(n[0] * along[0] + n[1] * along[1] + n[2] * along[2]) || 1;
    expect((await offset(ctx, { mode: 'push', faceIds: [f], distance: s * length })).ok).toBe(true);
    return mesh;
}

/** The plate with a bore through it along the axis: square to it at the top, cut aslant by the bottom. */
async function bored(): Promise<{ mesh: HalfEdgeMesh; wall: string }> {
    const t = Math.tan(LEAN);
    const mesh = await prism([[-3, -3, -0.5], [3, -3, -0.5], [3, -3, TOP - 3 * t], [-3, -3, TOP + 3 * t]], [0, 1, 0], 6);
    const rod = new HalfEdgeMesh();
    const rc = meshVerbContext(rod);
    const start: [number, number, number] = [AXIS[0], 0, TOP + AXIS[2]];
    expect((await draw.circle(rc, { center: start, radius: R, normal: [...AXIS] })).ok).toBe(true);
    const disk = kernelQuery(rod).faceIds()[0];
    const n = kernelQuery(rod).face(disk)!.normal!;
    const down = -Math.sign(n[0] * AXIS[0] + n[2] * AXIS[2]) || -1;
    expect((await offset(rc, { mode: 'push', faceIds: [disk], distance: down * (L + 3) })).ok).toBe(true);
    expect((await subtract(meshVerbContext(mesh), { other: rod })).ok).toBe(true);
    // The plate's bottom cut off at z = 0 by a second Boolean: the bore's
    // foot is that plane's section, and its wall the face a Boolean leaves.
    const below = await prism([[-4, -4, -1], [4, -4, -1], [4, 4, -1], [-4, 4, -1]], [0, 0, 1], 1);
    expect((await subtract(meshVerbContext(mesh), { other: below })).ok).toBe(true);
    const after = kernelQuery(mesh);
    const walls = after.faceIds().filter((id) => !after.face(id)!.flat);
    expect(walls).toHaveLength(1);
    expect(after.face(walls[0])!.surface).toBe('trimmed-rail');
    return { mesh, wall: walls[0] };
}

beforeAll(async () => {
    await loadKernel();
});

describe('railPairAsCircles', () => {
    const axis = new Vector3(...AXIS);
    const u = new Vector3(0, 1, 0), v = new Vector3().crossVectors(u, axis);
    const circle = { type: 'arc' as const, center: new Vector3(0, 0, 0), normal: axis.clone(), radius: R, startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: u.clone() };
    const ellipse = { type: 'ellipse' as const, center: new Vector3(0, 0, 0), axisU: u.clone().multiplyScalar(R), axisV: v.clone().multiplyScalar(2 * R), startAngle: 0, sweepAngle: 2 * Math.PI };

    it('keeps two circles as they are, and refuses two ellipses', () => {
        const pair = { railA: circle, railB: { ...circle, center: axis.clone() } } as RailPairValue;
        expect(railPairAsCircles(pair, 1e-9)).toBe(pair);
        expect(railPairAsCircles({ railA: ellipse, railB: ellipse } as RailPairValue, 1e-9)).toBeNull();
    });
});

describe('a bore cut aslant at its foot', () => {
    it('holds the plate less the bore', async () => {
        const { mesh } = await bored();
        expect(computeMassProperties(mesh).volume).toBeCloseTo(PLATE - Math.PI * R * R * L, 9);
    });
});

// A push this near goes by the direct op; past the outline's limit (a slot
// across the bore, as in the DeepCAD part) it goes by the sweep, which
// refused this wall. The sweep alone, then. Pushed out of the solid, into
// the bore, the wall narrows it by the distance.
describe('the sweep of the wall of a bore cut aslant at its foot', () => {
    it.each([0.2, 0.4, -0.2, -0.4])('by %s narrows or widens it by that much', async (d) => {
        const { mesh, wall } = await bored();
        const r = sweepTrimmedRailFace(mesh, mesh.faces.get(wall)!, d);
        expect(r.ok, r.ok ? '' : `${r.reason}: ${r.detail}`).toBe(true);
        if (!r.ok) return;
        expect(validate(r.mesh, { expectClosed: true }).problems).toEqual([]);
        expect(findSolidShells(r.mesh).solids).toHaveLength(1);
        expect(computeMassProperties(r.mesh).volume).toBeCloseTo(PLATE - Math.PI * (R - d) * (R - d) * L, 9);
    }, 60_000); // About 12 s for 0.2 and 0.4: past a host's 5 s default.
});
