/**
 * ADR-026 Phase 4c, slice 4c-3b — `imprintDevelopedCircle`.
 *
 * Plan 026 §4c-3's circle tests, on a monogon cylinder, a digon band and a
 * frustum (built on axis by hand — the taper extrude is a separate fix),
 * plus rotated / off-origin and building-scale frames:
 *
 *  - V / E: validator clean; ΔV = ΔE = ΔF = ΔH = +1; Euler–Poincaré holds
 *    with the solid's genus unchanged.
 *  - A: the disc's rendered area is πr², and the host's drops by πr² —
 *    measured from the render soup's own triangles, not the kernel's maps.
 *  - R: ring samples sit on the wall at developed distance r from the
 *    center (cylinders, by an independent unroll).
 *  - W: the render soup is watertight, the disc's rim vertices ARE host
 *    vertices; no sag.
 *  - S: a decal centered on a monogon wall's seam.
 *  - JSON save/load, undo/redo byte-identical, nested decal (annulus),
 *    delete cascade, and every typed refusal leaves the mesh untouched.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { isSurfaceTrim } from './EdgeCurve';
import { closeBottomFromNullFaceLoop, addCuboidShell } from './CuboidBuilder';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { isEffectivelyPlanar } from './RuledSurface';
import { sampleHalfEdgeAtParameters, tessellateHalfEdge } from './EdgeTessellation';
import { hasRails } from './FaceSurface';
import { DevelopedTrimRejection } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { buildMonogonSolid, perpendicular } from './DevelopedArcTrim.testutil';
import { checkDevelopedCircle, imprintDevelopedCircle } from './DevelopedCircleImprint';
import { StrictMeshHistory } from '../commands/MeshHistory.testutil';
import { SnapshotCommand } from '../commands/MeshCommands';
import { OWN_SIZE_DEVIATION, deviationOfSurface } from './RenderDeviation';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

beforeAll(async () => { await loadHostPatchImpl(); });

// ─── Fixtures ────────────────────────────────────────────────────────

interface Wall {
    mesh: HalfEdgeMesh;
    host: Face;
    /** Distance of `p` from the wall surface. */
    offSurface: (p: Vector3) => number;
    /** Independent developed distance between two wall points, or `null`
     * where no closed form is used here (the cone). */
    developedDistance: ((p: Vector3, q: Vector3) => number) | null;
    scale: number;
}

function cylinderWall(R: number, H: number, center = new Vector3(), axis = new Vector3(0, 0, 1)): Wall {
    const { mesh, wall } = buildMonogonSolid({ center, axis, radius: R, height: H });
    const a = axis.clone().normalize();
    const e1 = perpendicular(a);
    const e2 = a.clone().cross(e1);
    const local = (p: Vector3) => {
        const d = p.clone().sub(center);
        return { h: d.dot(a), x: d.dot(e1), y: d.dot(e2) };
    };
    return {
        mesh,
        host: wall,
        offSurface: (p) => { const l = local(p); return Math.abs(Math.hypot(l.x, l.y) - R); },
        developedDistance: (p, q) => {
            const lp = local(p), lq = local(q);
            let dth = Math.atan2(lq.y, lq.x) - Math.atan2(lp.y, lp.x);
            dth -= 2 * Math.PI * Math.round(dth / (2 * Math.PI));
            return Math.hypot(R * dth, lq.h - lp.h);
        },
        scale: Math.max(R, H),
    };
}

/** Frustum: base radius `R` at z = 0, top `R·s` at z = H, built on axis. */
function frustumWall(R: number, H: number, s: number): Wall {
    const { mesh, wall } = buildMonogonSolid({ radius: R, height: H, scale: s });
    const rAt = (z: number) => R + (R * s - R) * (z / H);
    const slant = Math.hypot(H, R - R * s);
    return {
        mesh,
        host: wall,
        offSurface: (p) => Math.abs(Math.hypot(p.x, p.y) - rAt(p.z)) * (H / slant),
        developedDistance: null,
        scale: Math.max(R, H),
    };
}

function digonBand(R: number, H: number): Wall {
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
        && sampleHalfEdgeAtParameters((f.surface as { railA: HalfEdge }).railA, [0.5])[0].y > 0)!;
    const w = cylinderWall(R, H); // reuse the axis-aligned measures
    return { mesh, host, offSurface: w.offSurface, developedDistance: w.developedDistance, scale: Math.max(R, H) };
}

function surfaceAt(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) throw new Error('not a rail host');
    const [a] = sampleHalfEdgeAtParameters(host.surface.railA, [u]);
    const [b] = sampleHalfEdgeAtParameters(host.surface.railB, [1 - u]);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

// ─── Soup measures ───────────────────────────────────────────────────

interface Soup { pos: Float32Array; tris: Uint32Array; faceOf: Uint32Array; ids: Map<string, number> }

function render(mesh: HalfEdgeMesh): Soup {
    const ids = new Map<string, number>();
    let k = 1;
    for (const f of mesh.faces.values()) ids.set(f.id, k++);
    const gl = halfEdgeToMeshGL(mesh, 0, undefined, ids);
    return { pos: gl.vertProperties, tris: gl.triVerts, faceOf: gl.faceID!, ids };
}

function openDirectedEdges(tri: Uint32Array): number {
    const seen = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (const [a, b] of [[tri[i], tri[i + 1]], [tri[i + 1], tri[i + 2]], [tri[i + 2], tri[i]]]) {
            const key = `${a}|${b}`, rev = `${b}|${a}`;
            if (seen.get(rev)) seen.set(rev, seen.get(rev)! - 1);
            else seen.set(key, (seen.get(key) ?? 0) + 1);
        }
    }
    let n = 0;
    for (const c of seen.values()) n += Math.abs(c);
    return n;
}

function faceStats(s: Soup, face: Face, off: (p: Vector3) => number) {
    const id = s.ids.get(face.id)!;
    const P = (i: number) => new Vector3(s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i + 2]);
    let area = 0, maxOff = 0;
    const verts = new Set<number>();
    const use = new Map<string, number>();
    for (let t = 0; t < s.tris.length / 3; t++) {
        if (s.faceOf[t] !== id) continue;
        const idx = [s.tris[3 * t], s.tris[3 * t + 1], s.tris[3 * t + 2]];
        const [a, b, c] = idx.map(P);
        area += b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
        maxOff = Math.max(maxOff, off(a.clone().add(b).add(c).divideScalar(3)));
        for (let e = 0; e < 3; e++) {
            verts.add(idx[e]);
            const k = [idx[e], idx[(e + 1) % 3]].sort((x, y) => x - y).join('|');
            use.set(k, (use.get(k) ?? 0) + 1);
        }
    }
    const rim = new Set<number>();
    for (const [k, c] of use) if (c === 1) for (const i of k.split('|')) rim.add(Number(i));
    return { area, maxOff, verts, rim };
}

/**
 * The render budget for a disc's area, O(dev·r) (plan 026 "A"): the ring
 * is a polygon whose chords sag at most `dev` inside the circle, so the
 * area it drops is under perimeter × sag = 2πr·dev.
 */
const areaBudget = (r: number) => 2 * Math.PI * r * CHORD_5MM;

const counts = (m: HalfEdgeMesh) => {
    const c = computeEulerPoincareCounts(m);
    return { V: c.V, E: c.E, F: c.F, H: c.H };
};

// ─── The matrix ──────────────────────────────────────────────────────

interface Case { name: string; build: () => Wall; center: [number, number]; r: number }

const CASES: Case[] = [
    { name: 'monogon cylinder', build: () => cylinderWall(5, 8), center: [0.3, 0.45], r: 1.5 },
    { name: 'digon band', build: () => digonBand(5, 8), center: [0.5, 0.5], r: 1.8 },
    { name: 'frustum', build: () => frustumWall(5, 6, 0.55), center: [0.35, 0.45], r: 1.2 },
    {
        name: 'cylinder, rotated + off-origin frame',
        build: () => cylinderWall(3, 7, new Vector3(12.5, -7.25, 4.1), new Vector3(0.4, -0.7, 0.59)),
        center: [0.62, 0.5], r: 1.1,
    },
    {
        name: 'cylinder, building scale, off-origin',
        build: () => cylinderWall(40, 30, new Vector3(-120, 55, 3), new Vector3(0.2, 0.1, 1)),
        center: [0.15, 0.4], r: 6,
    },
];

describe('ADR-026 4c-3b — imprintDevelopedCircle', () => {
    for (const c of CASES) {
        describe(c.name, () => {
            it('V + E: validator clean, ΔV = ΔE = ΔF = ΔH = +1, Euler–Poincaré and genus kept', () => {
                const w = c.build();
                const before = counts(w.mesh);
                const g0 = computeEulerPoincareCounts(w.mesh).G;
                const res = imprintDevelopedCircle(w.mesh, w.host, c.center, c.r);
                const after = counts(w.mesh);
                expect(after).toEqual({ V: before.V + 1, E: before.E + 1, F: before.F + 1, H: before.H + 1 });
                expect(validateMesh(w.mesh)).toEqual([]);
                expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
                expect(computeEulerPoincareCounts(w.mesh).G).toBe(g0);
                expect(res.disc.surface).toEqual({ kind: 'host-patch', hostFaceId: w.host.id, offset: 0 });
                expect(res.trim.uvCurve.type).toBe('developed-arc');
                expect(res.trim.uvCurve.sweepAngle).toBeCloseTo(2 * Math.PI, 15);
            });

            it('R: the ring is on the wall at developed distance r from the center', () => {
                const w = c.build();
                const res = imprintDevelopedCircle(w.mesh, w.host, c.center, c.r);
                const ring = tessellateHalfEdge(res.discEdge, OWN_SIZE_DEVIATION, w.mesh);
                const center = surfaceAt(w.host, c.center[0], c.center[1]);
                for (const p of ring) {
                    expect(w.offSurface(p)).toBeLessThan(1e-9 * w.scale * 100);
                    if (w.developedDistance) {
                        expect(Math.abs(w.developedDistance(center, p) - c.r)).toBeLessThan(1e-9 * w.scale * 100);
                    }
                }
            });

            it('A + W: disc = πr², host loses πr², soup watertight, rim shared, no sag', () => {
                const plain = c.build();
                const hostBefore = faceStats(render(plain.mesh), plain.host, plain.offSurface).area;
                const w = c.build();
                const res = imprintDevelopedCircle(w.mesh, w.host, c.center, c.r);
                const soup = render(w.mesh);
                expect(openDirectedEdges(soup.tris)).toBe(0);
                const host = faceStats(soup, w.host, w.offSurface);
                const disc = faceStats(soup, res.disc, w.offSurface);
                const exact = Math.PI * c.r * c.r;
                expect(Math.abs(disc.area - exact)).toBeLessThan(areaBudget(c.r));
                expect(Math.abs((hostBefore - host.area) - exact)).toBeLessThan(areaBudget(c.r));
                expect(Math.abs(host.area + disc.area - hostBefore) / hostBefore).toBeLessThan(1e-5);
                expect(disc.rim.size).toBeGreaterThan(16);
                for (const i of disc.rim) expect(host.verts.has(i)).toBe(true);
                // The disc is drawn on its host's grid, at the host's own deviation.
                expect(disc.maxOff).toBeLessThanOrEqual(deviationOfSurface(w.host) * 1.05);
            });

            it('save / load keeps the decal exact; undo / redo are byte-identical', () => {
                const w = c.build();
                // Byte-identical against the ORIGINAL JSON: an undo restores
                // through `fromJSON`, and serialization is a fixed point for
                // any kernel-written arc (`normalizeArcBasis`
                // used to 2-cycle a tilted frame's last bits on every load).
                const cm = new StrictMeshHistory();
                const before = JSON.stringify(w.mesh.toJSON());
                let disc!: Face;
                cm.execute(new SnapshotCommand(w.mesh, () => {
                    disc = imprintDevelopedCircle(w.mesh, w.mesh.faces.get(w.host.id)!, c.center, c.r).disc;
                }, 'imprint'));
                const after = JSON.stringify(w.mesh.toJSON());
                expect(after).toContain('"developed-arc"');
                expect(after).toContain('"host-patch"');
                cm.undo();
                expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
                cm.redo();
                expect(JSON.stringify(w.mesh.toJSON())).toBe(after);

                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(JSON.parse(after));
                expect(validateMesh(loaded)).toEqual([]);
                const a = faceStats(render(w.mesh), w.mesh.faces.get(disc.id)!, w.offSurface).area;
                const b = faceStats(render(loaded), loaded.faces.get(disc.id)!, w.offSurface).area;
                expect(b).toBeCloseTo(a, 9);
                const trim = [...loaded.halfEdges.values()].find((h) => isSurfaceTrim(h.curve) && h.curve.uvCurve.type === 'developed-arc')!;
                for (const p of tessellateHalfEdge(trim, OWN_SIZE_DEVIATION, loaded)) {
                    expect(w.offSurface(p)).toBeLessThan(1e-9 * w.scale * 100);
                }
            });
        });
    }
});

describe('ADR-026 4c-3b — seam straddle', () => {
    // Since 4c-S the imprint moves the seam pillar off a straddling decal
    // (S-a); `relocateSeam: false` keeps the S-b encoding this block was
    // written for, which a document still holds when no ruling is clear.
    for (const relocateSeam of [false, true]) {
        it(`a decal centered on a monogon wall's seam is exact, clean and watertight (${relocateSeam ? 'S-a, pillar relocated' : 'S-b'})`, () => {
            const plain = cylinderWall(5, 8);
            const hostBefore = faceStats(render(plain.mesh), plain.host, plain.offSurface).area;
            const w = cylinderWall(5, 8);
            const r = 1.5;
            const res = imprintDevelopedCircle(w.mesh, w.host, [0, 0.45], r, { relocateSeam });
            // S-b keeps the center on the seam; S-a moves the pillar to the
            // ruling opposite the decal, so the center reads u = ½.
            expect(res.trim.uvCurve.center[0]).toBe(relocateSeam ? 0.5 : 0);
            expect(validateMesh(w.mesh)).toEqual([]);
            const soup = render(w.mesh);
            expect(openDirectedEdges(soup.tris)).toBe(0);
            const host = faceStats(soup, w.host, w.offSurface);
            const disc = faceStats(soup, res.disc, w.offSurface);
            expect(Math.abs(disc.area - Math.PI * r * r)).toBeLessThan(areaBudget(r));
            expect(Math.abs(host.area + disc.area - hostBefore) / hostBefore).toBeLessThan(1e-5);
            for (const i of disc.rim) expect(host.verts.has(i)).toBe(true);
            expect(disc.maxOff).toBeLessThanOrEqual(CHORD_5MM * 1.05);
            // A negative center u canonicalizes onto the same decal.
            const w2 = cylinderWall(5, 8);
            expect(imprintDevelopedCircle(w2.mesh, w2.host, [-1, 0.45], r, { relocateSeam }).trim.uvCurve.center[0])
                .toBe(relocateSeam ? 0.5 : 0);
        });
    }
});

describe('ADR-026 4c-3b — nested decal', () => {
    it('a decal on a decal names the same rail host; the outer disc is an annulus π(r₁² − r₂²)', () => {
        const plain = cylinderWall(5, 8);
        const hostBefore = faceStats(render(plain.mesh), plain.host, plain.offSurface).area;
        const w = cylinderWall(5, 8);
        const r1 = 2, r2 = 0.9;
        const outer = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], r1);
        const inner = imprintDevelopedCircle(w.mesh, outer.disc, [0.3, 0.5], r2);
        expect(inner.railHost).toBe(w.host);
        expect(inner.trim.hostFaceId).toBe(w.host.id);
        expect(inner.disc.surface).toEqual({ kind: 'host-patch', hostFaceId: w.host.id, offset: 0 });
        expect(w.mesh.faces.get(outer.disc.id)!.innerLoops.length).toBe(1);
        expect(validateMesh(w.mesh)).toEqual([]);
        const soup = render(w.mesh);
        expect(openDirectedEdges(soup.tris)).toBe(0);
        const host = faceStats(soup, w.host, w.offSurface);
        const annulus = faceStats(soup, outer.disc, w.offSurface);
        const core = faceStats(soup, inner.disc, w.offSurface);
        const exact = Math.PI * (r1 * r1 - r2 * r2);
        expect(Math.abs(annulus.area - exact)).toBeLessThan(areaBudget(r1) + areaBudget(r2));
        expect(Math.abs(core.area - Math.PI * r2 * r2)).toBeLessThan(areaBudget(r2));
        expect(Math.abs(host.area + annulus.area + core.area - hostBefore) / hostBefore).toBeLessThan(1e-5);
        for (const i of core.rim) expect(annulus.verts.has(i)).toBe(true);
    });
});

describe('ADR-026 4c-3b — delete cascade', () => {
    it('deleting the rail host removes the trim and the disc; nothing dangles', () => {
        const w = cylinderWall(5, 8);
        const res = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        w.mesh.deleteEntities(new Set([w.host.id]));
        expect(w.mesh.faces.has(res.disc.id)).toBe(false);
        expect(w.mesh.halfEdges.has(res.discEdge.id)).toBe(false);
        expect(w.mesh.halfEdges.has(res.holeEdge.id)).toBe(false);
        for (const f of w.mesh.faces.values()) {
            if (f.surface.kind === 'host-patch') expect(w.mesh.faces.has(f.surface.hostFaceId)).toBe(true);
        }
        for (const h of w.mesh.halfEdges.values()) {
            if (isSurfaceTrim(h.curve)) expect(w.mesh.faces.has(h.curve.hostFaceId)).toBe(true);
        }
        expect(validateMesh(w.mesh).filter((e) => /dangling|host-patch|surface-trim/.test(e))).toEqual([]);
    });
});

describe('ADR-026 4c-3b — typed refusals leave the mesh untouched', () => {
    function refuses(mesh: HalfEdgeMesh, run: () => unknown, reason: string): void {
        const before = JSON.stringify(mesh.toJSON());
        let caught: unknown = null;
        try { run(); } catch (e) { caught = e; }
        expect(caught).toBeInstanceOf(DevelopedTrimRejection);
        expect((caught as DevelopedTrimRejection).reason).toBe(reason);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }

    it('a non-developable host (hypar) is no longer refused: it takes a geodesic circle (ADR-108 D7)', () => {
        const mesh = new HalfEdgeMesh();
        const cs = [new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4, 4, 2), new Vector3(0, 4, 0)];
        const first = mesh.addVertex(cs[0]);
        let prev = first;
        for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, cs[i]).vertex;
        mesh.makeFaceEdge(prev, first);
        const hypar = [...mesh.faces.values()].find((f) => hasRails(f.surface))!;
        const res = imprintDevelopedCircle(mesh, hypar, [0.5, 0.5], 0.5);
        expect(res.trim.uvCurve.type).toBe('geodesic-circle');
        expect(validateMesh(mesh)).toEqual([]);
        // Past the sheet's edge it is still refused, typed, mesh untouched.
        refuses(mesh, () => imprintDevelopedCircle(mesh, hypar, [0.2, 0.2], 2), 'exits-host-face');
    });

    it('torsal-deferred host (a flat ruled quad — planar circles take imprintMonogon)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
        const side = [...mesh.faces.values()].find((f) => hasRails(f.surface))!;
        refuses(mesh, () => imprintDevelopedCircle(mesh, side, [0.5, 0.5], 0.5), 'development-deferred');
    });

    it('a face with no rail pair (a planar cap)', () => {
        const w = cylinderWall(5, 8);
        const cap = [...w.mesh.faces.values()].find((f) => f.surface.kind === 'planar')!;
        refuses(w.mesh, () => imprintDevelopedCircle(w.mesh, cap, [0.5, 0.5], 0.5), 'host-kind-unsupported');
    });

    it('inadmissible discs (4c-1): crosses a rail, wraps the band, zero radius', () => {
        const w = cylinderWall(5, 8);
        refuses(w.mesh, () => imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.1], 1.5), 'exits-host-face');
        const tall = cylinderWall(5, 80);
        refuses(tall.mesh, () => imprintDevelopedCircle(tall.mesh, tall.host, [0.3, 0.5], 16), 'wraps-band');
        refuses(w.mesh, () => imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 0), 'invalid-radius');
        const band = digonBand(5, 8);
        refuses(band.mesh, () => imprintDevelopedCircle(band.mesh, band.host, [0.05, 0.5], 1.5), 'exits-host-face');
    });

    it('a ring meeting an existing decal is refused (crossings are 4c-X); a center inside one is too', () => {
        const w = cylinderWall(5, 8);
        imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        refuses(w.mesh, () => imprintDevelopedCircle(w.mesh, w.host, [0.38, 0.5], 1.5), 'crosses-edge');
        refuses(w.mesh, () => imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 0.5), 'exits-host-face');
        // Clear of it: fine.
        expect(() => imprintDevelopedCircle(w.mesh, w.host, [0.7, 0.5], 1.5)).not.toThrow();
        expect(validateMesh(w.mesh)).toEqual([]);
    });

    it('a nested decal that leaves its patch is refused', () => {
        const w = cylinderWall(5, 8);
        const outer = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        refuses(w.mesh, () => imprintDevelopedCircle(w.mesh, outer.disc, [0.3, 0.5], 1.6), 'crosses-edge');
        refuses(w.mesh, () => imprintDevelopedCircle(w.mesh, outer.disc, [0.6, 0.5], 0.3), 'exits-host-face');
    });
});

describe('ADR-026 4c-6 — checkDevelopedCircle is the imprint\'s dry run', () => {
    it('agrees with the imprint on every refusal and on success, and never mutates', () => {
        const w = cylinderWall(5, 8);
        imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        const cases: Array<[[number, number], number]> = [
            [[0.3, 0.1], 1.5],  // exits-host-face (a rail)
            [[0.3, 0.5], 0],    // invalid-radius
            [[0.38, 0.5], 1.5], // crosses-edge (the existing decal)
            [[0.3, 0.5], 0.5],  // exits-host-face (center in the decal)
            [[0.7, 0.5], 16],   // wraps-band
            [[0.7, 0.5], 1.5],  // fits
        ];
        for (const [c, r] of cases) {
            const before = JSON.stringify(w.mesh.toJSON());
            const dry = checkDevelopedCircle(w.mesh, w.host, c, r);
            expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
            let thrown: unknown = null;
            try { imprintDevelopedCircle(w.mesh, w.host, c, r); } catch (e) { thrown = e; }
            if (dry) {
                expect(thrown).toBeInstanceOf(DevelopedTrimRejection);
                expect((thrown as DevelopedTrimRejection).reason).toBe(dry.reason);
                expect((thrown as DevelopedTrimRejection).message).toBe(dry.message);
            } else {
                expect(thrown).toBeNull();
            }
        }
        expect(validateMesh(w.mesh)).toEqual([]);
    });
});
