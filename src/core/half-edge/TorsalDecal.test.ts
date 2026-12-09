/**
 * ADR-026 slice 4c-T — decals (developed-circle trims) on TORSAL hosts:
 * oblique cylinders and cones, and developable-bezier patches, whose
 * development is the quadrature table (`TorsalDevelopment`), not a closed
 * form. Before 4c-T every one of these was refused
 * (`development-deferred`).
 *
 * Every assertion is against the 3D surface (`TorsalDecal.testutil`):
 * the ring lies on it, and the region it bounds has surface area πr² —
 * the defining property of a circle of on-surface radius r on a
 * developable host (ADR §4c.2, "area is preserved").
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector2, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { tessellateHalfEdge } from './EdgeTessellation';
import { loadHostPatchImpl } from './HostPatchCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { raycastFace } from './RuledSurface';
import { loadKernel } from '../kernelLoad';
import { carveDevelopedDiscThroughHost } from './SubRegionExtrude';
import { flatPieceOfFace } from '../analysis/FlatPattern';
import { BOOLEAN_TIMEOUT, cuboidAround, expectClosedSolid, runDifference } from '../bsp/TessellationGateway.hostPatch.testutil';
import { TORSAL_HOSTS, areaInsideRing, offSurface, surfaceOf, type TorsalHost } from './TorsalDecal.testutil';
import { loadRailSweep } from '../scene/railSweepLoader';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

beforeAll(async () => {
    await loadHostPatchImpl();
    await loadKernel(); await loadRailSweep();
});

/** A fine chord budget for measuring (the area deficit is ~(4/3)·dev/r). */
const MEASURE_DEV = 1e-5;

function ringOf(mesh: HalfEdgeMesh, disc: Face): Vector3[] {
    const pts = tessellateHalfEdge(disc.outerLoop!, MEASURE_DEV, mesh);
    return pts.slice(0, -1); // a closed ring repeats its first point
}

function imprint(h: TorsalHost) {
    const before = computeEulerPoincareCounts(h.mesh);
    const res = imprintDevelopedCircle(h.mesh, h.wall, h.center, h.r);
    return { ...res, before };
}

describe.each(TORSAL_HOSTS.map((make) => [make().name, make] as const))('ADR-026 4c-T — a decal on a %s', (_n, make) => {
    it('develops by quadrature', () => {
        const h = make();
        const hd = developSurfaceTrimHost(h.wall);
        expect(hd.ok).toBe(true);
        if (hd.ok) expect(hd.development.class).toBe('torsal');
    });

    it('imprints validator-clean, ΔV = ΔE = ΔF = ΔH = +1, the ring on the wall', () => {
        const h = make();
        const { disc, before } = imprint(h);
        expect(validateMesh(h.mesh)).toEqual([]);
        const after = computeEulerPoincareCounts(h.mesh);
        expect(after.V - before.V).toBe(1);
        expect(after.E - before.E).toBe(1);
        expect(after.F - before.F).toBe(1);
        expect(after.H - before.H).toBe(1);
        expect(disc.surface.kind).toBe('host-patch');
        for (const p of ringOf(h.mesh, disc)) expect(offSurface(h.wall, p)).toBeLessThan(1e-9 * h.scale);
    });

    it('bounds a region of surface area πr² (a true circle on the surface)', () => {
        const h = make();
        const { disc } = imprint(h);
        const area = areaInsideRing(h.wall, ringOf(h.mesh, disc));
        const want = Math.PI * h.r * h.r;
        expect(Math.abs(area - want) / want).toBeLessThan(2e-4);
    });

    it('survives save / load', () => {
        const h = make();
        const { disc } = imprint(h);
        const ring = ringOf(h.mesh, disc);
        const loaded = new Mesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(h.mesh.toJSON())));
        expect(validateMesh(loaded)).toEqual([]);
        const disc2 = loaded.faces.get(disc.id)!;
        const ring2 = ringOf(loaded, disc2);
        expect(ring2.length).toBe(ring.length);
        ring.forEach((p, i) => expect(p.distanceTo(ring2[i])).toBeLessThan(1e-9 * h.scale));
    });

    it('the disc picks over the wall; the wall is trimmed there', () => {
        const h = make();
        const { disc } = imprint(h);
        const hd = developSurfaceTrimHost(h.wall);
        if (!hd.ok) throw new Error('no development');
        const [u, v] = h.center;
        const at = surfaceOf(h.wall)(u, v);
        const n = hd.frontNormal(u, v);
        const ray = new Ray(at.clone().addScaledVector(n, h.scale), n.clone().negate());
        const out = new Vector3();
        expect(raycastFace(disc, h.mesh.getFaceVertices(disc), ray, out)).toBe(true);
        // The pick hits the host's render strip: within its chord budget.
        expect(out.distanceTo(at)).toBeLessThan(CHORD_5MM);
        // The wall's own hit, if any, is not at the decal.
        if (raycastFace(h.wall, h.mesh.getFaceVertices(h.wall), ray, out)) {
            expect(out.distanceTo(at)).toBeGreaterThan(h.r);
        }
    });

    it('its flat pattern is the circle, and the wall’s has the hole', () => {
        const h = make();
        const { disc } = imprint(h);
        const d = flatPieceOfFace(h.mesh, disc);
        if (typeof d === 'string') throw new Error(d);
        const ring = d.loops[0];
        const c = ring.reduce((s, p) => s.add(p), new Vector2()).divideScalar(ring.length);
        for (const p of ring) expect(Math.abs(p.distanceTo(c) - h.r) / h.r).toBeLessThan(2e-3);
        const w = flatPieceOfFace(h.mesh, h.wall);
        if (typeof w === 'string') throw new Error(w);
        expect(w.loops).toHaveLength(2);
    });

    it('an Offset bump lifts the cap exactly off the wall', () => {
        const h = make();
        const { disc } = imprint(h);
        const d = 0.1 * h.r;
        const out: { topFace?: Face } = {};
        h.mesh.extrudeFace(disc, d, out);
        expect(validateMesh(h.mesh)).toEqual([]);
        const cap = out.topFace!;
        expect(cap.surface.kind).toBe('host-patch');
        const rim = tessellateHalfEdge(cap.outerLoop!, MEASURE_DEV, h.mesh);
        for (const p of rim) expect(Math.abs(offSurface(h.wall, p) - d)).toBeLessThan(1e-6 * h.scale);
    });
});

describe('ADR-026 4c-T — the through-cut on a torsal solid', () => {
    for (const make of TORSAL_HOSTS) {
        const probe = make();
        if (!probe.solid) continue;
        it(`${probe.name}: the disc drills through, one more tunnel`, () => {
            const h = make();
            const { disc } = imprint(h);
            const before = computeEulerPoincareCounts(h.mesh);
            const res = carveDevelopedDiscThroughHost(h.mesh, disc);
            expect(res.carved).toBe(true);
            expect(validateMesh(h.mesh, '+1', { expectClosed: true })).toEqual([]);
            const after = computeEulerPoincareCounts(h.mesh);
            expect(after.G).toBe(before.G + 1);
        }, BOOLEAN_TIMEOUT); // the cutter's smooth walls are each tessellated by the Boolean
    }
});

describe('ADR-026 4c-T — a Boolean on a torsal solid carrying a decal', () => {
    for (const make of TORSAL_HOSTS) {
        const probe = make();
        if (!probe.solid) continue;
        it(`${probe.name}: a cuboid bitten out of the wall away from the decal leaves a clean closed solid`, () => {
            const h = make();
            imprint(h);
            // A cube straddling the wall on the far side from the decal.
            const S = surfaceOf(h.wall);
            const cutter = cuboidAround(S(0.8, 0.5), 0.08 * h.scale);
            const result = runDifference(h.mesh, cutter);
            expect(result.ok).toBe(true);
            if (result.ok) expectClosedSolid(result.mesh, 0);
        }, BOOLEAN_TIMEOUT);
    }
});
