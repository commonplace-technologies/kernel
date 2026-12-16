/**
 * ADR-108 K2 — the face model cache (`FaceModelCache.ts`).
 *
 * Two contracts:
 *
 *  1. **A hit is the fresh read, bit for bit.** For every surface kind and
 *     frame, the answer `intersectCurveFace` gives from a cached model is
 *     `toEqual` (`Object.is` on every number) to the answer with the cache
 *     off — the cached model also keeps its subdivision tree and the points
 *     its loop pieces have read, and neither may change a bit.
 *  2. **Nothing stale.** After each kind of edit — a vertex moved, a rail's
 *     control point moved, a curve edited, a surface's control net or
 *     directrix edited, a hole added or removed, undo, redo, save / load,
 *     Move / Rotate / Scale (`CarryTransform`), Offset, a `host-patch`'s
 *     host edited, the lazy evaluator loading — the next pick is the exact
 *     answer for the EDITED face: its `(u, v)` read through an independent
 *     evaluator of the edited surface is its point, and the point is on the
 *     ray. Each edit moves the answer, so a stale model fails the check.
 *     Most edits are made in place (the same `Vector3`, the same curve
 *     object, the same `innerLoops` array): a key of ids or object
 *     identities would not see them.
 *
 * Ground truth is never the solver: rail faces through
 * `sampleHalfEdgeAtParameters` (`surfaceAt`), the grid kinds through their
 * own production evaluators, cylinders through the implicit equation.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Matrix4, Ray, Vector3 } from './linear';

const gate = vi.hoisted(() => ({ loaded: true }));
vi.mock('../half-edge/DevelopedArcCore', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../half-edge/DevelopedArcCore')>();
    return { ...mod, developedArcImplOrNull: () => (gate.loaded ? mod.developedArcImplOrNull() : null) };
});

import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { selfLoopArcForward } from '../half-edge/EdgeTessellation';
import type { ArcCurve, BezierCurve } from '../half-edge/EdgeCurve';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { carryGeometryWithVertices } from '../half-edge/CarryTransform';
import { raycastFace } from '../half-edge/RuledSurface';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { pointOnArc } from './ArcMath';
import { pointOnTangentDevelopable } from './TangentDevelopableMath';
import { pointOnRationalBezierBicubic } from './RationalBezierSurfaceMath';
import { railPairPoint, type RailPairValue } from './RailPairSurface';
import {
    intersectCurveFace, type CurveFaceIntersection, type CurveFacePierce,
} from './CurveSurfaceIntersection';
import {
    FACE_MODEL_CACHE_STATS, NODE_MEMO_DEPTH, faceModelKey, memoizeSurfaceNodes, setFaceModelCacheEnabled,
} from './FaceModelCache';
import { sampledSurface } from './CurveSurfaceSolve';
import {
    FRAMES, SURFACES, bicubicPatch, cylinder, developableBezier, handFace, handRing, hostPatch, liftedHostPatch, nurbs,
    nurbsPoint, planarDisc, tangentDevelopable, trimmedRail, twistedQuad, type Fixture, type Frame,
} from './CurveSurfaceIntersection.testutil';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { rewriteFaceSurface } from '../half-edge/EdgeCurveCopy';

beforeAll(async () => { await loadHostPatchImpl(); });
afterEach(() => { gate.loaded = true; setFaceModelCacheEnabled(true); });

// ─── Helpers ─────────────────────────────────────────────────────────

interface R { origin: Vector3; direction: Vector3 }

/** A ray into the face's material through its target point, from outside (as the pick-cost test aims). */
function rayAt(fx: Fixture, lateral = new Vector3()): R {
    const { p, n } = fx.target;
    const dir = n.clone().negate().add(new Vector3(0.13, -0.07, 0.05)).normalize();
    const q = p.clone().add(lateral);
    return { origin: q.addScaledVector(dir, -3 * fx.scale), direction: dir };
}

function solve(face: Face, r: R, faces?: ReadonlyMap<string, Face>): CurveFaceIntersection {
    return intersectCurveFace({ type: 'ray', origin: r.origin.clone(), direction: r.direction.clone() }, face, { faces });
}

function fresh(face: Face, r: R, faces?: ReadonlyMap<string, Face>): CurveFaceIntersection {
    setFaceModelCacheEnabled(false);
    try { return solve(face, r, faces); } finally { setFaceModelCacheEnabled(true); }
}

/** The answer from the cache (asserting it WAS a hit) equals the fresh read. */
function expectHitIsFresh(face: Face, r: R, faces?: ReadonlyMap<string, Face>): CurveFaceIntersection {
    solve(face, r, faces);
    const h0 = FACE_MODEL_CACHE_STATS.hits;
    const cached = solve(face, r, faces);
    expect(FACE_MODEL_CACHE_STATS.hits).toBe(h0 + 1);
    expect(cached).toEqual(fresh(face, r, faces));
    return cached;
}

function firstInside(res: CurveFaceIntersection): CurveFacePierce {
    if (res.kind !== 'intersection') throw new Error(`refused: ${res.message}`);
    const p = res.points.find((x) => x.inside);
    if (!p) throw new Error('no pierce inside the face');
    return p;
}

/** The pick is exact on the CURRENT surface: on the ray, and `at(u, v)` is its point. */
function expectExact(res: CurveFaceIntersection, r: R, at: (u: number, v: number) => Vector3, scale: number): CurveFacePierce {
    const p = firstInside(res);
    const d = r.direction.clone().normalize();
    const off = p.point.clone().sub(r.origin);
    expect(off.clone().addScaledVector(d, -off.dot(d)).length()).toBeLessThanOrEqual(1e-9 * scale);
    expect(at(p.u, p.v).distanceTo(p.point)).toBeLessThanOrEqual(1e-7 * scale);
    return p;
}

/** The pick is on the cylinder of radius `R` about `axis` through `c`. */
function expectOnCylinder(p: CurveFacePierce, c: Vector3, axis: Vector3, R: number, scale: number): void {
    const q = p.point.clone().sub(c);
    const rho = q.addScaledVector(axis, -q.dot(axis)).length();
    expect(Math.abs(rho - R)).toBeLessThanOrEqual(1e-7 * scale);
}

/** A key's misses and hits so far, for asserting the edit was seen. */
function builds(): number { return FACE_MODEL_CACHE_STATS.builds; }

// ─── 1. A hit is the fresh read ──────────────────────────────────────

describe('a cached model answers bit for bit what a fresh read answers', () => {
    for (const f of FRAMES) {
        for (const s of SURFACES) {
            it(`[${f.name}] ${s.name}`, () => {
                const fx = s.make(f);
                const side = fx.target.n.clone().cross(new Vector3(0.3, 0.5, 0.8)).normalize().multiplyScalar(0.07 * fx.scale);
                for (const r of [rayAt(fx), rayAt(fx, side), rayAt(fx, side.clone().negate()), rayAt(fx, side.clone().multiplyScalar(4))]) {
                    expectHitIsFresh(fx.face, r, fx.mesh.faces);
                }
            });
        }
    }
});

/** A twisted quad with a hole whose four edges are Béziers bulging out of it in `(u, v)`. */
function bulgingHole(f: Frame): { face: Face; mesh: HalfEdgeMesh; S: (u: number, v: number) => Vector3; scale: number } {
    const tq = twistedQuad(f);
    const S = (u: number, v: number) => surfaceAt(tq.face, u, v);
    const mesh = new HalfEdgeMesh();
    const corners = tq.mesh.getFaceVertices(tq.face).map((v) => v.position.clone());
    const face = handFace(mesh, corners, (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }));
    const uv: Array<[number, number]> = [[0.3, 0.35], [0.3, 0.65], [0.6, 0.65], [0.6, 0.35]];
    const bulge = (a: [number, number], b: [number, number]): BezierCurve => {
        const out: [number, number] = [-(b[1] - a[1]) * 0.5, (b[0] - a[0]) * 0.5];
        const c = (t: number) => S(a[0] + t * (b[0] - a[0]) + out[0], a[1] + t * (b[1] - a[1]) + out[1]);
        return { type: 'bezier-cubic', controls: [S(...a), c(1 / 3), c(2 / 3), S(...b)] };
    };
    const ring = handRing(mesh, uv.map((q) => S(...q)), uv.map((q, i) => bulge(q, uv[(i + 1) % uv.length])));
    mesh.punchHole(face, ring[0]);
    return { face, mesh, S, scale: tq.scale };
}

/** Rays along the surface normal through `S(u, v)` over a grid across the hole's bottom edge, shifted by `du`. */
function raysAcross(S: (u: number, v: number) => Vector3, scale: number, du = 0): R[] {
    const h = 1e-6;
    const out: R[] = [];
    for (let i = 0; i <= 16; i++) for (let j = 0; j <= 8; j++) {
        const u = 0.28 + du + (0.34 * i) / 16, v = 0.2 + (0.2 * j) / 8;
        const p = S(u, v);
        const n = S(u + h, v).sub(S(u - h, v)).cross(S(u, v + h).sub(S(u, v - h))).normalize();
        out.push({ origin: p.clone().addScaledVector(n, 3 * scale), direction: n.clone().negate() });
    }
    return out;
}

describe('a hole bounded by curved edges the reader samples: the kept points are the points', () => {
    // Bézier edges on a twisted quad are read as functions of their own
    // parameter (each point projected onto the surface). Rays across the
    // hole's bulging edge put the containment test right at that edge, so
    // a kept point that is not the evaluated one changes an answer.
    for (const f of FRAMES) {
        it(`[${f.name}] a grid of rays across the bulging edge`, () => {
            const { face, S, scale } = bulgingHole(f);
            const inside: boolean[] = [];
            for (const r of raysAcross(S, scale)) {
                const res = expectHitIsFresh(face, r);
                if (res.kind === 'intersection' && res.points.length > 0) inside.push(res.points[0].inside);
            }
            // The rays do cross the edge.
            expect(inside.includes(true) && inside.includes(false)).toBe(true);
        });
    }
});

// ─── 2. Nothing stale ────────────────────────────────────────────────

/** Pick, edit, pick again: the second pick moved, and is exact on the edited surface. */
function editAndPick(
    fx: Fixture, edit: () => void, at: () => (u: number, v: number) => Vector3,
    facesOrNone: ReadonlyMap<string, Face> | null = fx.mesh.faces,
): { before: CurveFacePierce; after: CurveFacePierce } {
    const r = rayAt(fx);
    const faces = facesOrNone ?? undefined;
    const before = expectExact(solve(fx.face, r, faces), r, at(), fx.scale);
    solve(fx.face, r, faces); // a hit
    const b0 = builds();
    edit();
    const res = solve(fx.face, r, faces);
    expect(builds()).toBe(b0 + 1);
    const after = expectExact(res, r, at(), fx.scale);
    expect(after.point.distanceTo(before.point)).toBeGreaterThan(1e-4 * fx.scale);
    expectHitIsFresh(fx.face, r, faces);
    return { before, after };
}

describe('nothing stale: every edit is seen by the next pick', () => {
    for (const f of FRAMES) {
        describe(`[${f.name}]`, () => {
            it('a vertex moved in place (twisted quad corner)', () => {
                const fx = twistedQuad(f);
                const v = fx.mesh.getFaceVertices(fx.face)[1];
                editAndPick(fx, () => { v.position.addScaledVector(fx.target.n, 0.4 * f.k); }, () => (u, w) => surfaceAt(fx.face, u, w));
            });

            it('a rail\'s control point moved in place (developable Bézier)', () => {
                const fx = developableBezier(f);
                const rail = fx.face.surface.kind === 'developable-bezier' ? fx.face.surface.railA : null;
                const curve = rail!.curve as BezierCurve;
                editAndPick(fx, () => { curve.controls[1].addScaledVector(fx.target.n, 0.6 * f.k); }, () => (u, w) => surfaceAt(fx.face, u, w));
            });

            it('a control net point moved in place (rational bicubic patch)', () => {
                const fx = bicubicPatch(f);
                const s = fx.face.surface;
                if (s.kind !== 'rational-bezier-bicubic-patch') throw new Error('kind');
                const at = () => (u: number, v: number) => pointOnRationalBezierBicubic(
                    { type: 'rational-bezier-bicubic', controls: (fx.face.surface as typeof s).controls, weights: (fx.face.surface as typeof s).weights },
                    Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v)),
                );
                editAndPick(fx, () => { rewriteFaceSurface<typeof s>(fx.face, (x) => { (x.controls[5] as Vector3).addScaledVector(fx.target.n, 0.5 * f.k); }); }, at);
            });

            it('a weight changed in place (rational bicubic patch)', () => {
                const fx = bicubicPatch(f);
                const s = fx.face.surface;
                if (s.kind !== 'rational-bezier-bicubic-patch') throw new Error('kind');
                const at = () => (u: number, v: number) => pointOnRationalBezierBicubic(
                    { type: 'rational-bezier-bicubic', controls: (fx.face.surface as typeof s).controls, weights: (fx.face.surface as typeof s).weights },
                    Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v)),
                );
                editAndPick(fx, () => { rewriteFaceSurface<typeof s>(fx.face, (x) => { (x.weights as number[])[5] *= 3; (x.weights as number[])[6] *= 3; }); }, at);
            });

            it('a NURBS control point moved (its patch cache cleared, as an editor must)', () => {
                const fx = nurbs(f);
                const s = fx.face.surface;
                if (s.kind !== 'nurbs-surface-bicubic') throw new Error('kind');
                editAndPick(fx, () => {
                    rewriteFaceSurface<typeof s>(fx.face, (x) => {
                        for (const c of x.surface.controls.slice(4, 16)) (c as Vector3).addScaledVector(fx.target.n, 0.5 * f.k);
                        delete x.cachedPatches;
                    });
                }, () => (u, v) => nurbsPoint((fx.face.surface as typeof s).surface, u, v));
            });

            it('a tangent developable\'s directrix moved in place', () => {
                const fx = tangentDevelopable(f);
                const s = fx.face.surface;
                if (s.kind !== 'tangent-developable') throw new Error('kind');
                editAndPick(fx, () => { rewriteFaceSurface<typeof s>(fx.face, (x) => { (x.directrix as BezierCurve).controls[2].addScaledVector(fx.target.n, 0.3 * f.k); }); },
                    () => {
                        const m = { type: 'tangent-developable' as const, directrix: (fx.face.surface as typeof s).directrix as BezierCurve, sRange: s.rulingRange };
                        return (t, sv) => pointOnTangentDevelopable(m, Math.min(1, Math.max(0, t)), sv);
                    });
            });

            it('a curve edited in place: a cylinder wall\'s rail arcs given a new radius', () => {
                const fx = cylinder(f);
                const s = fx.face.surface;
                if (s.kind !== 'ruled') throw new Error('kind');
                const arcs = [s.railA.curve as ArcCurve, s.railB.curve as ArcCurve];
                const R2 = 2.6 * f.k;
                const { after } = editAndPick(fx, () => {
                    for (const [i, rail] of [s.railA, s.railB].entries()) {
                        arcs[i] = { ...arcs[i], radius: R2 };
                        setEdgeCurve(rail, arcs[i]);
                        rail.vertex.position.copy(pointOnArc(arcs[i], 0));
                    }
                }, () => (u, v) => surfaceAt(fx.face, u, v));
                expectOnCylinder(after, arcs[0].center, arcs[0].normal.clone().normalize(), R2, fx.scale);
            });

            it('a trimmed-rail face\'s rails edited by value', () => {
                const fx = trimmedRail(f);
                const s = fx.face.surface;
                if (s.kind !== 'trimmed-rail') throw new Error('kind');
                const rails: RailPairValue = s.rails;
                // Shear the far rail along the axis: the band is a slanted
                // cylinder, and its loops (on the rulings u = const) still
                // read in (u, v).
                const B = rails.railB as ArcCurve;
                editAndPick(fx, () => { B.center.addScaledVector(fx.target.n, -0.8 * f.k); },
                    () => (u, v) => railPairPoint(rails, u, v));
            });

            it('a hole added (a decal imprinted on a cylinder wall), then a stale model would hit the wall', () => {
                const fx = cylinder(f);
                const r = rayAt(fx);
                const near = firstInside(solve(fx.face, r));
                solve(fx.face, r);
                imprintDevelopedCircle(fx.mesh, fx.face, [near.u, near.v], 0.5 * f.k);
                const res = solve(fx.face, r);
                const far = expectExact(res, r, (u, v) => surfaceAt(fx.face, u, v), fx.scale);
                expect(far.point.distanceTo(near.point)).toBeGreaterThan(fx.scale / 2);
                expect(res.kind === 'intersection' && res.points[0].inside).toBe(false);
                expectHitIsFresh(fx.face, r);
            });

            it('a hole removed in place (the same innerLoops array, emptied)', () => {
                const mesh = new HalfEdgeMesh();
                const tq = twistedQuad(f);
                // The same twisted quad, built again with a hole round the target.
                const S = (u: number, v: number) => surfaceAt(tq.face, u, v);
                const corners = tq.mesh.getFaceVertices(tq.face).map((v) => v.position.clone());
                const face = handFace(mesh, corners, (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }), {
                    holes: [[S(0.25, 0.5), S(0.45, 0.5), S(0.45, 0.7), S(0.25, 0.7)]],
                });
                const fx: Fixture = { ...tq, mesh, face };
                const r = rayAt(fx);
                const through = solve(face, r);
                expect(through.kind === 'intersection' && through.points.every((p) => !p.inside)).toBe(true);
                solve(face, r);
                expect(face.innerLoops.length).toBe(1);
                face.innerLoops.splice(0);
                const p = expectExact(solve(face, r), r, (u, v) => surfaceAt(face, u, v), fx.scale);
                expect(p.point.distanceTo(tq.target.p)).toBeLessThanOrEqual(1e-7 * fx.scale);
                expectHitIsFresh(face, r);
            });

            it('undo and redo (SnapshotCommand) of a vertex move', () => {
                const fx = twistedQuad(f);
                const id = fx.face.id;
                const faceNow = () => fx.mesh.faces.get(id)!;
                const r = rayAt(fx);
                const at = () => (u: number, v: number) => surfaceAt(faceNow(), u, v);
                const p0 = expectExact(solve(faceNow(), r), r, at(), fx.scale);
                solve(faceNow(), r);
                const cm = new MeshHistory();
                const vid = fx.mesh.getFaceVertices(fx.face)[2].id;
                cm.execute(new SnapshotCommand(fx.mesh, () => {
                    fx.mesh.vertices.get(vid)!.position.addScaledVector(fx.target.n, -0.5 * f.k);
                }, 'move'));
                const p1 = expectExact(solve(faceNow(), r), r, at(), fx.scale);
                expect(p1.point.distanceTo(p0.point)).toBeGreaterThan(1e-4 * fx.scale);
                solve(faceNow(), r);
                cm.undo();
                expect(firstInside(solve(faceNow(), r))).toEqual(p0);
                solve(faceNow(), r);
                cm.redo();
                expect(firstInside(solve(faceNow(), r))).toEqual(p1);
                expectHitIsFresh(faceNow(), r);
            });

            it('save / load: into a new mesh, and back over an edited one', () => {
                const fx = developableBezier(f);
                const r = rayAt(fx);
                const json = fx.mesh.toJSON();
                const p0 = firstInside(solve(fx.face, r));
                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(json);
                expect(firstInside(solve(loaded.faces.get(fx.face.id)!, r))).toEqual(p0);
                // Edit, pick, load the saved state back into the same mesh.
                const rail = fx.face.surface.kind === 'developable-bezier' ? fx.face.surface.railA : null;
                (rail!.curve as BezierCurve).controls[2].addScaledVector(fx.target.n, 0.5 * f.k);
                const p1 = firstInside(solve(fx.face, r));
                expect(p1.point.distanceTo(p0.point)).toBeGreaterThan(1e-4 * fx.scale);
                fx.mesh.fromJSON(json);
                expect(firstInside(solve(fx.mesh.faces.get(fx.face.id)!, r))).toEqual(p0);
            });

            it('Move / Rotate / Scale (CarryTransform, in place)', () => {
                const fx = cylinder(f);
                const r = rayAt(fx);
                const p0 = firstInside(solve(fx.face, r));
                solve(fx.face, r);
                const M = new Matrix4().makeRotationAxis(new Vector3(1, -2, 0.5).normalize(), 0.7)
                    .premultiply(new Matrix4().makeScale(1.3, 1.3, 1.3))
                    .premultiply(new Matrix4().makeTranslation(3 * f.k, -1 * f.k, 2 * f.k));
                const ids = new Set(fx.mesh.vertices.keys());
                for (const v of fx.mesh.vertices.values()) v.position.applyMatrix4(M);
                carryGeometryWithVertices(fx.mesh, ids, M);
                const moved: R = { origin: r.origin.clone().applyMatrix4(M), direction: r.direction.clone().transformDirection(M) };
                const b0 = builds();
                const p = expectExact(solve(fx.face, moved), moved, (u, v) => surfaceAt(fx.face, u, v), fx.scale);
                expect(builds()).toBe(b0 + 1);
                expect(p.point.distanceTo(p0.point.clone().applyMatrix4(M))).toBeLessThanOrEqual(1e-7 * fx.scale);
                expectHitIsFresh(fx.face, moved);
            });

            for (const how of ['with the mesh\'s faces', 'through the trims\' host cache (as the pick reads it)'] as const) it(`a host-patch follows its host, ${how}: the wall's rails given a new radius`, () => {
                const fx = hostPatch(f);
                const faces = how === 'with the mesh\'s faces' ? fx.mesh.faces : null;
                const s = fx.wall.surface;
                if (s.kind !== 'ruled') throw new Error('kind');
                const arcs = [s.railA.curve as ArcCurve, s.railB.curve as ArcCurve];
                const R2 = 2.3 * f.k;
                const { after } = editAndPick(fx, () => {
                    for (const [i, rail] of [s.railA, s.railB].entries()) {
                        arcs[i] = { ...arcs[i], radius: R2 };
                        setEdgeCurve(rail, arcs[i]);
                        rail.vertex.position.copy(pointOnArc(arcs[i], 0));
                    }
                }, () => (u, v) => surfaceAt(fx.wall, u, v), faces);
                expectOnCylinder(after, arcs[0].center, arcs[0].normal.clone().normalize(), R2, fx.scale);
            });

            it('the lazy evaluator loading: a decal unreadable before, a hole after', () => {
                const fx = hostPatch(f);
                const wall = fx.wall;
                const r = rayAt(fx);
                gate.loaded = false;
                const before = solve(wall, r);
                expect(before.kind === 'intersection' && before.unreadableLoops).toBe(1);
                solve(wall, r);
                gate.loaded = true;
                const after = solve(wall, r);
                expect(after.kind === 'intersection' && after.unreadableLoops).toBe(0);
                const far = expectExact(after, r, (u, v) => surfaceAt(wall, u, v), fx.scale);
                expect(far.point.distanceTo(firstInside(before).point)).toBeGreaterThan(fx.scale / 2);
                expectHitIsFresh(wall, r);
            });

            it('Offset: a decal raised; every face still answers its fresh read', () => {
                const fx = hostPatch(f);
                const faces = [...fx.mesh.faces.values()];
                const r = rayAt(fx);
                for (const face of faces) solve(face, r, fx.mesh.faces);
                const out: { topFace?: Face } = {};
                fx.mesh.extrudeFace(fx.face, 0.5 * f.k, out);
                for (const face of fx.mesh.faces.values()) {
                    const res = solve(face, r, fx.mesh.faces);
                    expect(res).toEqual(fresh(face, r, fx.mesh.faces));
                }
                // The cap: on the cylinder of radius R + d.
                const lifted = liftedHostPatch(f);
                const p = firstInside(solve(out.topFace!, r, fx.mesh.faces));
                const q = firstInside(solve(lifted.face, r, lifted.mesh.faces));
                expect(p.point.distanceTo(q.point)).toBeLessThanOrEqual(1e-7 * fx.scale);
            });

            it('a hole swapped for an equal one: the model does not read the old half-edges', () => {
                const { face, S, scale } = bulgingHole(f);
                for (const r of raysAcross(S, scale)) solve(face, r);
                // New half-edges on the SAME vertices, with copies of the
                // curves, take the old ring's place: every value the face
                // reads is as it was, vertex ids included…
                const old: HalfEdge[] = [face.innerLoops[0]];
                while (old[old.length - 1].next !== old[0]) old.push(old[old.length - 1].next!);
                const copy = (c: BezierCurve): BezierCurve => ({
                    type: 'bezier-cubic', controls: c.controls.map((p) => p.clone()) as BezierCurve['controls'],
                });
                const ring = old.map((h): HalfEdge => ({ ...h, id: `${h.id}'`, curve: copy(h.curve as BezierCurve) }));
                ring.forEach((h, i) => {
                    h.next = ring[(i + 1) % ring.length];
                    h.prev = ring[(i - 1 + ring.length) % ring.length];
                    h.twin = { ...old[i].twin!, id: `${old[i].twin!.id}'`, twin: h, curve: h.curve };
                });
                face.innerLoops[0] = ring[0];
                // …and the old ring, now no part of the face, is edited.
                for (const h of old) for (const p of (h.curve as BezierCurve).controls) p.multiplyScalar(1.5);
                for (const r of raysAcross(S, scale, 0.011)) expect(solve(face, r)).toEqual(fresh(face, r));
            });

            it('a rail\'s walking sense read off the faces round it changes: the next pick sees it', () => {
                const fx = cylinder(f);
                const s = fx.face.surface;
                if (s.kind !== 'ruled') throw new Error('kind');
                const r = rayAt(fx);
                const before = expectHitIsFresh(fx.face, r);
                // Make a rail's far side an inner loop of its cap: its
                // sense is then anchored, and this one flips.
                const rail = [s.railA, s.railB].find((h) => !selfLoopArcForward(h))!;
                const cap = rail.twin!.face!;
                cap.innerLoops.push(rail.twin!);
                // The derivation is what this edits: the rails' stored
                // senses (curve-sense plan) are taken off, so it is read.
                for (const h of [s.railA, s.railB]) { h.curveForward = undefined; h.twin!.curveForward = undefined; }
                expect(selfLoopArcForward(rail)).toBe(true);
                const after = solve(fx.face, r);
                expect(after).toEqual(fresh(fx.face, r));
                expect(after).not.toEqual(before);
            });

            it('a face the key cannot read by value is read fresh every time', () => {
                const fx = planarDisc(f);
                fx.face.surface = { ...fx.face.surface, note: () => 0 } as unknown as typeof fx.face.surface;
                expect(faceModelKey(fx.face, {})).toBeNull();
                const r = rayAt(fx);
                const u0 = FACE_MODEL_CACHE_STATS.uncacheable;
                const a = solve(fx.face, r);
                const b = solve(fx.face, r);
                expect(FACE_MODEL_CACHE_STATS.uncacheable).toBe(u0 + 2);
                expect(a).toEqual(b);
                expect(a).toEqual(fresh(fx.face, r));
            });
        });
    }
});

// ─── The pick itself (raycastFace) ───────────────────────────────────

describe('raycastFace on a cached face lands where the fresh read lands', () => {
    for (const f of FRAMES) {
        for (const s of SURFACES) {
            it(`[${f.name}] ${s.name}`, () => {
                const fx = s.make(f);
                const r = rayAt(fx);
                const ray = new Ray(r.origin, r.direction);
                const verts = fx.mesh.getFaceVertices(fx.face);
                setFaceModelCacheEnabled(false);
                const a = new Vector3();
                const hitA = raycastFace(fx.face, verts, ray, a);
                setFaceModelCacheEnabled(true);
                const b = new Vector3(), c = new Vector3();
                const hitB = raycastFace(fx.face, verts, ray, b);
                const hitC = raycastFace(fx.face, verts, ray, c);
                expect(hitB).toBe(hitA);
                expect(hitC).toBe(hitA);
                expect(b.toArray()).toEqual(a.toArray());
                expect(c.toArray()).toEqual(a.toArray());
            });
        }
    }
});

// ─── The subdivision tree ────────────────────────────────────────────

describe('a cached surface keeps its subdivision tree, to a bounded depth', () => {
    const surf = sampledSurface((u, v) => new Vector3(u, v, u * v), { u0: 0, u1: 1, v0: 0, v1: 1 });

    it('the same roots and the same children, with the boxes the surface builds', () => {
        const m = memoizeSurfaceNodes(surf);
        const roots = m.nodes();
        expect(m.nodes()).toBe(roots);
        expect(roots.map((n) => n.box)).toEqual(surf.nodes().map((n) => n.box));
        const kids = roots[0].split();
        expect(roots[0].split()).toBe(kids);
        expect(kids.map((n) => n.box)).toEqual(surf.nodes()[0].split().map((n) => n.box));
    });

    it(`below depth ${NODE_MEMO_DEPTH} nodes are built fresh`, () => {
        const m = memoizeSurfaceNodes(surf);
        let n = m.nodes()[0];
        for (let d = 0; d < NODE_MEMO_DEPTH; d++) {
            expect(n.split()).toBe(n.split());
            n = n.split()[0];
        }
        expect(n.split()).not.toBe(n.split());
    });
});
