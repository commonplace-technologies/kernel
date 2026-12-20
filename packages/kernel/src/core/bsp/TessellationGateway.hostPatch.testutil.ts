/**
 * Shared fixtures and soup measures for the ADR-026 4c-4 BSP-gateway
 * decal tests (`TessellationGateway.hostPatch*.test.ts`). Callers must
 * `await loadHostPatchImpl()` first.
 * @internal
 */
import { expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { hasRails } from '../half-edge/FaceSurface';
import { buildMonogonSolid, perpendicular } from '../half-edge/DevelopedArcTrim.testutil';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { tessellateMeshForBsp } from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';
import { meshDifference, type BooleanResult } from './MeshBoolean';
import type { BspPolygon } from './BspTree';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';


/** A Boolean on a decal-bearing wall runs the BSP over a few thousand
 * @internal
 */
export const BOOLEAN_TIMEOUT = 90_000;

// ─── Fixtures ────────────────────────────────────────────────────────

/** @internal */
export interface Wall {
    name: string;
    mesh: HalfEdgeMesh;
    host: Face;
    /** Distance of `p` from the wall surface. */
    offSurface: (p: Vector3) => number;
    /** A length on the model's scale (for tolerances and cutter sizes). */
    scale: number;
}

/** @internal */
export function cylinderWall(
    name: string, R: number, H: number,
    center = new Vector3(), axis = new Vector3(0, 0, 1),
): Wall {
    const { mesh, wall } = buildMonogonSolid({ center, axis, radius: R, height: H });
    const a = axis.clone().normalize();
    const e1 = perpendicular(a);
    const e2 = a.clone().cross(e1);
    return {
        name,
        mesh,
        host: wall,
        offSurface: (p) => {
            const d = p.clone().sub(center);
            return Math.abs(Math.hypot(d.dot(e1), d.dot(e2)) - R);
        },
        scale: Math.max(R, H),
    };
}

/**
 * Frustum: base radius `R` at z = 0, top `R·s` at z = H, built on axis.
 * @internal
 */
export function frustumWall(R: number, H: number, s: number): Wall {
    const { mesh, wall } = buildMonogonSolid({ radius: R, height: H, scale: s });
    const rAt = (z: number) => R + (R * s - R) * (z / H);
    const slant = Math.hypot(H, R - R * s);
    return {
        name: 'frustum',
        mesh,
        host: wall,
        offSurface: (p) => Math.abs(Math.hypot(p.x, p.y) - rAt(p.z)) * (H / slant),
        scale: Math.max(R, H),
    };
}

/**
 * A cylinder whose wall is two half-circle (digon) bands; returns the +y band.
 * @internal
 */
export function digonBand(R: number, H: number): Wall {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(R, 0, H));
    const v2 = mesh.addVertex(new Vector3(-R, 0, H));
    const arc = (st: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, H), normal: new Vector3(0, 0, 1),
        radius: R, startAngle: st, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(v1, v2, arc(0));
    mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = [...mesh.faces.values()][0];
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -H);
    closeBottomFromNullFaceLoop(mesh, bot);
    const host = [...mesh.faces.values()].find((f) =>
        f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f)
        && sampleHalfEdgeAtParameters((f.surface as { railA: HalfEdge }).railA, [0.5])[0].y > 0);
    if (!host) throw new Error('digonBand: no +y band');
    return {
        name: 'digon band',
        mesh,
        host,
        offSurface: (p) => Math.abs(Math.hypot(p.x, p.y) - R),
        scale: Math.max(R, H),
    };
}

/**
 * `S(u, v)` in the SurfaceTrim convention (railB read at `1 − u`).
 * @internal
 */
export function surfaceAt(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) throw new Error('not a rail host');
    const [a] = sampleHalfEdgeAtParameters(host.surface.railA, [u]);
    const [b] = sampleHalfEdgeAtParameters(host.surface.railB, [1 - u]);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

/** @internal */
export function cuboidAround(c: Vector3, half: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const h = new Vector3(half, half, half);
    addCuboidShell(mesh, { min: c.clone().sub(h), max: c.clone().add(h) });
    return mesh;
}

// ─── Soup measures ───────────────────────────────────────────────────

/**
 * Exact (bitwise) coordinate key — no weld grid.
 * @internal
 */
export const exactKey = (p: Vector3) => `${p.x},${p.y},${p.z}`;
/** Coordinate key at 1e-9 relative to `scale` (the gateway's other
 * watertightness tests use the same 9-digit quantization; interior column
 * crossings of a trimmed strip agree to an ulp, not bitwise — see
 * @internal
 */
export const quantKey = (scale: number) => (p: Vector3) => {
    const q = 1e-9 * scale;
    return `${Math.round(p.x / q)},${Math.round(p.y / q)},${Math.round(p.z / q)}`;
};

/**
 * Directed edges without a reverse partner under `key`.
 * @internal
 */
export function openEdges(polys: readonly BspPolygon[], key: (p: Vector3) => string): number {
    const count = new Map<string, number>();
    for (const p of polys) {
        const k = p.vertices.map(key);
        for (let i = 0; i < 3; i++) {
            const e = `${k[i]}>${k[(i + 1) % 3]}`;
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [e, n] of count) {
        const [a, b] = e.split('>');
        open += Math.abs(n - (count.get(`${b}>${a}`) ?? 0));
    }
    return open / 2;
}

/**
 * The rim contract: every vertex on the disc's BOUNDARY (an edge of the
 * disc's own triangles with no reverse partner among them, found at the
 * 1e-9 grid so an interior ulp mismatch does not count as boundary) is,
 * BITWISE, a vertex the host strip emitted — the two sides share every
 * rim sample and every rim column crossing exactly. Returns the boundary
 * vertex count and how many of them the host lacks.
 * @internal
 */
export function rimSharedBitwise(
    host: readonly BspPolygon[], disc: readonly BspPolygon[], scale: number,
): { rim: number; missing: number } {
    const qk = quantKey(scale);
    const dirs = new Map<string, [Vector3, Vector3]>();
    for (const p of disc) {
        for (let i = 0; i < 3; i++) {
            const a = p.vertices[i];
            const b = p.vertices[(i + 1) % 3];
            dirs.set(`${qk(a)}>${qk(b)}`, [a, b]);
        }
    }
    const rim = new Map<string, Vector3>();
    for (const [e, [a, b]] of dirs) {
        const [ka, kb] = e.split('>');
        if (!dirs.has(`${kb}>${ka}`)) { rim.set(exactKey(a), a); rim.set(exactKey(b), b); }
    }
    const hostVerts = new Set<string>();
    for (const p of host) for (const v of p.vertices) hostVerts.add(exactKey(v));
    let missing = 0;
    for (const k of rim.keys()) if (!hostVerts.has(k)) missing++;
    return { rim: rim.size, missing };
}

/** How many emitted vertices lie inside another triangle's edge (a
 * T-junction). Vertices are bucketed on a grid of the median edge length;
 * @internal
 */
export function tJunctions(polys: readonly BspPolygon[], tol: number): number {
    const verts = new Map<string, Vector3>();
    for (const p of polys) for (const v of p.vertices) verts.set(exactKey(v), v);
    const lengths: number[] = [];
    for (const p of polys) {
        for (let i = 0; i < 3; i++) lengths.push(p.vertices[i].distanceTo(p.vertices[(i + 1) % 3]));
    }
    lengths.sort((x, y) => x - y);
    const cell = Math.max(lengths[lengths.length >> 1] ?? 1, tol * 10);
    const bucket = (x: number) => Math.floor(x / cell);
    const grid = new Map<string, Vector3[]>();
    for (const v of verts.values()) {
        const k = `${bucket(v.x)},${bucket(v.y)},${bucket(v.z)}`;
        const list = grid.get(k);
        if (list) list.push(v); else grid.set(k, [v]);
    }
    let bad = 0;
    const d = new Vector3();
    const w0 = new Vector3();
    for (const poly of polys) {
        const [a, b, c] = poly.vertices;
        for (const [p, q] of [[a, b], [b, c], [c, a]] as [Vector3, Vector3][]) {
            d.subVectors(q, p);
            const len2 = d.lengthSq();
            if (len2 === 0) continue;
            const lo = [bucket(Math.min(p.x, q.x) - tol), bucket(Math.min(p.y, q.y) - tol), bucket(Math.min(p.z, q.z) - tol)];
            const hi = [bucket(Math.max(p.x, q.x) + tol), bucket(Math.max(p.y, q.y) + tol), bucket(Math.max(p.z, q.z) + tol)];
            for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) {
                for (const w of grid.get(`${i},${j},${k}`) ?? []) {
                    const s = w0.subVectors(w, p).dot(d) / len2;
                    if (s <= 1e-9 || s >= 1 - 1e-9) continue;
                    if (w0.copy(p).addScaledVector(d, s).distanceTo(w) < tol) bad++;
                }
            }
        }
    }
    return bad;
}

/** @internal */
export function area(polys: readonly BspPolygon[]): number {
    let sum = 0;
    for (const p of polys) {
        const [a, b, c] = p.vertices;
        sum += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
    }
    return sum;
}

/** @internal */
export function expectClosedSolid(mesh: HalfEdgeMesh, genus: number): void {
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    const { V, E, F, H, C, G } = computeEulerPoincareCounts(mesh);
    expect(C).toBe(1);
    expect(G).toBe(genus);
    expect(V - E + F - H).toBe(2 - 2 * genus);
}

/**
 * Imprint, then assert the operand's own soup (W + on-wall + area).
 * @internal
 */
export function imprintAndCheck(
    w: Wall, center: [number, number], r: number, opts: { full?: boolean } = {},
): { disc: Face; polys: BspPolygon[] } {
    const res = imprintDevelopedCircle(w.mesh, w.host, center, r);
    expect(validateMesh(w.mesh)).toEqual([]);
    // A Boolean test only needs the operand; the W checks run in the W test.
    if (opts.full === false) return { disc: res.disc, polys: [] };
    const polys = tessellateMeshForBsp(w.mesh, 'A');
    const disc = polys.filter((p) => p.sourceFace?.faceId === res.disc.id);
    expect(disc.length).toBeGreaterThan(16);
    // On the wall: every disc vertex is ON the host surface (no flat-pane
    // sag, which would be R·(1 − cos(r/R)) ≈ 0.22 at R = 5, r = 1.5).
    let worst = 0;
    for (const p of disc) for (const v of p.vertices) worst = Math.max(worst, w.offSurface(v));
    expect(worst).toBeLessThan(1e-9 * w.scale);
    // The disc's area is πr² less the chord sag of its 64-chord ring
    // (the BSP cap on a ring's samples) — a relative loss of about
    // (π/64)²/6 ≈ 4e-4 — and never more.
    const a = area(disc);
    expect(a).toBeLessThan(Math.PI * r * r * (1 + 1e-6));
    expect(a).toBeGreaterThan(Math.PI * r * r * (1 - 2e-3));
    // W: host and disc share every rim point bitwise; the soup is closed,
    // T-junction-free, and assembles into a closed genus-0 solid.
    const shared = rimSharedBitwise(polys.filter((p) => p.sourceFace?.faceId === w.host.id), disc, w.scale);
    expect(shared.rim).toBeGreaterThan(64);
    expect(shared.missing).toBe(0);
    expect(openEdges(polys, quantKey(w.scale))).toBe(0);
    expect(tJunctions(polys, 1e-9 * w.scale)).toBe(0);
    expectClosedSolid(assembleBrep(polys), 0);
    return { disc: res.disc, polys };
}

/** A Boolean never throws and never corrupts: `ok` is a clean closed solid;
 * @internal
 */
export function runDifference(a: HalfEdgeMesh, b: HalfEdgeMesh): BooleanResult {
    const beforeA = JSON.stringify(a.toJSON());
    const beforeB = JSON.stringify(b.toJSON());
    let result: BooleanResult | null = null;
    expect(() => { result = meshDifference(a, b); }).not.toThrow();
    expect(JSON.stringify(a.toJSON())).toBe(beforeA);
    expect(JSON.stringify(b.toJSON())).toBe(beforeB);
    return result!;
}

// ─── The walls ───────────────────────────────────────────────────────

/** @internal */
export const TILT_CENTER = new Vector3(13.7, -4.2, 6.9);
/** @internal */
export const TILT_AXIS = new Vector3(0.31, -0.52, 0.79).normalize();

/** @internal */
export interface Case {
    make: () => Wall;
    center: [number, number];
    r: number;
}

/** @internal */
export const CASES: Case[] = [
    { make: () => cylinderWall('monogon cylinder', 5, 8), center: [0.3, 0.5], r: 1.5 },
    { make: () => cylinderWall('monogon cylinder, rotated + off-origin', 5, 8, TILT_CENTER, TILT_AXIS), center: [0.3, 0.5], r: 1.5 },
    // Building scale off-origin, axis-parallel: the TILTED building-scale
    // cylinder fails `meshDifference` with `open-result` WITHOUT any decal
    // (a pre-existing substrate limit, measured 2026-09-24), so it cannot
    // be a decal control.
    { make: () => cylinderWall('monogon cylinder, building scale', 20, 40, new Vector3(250, -130, 12)), center: [0.3, 0.5], r: 6 },
    { make: () => digonBand(5, 8), center: [0.5, 0.5], r: 1.5 },
    { make: () => frustumWall(5, 8, 0.6), center: [0.3, 0.5], r: 1.2 },
];

