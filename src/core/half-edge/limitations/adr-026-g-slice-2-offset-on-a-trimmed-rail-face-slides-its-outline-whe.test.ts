// Regression for docs/limitations/live/adr-026-g-a-bsp-boolean-s-curved-walls-come-back-on-their-surface-only.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from 'three';
import { validateMesh } from '../MeshValidator';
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
});