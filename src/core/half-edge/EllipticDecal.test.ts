/**
 * ADR-107 slice 6 — a circle drawn on an ELLIPTIC wall (a decal: a
 * `developed-arc` trim of on-surface radius r).
 *
 * An elliptic cylinder is a general cylinder and an elliptic frustum a
 * general cone: developable, with no closed form, so the wall develops by
 * the quadrature table of ADR-026 4c-T, which reads the rails through the
 * kernel's own samplers (an ellipse is one since slice 1). Before slice 6
 * such a decal was refused `development-deferred`.
 *
 * Every assertion is against the 3D surface (`TorsalDecal.testutil`): the
 * ring lies on it, and the region it bounds has surface area πr² by an
 * independent quadrature of `|S_u × S_v|` over the ring's projected
 * `(u, v)` pre-image.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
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
import { loadRailSweep } from '../scene/railSweepLoader';
import { carveDevelopedDiscThroughHost } from './SubRegionExtrude';
import { planOffset } from './OffsetPlan';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { computeFaceSurfaceArea } from './FaceArea';
import { hasRails } from './FaceSurface';
import { flatPieceOfFace } from '../analysis/FlatPattern';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import {
    BOOLEAN_TIMEOUT, cuboidAround, expectClosedSolid, openEdges, quantKey, rimSharedBitwise, runDifference,
} from '../bsp/TessellationGateway.hostPatch.testutil';
import { areaInsideRing, offSurface, surfaceOf, type TorsalHost } from './TorsalDecal.testutil';
import { ELLIPTIC_FRAMES, ellipticHost } from './EllipticDecal.testutil';
import { deviationOfSurface } from './RenderDeviation';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

// A torsal development and a Boolean per test, on a shared CI host.
vi.setConfig({ testTimeout: 120_000 });

beforeAll(async () => {
    await loadHostPatchImpl();
    await loadKernel();
    await loadRailSweep(); // the kernel's Boolean composes a committed push
});

/** A fine chord budget for measuring (the area deficit is ~(4/3)·dev/r). */
const MEASURE_DEV = 1e-5;

function ringOf(mesh: HalfEdgeMesh, disc: Face): Vector3[] {
    return tessellateHalfEdge(disc.outerLoop!, MEASURE_DEV, mesh).slice(0, -1);
}

function imprint(h: TorsalHost) {
    const before = computeEulerPoincareCounts(h.mesh);
    const res = imprintDevelopedCircle(h.mesh, h.wall, h.center, h.r);
    return { ...res, before };
}

/** Every directed edge of an index soup has its reverse. */
function openDirectedEdges(tri: Uint32Array): number {
    const seen = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (const [a, b] of [[tri[i], tri[i + 1]], [tri[i + 1], tri[i + 2]], [tri[i + 2], tri[i]]]) {
            const key = `${a}|${b}`, rev = `${b}|${a}`;
            if (seen.get(rev)) seen.set(rev, seen.get(rev)! - 1);
            else seen.set(key, (seen.get(key) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const n of seen.values()) open += Math.abs(n);
    return open;
}

describe.each(ELLIPTIC_FRAMES.map((f) => [f.name, f] as const))('ADR-107 slice 6 — a decal on an %s', (_n, frame) => {
    const make = () => ellipticHost(frame);

    it('the wall is elliptic and develops by quadrature', () => {
        const h = make();
        if (!hasRails(h.wall.surface)) throw new Error('no rails');
        expect([h.wall.surface.railA.curve.type, h.wall.surface.railB.curve.type]).toEqual(['ellipse', 'ellipse']);
        const hd = developSurfaceTrimHost(h.wall);
        expect(hd.ok).toBe(true);
        if (hd.ok) expect(hd.development.class).toBe('torsal');
    });

    it('imprints validator-clean, ΔV = ΔE = ΔF = ΔH = +1, the ring on the wall', () => {
        const h = make();
        const { disc, before } = imprint(h);
        expect(validateMesh(h.mesh, '+1', { expectClosed: true })).toEqual([]);
        const after = computeEulerPoincareCounts(h.mesh);
        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([1, 1, 1, 1]);
        expect(disc.surface.kind).toBe('host-patch');
        for (const p of ringOf(h.mesh, disc)) expect(offSurface(h.wall, p)).toBeLessThan(1e-9 * h.scale);
    });

    it('bounds a region of surface area πr² (an independent quadrature on the elliptic wall)', () => {
        const h = make();
        const { disc } = imprint(h);
        const want = Math.PI * h.r * h.r;
        const area = areaInsideRing(h.wall, ringOf(h.mesh, disc));
        expect(Math.abs(area - want) / want).toBeLessThan(2e-4);
        // The kernel's own area of the disc agrees.
        expect(Math.abs(computeFaceSurfaceArea(h.mesh, disc) - want) / want).toBeLessThan(5e-3);
    });

    it('survives save / load', () => {
        const h = make();
        const { disc } = imprint(h);
        const ring = ringOf(h.mesh, disc);
        const loaded = new Mesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(h.mesh.toJSON())));
        expect(validateMesh(loaded)).toEqual([]);
        const ring2 = ringOf(loaded, loaded.faces.get(disc.id)!);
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
        expect(out.distanceTo(at)).toBeLessThan(CHORD_5MM);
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

    it('render soup: watertight (so the rim is shared), the disc within the render deviation of the wall', () => {
        const h = make();
        const { disc } = imprint(h);
        const ids = new Map<string, number>();
        let k = 1;
        for (const f of h.mesh.faces.values()) ids.set(f.id, k++);
        const gl = halfEdgeToMeshGL(h.mesh, 0, undefined, ids);
        expect(openDirectedEdges(gl.triVerts)).toBe(0);
        const discId = ids.get(disc.id)!;
        let worst = 0;
        for (let t = 0; t < gl.faceID!.length; t++) {
            if (gl.faceID![t] !== discId) continue;
            for (let j = 0; j < 3; j++) {
                const i = gl.triVerts[3 * t + j];
                const p = new Vector3(gl.vertProperties[3 * i], gl.vertProperties[3 * i + 1], gl.vertProperties[3 * i + 2]);
                worst = Math.max(worst, offSurface(h.wall, p));
            }
        }
        // The render path's own contract (as on a right cylinder): within
        // the wall's own render deviation.
        expect(worst).toBeLessThanOrEqual(deviationOfSurface(h.wall) * 1.05);
    });

    it('BSP soup: the disc on the wall, the rim shared bitwise, closed', () => {
        const h = make();
        const { disc } = imprint(h);
        const polys = tessellateMeshForBsp(h.mesh, 'A');
        const discPolys = polys.filter((p) => p.sourceFace?.faceId === disc.id);
        expect(discPolys.length).toBeGreaterThan(16);
        let worst = 0;
        for (const p of discPolys) for (const v of p.vertices) worst = Math.max(worst, offSurface(h.wall, v));
        expect(worst).toBeLessThan(1e-9 * h.scale);
        const shared = rimSharedBitwise(polys.filter((p) => p.sourceFace?.faceId === h.wall.id), discPolys, h.scale);
        expect(shared.rim).toBeGreaterThan(32);
        expect(shared.missing).toBe(0);
        expect(openEdges(polys, quantKey(h.scale))).toBe(0);
    });

    it('an Offset bump lifts the cap exactly off the wall, both ways', () => {
        for (const sign of [1, -1]) {
            const h = make();
            const { disc } = imprint(h);
            const d = sign * 0.1 * h.r;
            const out: { topFace?: Face } = {};
            h.mesh.extrudeFace(disc, d, out);
            expect(validateMesh(h.mesh, '+1', { expectClosed: true })).toEqual([]);
            const cap = out.topFace!;
            expect(cap.surface.kind).toBe('host-patch');
            const rim = tessellateHalfEdge(cap.outerLoop!, MEASURE_DEV, h.mesh);
            for (const p of rim) expect(Math.abs(offSurface(h.wall, p) - Math.abs(d))).toBeLessThan(1e-6 * h.scale);
        }
    });

    it('the Offset tool plans a bump for a small push and a through-cut for one through the solid', () => {
        const h = make();
        const { disc } = imprint(h);
        expect(planOffset(h.mesh, disc, 0.1 * h.r)).toMatchObject({ kind: 'sub-region-bump' });
        expect(planOffset(h.mesh, disc, -0.1 * h.r)).toMatchObject({ kind: 'sub-region-bump' });
        expect(planOffset(h.mesh, disc, -4 * h.scale)).toMatchObject({ kind: 'disc-through-cut' });
    });

    it('the disc drills through the solid: one more tunnel', () => {
        const h = make();
        const { disc } = imprint(h);
        const before = computeEulerPoincareCounts(h.mesh);
        const res = carveDevelopedDiscThroughHost(h.mesh, disc);
        expect(res.carved).toBe(true);
        expect(validateMesh(h.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(h.mesh).G).toBe(before.G + 1);
    });

    it('a BSP Boolean across the elliptic wall carrying the decal leaves a clean closed solid', () => {
        const h = make();
        imprint(h);
        const cutter = cuboidAround(surfaceOf(h.wall)(0.8, 0.5), 0.08 * h.scale);
        const result = runDifference(h.mesh, cutter);
        expect(result.ok).toBe(true);
        if (result.ok) expectClosedSolid(result.mesh, 0);
    }, BOOLEAN_TIMEOUT);
});
