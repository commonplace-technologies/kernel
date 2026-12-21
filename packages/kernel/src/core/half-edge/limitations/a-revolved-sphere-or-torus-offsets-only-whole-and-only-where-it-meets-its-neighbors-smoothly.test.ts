// Regression for docs/limitations/live/a-revolved-sphere-or-torus-offsets-only-whole-and-only-where-it-meets-its-neighbors-smoothly.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { revolveOpenProfile } from '../Revolve';
import { exactRevolutionWalls, revolveStations } from '../RevolveExact';
import { splitProfileSegments, type ProfileCurve } from '../RevolvePatch';
import { normalizeArcBasis } from '../EdgeCurve';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { loadHostPatchImpl } from '../HostPatchCore';
import { normalizeShellOrientation } from '../../commands/ShellOrientationNormalizer';
import { isPlaneResolveRejection } from '../PlaneResolve';
import { offsetWall } from '../OffsetWall';
import { planOffset } from '../OffsetPlan';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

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
    it('today: a swept Bézier refuses a wall and a push of one piece; nothing changes', () => {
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
        expect(reasonOf(() => offsetWall(vase, [...vase.faces.values()], -0.1))).toBe('unsupported-face');
        const swept = [...vase.faces.values()].find((f) => f.surface.kind === 'rational-bezier-bicubic-patch')!;
        const plan = planOffset(vase, swept, 0.1);
        expect(plan.kind === 'reject' && plan.code).toBe('patch-unsupported');
    });

    it('a dome takes a wall (the corner at its base solved on both surfaces) — closed by the exactness work', () => {
        const mesh = dome();
        offsetWall(mesh, [...mesh.faces.values()], -0.2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it.fails('a half turn of a dome takes a wall (its end caps meet the sphere at an angle)', () => {
        const mesh = revolve(
            [new Vector3(0, 0, 2), new Vector3(2, 0, 0), new Vector3(0, 0, 0)],
            [normalizeArcBasis({ type: 'arc', center: new Vector3(), normal: new Vector3(0, -1, 0), radius: 2, startAngle: Math.PI / 2, sweepAngle: -Math.PI / 2, refAxis: new Vector3(1, 0, 0) }), null],
            Math.PI,
        );
        offsetWall(mesh, [...mesh.faces.values()], -0.2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});
