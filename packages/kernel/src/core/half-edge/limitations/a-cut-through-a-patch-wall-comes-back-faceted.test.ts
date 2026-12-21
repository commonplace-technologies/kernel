// Regression for docs/limitations/retired/a-cut-through-a-patch-wall-comes-back-faceted.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addPolygonPrismShell } from '../CuboidBuilder';
import { normalizeArcBasis, type ArcCurve } from '../EdgeCurve';
import { revolveOpenProfile } from '../Revolve';
import { exactRevolutionWalls, revolveStations } from '../RevolveExact';
import { splitProfileSegments, type ProfileSegment } from '../RevolvePatch';
import { buildRevolvedShell, trialRevolvedShell } from '../RevolvedShell';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { loadHostPatchImpl } from '../HostPatchCore';
import { momentSignedVolume } from '../ShellVolume';
import { normalizeShellOrientation } from '../../commands/ShellOrientationNormalizer';
import { emptyRefitReport, meshDifference } from '../../bsp/MeshBoolean';

// ─────────────────────────────────────────────────────────────────────
// The BSP carve re-fitted kept a rail wall on its
// surface, but on a patch wall (a revolved sphere, a patched torus) the
// §G re-fit bailed: neighboring patches meet tangentially along the seam
// they share, so a cut vertex there had no crossing to solve for. It is
// now solved on the seam (a side of the patch's domain), and the wall
// comes back on its patches.
// ─────────────────────────────────────────────────────────────────────
describe('regression: a cut through a patch wall comes back faceted — CLOSED 2026-11-28', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadHostPatchImpl(); }, 30000);

    const R = 2;
    const axis = { origin: new Vector3(), direction: new Vector3(0, 0, 1) };

    /** The half circle pole to pole revolved through `sweep` (the quarter sphere at a quarter-turn). */
    function sphere(sweep: number): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        const arc: ArcCurve = normalizeArcBasis({
            type: 'arc', center: new Vector3(), normal: new Vector3(0, -1, 0), radius: R,
            startAngle: Math.PI / 2, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
        });
        const sp = splitProfileSegments([new Vector3(0, 0, R), new Vector3(0, 0, -R)], [arc], false, Math.PI / 2);
        const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
        const stations = revolveStations(sweep);
        const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
        const segs: ProfileSegment[] = sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[(k + 1) % sp.points.length], curve }));
        exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, segs);
        normalizeShellOrientation(mesh);
        return mesh;
    }

    /** A torus of rational bicubic patches, ring 4, tube 1, about the z axis. */
    function torus(): HalfEdgeMesh {
        const spec = { center: new Vector3(), axis: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0), ring: 4, radius: 1 };
        const trial = trialRevolvedShell(spec);
        if (!trial) throw new Error('the torus did not build');
        const mesh = new HalfEdgeMesh();
        buildRevolvedShell(mesh, spec, trial.reverse);
        return mesh;
    }

    /** The volume a vertical prism over `[x0, x1] × [y0, y1]` takes out of a solid of half-height `h(x, y)`, by quadrature. */
    function removed(x0: number, x1: number, y0: number, y1: number, h: (x: number, y: number) => number): number {
        const N = 800;
        let s = 0;
        for (let i = 0; i < N; i++) {
            for (let j = 0; j < N; j++) s += 2 * h(x0 + (x1 - x0) * (i + 0.5) / N, y0 + (y1 - y0) * (j + 0.5) / N);
        }
        return s * (x1 - x0) * (y1 - y0) / (N * N);
    }
    const sphereH = (x: number, y: number) => Math.sqrt(Math.max(0, R * R - x * x - y * y));
    const torusH = (x: number, y: number) => {
        const r = Math.hypot(x, y) - 4;
        return Math.abs(r) < 1 ? Math.sqrt(1 - r * r) : 0;
    };

    const cases: Array<{ name: string; solid: () => HalfEdgeMesh; box: [number, number, number, number]; volume: () => number }> = [
        { name: 'a window through the quarter sphere', solid: () => sphere(Math.PI / 2), box: [1, 1.5, 0.5, 1], volume: () => Math.PI * R ** 3 / 3 - removed(1, 1.5, 0.5, 1, sphereH) },
        { name: 'a hole through a whole sphere, along its axis', solid: () => sphere(2 * Math.PI), box: [-0.5, 0.5, -0.5, 0.5], volume: () => 4 * Math.PI * R ** 3 / 3 - removed(-0.5, 0.5, -0.5, 0.5, sphereH) },
        { name: 'a hole through a whole sphere, off its axis', solid: () => sphere(2 * Math.PI), box: [0.7, 1.3, 0.2, 0.9], volume: () => 4 * Math.PI * R ** 3 / 3 - removed(0.7, 1.3, 0.2, 0.9, sphereH) },
        { name: 'a window through a patched torus', solid: torus, box: [3.5, 4.5, -0.4, 0.4], volume: () => 8 * Math.PI ** 2 - removed(3.5, 4.5, -0.4, 0.4, torusH) },
        { name: 'a window through a patched torus across a patch seam', solid: torus, box: [2.8, 3.6, 1, 1.8], volume: () => 8 * Math.PI ** 2 - removed(2.8, 3.6, 1, 1.8, torusH) },
    ];
    for (const c of cases) {
        it(`${c.name}: no face left faceted, every seam exact, the volume the closed form`, () => {
            const [x0, x1, y0, y1] = c.box;
            const prism = new HalfEdgeMesh();
            addPolygonPrismShell(prism, [
                new Vector3(x0, y0, 2.5), new Vector3(x1, y0, 2.5), new Vector3(x1, y1, 2.5), new Vector3(x0, y1, 2.5),
            ], -6);
            const report = emptyRefitReport();
            const r = meshDifference(c.solid(), prism, { refitCurvedFaces: true, refitReport: report });
            if (!r.ok) throw new Error(r.detail);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(report.bailed).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
            expect(report.chords ?? []).toEqual([]);
            const want = c.volume();
            expect(Math.abs(momentSignedVolume(r.mesh) - want) / want).toBeLessThan(1e-6);
        }, 120000);
    }
});
