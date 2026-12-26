/**
 * DeepCAD 0092-00926715 (corpus): a hole's wall pushed into the material
 * further than the plate around it holds. The wall of a hole drawn in a
 * profile and pushed up is one `ruled` face, a band closed round its
 * axis by its seam. Its slide is the only push it has: its outline runs
 * up the seam and back, so it bounds no area for a carve to sweep. The
 * slide grew the hole through the plate's side, the result was invalid
 * (the hole's rim crossing the plate's outline), and the push fell
 * through to a carve that could not be built (`cannot-build`).
 * It was then refused as too far (plan 101 Q8). On 2026-12-07 the owner
 * reversed that refusal: the hole breaks out through the plate's side as
 * a notch, as the same hole cut by a taller cylinder (a wall in pieces)
 * already did, so the result no longer depends on how the hole was made.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { loadExactBooleanEngine, meshDifference } from '../bsp/MeshBoolean';
import { emptyRefitReport } from '../bsp/RefitReportStart';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { closedBandReach } from '../half-edge/ClosedBandReach';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { applyPlaneMove } from '../half-edge/PlaneResolve';
import { loadKernel } from '../kernelLoad';
import { planFaceExtend } from '../scene/OffsetCore';
import { pushFaceVerb } from './offsetVerb';
import { draw, unite } from '../kernelApi';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactBooleanEngine()]);
}, 60_000);

let refusals = 0;
beforeEach(() => {
    refusals = 0;
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => { refusals++; });
});
afterEach(() => { _resetMeshPostconditionGate(); });

const SIZE = 10;
const THICK = 2;
const R = 2;
/** How much plate stands between the hole and the plate's +x side. */
const GAP = 1;

/** A plate with a round hole `GAP` from its +x side: a cylinder as tall as the plate Subtracted (the exact Boolean, as Bake Subtract runs it), as DeepCAD's replay cuts one. */
async function plateWithHole(): Promise<{ ctx: MeshHostContext; mesh: HalfEdgeMesh; wall: Face }> {
    const plate = new HalfEdgeMesh();
    addCuboidShell(plate, { min: new Vector3(0, 0, 0), max: new Vector3(SIZE, SIZE, THICK) });
    const cylinder = new HalfEdgeMesh();
    const { face: disc } = cylinder.makeCircleEdge(new Vector3(SIZE - GAP - R, SIZE / 2, 0), R, new Vector3(0, 0, 1));
    const base = disc.outerLoop!.twin!;
    cylinder.extrudeFace(disc, THICK);
    // A closed cutter: the exact engine takes closed solids only (no BSP fallback since 2026-12-18).
    closeBottomFromNullFaceLoop(cylinder, base);
    const cut = meshDifference(plate, cylinder, { refitCurvedFaces: true, refitReport: emptyRefitReport(), exactFirst: true });
    if (!cut.ok) throw new Error('the cut was refused');
    const mesh = cut.mesh;
    const ctx = meshVerbContext(mesh);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    // The hole's wall: the face its own seam runs through.
    const walls = [...mesh.faces.values()].filter((f) => mesh.getFaceHalfEdges(f).some((h) => h.twin?.face === f));
    expect(walls).toHaveLength(1);
    expect(walls[0].surface.kind).toBe('ruled');
    return { ctx, mesh, wall: walls[0] };
}

/** A cylinder of radius `r` on the hole's axis, from `z0` up `h`. */
function rod(r: number, z0: number, h: number): HalfEdgeMesh {
    const c = new HalfEdgeMesh();
    const { face: disc } = c.makeCircleEdge(new Vector3(SIZE - GAP - R, SIZE / 2, z0), r, new Vector3(0, 0, 1));
    const base = disc.outerLoop!.twin!;
    c.extrudeFace(disc, h);
    closeBottomFromNullFaceLoop(c, base);
    return c;
}

/** The plate less a cylinder of radius `r` on the hole's axis, taller than the plate. */
async function taller(r: number): Promise<HalfEdgeMesh> {
    const plate = new HalfEdgeMesh();
    addCuboidShell(plate, { min: new Vector3(0, 0, 0), max: new Vector3(SIZE, SIZE, THICK) });
    const cut = meshDifference(plate, rod(r, -0.5, THICK + 1), { refitCurvedFaces: true, refitReport: emptyRefitReport(), exactFirst: true });
    if (!cut.ok) throw new Error('the reference cut was refused');
    return cut.mesh;
}

/** The hole's radius: every vertex of the wall is on it. */
function radius(mesh: HalfEdgeMesh, wall: Face): number {
    const p = mesh.getFaceVertices(wall)[0].position;
    return Math.hypot(p.x - (SIZE - GAP - R), p.y - SIZE / 2);
}

describe('a hole wall pushed past the plate around it (DeepCAD 0092-00926715)', () => {
    it('within the plate: the hole grows', async () => {
        const { ctx, mesh, wall } = await plateWithHole();
        const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: -GAP / 2 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(radius(mesh, mesh.faces.get(wall.id)!)).toBeCloseTo(R + GAP / 2, 9);
    });

    it('through the side: the hole breaks out as a notch, as the same hole cut by a taller cylinder does', async () => {
        const { ctx, mesh, wall } = await plateWithHole();
        const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: -2 * GAP });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(refusals).toBe(0);
        // The plate less a disc of radius R + 2·GAP whose center is GAP + R from the side.
        const notched = await taller(R + 2 * GAP);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(computeMassProperties(notched).volume ?? Number.NaN, 6);
    });

    it('the same push on a hole cut by a cylinder taller than the plate gives the same notch', async () => {
        const plate = new HalfEdgeMesh();
        addCuboidShell(plate, { min: new Vector3(0, 0, 0), max: new Vector3(SIZE, SIZE, THICK) });
        const cut = meshDifference(plate, rod(R, -0.5, THICK + 1), { refitCurvedFaces: true, refitReport: emptyRefitReport(), exactFirst: true });
        if (!cut.ok) throw new Error('the cut was refused');
        const mesh = cut.mesh;
        const wall = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).some((h) => h.twin?.face === f))!;
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: wall.id, distance: -2 * GAP });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(computeMassProperties(await taller(R + 2 * GAP)).volume ?? Number.NaN, 6);
    });

    it('its two rims a rounding apart in radius, as an imported hole has them, it breaks out the same (ABC 00062379)', async () => {
        const { ctx, mesh, wall } = await plateWithHole();
        const rim = mesh.getFaceHalfEdges(wall).find((h) => h.curve.type === 'arc')!;
        setEdgeCurve(rim, { ...rim.curve as ArcCurve, radius: R * (1 + 2 * Number.EPSILON) });
        const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: -2 * GAP });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(computeMassProperties(await taller(R + 2 * GAP)).volume ?? Number.NaN, 6);
    });

    it('a shrinking push past the reach is still refused, the model unchanged', async () => {
        // Pulled out past its radius, the hole would close past its axis: no ring describes that.
        const { ctx, mesh, wall } = await plateWithHole();
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: 3 * R });
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops).toHaveLength(1);
        expect(r.error?.stops?.[0]).toBeCloseTo(R, 9);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        // The stop it names fills the plate back in.
        const filled = await pushFaceVerb(ctx, { faceId: wall.id, distance: r.error!.stops![0] });
        expect(filled.error).toBeUndefined();
        expect(computeMassProperties(mesh).volume).toBeCloseTo(SIZE * SIZE * THICK, 6);
    });

    it('the reach, halved on the moved part, is the one halving with the whole check finds', async () => {
        const { mesh, wall } = await plateWithHole();
        const before = JSON.stringify(mesh.toJSON());
        const plan = planFaceExtend(mesh, wall)!;
        expect(plan).not.toBeNull();
        let ok = 0;
        let bad = -2 * GAP;
        for (let i = 0; i < 20; i++) {
            const t = (ok + bad) / 2;
            applyPlaneMove(plan, t);
            const valid = validateMesh(mesh, '+1', { expectClosed: true }).length === 0;
            applyPlaneMove(plan, 0);
            if (valid) ok = t;
            else bad = t;
        }
        expect(closedBandReach(mesh, wall, plan, -2 * GAP, true)).toBe(ok);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

describe('a round boss pulled out past a wall beside it', () => {
    it('grows into the wall and joins it, exactly', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] }, height: 1 });
        const fin = new HalfEdgeMesh();
        await draw.cuboid(meshVerbContext(fin), { base: { kind: 'rectangle', corners: [[7, 0, 1], [8, 0, 1], [8, 10, 1], [7, 10, 1]] }, height: 3 });
        const post = new HalfEdgeMesh();
        await draw.cuboid(meshVerbContext(post), { base: { kind: 'sector', center: [5, 5, 1], rim: [6, 5, 1], normal: [0, 0, 1], sweepDegrees: 360 }, height: 3 });
        expect((await unite(ctx, { other: fin })).ok).toBe(true);
        expect((await unite(ctx, { other: post })).ok).toBe(true);
        const wall = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).some((h) => h.twin?.face === f))!;
        // Radius 1 to 3.5: past the fin, which starts 2 from the axis.
        const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: 2.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Plate, fin, and the post at radius 3.5 less the part of it inside the fin (|x − 5| in [2, 3]).
        const strip = (u: number) => u * Math.sqrt(3.5 ** 2 - u * u) + 3.5 ** 2 * Math.asin(u / 3.5);
        const overlap = (strip(3) - strip(2)) * 3;
        expect(computeMassProperties(mesh).volume).toBeCloseTo(100 + 30 + Math.PI * 3.5 ** 2 * 3 - overlap, 6);
    });
});
