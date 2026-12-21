/**
 * The pick COST contract, count-based (never wall-clock: see
 * a host test for why a timing ratio cannot gate this).
 * `raycastFace` runs per face per mousemove across every pick path, so:
 *
 *  - **Before the lazy chunk loads** (ADR-026 4c-5 pins, unchanged): a
 *    plain curved face is one pass over its strip — a monogon cylinder
 *    wall (R = 5, H = 8) 142 triangles, a digon band 72 — and neither the
 *    pick module nor the exact solve runs.
 *  - **Once it loads** (ADR-108 K2.2): a curved face is ONE exact solve and
 *    no triangle; a straight-edged planar face (and a flat ADR-003 quad) is
 *    exactly the eager polygon path it was, byte for byte in work; a face
 *    whose bounding sphere the ray misses costs no solve at all.
 *
 * **The instrument for the exact path.** The tessellated pick counted
 * ray–triangle tests (`rayTriangle`); the exact pick evaluates no triangle, so
 * the common unit here is VECTOR OPERATIONS — every call of a
 * `Vector3.prototype` method, the arithmetic both paths are written in
 * (`rayTriangle` is itself Vector3 arithmetic, ~10 calls per triangle:
 * the kernel's copy of three 0.181's, so the count does not move with the
 * three a host installs). The host's entity-read counter cannot be used: its proxies break the
 * `railA.face !== face` identity check in `tessellateRuledFace`.
 *
 * **The multiples** (exact path ÷ the tessellated path it replaces, one
 * pick of a hole-free face through a point of its material, asserted
 * below as ceilings). The face's reading (its surface, trim region,
 * bounds) is kept per face while the face reads the same
 * (`FaceModelCache.ts`), so the FIRST pick of a face pays for reading it
 * and every later pick pays only for the ray. Measured, axis-aligned
 * (first pick / later picks): planar disc ×0.15 / ×0.05, cylinder
 * ×1.8 / ×0.07, cone ×2.0 / ×0.11, twisted quad ×6.5 / ×0.24, developable
 * Bézier ×1.3 / ×0.03, tangent developable ×1.1 / ×0.10, rational bicubic
 * patch ×0.27 / ×0.12, NURBS ×0.28 / ×0.11; the R 5 monogon wall
 * ×1.15 / ×0.05 and digon band ×2.2 / ×0.06. Later picks stay under ×0.35
 * in all three frames. The first-pick multiple of a twisted quad is its
 * reading (sampling and fitting its rails, ~1450 operations) against a
 * 14-triangle strip; its ray costs 55 operations. The ruled kinds with
 * polynomial rulings (twisted quad, developable Bézier, a tangent
 * developable over a cubic Bézier) solve the ruling equation in closed
 * form (`RulingPolynomial.ts`); before that they sampled it at two
 * resolutions per pick (twisted quad ×37, tangent developable ×42).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Ray, Vector3 } from '../math/linear';

const gate = vi.hoisted(() => ({ loaded: true }));
// Every ray–triangle test the kernel runs goes through `rayTriangle`
// (three's own changed in 0.186), so the triangle count is read there.
const triangleCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock('../math/PinnedThreeMath', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../math/PinnedThreeMath')>();
    return {
        ...mod,
        rayTriangle: (...a: Parameters<typeof mod.rayTriangle>) => { triangleCalls.n++; return mod.rayTriangle(...a); },
    };
});
vi.mock('./DevelopedArcCore', async (importOriginal) => {
    const mod = await importOriginal<typeof import('./DevelopedArcCore')>();
    return { ...mod, developedArcImplOrNull: () => (gate.loaded ? mod.developedArcImplOrNull() : null) };
});

import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { loadHostPatchImpl } from './HostPatchCore';
import { raycastFace, tessellateRuledFace } from './RuledSurface';
import { CURVED_PICK_IMPL } from './CurvedFacePick';
import { EXACT_PICK_STATS } from './ExactFacePick';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { cylinderWall, digonBand, surfaceAt, type Wall } from '../bsp/TessellationGateway.hostPatch.testutil';
import {
    FRAMES, bicubicPatch, cone, cylinder, developableBezier, handFace, hostPatch, liftedHostPatch, nurbs, planarDisc,
    planarSquare, tangentDevelopable, trimmedRail, twistedQuad, type Fixture,
} from '../math/CurveSurfaceIntersection.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });
afterEach(() => { vi.restoreAllMocks(); gate.loaded = true; });

// ─── The instrument ──────────────────────────────────────────────────

interface Work {
    hit: boolean;
    point: Vector3;
    triangles: number;
    vectorOps: number;
    exactSolves: number;
    holedCalls: number;
    patchCalls: number;
}

/** One `raycastFace`, counting its work. */
function measure(mesh: HalfEdgeMesh, face: Face, ray: Ray): Work {
    const verts = mesh.getFaceVertices(face);
    const proto = Vector3.prototype as unknown as Record<string, unknown>;
    const saved: Array<[string, unknown]> = [];
    let ops = 0;
    const tris0 = triangleCalls.n;
    const holed = vi.spyOn(CURVED_PICK_IMPL, 'raycastHoledStrip');
    const patch = vi.spyOn(CURVED_PICK_IMPL, 'raycastHostPatch');
    const solves0 = EXACT_PICK_STATS.calls;
    const point = new Vector3();
    let hit: boolean;
    for (const k of Object.getOwnPropertyNames(proto)) {
        const fn = proto[k];
        if (k === 'constructor' || typeof fn !== 'function') continue;
        saved.push([k, fn]);
        proto[k] = function (this: unknown, ...a: unknown[]) {
            ops++;
            return (fn as (...x: unknown[]) => unknown).apply(this, a);
        };
    }
    try {
        hit = raycastFace(face, verts, ray, point);
    } finally {
        for (const [k, fn] of saved) proto[k] = fn;
    }
    const out: Work = {
        hit, point, vectorOps: ops,
        triangles: triangleCalls.n - tris0,
        exactSolves: EXACT_PICK_STATS.calls - solves0,
        holedCalls: holed.mock.calls.length,
        patchCalls: patch.mock.calls.length,
    };
    vi.restoreAllMocks();
    return out;
}

/** A ray into the face's material through its target point, from outside. */
function rayAt(fx: Fixture): Ray {
    const { p, n } = fx.target;
    const dir = n.clone().negate().add(new Vector3(0.13, -0.07, 0.05)).normalize();
    return new Ray(p.clone().addScaledVector(dir, -3 * fx.scale), dir);
}

/** The tessellated path (the lazy chunk "not loaded") and the exact path, on one ray. */
function both(fx: Fixture): { before: Work; after: Work } {
    const ray = rayAt(fx);
    gate.loaded = false;
    const before = measure(fx.mesh, fx.face, ray);
    gate.loaded = true;
    const after = measure(fx.mesh, fx.face, ray);
    return { before, after };
}

// ─── Before the chunk loads: the 4c-5 pins ───────────────────────────

/** Pick `face` with a radial ray through `S(0.5, 0.5)`. */
function radialRay(w: Wall): Ray {
    const c = surfaceAt(w.host, 0.5, 0.5);
    const radial = c.clone().setZ(0).normalize();
    return new Ray(c.clone().addScaledVector(radial, 20), radial.clone().negate());
}

const stripTriangles = (f: Face) => tessellateRuledFace(f)!.positions.length / 9;

describe('before the lazy chunk loads — a plain curved face costs what it did (4c-5 pins)', () => {
    for (const [make, pinned] of [
        [() => cylinderWall('monogon cylinder', 5, 8), 142],
        [() => digonBand(5, 8), 72],
    ] as const) {
        it(`${make().name}: one pass over its strip, ${pinned} triangles, no pick module, no exact solve`, () => {
            const w = make();
            gate.loaded = false;
            const m = measure(w.mesh, w.host, radialRay(w));
            expect(m.hit).toBe(true);
            expect(m.triangles).toBe(stripTriangles(w.host));
            expect(m.triangles).toBe(pinned);
            expect(m.holedCalls).toBe(0);
            expect(m.patchCalls).toBe(0);
            expect(m.exactSolves).toBe(0);
        });
    }
});

// ─── Once it loads: one exact solve, no triangle ─────────────────────

describe('ADR-108 K2.2 — a curved face is one exact solve and no triangle', () => {
    for (const [make] of [
        [() => cylinderWall('monogon cylinder', 5, 8)],
        [() => digonBand(5, 8)],
    ] as const) {
        it(`${make().name}: hole-free`, () => {
            const w = make();
            const m = measure(w.mesh, w.host, radialRay(w));
            expect(m.hit).toBe(true);
            expect(m.exactSolves).toBe(1);
            expect(m.triangles).toBe(0);
            expect(m.holedCalls).toBe(0);
            expect(m.patchCalls).toBe(0);
        });
    }

    it('a decal-bearing wall: one exact solve (the tessellated all-hits pass never runs)', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        imprintDevelopedCircle(w.mesh, w.host, [0.5, 0.5], 1.5);
        const m = measure(w.mesh, w.host, radialRay(w));
        // The ray goes through the disc: the wall answers with its far side.
        expect(m.hit).toBe(true);
        expect(m.point.clone().setZ(0).dot(surfaceAt(w.host, 0.5, 0.5).setZ(0))).toBeLessThan(0);
        expect(m.exactSolves).toBe(1);
        expect(m.triangles).toBe(0);
        expect(m.holedCalls).toBe(0);
    });

    it('a disc: one exact solve, no triangle (the tessellated host-strip pass never runs)', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.5, 0.5], 1.5);
        const m = measure(w.mesh, disc, radialRay(w));
        expect(m.hit).toBe(true);
        expect(m.exactSolves).toBe(1);
        expect(m.triangles).toBe(0);
        expect(m.patchCalls).toBe(0);
    });
});

// ─── The multiples ───────────────────────────────────────────────────

/**
 * Ceiling on (exact vector ops) ÷ (tessellated vector ops) for the FIRST
 * pick of a hole-free face (it reads the face); the measured value is in
 * the module doc.
 */
const MULTIPLE: Array<[string, (f: (typeof FRAMES)[number]) => Fixture, number]> = [
    ['planar disc', planarDisc, 0.25],
    ['cylinder', cylinder, 2],
    ['cone (frustum)', cone, 2],
    ['rational bicubic patch', bicubicPatch, 0.5],
    ['NURBS surface', nurbs, 0.5],
    ['developable bezier', developableBezier, 2],
    ['twisted quad', twistedQuad, 8],
    ['tangent developable', tangentDevelopable, 2],
];

/** Ceiling on the multiple for every LATER pick of the same face (ADR-108 K2 target: within 2×). */
const LATER = 0.5;

describe('ADR-108 K2.2 — a hole-free face costs a bounded multiple of the tessellated pick', () => {
    for (const [name, make, ceiling] of MULTIPLE) {
        it(`${name}: first pick ≤ ${ceiling}× tessellated, one solve, no triangle`, () => {
            const { before, after } = both(make(FRAMES[0]));
            expect(before.hit).toBe(true);
            expect(after.hit).toBe(true);
            expect(after.exactSolves).toBe(1);
            expect(after.triangles).toBe(0);
            expect(before.exactSolves).toBe(0);
            expect(after.vectorOps).toBeLessThanOrEqual(ceiling * before.vectorOps);
        });
        for (const f of FRAMES) {
            it(`${name} [${f.name}]: a later pick of the same face ≤ ${LATER}× tessellated, and lands where the first did`, () => {
                const fx = make(f);
                const ray = rayAt(fx);
                gate.loaded = false;
                const before = measure(fx.mesh, fx.face, ray);
                gate.loaded = true;
                const first = measure(fx.mesh, fx.face, ray);
                const later = measure(fx.mesh, fx.face, ray);
                expect(later.hit).toBe(true);
                expect(later.exactSolves).toBe(1);
                expect(later.point.equals(first.point)).toBe(true);
                expect(later.vectorOps).toBeLessThanOrEqual(LATER * before.vectorOps);
            });
        }
    }

    for (const [make] of [
        [() => cylinderWall('monogon cylinder', 5, 8)],
        [() => digonBand(5, 8)],
    ] as const) {
        it(`${make().name}: a later pick ≤ ${LATER}× its strip pick`, () => {
            const w = make();
            const ray = radialRay(w);
            gate.loaded = false;
            const before = measure(w.mesh, w.host, ray);
            gate.loaded = true;
            measure(w.mesh, w.host, ray);
            const later = measure(w.mesh, w.host, ray);
            expect(later.hit).toBe(true);
            expect(later.vectorOps).toBeLessThanOrEqual(LATER * before.vectorOps);
        });
    }

    // The tessellated path has no answer for these (it returns before
    // reading a vector): a later pick against the first one instead.
    for (const [name, make] of [
        ['host-patch (offset 0)', hostPatch], ['host-patch (lifted cap)', liftedHostPatch], ['trimmed-rail', trimmedRail],
    ] as const) {
        it(`${name}: a later pick costs ≤ 0.2× the first`, () => {
            const fx = make(FRAMES[1]);
            const ray = rayAt(fx);
            const first = measure(fx.mesh, fx.face, ray);
            const later = measure(fx.mesh, fx.face, ray);
            expect(later.hit).toBe(first.hit);
            expect(later.point.equals(first.point)).toBe(true);
            expect(later.vectorOps).toBeLessThanOrEqual(0.2 * first.vectorOps);
        });
    }

    it('a straight-edged planar face (with a straight hole) is the eager path, op for op, and never solves', () => {
        const { before, after } = both(planarSquare(FRAMES[1]));
        expect(after.hit).toBe(true);
        expect(after.exactSolves).toBe(0);
        expect(after.vectorOps).toBe(before.vectorOps);
        expect(after.point.equals(before.point)).toBe(true);
    });

    it('a flat ADR-003 quad (a cuboid side) is the eager plane-first path, op for op, and never solves', () => {
        const f = FRAMES[1];
        const mesh = new HalfEdgeMesh();
        const P = (x: number, y: number) => f.map(new Vector3(x, y, 0));
        const quad = handFace(mesh, [P(-2, -2), P(2, -2), P(2, 2), P(-2, 2)],
            (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }));
        const n = f.dir(new Vector3(0, 0, 1));
        const ray = new Ray(P(0.3, -0.4).addScaledVector(n, 5), n.clone().negate());
        gate.loaded = false;
        const before = measure(mesh, quad, ray);
        gate.loaded = true;
        const after = measure(mesh, quad, ray);
        expect(after.hit).toBe(true);
        expect(after.exactSolves).toBe(0);
        expect(after.vectorOps).toBe(before.vectorOps);
        expect(after.point.equals(before.point)).toBe(true);
    });

    it('a ray that misses a curved face\'s bounding sphere costs no solve', () => {
        const fx = cylinder(FRAMES[1]);
        const far = new Ray(fx.target.p.clone().addScaledVector(fx.target.n, 10 * fx.scale), fx.target.n.clone());
        const m = measure(fx.mesh, fx.face, far);
        expect(m.hit).toBe(false);
        expect(m.exactSolves).toBe(0);
        expect(m.triangles).toBe(0);
    });
});
