// Regression for docs/limitations/live/offset-of-a-trimmed-rail-wall-refuses-what-it-cannot-carry.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../MeshValidator';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { loadKernel } from '../../kernelLoad';
import { loadRailSweep } from '../../scene/railSweepLoader';
import { meshDifference, meshUnion } from '../../bsp/MeshBoolean';
import { emptyRefitReport } from '../../bsp/RefitReportStart';
import { meshVerbContext } from '../../commands/MeshHistory';
import { activeMesh } from '../../verbs/VerbCore';
import { pushFaceVerb } from '../../verbs/offsetVerb';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { trimmedRailImplOrNull } from '../TrimmedRailCore';
import { monogonHost, localBox, refit } from '../../bsp/TrimmedRailRefit.testutil';
import { planOffset } from '../OffsetPlan';

// The limitations list: the same entry, "Offset works on a `trimmed-rail` face (slice 2)".
describe('regression: ADR-026 §G slice 2 — Offset on a trimmed-rail face slides its outline; where the outline would change the plan is a sweep', () => {
    beforeAll(async () => {
        await loadDevelopedArcEvaluator();
    });

    const notchedWall = (host: ReturnType<typeof monogonHost>) => {
        const R = host.radius, H = host.height;
        const { mesh, report } = refit(host, localBox(host, new Vector3(-0.3 * R, 0.6 * R, 0.6 * H), new Vector3(0.3 * R, 1.4 * R, 1.3 * H)));
        return { mesh, wall: mesh.faces.get(report.refitted[0].faceId)! };
    };

    it('a notched cylinder wall pushed out: on the bigger cylinder, no face added', () => {
        const { mesh, wall } = notchedWall(monogonHost('cylinder', { radius: 5, height: 8 }));
        const faces = mesh.faces.size;
        expect(planOffset(mesh, wall, 0.75).kind).toBe('rail-offset');
        trimmedRailImplOrNull()!.offset.offset(mesh, wall, 0.75);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(faces);
        let h = wall.outerLoop!;
        do {
            expect(Math.hypot(h.vertex.position.x, h.vertex.position.y)).toBeCloseTo(5.75, 9);
            h = h.next!;
        } while (h !== wall.outerLoop);
    });

    it('the direct op stops where a jamb runs out; the plan hands the push to a sweep (slice 4)', () => {
        const { mesh, wall } = notchedWall(monogonHost('cylinder', { radius: 5, height: 8 }));
        const json = JSON.stringify(mesh.toJSON());
        expect(trimmedRailImplOrNull()!.offset.dragLimits(mesh, wall).backBy).toBe('boundary-would-change');
        expect(planOffset(mesh, wall, -2).kind).toBe('rail-sweep');
        expect(() => trimmedRailImplOrNull()!.offset.offset(mesh, wall, -2)).toThrow();
        expect(JSON.stringify(mesh.toJSON())).toBe(json);
    });

    it('a box notch in a frustum, pushed out (the cut curve runs out through the rim): a sweep too', () => {
        const { mesh, wall } = notchedWall(monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 }));
        expect(planOffset(mesh, wall, 0.75).kind).toBe('rail-sweep');
    });

    it('an oblique wall with a notch: exact rows, its plane sections slide as plane cuts', () => {
        const { mesh, wall } = notchedWall(monogonHost('oblique', { radius: 5, height: 8, shear: new Vector3(2, 0.7, 0) }));
        expect(planOffset(mesh, wall, 0.5).kind).toBe('rail-offset');
        trimmedRailImplOrNull()!.offset.offset(mesh, wall, 0.5);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // 28 to 38 s on a four-core hosted runner; the same wall in
        // TrimmedRailOffset.test.ts has 120 s.
    }, 120_000);

    // A push out into another solid joins it, as a flat face's push does
    // (decision 2026-11-25): the direct op runs on past the other solid's
    // face, and the solids it met are joined after. The result is the
    // cylinder built at the new radius, notched, joined with the slab.
    it.each([0.5, 2, 3])('a notched wall pushed out %f toward a slab standing 1 off joins it where it reaches it', async (d) => {
        await loadKernel();
        await loadRailSweep();
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const notch = () => localBox(host, new Vector3(-1.5, 3, 4.8), new Vector3(1.5, 20, 10.4));
        const slab = () => localBox(host, new Vector3(6, -2, 1), new Vector3(7, 2, 5));
        const { mesh, report } = refit(host, notch());
        const json = mesh.toJSON(), other = slab().toJSON();
        for (const k of ['vertices', 'halfEdges', 'faces'] as const) (json[k] as unknown[]).push(...(other[k] as unknown[]));
        const ctx = meshVerbContext(new HalfEdgeMesh());
        activeMesh(ctx).fromJSON(json);
        expect(planOffset(activeMesh(ctx), activeMesh(ctx).faces.get(report.refitted[0].faceId)!, d).kind).toBe('rail-offset');
        expect((await pushFaceVerb(ctx, { faceId: report.refitted[0].faceId, distance: d })).error).toBeUndefined();
        const after = activeMesh(ctx);
        expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(after).C).toBe(d < 1 ? 2 : 1);
        const boolean = { refitCurvedFaces: true, refitReport: emptyRefitReport(), exactFirst: true };
        const cut = meshDifference(monogonHost('bigger', { radius: 5 + d, height: 8 }).mesh, notch(), boolean);
        if (!cut.ok) throw new Error(cut.detail);
        const want = meshUnion(cut.mesh, slab(), boolean);
        if (!want.ok) throw new Error(want.detail);
        expect(computeSignedVolume(after)).toBeCloseTo(computeSignedVolume(want.mesh), 6);
    }, 240_000);
});
