/**
 * ADR-026 Phase 4c, slice 4c-2 — the `developed-arc` SurfaceTrim.
 *
 * Covers: descriptor admission + JSON, tessellation on the surface
 * (residual, decal radius, closed-form area πr² via an INDEPENDENT unroll
 * computed from the 3D points, not through `RuledDevelopment`), the
 * self-loop twin antisymmetry, the resolved-host cache and the typed
 * `SurfaceTrimUnresolved`, and the delete / bounds / promote guards.
 * Validator rule 15(d–h) is in `MeshValidator.developedArc.test.ts`.
 *
 * Fixtures run in axis-aligned, tilted + off-origin, building-scale
 * (R = 20, 50) and tiny (R = 0.01) frames — the axis-aligned-fixture
 * blind spot.
 */
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { projectPointToRuledUV } from './PointLocation';
import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import {
    edgeCurveToJSON,
    edgeCurveFromJSON,
    isDevelopedArcTrim,
    isSurfaceTrim,
    surfaceTrimHostCache,
    bindSurfaceTrimHost,
    unbindSurfaceTrimHost,
    SurfaceTrimUnresolved,
    type SurfaceTrim,
    type EdgeCurveJSON,
} from './EdgeCurve';
import {
    tessellateHalfEdge,
    sampleHalfEdgeUniform,
    sampleHalfEdgeAtParameters,
} from './EdgeTessellation';
import { developSurfaceTrimHost, developedArcTrimPointsAt } from './DevelopedArcTrim';
import { densifyLoop, newellNormal } from './ShortCurvedLoop';
import { hasRails } from './FaceSurface';
import { normalAt } from './RuledSurface';
import { reverseEdgeCurve } from './CuboidBuilder';
import { computeFaceBoundingSphere } from './FaceBounds';
import { selfLoopTrimForward } from './DevelopedArcTrim';
import { validateMesh } from './MeshValidator';
import { buildMonogonSolid, attachDecal, perpendicular, shearTopRail, type MonogonSolid } from './DevelopedArcTrim.testutil';

// ─── Fixture frames ─────────────────────────────────────────────

interface Frame {
    name: string;
    center: Vector3;
    axis: Vector3;
    radius: number;
    height: number;
    /** 1 = cylinder; else a frustum with top radius `radius·scale`. */
    scale: number;
    /** Decal radius. */
    r: number;
}

const TILT = new Vector3(1, 2, 3).normalize();

const FRAMES: Frame[] = [
    { name: 'cylinder, Z-up at origin', center: new Vector3(), axis: new Vector3(0, 0, 1), radius: 5, height: 8, scale: 1, r: 1.5 },
    { name: 'cylinder, tilted off-origin', center: new Vector3(3, -2, 7), axis: TILT, radius: 5, height: 8, scale: 1, r: 1.5 },
    { name: 'cylinder, building scale R=20', center: new Vector3(1200, -800, 35), axis: new Vector3(-2, 1, 4).normalize(), radius: 20, height: 30, scale: 1, r: 6 },
    { name: 'cylinder, building scale R=50', center: new Vector3(-3500, 2100, 12), axis: new Vector3(0.3, -0.2, 1).normalize(), radius: 50, height: 40, scale: 1, r: 12 },
    { name: 'cylinder, tiny R=0.01', center: new Vector3(0.2, 0.1, -0.3), axis: TILT, radius: 0.01, height: 0.03, scale: 1, r: 0.004 },
    { name: 'frustum (converging), tilted off-origin', center: new Vector3(3, -2, 7), axis: TILT, radius: 5, height: 8, scale: 0.6, r: 1.2 },
    { name: 'frustum (flaring), tilted off-origin', center: new Vector3(-4, 6, 1), axis: new Vector3(2, -1, 1).normalize(), radius: 5, height: 8, scale: 1.4, r: 1.2 },
    { name: 'frustum, building scale R=40', center: new Vector3(900, 1500, -20), axis: new Vector3(1, 1, 5).normalize(), radius: 40, height: 30, scale: 0.7, r: 7 },
];

function build(f: Frame): MonogonSolid {
    return buildMonogonSolid({ center: f.center, axis: f.axis, radius: f.radius, height: f.height, scale: f.scale });
}

/** The fixture's own length scale (for the relative residual budget). */
function scaleOf(f: Frame): number {
    return Math.hypot(2 * Math.max(f.radius, f.radius * f.scale), f.height);
}

/**
 * An INDEPENDENT isometric unroll of the fixture surface, computed from
 * the 3D point alone (cylindrical / apex-polar coordinates), plus the
 * point's distance off the surface. Sequential calls unwrap the azimuth.
 */
function unroller(f: Frame) {
    const a = f.axis.clone().normalize();
    const e1 = perpendicular(a);
    const e2 = new Vector3().crossVectors(a, e1);
    const rTop = f.radius * f.scale;
    let lastPsi: number | null = null;
    const azimuth = (w: Vector3) => {
        let psi = Math.atan2(w.dot(e2), w.dot(e1));
        if (lastPsi !== null) psi += 2 * Math.PI * Math.round((lastPsi - psi) / (2 * Math.PI));
        lastPsi = psi;
        return psi;
    };
    const residual = (p: Vector3) => {
        const w = p.clone().sub(f.center);
        const z = w.dot(a);
        const radial = w.clone().addScaledVector(a, -z).length();
        return Math.abs(radial - (f.radius + (rTop - f.radius) * (z / f.height)));
    };
    if (f.scale === 1) {
        return {
            residual,
            reset: () => { lastPsi = null; },
            unroll: (p: Vector3) => {
                const w = p.clone().sub(f.center);
                return { x: f.radius * azimuth(w), y: w.dot(a) };
            },
        };
    }
    const zApex = (-f.radius * f.height) / (rTop - f.radius);
    const apex = f.center.clone().addScaledVector(a, zApex);
    const sinAlpha = Math.abs(rTop - f.radius) / Math.hypot(rTop - f.radius, f.height);
    return {
        residual,
        reset: () => { lastPsi = null; },
        unroll: (p: Vector3) => {
            const w = p.clone().sub(apex);
            const rho = w.length();
            const g = azimuth(w) * sinAlpha;
            return { x: rho * Math.cos(g), y: rho * Math.sin(g) };
        },
    };
}

function shoelace(pts: { x: number; y: number }[]): number {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        s += p.x * q.y - q.x * p.y;
    }
    return Math.abs(s) / 2;
}

/** `S(u, v)` from the kernel's rail sampler (not the development). */
function surfacePoint(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) throw new Error('no rails');
    const a = sampleHalfEdgeAtParameters(host.surface.railA, [u])[0];
    const b = sampleHalfEdgeAtParameters(host.surface.railB, [1 - u])[0];
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

// ─── Descriptor admission + JSON ────────────────────────────────

describe('developed-arc descriptor — admission and JSON', () => {
    const trim = (sweepAngle: number, offset?: number): SurfaceTrim => ({
        type: 'surface-trim',
        hostFaceId: 'host-1',
        uvCurve: { type: 'developed-arc', center: [0.25, 0.4], radius: 1.75, startAngle: 0.3, sweepAngle },
        ...(offset !== undefined ? { offset } : {}),
    });

    it('round-trips a −2π sweep with an offset, and omits an absent offset', () => {
        for (const t of [trim(-2 * Math.PI, 0.25), trim(2 * Math.PI), trim(1.1, -0.5)]) {
            const json = edgeCurveToJSON(t);
            const back = edgeCurveFromJSON(JSON.parse(JSON.stringify(json)) as EdgeCurveJSON);
            expect(back).toEqual(t);
            expect('offset' in json).toBe(t.offset !== undefined);
            // Plain data: the JSON owns its arrays.
            if (json.type === 'surface-trim' && json.uvCurve.type === 'developed-arc' && t.uvCurve.type === 'developed-arc') {
                expect(json.uvCurve.center).not.toBe(t.uvCurve.center);
            }
        }
    });

    it('type guards: developed-arc is a SurfaceTrim; uv-line / uv-arc are not developed arcs', () => {
        expect(isSurfaceTrim(trim(2 * Math.PI))).toBe(true);
        expect(isDevelopedArcTrim(trim(2 * Math.PI))).toBe(true);
        expect(isDevelopedArcTrim({
            type: 'surface-trim', hostFaceId: 'h', uvCurve: { type: 'uv-line', start: [0, 0], end: [1, 1] },
        })).toBe(false);
        expect(isDevelopedArcTrim({ type: 'line' })).toBe(false);
    });

    it('reverseEdgeCurve reverses the sweep, keeps the circle, the host and the offset', () => {
        const json = edgeCurveToJSON(trim(-2 * Math.PI, 0.25));
        const rev = reverseEdgeCurve(json);
        expect(rev).toEqual({
            type: 'surface-trim',
            hostFaceId: 'host-1',
            uvCurve: { type: 'developed-arc', center: [0.25, 0.4], radius: 1.75, startAngle: 0.3 - 2 * Math.PI, sweepAngle: 2 * Math.PI },
            offset: 0.25,
        });
        // Reversing twice is the identity (up to the start-angle rounding).
        const twice = reverseEdgeCurve(rev);
        expect(twice.type === 'surface-trim' && twice.uvCurve.type === 'developed-arc'
            && twice.uvCurve.sweepAngle).toBe(-2 * Math.PI);
        if (twice.type === 'surface-trim' && twice.uvCurve.type === 'developed-arc') {
            expect(twice.uvCurve.startAngle).toBeCloseTo(0.3, 12);
        }
    });

    it('mesh JSON round-trip re-binds the resolved-host cache and evaluates identically', () => {
        const f = FRAMES[1];
        const { mesh, wall } = build(f);
        const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: f.r, offset: 0.2 });
        const before = tessellateHalfEdge(d.discEdge);

        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        const he = copy.halfEdges.get(d.discEdge.id)!;
        expect(isDevelopedArcTrim(he.curve)).toBe(true);
        if (!isSurfaceTrim(he.curve)) return;
        expect(he.curve.offset).toBe(0.2);
        // The cache points at the RESTORED host, not the original.
        expect(surfaceTrimHostCache(he.curve)).toBe(copy.faces.get(wall.id));
        expect(he.twin!.curve).toBe(he.curve);
        // This fixture lifts the ring WITHOUT the bump topology that owns
        // a lifted ring (ADR-026 4c-7); rule 15(i) reports exactly that, and
        // nothing else. The real producer is covered in
        // `DevelopedDiscBump.test.ts`.
        expect(validateMesh(copy).filter((e) => !/15\(i\)/.test(e))).toEqual([]);
        // Mesh-free evaluation on the copy matches the original.
        const after = tessellateHalfEdge(he);
        expect(after.length).toBe(before.length);
        for (let i = 0; i < after.length; i++) expect(after[i].distanceTo(before[i])).toBeLessThan(1e-12);
        // clone() goes through the same path.
        const cl = mesh.clone();
        const cHe = cl.halfEdges.get(d.discEdge.id)!;
        expect(isSurfaceTrim(cHe.curve) && surfaceTrimHostCache(cHe.curve)).toBe(cl.faces.get(wall.id));
    });
});

// ─── Tessellation lies on the surface; πr² ──────────────────────

describe('developed-arc tessellation — on the surface, a round decal, area πr²', () => {
    for (const f of FRAMES) {
        for (const uc of [0.3, 0, 0.97]) {
            it(`${f.name}, center u=${uc}`, () => {
                const { mesh, wall } = build(f);
                const hd = developSurfaceTrimHost(wall);
                expect(hd.ok && hd.development.class).toBe(f.scale === 1 ? 'cylindrical' : 'conical');
                const d = attachDecal(mesh, wall, { center: [uc, 0.5], radius: f.r, startAngle: 0.7 });
                expect(validateMesh(mesh, '+1')).toEqual([]);

                const L = scaleOf(f);
                const ring = tessellateHalfEdge(d.discEdge, f.r * 1e-5);
                expect(ring.length).toBeGreaterThan(100);
                // Closed at the single vertex.
                expect(ring[0].distanceTo(d.vertex.position)).toBe(0);
                expect(ring[ring.length - 1].distanceTo(d.vertex.position)).toBe(0);

                const U = unroller(f);
                // On the surface.
                for (const p of ring) expect(U.residual(p)).toBeLessThan(1e-9 * L);
                // A round decal of on-surface radius r about S(center).
                // Ring samples unwrap continuously from the center's azimuth.
                const c3 = surfacePoint(wall, uc, 0.5);
                U.reset();
                const cDev = U.unroll(c3);
                const devFromCenter = ring.map((p) => U.unroll(p));
                for (const q of devFromCenter) {
                    expect(Math.abs(Math.hypot(q.x - cDev.x, q.y - cDev.y) - f.r)).toBeLessThan(1e-9 * L);
                }
                // Area on the surface: the inscribed polygon of a circle of
                // radius r, so πr² from below within the chord budget.
                const area = shoelace(devFromCenter.slice(0, -1));
                expect(Math.abs(area - Math.PI * f.r * f.r) / (Math.PI * f.r * f.r)).toBeLessThan(1e-4);
            });
        }
    }

    it('respects the chord budget: every chord sags ≤ maxDeviation off the true ring', () => {
        for (const f of [FRAMES[1], FRAMES[5]]) {
            const { mesh, wall } = build(f);
            const d = attachDecal(mesh, wall, { center: [0.4, 0.5], radius: f.r });
            const dev = 1e-3;
            const n = tessellateHalfEdge(d.discEdge, dev, mesh).length;
            const ts = Array.from({ length: n }, (_, i) => i / (n - 1));
            const pts = developedArcTrimPointsAt(d.trim, wall, ts);
            const mids = developedArcTrimPointsAt(d.trim, wall, ts.slice(0, -1).map((t) => t + 0.5 / (n - 1)));
            let worst = 0;
            for (let i = 0; i < n - 1; i++) {
                const a = pts[i];
                const ab = pts[i + 1].clone().sub(a);
                const w = mids[i].clone().sub(a);
                const t = Math.max(0, Math.min(1, w.dot(ab) / ab.lengthSq()));
                worst = Math.max(worst, mids[i].distanceTo(a.clone().addScaledVector(ab, t)));
            }
            expect(worst).toBeLessThanOrEqual(dev);
            expect(worst).toBeGreaterThan(dev / 8); // not grossly over-sampled either
        }
    });

    it('offset: the ring is S + offset·N, N the host front (radially outward on a cylinder)', () => {
        const f = FRAMES[1];
        const { mesh, wall } = build(f);
        const off = 0.35;
        const d = attachDecal(mesh, wall, { center: [0.6, 0.45], radius: f.r, offset: off });
        // A lifted ring outside a bump is reported by rule 15(i) (4c-7), and
        // only by it: the evaluator's offset is what this test measures.
        expect(validateMesh(mesh).filter((e) => !/15\(i\)/.test(e))).toEqual([]);
        const a = f.axis.clone().normalize();
        for (const p of tessellateHalfEdge(d.discEdge)) {
            const w = p.clone().sub(f.center);
            const radial = w.addScaledVector(a, -w.dot(a)).length();
            expect(Math.abs(radial - (f.radius + off))).toBeLessThan(1e-9 * scaleOf(f));
        }
    });
});

// ─── Twin antisymmetry ──────────────────────────────────────────

describe('self-loop twin direction — the §4c.4.1 side rule', () => {
    for (const f of [FRAMES[0], FRAMES[1], FRAMES[3], FRAMES[5], FRAMES[6]]) {
        it(`${f.name}: the two halves walk opposite senses; the disc faces the host's front`, () => {
            const { mesh, wall } = build(f);
            const d = attachDecal(mesh, wall, { center: [0.2, 0.5], radius: f.r });
            expect(selfLoopTrimForward(d.discEdge)).toBe(true);
            expect(selfLoopTrimForward(d.holeEdge)).toBe(false);

            for (const withMesh of [undefined, mesh]) {
                const a = tessellateHalfEdge(d.discEdge, undefined, withMesh);
                const b = tessellateHalfEdge(d.holeEdge, undefined, withMesh);
                expect(a.length).toBe(b.length);
                for (let i = 0; i < a.length; i++) {
                    expect(a[i].distanceTo(b[a.length - 1 - i])).toBeLessThan(1e-12 * scaleOf(f));
                }
                // Uniform sampling agrees on the sense too.
                const ua = sampleHalfEdgeUniform(d.discEdge, 17, withMesh);
                const ub = sampleHalfEdgeUniform(d.holeEdge, 17, withMesh);
                for (let i = 0; i < 17; i++) expect(ua[i].distanceTo(ub[16 - i])).toBeLessThan(1e-9 * scaleOf(f));
            }
            // The disc winds CCW about the host's front: its Newell normal
            // agrees with RuledSurface.normalAt (outward on this solid);
            // the hole is opposite (ADR-006).
            const n = normalAt(mesh, wall, 0.2, 0.5);
            const discN = newellNormal(densifyLoop([d.discEdge])).normalize();
            const holeN = newellNormal(densifyLoop([d.holeEdge])).normalize();
            expect(discN.dot(n)).toBeGreaterThan(0.9);
            expect(holeN.dot(n)).toBeLessThan(-0.9);
        });
    }

    it('rule 2 (inner-loop membership) decides when neither side is the rail host', () => {
        const { mesh, wall } = build(FRAMES[0]);
        const d = attachDecal(mesh, wall, { center: [0.2, 0.5], radius: 1.5, discSurface: { kind: 'planar' } });
        // Re-home the hole in a non-host face (the nested-decal shape).
        wall.innerLoops = [];
        const other: Face = { id: 'other', outerLoop: null, innerLoops: [d.holeEdge], surface: { kind: 'planar' } };
        d.holeEdge.face = other;
        mesh.faces.set(other.id, other);
        expect(selfLoopTrimForward(d.discEdge)).toBe(true);
        expect(selfLoopTrimForward(d.holeEdge)).toBe(false);
        // Neither side decides → null (validator 15(g) reports it).
        other.innerLoops = [];
        other.outerLoop = d.holeEdge;
        expect(selfLoopTrimForward(d.discEdge)).toBeNull();
        expect(selfLoopTrimForward(d.holeEdge)).toBeNull();
    });
});

// ─── Resolved-host cache and SurfaceTrimUnresolved ──────────────

describe('resolved-host cache — a self-loop never degrades to a chord', () => {
    it('evaluates mesh-free through the cache (densifyLoop gets the real ring)', () => {
        const { mesh, wall } = build(FRAMES[1]);
        const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 1.5 });
        const ring = densifyLoop([d.discEdge]);
        expect(ring.length).toBeGreaterThan(8);
        expect(newellNormal(ring).length() / 2).toBeGreaterThan(0.9 * Math.PI * 1.5 * 1.5 * 0.9);
        // sampleHalfEdgeAtParameters (the rail sampler — no mesh arg).
        const pts = sampleHalfEdgeAtParameters(d.discEdge, [0, 0.25, 0.5, 1]);
        expect(pts[1].distanceTo(pts[2])).toBeGreaterThan(1);
        expect(pts[0].distanceTo(d.vertex.position)).toBe(0);
        expect(pts[3].distanceTo(d.vertex.position)).toBe(0);
    });

    it('an unbound self-loop throws SurfaceTrimUnresolved instead of returning a zero-area loop', () => {
        const { mesh, wall } = build(FRAMES[1]);
        const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 1.5, unbound: true });
        const expectUnresolved = (fn: () => unknown, reason: string) => {
            let caught: unknown;
            try { fn(); } catch (e) { caught = e; }
            expect(caught).toBeInstanceOf(SurfaceTrimUnresolved);
            expect((caught as SurfaceTrimUnresolved).reason).toBe(reason);
        };
        expectUnresolved(() => tessellateHalfEdge(d.discEdge), 'host-unresolved');
        expectUnresolved(() => tessellateHalfEdge(d.holeEdge), 'host-unresolved');
        expectUnresolved(() => sampleHalfEdgeUniform(d.discEdge, 8), 'host-unresolved');
        expectUnresolved(() => sampleHalfEdgeAtParameters(d.discEdge, [0.5]), 'host-unresolved');
        expectUnresolved(() => densifyLoop([d.discEdge]), 'host-unresolved');
        // With the mesh it resolves.
        expect(tessellateHalfEdge(d.discEdge, undefined, mesh).length).toBeGreaterThan(8);
        // …unless the mesh no longer holds the host.
        mesh.faces.delete(wall.id);
        expectUnresolved(() => tessellateHalfEdge(d.discEdge, undefined, mesh), 'host-unresolved');
    });

    it('a torsal host (an oblique cone) develops by quadrature (4c-T): its ring tessellates on the wall', () => {
        // A right frustum with its top circle sheared off-axis by 2: torsal,
        // no closed form. Before 4c-T this threw `host-not-developable`.
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(), 5, new Vector3(0, 0, 1));
        mesh.extrudeFace(disk, 8, undefined, 0.6);
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')!;
        shearTopRail(wall, new Vector3(), new Vector3(2, 0, 0));
        const hd = developSurfaceTrimHost(wall);
        expect(hd.ok && hd.development.class).toBe('torsal');
        const { disc } = imprintDevelopedCircle(mesh, wall, [0.3, 0.5], 1);
        const ring = tessellateHalfEdge(disc.outerLoop!);
        expect(ring.length).toBeGreaterThan(8);
        for (const p of ring) {
            const uv = projectPointToRuledUV(p, wall);
            expect(uv && Math.sqrt(uv.distSq)).toBeLessThan(1e-9 * 8);
        }
    });

    it('an open uv-line trim bound to its host is on the wall with no mesh; unbound, it throws (no chord)', () => {
        // The Phase 3 contract was "no mesh → chord" for every open trim,
        // bound or not. A bound trim now reads its host as a developed arc
        // does, so the mesh-free samplers and the mesh-aware ones agree.
        const { mesh, wall } = build(FRAMES[0]);
        const trim: SurfaceTrim = {
            type: 'surface-trim', hostFaceId: wall.id, uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.3, 0.5] },
        };
        bindSurfaceTrimHost(trim, wall);
        const a = mesh.addVertex(surfacePoint(wall, 0.1, 0.5));
        const b = mesh.addVertex(surfacePoint(wall, 0.3, 0.5));
        const he = mesh.makeBezierEdge(a, b, {
            type: 'bezier-cubic',
            controls: [a.position.clone(), a.position.clone(), b.position.clone(), b.position.clone()],
        });
        he.curve = trim;
        he.twin!.curve = trim;
        const bound = tessellateHalfEdge(he);
        expect(bound.length).toBeGreaterThan(2);
        expect(bound).toEqual(tessellateHalfEdge(he, undefined, mesh));
        unbindSurfaceTrimHost(trim);
        expect(() => tessellateHalfEdge(he)).toThrow(SurfaceTrimUnresolved);
        expect(tessellateHalfEdge(he, undefined, mesh).length).toBeGreaterThan(2);
    });
});

// ─── Delete cascade, bounds, promote ────────────────────────────

describe('developed-arc — delete cascade, bounds, PromoteRegion', () => {
    it('deleting the host cascade-deletes both halves of the ring', () => {
        const { mesh, wall } = build(FRAMES[1]);
        const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 1.5 });
        mesh.deleteEntities(new Set([wall.id]));
        expect(mesh.halfEdges.has(d.discEdge.id)).toBe(false);
        expect(mesh.halfEdges.has(d.holeEdge.id)).toBe(false);
        for (const h of mesh.halfEdges.values()) {
            if (isSurfaceTrim(h.curve)) expect(mesh.faces.has(h.curve.hostFaceId)).toBe(true);
        }
    });

    it('the disc face gets the ring\'s conservative bound, not the unsafe corner sphere', () => {
        // 4c-2 left this `Infinity` (no reject); 4c-7 bounds a full ring by
        // `2r + 2|offset|` about its vertex. Its one corner's sphere would
        // have radius 0.
        const { mesh, wall } = build(FRAMES[1]);
        const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 1.5 });
        const out = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
        computeFaceBoundingSphere(d.disc, [d.vertex], out);
        expect(Number.isFinite(out.maxRsq)).toBe(true);
        expect(out.maxRsq).toBeGreaterThan(0);
        for (const p of tessellateHalfEdge(d.discEdge)) {
            expect((p.x - out.cx) ** 2 + (p.y - out.cy) ** 2 + (p.z - out.cz) ** 2).toBeLessThanOrEqual(out.maxRsq);
        }
    });
});

// ─── Off the first-paint path ───────────────────────────────────

describe('developed-arc evaluator — lazy load contract (DevelopedArcCore)', () => {
    it('before registration a developed-arc throws evaluator-not-loaded (never chords); the memoized load registers it', async () => {
        vi.resetModules();
        const core = await import('./DevelopedArcCore');
        const trim: SurfaceTrim = {
            type: 'surface-trim', hostFaceId: 'h',
            uvCurve: { type: 'developed-arc', center: [0.3, 0.5], radius: 1, startAngle: 0, sweepAngle: 2 * Math.PI },
        };
        let caught: unknown;
        try { core.requireDevelopedArcImpl(trim); } catch (e) { caught = e; }
        // A fresh module graph: compare by name, not class identity.
        expect((caught as Error).name).toBe('SurfaceTrimUnresolved');
        expect((caught as { reason: string }).reason).toBe('evaluator-not-loaded');
        // requireDevelopedArcImpl already started the load; a second
        // caller shares the same in-flight promise.
        const [a, b] = await Promise.all([core.loadDevelopedArcEvaluator(), core.loadDevelopedArcEvaluator()]);
        expect(a).toBe(b);
        expect(core.requireDevelopedArcImpl(trim)).toBe(a.DEVELOPED_ARC_IMPL);
    });
});
