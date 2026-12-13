/**
 * ADR-108 D7 — Offset of a circle drawn on a wall that does not unroll (a
 * `geodesic-circle` disc): the bump (raise / recess), the cap's re-offset
 * and the straight drill, through the developed disc's machinery
 * (`DevelopedDiscBump`, `DevelopedDiscThroughCut`) with the ring lifted
 * along the wall's own normals.
 *
 * Walls: the hyperbolic paraboloid `z = x·y`, a general twisted quad and a
 * band between tilted circles (a closed solid); for the drill also a box
 * whose top is a twisted quad. Each in three frames (axis-aligned; rotated
 * about a skew axis off the origin; building scale tilted off the origin).
 *
 * Truth never comes from the evaluator under test:
 *
 *  - a rim point's FOOT on the wall is found by Newton on the chart
 *    (`footOnWall`); the point is `|d|` from it along the chart's own
 *    front normal (central differences), and the foot is at DISCRETE
 *    geodesic distance `r` from the center (`discreteGeodesicDistance`);
 *  - the cap's area is a quadrature of the lifted chart `S + d·n̂`, its
 *    area element by central differences (`enclosedLiftedArea`), over the
 *    ring's `(u, v)`;
 *  - the focal distance of the hypar at its saddle is `1` (local): its
 *    principal curvatures there are `±1`, both sides.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { isGeodesicCircleTrim, isSurfaceTrim, type GeodesicCircleTrim } from './EdgeCurve';
import { DevelopedTrimRejection, developedArcImplOrNull, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { RAIL_ACCESS } from './DevelopedArcTrim';
import { geodesicCircleUVAt } from './GeodesicCircleTrim';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { raycastFace } from './RuledSurface';
import { sampleHalfEdgeAtParameters, tessellateHalfEdge } from './EdgeTessellation';
import { computeFaceSurfaceArea } from './FaceArea';
import { isGeodesicDiscFace } from './HostPatchCore';
import { planOffset } from './OffsetPlan';
import { carveDevelopedDiscThroughHost, subRegionOffset } from './SubRegionExtrude';
import { loadKernel } from '../kernelLoad';
import { StrictMeshHistory } from '../commands/MeshHistory.testutil';
import { SnapshotCommand } from '../commands/MeshCommands';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { assembleBrep } from '../bsp/AssembleBrep';
import {
    BOOLEAN_TIMEOUT,
    cuboidAround,
    expectClosedSolid,
    openEdges,
    quantKey,
    runDifference,
} from '../bsp/TessellationGateway.hostPatch.testutil';
import {
    FRAMES,
    chartNormal,
    chartPoint,
    discreteGeodesicDistance,
    enclosedLiftedArea,
    footOnWall,
    hyparSheet,
    place,
    tiltedBand,
    twistedQuad,
    twistedTopBox,
    type Frame,
    type GWall,
} from './GeodesicCircle.testutil';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';
import { flatFaceNormal } from './FaceRegion';
import { drillTunnel } from './DevelopedDiscThroughCut.testutil';
import { loadRailSweep } from '../scene/railSweepLoader';
import { rewriteEdgeCurve } from './EdgeCurveCopy';
import { rewriteCurveRecord } from './EdgeCurveCopy.testutil';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadKernel(); await loadRailSweep();
}, 30_000);

const RULES = { checkLoopMembership: true, checkFaceLiveness: true, checkCoplanarFold: true } as const;
const impl = () => developedArcImplOrNull()!;

/** A wall, the circle drawn on it, and the bump height (all local units). */
interface Case { make: (f: Frame) => GWall; r: number; d: number; solid: boolean }

const CASES: Case[] = [
    { make: hyparSheet, r: 0.8, d: 0.2, solid: false },
    { make: twistedQuad, r: 0.9, d: 0.25, solid: false },
    { make: (f) => tiltedBand(f), r: 1.5, d: 1, solid: true },
];

function imprint(w: GWall, r: number): { disc: Face; trim: GeodesicCircleTrim } {
    const res = imprintDevelopedCircle(w.mesh, w.host, w.center, r);
    if (!isGeodesicCircleTrim(res.trim)) throw new Error('not a geodesic circle');
    return { disc: res.disc, trim: res.trim };
}

function bump(mesh: HalfEdgeMesh, disc: Face, d: number): { cap: Face; wall: Face } {
    const out: { topFace?: Face } = {};
    mesh.extrudeFace(disc, d, out);
    const cap = out.topFace!;
    return { cap, wall: cap.outerLoop!.twin!.face! };
}

const counts = (m: HalfEdgeMesh) => {
    const c = computeEulerPoincareCounts(m);
    return { V: c.V, E: c.E, F: c.F, H: c.H };
};

/** `p` is `d` off the wall along its front normal: `{ off, along }` errors and the foot. */
function liftError(w: GWall, p: Vector3, d: number): { off: number; along: number; foot: [number, number] } {
    const f = footOnWall(w.host, p);
    if (!f) throw new Error('no foot');
    const q = p.clone().sub(f.point);
    return {
        off: Math.abs(q.length() - Math.abs(d)),
        along: Math.abs(q.dot(chartNormal(w.host, f.u, f.v)) - d),
        foot: [f.u, f.v],
    };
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

/** Directed edges with no reverse partner. */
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

/** Directed edges of `face`'s triangles whose reverse is in no triangle of the soup. */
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

/** The open boundary of a sheet's soup is its own outline: count only edges off the outline. */
function openOffOutline(s: Soup, w: GWall): number {
    const tri = s.tris;
    const seen = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (const [a, b] of [[tri[i], tri[i + 1]], [tri[i + 1], tri[i + 2]], [tri[i + 2], tri[i]]]) {
            const key = `${a}|${b}`, rev = `${b}|${a}`;
            if (seen.get(rev)) seen.set(rev, seen.get(rev)! - 1);
            else seen.set(key, (seen.get(key) ?? 0) + 1);
        }
    }
    let n = 0;
    for (const [key, c] of seen) {
        if (c === 0) continue;
        const [a, b] = key.split('|').map(Number);
        const mid = new Vector3(
            (s.pos[3 * a] + s.pos[3 * b]) / 2, (s.pos[3 * a + 1] + s.pos[3 * b + 1]) / 2, (s.pos[3 * a + 2] + s.pos[3 * b + 2]) / 2,
        );
        const f = footOnWall(w.host, mid);
        const onOutline = !!f && (Math.min(f.u, 1 - f.u, f.v, 1 - f.v) < 1e-4) && f.point.distanceTo(mid) < 1e-4 * w.scale;
        if (!onOutline) n += Math.abs(c);
    }
    return n;
}

// ─── The bump ────────────────────────────────────────────────────────

describe('ADR-108 D7 — Offset bump of a geodesic disc', () => {
    for (const f of FRAMES) {
        for (const c of CASES) {
            for (const sign of [1, -1] as const) {
                const d = sign * c.d * f.k;
                const r = c.r * f.k;
                const name = `${c.make(f).name}, ${sign > 0 ? 'out' : 'in'} (d = ${d})`;
                describe(name, () => {
                    it('ΔV = 1, ΔE = 2, ΔF = 1, ΔH = 0, genus kept; validator clean (7d, 15, 18); the descriptors', () => {
                        const w = c.make(f);
                        const { disc, trim } = imprint(w, r);
                        expect(planOffset(w.mesh, disc, d)).toMatchObject({ kind: 'sub-region-bump' });
                        const before = counts(w.mesh);
                        const g0 = computeEulerPoincareCounts(w.mesh).G;
                        const { cap, wall } = bump(w.mesh, disc, d);
                        expect(counts(w.mesh)).toEqual({ V: before.V + 1, E: before.E + 2, F: before.F + 1, H: before.H });
                        expect(computeEulerPoincareCounts(w.mesh).G).toBe(g0);
                        expect(validateMesh(w.mesh, undefined, RULES)).toEqual([]);
                        if (c.solid) expect(validateMesh(w.mesh, '+1', { ...RULES, expectClosed: true })).toEqual([]);
                        expect(cap.surface).toEqual({ kind: 'host-patch', hostFaceId: w.host.id, offset: d });
                        expect(isGeodesicDiscFace(cap)).toBe(true);
                        const s = wall.surface as { kind: string; railA: HalfEdge; railB: HalfEdge };
                        expect(s.kind).toBe('ruled');
                        expect(s.railA.curve).toBe(trim);
                        const top = s.railB.curve as GeodesicCircleTrim;
                        expect(isGeodesicCircleTrim(top)).toBe(true);
                        expect(top.offset).toBe(d);
                        expect(top.uvCurve).toEqual(trim.uvCurve);
                    });

                    it('the cap rim is S + d·n̂ to 1e-9 of the scale, its feet at geodesic distance r; the rulings are normal segments', () => {
                        const w = c.make(f);
                        const { disc, trim } = imprint(w, r);
                        const { cap, wall } = bump(w.mesh, disc, d);
                        const tol = 1e-9 * w.scale;
                        const ring = tessellateHalfEdge(cap.outerLoop!, OWN_SIZE_DEVIATION, w.mesh);
                        expect(ring.length).toBeGreaterThan(16);
                        for (const p of ring) {
                            const e = liftError(w, p, d);
                            expect(e.off).toBeLessThan(tol);
                            expect(e.along).toBeLessThan(tol);
                        }
                        // Four rim points: the foot is on the geodesic circle.
                        for (const t of [0, 0.25, 0.5, 0.75]) {
                            const [p] = impl().developedArcPoints(cap.outerLoop!.curve as GeodesicCircleTrim, w.host, [t]);
                            const { foot } = liftError(w, p, d);
                            const L = discreteGeodesicDistance(w.host, trim.uvCurve.center, foot);
                            expect(Math.abs(L - r) / r).toBeLessThan(1e-8);
                        }
                        // Rulings: A(u) and B(1 − u) are one ring point at offsets 0 and d.
                        const ws = wall.surface as { railA: HalfEdge; railB: HalfEdge };
                        const us = Array.from({ length: 17 }, (_, i) => i / 16);
                        const A = sampleHalfEdgeAtParameters(ws.railA, us);
                        const B = sampleHalfEdgeAtParameters(ws.railB, us.map((u) => 1 - u));
                        for (let i = 0; i < us.length; i++) {
                            const e = liftError(w, B[i], d);
                            expect(e.off + e.along).toBeLessThan(2 * tol);
                            const fa = footOnWall(w.host, A[i])!;
                            expect(fa.point.distanceTo(A[i])).toBeLessThan(tol);
                            expect(B[i].clone().sub(A[i]).sub(chartNormal(w.host, fa.u, fa.v).multiplyScalar(d)).length()).toBeLessThan(tol);
                        }
                    }, 120_000);

                    it('A: the cap\'s surface area is the independent quadrature of the lifted chart; the render soup closes and lies on it', () => {
                        const w = c.make(f);
                        const { disc, trim } = imprint(w, r);
                        const { cap, wall } = bump(w.mesh, disc, d);
                        const n = 256;
                        const uvs = geodesicCircleUVAt(trim, w.host, RAIL_ACCESS, Array.from({ length: n }, (_, i) => i / n));
                        const exact = enclosedLiftedArea(w.host, trim.uvCurve.center, uvs, d);
                        expect(Math.abs(computeFaceSurfaceArea(w.mesh, cap) - exact) / exact).toBeLessThan(1e-4);
                        // The soup: closed except along a sheet's own outline.
                        const soup = render(w.mesh);
                        if (c.solid) expect(openDirectedEdges(soup.tris)).toBe(0);
                        else expect(openOffOutline(soup, w)).toBe(0);
                        const capTris = faceTriangles(soup, cap);
                        const wallTris = faceTriangles(soup, wall);
                        expect(capTris.length).toBeGreaterThan(16);
                        expect(wallTris.length).toBeGreaterThan(16);
                        // The cap is emitted on the wall's grid, lifted: as close
                        // to the offset surface as the wall's own triangles are
                        // to the wall (the grid chords curved rails within the
                        // render deviation).
                        const centroid = (t: Vector3[]) => t[0].clone().add(t[1]).add(t[2]).divideScalar(3);
                        let wallOff = 0;
                        for (const t of faceTriangles(soup, w.host)) {
                            for (const p of t) wallOff = Math.max(wallOff, footOnWall(w.host, p)!.point.distanceTo(p));
                        }
                        const vertexBudget = 2 * Math.max(wallOff, CHORD_5MM);
                        for (const t of capTris) {
                            for (const p of t) {
                                const e = liftError(w, p, d);
                                expect(e.off + e.along).toBeLessThan(vertexBudget);
                            }
                        }
                        // Inside the triangles, and the soup's area (the hypar
                        // too, since its grid is cut by its twist).
                        let triOff = 0;
                        for (const t of faceTriangles(soup, w.host)) {
                            const m = centroid(t);
                            triOff = Math.max(triOff, footOnWall(w.host, m)!.point.distanceTo(m));
                        }
                        let capOff = 0;
                        for (const t of capTris) capOff = Math.max(capOff, liftError(w, centroid(t), d).along);
                        expect(capOff).toBeLessThan(2 * Math.max(triOff, CHORD_5MM));
                        const a = capTris.reduce((s, t) => s + triArea(t), 0);
                        expect(Math.abs(a - exact) / exact).toBeLessThan(1e-2);
                    }, 120_000);

                    it('save / load keeps the bump; undo / redo are byte-identical', () => {
                        const w = c.make(f);
                        const { disc } = imprint(w, r);
                        const restored = (json: string) => {
                            const m = new HalfEdgeMesh();
                            m.fromJSON(JSON.parse(json));
                            return JSON.stringify(m.toJSON());
                        };
                        const cm = new StrictMeshHistory();
                        const before = JSON.stringify(w.mesh.toJSON());
                        let capId = '';
                        cm.execute(new SnapshotCommand(w.mesh, () => { capId = bump(w.mesh, w.mesh.faces.get(disc.id)!, d).cap.id; }, 'bump'));
                        const after = JSON.stringify(w.mesh.toJSON());
                        cm.undo();
                        expect(JSON.stringify(w.mesh.toJSON())).toBe(restored(before));
                        cm.redo();
                        expect(JSON.stringify(w.mesh.toJSON())).toBe(restored(after));
                        const loaded = new HalfEdgeMesh();
                        loaded.fromJSON(JSON.parse(after));
                        expect(validateMesh(loaded, undefined, RULES)).toEqual([]);
                        const cap = loaded.faces.get(capId)!;
                        for (const p of tessellateHalfEdge(cap.outerLoop!, OWN_SIZE_DEVIATION, loaded)) {
                            const e = liftError(w, p, d);
                            expect(e.off + e.along).toBeLessThan(2e-9 * w.scale);
                        }
                    });
                });
            }
        }
    }
});

// ─── The focal guard, both sides ─────────────────────────────────────

describe('ADR-108 D7 — the focal guard on a wall that curves both ways', () => {
    for (const f of FRAMES) {
        it(`[hypar, ${f.name}] the saddle's principal curvatures are ±1: a push to 1 − ε passes either way, to 1 is refused, mesh untouched`, () => {
            for (const sign of [1, -1] as const) {
                const w = hyparSheet(f);
                const { disc } = imprint(w, 0.8 * f.k);
                const limits = impl().bump.dragLimits(w.mesh, disc)!;
                expect(Math.abs(limits.toFront - f.k) / f.k).toBeLessThan(1e-9);
                expect(Math.abs(limits.toBack - f.k) / f.k).toBeLessThan(1e-9);
                expect(planOffset(w.mesh, disc, sign * f.k * (1 - 1e-6))).toMatchObject({ kind: 'sub-region-bump' });
                const refused = planOffset(w.mesh, disc, sign * f.k);
                expect(refused).toMatchObject({ kind: 'reject', code: 'offset-past-focal' });
                const json = JSON.stringify(w.mesh.toJSON());
                let caught: unknown = null;
                try { w.mesh.extrudeFace(disc, sign * f.k * 1.01); } catch (e) { caught = e; }
                expect(caught).toBeInstanceOf(DevelopedTrimRejection);
                expect((caught as DevelopedTrimRejection).reason).toBe('offset-past-focal');
                expect(JSON.stringify(w.mesh.toJSON())).toBe(json);
                // Just short of it the bump is clean.
                bump(w.mesh, disc, sign * f.k * (1 - 1e-6));
                expect(validateMesh(w.mesh, undefined, RULES)).toEqual([]);
            }
        });
    }

    it('on the band (curving one way much more than the other) an inward push past the focal distance with the far side behind is a through-cut', () => {
        const w = tiltedBand(FRAMES[0]);
        const { disc } = imprint(w, 1.5);
        const limits = impl().bump.dragLimits(w.mesh, disc)!;
        expect(limits.toBack).toBeLessThan(5);
        expect(planOffset(w.mesh, disc, -limits.toBack * 1.001)).toMatchObject({ kind: 'disc-through-cut' });
    });
});

// ─── Stacks, re-offset, routing, picking ─────────────────────────────

describe('ADR-108 D7 — a geodesic cap raised again, pushed back; routing and picking', () => {
    for (const f of FRAMES) {
        it(`[hypar, ${f.name}] a cap raised again stacks a second wall (grow); pushed back it re-offsets in place`, () => {
            const w = hyparSheet(f);
            const { disc } = imprint(w, 0.8 * f.k);
            const { cap } = bump(w.mesh, disc, 0.2 * f.k);
            expect(planOffset(w.mesh, cap, 0.1 * f.k)).toMatchObject({ kind: 'grow' });
            const back = planOffset(w.mesh, cap, -0.1 * f.k);
            expect(back).toMatchObject({ kind: 'disc-reoffset' });
            impl().bump.reoffsetCap(w.mesh, cap, -0.1 * f.k);
            expect(cap.surface).toEqual({ kind: 'host-patch', hostFaceId: w.host.id, offset: 0.1 * f.k });
            expect(validateMesh(w.mesh, undefined, RULES)).toEqual([]);
            for (const p of tessellateHalfEdge(cap.outerLoop!, OWN_SIZE_DEVIATION, w.mesh)) {
                const e = liftError(w, p, 0.1 * f.k);
                expect(e.off + e.along).toBeLessThan(2e-9 * w.scale);
            }
            // Pushed back past its base: offset the other way (CapPastBase.test.ts).
            expect(planOffset(w.mesh, cap, -0.2 * f.k)).toMatchObject({ kind: 'disc-reoffset' });
            const { cap: cap2 } = bump(w.mesh, cap, 0.15 * f.k);
            expect(cap2.surface).toEqual({ kind: 'host-patch', hostFaceId: w.host.id, offset: 0.25 * f.k });
            expect(validateMesh(w.mesh, undefined, RULES)).toEqual([]);
        });

        it(`[hypar, ${f.name}] subRegionOffset bumps it; a ray at the cap hits the cap on its offset surface`, () => {
            const w = hyparSheet(f);
            imprint(w, 0.8 * f.k);
            const res = subRegionOffset(w.mesh, w.host, w.host.innerLoops[0], 0.3 * f.k);
            expect(res.path).toBe('bump');
            const cap = res.path === 'bump' ? res.translatedFace : null;
            expect(cap && isGeodesicDiscFace(cap)).toBe(true);
            const down = new Vector3(0, 0, -1).applyQuaternion(f.rot);
            const ray = new Ray(place(f, new Vector3(0.2, -0.1, 6)), down);
            const out = new Vector3();
            expect(raycastFace(cap!, w.mesh.getFaceVertices(cap!), ray, out)).toBe(true);
            const e = liftError(w, out, 0.3 * f.k);
            expect(e.along).toBeLessThan(1e-6 * w.scale);
        });
    }
});

// ─── The BSP gateway ─────────────────────────────────────────────────

describe('ADR-108 D7 — the BSP gateway on a band carrying a raised or recessed geodesic circle', () => {
    for (const f of FRAMES) {
        for (const sign of [1, -1] as const) {
            it(`[band, ${f.name}, ${sign > 0 ? 'out' : 'in'}] the soup is watertight and assembles to a closed solid; the cap is on its offset surface`, () => {
                const w = tiltedBand(f);
                const d = sign * f.k;
                const { disc } = imprint(w, 1.5 * f.k);
                const { cap } = bump(w.mesh, disc, d);
                const polys = tessellateMeshForBsp(w.mesh, 'A');
                expect(openEdges(polys, quantKey(w.scale))).toBe(0);
                expectClosedSolid(assembleBrep(polys), 0);
                const capPolys = polys.filter((p) => p.sourceFace?.faceId === cap.id);
                expect(capPolys.length).toBeGreaterThan(16);
                let worst = 0;
                for (const p of capPolys) for (const v of p.vertices) worst = Math.max(worst, liftError(w, v, d).along);
                expect(worst).toBeLessThan(1e-9 * w.scale);
            }, BOOLEAN_TIMEOUT);
        }
    }

    for (const f of FRAMES.slice(0, 2)) {
        it(`[band, ${f.name}] a cuboid cut clear of the bump differences to a clean closed solid`, () => {
            const w = tiltedBand(f);
            const { disc } = imprint(w, 1.5 * f.k);
            bump(w.mesh, disc, 0.8 * f.k);
            const cutter = cuboidAround(chartPoint(w.host, w.center[0] + 0.5, 0.5), 0.1 * w.scale);
            const result = runDifference(w.mesh, cutter);
            expect(result.ok).toBe(true);
            if (result.ok) expectClosedSolid(result.mesh, 0);
        }, BOOLEAN_TIMEOUT);
    }
});

// ─── Validator rules 7d, 15(i), 18 ───────────────────────────────────

describe('ADR-108 D7 — validator rules on a geodesic bump', () => {
    function raised(): { w: GWall; cap: Face; wall: Face } {
        const w = hyparSheet(FRAMES[1]);
        const { disc } = imprint(w, 0.8);
        const { cap, wall } = bump(w.mesh, disc, 0.2);
        expect(validateMesh(w.mesh, undefined, RULES)).toEqual([]);
        return { w, cap, wall };
    }

    it('7d: a top rim that is not the same ring is reported', () => {
        const { w, wall } = raised();
        const s = wall.surface as { railB: HalfEdge };
        rewriteEdgeCurve<GeodesicCircleTrim>(s.railB, (top) => { top.uvCurve = { ...top.uvCurve, radius: top.uvCurve.radius * 0.9 }; });
        expect(validateMesh(w.mesh).some((e) => /7d\(a\)/.test(e))).toBe(true);
    });

    it('7d: a wall whose rails are a developed arc and a geodesic circle is reported', () => {
        const { w, wall } = raised();
        const s = wall.surface as { railB: HalfEdge };
        rewriteEdgeCurve<GeodesicCircleTrim>(s.railB, (top) => { (top as unknown as { uvCurve: { type: string } }).uvCurve = { ...top.uvCurve, type: 'developed-arc' }; });
        expect(validateMesh(w.mesh).some((e) => /7d\(a\)/.test(e))).toBe(true);
    });

    it('15(i): the wall demoted to planar leaves a lifted ring nothing knows about', () => {
        const { w, wall } = raised();
        wall.surface = { kind: 'planar' };
        expect(validateMesh(w.mesh).some((e) => /15\(i\)/.test(e))).toBe(true);
    });

    it('15(i): a lifted ring on an imprinted decal (no bump) is reported', () => {
        const w = hyparSheet(FRAMES[0]);
        const { trim } = imprint(w, 0.8);
        rewriteCurveRecord(w.mesh, trim, (t) => { t.offset = 0.1; });
        expect(validateMesh(w.mesh).some((e) => /15\(i\)/.test(e))).toBe(true);
    });

    it('18: a cap whose offset is not its rim\'s is reported', () => {
        const { w, cap } = raised();
        cap.surface = { kind: 'host-patch', hostFaceId: (cap.surface as { hostFaceId: string }).hostFaceId, offset: 0.3 };
        expect(validateMesh(w.mesh).some((e) => /trim offset .* != patch offset/.test(e))).toBe(true);
    });
});

// ─── The drill ───────────────────────────────────────────────────────

describe('ADR-108 D7 — the straight drill through a geodesic disc', () => {
    const SOLIDS: Array<{ make: (f: Frame) => GWall; r: number }> = [
        { make: (f) => tiltedBand(f), r: 1.5 },
        { make: twistedTopBox, r: 0.8 },
    ];
    for (const f of FRAMES) {
        for (const s of SOLIDS) {
            it(`[${s.make(f).name}] planOffset → disc-through-cut; clean, C kept, G + 1; the tunnel curved, on the straight tunnel over the ring`, () => {
                const w = s.make(f);
                const { disc } = imprint(w, s.r * f.k);
                const before = computeEulerPoincareCounts(w.mesh);
                const threshold = impl().bump.throughThreshold(w.mesh, disc);
                expect(threshold).not.toBeNull();
                expect(planOffset(w.mesh, disc, -threshold! * 0.99)).toMatchObject({ kind: 'sub-region-bump' });
                expect(planOffset(w.mesh, disc, -threshold!)).toMatchObject({ kind: 'disc-through-cut' });
                const frame = impl().throughCut.drillFrame(w.mesh, disc)!;
                expect(frame.baseTrim.uvCurve.type).toBe('geodesic-circle');
                const res = carveDevelopedDiscThroughHost(w.mesh, disc);
                expect(res.carved).toBe(true);
                expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
                const after = computeEulerPoincareCounts(w.mesh);
                expect(after.C).toBe(before.C);
                expect(after.G).toBe(before.G + 1);
                // The descriptor is lost at the Boolean (no host-patch, no
                // surface trim), but the tunnel is not faceted: the cutter is
                // the ring's smooth outline (2026-11-28), so every vertex the
                // drill leaves inside the ring's reach is on the straight
                // tunnel over the ring, and the tunnel has curved faces.
                for (const h of w.mesh.halfEdges.values()) expect(isSurfaceTrim(h.curve)).toBe(false);
                for (const face of w.mesh.faces.values()) expect(face.surface.kind).not.toBe('host-patch');
                const a = frame.front.clone().negate();
                const r = s.r * f.k;
                const tunnelOf = drillTunnel((ts) => impl().developedArcPoints(frame.baseTrim, frame.disc.host, ts), frame.center, a, r);
                const lineTol = 4e-7 * Math.max(w.scale, frame.center.length() + w.scale);
                const tol = 2e-6 * r + tunnelOf.sag + lineTol;
                const tunnel = [...w.mesh.faces.values()].filter((x) =>
                    w.mesh.getFaceVertices(x, 'outer').every((v) => tunnelOf.distance(v.position) < tol));
                expect(tunnel.length).toBeGreaterThan(0);
                for (const x of tunnel) expect(flatFaceNormal(w.mesh, x)).toBeNull();
            }, 60_000);
        }
    }

    it('a circle the wall turns more than 80° across is refused (the graph condition), mesh untouched', () => {
        const w = tiltedBand(FRAMES[0], 1.5, 16, 15);
        const { disc } = imprint(w, 2.4);
        const plan = planOffset(w.mesh, disc, -50);
        expect(plan).toMatchObject({ kind: 'reject', code: 'decal-too-wide-for-straight-cut' });
    });

    it('a raised geodesic circle is drilled as the circle on its wall; a sheet has nothing to come out of (the focal guard refuses instead)', () => {
        const w = tiltedBand(FRAMES[0]);
        const { disc } = imprint(w, 1.5);
        const { cap } = bump(w.mesh, disc, 0.5);
        const flat = tiltedBand(FRAMES[0]);
        const { disc: fd } = imprint(flat, 1.5);
        expect(carveDevelopedDiscThroughHost(w.mesh, cap).carved).toBe(true);
        expect(carveDevelopedDiscThroughHost(flat.mesh, fd).carved).toBe(true);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(counts(w.mesh)).toEqual(counts(flat.mesh));
        const sheet = hyparSheet(FRAMES[0]);
        const { disc: d2 } = imprint(sheet, 0.8);
        expect(impl().bump.throughThreshold(sheet.mesh, d2)).toBeNull();
        expect(planOffset(sheet.mesh, d2, -3)).toMatchObject({ kind: 'reject', code: 'offset-past-focal' });
    }, 60_000); // two drills through the kernel's Boolean

    it('healing a geodesic disc is the exact inverse of the imprint', () => {
        const w = twistedTopBox(FRAMES[1]);
        const before = new HalfEdgeMesh();
        before.fromJSON(w.mesh.toJSON());
        const { disc } = imprint(w, 0.8);
        impl().throughCut.heal(w.mesh, disc);
        expect(counts(w.mesh)).toEqual(counts(before));
        expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(w.host.innerLoops).toHaveLength(0);
    });
});
