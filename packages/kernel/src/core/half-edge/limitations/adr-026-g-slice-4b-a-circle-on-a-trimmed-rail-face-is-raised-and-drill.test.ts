// Regression for docs/limitations/live/offset-of-a-trimmed-rail-wall-refuses-what-it-cannot-carry.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { type Face } from '../HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from '../MeshValidator';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { projectToRailPair } from '../../math/RailPairSurface';
import { monogonHost, localBox, refit } from '../../bsp/TrimmedRailRefit.testutil';
import { drillDiscOnTrimmedRail } from '../../bsp/TrimmedRailDrill';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { planOffset } from '../OffsetPlan';

// The limitations list: the same entry, "A circle or a window on it is raised, recessed and drilled (slice 4b)".
describe('regression: ADR-026 §G slice 4b — a circle on a trimmed-rail face is raised and drilled; the wall under a raised circle offsets, the bump riding', () => {
    beforeAll(async () => {
        await loadDevelopedArcEvaluator();
    });

    const R = 5, H = 8;
    const decalWall = () => {
        const host = monogonHost('cylinder', { radius: R, height: H });
        const { mesh, report } = refit(host, localBox(host, new Vector3(-0.3 * R, 0.6 * R, 0.6 * H), new Vector3(0.3 * R, 1.4 * R, 1.3 * H)));
        const wall = mesh.faces.get(report.refitted[0].faceId)!;
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        const uv = projectToRailPair(wall.surface.rails, new Vector3(R, 0, 0.4 * H));
        const { disc } = imprintDevelopedCircle(mesh, wall, [uv.u, uv.v], 1);
        return { mesh, wall, disc };
    };

    it('raised: the cap is a host-patch at the offset, its rim on the bigger cylinder; validator clean', () => {
        const { mesh, wall, disc } = decalWall();
        expect(planOffset(mesh, disc, 0.4).kind).toBe('sub-region-bump');
        const out: { topFace?: Face } = {};
        mesh.extrudeFace(disc, 0.4, out);
        expect(out.topFace!.surface).toEqual({ kind: 'host-patch', hostFaceId: wall.id, offset: 0.4 });
        const v = out.topFace!.outerLoop!.vertex.position;
        expect(Math.hypot(v.x, v.y)).toBeCloseTo(R + 0.4, 9);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('drilled: one more tunnel, and the wall is still ONE trimmed-rail face with the two mouths as holes', () => {
        const { mesh, disc } = decalWall();
        expect(planOffset(mesh, disc, -30).kind).toBe('disc-through-cut');
        const g = computeEulerPoincareCounts(mesh).G;
        expect(drillDiscOnTrimmedRail(mesh, disc).carved).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh).G).toBe(g + 1);
        // The wall with the two mouths; the tunnel is curved too since
        // 2026-11-28 (the drill's cutter is the ring's smooth outline).
        const walls = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail' && f.innerLoops.length > 0);
        expect(walls.length).toBe(1);
        expect(walls[0].innerLoops.length).toBe(2);
    }, 240_000);

    it.each([0.4, -0.4])('the wall under a circle raised by %s offsets, the bump riding: its rim and cap the same height off the moved wall', (h) => {
        const { mesh, wall, disc } = decalWall();
        mesh.extrudeFace(disc, h);
        expect(planOffset(mesh, wall, 0.3).kind).toBe('rail-offset');
        mesh.extrudeFace(wall, 0.3);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The bump's corners (the rim on the wall, the cap's rim at the height) at the bump's center height.
        const radii = [...mesh.vertices.values()].filter((v) => Math.abs(v.position.z - 0.4 * H) < 1e-9).map((v) => Math.hypot(v.position.x, v.position.y));
        expect(radii.some((r) => Math.abs(r - (R + 0.3)) < 1e-9)).toBe(true);
        expect(radii.some((r) => Math.abs(r - (R + 0.3 + h)) < 1e-9)).toBe(true);
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch').map((f) => f.surface)).toEqual([{ kind: 'host-patch', hostFaceId: wall.id, offset: h }]);
    });
});