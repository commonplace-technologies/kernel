/**
 * ADR-026 Phase 4c, slice 4c-0 — downstream consumers of a one-edge
 * (monogon) inner loop on a planar face.
 *
 * Fixture: a 4 × 4 × 2 cuboid (top at z = 0) with a radius-1 circle
 * imprinted on its top by `imprintMonogon` — the topology the Circle tool
 * will author once it switches over (the tool today authors three arcs
 * because `punchHole` refused a monogon; this slice lifts that).
 *
 * Every consumer that reads `face.innerLoops` has to see the circle as a
 * real hole: render boundary tessellation, the planar `raycastFace` branch,
 * the BSP gateway's `pushPlanarFace`, the composer's `halfEdgeToMeshGL`,
 * save / load, and Offset on the disc (pull up → boss, push down → pocket,
 * push through → through-hole; the tool's gesture: a host test).
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { earcut } from '../math/earcut';

import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { tessellateFaceBoundaryAllLoops } from './EdgeTessellation';
import { raycastFace } from './RuledSurface';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from '../scene/railSweepLoader';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { meshDifference } from '../bsp/MeshBoolean';
import { addCuboidShell } from './CuboidBuilder';
import { cuboid, circle, startOf, eulerCounts, openDirectedEdges, signedVolume, soupFromBsp } from './ImprintMonogon.testutil';
import { subRegionOffset, measureSubRegionWallDepth } from './SubRegionExtrude';

// The rail sweep registers the kernel's Boolean composer, which the through-cut composes with.
beforeAll(async () => {
    await loadKernel();
    await loadRailSweep();
});

const R = 1;

function imprinted(): { mesh: HalfEdgeMesh; top: Face; disc: Face } {
    const { mesh, top } = cuboid();
    const arc = circle(new Vector3(0, 0, 0), R, new Vector3(0, 0, 1));
    const { disc } = mesh.imprintMonogon(top, startOf(arc), arc, { kind: 'planar' });
    return { mesh, top, disc };
}

/** Signed XY area of a closed polyline (positive = CCW about +z). */
function signedAreaXY(pts: readonly Vector3[]): number {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
}

function triArea(a: Vector3, b: Vector3, c: Vector3): number {
    return new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
}

describe('ADR-026 4c-0 downstream — render boundary tessellation', () => {
    it('the host tessellates with the circle as a CW hole ring; the disc as a CCW ring of area πr²', () => {
        const { mesh, top, disc } = imprinted();
        const hostLoops = tessellateFaceBoundaryAllLoops(mesh, top);
        expect(hostLoops.innerLoops).toHaveLength(1);
        const ring = hostLoops.innerLoops[0].points;
        expect(ring.length).toBeGreaterThan(16);
        for (const p of ring) expect(Math.hypot(p.x, p.y)).toBeCloseTo(R, 9);
        expect(signedAreaXY(hostLoops.outer.points)).toBeGreaterThan(0);
        expect(signedAreaXY(ring)).toBeLessThan(0);

        const discLoops = tessellateFaceBoundaryAllLoops(mesh, disc);
        expect(signedAreaXY(discLoops.outer.points)).toBeGreaterThan(0);
        // Inscribed polygon under the render chord budget (0.005 sag).
        const discArea = Math.abs(signedAreaXY(discLoops.outer.points));
        expect(discArea).toBeGreaterThan(Math.PI * R * R * 0.99);
        expect(discArea).toBeLessThanOrEqual(Math.PI * R * R);

        // The renderer's earcut-with-holes path (the host's renderer):
        // the holed top covers 16 − πr² and nothing inside the circle.
        const pts = [...hostLoops.outer.points, ...ring];
        const idx = earcut(pts.flatMap((p) => [p.x, p.y]), [hostLoops.outer.points.length]);
        let area = 0;
        for (let i = 0; i < idx.length; i += 3) {
            const a = pts[idx[i]], b = pts[idx[i + 1]], c = pts[idx[i + 2]];
            area += triArea(a, b, c);
            const cx = (a.x + b.x + c.x) / 3, cy = (a.y + b.y + c.y) / 3;
            expect(Math.hypot(cx, cy)).toBeGreaterThan(R * 0.9);
        }
        expect(area).toBeCloseTo(16 - discArea, 9);
    });
});

describe('ADR-026 4c-0 downstream — raycastFace (planar branch)', () => {
    it('a ray inside the circle picks the DISC and misses the host; outside it picks the host', () => {
        const { mesh, top, disc } = imprinted();
        const down = (x: number, y: number) => new Ray(new Vector3(x, y, 5), new Vector3(0, 0, -1));
        const hit = new Vector3();
        const topVerts = mesh.getFaceVertices(top, 'outer');
        const discVerts = mesh.getFaceVertices(disc, 'outer');

        expect(raycastFace(top, topVerts, down(0.2, 0.3), hit)).toBe(false);
        expect(raycastFace(disc, discVerts, down(0.2, 0.3), hit)).toBe(true);
        expect(hit.z).toBeCloseTo(0, 12);

        expect(raycastFace(top, topVerts, down(1.5, 1.5), hit)).toBe(true);
        expect(raycastFace(disc, discVerts, down(1.5, 1.5), hit)).toBe(false);
        // Just inside / just outside the rim.
        expect(raycastFace(disc, discVerts, down(0.99, 0), hit)).toBe(true);
        expect(raycastFace(top, topVerts, down(1.01, 0), hit)).toBe(true);
        expect(raycastFace(top, topVerts, down(0.99, 0), hit)).toBe(false);
    });
});

describe('ADR-026 4c-0 downstream — BSP gateway (pushPlanarFace)', () => {
    it('emits a watertight, outward soup: the holed top plus the disc, sharing one rim', () => {
        const { mesh, top, disc } = imprinted();
        const polys = tessellateMeshForBsp(mesh, 'a');
        const soup = soupFromBsp(polys);
        expect(openDirectedEdges(soup)).toBe(0);
        expect(signedVolume(soup)).toBeCloseTo(32, 6);

        const area = (id: string) => polys
            .filter((p) => p.sourceFace?.faceId === id)
            .reduce((s, p) => s + triArea(p.vertices[0], p.vertices[1], p.vertices[2]), 0);
        const discArea = area(disc.id);
        // Inscribed polygon under the Boolean chord budget: within 1% of πr².
        expect(discArea).toBeGreaterThan(Math.PI * 0.99);
        expect(discArea).toBeLessThanOrEqual(Math.PI);
        expect(area(top.id) + discArea).toBeCloseTo(16, 9);
        for (const p of polys.filter((q) => q.sourceFace?.faceId === disc.id)) {
            expect(p.normal.z).toBeGreaterThan(0.999);
        }
    });

    it('a Boolean difference through the imprinted top is validator-clean', () => {
        const { mesh } = imprinted();
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, { min: new Vector3(-0.5, -3, -1), max: new Vector3(0.5, 3, 1) });
        const res = meshDifference(mesh, cutter);
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});

describe('ADR-026 4c-0 downstream — halfEdgeToMeshGL (composer / render soup)', () => {
    it('is watertight and encloses the cuboid volume', () => {
        const { mesh } = imprinted();
        const gl = halfEdgeToMeshGL(mesh, 1);
        const P = (i: number) => new Vector3(
            gl.vertProperties[3 * i], gl.vertProperties[3 * i + 1], gl.vertProperties[3 * i + 2]);
        const tris: [Vector3, Vector3, Vector3][] = [];
        for (let i = 0; i < gl.triVerts.length; i += 3) {
            tris.push([P(gl.triVerts[i]), P(gl.triVerts[i + 1]), P(gl.triVerts[i + 2])]);
        }
        expect(openDirectedEdges(tris)).toBe(0);
        expect(signedVolume(tris)).toBeCloseTo(32, 4);
    });
});

describe('ADR-026 4c-0 downstream — save / load', () => {
    it('round-trips: same counts, the hole stays an inner loop, still validator-clean', () => {
        const { mesh, top, disc } = imprinted();
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(eulerCounts(copy)).toEqual(eulerCounts(mesh));
        const top2 = copy.faces.get(top.id)!;
        const disc2 = copy.faces.get(disc.id)!;
        expect(top2.innerLoops).toHaveLength(1);
        expect(top2.innerLoops[0].twin).toBe(disc2.outerLoop);
        expect(top2.innerLoops[0].next).toBe(top2.innerLoops[0]);
        expect(validateMesh(copy, '+1', { expectClosed: true })).toEqual([]);
        // Winding survives (it is derived, not stored).
        const ring = tessellateFaceBoundaryAllLoops(copy, top2).innerLoops[0].points;
        expect(signedAreaXY(ring)).toBeLessThan(0);
    });
});

function counts(mesh: HalfEdgeMesh) {
    const c = computeEulerPoincareCounts(mesh);
    return { ...c, chi: c.V - c.E + c.F - c.H };
}

// Offset on the disc through the Offset tool's gesture: a host test.

describe('ADR-026 4c-0 downstream — subRegionOffset (the kernel sub-region dispatcher)', () => {
    it('measures the wall depth under a monogon disc from its densified ring (was +∞: one corner)', () => {
        const { mesh, top } = imprinted();
        const { depth, inwardNormal } = measureSubRegionWallDepth(mesh, top, top.innerLoops[0]);
        expect(depth).toBeCloseTo(2, 6);
        expect(inwardNormal?.z).toBeCloseTo(-1, 9);
    });

    it('a shallow push bumps (pocket); a push past the wall carves a genus-1 through-hole', () => {
        const a = imprinted();
        const bump = subRegionOffset(a.mesh, a.top, a.top.innerLoops[0], -0.5);
        expect(bump.path).toBe('bump');
        expect(validateMesh(a.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(counts(a.mesh).chi).toBe(2);

        const b = imprinted();
        const cut = subRegionOffset(b.mesh, b.top, b.top.innerLoops[0], -2.5);
        expect(cut.path).toBe('through-cut');
        if (cut.path !== 'through-cut') return;
        expect(cut.carved).toBe(true);
        expect(validateMesh(b.mesh, '+1', { expectClosed: true })).toEqual([]);
        const c = counts(b.mesh);
        expect(c.C).toBe(1);
        expect(c.G).toBe(1);
        expect(c.chi).toBe(0);
    });
});
