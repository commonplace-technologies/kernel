// Regression for docs/limitations/live/offset-sweep-beside-a-curved-neighbor-refuses-what-it-cannot-close.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { planTrimmedRailSweep } from '../TrimmedRailSweepPlan';
import { loadKernel } from '../../kernelLoad';
import { loadRailSweep } from '../../scene/railSweepLoader';
import { monogonHost, localBox } from '../../bsp/TrimmedRailRefit.testutil';
import { meshDifference } from '../../bsp/MeshBoolean';
import { emptyRefitReport } from '../../bsp/RefitReportStart';
import { meshVerbContext } from '../../commands/MeshHistory';
import { activeMesh } from '../../verbs/VerbCore';
import { pushFaceVerb } from '../../verbs/offsetVerb';
import { validateMesh, computeSignedVolume, computeEulerPoincareCounts } from '../MeshValidator';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { drawCurve } from '../../verbs/curveVerb';
import { drawEllipse } from '../../verbs/circleVerb';
import { computeFaceSurfaceArea } from '../FaceArea';

describe('regression: the Offset sweep beside a curved neighbor refuses what it cannot close', () => {
    beforeAll(async () => {
        await loadDevelopedArcEvaluator();
        await loadKernel();
        await loadRailSweep();
    }, 60_000);
    const R = 5;
    const diff = (a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh => {
        const r = meshDifference(a, b, { refitCurvedFaces: true, refitReport: emptyRefitReport(), exactFirst: true });
        if (!r.ok) throw new Error('Boolean failed');
        return r.mesh;
    };
    /** A cylinder (radius `radius`, default 5, height 8) less a bore along
     * x through `(y, z)` (leaning by `shear` over its length), less a notch
     * (a box local to the radius-5 cylinder) if given. */
    const bored = (y: number, z: number, notch?: [Vector3, Vector3], opts: { radius?: number; shear?: Vector3 } = {}): HalfEdgeMesh => {
        const big = monogonHost('big', { radius: opts.radius ?? R, height: 8 });
        const bore = monogonHost('bore', { radius: 1.5, height: 16, center: new Vector3(-8, y, z), axis: new Vector3(1, 0, 0), shear: opts.shear });
        const m = diff(big.mesh, bore.mesh);
        return notch ? diff(m, localBox(monogonHost('ref', { radius: R, height: 8 }), notch[0], notch[1])) : m;
    };
    /** Push the wall of `mesh` by `d` with the Offset verb. */
    const push = async (mesh: HalfEdgeMesh, d: number) => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const live = activeMesh(ctx);
        live.fromJSON(mesh.toJSON());
        const before = JSON.stringify(live.toJSON());
        const out = await pushFaceVerb(ctx, { faceId: wallOf(live).id, distance: d });
        return { out, after: activeMesh(ctx), before };
    };
    /** The pushed solid is the one built directly with the wall at radius `R + d`. */
    const expectBuiltAt = (after: HalfEdgeMesh, want: HalfEdgeMesh) => {
        expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(after).C).toBe(1);
        const v = computeSignedVolume(want);
        expect(Math.abs(computeSignedVolume(after) - v)).toBeLessThan(1e-6 * v);
    };
    const SLOT: [Vector3, Vector3] = [new Vector3(-7, -0.5, 4.2), new Vector3(7, 0.5, 9)];
    const LEAN = new Vector3(0, 0, 1.5);
    const wallOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail'
        && f.surface.rails.railA.type === 'arc' && Math.abs(f.surface.rails.railA.radius - R) < 1e-9)!;

    // Was LIMITATION (1) until 2026-12-11: the shell fills the bore and it
    // is cut again, where the bore's copy along the notch's floor lay on
    // the top as two overlapping straight cuts and the exact imprint
    // refused (`ImprintCollinearLines.ts`, fuzz hunt bucket d51db0e2ea).
    it('pushed out, a bore that runs out through a notch across the wall: swept, the bore cut through the new shell', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        mesh.fromJSON(bored(0.4, 4.2, [new Vector3(3, -6, 3.6), new Vector3(7, 6, 4.8)]).toJSON());
        const before = computeSignedVolume(mesh);
        const wall = computeFaceSurfaceArea(mesh, wallOf(mesh));
        const d = 0.3;
        const out = await pushFaceVerb(ctx, { faceId: wallOf(mesh).id, distance: d });
        expect(out.error).toBeUndefined();
        const after = activeMesh(ctx);
        expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
        // The wall's area, holes and all, swept out by d on radius R: a bore
        // left filled would add about 2 at each of its ends.
        expect(Math.abs(computeSignedVolume(after) - before - wall * d * (1 + d / (2 * R)))).toBeLessThan(0.1);
    }, 240_000);

    // Was LIMITATION (2) until 2026-12-27: the slot's void is the slab
    // between its jambs, cut off at the plane of their edges on the bore,
    // joined with the bore's inside (a union of two convex pieces).
    it('a slot whose floor is a bore: swept out and in, the solid built at the new radius', async () => {
        for (const d of [0.3, -0.3]) {
            const { out, after } = await push(bored(0, 4.2, SLOT), d);
            expect(out.error).toBeUndefined();
            expectBuiltAt(after, bored(0, 4.2, SLOT, { radius: R + d }));
        }
    }, 240_000);

    // Was LIMITATION (1) until 2026-12-27 for a curved neighbor whose rails
    // are circles in parallel planes off one axis (an oblique cylinder): its
    // inside is built leaning (`SweepRevolve.lean`).
    it('an oblique bore, pushed out: swept, the solid built at the new radius', async () => {
        const { out, after } = await push(bored(0.4, 4.2, undefined, { shear: LEAN }), 0.3);
        expect(out.error).toBeUndefined();
        expectBuiltAt(after, bored(0.4, 4.2, undefined, { radius: R + 0.3, shear: LEAN }));
    }, 240_000);

    /** An elliptic rod along x through `(0.4, 4.2)`, 2 by 1.2, scaled by `taper` along its length. */
    const ellipticRod = async (taper?: number): Promise<HalfEdgeMesh> => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        expect((await drawEllipse(ctx, { center: [-8, 0.4, 4.2], axis: [0, 0.6, 2], secondRadius: 1.2, normal: [1, 0, 0] })).error).toBeUndefined();
        const rod = activeMesh(ctx);
        const disc = [...rod.faces.values()][0];
        const base = disc.outerLoop!.twin!;
        rod.extrudeFace(disc, 16, undefined, taper);
        closeBottomFromNullFaceLoop(rod, base);
        return rod;
    };

    // Was LIMITATION (1) until 2026-12-27 for a curved neighbor whose rails
    // are ellipses: its inside is a cylinder or cone over the ellipse
    // (`SweepRevolve.section`).
    it('an elliptic bore, and a tapered one, pushed out: swept, the solid built at the new radius', async () => {
        for (const taper of [undefined, 0.7]) {
            const mesh = diff(monogonHost('big', { radius: R, height: 8 }).mesh, await ellipticRod(taper));
            const { out, after } = await push(mesh, 0.3);
            expect(out.error).toBeUndefined();
            expectBuiltAt(after, diff(monogonHost('big', { radius: R + 0.3, height: 8 }).mesh, await ellipticRod(taper)));
        }
    }, 240_000);

    // Was LIMITATION (1) until 2027-01-01: the wall a lens cuts is pushed as the trimmed wall it is.
    it('a bore whose section is a Bézier lens, pushed out and in: the solid built at the new radius', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        addCuboidShell(activeMesh(ctx), { min: new Vector3(-8.5, -3, 1), max: new Vector3(-8, 3, 7) });
        const a: [number, number, number] = [-8, -1, 4.2], b: [number, number, number] = [-8, 1.4, 4.2];
        expect((await drawCurve(ctx, { controls: [a, [-8, -0.5, 5.8], [-8, 1, 5.5], b] })).error).toBeUndefined();
        expect((await drawCurve(ctx, { controls: [b, [-8, 1, 3], [-8, -0.5, 2.6], a] })).error).toBeUndefined();
        const rod = activeMesh(ctx);
        const lens = [...rod.faces.values()].find((f) => rod.getFaceHalfEdges(f, 'outer').every((h) => h.curve.type !== 'line'))!;
        rod.extrudeFace(lens, 16);
        const lensed = (radius: number) => diff(monogonHost('big', { radius, height: 8 }).mesh, rod);
        const mesh = lensed(R);
        for (const d of [0.3, -0.3]) {
            const live = meshVerbContext(new HalfEdgeMesh());
            const m = activeMesh(live);
            m.fromJSON(mesh.toJSON());
            const wall = [...m.faces.values()].find((f) => f.surface.kind === 'ruled')!;
            expect(wall.innerLoops.length).toBe(2);
            const out = await pushFaceVerb(live, { faceId: wall.id, distance: d });
            expect(out.error).toBeUndefined();
            expectBuiltAt(activeMesh(live), lensed(R + d));
        }
    }, 240_000);

    it('LIMITATION: a slot over an oblique bore whose edges on the bore are not in one plane: no sweep is planned', () => {
        const mesh = bored(0.4, 4.2, SLOT, { shear: LEAN });
        expect(planTrimmedRailSweep(mesh, wallOf(mesh), 0.3)).toEqual({ ok: false, reason: 'curved-neighbor' });
    }, 240_000);
});
