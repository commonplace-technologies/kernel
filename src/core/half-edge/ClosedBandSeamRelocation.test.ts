/**
 * ADR-026 Phase 4c, slice 4c-S — seam relocation (decision S-a).
 *
 * A decal or window straddling a monogon wall's seam used to be stored in
 * the S-b encoding with the seam PILLAR edge running straight through it.
 * `relocateClosedBandSeam` moves the pillar to the ruling farthest from
 * everything drawn on the wall; the imprint and the Line tool call it
 * automatically.
 *
 * Every assertion is measured against the geometry, never against the
 * op's own report:
 *
 *  - the pillar crosses the decal before (S-b) and not after — measured as
 *    the developed distance from each pillar sample to the ring's center;
 *  - every trim on the wall evaluates to the same 3D points (≤ 1e-12 of
 *    scale), every other vertex is untouched bitwise, the rails are the
 *    same circles (only `startAngle` moved), the surface is the same
 *    point set;
 *  - validator clean, Euler counts unchanged, render soup watertight with
 *    the same areas, picking returns the same faces for the same rays;
 *  - raised caps (4c-7), nested decals, save/load, undo, Booleans;
 *  - rotated, off-origin, building-scale and frustum frames;
 *  - the no-clear-ruling refusal leaves the document untouched.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { isSurfaceTrim, type ArcCurve, type DevelopedArcTrim, type SurfaceTrim } from './EdgeCurve';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { tessellateHalfEdge } from './EdgeTessellation';
import { hasRails } from './FaceSurface';
import { projectPointToRuledUV } from './PointLocation';
import { raycastFace } from './RuledSurface';
import { loadHostPatchImpl } from './HostPatchCore';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { relocateClosedBandSeam, relocateSeamIfStraddled } from './ClosedBandSeamRelocation';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { bump } from './DevelopedDiscBump.testutil';
import { developPoint } from '../math/RuledDevelopment';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { tessellateMeshForBsp, BooleanTessellationRejection } from '../bsp/TessellationGateway';
import {
    cylinderWall,
    digonBand,
    frustumWall,
    surfaceAt,
    cuboidAround,
    imprintAndCheck,
    runDifference,
    expectClosedSolid,
    BOOLEAN_TIMEOUT,
    TILT_AXIS,
    TILT_CENTER,
    type Wall,
} from '../bsp/TessellationGateway.hostPatch.testutil';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';

beforeAll(async () => { await loadHostPatchImpl(); });

// ─── Frames ──────────────────────────────────────────────────────────

interface Frame { make: () => Wall; r: number }

const FRAMES: Frame[] = [
    { make: () => cylinderWall('monogon cylinder', 5, 8), r: 1.5 },
    { make: () => cylinderWall('monogon cylinder, rotated + off-origin', 5, 8, TILT_CENTER, TILT_AXIS), r: 1.5 },
    {
        make: () => cylinderWall('monogon cylinder, tilted building scale', 40, 30, new Vector3(250, -130, 12), TILT_AXIS),
        r: 6,
    },
    { make: () => frustumWall(5, 8, 0.6), r: 1.2 },
];

// ─── Measures ────────────────────────────────────────────────────────

/** The wall's live face (undo / load rebuild the objects). */
function liveWall(mesh: HalfEdgeMesh, id: string): Face {
    const f = mesh.faces.get(id);
    if (!f || !hasRails(f.surface)) throw new Error('wall missing');
    return f;
}

/** The pillar: the half-edge after rail A on the wall's loop. */
function pillar(mesh: HalfEdgeMesh, wallId: string): HalfEdge {
    const w = liveWall(mesh, wallId);
    if (!hasRails(w.surface)) throw new Error('no rails');
    return w.surface.railA.next!;
}

/**
 * How far the pillar stays OUTSIDE the ring: min over pillar samples of
 * (developed distance to the ring's center) − r. Negative ⇔ the pillar
 * runs through the decal. Pillar points reach `(u, v)` by the rail-pair
 * inverse and are read on the period nearest the center.
 */
function pillarClearance(mesh: HalfEdgeMesh, wallId: string, trim: DevelopedArcTrim): number {
    const wall = liveWall(mesh, wallId);
    const hd = developSurfaceTrimHost(wall);
    if (!hd.ok) throw new Error(hd.detail);
    const [cu, cv] = trim.uvCurve.center;
    const dc = developPoint(hd.development, cu, cv);
    const p = pillar(mesh, wallId);
    const a = p.twin!.vertex.position;
    const b = p.vertex.position;
    let best = Infinity;
    for (let i = 0; i <= 64; i++) {
        const q = a.clone().lerp(b, i / 64);
        const uv = projectPointToRuledUV(q, wall);
        if (!uv) throw new Error('pillar sample did not invert');
        expect(Math.sqrt(uv.distSq)).toBeLessThan(1e-9 * 100);
        const u = uv.u + Math.round(cu - uv.u);
        const d = developPoint(hd.development, u, uv.v);
        best = Math.min(best, Math.hypot(d.x - dc.x, d.y - dc.y));
    }
    return best - trim.uvCurve.radius;
}

/** Every trim's evaluated points (one half-edge per trim), keyed by trim. */
function trimPoints(mesh: HalfEdgeMesh): Map<string, Vector3[]> {
    const out = new Map<string, Vector3[]>();
    const seen = new Set<SurfaceTrim>();
    for (const he of mesh.halfEdges.values()) {
        if (!isSurfaceTrim(he.curve) || seen.has(he.curve)) continue;
        seen.add(he.curve);
        out.set(he.id, tessellateHalfEdge(he, OWN_SIZE_DEVIATION, mesh).map((p) => p.clone()));
    }
    return out;
}

function maxTrimDrift(before: Map<string, Vector3[]>, mesh: HalfEdgeMesh): number {
    let worst = 0;
    for (const [id, pts] of before) {
        const he = mesh.halfEdges.get(id)!;
        const now = tessellateHalfEdge(he, OWN_SIZE_DEVIATION, mesh);
        expect(now.length).toBe(pts.length);
        for (let i = 0; i < pts.length; i++) worst = Math.max(worst, now[i].distanceTo(pts[i]));
    }
    return worst;
}

function eulerCounts(mesh: HalfEdgeMesh) {
    const { V, E, F, H, C, G } = computeEulerPoincareCounts(mesh);
    return { V, E, F, H, C, G };
}

/** A ray from outside the wall, in along the radial through `S(u, v)`. */
function inwardRay(w: Wall, u: number, v: number): Ray {
    const s = w.host.surface;
    if (!hasRails(s) || s.railA.curve.type !== 'arc') throw new Error('arc rails expected');
    const arc = s.railA.curve;
    const p = surfaceAt(w.host, u, v);
    const radial = p.clone().sub(arc.center);
    radial.addScaledVector(arc.normal, -radial.dot(arc.normal)).normalize();
    return new Ray(p.clone().addScaledVector(radial, 3 * w.scale), radial.negate());
}

function pick(mesh: HalfEdgeMesh, ray: Ray): { id: string; point: Vector3 } | null {
    let best: { id: string; point: Vector3; t: number } | null = null;
    for (const face of mesh.faces.values()) {
        const out = new Vector3();
        if (!raycastFace(face, mesh.getFaceVertices(face), ray, out)) continue;
        const t = out.distanceTo(ray.origin);
        if (!best || t < best.t) best = { id: face.id, point: out, t };
    }
    return best;
}

/** Render soup: open directed edges and per-face area. */
function renderStats(mesh: HalfEdgeMesh): { open: number; area: Map<string, number> } {
    const ids = new Map<string, number>();
    const byNum = new Map<number, string>();
    let k = 1;
    for (const f of mesh.faces.values()) { ids.set(f.id, k); byNum.set(k, f.id); k++; }
    const gl = halfEdgeToMeshGL(mesh, 0, undefined, ids);
    const P = (i: number) => new Vector3(gl.vertProperties[3 * i], gl.vertProperties[3 * i + 1], gl.vertProperties[3 * i + 2]);
    const area = new Map<string, number>();
    const dir = new Map<string, number>();
    for (let t = 0; t < gl.triVerts.length / 3; t++) {
        const idx = [gl.triVerts[3 * t], gl.triVerts[3 * t + 1], gl.triVerts[3 * t + 2]];
        const [a, b, c] = idx.map(P);
        const id = byNum.get(gl.faceID![t])!;
        area.set(id, (area.get(id) ?? 0) + b.clone().sub(a).cross(c.clone().sub(a)).length() / 2);
        for (let e = 0; e < 3; e++) {
            const key = `${idx[e]}|${idx[(e + 1) % 3]}`;
            const rev = `${idx[(e + 1) % 3]}|${idx[e]}`;
            if (dir.get(rev)) dir.set(rev, dir.get(rev)! - 1);
            else dir.set(key, (dir.get(key) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const n of dir.values()) open += Math.abs(n);
    return { open, area };
}

/** Rail circles: everything but `startAngle`. */
function railCircles(mesh: HalfEdgeMesh, wallId: string): string {
    const w = liveWall(mesh, wallId);
    if (!hasRails(w.surface)) throw new Error('no rails');
    return [w.surface.railA, w.surface.railB].map((he) => {
        const c = he.curve as ArcCurve;
        return JSON.stringify([c.center.toArray(), c.normal.toArray(), c.refAxis.toArray(), c.radius, c.sweepAngle]);
    }).join('|');
}

// ─── The core contract, per frame ────────────────────────────────────

describe('4c-S — a decal straddling the seam: the pillar moves off it, nothing else moves', () => {
    for (const f of FRAMES) {
        const name = f.make().name;
        it(`[${name}] before: the pillar crosses the decal; after: it is clear, and the geometry is unchanged`, () => {
            const w = f.make();
            const tol = 1e-12 * w.scale;
            // Rays and points built on the FRESH wall, before any (u, v) moves.
            const rays = [
                ['center', inwardRay(w, 0, 0.45)],
                ['inside the rim, across the seam', inwardRay(w, 0.99, 0.45)],
                ['wall, far side', inwardRay(w, 0.5, 0.45)],
                ['wall, above the decal on the old seam', inwardRay(w, 0, 0.95)],
            ] as const;
            const res = imprintDevelopedCircle(w.mesh, w.host, [0, 0.45], f.r, { relocateSeam: false });
            expect(validateMesh(w.mesh)).toEqual([]);
            // S-b: the pillar runs through the decal.
            expect(pillarClearance(w.mesh, w.host.id, (res.trim as DevelopedArcTrim))).toBeLessThan(-0.9 * f.r);

            const counts = eulerCounts(w.mesh);
            const trims = trimPoints(w.mesh);
            const others = new Map<string, Vector3>();
            const railVerts = new Set([pillar(w.mesh, w.host.id).vertex.id, pillar(w.mesh, w.host.id).twin!.vertex.id]);
            for (const v of w.mesh.vertices.values()) if (!railVerts.has(v.id)) others.set(v.id, v.position.clone());
            const circles = railCircles(w.mesh, w.host.id);
            const soupBefore = renderStats(w.mesh);
            const picksBefore = rays.map(([, ray]) => pick(w.mesh, ray));

            const out = relocateClosedBandSeam(w.mesh, w.host);
            expect(out.status).toBe('relocated');

            // The pillar is clear of the decal — by most of the gap, not a hair.
            expect(pillarClearance(w.mesh, w.host.id, (res.trim as DevelopedArcTrim))).toBeGreaterThan(f.r);
            // Every trim evaluates to the same points; every other vertex is
            // untouched bitwise; the rails are the same circles.
            expect(maxTrimDrift(trims, w.mesh)).toBeLessThanOrEqual(tol);
            for (const [id, p] of others) expect(w.mesh.vertices.get(id)!.position.equals(p)).toBe(true);
            expect(railCircles(w.mesh, w.host.id)).toBe(circles);
            // The rail vertices stay on their circles, and the new pillar is
            // a ruling of the SAME surface: every sample of it is on the wall.
            const p = pillar(w.mesh, w.host.id);
            for (let i = 0; i <= 8; i++) {
                const q = p.twin!.vertex.position.clone().lerp(p.vertex.position, i / 8);
                expect(w.offSurface(q)).toBeLessThan(tol);
            }
            // Topology: clean, and the same counts.
            expect(validateMesh(w.mesh)).toEqual([]);
            expect(eulerCounts(w.mesh)).toEqual(counts);
            // Rendering: still watertight, same per-face areas.
            const soupAfter = renderStats(w.mesh);
            expect(soupAfter.open).toBe(0);
            expect(soupBefore.open).toBe(0);
            for (const [id, a] of soupBefore.area) {
                expect(Math.abs(soupAfter.area.get(id)! - a) / a, `area of ${id}`).toBeLessThan(1e-4);
            }
            // Picking: the same face for the same ray, at the same place.
            rays.forEach(([label, ray], i) => {
                const now = pick(w.mesh, ray);
                expect(now?.id, label).toBe(picksBefore[i]?.id);
                expect(now!.point.distanceTo(picksBefore[i]!.point), label).toBeLessThan(2e-3 * w.scale);
            });
            expect(picksBefore[0]?.id).toBe(res.disc.id);
            expect(picksBefore[2]?.id).toBe(w.host.id);
        });
    }
});

// ─── Automatic: the imprint moves the pillar itself ──────────────────

describe('4c-S — the imprint relocates automatically, only when it must', () => {
    it('a decal on the seam: relocated inside the imprint; the pillar is clear', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const res = imprintDevelopedCircle(w.mesh, w.host, [0.02, 0.45], 1.5);
        expect(res.seam?.status).toBe('relocated');
        expect(pillarClearance(w.mesh, w.host.id, (res.trim as DevelopedArcTrim))).toBeGreaterThan(1.5);
        expect(validateMesh(w.mesh)).toEqual([]);
    });

    it('a decal clear of the seam: not-needed, and the rails are not touched', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const p = pillar(w.mesh, w.host.id);
        const [a, b] = [p.twin!.vertex.position.clone(), p.vertex.position.clone()];
        const res = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.45], 1.5);
        expect(res.seam?.status).toBe('not-needed');
        expect(p.twin!.vertex.position.equals(a) && p.vertex.position.equals(b)).toBe(true);
        expect(res.trim.uvCurve.center[0]).toBe(0.3);
    });

    it('a digon band has no pillar: not-applicable', () => {
        const w = digonBand(5, 8);
        const res = imprintDevelopedCircle(w.mesh, w.host, [0.5, 0.5], 1.5);
        expect(res.seam?.status).toBe('not-applicable');
        expect(relocateClosedBandSeam(w.mesh, w.host)).toMatchObject({ status: 'refused', reason: 'not-a-closed-band' });
    });

    it('a pillar that is no longer a bare edge (split by a vertex) is refused, untouched', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        imprintDevelopedCircle(w.mesh, w.host, [0, 0.45], 1.5, { relocateSeam: false });
        const p = pillar(w.mesh, w.host.id);
        w.mesh.splitEdge(p, p.twin!.vertex.position.clone().lerp(p.vertex.position, 0.9));
        const before = JSON.stringify(w.mesh.toJSON());
        expect(relocateClosedBandSeam(w.mesh, w.host)).toMatchObject({ status: 'refused', reason: 'not-a-closed-band' });
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
    });
});

// ─── Nested decals, raised caps ──────────────────────────────────────

describe('4c-S — every trim on the wall moves with the seam', () => {
    it('nested decals: both rings are rewritten and evaluate unchanged; the pillar clears both', () => {
        const w = cylinderWall('monogon cylinder, rotated + off-origin', 5, 8, TILT_CENTER, TILT_AXIS);
        const outer = imprintDevelopedCircle(w.mesh, w.host, [0, 0.5], 2, { relocateSeam: false });
        const inner = imprintDevelopedCircle(w.mesh, outer.disc, [0.01, 0.5], 0.8, { relocateSeam: false });
        expect(inner.trim.hostFaceId).toBe(w.host.id);
        const trims = trimPoints(w.mesh);
        const out = relocateClosedBandSeam(w.mesh, w.host);
        expect(out).toMatchObject({ status: 'relocated', trims: 2 });
        expect(maxTrimDrift(trims, w.mesh)).toBeLessThanOrEqual(1e-12 * w.scale);
        expect(pillarClearance(w.mesh, w.host.id, outer.trim as DevelopedArcTrim)).toBeGreaterThan(2);
        expect(pillarClearance(w.mesh, w.host.id, inner.trim as DevelopedArcTrim)).toBeGreaterThan(2);
        expect(validateMesh(w.mesh)).toEqual([]);
        // Auto path: a nested decal on an already-relocated wall is clear.
        const w2 = cylinderWall('monogon cylinder', 5, 8);
        const o2 = imprintDevelopedCircle(w2.mesh, w2.host, [0, 0.5], 2);
        expect(o2.seam?.status).toBe('relocated');
        const i2 = imprintDevelopedCircle(w2.mesh, o2.disc, o2.trim.uvCurve.center, 0.8);
        expect(i2.seam?.status).toBe('not-needed');
        expect(validateMesh(w2.mesh)).toEqual([]);
    });

    for (const d of [1.1, -1.1]) {
        it(`a raised cap (4c-7, d = ${d}) on a straddling decal: base rim, lifted rim and bump wall all move with the seam`, () => {
            const w = cylinderWall('monogon cylinder, rotated + off-origin', 5, 8, TILT_CENTER, TILT_AXIS);
            const res = imprintDevelopedCircle(w.mesh, w.host, [0, 0.45], 1.5, { relocateSeam: false });
            const { cap, wall: bumpWall } = bump(w.mesh, res.disc, d);
            expect(validateMesh(w.mesh)).toEqual([]);
            const trims = trimPoints(w.mesh);
            expect(trims.size).toBe(2); // the base rim and the lifted rim
            const counts = eulerCounts(w.mesh);
            const soupBefore = renderStats(w.mesh);
            const out = relocateClosedBandSeam(w.mesh, w.host);
            expect(out).toMatchObject({ status: 'relocated', trims: 2 });
            expect(maxTrimDrift(trims, w.mesh)).toBeLessThanOrEqual(1e-12 * w.scale);
            expect(pillarClearance(w.mesh, w.host.id, (res.trim as DevelopedArcTrim))).toBeGreaterThan(1.5);
            expect(validateMesh(w.mesh)).toEqual([]);
            expect(eulerCounts(w.mesh)).toEqual(counts);
            const soupAfter = renderStats(w.mesh);
            expect(soupAfter.open).toBe(0);
            for (const id of [cap.id, bumpWall.id, res.disc.id]) {
                const a = soupBefore.area.get(id);
                if (a === undefined) continue;
                expect(Math.abs(soupAfter.area.get(id)! - a) / a).toBeLessThan(1e-4);
            }
        });
    }

    it('the automatic path on a bump stack: imprint on the seam, bump, all clean', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const res = imprintDevelopedCircle(w.mesh, w.host, [0, 0.45], 1.5);
        expect(res.seam?.status).toBe('relocated');
        bump(w.mesh, res.disc, 1);
        expect(validateMesh(w.mesh)).toEqual([]);
        expect(relocateSeamIfStraddled(w.mesh, w.host).status).toBe('not-needed');
    });
});

// ─── Undo, save / load ───────────────────────────────────────────────

describe('4c-S — undo and save / load', () => {
    it('the relocation is inside the imprint\'s one command: undo restores the S-0 document byte-for-byte, redo the relocated one', () => {
        const w = cylinderWall('monogon cylinder, rotated + off-origin', 5, 8, TILT_CENTER, TILT_AXIS);
        const cm = new MeshHistory();
        const before = JSON.stringify(w.mesh.toJSON());
        let status = '';
        cm.execute(new SnapshotCommand(w.mesh, () => {
            status = imprintDevelopedCircle(w.mesh, w.host, [0, 0.45], 1.5).seam?.status ?? '';
        }));
        expect(status).toBe('relocated');
        const after = JSON.stringify(w.mesh.toJSON());
        cm.undo();
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
        cm.redo();
        expect(JSON.stringify(w.mesh.toJSON())).toBe(after);
        expect(validateMesh(w.mesh)).toEqual([]);
    });

    it('restore (ADR-108 K7: an imprint that moved the pillar and then cut nothing) puts the document back byte-for-byte', () => {
        const w = cylinderWall('monogon cylinder, rotated + off-origin', 5, 8, TILT_CENTER, TILT_AXIS);
        imprintDevelopedCircle(w.mesh, w.host, [0, 0.45], 1.5, { relocateSeam: false });
        const before = JSON.stringify(w.mesh.toJSON());
        const out = relocateClosedBandSeam(w.mesh, w.host);
        if (out.status !== 'relocated') throw new Error(`not relocated: ${out.status}`);
        expect(JSON.stringify(w.mesh.toJSON())).not.toBe(before);
        out.restore();
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
        expect(validateMesh(w.mesh)).toEqual([]);
    });

    it('save / load keeps the relocated seam: a serialization fixed point, clean, the ring exact', () => {
        const w = cylinderWall('monogon cylinder, tilted building scale', 40, 30, new Vector3(250, -130, 12), TILT_AXIS);
        const res = imprintDevelopedCircle(w.mesh, w.host, [0.995, 0.45], 6);
        expect(res.seam?.status).toBe('relocated');
        const trims = trimPoints(w.mesh);
        const json = JSON.stringify(w.mesh.toJSON());
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(json));
        expect(JSON.stringify(loaded.toJSON())).toBe(json);
        expect(validateMesh(loaded)).toEqual([]);
        expect(maxTrimDrift(trims, loaded)).toBeLessThanOrEqual(1e-12 * w.scale);
        expect(pillarClearance(loaded, w.host.id, loaded.halfEdges.get(res.discEdge.id)!.curve as DevelopedArcTrim))
            .toBeGreaterThan(6);
    });
});

// ─── Booleans ────────────────────────────────────────────────────────

describe('4c-S — Booleans on a relocated wall', () => {
    for (const [label, make] of [
        ['axis-aligned', () => cylinderWall('monogon cylinder', 5, 8)],
        ['rotated + off-origin', () => cylinderWall('tilted', 5, 8, TILT_CENTER, TILT_AXIS)],
    ] as const) {
        it(`[${label}] the relocated operand is watertight, and a clear cuboid differences to a clean solid`, () => {
            const w = make();
            // The cutter's place is read on the fresh wall: a quarter turn
            // from the decal (clear of its u-columns and of the new pillar).
            const at = surfaceAt(w.host, 0.25, 0.5);
            imprintAndCheck(w, [0, 0.45], 1.5); // W, rim sharing, closed solid
            expect(pillarClearance(w.mesh, w.host.id,
                [...w.mesh.halfEdges.values()].find((h) => isSurfaceTrim(h.curve))!.curve as DevelopedArcTrim,
            )).toBeGreaterThan(1.5);
            const result = runDifference(w.mesh, cuboidAround(at, 0.1 * w.scale));
            expect(result.ok).toBe(true);
            if (result.ok) expectClosedSolid(result.mesh, 0);
        }, BOOLEAN_TIMEOUT);
    }
});

// ─── No clear ruling ─────────────────────────────────────────────────

describe('4c-S — no ruling is clear: typed refusal, S-b kept', () => {
    /** Four decals staggered in v whose u ranges overlap all the way round
     * a thin cylinder (R = 1): every ruling meets one of them. */
    function staggered(relocateLast: boolean) {
        const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 10 });
        const at = [[0.125, 0.15], [0.375, 0.38], [0.625, 0.62], [0.875, 0.85]];
        const outs = at.map(([u, v], i) =>
            imprintDevelopedCircle(mesh, wall, [u, v], 0.9, { relocateSeam: relocateLast && i === at.length - 1 }));
        return { mesh, wall, outs };
    }

    it('the explicit op refuses no-clear-seam and leaves the document byte-identical', () => {
        const { mesh, wall } = staggered(false);
        expect(validateMesh(mesh)).toEqual([]);
        const before = JSON.stringify(mesh.toJSON());
        const out = relocateClosedBandSeam(mesh, wall);
        expect(out).toMatchObject({ status: 'refused', reason: 'no-clear-seam' });
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        // `force` cannot conjure a ruling either.
        expect(relocateClosedBandSeam(mesh, wall, { force: true })).toMatchObject({ reason: 'no-clear-seam' });
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('the automatic path keeps the S-b encoding: the imprint succeeds, clean', () => {
        const { mesh, outs } = staggered(true);
        expect(outs[outs.length - 1].seam).toMatchObject({ status: 'refused', reason: 'no-clear-seam' });
        expect(validateMesh(mesh)).toEqual([]);
        // The same condition defeats the TESSELLATION seam:
        // with no clear ruling the BSP gateway refuses the wall as a
        // closed band it cannot open — so no relocation could have made
        // this wall Boolean-able, and none is lost by keeping S-b.
        let caught: unknown = null;
        try { tessellateMeshForBsp(mesh, 'A'); } catch (e) { caught = e; }
        expect(caught).toBeInstanceOf(BooleanTessellationRejection);
        expect((caught as BooleanTessellationRejection).reason).toBe('closed-band-wall');
    });
});
