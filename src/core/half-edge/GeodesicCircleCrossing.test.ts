/**
 * ADR-026 4c-X on walls that do not unroll (ADR-108 K1, K7, D7) — a
 * geodesic circle drawn across a window's edge, over the wall's edge,
 * across another circle or round an opening is imprinted with its
 * crossings (`DevelopedCircleCrossing.imprintCircleOnWall`), where it was
 * refused `crosses-edge` / `exits-host-face`.
 *
 * On a hyperbolic paraboloid, a general twisted quad and a ruled band
 * between tilted circles (a closed solid), each in three frames
 * (axis-aligned; rotated about a skew axis off the origin; building scale
 * tilted off the origin). Every number is checked against measures that
 * do not read the crossing code under test: distances by a discrete
 * energy-minimizing geodesic (`discreteGeodesicDistance`), areas by the
 * surface's own `|S_u × S_v|` over a `(u, v)` region
 * (`GeodesicCircleCrossing.testutil`), the disc's area by an independent
 * polar quadrature (`enclosedArea`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from 'three';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { loadHostPatchImpl } from './HostPatchCore';
import { DevelopedTrimRejection, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { checkCircleOnWall, imprintCircleOnWall } from './DevelopedCircleCrossing';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { RAIL_ACCESS } from './DevelopedArcTrim';
import { geodesicCircleUVAt, geodesicRadiusTo } from './GeodesicCircleTrim';
import { projectPointToRuledUV } from './PointLocation';
import { railHostOf } from './RailHostView';
import { raycastFace } from './RuledSurface';
import { planOffset } from './OffsetPlan';
import { isGeodesicCircleTrim, type GeodesicCircleTrim } from './EdgeCurve';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { openEdges, quantKey, tJunctions } from '../bsp/TessellationGateway.hostPatch.testutil';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { intersectCurves } from '../math/CurveIntersection';
import {
    FRAMES, chartNormal, chartPoint, discreteGeodesicDistance, enclosedArea, hyparSheet, tiltedBand, twistedQuad,
    type Frame, type GWall,
} from './GeodesicCircle.testutil';
import { addWindowOnWall, clipUV, loopUVOnWall, offWall, uvRegionArea } from './GeodesicCircleCrossing.testutil';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;
/** A fine chord budget for measuring areas, as a fraction of the wall. */
const MEASURE = 2 ** -20;

/** The window every fixture draws (`(u, v)` on the wall). */
const WIN = { u0: 0.3, u1: 0.5, v0: 0.35, v1: 0.65 } as const;

interface WallCase {
    make: (f: Frame) => GWall;
    /** Fractions of the wall's scale. */
    jamb: number;
    rim: number;
    /** Two crossing circles: centers `u` and the radius. */
    two: { a: number; b: number; r: number };
}

const WALLS: WallCase[] = [
    { make: hyparSheet, jamb: 0.12, rim: 0.15, two: { a: 0.45, b: 0.55, r: 0.1 } },
    { make: twistedQuad, jamb: 0.12, rim: 0.15, two: { a: 0.45, b: 0.55, r: 0.1 } },
    { make: (f) => tiltedBand(f), jamb: 0.12, rim: 0.15, two: { a: 0.48, b: 0.52, r: 0.1 } },
];

/** Vertices added since `before`. */
function newVertices(mesh: HalfEdgeMesh, before: ReadonlySet<string>): Vector3[] {
    return [...mesh.vertices.values()].filter((v) => !before.has(v.id)).map((v) => v.position.clone());
}

function counts(mesh: HalfEdgeMesh, before: ReturnType<typeof computeEulerPoincareCounts>): number[] {
    const a = computeEulerPoincareCounts(mesh);
    return [a.V - before.V, a.E - before.E, a.F - before.F, a.H - before.H];
}

/** The ring of a full geodesic circle at `n` uniform angles, `(u, v)` (the evaluator's own ring). */
function ringUV(host: Face, c: readonly [number, number], r: number, n = 512): Array<[number, number]> {
    const trim: GeodesicCircleTrim = {
        type: 'surface-trim', hostFaceId: host.id,
        uvCurve: { type: 'geodesic-circle', center: [c[0], c[1]], radius: r, startAngle: 0, sweepAngle: 2 * Math.PI },
    };
    return geodesicCircleUVAt(trim, host, RAIL_ACCESS, Array.from({ length: n }, (_, i) => i / n));
}

/** The discrete geodesic distance from `c` to the wall point `p`. */
function distanceFrom(host: Face, c: readonly [number, number], p: Vector3): number {
    const uv = projectPointToRuledUV(p, host)!;
    const u = uv.u + Math.round(c[0] - uv.u);
    return discreteGeodesicDistance(host, c, [u, uv.v]);
}

for (const f of FRAMES) {
    for (const wc of WALLS) {
        const name = wc.make(f).name;
        describe(`ADR-026 4c-X on a wall that does not unroll — ${name}`, () => {
            it('a circle across a window\'s jamb: two vertices on the jamb at geodesic distance r, two patches inside it (V+2, E+4, F+2)', () => {
                const w = wc.make(f);
                const pane = addWindowOnWall(w, WIN);
                const before = computeEulerPoincareCounts(w.mesh);
                const vBefore = new Set(w.mesh.vertices.keys());
                const c: [number, number] = [WIN.u1 + 0.02, 0.5];
                const r = wc.jamb * w.scale;
                const res = imprintCircleOnWall(w.mesh, w.host, c, r);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
                expect(counts(w.mesh, before)).toEqual([2, 4, 2, 0]);
                expect(w.mesh.faces.get(w.host.id)!.surface.kind).toBe('ruled');
                expect(w.mesh.faces.get(pane.id)!.surface.kind).toBe('host-patch');
                expect(res.inside).toHaveLength(2);
                for (const p of res.inside) expect(p.surface).toEqual({ kind: 'host-patch', hostFaceId: w.host.id, offset: 0 });
                for (const h of res.edges) expect(isGeodesicCircleTrim(h.curve)).toBe(true);
                const crossings = newVertices(w.mesh, vBefore);
                expect(crossings).toHaveLength(2);
                for (const p of crossings) {
                    const uv = projectPointToRuledUV(p, w.host)!;
                    expect(offWall(w.host, p)).toBeLessThan(1e-9 * w.scale);
                    expect(Math.abs(uv.u - WIN.u1)).toBeLessThan(1e-9);
                    expect(Math.abs(distanceFrom(w.host, c, p) - r) / r).toBeLessThan(1e-8);
                }
            });

            it('the two pieces inside it are the disc, cut along the jamb (areas by the surface integral)', () => {
                const w = wc.make(f);
                addWindowOnWall(w, WIN);
                const c: [number, number] = [WIN.u1 + 0.02, 0.5];
                const r = wc.jamb * w.scale;
                const res = imprintCircleOnWall(w.mesh, w.host, c, r);
                const dev = MEASURE * w.scale;
                const areas = res.inside.map((p) => uvRegionArea(w.host, loopUVOnWall(w.mesh, w.host, p, dev))).sort((a, b) => a - b);
                const ring = ringUV(w.host, c, r);
                const disc = enclosedArea(w.host, c, ring);
                expect(Math.abs(areas[0] + areas[1] - disc) / disc).toBeLessThan(1e-4);
                // The piece inside the window is the ring's part with u ≤ u1.
                const seg = uvRegionArea(w.host, clipUV(ring, 0, WIN.u1, -1));
                expect(Math.abs(areas[0] - Math.min(seg, disc - seg)) / disc).toBeLessThan(1e-4);
            });

            it('saves and loads; every piece still validates, and Offset of a piece is refused patch-unsupported, typed', () => {
                const w = wc.make(f);
                addWindowOnWall(w, WIN);
                const res = imprintCircleOnWall(w.mesh, w.host, [WIN.u1 + 0.02, 0.5], wc.jamb * w.scale);
                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(JSON.parse(JSON.stringify(w.mesh.toJSON())));
                expect(validateMesh(loaded, undefined, STRICT)).toEqual([]);
                expect(computeEulerPoincareCounts(loaded)).toEqual(computeEulerPoincareCounts(w.mesh));
                for (const p of res.inside) {
                    const plan = planOffset(w.mesh, p, 0.05 * w.scale);
                    expect(plan.kind).toBe('reject');
                    if (plan.kind === 'reject') expect(plan.code).toBe('patch-unsupported');
                }
            });

            it('a piece is picked on the wall, inside it', () => {
                const w = wc.make(f);
                addWindowOnWall(w, WIN);
                const c: [number, number] = [WIN.u1 + 0.02, 0.5];
                const res = imprintCircleOnWall(w.mesh, w.host, c, wc.jamb * w.scale);
                for (const p of res.inside) {
                    const uv = loopUVOnWall(w.mesh, w.host, p, 0.01 * w.scale);
                    // A point well inside the piece: its (u, v) centroid.
                    const m = uv.reduce((s, q) => [s[0] + q[0] / uv.length, s[1] + q[1] / uv.length], [0, 0]);
                    const at = chartPoint(w.host, m[0], m[1]);
                    const n = chartNormal(w.host, m[0], m[1]);
                    const ray = new Ray(at.clone().addScaledVector(n, 0.5 * w.scale), n.clone().negate());
                    const out = new Vector3();
                    expect(raycastFace(p, w.mesh.getFaceVertices(p), ray, out)).toBe(true);
                    expect(out.distanceTo(at)).toBeLessThan(1e-6 * w.scale);
                }
            });

            it('a circle over the wall\'s edge keeps the part on the wall: the rail split at geodesic distance r, the wall cut (trimmed-rail)', () => {
                const w = wc.make(f);
                const before = computeEulerPoincareCounts(w.mesh);
                const vBefore = new Set(w.mesh.vertices.keys());
                const c: [number, number] = [0.5, 0.05];
                const r = wc.rim * w.scale;
                const res = imprintCircleOnWall(w.mesh, w.host, c, r);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
                expect(counts(w.mesh, before)).toEqual([2, 3, 1, 0]);
                expect(res.inside).toHaveLength(1);
                expect(w.mesh.faces.get(w.host.id)!.surface.kind).toBe('trimmed-rail');
                expect(res.inside[0].surface.kind).toBe('trimmed-rail');
                const host = railHostOf(w.mesh.faces.get(w.host.id))!;
                for (const p of newVertices(w.mesh, vBefore)) {
                    const uv = projectPointToRuledUV(p, host)!;
                    expect(Math.abs(uv.v)).toBeLessThan(1e-9);
                    expect(Math.abs(distanceFrom(host, c, p) - r) / r).toBeLessThan(1e-8);
                }
                // The piece is the disc's part on the wall.
                const piece = uvRegionArea(host, loopUVOnWall(w.mesh, host, res.inside[0], MEASURE * w.scale));
                const want = uvRegionArea(host, clipUV(ringUV(host, c, r), 1, 0, 1));
                expect(Math.abs(piece - want) / want).toBeLessThan(1e-4);
            });

            it('a circle across another: both rings split where they cross, at geodesic distance r from both centers (V+2, E+4, F+2)', () => {
                const w = wc.make(f);
                const r = wc.two.r * w.scale;
                const a: [number, number] = [wc.two.a, 0.5], b: [number, number] = [wc.two.b, 0.5];
                imprintDevelopedCircle(w.mesh, w.host, a, r);
                const before = computeEulerPoincareCounts(w.mesh);
                const vBefore = new Set(w.mesh.vertices.keys());
                const res = imprintCircleOnWall(w.mesh, w.host, b, r);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
                expect(counts(w.mesh, before)).toEqual([2, 4, 2, 0]);
                expect(res.inside).toHaveLength(2);
                const crossings = newVertices(w.mesh, vBefore);
                expect(crossings).toHaveLength(2);
                for (const p of crossings) {
                    expect(Math.abs(distanceFrom(w.host, a, p) - r) / r).toBeLessThan(1e-8);
                    expect(Math.abs(distanceFrom(w.host, b, p) - r) / r).toBeLessThan(1e-8);
                }
                // The lens and the rest of the second disc make the disc.
                const dev = MEASURE * w.scale;
                const sum = res.inside.reduce((s, p) => s + uvRegionArea(w.host, loopUVOnWall(w.mesh, w.host, p, dev)), 0);
                const disc = enclosedArea(w.host, b, ringUV(w.host, b, r));
                expect(Math.abs(sum - disc) / disc).toBeLessThan(1e-4);
            });

            it('a circle round a window it does not cross is a decal holding the window', () => {
                const w = wc.make(f);
                const pane = addWindowOnWall(w, { u0: 0.48, u1: 0.52, v0: 0.47, v1: 0.53 });
                const before = computeEulerPoincareCounts(w.mesh);
                const res = imprintCircleOnWall(w.mesh, w.host, [0.5, 0.5], 0.2 * w.scale);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
                expect(counts(w.mesh, before)).toEqual([1, 1, 1, 1]);
                const disc = res.inside[0];
                expect(disc.innerLoops).toHaveLength(1);
                expect(w.mesh.faces.get(pane.id)).toBe(pane);
                expect(w.mesh.getFaceHalfEdges(disc, 0).every((h) => h.twin?.face === pane)).toBe(true);
            });
        });
    }
}

describe('ADR-026 4c-X on a wall that does not unroll — the seam, the corner, a touch', () => {
    for (const f of FRAMES) {
        it(`a circle across the band's seam pillar and a window's jamb: the pillar moves, the circle is cut (${f.name})`, () => {
            const w = tiltedBand(f);
            addWindowOnWall(w, { u0: 0.03, u1: 0.12, v0: 0.35, v1: 0.65 });
            const before = computeEulerPoincareCounts(w.mesh);
            const res = imprintCircleOnWall(w.mesh, w.host, [0.005, 0.5], 0.12 * w.scale);
            expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
            expect(counts(w.mesh, before)).toEqual([2, 4, 2, 0]);
            expect(res.seam?.status).toBe('relocated');
        });

        it(`a circle over a corner of the hypar crosses both edges there: one piece (${f.name})`, () => {
            const w = hyparSheet(f);
            const before = computeEulerPoincareCounts(w.mesh);
            const vBefore = new Set(w.mesh.vertices.keys());
            const c: [number, number] = [0.03, 0.04];
            const r = 0.15 * w.scale;
            const res = imprintCircleOnWall(w.mesh, w.host, c, r);
            expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
            expect(counts(w.mesh, before)).toEqual([2, 3, 1, 0]);
            expect(res.inside).toHaveLength(1);
            const host = railHostOf(w.mesh.faces.get(w.host.id))!;
            const ends = newVertices(w.mesh, vBefore).map((p) => projectPointToRuledUV(p, host)!);
            expect(ends.some((q) => Math.abs(q.u) < 1e-9)).toBe(true);
            expect(ends.some((q) => Math.abs(q.v) < 1e-9)).toBe(true);
            // The piece is the disc's quarter-ish part in the domain.
            const piece = uvRegionArea(host, loopUVOnWall(w.mesh, host, res.inside[0], MEASURE * w.scale));
            const want = uvRegionArea(host, clipUV(clipUV(ringUV(host, c, r), 0, 0, 1), 1, 0, 1));
            expect(Math.abs(piece - want) / want).toBeLessThan(1e-4);
        });

        it(`a circle that only touches a window's jamb is refused, typed, the mesh untouched; a hair larger crosses (${f.name})`, () => {
            const w = hyparSheet(f);
            addWindowOnWall(w, WIN);
            const c: [number, number] = [WIN.u1 + 0.05, 0.5];
            // The geodesic distance to the jamb `u = u1` (a straight line on
            // the hypar), minimized along it.
            let lo = WIN.v0 + 0.05, hi = WIN.v1 - 0.05;
            const d = (v: number) => geodesicRadiusTo(w.host, c, [WIN.u1, v], RAIL_ACCESS)!;
            for (let k = 0; k < 200; k++) {
                const m1 = hi - 0.618 * (hi - lo), m2 = lo + 0.618 * (hi - lo);
                if (d(m1) <= d(m2)) hi = m2; else lo = m1;
            }
            const touch = d(0.5 * (lo + hi));
            const json = JSON.stringify(w.mesh.toJSON());
            let err: unknown = null;
            try { imprintCircleOnWall(w.mesh, w.host, c, touch); } catch (e) { err = e; }
            expect(err).toBeInstanceOf(DevelopedTrimRejection);
            expect((err as DevelopedTrimRejection).reason).toBe('crosses-edge');
            expect((err as DevelopedTrimRejection).message).toMatch(/only touches/);
            expect(JSON.stringify(w.mesh.toJSON())).toBe(json);
            expect(checkCircleOnWall(w.mesh, w.host, c, touch)?.reason).toBe('crosses-edge');
            expect(checkCircleOnWall(w.mesh, w.host, c, touch * 1.01)).toBeNull();
            imprintCircleOnWall(w.mesh, w.host, c, touch * 1.01);
            expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
        });
    }
});

describe('ADR-026 4c-X on a wall that does not unroll — K1: a geodesic circle and any curve on its wall', () => {
    it.each(FRAMES.map((f) => [f.name, f] as const))('the crossing with a window\'s jamb is solved on both curves, method geodesic (%s)', (_n, f) => {
        const w = hyparSheet(f);
        const pane = addWindowOnWall(w, WIN);
        const c: [number, number] = [WIN.u1 + 0.02, 0.5];
        const r = 0.12 * w.scale;
        const ring: GeodesicCircleTrim = {
            type: 'surface-trim', hostFaceId: w.host.id,
            uvCurve: { type: 'geodesic-circle', center: c, radius: r, startAngle: 0, sweepAngle: 2 * Math.PI },
        };
        const jamb = w.mesh.getFaceHalfEdges(pane).find((h) => {
            const a = projectPointToRuledUV(h.twin!.vertex.position, w.host)!, b = projectPointToRuledUV(h.vertex.position, w.host)!;
            return Math.abs(a.u - WIN.u1) < 1e-9 && Math.abs(b.u - WIN.u1) < 1e-9;
        })!;
        const p0 = chartPoint(w.host, ...ringUV(w.host, c, r, 1)[0]);
        const res = intersectCurves(
            { curve: ring, start: p0, end: p0 },
            { curve: jamb.curve, start: jamb.twin!.vertex.position, end: jamb.vertex.position },
            { hostOf: (id) => w.mesh.faces.get(id) ?? null },
        );
        expect(res.kind).toBe('ok');
        if (res.kind !== 'ok') return;
        expect(res.method).toBe('geodesic');
        expect(res.crossings).toHaveLength(2);
        for (const x of res.crossings) {
            expect(x.tangent).toBe(false);
            expect(x.gap).toBeLessThan(1e-9 * w.scale);
            expect(Math.abs(distanceFrom(w.host, c, x.point) - r) / r).toBeLessThan(1e-8);
        }
    });
});

describe('ADR-026 4c-X on a wall that does not unroll — consumers (a closed band between tilted circles)', () => {
    /** A window and a circle across its jamb, and a circle over the top rim. */
    function crossedTop(f: Frame) {
        const w = tiltedBand(f);
        addWindowOnWall(w, WIN);
        const a = imprintCircleOnWall(w.mesh, w.host, [WIN.u1 + 0.02, 0.5], 0.12 * w.scale);
        const b = imprintCircleOnWall(w.mesh, w.host, [0.75, 0.95], 0.08 * w.scale);
        return { w, jamb: a.inside, rim: b.inside };
    }

    it.each(FRAMES.map((f) => [f.name, f] as const))('a closed solid; the BSP operand is closed and T-junction-free; every piece lies on the top (%s)', (_n, f) => {
        const { w, jamb, rim } = crossedTop(f);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
        const polys = tessellateMeshForBsp(w.mesh, 'A');
        expect(openEdges(polys, quantKey(w.scale))).toBe(0);
        expect(tJunctions(polys, 1e-9 * w.scale)).toBe(0);
        const host = railHostOf(w.mesh.faces.get(w.host.id))!;
        const ids = new Set([...jamb, ...rim].map((p) => p.id));
        const mine = polys.filter((p) => ids.has(p.sourceFace?.faceId ?? ''));
        expect(mine.length).toBeGreaterThan(0);
        let worst = 0;
        for (const p of mine) for (const v of p.vertices) worst = Math.max(worst, offWall(host, v));
        expect(worst).toBeLessThan(1e-9 * w.scale);
    }, 60_000);

    it.each(FRAMES.map((f) => [f.name, f] as const))('the render soup is watertight (%s)', (_n, f) => {
        const { w } = crossedTop(f);
        const gl = halfEdgeToMeshGL(w.mesh, 0);
        const seen = new Map<string, number>();
        const tri = gl.triVerts;
        for (let i = 0; i < tri.length; i += 3) {
            for (const [a, b] of [[tri[i], tri[i + 1]], [tri[i + 1], tri[i + 2]], [tri[i + 2], tri[i]]]) {
                const rev = `${b}|${a}`;
                if (seen.get(rev)) seen.set(rev, seen.get(rev)! - 1);
                else seen.set(`${a}|${b}`, (seen.get(`${a}|${b}`) ?? 0) + 1);
            }
        }
        let open = 0;
        for (const n of seen.values()) open += Math.abs(n);
        expect(open).toBe(0);
    }, 60_000);
});
