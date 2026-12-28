// Regression for docs/limitations/live/offset-of-a-trimmed-rail-wall-refuses-what-it-cannot-carry.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { computeSignedVolume, validateMesh } from '../MeshValidator';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { projectToRailPair } from '../../math/RailPairSurface';
import { monogonHost, localBox, refit } from '../../bsp/TrimmedRailRefit.testutil';
import { sweepTrimmedRailFace } from '../../bsp/TrimmedRailSweep';
import { loadExactBooleanEngine } from '../../bsp/MeshBoolean';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { planOffset } from '../OffsetPlan';
import { drawWindow } from '../HostedWallCopy';
import { isSurfaceTrim } from '../EdgeCurve';

// The limitations list: the same entry, "Past the outline's limit a Boolean sweep takes over (slice 4)".
// A void or boss swept as convex pieces: adr-026-g-slice-4-convex-pieces-*.test.ts (one file per shape, for their run time).
describe('regression: ADR-026 §G slice 4 — past the outline\'s limit Offset is a Boolean sweep; a decal or window rides; outward collisions stay refused', () => {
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
        expect(plan.kind === 'reject' && plan.code).toBe('past-center');
    });

    it('a wall carrying a decal, pushed past its outline: the decal is drawn again on the moved wall, its radius kept', () => {
        const { mesh, wall } = notchedWall();
        const bare = sweepTrimmedRailFace(notchedWall().mesh, notchedWall().wall, -3);
        if (!bare.ok) throw new Error(`${bare.reason}: ${bare.detail}`);
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        const uv = projectToRailPair(wall.surface.rails, new Vector3(R, 0, 0.4 * H));
        imprintDevelopedCircle(mesh, wall, [uv.u, uv.v], 0.8);
        expect(planOffset(mesh, wall, -3).kind).toBe('rail-sweep');
        const r = sweepTrimmedRailFace(mesh, wall, -3);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const discs = [...r.mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch');
        expect(discs).toHaveLength(1);
        const disc = discs[0];
        if (disc.surface.kind !== 'host-patch') throw new Error('not a decal');
        expect(r.wallFaceIds).toContain(disc.surface.hostFaceId);
        const rim = disc.outerLoop!;
        expect(rim.curve.type === 'surface-trim' && rim.curve.uvCurve.type === 'developed-arc' && rim.curve.uvCurve.radius).toBe(0.8);
        // Its rim vertex on the radius-2 wall, at the center's height (start angle 0: along the rulings' turn).
        expect(Math.hypot(rim.vertex.position.x, rim.vertex.position.y)).toBeCloseTo(2, 9);
        expect(rim.vertex.position.z).toBeCloseTo(0.4 * H, 9);
        expect(Math.abs(computeSignedVolume(r.mesh) - computeSignedVolume(bare.mesh))).toBeLessThan(1e-9 * computeSignedVolume(bare.mesh));
    }, 240_000);

    it('a decal on a decal, pushed past the outline: both drawn again, the small one on the large one\'s disc', () => {
        const { mesh, wall } = notchedWall();
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        const uv = projectToRailPair(wall.surface.rails, new Vector3(R, 0, 0.4 * H));
        const outer = imprintDevelopedCircle(mesh, wall, [uv.u, uv.v], 0.8);
        imprintDevelopedCircle(mesh, outer.disc, [uv.u, uv.v], 0.3);
        expect(planOffset(mesh, wall, -3).kind).toBe('rail-sweep');
        const r = sweepTrimmedRailFace(mesh, wall, -3);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const discs = [...r.mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch');
        expect(discs).toHaveLength(2);
        const big = discs.find((f) => f.innerLoops.length === 1)!;
        const small = big.innerLoops[0].twin!.face!;
        expect(discs).toContain(small);
        for (const d of [big, small]) {
            const rim = d.outerLoop!;
            expect(Math.hypot(rim.vertex.position.x, rim.vertex.position.y)).toBeCloseTo(2, 9);
            expect(rim.vertex.position.z).toBeCloseTo(0.4 * H, 9);
        }
    }, 240_000);

    it('a wall carrying a window, pushed past its outline: the window is drawn again on the moved wall, its corners at the same rulings and heights', () => {
        const { mesh, wall } = notchedWall();
        const bare = sweepTrimmedRailFace(notchedWall().mesh, notchedWall().wall, -3);
        if (!bare.ok) throw new Error(`${bare.reason}: ${bare.detail}`);
        // A window on the side away from the notch, drawn as the Line tool draws it.
        const at = (theta: number, z: number) => new Vector3(R * Math.cos(theta), R * Math.sin(theta), z);
        const corners = [at(-0.3, 2), at(0.3, 2), at(0.3, 4), at(-0.3, 4)];
        const drawn = drawWindow(mesh, wall, corners);
        if (typeof drawn === 'string') throw new Error(drawn);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(planOffset(mesh, wall, -3).kind).toBe('rail-sweep');
        const r = sweepTrimmedRailFace(mesh, wall, -3);
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const panes = [...r.mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch');
        expect(panes).toHaveLength(1);
        const pane = panes[0];
        if (pane.surface.kind !== 'host-patch') throw new Error('not a pane');
        expect(r.wallFaceIds).toContain(pane.surface.hostFaceId);
        // Each corner on the radius-2 wall, on its ruling, at its height.
        const got = r.mesh.getFaceEdges(pane, 'outer').map((h) => h.vertex.position);
        expect(got).toHaveLength(4);
        for (const c of corners) {
            const twin = got.find((p) => Math.abs(p.z - c.z) < 1e-9 && Math.abs(Math.atan2(p.y, p.x) - Math.atan2(c.y, c.x)) < 1e-9);
            expect(twin).toBeDefined();
            expect(Math.hypot(twin!.x, twin!.y)).toBeCloseTo(2, 9);
        }
        // The sill and head are trims on the moved wall.
        const trims = r.mesh.getFaceEdges(pane, 'outer').filter((h) => isSurfaceTrim(h.curve));
        expect(trims).toHaveLength(2);
        for (const h of trims) expect(isSurfaceTrim(h.curve) && h.curve.hostFaceId).toBe(pane.surface.hostFaceId);
        expect(Math.abs(computeSignedVolume(r.mesh) - computeSignedVolume(bare.mesh))).toBeLessThan(1e-9 * computeSignedVolume(bare.mesh));
    }, 240_000);
});
