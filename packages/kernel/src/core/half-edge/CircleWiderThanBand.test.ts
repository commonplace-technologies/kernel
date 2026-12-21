/**
 * ADR-026 4c-X — a circle wider than its closed band is round
 * (`wraps-band` until now). Round the band it meets itself; it is drawn as
 * what it is on the wall: the seam pillar moved to the ruling through its
 * center, the ring cut where it meets itself, where it crosses that ruling
 * and where it runs off the wall, and the pieces imprinted together, so
 * every region of the wall between them is a `trimmed-rail` face simple in
 * the wall's own `(u, v)` — the region inside both the circle and its copy
 * (where the disc overlaps itself) among them.
 *
 * On a right cylinder (closed forms: the wall unrolled from its own
 * geometry, where the circle and its copy one turn over are two circles in
 * a strip), a right frustum (the unroll about the apex) and a band between
 * tilted circles that does not unroll (a discrete energy-minimizing
 * geodesic), each in three frames.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { loadHostPatchImpl } from './HostPatchCore';
import { DevelopedTrimRejection, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { checkCircleOnWall, imprintCircleOnWall } from './DevelopedCircleCrossing';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { railHostOf } from './RailHostView';
import { projectPointToRuledUV } from './PointLocation';
import { buildMonogonSolid, perpendicular } from './DevelopedArcTrim.testutil';
import { surfaceOf } from './TorsalDecal.testutil';
import { CROSS_FRAMES, type CrossFrame } from './DevelopedCircleCrossing.testutil';
import { FRAMES, discreteGeodesicDistance, tiltedBand } from './GeodesicCircle.testutil';
import { addWindowOnWall, loopUVOnWall, uvRegionArea } from './GeodesicCircleCrossing.testutil';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { digonBand, openEdges, quantKey, tJunctions } from '../bsp/TessellationGateway.hostPatch.testutil';
import { halfEdgeToMeshGL } from './MeshGLConverter';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const STRICT = { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true } as const;
const R = 5;
const H = 8;
/** On-surface radius: wider than the cylinder is round (2πR ≈ 31.4), less than twice. */
const RADIUS = 16;

function counts(mesh: HalfEdgeMesh, before: ReturnType<typeof computeEulerPoincareCounts>): number[] {
    const a = computeEulerPoincareCounts(mesh);
    return [a.V - before.V, a.E - before.E, a.F - before.F, a.H - before.H];
}

function newVertices(mesh: HalfEdgeMesh, before: ReadonlySet<string>): Vector3[] {
    return [...mesh.vertices.values()].filter((v) => !before.has(v.id)).map((v) => v.position.clone());
}

/** Every directed edge of an index soup has its reverse. */
function openDirectedEdges(tri: Uint32Array): number {
    const seen = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (const [a, b] of [[tri[i], tri[i + 1]], [tri[i + 1], tri[i + 2]], [tri[i + 2], tri[i]]]) {
            const rev = `${b}|${a}`;
            if (seen.get(rev)) seen.set(rev, seen.get(rev)! - 1);
            else seen.set(`${a}|${b}`, (seen.get(`${a}|${b}`) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const n of seen.values()) open += Math.abs(n);
    return open;
}

/** The faces lying on the wall (the wall itself and every piece of it). */
function wallPieces(mesh: HalfEdgeMesh): Face[] {
    return [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail' || f.surface.kind === 'ruled');
}

/** The closed checks every wide circle passes: validator, BSP and render soups, save / load. */
function expectSoundSolid(mesh: HalfEdgeMesh, scale: number): void {
    expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
    const polys = tessellateMeshForBsp(mesh, 'A');
    expect(openEdges(polys, quantKey(scale))).toBe(0);
    expect(tJunctions(polys, 1e-9 * scale)).toBe(0);
    expect(openDirectedEdges(halfEdgeToMeshGL(mesh, 0).triVerts)).toBe(0);
    const loaded = new HalfEdgeMesh();
    loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
    expect(validateMesh(loaded, '+1', STRICT)).toEqual([]);
}

// ─── The cylinder: closed forms ─────────────────────────────────────

/** `∫ √(r² − y²) dy`. */
function F(y: number, r: number): number {
    return (y * Math.sqrt(r * r - y * y) + r * r * Math.asin(y / r)) / 2;
}

describe.each(CROSS_FRAMES.map((f) => [f.name, f] as const))('a circle wider than a cylinder is round — %s', (_n, f: CrossFrame) => {
    function make() {
        const k = f.k;
        const { mesh, wall } = buildMonogonSolid({ center: f.center, axis: f.axis, radius: R * k, height: H * k });
        const e1 = perpendicular(f.axis);
        const e2 = f.axis.clone().cross(e1);
        const c: [number, number] = [0.3, 0.5];
        const C = surfaceOf(wall)(c[0], c[1]).sub(f.center);
        const thetaC = Math.atan2(C.dot(e2), C.dot(e1));
        /** Unrolled about the center: `x` along the wall from its ruling, `y` up from its height. */
        const unroll = (p: Vector3) => {
            const d = p.clone().sub(f.center);
            let t = Math.atan2(d.dot(e2), d.dot(e1)) - thetaC;
            while (t > Math.PI) t -= 2 * Math.PI;
            while (t <= -Math.PI) t += 2 * Math.PI;
            return { x: R * k * t, y: d.dot(f.axis) - (H * k) / 2 };
        };
        return { mesh, wall, c, k, unroll, scale: H * k };
    }

    it('imprints: the pillar moves to the center\'s ruling; V+6, E+10, F+4; every piece a trimmed-rail face; a sound closed solid', () => {
        const w = make();
        const before = computeEulerPoincareCounts(w.mesh);
        const res = imprintCircleOnWall(w.mesh, w.wall, w.c, RADIUS * w.k);
        expect(counts(w.mesh, before)).toEqual([6, 10, 4, 0]);
        expect(res.seam?.status).toBe('relocated');
        const pieces = wallPieces(w.mesh);
        expect(pieces).toHaveLength(5);
        for (const p of pieces) expect(p.surface.kind).toBe('trimmed-rail');
        expectSoundSolid(w.mesh, w.scale);
    });

    it('the crossings are where the circle and its copy one turn over meet, and where they leave the wall (closed form)', () => {
        const w = make();
        const vBefore = new Set(w.mesh.vertices.keys());
        imprintCircleOnWall(w.mesh, w.wall, w.c, RADIUS * w.k);
        const r = RADIUS * w.k, L = 2 * Math.PI * R * w.k, h = (H * w.k) / 2;
        const y0 = Math.sqrt(r * r - (L * L) / 4);
        const xr = Math.sqrt(r * r - h * h);
        const got = newVertices(w.mesh, vBefore).map(w.unroll).map((q) => ({ x: Math.abs(q.x), y: Math.abs(q.y) }));
        expect(got).toHaveLength(6);
        const self = got.filter((q) => Math.abs(q.y - h) > 1e-6 * w.scale);
        const rim = got.filter((q) => Math.abs(q.y - h) <= 1e-6 * w.scale);
        expect(self).toHaveLength(2);
        expect(rim).toHaveLength(4);
        for (const q of self) {
            expect(Math.abs(q.x - L / 2)).toBeLessThan(1e-9 * w.scale);
            expect(Math.abs(q.y - y0)).toBeLessThan(1e-9 * w.scale);
        }
        for (const q of rim) expect(Math.abs(q.x - xr)).toBeLessThan(1e-9 * w.scale);
    });

    it('the five regions are the circle\'s arrangement in the unrolled strip: two halves of the band, the overlap, two corners outside it', () => {
        const w = make();
        imprintCircleOnWall(w.mesh, w.wall, w.c, RADIUS * w.k);
        const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
        const r = RADIUS * w.k, L = 2 * Math.PI * R * w.k, h = (H * w.k) / 2;
        const y0 = Math.sqrt(r * r - (L * L) / 4);
        const lens = 4 * F(y0, r) - 2 * y0 * L;
        const corner = L * (h - y0) - 2 * (F(h, r) - F(y0, r));
        const half = 2 * ((L * y0 - F(y0, r)) + (F(h, r) - F(y0, r)));
        const want = [corner, corner, lens, half, half].sort((a, b) => a - b);
        const dev = 2 ** -20 * w.scale;
        const got = wallPieces(w.mesh).map((p) => uvRegionArea(host, loopUVOnWall(w.mesh, host, p, dev))).sort((a, b) => a - b);
        expect(got).toHaveLength(5);
        for (let i = 0; i < 5; i++) expect(Math.abs(got[i] - want[i]) / (L * 2 * h)).toBeLessThan(1e-6);
    });

    it('undo-able: a refusal leaves the mesh as it was (a circle more than twice round)', () => {
        const w = make();
        const json = JSON.stringify(w.mesh.toJSON());
        let err: unknown = null;
        try { imprintCircleOnWall(w.mesh, w.wall, w.c, 2 * Math.PI * R * w.k * 1.05); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(DevelopedTrimRejection);
        expect((err as DevelopedTrimRejection).reason).toBe('wraps-band');
        expect((err as DevelopedTrimRejection).message).toMatch(/more than twice around/);
        expect(JSON.stringify(w.mesh.toJSON())).toBe(json);
    });
});

// ─── The frustum: the unroll about the apex ──────────────────────────

describe.each(CROSS_FRAMES.map((f) => [f.name, f] as const))('a circle wider than a frustum is round — %s', (_n, f: CrossFrame) => {
    const TAPER = 0.6;
    it('imprints; every new vertex on the circle (unrolled about the apex, on one of its copies round the cone); a sound closed solid', () => {
        const k = f.k;
        const { mesh, wall } = buildMonogonSolid({ center: f.center, axis: f.axis, radius: R * k, height: H * k, scale: TAPER });
        const e1 = perpendicular(f.axis);
        const e2 = f.axis.clone().cross(e1);
        const apexH = (H * k) / (1 - TAPER);
        const apex = f.center.clone().addScaledVector(f.axis, apexH);
        const sector = (R * k) / Math.hypot(apexH, R * k);
        const unroll = (p: Vector3, turns: number) => {
            const d = p.clone().sub(f.center);
            const a = (Math.atan2(d.dot(e2), d.dot(e1)) + 2 * Math.PI * turns) * sector;
            const rho = p.distanceTo(apex);
            return { x: rho * Math.cos(a), y: rho * Math.sin(a) };
        };
        const c: [number, number] = [0.3, 0.5];
        const C = unroll(surfaceOf(wall)(c[0], c[1]), 0);
        const vBefore = new Set(mesh.vertices.keys());
        const before = computeEulerPoincareCounts(mesh);
        const r = 14 * k;
        imprintCircleOnWall(mesh, wall, c, r);
        expect(counts(mesh, before)).toEqual([5, 8, 3, 0]);
        expectSoundSolid(mesh, H * k);
        for (const p of newVertices(mesh, vBefore)) {
            const best = Math.min(...[-1, 0, 1].map((t) => { const q = unroll(p, t); return Math.abs(Math.hypot(q.x - C.x, q.y - C.y) - r); }));
            expect(best).toBeLessThan(1e-9 * H * k);
        }
    });
});

// ─── A band that does not unroll ─────────────────────────────────────

describe.each(FRAMES.map((f) => [f.name, f] as const))('a geodesic circle wider than a band between tilted circles is round — %s', (_n, f) => {
    it('imprints; each new vertex at geodesic distance r from the center (the long way round where it overlaps itself); a sound closed solid', () => {
        const w = tiltedBand(f);
        const c: [number, number] = [0.3, 0.5];
        const r = 2.2 * w.scale;
        const center = surfaceOf(w.host)(c[0], c[1]);
        const vBefore = new Set(w.mesh.vertices.keys());
        const before = computeEulerPoincareCounts(w.mesh);
        const res = imprintCircleOnWall(w.mesh, w.host, c, r);
        expect(counts(w.mesh, before)).toEqual([4, 6, 2, 0]);
        expect(res.seam?.status).toBe('relocated');
        expectSoundSolid(w.mesh, w.scale);
        // The center on the moved seam's chart.
        const host = railHostOf(w.mesh.faces.get(w.host.id))!;
        const cc = projectPointToRuledUV(center, host)!;
        for (const p of newVertices(w.mesh, vBefore)) {
            const uv = projectPointToRuledUV(p, host)!;
            // On one of the sheets a period either way of the center.
            const best = Math.min(...[-1, 0, 1].map((k) => Math.abs(discreteGeodesicDistance(host, [cc.u, cc.v], [uv.u + k, uv.v]) - r)));
            expect(best / r).toBeLessThan(1e-7);
        }
    }, 60_000);
});

// ─── What stays refused ─────────────────────────────────────────────

describe('a circle wider than its band: what stays refused (typed, the mesh untouched)', () => {
    function refusal(f: () => unknown): DevelopedTrimRejection {
        try { f(); } catch (e) { if (e instanceof DevelopedTrimRejection) return e; throw e; }
        throw new Error('not refused');
    }

    it('a column: the circle comes all the way round inside the rims', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: R, height: 80 });
        const json = JSON.stringify(mesh.toJSON());
        const e = refusal(() => imprintCircleOnWall(mesh, wall, [0.3, 0.5], RADIUS));
        expect(e.reason).toBe('wraps-band');
        expect(e.message).toMatch(/all the way around the wall between its edges/);
        expect(checkCircleOnWall(mesh, wall, [0.3, 0.5], RADIUS)?.reason).toBe('wraps-band');
        expect(JSON.stringify(mesh.toJSON())).toBe(json);
    });

    it('something drawn across the line through its center (where the seam must go)', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: R, height: H });
        addWindowOnWall({ mesh, host: wall }, { u0: 0.28, u1: 0.32, v0: 0.4, v1: 0.6 });
        const json = JSON.stringify(mesh.toJSON());
        const e = refusal(() => imprintCircleOnWall(mesh, wall, [0.3, 0.5], RADIUS));
        expect(e.reason).toBe('wraps-band');
        expect(e.message).toMatch(/where the wall's seam has to go/);
        expect(JSON.stringify(mesh.toJSON())).toBe(json);
    });

    it('a digon band (no seam pillar to move)', () => {
        const w = digonBand(R, H);
        const json = JSON.stringify(w.mesh.toJSON());
        // (Each half is a wall of its own: the circle is wider than the two
        // together, and does not reach this half at all.)
        const e = refusal(() => imprintCircleOnWall(w.mesh, w.host, [0.3, 0.5], RADIUS));
        expect(['wraps-band', 'exits-host-face']).toContain(e.reason);
        expect(JSON.stringify(w.mesh.toJSON())).toBe(json);
    });

    it('NOT refused: a decal already on the wall, clear of the line through the center, stays a hole in the piece that holds it', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: R, height: H });
        const decal = imprintDevelopedCircle(mesh, wall, [0.55, 0.5], 1);
        const before = computeEulerPoincareCounts(mesh);
        imprintCircleOnWall(mesh, wall, [0.3, 0.5], RADIUS);
        expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
        expect(counts(mesh, before)).toEqual([6, 10, 4, 0]);
        const holder = [...mesh.faces.values()].filter((f) => f.innerLoops.some((h) => h.twin?.face === decal.disc));
        expect(holder).toHaveLength(1);
        expect(holder[0].surface.kind).toBe('trimmed-rail');
    });
});
