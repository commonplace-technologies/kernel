/**
 * ADR-026 4c-X (ADR-108 K1, K7) — a circle on a curved wall that crosses
 * an edge, runs off the wall, or meets another circle is imprinted with
 * its crossings (`DevelopedCircleCrossing.imprintCircleOnWall`), where the
 * decal imprint refused it (`crosses-edge`, `exits-host-face`).
 *
 * On a right cylinder, a right frustum and an oblique cylinder (a torsal
 * wall), each in three frames (axis-aligned; rotated off-origin; building
 * scale, tilted, off-origin). Every number is checked against measures
 * that do not read the development under test
 * (`DevelopedCircleCrossing.testutil`): the wall unrolled from its own
 * geometry (cylinder, frustum), where the circle is `|P − C| = r`, a
 * ruling a line and a rim a line or a circle about the apex, so the
 * pieces' areas are closed-form circular segments and lenses; on the
 * oblique cylinder the surface's own area integral and a discrete
 * geodesic distance.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from 'three';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { loadHostPatchImpl } from './HostPatchCore';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { DevelopedTrimRejection } from './DevelopedArcCore';
import { imprintCircleOnWall, checkCircleOnWall } from './DevelopedCircleCrossing';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { projectPointToRuledUV } from './PointLocation';
import { tessellateHalfEdge } from './EdgeTessellation';
import { railHostOf } from './RailHostView';
import { raycastFace } from './RuledSurface';
import { planOffset } from './OffsetPlan';
import { intersectCurves } from '../math/CurveIntersection';
import { isDevelopedArcTrim, type DevelopedArcTrim } from './EdgeCurve';
import { surfaceOf } from './TorsalDecal.testutil';
import { discreteGeodesicDistance, hyparSheet, FRAMES } from './GeodesicCircle.testutil';
import { digonBand, openEdges, quantKey, tJunctions } from '../bsp/TessellationGateway.hostPatch.testutil';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { flatPieceOfFace } from '../analysis/FlatPattern';
import {
    CROSS_FRAMES, CROSS_KINDS, WINDOW, addWindow, areaOnWall, crossWall, developedEdges, distanceToLine, lensArea, loopPoints,
    newVertices, polygonArea, segmentArea, type CrossWall,
} from './DevelopedCircleCrossing.testutil';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;

/** The wall point `S(u, v)` (the rail host read through its view). */
function S(w: CrossWall, u: number, v: number): Vector3 {
    return surfaceOf(railHostOf(w.mesh.faces.get(w.wall.id))!)(u, v);
}

/** The area of a face, from its outer loop: unrolled (cylinder, frustum), or integrated on the surface. */
function faceArea(w: CrossWall, f: Face, host: Face): number {
    const pts = loopPoints(w.mesh, f, 1e-5 * w.k);
    return w.unroll ? polygonArea(pts.map(w.unroll)) : areaOnWall(host, pts);
}

/** The circle's center and radius used throughout: on the window's right jamb, `r = 1`. */
function jambCircle(w: CrossWall): { c: [number, number]; r: number } {
    return { c: [WINDOW.u1 + 0.01, 0.375], r: 1 * w.k };
}

for (const kind of CROSS_KINDS) {
    describe.each(CROSS_FRAMES.map((f) => [f.name, f] as const))(`ADR-026 4c-X — a circle across a window's jamb, ${kind}, %s`, (_n, frame) => {
        it('imprints with its crossings: two vertices on the jamb and on the circle, the pieces inside it are patches', () => {
            const w = crossWall(kind, frame);
            const pane = addWindow(w);
            const before = computeEulerPoincareCounts(w.mesh);
            const vBefore = new Set(w.mesh.vertices.keys());
            const { c, r } = jambCircle(w);
            const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
            expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
            const after = computeEulerPoincareCounts(w.mesh);
            // The jamb split twice; two arcs; two new faces; the window
            // and the circle are one hole in the wall now.
            expect(after.V - before.V).toBe(2);
            expect(after.E - before.E).toBe(4);
            expect(after.F - before.F).toBe(2);
            expect(after.H - before.H).toBe(0);
            expect(w.mesh.faces.get(w.wall.id)!.surface.kind).toBe('ruled');
            expect(w.mesh.faces.get(pane.id)!.surface.kind).toBe('host-patch');
            expect(res.inside).toHaveLength(2);
            for (const f of res.inside) expect(f.surface.kind).toBe('host-patch');
            const crossings = newVertices(w.mesh, vBefore);
            expect(crossings).toHaveLength(2);
            const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
            for (const p of crossings) {
                const uv = projectPointToRuledUV(p, host)!;
                expect(Math.sqrt(uv.distSq)).toBeLessThan(1e-9 * w.scale);
                expect(Math.abs(uv.u - WINDOW.u1)).toBeLessThan(1e-9);
            }
            if (w.unroll) {
                const C = w.unroll(S(w, c[0], c[1]));
                const j0 = w.unroll(S(w, WINDOW.u1, 0)), j1 = w.unroll(S(w, WINDOW.u1, 1));
                for (const p of crossings) {
                    const q = w.unroll(p);
                    expect(Math.abs(Math.hypot(q.x - C.x, q.y - C.y) - r)).toBeLessThan(1e-9 * w.scale);
                    expect(distanceToLine(q, j0, j1)).toBeLessThan(1e-9 * w.scale);
                }
            } else {
                for (const p of crossings) {
                    const uv = projectPointToRuledUV(p, host)!;
                    const g = discreteGeodesicDistance(host, c, [uv.u, uv.v]);
                    expect(Math.abs(g - r) / r).toBeLessThan(1e-6);
                }
            }
        });

        it('the two pieces inside the circle are the circular segment the jamb cuts off and the rest of the disc', () => {
            const w = crossWall(kind, frame);
            addWindow(w);
            const { c, r } = jambCircle(w);
            const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
            const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
            const areas = res.inside.map((f) => faceArea(w, f, host)).sort((a, b) => a - b);
            const disc = Math.PI * r * r;
            expect(Math.abs(areas[0] + areas[1] - disc) / disc).toBeLessThan(1e-4);
            if (w.unroll) {
                const C = w.unroll(S(w, c[0], c[1]));
                const d = distanceToLine(C, w.unroll(S(w, WINDOW.u1, 0)), w.unroll(S(w, WINDOW.u1, 1)));
                const seg = segmentArea(r, d);
                expect(Math.abs(areas[0] - Math.min(seg, disc - seg)) / disc).toBeLessThan(1e-4);
            }
        });

        it('the wall’s outline is untouched and its rails still read; save / load keeps every piece', () => {
            const w = crossWall(kind, frame);
            addWindow(w);
            const { c, r } = jambCircle(w);
            imprintCircleOnWall(w.mesh, w.wall, c, r);
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(JSON.parse(JSON.stringify(w.mesh.toJSON())));
            expect(validateMesh(loaded, undefined, STRICT)).toEqual([]);
            for (const h of developedEdges(w.mesh)) {
                const a = tessellateHalfEdge(h, 1e-3 * w.k, w.mesh);
                const b = tessellateHalfEdge(loaded.halfEdges.get(h.id)!, 1e-3 * w.k, loaded);
                expect(b).toHaveLength(a.length);
                a.forEach((p, i) => expect(p.distanceTo(b[i])).toBeLessThan(1e-9 * w.scale));
            }
        });
    });
}

describe.each(CROSS_FRAMES.map((f) => [f.name, f] as const))('ADR-026 4c-X — a circle over a rim keeps the part on the wall, %s', (_n, frame) => {
    it('cylinder: the part on the wall is the disc less the segment past the rim', () => {
        const w = crossWall('cylinder', frame);
        const c: [number, number] = [0.3, 0.9];
        const r = 1.5 * w.k;
        const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
        expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
        expect(res.inside).toHaveLength(1);
        const C = w.unroll!(S(w, c[0], c[1]));
        const rim = w.unroll!(S(w, 0.3, 1)).y;
        const want = Math.PI * r * r - segmentArea(r, rim - C.y);
        const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
        expect(Math.abs(faceArea(w, res.inside[0], host) - want) / want).toBeLessThan(1e-4);
        // The crossings are on the rim and on the circle.
        for (const h of developedEdges(w.mesh)) {
            for (const p of [h.vertex.position, h.twin!.vertex.position]) {
                const q = w.unroll!(p);
                expect(Math.abs(q.y - rim)).toBeLessThan(1e-9 * w.scale);
                expect(Math.abs(Math.hypot(q.x - C.x, q.y - C.y) - r)).toBeLessThan(1e-9 * w.scale);
            }
        }
    });

    it('frustum: the part on the wall is the disc less its lens with the rim’s circle about the apex', () => {
        const w = crossWall('frustum', frame);
        const c: [number, number] = [0.3, 0.9];
        const r = 1.2 * w.k;
        const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
        expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
        expect(res.inside).toHaveLength(1);
        const C = w.unroll!(S(w, c[0], c[1]));
        const top = w.unroll!(S(w, 0.3, 1));
        const lTop = Math.hypot(top.x, top.y);
        const want = Math.PI * r * r - lensArea(r, lTop, Math.hypot(C.x, C.y));
        const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
        expect(Math.abs(faceArea(w, res.inside[0], host) - want) / want).toBeLessThan(1e-4);
    });

    it('oblique cylinder: the crossings are on the rail, at geodesic distance r', () => {
        const w = crossWall('oblique cylinder', frame);
        const c: [number, number] = [0.3, 0.9];
        const r = 1.2 * w.k;
        imprintCircleOnWall(w.mesh, w.wall, c, r);
        expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
        // (The wall is cut: read its surface through its rail view.)
        const host0 = railHostOf(w.mesh.faces.get(w.wall.id))!;
        for (const h of developedEdges(w.mesh)) {
            for (const p of [h.vertex.position, h.twin!.vertex.position]) {
                const uv = projectPointToRuledUV(p, host0)!;
                expect(Math.abs(uv.v - 1)).toBeLessThan(1e-9);
                expect(Math.abs(discreteGeodesicDistance(host0, c, [uv.u, 1]) - r) / r).toBeLessThan(1e-6);
            }
        }
    });
});

for (const kind of CROSS_KINDS) {
    describe.each(CROSS_FRAMES.map((f) => [f.name, f] as const))(`ADR-026 4c-X — a circle across another circle, ${kind}, %s`, (_n, frame) => {
        it('splits both rings where they cross; the pieces are the lens and the crescent', () => {
            const w = crossWall(kind, frame);
            const r = 1 * w.k;
            const a: [number, number] = [0.3, 0.5];
            const b: [number, number] = [0.34, 0.5];
            imprintDevelopedCircle(w.mesh, w.wall, a, r);
            const before = computeEulerPoincareCounts(w.mesh);
            const res = imprintCircleOnWall(w.mesh, w.wall, b, r);
            expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
            const after = computeEulerPoincareCounts(w.mesh);
            expect(after.V - before.V).toBe(2);
            expect(after.E - before.E).toBe(4);
            expect(after.F - before.F).toBe(2);
            expect(after.H - before.H).toBe(0);
            expect(res.inside).toHaveLength(2);
            const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
            const areas = res.inside.map((f) => faceArea(w, f, host)).sort((x, y) => x - y);
            const disc = Math.PI * r * r;
            expect(Math.abs(areas[0] + areas[1] - disc) / disc).toBeLessThan(1e-4);
            if (w.unroll) {
                const A = w.unroll(S(w, a[0], a[1])), B = w.unroll(S(w, b[0], b[1]));
                const lens = lensArea(r, r, Math.hypot(A.x - B.x, A.y - B.y));
                expect(Math.abs(areas[0] - Math.min(lens, disc - lens)) / disc).toBeLessThan(1e-4);
            }
        });
    });
}

describe.each(CROSS_FRAMES.map((f) => [f.name, f] as const))('ADR-026 4c-X — a circle that goes round what is there, %s', (_n, frame) => {
    it('round another circle: a decal whose disc holds the first (an annulus of area π(R² − r²))', () => {
        const w = crossWall('cylinder', frame);
        const r = 0.6 * w.k, R2 = 1.5 * w.k;
        const { disc: small } = imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], r);
        const before = computeEulerPoincareCounts(w.mesh);
        const res = imprintCircleOnWall(w.mesh, w.wall, [0.3, 0.5], R2);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
        const after = computeEulerPoincareCounts(w.mesh);
        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([1, 1, 1, 1]);
        expect(res.inside).toHaveLength(1);
        const ring = res.inside[0];
        expect(ring.innerLoops).toHaveLength(1);
        expect(ring.innerLoops[0].twin!.face).toBe(small);
        const outer = polygonArea(loopPoints(w.mesh, ring).map(w.unroll!));
        expect(Math.abs(outer - Math.PI * R2 * R2) / (Math.PI * R2 * R2)).toBeLessThan(1e-4);
    });

    it('round a window, over both rims: the wall is cut, the window kept whole in the piece inside', () => {
        const w = crossWall('cylinder', frame);
        const pane = addWindow(w);
        const res = imprintCircleOnWall(w.mesh, w.wall, [0.25, 0.375], 6 * w.k);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
        expect(res.inside).toHaveLength(1);
        const piece = res.inside[0];
        expect(piece.surface.kind).toBe('trimmed-rail');
        expect(piece.innerLoops).toHaveLength(1);
        expect(piece.innerLoops[0].twin!.face).toBe(w.mesh.faces.get(pane.id));
    });
});

describe('ADR-026 4c-X — a digon cylinder: the circle runs on over the seam ruling onto the other half', () => {
    it('both halves take their part of the circle, and the parts make the disc', () => {
        const w = digonBand(5, 8);
        const r = 1.5;
        const res = imprintCircleOnWall(w.mesh, w.host, [0.95, 0.5], r);
        expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
        expect(res.inside).toHaveLength(2);
        // Unrolled about the axis (z): angle × R from the center's angle, height.
        const c3 = S({ mesh: w.mesh, wall: w.host } as CrossWall, 0.95, 0.5);
        const a0 = Math.atan2(c3.y, c3.x);
        const unroll = (p: Vector3) => {
            let a = Math.atan2(p.y, p.x) - a0;
            while (a > Math.PI) a -= 2 * Math.PI;
            while (a <= -Math.PI) a += 2 * Math.PI;
            return { x: 5 * a, y: p.z };
        };
        const area = res.inside.reduce((s, f) => s + polygonArea(loopPoints(w.mesh, f).map(unroll)), 0);
        expect(Math.abs(area - Math.PI * r * r) / (Math.PI * r * r)).toBeLessThan(1e-4);
    });
});

describe('ADR-026 4c-X — what is still refused', () => {
    it('a circle wider than the band is round is cut where it overlaps itself (full coverage in CircleWiderThanBand.test.ts); more than twice round it is refused, wraps-band, the mesh untouched', () => {
        const w = crossWall('cylinder', CROSS_FRAMES[0]);
        expect(checkCircleOnWall(w.mesh, w.wall, [0.3, 0.5], 16)).toBeNull();
        const before = JSON.stringify(w.mesh.toJSON());
        expect(() => imprintCircleOnWall(w.mesh, w.wall, [0.3, 0.5], 33)).toThrow(DevelopedTrimRejection);
        expect(checkCircleOnWall(w.mesh, w.wall, [0.3, 0.5], 33)?.reason).toBe('wraps-band');
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
    });

    it('a circle that only touches another is imprinted through the touch (full coverage in CircleTouch.test.ts)', () => {
        const w = crossWall('cylinder', CROSS_FRAMES[0]);
        imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], 1);
        const before = computeEulerPoincareCounts(w.mesh);
        // Centers 2 apart along the wall (R = 5), radii 1: they touch.
        const c: [number, number] = [0.3 + 2 / (2 * Math.PI * 5), 0.5];
        expect(checkCircleOnWall(w.mesh, w.wall, c, 1)).toBeNull();
        const res = imprintCircleOnWall(w.mesh, w.wall, c, 1);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
        const after = computeEulerPoincareCounts(w.mesh);
        // (The first ring's own corner is the touch: it is not split.)
        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([1, 2, 1, 0]);
        expect(res.inside).toHaveLength(1);
    });

    it('a circle across the foot of a raised circle is refused (crosses-edge), the mesh untouched', () => {
        const w = crossWall('cylinder', CROSS_FRAMES[0]);
        const { disc } = imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], 1);
        w.mesh.extrudeFace(disc, 0.4);
        const before = JSON.stringify(w.mesh.toJSON());
        expect(() => imprintCircleOnWall(w.mesh, w.wall, [0.34, 0.5], 1)).toThrow(/foot of a raised/);
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
    });

    it('on a wall that does not unroll a circle across another is imprinted with its crossings too (geodesic circles; full coverage in GeodesicCircleCrossing.test.ts)', () => {
        const g = hyparSheet(FRAMES[0]);
        imprintDevelopedCircle(g.mesh, g.host, [0.5, 0.5], 0.3);
        const before = computeEulerPoincareCounts(g.mesh);
        const res = imprintCircleOnWall(g.mesh, g.host, [0.55, 0.5], 0.3);
        expect(validateMesh(g.mesh, undefined, STRICT)).toEqual([]);
        const after = computeEulerPoincareCounts(g.mesh);
        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([2, 4, 2, 0]);
        expect(res.inside.map((f) => f.surface.kind)).toEqual(['host-patch', 'host-patch']);
    });

    it('a piece of a split circle is not raised (Offset refuses it, typed)', () => {
        const w = crossWall('cylinder', CROSS_FRAMES[0]);
        addWindow(w);
        const { c, r } = jambCircle(w);
        const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
        for (const f of res.inside) {
            const plan = planOffset(w.mesh, f, 0.2);
            expect(plan.kind).toBe('reject');
            if (plan.kind === 'reject') expect(plan.code).toBe('patch-unsupported');
        }
    });
});

describe.each(CROSS_FRAMES.map((f) => [f.name, f] as const))('ADR-026 4c-X — splitEdge and K1 on a developed circle, %s', (_n, frame) => {
    it('splitEdge cuts a ring at a point of it, exactly: the new vertex is on the circle, the two arcs are the ring', () => {
        const w = crossWall('cylinder', frame);
        const r = 1 * w.k;
        const { trim, discEdge } = imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], r);
        const host = railHostOf(w.wall)!;
        const C = w.unroll!(S(w, 0.3, 0.5));
        const ringBefore = tessellateHalfEdge(discEdge, 1e-3 * w.k, w.mesh);
        // A point of the ring, from its own geometry: the unrolled circle at 70°.
        const target = ringBefore[Math.floor(ringBefore.length * 0.2)];
        const m = w.mesh.splitEdge(discEdge, target);
        expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
        const q = w.unroll!(m.position);
        expect(Math.abs(Math.hypot(q.x - C.x, q.y - C.y) - r)).toBeLessThan(1e-9 * w.scale);
        expect(m.position.distanceTo(target)).toBeLessThan(1e-6 * w.scale);
        const arcs = developedEdges(w.mesh);
        expect(arcs).toHaveLength(2);
        const sweep = arcs.reduce((s, h) => s + Math.abs((h.curve as DevelopedArcTrim).uvCurve.sweepAngle), 0);
        expect(sweep).toBeCloseTo(2 * Math.PI, 12);
        for (const h of arcs) {
            expect((h.curve as DevelopedArcTrim).uvCurve.center).toEqual(trim.uvCurve.center);
            for (const p of tessellateHalfEdge(h, 1e-3 * w.k, w.mesh)) {
                const u = w.unroll!(p);
                expect(Math.abs(Math.hypot(u.x - C.x, u.y - C.y) - r)).toBeLessThan(1e-9 * w.scale);
            }
        }
        void host;
    });

    it('K1: a developed arc and a window’s jamb meet in the development, on both curves to rounding', () => {
        const w = crossWall('cylinder', frame);
        const pane = addWindow(w);
        const jamb = w.mesh.getFaceHalfEdges(pane).find((h) => {
            const uv = projectPointToRuledUV(h.vertex.position, w.wall)!;
            const uo = projectPointToRuledUV(h.twin!.vertex.position, w.wall)!;
            return Math.abs(uv.u - WINDOW.u1) < 1e-9 && Math.abs(uo.u - WINDOW.u1) < 1e-9;
        })!;
        const { c, r } = jambCircle(w);
        const ring: DevelopedArcTrim = {
            type: 'surface-trim', hostFaceId: w.wall.id,
            uvCurve: { type: 'developed-arc', center: c, radius: r, startAngle: 0, sweepAngle: 2 * Math.PI },
        };
        const p0 = new Vector3();
        const res = intersectCurves(
            { curve: ring, start: p0, end: p0 },
            { curve: jamb.curve, start: jamb.twin!.vertex.position, end: jamb.vertex.position },
            { hostOf: (id) => w.mesh.faces.get(id) ?? null },
        );
        expect(res.kind).toBe('ok');
        if (res.kind !== 'ok') return;
        expect(res.method).toBe('development');
        expect(res.crossings).toHaveLength(2);
        const C = w.unroll!(S(w, c[0], c[1]));
        const j0 = w.unroll!(S(w, WINDOW.u1, 0)), j1 = w.unroll!(S(w, WINDOW.u1, 1));
        for (const x of res.crossings) {
            const q = w.unroll!(x.point);
            expect(Math.abs(Math.hypot(q.x - C.x, q.y - C.y) - r)).toBeLessThan(1e-9 * w.scale);
            expect(distanceToLine(q, j0, j1)).toBeLessThan(1e-9 * w.scale);
            expect(x.gap).toBeLessThan(1e-9 * w.scale);
        }
    });
});

describe('ADR-026 4c-X — consumers of a crossed circle (cylinder, rotated off-origin)', () => {
    const make = () => {
        const w = crossWall('cylinder', CROSS_FRAMES[1]);
        addWindow(w);
        const { c, r } = jambCircle(w);
        const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
        return { w, res, c, r };
    };

    it('picking: each piece picks over the wall where it is', () => {
        const { w, res } = make();
        const hd = developSurfaceTrimHost(w.wall);
        if (!hd.ok) throw new Error('no development');
        for (const f of res.inside) {
            const pts = loopPoints(w.mesh, f, 1e-3);
            const mid = pts.reduce((s, p) => s.add(p), new Vector3()).divideScalar(pts.length);
            const uv = projectPointToRuledUV(mid, w.wall)!;
            const at = hd.surfaceAt(uv.u, uv.v);
            const n = hd.frontNormal(uv.u, uv.v);
            const ray = new Ray(at.clone().addScaledVector(n, 3), n.clone().negate());
            const out = new Vector3();
            expect(raycastFace(f, w.mesh.getFaceVertices(f), ray, out)).toBe(true);
            expect(out.distanceTo(at)).toBeLessThan(1e-3);
        }
    });

    it('the developed arcs are true sub-arcs: each piece is the same circle', () => {
        const { w, c, r } = make();
        const arcs = developedEdges(w.mesh).filter((h) => isDevelopedArcTrim(h.curve)
            && (h.curve as DevelopedArcTrim).uvCurve.center[0] === c[0] + 0 && (h.curve as DevelopedArcTrim).uvCurve.radius === r);
        expect(arcs.length).toBeGreaterThanOrEqual(2);
        const C = w.unroll!(S(w, c[0], c[1]));
        for (const h of arcs) {
            for (const p of tessellateHalfEdge(h, 1e-3, w.mesh)) {
                const q = w.unroll!(p);
                expect(Math.abs(Math.hypot(q.x - C.x, q.y - C.y) - r)).toBeLessThan(1e-9 * w.scale);
            }
        }
    });
});

/** Every directed edge of an index soup has its reverse (watertight, consistently wound). */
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

/** A circle across a window's jamb, and a circle over the top rim, on one wall. */
function crossedTwice(kind: (typeof CROSS_KINDS)[number]) {
    const w = crossWall(kind, CROSS_FRAMES[1]);
    addWindow(w);
    const { c, r } = jambCircle(w);
    const a = imprintCircleOnWall(w.mesh, w.wall, c, r);
    const b = imprintCircleOnWall(w.mesh, w.wall, [0.75, 0.9], r);
    return { w, r, inside: [...a.inside, ...b.inside], jamb: a.inside, rim: b.inside };
}

describe.each(CROSS_KINDS.map((k) => [k] as const))('ADR-026 4c-X — consumers of crossed circles, %s (rotated, off-origin)', (kind) => {
    it('the BSP operand is closed, T-junction-free, and every piece’s triangles lie on the wall', () => {
        const { w, r, jamb } = crossedTwice(kind);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
        const polys = tessellateMeshForBsp(w.mesh, 'A');
        expect(openEdges(polys, quantKey(w.scale))).toBe(0);
        expect(tJunctions(polys, 1e-9 * w.scale)).toBe(0);
        const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
        const ids = new Set(jamb.map((f) => f.id));
        const mine = polys.filter((p) => ids.has(p.sourceFace?.faceId ?? ''));
        let worst = 0;
        for (const p of mine) for (const v of p.vertices) worst = Math.max(worst, Math.sqrt(projectPointToRuledUV(v, host)!.distSq));
        expect(worst).toBeLessThan(1e-9 * w.scale);
        // The two jamb pieces make the disc, less the chord sag of the rim.
        const a = bspArea(mine);
        expect(a).toBeLessThan(Math.PI * r * r * (1 + 1e-6));
        expect(a).toBeGreaterThan(Math.PI * r * r * (1 - 2e-3));
    }, 60_000);

    it('the render soup is watertight and the jamb pieces fill the disc', () => {
        const { w, r, jamb } = crossedTwice(kind);
        const ids = new Map<string, number>();
        let k = 1;
        for (const f of w.mesh.faces.values()) ids.set(f.id, k++);
        const gl = halfEdgeToMeshGL(w.mesh, 0, undefined, ids);
        expect(openDirectedEdges(gl.triVerts)).toBe(0);
        const want = new Set(jamb.map((f) => ids.get(f.id)));
        let area = 0;
        const P = (i: number) => new Vector3(gl.vertProperties[3 * i], gl.vertProperties[3 * i + 1], gl.vertProperties[3 * i + 2]);
        for (let t = 0; t < gl.triVerts.length / 3; t++) {
            if (!want.has(gl.faceID![t])) continue;
            const [a, b, c] = [P(gl.triVerts[3 * t]), P(gl.triVerts[3 * t + 1]), P(gl.triVerts[3 * t + 2])];
            area += b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
        }
        // Less the chord sag of the rim at the render budget, `(4/3)·dev/r`
        // of the disc, and never more.
        expect(area).toBeLessThan(Math.PI * r * r * (1 + 1e-6));
        expect(area).toBeGreaterThan(Math.PI * r * r * (1 - 2 * (4 / 3) * (CHORD_5MM / r)));
    }, 60_000);

    it('the flat pattern of the jamb pieces makes the disc', () => {
        const { w, r, jamb } = crossedTwice(kind);
        let area = 0;
        for (const f of jamb) {
            const piece = flatPieceOfFace(w.mesh, f);
            if (typeof piece === 'string') throw new Error(`no flat pattern: ${piece}`);
            area += polygonArea(piece.loops[0]);
        }
        expect(Math.abs(area - Math.PI * r * r) / (Math.PI * r * r)).toBeLessThan(5e-3);
    }, 60_000);
});

function bspArea(polys: ReturnType<typeof tessellateMeshForBsp>): number {
    let sum = 0;
    for (const p of polys) {
        const [a, b, c] = p.vertices;
        sum += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
    }
    return sum;
}
