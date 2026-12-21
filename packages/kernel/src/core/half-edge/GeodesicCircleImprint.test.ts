/**
 * ADR-108 D7 — a circle drawn on a wall that does not unroll, through the
 * consumers the developed circle already has: the imprint (a decal where
 * ADR-026 §4c refused `non-developable-host`), validator rule 15, the
 * `host-patch` disc inside it, save / load, picking, the BSP gateway and a
 * Boolean, the compose / render converter and the closed band's seam pillar.
 * (Offset of the disc — the bump and the drill — is `GeodesicDiscOffset.test.ts`.)
 *
 * Walls: the hyperbolic paraboloid `z = x·y`, a general twisted quad and a
 * ruled band between tilted circles (a closed solid), in three frames
 * (axis-aligned; rotated about a skew axis off the origin; building scale
 * tilted off the origin).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { bindSurfaceTrimHost, isGeodesicCircleTrim, type GeodesicCircleTrim } from './EdgeCurve';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { RAIL_ACCESS } from './DevelopedArcTrim';
import { geodesicCircleUVAt } from './GeodesicCircleTrim';
import { imprintDevelopedCircle, checkDevelopedCircle } from './DevelopedCircleImprint';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { tessellateHalfEdge } from './EdgeTessellation';
import { raycastFace } from './RuledSurface';
import { projectPointToRuledUV } from './PointLocation';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { relocateClosedBandSeam } from './ClosedBandSeamRelocation';
import { isGeodesicDiscFace } from './HostPatchCore';
import { computeFaceSurfaceArea } from './FaceArea';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { assembleBrep } from '../bsp/AssembleBrep';
import {
    BOOLEAN_TIMEOUT,
    area,
    cuboidAround,
    expectClosedSolid,
    openEdges,
    quantKey,
    rimSharedBitwise,
    runDifference,
    tJunctions,
} from '../bsp/TessellationGateway.hostPatch.testutil';
import {
    FRAMES,
    chartPoint,
    enclosedArea,
    hyparSheet,
    place,
    tiltedBand,
    twistedQuad,
    type Frame,
    type GWall,
} from './GeodesicCircle.testutil';
import { OWN_SIZE_DEVIATION, deviationOfSurface } from './RenderDeviation';
import { rewriteCurveRecord } from './EdgeCurveCopy.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const RULES = { checkLoopMembership: true, checkFaceLiveness: true, checkCoplanarFold: true } as const;

const WALLS: Array<{ make: (f: Frame) => GWall; r: number }> = [
    { make: hyparSheet, r: 0.8 },
    { make: twistedQuad, r: 0.9 },
    { make: (f) => tiltedBand(f), r: 1.5 },
];

describe('ADR-108 D7 — the imprint: a decal on a wall that does not unroll', () => {
    for (const f of FRAMES) {
        for (const { make, r } of WALLS) {
            const name = make(f).name;
            it(`[${name}] ΔV = ΔE = ΔF = ΔH = +1, a geodesic-circle rim, a host-patch disc, validator-clean`, () => {
                const w = make(f);
                const before = computeEulerPoincareCounts(w.mesh);
                const res = imprintDevelopedCircle(w.mesh, w.host, w.center, r * f.k);
                const after = computeEulerPoincareCounts(w.mesh);
                expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([1, 1, 1, 1]);
                expect([after.C, after.G]).toEqual([before.C, before.G]);
                expect(isGeodesicCircleTrim(res.trim)).toBe(true);
                expect(res.disc.surface).toEqual({ kind: 'host-patch', hostFaceId: w.host.id, offset: 0 });
                expect(isGeodesicDiscFace(res.disc)).toBe(true);
                expect(w.host.innerLoops).toHaveLength(1);
                expect(validateMesh(w.mesh, undefined, RULES)).toEqual([]);
                // The rim is the ring: every rendered point is on the wall.
                const rim = tessellateHalfEdge(res.discEdge, OWN_SIZE_DEVIATION, w.mesh);
                expect(rim.length).toBeGreaterThan(16);
                for (const p of rim) {
                    const uv = projectPointToRuledUV(p, w.host);
                    expect(Math.sqrt(uv!.distSq)).toBeLessThan(1e-9 * w.scale);
                }
            });
        }
        it(`[band, ${f.name}] the closed solid stays a closed +1 solid`, () => {
            const w = tiltedBand(f);
            imprintDevelopedCircle(w.mesh, w.host, w.center, 1.5 * f.k);
            expect(validateMesh(w.mesh, '+1', { ...RULES, expectClosed: true })).toEqual([]);
        });
    }

    it('a nested geodesic circle on a geodesic disc names the same wall', () => {
        const w = hyparSheet(FRAMES[1]);
        const outer = imprintDevelopedCircle(w.mesh, w.host, w.center, 1);
        const inner = imprintDevelopedCircle(w.mesh, outer.disc, w.center, 0.4);
        expect(inner.trim.hostFaceId).toBe(w.host.id);
        expect(inner.trim.uvCurve.type).toBe('geodesic-circle');
        expect(validateMesh(w.mesh, undefined, RULES)).toEqual([]);
    });

    it('a second circle that would cross the first is refused crosses-edge; one inside an opening, exits-host-face', () => {
        const w = hyparSheet(FRAMES[0]);
        imprintDevelopedCircle(w.mesh, w.host, w.center, 0.6);
        const shifted = projectPointToRuledUV(place(FRAMES[0], new Vector3(0.9, 0, 0)), w.host)!;
        const cross = checkDevelopedCircle(w.mesh, w.host, [shifted.u, shifted.v], 0.5);
        expect(cross?.reason).toBe('crosses-edge');
        // The center in the wall's hole: on the host face, not on the disc.
        expect(checkDevelopedCircle(w.mesh, w.host, w.center, 0.2)?.reason).toBe('exits-host-face');
        // Clear of it: accepted.
        const far = projectPointToRuledUV(place(FRAMES[0], new Vector3(-1.2, 1.2, -1.44)), w.host)!;
        expect(checkDevelopedCircle(w.mesh, w.host, [far.u, far.v], 0.3)).toBeNull();
    });

    it('a circle that would enclose an existing one (its center outside it) is refused crosses-edge', () => {
        const w = hyparSheet(FRAMES[0]);
        imprintDevelopedCircle(w.mesh, w.host, w.center, 0.3);
        const c = projectPointToRuledUV(place(FRAMES[0], new Vector3(0.4, 0, 0)), w.host)!;
        expect(checkDevelopedCircle(w.mesh, w.host, [c.u, c.v], 1)?.reason).toBe('crosses-edge');
        expect(checkDevelopedCircle(w.mesh, w.host, [c.u, c.v], 0.05)).toBeNull();
    });
});

describe('ADR-108 D7 — validator rule 15 on a geodesic-circle trim', () => {
    function decal(f = FRAMES[0]): { w: GWall; trim: GeodesicCircleTrim; disc: Face } {
        const w = hyparSheet(f);
        const res = imprintDevelopedCircle(w.mesh, w.host, w.center, 0.8);
        return { w, trim: res.trim as GeodesicCircleTrim, disc: res.disc };
    }

    it('positive: clean', () => {
        expect(validateMesh(decal().w.mesh)).toEqual([]);
    });

    it('15(i): a geodesic ring lifted off its wall bounds only a cap or a bump wall (an imprinted decal is neither)', () => {
        const { w, trim } = decal();
        rewriteCurveRecord(w.mesh, trim, (t) => { t.offset = 0.1; });
        expect(validateMesh(w.mesh).some((e) => /15\(i\)/.test(e))).toBe(true);
    });

    it('(e) a sweep short of a full turn on the self-loop', () => {
        const { w, trim } = decal();
        rewriteCurveRecord(w.mesh, trim, (t) => { t.uvCurve = { ...trim.uvCurve, sweepAngle: Math.PI }; });
        expect(validateMesh(w.mesh).some((e) => /15\(e\)/.test(e))).toBe(true);
    });

    it('(f) a ring that runs off the face', () => {
        const { w, trim } = decal();
        rewriteCurveRecord(w.mesh, trim, (t) => { t.uvCurve = { ...trim.uvCurve, radius: 3 }; });
        expect(validateMesh(w.mesh).some((e) => /15\(f\).*exits-host-face/.test(e))).toBe(true);
    });

    it('(f) past the cut locus on a closed band', () => {
        const w = tiltedBand(FRAMES[0], 1.5, 16, 15);
        const res = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 3.5);
        const trim = res.trim as GeodesicCircleTrim;
        rewriteCurveRecord(w.mesh, trim, (t) => { t.uvCurve = { ...trim.uvCurve, radius: 6 }; });
        expect(validateMesh(w.mesh).some((e) => /15\(f\).*past-cut-locus/.test(e))).toBe(true);
    });

    it('(g) a ring wound clockwise about the host is reported', () => {
        const { w, trim } = decal();
        rewriteCurveRecord(w.mesh, trim, (t) => { t.uvCurve = { ...trim.uvCurve, startAngle: 2 * Math.PI, sweepAngle: -2 * Math.PI }; });
        expect(validateMesh(w.mesh).some((e) => /15\(g\)/.test(e))).toBe(true);
    });

    it('the resolved-host cache must be bound', () => {
        const { w, trim } = decal();
        bindSurfaceTrimHost(trim, hyparSheet(FRAMES[0]).host);
        expect(validateMesh(w.mesh).some((e) => /resolved-host cache is stale/.test(e))).toBe(true);
    });
});

describe('ADR-108 D7 — save / load', () => {
    for (const f of FRAMES) {
        it(`[band, ${f.name}] the kind and the descriptor round-trip; the ring reads the same points`, () => {
            const w = tiltedBand(f);
            const res = imprintDevelopedCircle(w.mesh, w.host, w.center, 1.5 * f.k);
            const ring = tessellateHalfEdge(res.discEdge, OWN_SIZE_DEVIATION, w.mesh);
            const json = JSON.parse(JSON.stringify(w.mesh.toJSON()));
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(json);
            const he = loaded.halfEdges.get(res.discEdge.id)!;
            expect(he.curve.type === 'surface-trim' && he.curve.uvCurve).toEqual(res.trim.uvCurve);
            expect(validateMesh(loaded, '+1', { ...RULES, expectClosed: true })).toEqual([]);
            const again = tessellateHalfEdge(he, OWN_SIZE_DEVIATION, loaded);
            expect(again.length).toBe(ring.length);
            for (let i = 0; i < ring.length; i++) expect(again[i].distanceTo(ring[i])).toBe(0);
        });
    }
});

describe('ADR-108 D7 — picking', () => {
    for (const f of FRAMES) {
        it(`[hypar, ${f.name}] a ray at the center picks the disc on the wall; outside the ring, the wall`, () => {
            const w = hyparSheet(f);
            const res = imprintDevelopedCircle(w.mesh, w.host, w.center, 0.8 * f.k);
            const down = new Vector3(0, 0, -1).applyQuaternion(f.rot);
            const at = (x: number, y: number) => new Ray(place(f, new Vector3(x, y, x * y + 6)), down.clone());
            const out = new Vector3();
            // Inside the ring: the disc, at the surface point; the wall has a hole there.
            expect(raycastFace(res.disc, w.mesh.getFaceVertices(res.disc), at(0.2, -0.1), out)).toBe(true);
            expect(out.distanceTo(place(f, new Vector3(0.2, -0.1, -0.02)))).toBeLessThan(1e-6 * w.scale);
            expect(raycastFace(w.host, w.mesh.getFaceVertices(w.host), at(0.2, -0.1), out)).toBe(false);
            // Outside the ring, inside the sheet: the wall, not the disc.
            expect(raycastFace(w.host, w.mesh.getFaceVertices(w.host), at(1.3, 0.6), out)).toBe(true);
            expect(out.distanceTo(place(f, new Vector3(1.3, 0.6, 0.78)))).toBeLessThan(1e-6 * w.scale);
            expect(raycastFace(res.disc, w.mesh.getFaceVertices(res.disc), at(1.3, 0.6), out)).toBe(false);
        });
    }
});

describe('ADR-108 D7 — the BSP gateway and a Boolean on a wall carrying a geodesic decal', () => {
    for (const f of FRAMES) {
        it(`[band, ${f.name}] W: the operand's soup is watertight, the disc shares its rim bitwise and has the ring's area`, () => {
            const w = tiltedBand(f);
            const r = 1.5 * f.k;
            const res = imprintDevelopedCircle(w.mesh, w.host, w.center, r);
            const polys = tessellateMeshForBsp(w.mesh, 'A');
            const disc = polys.filter((p) => p.sourceFace?.faceId === res.disc.id);
            const host = polys.filter((p) => p.sourceFace?.faceId === w.host.id);
            expect(disc.length).toBeGreaterThan(16);
            let worst = 0;
            for (const p of disc) for (const v of p.vertices) worst = Math.max(worst, Math.sqrt(projectPointToRuledUV(v, w.host)!.distSq));
            expect(worst).toBeLessThan(1e-9 * w.scale);
            // Area: the independent quadrature of the ring's interior, less
            // the chord sag of a triangulated curved patch.
            const n = 256;
            const uvs = geodesicCircleUVAt(res.trim as GeodesicCircleTrim, w.host, RAIL_ACCESS, Array.from({ length: n }, (_, i) => i / n));
            const exact = enclosedArea(w.host, w.center, uvs);
            const a = area(disc);
            expect(a).toBeLessThan(exact * (1 + 1e-6));
            expect(a).toBeGreaterThan(exact * (1 - 2e-3));
            const shared = rimSharedBitwise(host, disc, w.scale);
            expect(shared.rim).toBeGreaterThan(32);
            expect(shared.missing).toBe(0);
            expect(openEdges(polys, quantKey(w.scale))).toBe(0);
            expect(tJunctions(polys, 1e-9 * w.scale)).toBe(0);
            expectClosedSolid(assembleBrep(polys), 0);
        }, BOOLEAN_TIMEOUT);
    }

    for (const f of FRAMES.slice(0, 2)) {
        it(`[band, ${f.name}] a cuboid cut clear of the decal differences to a clean closed solid`, () => {
            const w = tiltedBand(f);
            imprintDevelopedCircle(w.mesh, w.host, w.center, 1.5 * f.k);
            const cutter = cuboidAround(chartPoint(w.host, w.center[0] + 0.5, 0.5), 0.1 * w.scale);
            const result = runDifference(w.mesh, cutter);
            expect(result.ok).toBe(true);
            if (result.ok) expectClosedSolid(result.mesh, 0);
        }, BOOLEAN_TIMEOUT);
    }
});

describe('ADR-108 D7 — the compose / render converter', () => {
    /** Index soup of `mesh`, face ids numbered. */
    function render(mesh: HalfEdgeMesh) {
        const ids = new Map<string, number>();
        let k = 1;
        for (const face of mesh.faces.values()) ids.set(face.id, k++);
        return { gl: halfEdgeToMeshGL(mesh, 0, undefined, ids), ids };
    }
    function openDirected(tri: Uint32Array): number {
        const count = new Map<string, number>();
        for (let i = 0; i < tri.length; i += 3) {
            for (let j = 0; j < 3; j++) {
                const e = `${tri[i + j]}>${tri[i + (j + 1) % 3]}`;
                count.set(e, (count.get(e) ?? 0) + 1);
            }
        }
        let open = 0;
        for (const [e, c] of count) {
            const [a, b] = e.split('>');
            open += Math.abs(c - (count.get(`${b}>${a}`) ?? 0));
        }
        return open;
    }
    /** Area of `face`'s triangles, and how far their centroids sit off the wall. */
    function faceSoup(s: ReturnType<typeof render>, face: Face, host: Face): { area: number; maxOff: number; tris: number } {
        const id = s.ids.get(face.id)!;
        const { triVerts: tri, vertProperties: pos } = s.gl;
        const v = (i: number) => new Vector3(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
        let area = 0, maxOff = 0, tris = 0;
        for (let t = 0; t < tri.length / 3; t++) {
            if (s.gl.faceID![t] !== id) continue;
            tris++;
            const [a, b, c] = [v(tri[3 * t]), v(tri[3 * t + 1]), v(tri[3 * t + 2])];
            area += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
            const cen = a.add(b).add(c).divideScalar(3);
            maxOff = Math.max(maxOff, Math.sqrt(projectPointToRuledUV(cen, host)!.distSq));
        }
        return { area, maxOff, tris };
    }

    for (const f of FRAMES) {
        it(`[band, ${f.name}] the soup is watertight; the disc lies on the wall within the render budget and has the ring's area`, () => {
            const plain = tiltedBand(f);
            const plainWall = faceSoup(render(plain.mesh), plain.host, plain.host);
            const w = tiltedBand(f);
            const r = 1.5 * f.k;
            const res = imprintDevelopedCircle(w.mesh, w.host, w.center, r);
            const s = render(w.mesh);
            expect(openDirected(s.gl.triVerts)).toBe(0);
            const disc = faceSoup(s, res.disc, w.host);
            const wall = faceSoup(s, w.mesh.faces.get(w.host.id)!, w.host);
            expect(disc.tris).toBeGreaterThan(16);
            // On the wall as closely as the wall's own grid is: a cell of a
            // surface that does not unroll is twisted, so a triangle's
            // centroid leaves it by the twist as well as the chord budget.
            expect(disc.maxOff).toBeLessThanOrEqual(Math.max(deviationOfSurface(w.host), plainWall.maxOff) * 1.05);
            // Wall + disc = the plain wall: the hole is exactly the disc (up
            // to how the twisted cells across the rim are split).
            expect(Math.abs(wall.area + disc.area - plainWall.area) / plainWall.area).toBeLessThan(1e-4);
            const n = 256;
            const uvs = geodesicCircleUVAt(res.trim as GeodesicCircleTrim, w.host, RAIL_ACCESS, Array.from({ length: n }, (_, i) => i / n));
            const exact = enclosedArea(w.host, w.center, uvs);
            expect(Math.abs(disc.area - exact) / exact).toBeLessThan(2e-3);
        }, 60_000);
    }
});

describe('ADR-108 D7 — a decal across a closed band\'s seam moves the seam pillar', () => {
    for (const f of FRAMES) {
        it(`[band, ${f.name}] the imprint relocates the pillar off the decal; the ring reads the same points`, () => {
            const w = tiltedBand(f);
            const res = imprintDevelopedCircle(w.mesh, w.host, [0, 0.5], 1.5 * f.k, { relocateSeam: false });
            const before = tessellateHalfEdge(res.discEdge, OWN_SIZE_DEVIATION, w.mesh);
            const out = relocateClosedBandSeam(w.mesh, w.host);
            expect(out.status).toBe('relocated');
            const after = tessellateHalfEdge(res.discEdge, OWN_SIZE_DEVIATION, w.mesh);
            expect(after.length).toBe(before.length);
            for (let i = 0; i < before.length; i++) expect(after[i].distanceTo(before[i])).toBeLessThan(1e-9 * w.scale);
            expect(validateMesh(w.mesh, '+1', { ...RULES, expectClosed: true })).toEqual([]);
        });
    }
});

describe('ADR-108 D7 — area, bounds and copies read the ring', () => {
    for (const f of FRAMES) {
        it(`[hypar, ${f.name}] the disc's surface area is the area the ring encloses; the wall's drops by it`, () => {
            const plain = hyparSheet(f);
            const whole = computeFaceSurfaceArea(plain.mesh, plain.host);
            const w = hyparSheet(f);
            const r = 0.8 * f.k;
            const res = imprintDevelopedCircle(w.mesh, w.host, w.center, r);
            const n = 256;
            const uvs = geodesicCircleUVAt(res.trim as GeodesicCircleTrim, w.host, RAIL_ACCESS, Array.from({ length: n }, (_, i) => i / n));
            const exact = enclosedArea(w.host, w.center, uvs);
            expect(Math.abs(computeFaceSurfaceArea(w.mesh, res.disc) - exact) / exact).toBeLessThan(1e-4);
            const wall = computeFaceSurfaceArea(w.mesh, w.mesh.faces.get(w.host.id)!);
            expect(Math.abs(wall + exact - whole) / whole).toBeLessThan(1e-4);
        });

        it(`[hypar, ${f.name}] the disc's bounding sphere holds its ring`, () => {
            const w = hyparSheet(f);
            const res = imprintDevelopedCircle(w.mesh, w.host, w.center, 0.8 * f.k);
            const sphere: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
            computeFaceBoundingSphere(res.disc, [], sphere);
            expect(Number.isFinite(sphere.maxRsq)).toBe(true);
            const c = new Vector3(sphere.cx, sphere.cy, sphere.cz);
            for (const p of tessellateHalfEdge(res.discEdge, OWN_SIZE_DEVIATION, w.mesh)) {
                expect(p.distanceToSquared(c)).toBeLessThanOrEqual(sphere.maxRsq);
            }
        });
    }

    it('a copy of the wall with its decal keeps the geodesic circle, on the copied wall', () => {
        const w = tiltedBand(FRAMES[1]);
        imprintDevelopedCircle(w.mesh, w.host, w.center, 1.5);
        const ids = new Set([...w.mesh.vertices.keys()]);
        w.mesh.duplicateEntitiesMapped(ids);
        const rings = [...w.mesh.halfEdges.values()].filter((h) => isGeodesicCircleTrim(h.curve));
        expect(rings).toHaveLength(4);
        const hosts = new Set(rings.map((h) => (h.curve as GeodesicCircleTrim).hostFaceId));
        expect(hosts.size).toBe(2);
        expect(validateMesh(w.mesh)).toEqual([]);
    });
});
