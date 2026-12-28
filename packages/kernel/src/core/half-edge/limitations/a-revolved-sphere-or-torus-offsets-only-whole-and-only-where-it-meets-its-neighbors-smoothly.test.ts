// Regression for docs/limitations/retired/a-revolved-sphere-or-torus-offsets-only-whole-and-only-where-it-meets-its-neighbors-smoothly.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeSignedVolume, computeEulerPoincareCounts } from '../MeshValidator';
import { revolveOpenProfile } from '../Revolve';
import { exactRevolutionWalls, revolveStations } from '../RevolveExact';
import { splitProfileSegments, type ProfileCurve } from '../RevolvePatch';
import { normalizeArcBasis } from '../EdgeCurve';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { loadHostPatchImpl } from '../HostPatchCore';
import { normalizeShellOrientation } from '../../commands/ShellOrientationNormalizer';
import { isPlaneResolveRejection, offsetFaceSet } from '../PlaneResolve';
import { loadRailSweep } from '../../scene/railSweepLoader';
import { loadKernel } from '../../kernelLoad';
import { meshVerbContext } from '../../commands/MeshHistory';
import { activeMesh } from '../../verbs/VerbCore';
import { drawEllipse } from '../../verbs/circleVerb';
import { revolveVerb } from '../../verbs/revolveVerb';
import { offsetWall } from '../OffsetWall';
import { offsetParams, offsetVerb, pushFaceVerb } from '../../verbs/offsetVerb';
import { planOffset } from '../OffsetPlan';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
    // The kernel's exact Boolean, which cuts a part of a turn at its ends.
    await loadRailSweep();
    await loadKernel();
}, 60_000);

/** An open profile in the xz-plane revolved about z (a full turn unless `sweep` says), as the tool does it. */
function revolve(points: Vector3[], curves: (ProfileCurve | null)[], sweep = 2 * Math.PI): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const axis = { origin: new Vector3(), direction: new Vector3(0, 0, 1) };
    const sp = splitProfileSegments(points, curves, false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
    exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[k + 1], curve })));
    normalizeShellOrientation(mesh);
    return mesh;
}

/** A hemisphere of radius 2 on a flat disc. */
const dome = () => revolve(
    [new Vector3(0, 0, 2), new Vector3(2, 0, 0), new Vector3(0, 0, 0)],
    [normalizeArcBasis({ type: 'arc', center: new Vector3(), normal: new Vector3(0, -1, 0), radius: 2, startAngle: Math.PI / 2, sweepAngle: -Math.PI / 2, refAxis: new Vector3(1, 0, 0) }), null],
);

const reasonOf = (fn: () => unknown): string | null => {
    try { fn(); } catch (e) { if (isPlaneResolveRejection(e)) return e.reason; throw e; }
    return null;
};

describe('regression: a revolved sphere or torus offsets only as a whole, and only where it meets its neighbors smoothly (ADR-028 R4 slice 6)', () => {
    it('a swept Bézier takes a wall (the fitted parallel of its profile, closed 2026-12-28); a sphere piece plans a push', () => {
        const mesh = dome();
        const before = JSON.stringify(mesh.toJSON());
        // Since the exactness work one sphere piece is pushed on its own, walled (`PatchPush`).
        const patch = [...mesh.faces.values()].find((f) => f.surface.kind === 'rational-bezier-bicubic-patch')!;
        expect(planOffset(mesh, patch, 0.2).kind).toBe('patch-push');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);

        const vase = revolve(
            [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0.8, 0, 2), new Vector3(0, 0, 2)],
            [null, { type: 'bezier-cubic', controls: [new Vector3(1, 0, 0), new Vector3(2, 0, 0.5), new Vector3(0.2, 0, 1.4), new Vector3(0.8, 0, 2)] }, null],
        );
        expect(reasonOf(() => offsetWall(vase, [...vase.faces.values()], -0.1))).toBeNull();
        expect(validateMesh(vase, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(vase).C).toBe(2);
    });

    // One piece of a swept Bézier is pushed as a freeform face is:
    // shifted rigidly along its normal, walled, or carved under. The
    // volume a shift adds is the distance times the piece's area seen
    // along the shift: linear in the distance, the same either way.
    it('one piece of a swept Bézier is shifted rigidly out or carved under in', async () => {
        const vase = revolve(
            [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0.8, 0, 2), new Vector3(0, 0, 2)],
            [null, { type: 'bezier-cubic', controls: [new Vector3(1, 0, 0), new Vector3(2, 0, 0.5), new Vector3(0.2, 0, 1.4), new Vector3(0.8, 0, 2)] }, null],
        );
        const v0 = computeSignedVolume(vase);
        const swept = [...vase.faces.values()].find((f) => f.surface.kind === 'rational-bezier-bicubic-patch')!;
        const added = async (d: number) => {
            expect(planOffset(vase, swept, d).kind).toBe(d > 0 ? 'patch-push' : 'composer-carve');
            const ctx = meshVerbContext(new HalfEdgeMesh());
            activeMesh(ctx).fromJSON(vase.toJSON());
            expect((await pushFaceVerb(ctx, { faceId: swept.id, distance: d })).error).toBeUndefined();
            const after = activeMesh(ctx);
            expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
            expect(computeEulerPoincareCounts(after).C).toBe(1);
            return computeSignedVolume(after) - v0;
        };
        const out = await added(0.1);
        expect(out).toBeGreaterThan(0);
        expect(await added(0.3)).toBeCloseTo(3 * out, 6);
        expect(await added(-0.1)).toBeCloseTo(-out, 6);
    }, 120_000);

    it('a dome takes a wall (the corner at its base solved on both surfaces) — closed by the exactness work', () => {
        const mesh = dome();
        offsetWall(mesh, [...mesh.faces.values()], -0.2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    // Closed 2026-12-27: a part of a turn takes as its wall's far side the
    // full turn of its offset profile, cut by its end caps' planes moved by
    // the distance, with the exact Boolean (`RevolvedHollow.cutToEnds`).
    // Each volume was checked against an independent integration of the
    // ball of radius 2 ± 0.2 cut by its base and end planes moved by 0.2
    // (by slices to 1e-6 for 180° and +0.2, on a grid to 1e-3 for the rest).
    it.each([
        [180, -0.2, 4.154293], [180, 0.2, 5.981178],
        [90, -0.2, 2.448584], [270, -0.2, 5.860002],
    ])('a dome turned %i° takes a wall of %f (its end caps meet the sphere at an angle)', (degrees, d, wall) => {
        const mesh = revolve(
            [new Vector3(0, 0, 2), new Vector3(2, 0, 0), new Vector3(0, 0, 0)],
            [normalizeArcBasis({ type: 'arc', center: new Vector3(), normal: new Vector3(0, -1, 0), radius: 2, startAngle: Math.PI / 2, sweepAngle: -Math.PI / 2, refAxis: new Vector3(1, 0, 0) }), null],
            (degrees * Math.PI) / 180,
        );
        offsetWall(mesh, [...mesh.faces.values()], d);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh).C).toBe(2);
        expect(computeSignedVolume(mesh)).toBeCloseTo(wall, 4);
    });

    it.each([[180, -0.2, 11.464051], [270, 0.2, 21.352904]])('a torus turned %i° takes a wall of %f', async (degrees, d, wall) => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        expect((await drawEllipse(ctx, { center: [3, 0, 0], axis: [1, 0, 0], secondRadius: 1, normal: [0, 1, 0] })).error).toBeUndefined();
        const disc = [...activeMesh(ctx).faces.values()][0];
        expect((await revolveVerb(ctx, { profile: { kind: 'face', faceId: disc.id }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees })).error).toBeUndefined();
        const mesh = activeMesh(ctx);
        offsetWall(mesh, [...mesh.faces.values()], d);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Checked on a grid to 1e-3 (a torus of radii 3 and 1 ± 0.2, cut by its end planes moved by 0.2).
        expect(computeSignedVolume(mesh)).toBeCloseTo(wall, 4);
    }, 60_000);

    // The whole solid moved in place: its copy at the distance, put in
    // its place. Volumes checked independently: a ball of radius 2 + d
    // above the plane z = -d (in closed form), a half of one beyond the
    // moved end plane y = -d, a torus of tube radius 1 + d (in closed
    // form), and a half of one beyond its moved end plane (Simpson's rule).
    const moveAll = async (mesh: HalfEdgeMesh, d: number) => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        activeMesh(ctx).fromJSON(mesh.toJSON());
        const r = await offsetVerb(ctx, offsetParams.parse({ mode: 'move', faceIds: [...activeMesh(ctx).faces.keys()], distance: d }));
        expect(r.error).toBeUndefined();
        const after = activeMesh(ctx);
        expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(after).C).toBe(1);
        return computeSignedVolume(after);
    };
    it.each([
        [360, -0.2, 10.187138], [360, 0.2, 25.333803],
        [180, -0.2, 4.223287], [180, 0.2, 14.358758],
    ])('a dome turned %i° moved in place by %f', async (degrees, d, volume) => {
        const mesh = revolve(
            [new Vector3(0, 0, 2), new Vector3(2, 0, 0), new Vector3(0, 0, 0)],
            [normalizeArcBasis({ type: 'arc', center: new Vector3(), normal: new Vector3(0, -1, 0), radius: 2, startAngle: Math.PI / 2, sweepAngle: -Math.PI / 2, refAxis: new Vector3(1, 0, 0) }), null],
            (degrees * Math.PI) / 180,
        );
        expect(await moveAll(mesh, d)).toBeCloseTo(volume, 5);
    }, 60_000);
    it.each([[360, -0.2, 37.899281], [180, 0.2, 44.447779]])('a torus turned %i° moved in place by %f', async (degrees, d, volume) => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        expect((await drawEllipse(ctx, { center: [3, 0, 0], axis: [1, 0, 0], secondRadius: 1, normal: [0, 1, 0] })).error).toBeUndefined();
        const disc = [...activeMesh(ctx).faces.values()][0];
        expect((await revolveVerb(ctx, { profile: { kind: 'face', faceId: disc.id }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees })).error).toBeUndefined();
        expect(await moveAll(activeMesh(ctx), d)).toBeCloseTo(volume, 5);
    }, 60_000);

    it('the plane solve alone still refuses it (the Offset step moves it as its copy), mesh untouched', () => {
        const mesh = dome();
        const before = JSON.stringify(mesh.toJSON());
        expect(reasonOf(() => offsetFaceSet(mesh, [...mesh.faces.values()], -0.2))).toBe('curved-neighbor');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
