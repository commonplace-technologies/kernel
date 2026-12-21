// Regression for docs/limitations/live/offset-of-a-trimmed-rail-wall-refuses-what-it-cannot-carry.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { validateMesh } from '../MeshValidator';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { projectToRailPair } from '../../math/RailPairSurface';
import { monogonHost, localBox, refit } from '../../bsp/TrimmedRailRefit.testutil';
import { sweepTrimmedRailFace } from '../../bsp/TrimmedRailSweep';
import { loadExactBooleanEngine } from '../../bsp/MeshBoolean';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { planOffset } from '../OffsetPlan';

// The limitations list: the same entry, "Past the outline's limit a Boolean sweep takes over (slice 4)".
describe('regression: ADR-026 §G slice 4 — past the outline\'s limit Offset is a Boolean sweep; non-convex voids, hosted features and outward collisions stay refused', () => {
    beforeAll(async () => {
        await loadDevelopedArcEvaluator();
        await loadExactBooleanEngine();
    }, 120_000);

    const R = 5, H = 8;
    const notchedWall = () => {
        const host = monogonHost('cylinder', { radius: R, height: H });
        const { mesh, report } = refit(host, localBox(host, new Vector3(-0.3 * R, 0.6 * R, 0.6 * H), new Vector3(0.3 * R, 1.4 * R, 1.3 * H)));
        return { mesh, wall: mesh.faces.get(report.refitted[0].faceId)! };
    };

    it('pushed in 3 (the notch is 3 deep): the sweep leaves a plain cylinder of radius 2, on the surface', () => {
        const { mesh, wall } = notchedWall();
        expect(planOffset(mesh, wall, -3).kind).toBe('rail-sweep');
        const r = sweepTrimmedRailFace(mesh, wall, -3);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(r.mesh.faces.size).toBe(3);
        const w = r.mesh.faces.get(r.wallFaceIds[0])!;
        let h = w.outerLoop!;
        do {
            expect(Math.hypot(h.vertex.position.x, h.vertex.position.y)).toBeCloseTo(2, 9);
            h = h.next!;
        } while (h !== w.outerLoop);
    }, 240_000);

    it('REFUSED: past the focal distance (offset-past-focal)', () => {
        const { mesh, wall } = notchedWall();
        const plan = planOffset(mesh, wall, -5.2);
        expect(plan.kind === 'reject' && plan.code).toBe('offset-past-focal');
    });

    it('REFUSED: a wall carrying a decal, pushed past its outline (boundary-would-change): a sweep would heal the decal away', () => {
        const { mesh, wall } = notchedWall();
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        const uv = projectToRailPair(wall.surface.rails, new Vector3(R, 0, 0.4 * H));
        imprintDevelopedCircle(mesh, wall, [uv.u, uv.v], 0.8);
        const json = JSON.stringify(mesh.toJSON());
        const plan = planOffset(mesh, wall, -3);
        expect(plan.kind === 'reject' && plan.code).toBe('boundary-would-change');
        expect(JSON.stringify(mesh.toJSON())).toBe(json);
    });
});