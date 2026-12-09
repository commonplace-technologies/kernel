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
import { emptyRefitReport } from '../../bsp/TrimmedRailRefit';
import { meshVerbContext } from '../../commands/MeshHistory';
import { activeMesh } from '../../verbs/VerbCore';
import { pushFaceVerb } from '../../verbs/offsetVerb';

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
    /** A cylinder (radius 5, height 8) less a bore along x through `(y, z)`, less a notch (host-local box). */
    const bored = (y: number, z: number, notch: [Vector3, Vector3]): HalfEdgeMesh => {
        const big = monogonHost('big', { radius: R, height: 8 });
        const bore = monogonHost('bore', { radius: 1.5, height: 16, center: new Vector3(-8, y, z), axis: new Vector3(1, 0, 0) });
        return diff(diff(big.mesh, bore.mesh), localBox(big, notch[0], notch[1]));
    };
    const wallOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail'
        && f.surface.rails.railA.type === 'arc' && Math.abs(f.surface.rails.railA.radius - R) < 1e-9)!;

    it('LIMITATION (1): pushed out, a bore that runs out through a notch across the wall: refused, mesh untouched', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        mesh.fromJSON(bored(0.4, 4.2, [new Vector3(3, -6, 3.6), new Vector3(7, 6, 4.8)]).toJSON());
        const before = JSON.stringify(mesh.toJSON());
        const out = await pushFaceVerb(ctx, { faceId: wallOf(mesh).id, distance: 0.3 });
        expect(out.error).toBeDefined();
        expect(JSON.stringify(activeMesh(ctx).toJSON())).toBe(before);
    }, 240_000);

    it('LIMITATION (3): a slot whose floor is a bore is not one convex region: no sweep is planned', () => {
        const mesh = bored(0, 4.2, [new Vector3(-7, -0.5, 4.2), new Vector3(7, 0.5, 9)]);
        const planned = planTrimmedRailSweep(mesh, wallOf(mesh), 1);
        expect(planned.ok === false && planned.reason).toBe('curved-neighbor');
    }, 240_000);
});
