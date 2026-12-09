/**
 * The viewport's strip (`tessellateRuledFace`) on a wall that does not
 * unroll.
 *
 * A rail-pair face that twists is cut into rows as well as columns by the
 * compose converter's planner (`RuledTwistGrid`), once its lazy chunk has
 * registered it; before that, and on every developable wall, the strip is
 * one row of triangles per column, as it always was. The pick reads a hit's
 * `(u, v)` back off the strip's layout (`CurvedFacePick`), rows included.
 *
 * Measured WITHOUT the tessellator: the hyperbolic paraboloid's own
 * equation `z = x·y`, otherwise the chart's nearest point by Newton
 * (`footOnWall`, central differences of the rails), and areas by
 * Gauss–Legendre quadrature of `|S_u × S_v|` over the chart. Walls: the
 * hypar, a general twisted quad, a band between tilted circles and a box
 * with a twisted top, each in three frames (axis-aligned; rotated about a
 * skew axis off the origin; building scale, tilted, off the origin).
 */
// The edit lane, registered at load: this file builds meshes as it is collected (its first-paint rule).
import '../kernel';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import type { Face } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { meshAwaitsTwistGrid, railFaceMayTwist, tessellateRuledFace } from './RuledSurface';
import { registerRuledGrid, ruledGridOrNull, type RuledGridImpl } from '../math/RuledStripTrim';
import { CURVED_PICK_IMPL } from './CurvedFacePick';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import {
    FRAMES, chartPartials, chartPoint, footOnWall, hyparSheet, tiltedBand, twistedQuad, twistedTopBox,
    type Frame, type GWall,
} from './GeodesicCircle.testutil';
import { deviationOfSurface } from './RenderDeviation';
import { RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';

let loaded: RuledGridImpl | null = null;
beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    loaded = ruledGridOrNull();
}, 120_000);
afterEach(() => registerRuledGrid(loaded));

type Tri = [Vector3, Vector3, Vector3];
type Wall = GWall & { offSurface?: (p: Vector3) => number };

const WALLS: Array<(f: Frame) => Wall> = [hyparSheet, twistedQuad, (f) => tiltedBand(f), twistedTopBox];

function stripTris(face: Face): Tri[] {
    const P = tessellateRuledFace(face)!.positions;
    const out: Tri[] = [];
    for (let t = 0; t < P.length; t += 9) {
        out.push([0, 3, 6].map((k) => new Vector3(P[t + k], P[t + k + 1], P[t + k + 2])) as Tri);
    }
    return out;
}

function offWall(w: Wall, p: Vector3): number {
    if (w.offSurface) return w.offSurface(p);
    return footOnWall(w.host, p)!.point.distanceTo(p);
}

/** The farthest any triangle's centroid or edge midpoint is off the wall. */
function maxSag(w: Wall, ts: Tri[]): number {
    let worst = 0;
    for (const [a, b, c] of ts) {
        for (const m of [
            a.clone().add(b).add(c).divideScalar(3), a.clone().add(b).multiplyScalar(0.5),
            b.clone().add(c).multiplyScalar(0.5), c.clone().add(a).multiplyScalar(0.5),
        ]) worst = Math.max(worst, offWall(w, m));
    }
    return worst;
}

const area = (ts: Tri[]) => ts.reduce((s, [p, q, r]) => s + q.clone().sub(p).cross(r.clone().sub(p)).length() / 2, 0);

/** `∫∫ |S_u × S_v| du dv` over the chart, 8-point Gauss–Legendre on a
 * 16 × 16 grid of panels. */
function chartArea(host: Face): number {
    const gx = [-0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
        0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
    const gw = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620,
        0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
    const P = 16;
    let total = 0;
    for (let i = 0; i < P; i++) for (let j = 0; j < P; j++) {
        for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) {
            const u = (i + 0.5 * (gx[a] + 1)) / P;
            const v = (j + 0.5 * (gx[b] + 1)) / P;
            const { su, sv } = chartPartials(host, u, v);
            total += gw[a] * gw[b] * su.cross(sv).length() / (4 * P * P);
        }
    }
    return total;
}

/** The budget: the wall's own render deviation, and the rounding of the chart foot
 * at the frame's reach. */
function budget(w: GWall): number {
    const reach = w.mesh.getFaceVertices(w.host).reduce((m, v) => Math.max(m, v.position.length()), 0) + w.scale;
    return deviationOfSurface(w.host) * 1.02 + 64 * reach * Number.EPSILON;
}

describe('tessellateRuledFace cuts a wall that does not unroll into rows', () => {
    for (const f of FRAMES) {
        for (const make of WALLS) {
            const name = make(f).name;

            it(`[${name}] lies on the wall within the render deviation, with the wall's area`, () => {
                const w = make(f);
                const ts = stripTris(w.host);
                expect(maxSag(w, ts)).toBeLessThan(budget(w));
                // A triangle within δ of the wall has its area to about δ over
                // the wall's size: δ is RENDER_DEVIATION_REL of that size, and
                // a hypar's rows measure ~1.6 of it.
                expect(Math.abs(area(ts) / chartArea(w.host) - 1)).toBeLessThan(2 * RENDER_DEVIATION_REL);
            }, 120_000);

            it(`[${name}] before the planner loads it is one row deep, as before (and the viewport waits for it)`, () => {
                const w = make(f);
                expect(railFaceMayTwist(w.mesh, w.host)).toBe(true);
                registerRuledGrid(null);
                const strip = tessellateRuledFace(w.host)!;
                expect(strip.rows).toBeUndefined();
                expect(strip.positions.length).toBe((strip.railSamples! - 1) * 18);
                expect(meshAwaitsTwistGrid(w.mesh)).toBe(true);
                registerRuledGrid(loaded);
                expect(meshAwaitsTwistGrid(w.mesh)).toBe(false);
            });
        }
    }
});

describe('developable walls keep the one-row strip exactly', () => {
    const cylinder = (f: Frame) => buildMonogonSolid({
        center: f.offset.clone(), axis: new Vector3(0, 0, 1).applyQuaternion(f.rot), radius: 2 * f.k, height: 3 * f.k,
    });
    for (const f of FRAMES) {
        it(`[${f.name}] a cylinder wall and a flat box side: no rows, byte for byte the strip without the planner`, () => {
            const { mesh, wall } = cylinder(f);
            const box = new HalfEdgeMesh();
            addCuboidShell(box, { min: f.offset.clone(), max: f.offset.clone().addScalar(2 * f.k) });
            const faces: Array<[HalfEdgeMesh, Face]> = [[mesh, wall], ...[...box.faces.values()].map((x): [HalfEdgeMesh, Face] => [box, x])];
            for (const [m, face] of faces) {
                expect(railFaceMayTwist(m, face)).toBe(false);
                const withPlanner = tessellateRuledFace(face);
                registerRuledGrid(null);
                const without = tessellateRuledFace(face);
                registerRuledGrid(loaded);
                expect(withPlanner?.rows).toBeUndefined();
                expect(withPlanner).toEqual(without);
            }
            expect(meshAwaitsTwistGrid(mesh)).toBe(false);
        });
    }
});

describe('the pick reads (u, v) back off a strip cut into rows', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a ray through a circle on the hypar passes through the hole and picks the disc; beside it, the wall`, () => {
            const w = hyparSheet(f);
            const r = 0.8 * f.k;
            const res = imprintDevelopedCircle(w.mesh, w.host, w.center, r);
            const host = w.mesh.faces.get(w.host.id)!;
            const strip = tessellateRuledFace(host)!;
            expect(strip.rows!.length).toBeGreaterThan(2);
            const center = chartPoint(host, w.center[0], w.center[1]);
            const { su, sv } = chartPartials(host, w.center[0], w.center[1]);
            const n = su.clone().cross(sv).normalize();
            const rayAt = (p: Vector3) => new Ray(p.clone().addScaledVector(n, 3 * f.k), n.clone().negate());
            const hit = new Vector3();
            // Through the hole: the wall is not hit (an open sheet has no far side).
            expect(CURVED_PICK_IMPL.raycastHoledStrip(host, strip, rayAt(center), hit)).toBe(false);
            // The disc is.
            expect(CURVED_PICK_IMPL.raycastHostPatch(res.disc, rayAt(center), hit)).toBe(true);
            expect(w.offSurface(hit)).toBeLessThan(budget(w));
            // Outside the circle, the wall, on it.
            const outside = chartPoint(host, w.center[0] + 0.35, w.center[1]);
            expect(CURVED_PICK_IMPL.raycastHoledStrip(host, strip, rayAt(outside), hit)).toBe(true);
            expect(w.offSurface(hit)).toBeLessThan(budget(w));
            expect(CURVED_PICK_IMPL.raycastHostPatch(res.disc, rayAt(outside), hit)).toBe(false);
        }, 120_000);
    }
});
