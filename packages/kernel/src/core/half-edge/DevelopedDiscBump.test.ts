/**
 * ADR-026 Phase 4c, slice 4c-7 — the Offset bump of a developed-circle
 * disc (`DevelopedDiscBump`, reached through `extrudeFace`).
 *
 * Plan 026 §4c-7's tests, on a monogon cylinder, a digon band and a
 * frustum (the taper extrude, a right frustum since an earlier fix), in an
 * axis-aligned, a rotated + off-origin, and a building-scale frame, each
 * bumped OUT and IN:
 *
 *  - V / E: validator clean (open and `'+1'` closed); ΔV = 1, ΔE = 2,
 *    ΔF = 1, ΔH = 0 over the imprint; Euler–Poincaré and genus kept.
 *  - The cap rim is ON the offset surface (`signedOffset = d` to 1e-9
 *    relative, measured against the host's closed form, never the
 *    kernel's maps) at the developed radius; the wall's rulings are the
 *    normal segments of length |d|.
 *  - A: on a cylinder the cap is `πr²(1 + d/R)` — by an independent unroll
 *    of the kernel's own ring on the coaxial cylinder `R + d`, and from
 *    the render soup's triangles.
 *  - W: the render soup is watertight with consistent winding (the BSP
 *    soup is in `TessellationGateway.discBump.test.ts`).
 *  - The focal guard: `d = R − ε` passes, `d = R` is refused
 *    (`offset-past-focal`, mesh untouched); on the frustum at `ρ/cos α`.
 *  - S (seam), stacked bumps and the cap re-offset, undo / redo and save /
 *    load, planning (`planOffset`), the wall-depth probe, picking, the
 *    audited rail consumers (`normalAt`, `projectPointToRuledUV`), the
 *    side rule, and validator rules 7d / 15(i).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { isDevelopedArcTrim, isSurfaceTrim, type DevelopedArcTrim } from './EdgeCurve';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { normalAt, raycastFace } from './RuledSurface';
import { projectPointToRuledUV } from './PointLocation';
import { sampleHalfEdgeAtParameters, tessellateHalfEdge } from './EdgeTessellation';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import { DevelopedTrimRejection, developedArcImplOrNull, selfLoopTrimForward } from './DevelopedArcCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { loadHostPatchImpl } from './HostPatchCore';
import { planOffset } from './OffsetPlan';
import { measureSubRegionWallDepth, subRegionOffset } from './SubRegionExtrude';
import { StrictMeshHistory } from '../commands/MeshHistory.testutil';
import { SnapshotCommand } from '../commands/MeshCommands';
import { cylinderWall } from '../bsp/TessellationGateway.hostPatch.testutil';
import {
    HOSTS,
    bump,
    cylinderDevelopedDistance,
    cylinderFoot,
    imprint,
    signedOffset,
    unrolledRingArea,
} from './DevelopedDiscBump.testutil';
import { OWN_SIZE_DEVIATION, deviationOfSurface } from './RenderDeviation';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

beforeAll(async () => { await loadHostPatchImpl(); });

// ─── Soup measures ───────────────────────────────────────────────────

interface Soup { pos: Float32Array; tris: Uint32Array; faceOf: Uint32Array; ids: Map<string, number> }

function render(mesh: HalfEdgeMesh): Soup {
    const ids = new Map<string, number>();
    let k = 1;
    for (const f of mesh.faces.values()) ids.set(f.id, k++);
    const gl = halfEdgeToMeshGL(mesh, 0, undefined, ids);
    return { pos: gl.vertProperties, tris: gl.triVerts, faceOf: gl.faceID!, ids };
}

/** Directed edges with no reverse partner (winding-aware watertightness). */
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

function faceTriangles(s: Soup, face: Face): Vector3[][] {
    const id = s.ids.get(face.id)!;
    const P = (i: number) => new Vector3(s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i + 2]);
    const out: Vector3[][] = [];
    for (let t = 0; t < s.tris.length / 3; t++) {
        if (s.faceOf[t] === id) out.push([P(s.tris[3 * t]), P(s.tris[3 * t + 1]), P(s.tris[3 * t + 2])]);
    }
    return out;
}

const triArea = (t: Vector3[]) => t[1].clone().sub(t[0]).cross(t[2].clone().sub(t[0])).length() / 2;

const counts = (m: HalfEdgeMesh) => {
    const c = computeEulerPoincareCounts(m);
    return { V: c.V, E: c.E, F: c.F, H: c.H };
};

/** A dense ring (much finer than the render budget), canonical walk. */
function denseRing(he: HalfEdge, mesh: HalfEdgeMesh): Vector3[] {
    const pts = tessellateHalfEdge(he, 1e-6, mesh);
    pts.pop(); // closing repeat
    return pts;
}

function clone(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    m.fromJSON(mesh.toJSON());
    return m;
}

// ─── The matrix ──────────────────────────────────────────────────────

describe('ADR-026 4c-7 — Offset bump of a developed-circle disc', () => {
    for (const c of HOSTS) {
        for (const sign of [1, -1] as const) {
            const d = sign * c.d;
            describe(`${c.make().name}, bump ${sign > 0 ? 'out' : 'in'} (d = ${d})`, () => {
                it('V + E: clean, ΔV = 1 / ΔE = 2 / ΔF = 1 / ΔH = 0, genus kept; the descriptors', () => {
                    const w = c.make();
                    const { disc, trim } = imprint(w, c.center, c.r);
                    const before = counts(w.mesh);
                    const g0 = computeEulerPoincareCounts(w.mesh).G;
                    const { cap, wall } = bump(w.mesh, disc, d);
                    expect(counts(w.mesh)).toEqual({ V: before.V + 1, E: before.E + 2, F: before.F + 1, H: before.H });
                    expect(validateMesh(w.mesh)).toEqual([]);
                    expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
                    const e = computeEulerPoincareCounts(w.mesh);
                    expect(e.G).toBe(g0);
                    expect(e.V - e.E + e.F - e.H).toBe(2 * (e.C - e.G));
                    expect(w.mesh.faces.has(disc.id)).toBe(false);
                    expect(cap.surface).toEqual({ kind: 'host-patch', hostFaceId: w.host.id, offset: d });
                    expect(wall.surface.kind).toBe('ruled');
                    const s = wall.surface as { railA: HalfEdge; railB: HalfEdge };
                    expect(s.railA.curve).toBe(trim);
                    const top = s.railB.curve as DevelopedArcTrim;
                    expect(isDevelopedArcTrim(top)).toBe(true);
                    expect(top.offset).toBe(d);
                    expect(top.uvCurve).toEqual(trim.uvCurve);
                });

                it('the cap rim is on the offset surface at the developed radius; the rulings are normal segments of length |d|', () => {
                    const w = c.make();
                    const { disc } = imprint(w, c.center, c.r);
                    const { cap, wall } = bump(w.mesh, disc, d);
                    const tol = 1e-9 * w.scale;
                    const ring = denseRing(cap.outerLoop!, w.mesh);
                    expect(ring.length).toBeGreaterThan(100);
                    for (const p of ring) expect(Math.abs(signedOffset(w, p) - d)).toBeLessThan(tol);
                    if (w.slope === 0) {
                        // Cylinder: the foot of every rim point is at developed
                        // distance r from the center (independent unroll).
                        const [u, v] = c.center;
                        const s = w.host.surface as { railA: HalfEdge; railB: HalfEdge };
                        const [a] = sampleHalfEdgeAtParameters(s.railA, [u]);
                        const [b] = sampleHalfEdgeAtParameters(s.railB, [1 - u]);
                        const center = a.multiplyScalar(1 - v).addScaledVector(b, v);
                        for (const p of ring) {
                            expect(Math.abs(cylinderDevelopedDistance(w, center, cylinderFoot(w, p)) - c.r)).toBeLessThan(tol);
                        }
                    }
                    // Rulings: the wall pairs A(u) with B(1 − u) — the SAME ring
                    // point at the two offsets, `|d|` apart along the host normal.
                    const ws = wall.surface as { railA: HalfEdge; railB: HalfEdge };
                    const us = Array.from({ length: 33 }, (_, i) => i / 32);
                    const A = sampleHalfEdgeAtParameters(ws.railA, us);
                    const B = sampleHalfEdgeAtParameters(ws.railB, us.map((u) => 1 - u));
                    for (let i = 0; i < us.length; i++) {
                        expect(Math.abs(A[i].distanceTo(B[i]) - Math.abs(d))).toBeLessThan(tol);
                        expect(Math.abs(signedOffset(w, A[i]))).toBeLessThan(tol);
                        expect(Math.abs(signedOffset(w, B[i]) - d)).toBeLessThan(tol);
                        // Every point of the rung is at offset s·d from the host.
                        const mid = A[i].clone().lerp(B[i], 0.5);
                        expect(Math.abs(signedOffset(w, mid) - d / 2)).toBeLessThan(tol);
                    }
                });

                it('A + W: the render soup is watertight; the cap is on its offset surface with area πr²(1 + d/R)', () => {
                    const w = c.make();
                    const { disc } = imprint(w, c.center, c.r);
                    const { cap, wall } = bump(w.mesh, disc, d);
                    const soup = render(w.mesh);
                    expect(openDirectedEdges(soup.tris)).toBe(0);
                    const capTris = faceTriangles(soup, cap);
                    const wallTris = faceTriangles(soup, wall);
                    expect(capTris.length).toBeGreaterThan(16);
                    expect(wallTris.length).toBeGreaterThan(16);
                    // Every cap vertex on the offset surface, every wall vertex
                    // between the host and it (within the render chord budget).
                    const R = w.rAt(0);
                    const dev = deviationOfSurface(w.host) * (1 + Math.abs(d) / R);
                    for (const t of capTris) for (const p of t) expect(Math.abs(signedOffset(w, p) - d)).toBeLessThan(dev);
                    for (const t of wallTris) {
                        for (const p of t) {
                            const o = signedOffset(w, p);
                            expect(o).toBeGreaterThan(Math.min(0, d) - dev);
                            expect(o).toBeLessThan(Math.max(0, d) + dev);
                        }
                    }
                    if (w.slope === 0) {
                        const exact = Math.PI * c.r * c.r * (1 + d / R);
                        const a = capTris.reduce((s, t) => s + triArea(t), 0);
                        // The ring is a polygon whose chords sag at most `dev` on
                        // the offset cylinder: the area it drops is < perimeter·dev.
                        expect(Math.abs(a - exact)).toBeLessThan(2 * Math.PI * c.r * (1 + Math.abs(d) / R) * dev);
                        // Independent of every emitter: the kernel's own ring,
                        // unrolled on the coaxial cylinder R + d.
                        const ring = denseRing(cap.outerLoop!, w.mesh);
                        expect(Math.abs(unrolledRingArea(w, ring, R + d) - exact) / exact).toBeLessThan(1e-6);
                    }
                });

                it('save / load keeps the bump exact; undo / redo are byte-identical', () => {
                    const w = c.make();
                    const { disc } = imprint(w, c.center, c.r);
                    // An undo restores through `fromJSON`, so the byte-identical
                    // reference is the snapshot restored the same way (see the
                    // 4c-3b note on arc-basis renormalization).
                    const restored = (json: string) => {
                        const m = new HalfEdgeMesh();
                        m.fromJSON(JSON.parse(json));
                        return JSON.stringify(m.toJSON());
                    };
                    const cm = new StrictMeshHistory();
                    const before = JSON.stringify(w.mesh.toJSON());
                    let capId = '';
                    cm.execute(new SnapshotCommand(w.mesh, () => {
                        capId = bump(w.mesh, w.mesh.faces.get(disc.id)!, d).cap.id;
                    }, 'bump'));
                    const after = JSON.stringify(w.mesh.toJSON());
                    expect(after).toContain(`"offset":${d}`);
                    cm.undo();
                    expect(JSON.stringify(w.mesh.toJSON())).toBe(restored(before));
                    cm.redo();
                    expect(JSON.stringify(w.mesh.toJSON())).toBe(restored(after));

                    const loaded = new HalfEdgeMesh();
                    loaded.fromJSON(JSON.parse(after));
                    expect(validateMesh(loaded, '+1', { expectClosed: true })).toEqual([]);
                    const cap = loaded.faces.get(capId)!;
                    for (const p of denseRing(cap.outerLoop!, loaded)) {
                        expect(Math.abs(signedOffset(w, p) - d)).toBeLessThan(1e-9 * w.scale);
                    }
                    expect(openDirectedEdges(render(loaded).tris)).toBe(0);
                });
            });
        }
    }
});

// ─── The focal guard ─────────────────────────────────────────────────

describe('ADR-026 4c-7 — the focal guard (offset-past-focal)', () => {
    function refuses(mesh: HalfEdgeMesh, run: () => unknown, reason: string): void {
        const before = JSON.stringify(mesh.toJSON());
        let caught: unknown = null;
        try { run(); } catch (e) { caught = e; }
        expect(caught).toBeInstanceOf(DevelopedTrimRejection);
        expect((caught as DevelopedTrimRejection).reason).toBe(reason);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }

    it('cylinder: an inward bump to R − ε passes; to R (and past) is refused, the mesh untouched', () => {
        const R = 5;
        const ok = HOSTS[0].make();
        const { disc } = imprint(ok, [0.3, 0.45], 1.5);
        const { cap } = bump(ok.mesh, disc, -R * (1 - 1e-6));
        expect(validateMesh(ok.mesh)).toEqual([]);
        expect(cap.surface).toMatchObject({ kind: 'host-patch', offset: -R * (1 - 1e-6) });

        for (const depth of [R, 1.2 * R]) {
            const w = HOSTS[0].make();
            const { disc: d2 } = imprint(w, [0.3, 0.45], 1.5);
            refuses(w.mesh, () => bump(w.mesh, d2, -depth), 'offset-past-focal');
            // The PLAN is a through-cut since 4c-8: no recess exists past
            // the focal distance, and the solid's far side is behind it.
            const plan = planOffset(w.mesh, w.mesh.faces.get(d2.id)!, -depth);
            expect(plan).toMatchObject({ kind: 'disc-through-cut' });
        }
        // Outward is unbounded on a convex host.
        const out = HOSTS[0].make();
        const { disc: d3 } = imprint(out, [0.3, 0.45], 1.5);
        bump(out.mesh, d3, 3 * R);
        expect(validateMesh(out.mesh)).toEqual([]);
    });

    it('frustum: the limit is min ρ/cos α over the disc (independent closed form)', () => {
        const w = HOSTS[2].make();
        const { disc } = imprint(w, [0.3, 0.5], 1.2);
        // Independent: the smallest axis distance over the ring, over cos α.
        const ring = denseRing(disc.outerLoop!, w.mesh);
        const cosA = 1 / Math.hypot(1, w.slope);
        let minRho = Infinity;
        for (const p of ring) {
            const q = p.clone().sub(w.center);
            q.addScaledVector(w.axis, -q.dot(w.axis));
            minRho = Math.min(minRho, q.length());
        }
        const limit = minRho / cosA;
        const pass = clone(w.mesh);
        bump(pass, pass.faces.get(disc.id)!, -limit * (1 - 1e-4));
        expect(validateMesh(pass)).toEqual([]);
        refuses(w.mesh, () => bump(w.mesh, w.mesh.faces.get(disc.id)!, -limit * (1 + 1e-4)), 'offset-past-focal');
    });
});

// ─── Seam, stacks, re-offset ─────────────────────────────────────────

describe('ADR-026 4c-7 — seam straddle, stacked bumps, cap re-offset', () => {
    it('S: a disc centered on the monogon wall\'s seam bumps clean and watertight', () => {
        for (const d of [1, -1]) {
            const w = HOSTS[0].make();
            const { disc } = imprint(w, [0, 0.45], 1.5);
            const { cap } = bump(w.mesh, disc, d);
            expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
            const soup = render(w.mesh);
            expect(openDirectedEdges(soup.tris)).toBe(0);
            const a = faceTriangles(soup, cap).reduce((s, t) => s + triArea(t), 0);
            const exact = Math.PI * 1.5 * 1.5 * (1 + d / 5);
            expect(Math.abs(a - exact) / exact).toBeLessThan(0.01);
        }
    });

    it('a cap raised again stacks a second wall (planOffset: grow); pushed back it re-offsets in place (disc-reoffset)', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, [0.3, 0.45], 1.5);
        const { cap } = bump(w.mesh, disc, 1);
        expect(planOffset(w.mesh, cap, 0.5)).toEqual({ kind: 'grow', distance: 0.5 });
        expect(planOffset(w.mesh, cap, -0.5)).toEqual({ kind: 'disc-reoffset', distance: -0.5 });
        // Onto its base, and past it: the bump comes off and the circle is
        // offset the other way (CapPastBase.test.ts).
        expect(planOffset(w.mesh, cap, -1)).toEqual({ kind: 'disc-reoffset', distance: -1 });
        expect(planOffset(w.mesh, cap, -2)).toEqual({ kind: 'disc-reoffset', distance: -2 });

        // Stack.
        const stacked = clone(w.mesh);
        const before = counts(stacked);
        const { cap: cap2, wall: wall2 } = bump(stacked, stacked.faces.get(cap.id)!, 0.5);
        expect(counts(stacked)).toEqual({ V: before.V + 1, E: before.E + 2, F: before.F + 1, H: before.H });
        expect(validateMesh(stacked, '+1', { expectClosed: true })).toEqual([]);
        expect(cap2.surface).toMatchObject({ offset: 1.5 });
        const ws = wall2.surface as { railA: HalfEdge; railB: HalfEdge };
        expect((ws.railA.curve as DevelopedArcTrim).offset).toBe(1);
        expect(openDirectedEdges(render(stacked).tris)).toBe(0);
        // Every self-loop half is decided by the side rule, antisymmetrically.
        for (const h of stacked.halfEdges.values()) {
            if (!isSurfaceTrim(h.curve) || h.twin?.vertex !== h.vertex) continue;
            const s = selfLoopTrimForward(h);
            expect(s).not.toBeNull();
            expect(selfLoopTrimForward(h.twin!)).toBe(!s);
        }

        // Re-offset.
        const re = clone(w.mesh);
        const before2 = counts(re);
        const reCap = re.faces.get(cap.id)!;
        developedArcImplOrNull()!.bump.reoffsetCap(re, reCap, -0.5);
        expect(counts(re)).toEqual(before2);
        expect(reCap.surface).toMatchObject({ offset: 0.5 });
        expect(validateMesh(re, '+1', { expectClosed: true })).toEqual([]);
        for (const p of denseRing(reCap.outerLoop!, re)) expect(Math.abs(signedOffset(w, p) - 0.5)).toBeLessThan(1e-8);
        expect(openDirectedEdges(render(re).tris)).toBe(0);
    });
});

// ─── Planning, depth, picking ────────────────────────────────────────

describe('ADR-026 4c-7 — planning, the wall-depth probe, picking', () => {
    it('planOffset routes a disc on its wall to sub-region-bump, either sign', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, [0.3, 0.45], 1.5);
        for (const d of [1, -1]) {
            const plan = planOffset(w.mesh, disc, d);
            expect(plan).toMatchObject({ kind: 'sub-region-bump', hostFaceId: w.host.id, distance: d });
        }
    });

    it('subRegionOffset on a monogon cylinder bumps short of the focal distance (the far side is measured since 4c-9)', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, [0.3, 0.45], 1.5);
        const hole = disc.outerLoop!.twin!;
        const depth = measureSubRegionWallDepth(w.mesh, w.host, hole);
        // The host's own far side, a diameter away (less the chord sag).
        expect(Math.abs(depth.depth - 10)).toBeLessThan(2 * CHORD_5MM);
        const res = subRegionOffset(w.mesh, w.host, hole, -2);
        expect(res.path).toBe('bump');
        expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('the analytic probe measures S(c) → −N(c): a face inside the wall bounds the push (through-cut since 4c-8)', () => {
        const w = HOSTS[0].make();
        // u = 0.25: the disc center's normal is a coordinate axis, so an
        // axis-aligned cuboid face is square to the probe.
        const { disc } = imprint(w, [0.25, 0.45], 1.5);
        const s = w.host.surface as { railA: HalfEdge; railB: HalfEdge };
        const [a] = sampleHalfEdgeAtParameters(s.railA, [0.25]);
        const [b] = sampleHalfEdgeAtParameters(s.railB, [0.75]);
        const center = a.multiplyScalar(0.55).addScaledVector(b, 0.45);
        const inward = new Vector3(-center.x, -center.y, 0).normalize();
        expect(Math.max(Math.abs(inward.x), Math.abs(inward.y))).toBeCloseTo(1, 12);
        // A small cuboid whose near face is 2 in from the wall on the probe.
        const c = center.clone().addScaledVector(inward, 2.25);
        addCuboidShell(w.mesh, { min: c.clone().subScalar(0.25), max: c.clone().addScalar(0.25) });
        const probe = measureSubRegionWallDepth(w.mesh, w.host, disc.outerLoop!.twin!);
        expect(probe.depth).toBeCloseTo(2, 9);
        expect(probe.inwardNormal!.dot(inward)).toBeCloseTo(1, 9);
        expect(planOffset(w.mesh, disc, -1.9)).toMatchObject({ kind: 'sub-region-bump' });
        expect(planOffset(w.mesh, disc, -2)).toMatchObject({ kind: 'disc-through-cut', depth: probe.depth });
        // Outward is not bounded by the inner face …
        expect(planOffset(w.mesh, disc, 3)).toMatchObject({ kind: 'sub-region-bump' });
        // … but a face OUTSIDE the wall on the probe line bounds an outward
        // push: a bump cannot grow into it (reaches-far-wall).
        const o = center.clone().addScaledVector(inward, -2.25);
        addCuboidShell(w.mesh, { min: o.clone().subScalar(0.25), max: o.clone().addScalar(0.25) });
        expect(planOffset(w.mesh, disc, 1.9)).toMatchObject({ kind: 'sub-region-bump' });
        expect(planOffset(w.mesh, disc, 2)).toMatchObject({ kind: 'reject', code: 'reaches-far-wall' });
    });

    it('picking: a ray at the cap hits the cap on its offset surface; the wall picks; bounds contain both', () => {
        for (const d of [1, -1]) {
            const w = HOSTS[0].make();
            const { disc } = imprint(w, [0.3, 0.45], 1.5);
            const { cap, wall } = bump(w.mesh, disc, d);
            const ring = denseRing(cap.outerLoop!, w.mesh);
            const mid = ring.reduce((s, p) => s.add(p), new Vector3()).divideScalar(ring.length);
            const radial = new Vector3(mid.x, mid.y, 0).normalize();
            const target = radial.clone().multiplyScalar(5 + d).setZ(mid.z);
            const ray = new Ray(target.clone().addScaledVector(radial, 10), radial.clone().negate());
            const hit = new Vector3();
            expect(raycastFace(cap, w.mesh.getFaceVertices(cap), ray, hit)).toBe(true);
            // On the lifted strip: within its chord sag of the offset surface.
            expect(Math.abs(signedOffset(w, hit) - d)).toBeLessThan(CHORD_5MM * (1 + Math.abs(d) / 5));
            // The wall's strip picks (a ray along the rim tangent plane through a rung).
            const ws = wall.surface as { railA: HalfEdge; railB: HalfEdge };
            const [pa] = sampleHalfEdgeAtParameters(ws.railA, [0.25]);
            const [pb] = sampleHalfEdgeAtParameters(ws.railB, [0.75]);
            const rung = pa.clone().lerp(pb, 0.5);
            const toward = rung.clone().sub(mid).setZ(0).normalize();
            const wallRay = new Ray(rung.clone().addScaledVector(toward, 3), toward.clone().negate());
            expect(raycastFace(wall, w.mesh.getFaceVertices(wall), wallRay, hit)).toBe(true);
            // Bounds: every rendered point of the cap and wall is inside its sphere.
            const soup = render(w.mesh);
            for (const f of [cap, wall]) {
                const sph: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
                computeFaceBoundingSphere(f, w.mesh.getFaceVertices(f), sph);
                expect(Number.isFinite(sph.maxRsq)).toBe(true);
                for (const t of faceTriangles(soup, f)) {
                    for (const p of t) {
                        expect((p.x - sph.cx) ** 2 + (p.y - sph.cy) ** 2 + (p.z - sph.cz) ** 2).toBeLessThanOrEqual(sph.maxRsq);
                    }
                }
            }
        }
    });
});

// ─── The audited rail consumers ──────────────────────────────────────

describe('ADR-026 4c-7 — a trim used as a rail: the audited consumers', () => {
    // The axis-aligned cylinder is the case the rail-pairing xy heuristic
    // misreads: its rungs are horizontal, so both pairings measure the same
    // xy distance and the tie picks the wrong one. The rotated frame is the
    // plan-rotated control.
    for (const [hi, d] of [[0, 1.2], [0, -1.2], [3, 1.2], [3, -1.2]] as const) {
        it(`normalAt faces out of the solid and projectPointToRuledUV inverts the wall (${HOSTS[hi].make().name}, d = ${d})`, () => {
            const w = HOSTS[hi].make();
            const { disc } = imprint(w, [0.3, 0.5], 1.5);
            const { wall } = bump(w.mesh, disc, d);
            const ws = wall.surface as { railA: HalfEdge; railB: HalfEdge };
            const ring = denseRing(ws.railA, w.mesh);
            const center = ring.reduce((s, p) => s.add(p), new Vector3()).divideScalar(ring.length);
            for (const [u, v] of [[0.1, 0.5], [0.4, 0.25], [0.8, 0.75]]) {
                const [a] = sampleHalfEdgeAtParameters(ws.railA, [u]);
                const [b] = sampleHalfEdgeAtParameters(ws.railB, [1 - u]);
                const p = a.clone().lerp(b, v);
                // A boss wall faces away from the disc's center, a recess wall
                // toward it (into the recess's air).
                const n = normalAt(w.mesh, wall, u, v);
                const away = a.clone().sub(center);
                expect(Math.sign(n.dot(away))).toBe(Math.sign(d));
                // The rulings are normal segments: ⟂ to the host's normal field.
                expect(Math.abs(n.dot(b.clone().sub(a).normalize()))).toBeLessThan(1e-9);
                // The inverse recovers the wall point (it used to chord each
                // self-loop rail to its one vertex: every ruling the seam).
                const inv = projectPointToRuledUV(p, wall)!;
                expect(inv).not.toBeNull();
                expect(Math.sqrt(inv.distSq)).toBeLessThan(1e-6 * w.scale);
                expect(inv.u).toBeCloseTo(u, 4);
                expect(inv.v).toBeCloseTo(v, 4);
            }
        });
    }

    it('the lifted rim holds the render chord budget (its count grows by √(1 + |d|·κ))', () => {
        // The ring on the offset surface is stretched by up to 1 + |d|/R; at
        // the offset-0 count an outward rim at d = 2 sagged 1.29 × the budget.
        for (const d of [2, 4, -3]) {
            const w = HOSTS[0].make();
            const { disc } = imprint(w, [0.3, 0.45], 1.5);
            const edge = bump(w.mesh, disc, d).cap.outerLoop!;
            const coarse = tessellateHalfEdge(edge, OWN_SIZE_DEVIATION, w.mesh);
            let worst = 0;
            for (const p of tessellateHalfEdge(edge, 1e-7, w.mesh)) {
                let best = Infinity;
                for (let i = 0; i + 1 < coarse.length; i++) {
                    const a = coarse[i];
                    const ab = coarse[i + 1].clone().sub(a);
                    const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq()));
                    best = Math.min(best, a.clone().addScaledVector(ab, t).distanceTo(p));
                }
                worst = Math.max(worst, best);
            }
            expect(worst).toBeLessThanOrEqual(CHORD_5MM);
        }
    });

    it('FaceBounds: a wide disc lifted far out on a thin cylinder stays inside its bound (2r + 2|offset|)', () => {
        // R = 1, r = 2.5 (the disc spans 286° of the wall), d = 3: the cap's
        // far side is ~8.4 from its rim vertex, past the 4c-5 bound
        // 2r + |d| = 8. The conservative bound is 2r + 2|d| = 11.
        const w = cylinderWall('thin cylinder', 1, 8) as Parameters<typeof imprint>[0];
        const { disc } = imprint(w, [0.3, 0.5], 2.5);
        const { cap, wall } = bump(w.mesh, disc, 3);
        const soup = render(w.mesh);
        for (const f of [cap, wall]) {
            const sph: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
            computeFaceBoundingSphere(f, w.mesh.getFaceVertices(f), sph);
            let worst = 0;
            for (const t of faceTriangles(soup, f)) {
                for (const p of t) worst = Math.max(worst, (p.x - sph.cx) ** 2 + (p.y - sph.cy) ** 2 + (p.z - sph.cz) ** 2);
            }
            expect(worst).toBeGreaterThan(0);
            expect(worst).toBeLessThanOrEqual(sph.maxRsq);
        }
    });

    it('validator rule 7d: rails in either order name one band; equal offsets are reported', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, [0.3, 0.45], 1.5);
        const { wall } = bump(w.mesh, disc, 1);
        const s = wall.surface as { kind: 'ruled'; railA: HalfEdge; railB: HalfEdge };
        // Swapping the rails names the same ruled band (A(u) ↔ B(1 − u) is
        // symmetric): a hole's wall walks it that way round.
        wall.surface = { kind: 'ruled' as const, railA: s.railB, railB: s.railA };
        expect(validateMesh(w.mesh).some((e) => /7d\(d\)/.test(e))).toBe(false);
        wall.surface = s;
        rewriteEdgeCurve<DevelopedArcTrim>(s.railB, (top) => { top.offset = 0; });
        expect(validateMesh(w.mesh).some((e) => /7d\(b\)/.test(e))).toBe(true);
        rewriteEdgeCurve<DevelopedArcTrim>(s.railB, (top) => { top.offset = 1; });
        expect(validateMesh(w.mesh)).toEqual([]);
    });

    it('validator rule 15(i): a wall demoted to planar leaves a lifted ring nothing knows about', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, [0.3, 0.45], 1.5);
        const { wall } = bump(w.mesh, disc, 1);
        wall.surface = { kind: 'planar' };
        expect(validateMesh(w.mesh).some((e) => /15\(i\)/.test(e))).toBe(true);
    });

    it('refuses what it cannot bump: a taper; the mesh untouched', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, [0.3, 0.45], 2);
        const before = JSON.stringify(w.mesh.toJSON());
        let caught: unknown = null;
        try { w.mesh.extrudeFace(disc, 1, undefined, 0.5); } catch (e) { caught = e; }
        expect((caught as DevelopedTrimRejection).reason).toBe('bump-unsupported');
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
        // A disc carrying a nested decal is a ring: it rises with a wall
        // round the hole too (CircleRingOffset.test.ts).
        imprintDevelopedCircle(w.mesh, disc, [0.3, 0.45], 0.8);
        expect(planOffset(w.mesh, disc, 1)).not.toMatchObject({ kind: 'reject' });
    });

    it('deleting the rail host cascades the rims, the cap and the wall; nothing dangles', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, [0.3, 0.45], 1.5);
        const { cap, wall } = bump(w.mesh, disc, 1);
        w.mesh.deleteEntities(new Set([w.host.id]));
        expect(w.mesh.faces.has(cap.id)).toBe(false);
        for (const h of w.mesh.halfEdges.values()) {
            if (isSurfaceTrim(h.curve)) expect(w.mesh.faces.has(h.curve.hostFaceId)).toBe(true);
        }
        for (const f of w.mesh.faces.values()) {
            if (f.surface.kind === 'ruled') {
                expect(w.mesh.halfEdges.has(f.surface.railA.id)).toBe(true);
                expect(w.mesh.halfEdges.has(f.surface.railB.id)).toBe(true);
            }
        }
        void wall;
        expect(validateMesh(w.mesh).filter((e) => /dangling|host-patch|surface-trim|7d|not in mesh/.test(e))).toEqual([]);
    });
});

