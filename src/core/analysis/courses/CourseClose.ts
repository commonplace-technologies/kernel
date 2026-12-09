/**
 * The closing course (plan 113 §3.7): the last course of a
 * region, touching the skin along BOTH its edges, the section where it
 * starts and the section at the region's far end, instead of flaring off
 * one edge.
 *
 * A course that flares off its edge reaches the far end with a far rail
 * that is the homothetic image of its edge, tilted against the outline:
 * held so no node passes the end, it leaves a strip short of the outline
 * at its lowest node, and that strip became a sliver course (50 mm on the
 * bay skin). The closing course instead runs each ruling across, from a
 * node of the near edge to the point of the far section square across
 * from it, a chord of the skin. The same exact cones and cylinders
 * (`coneChain`) carry the rulings from node to node; a panel ends where
 * its far rail would leave the far section by more than the lap, and the
 * next starts back on it. Nodes double until the measured deviation is
 * within the bound.
 *
 * A chord of the skin lies on its concave side, a quarter of a tangent
 * course's stand-off at the same width, and the course it laps flares to
 * the convex side: the closing course's near edge, on the skin, is in
 * front of the flared edge below it, as every upper course is.
 *
 * Pure geometry. `null` where no closing course fits; the fit then lays
 * an ordinary course.
 * @internal
 */
import { Vector3 } from '../../math/linear';
import type { BezierCurve } from '../../half-edge/EdgeCurve';
import { pointOnBezier, splitBezierAtParameter } from '../../math/BezierMath';
import { COURSE_CLOSE_MAX_DOUBLINGS, COURSE_CLOSE_ROOT_SAMPLES } from '../../math/tolerances/courses';
import { coneChain, normalCurvature, skinFrame, type CourseChain, type CourseNode, type CoursePiece, type RuledEdge } from './CourseDevelopable';
import { projectToSkin, type CourseEdge, type Skin, type SkinPoint } from './CourseSection';

/** Bisection steps on a bracketed root (to well under one part in 1e12 of a piece). */
const ROOT_BISECTIONS = 48;

/** The Bézier's derivative at `t` (not normalized). */
function derivative(c: BezierCurve, t: number): Vector3 {
    const [P0, P1, P2, P3] = c.controls;
    const s = 1 - t;
    return new Vector3()
        .addScaledVector(new Vector3().subVectors(P1, P0), 3 * s * s)
        .addScaledVector(new Vector3().subVectors(P2, P1), 6 * s * t)
        .addScaledVector(new Vector3().subVectors(P3, P2), 3 * t * t);
}

/** A chain of Béziers read at a global parameter `s ∈ [0, pieces.length]`. */
function pointAt(pieces: readonly BezierCurve[], s: number): Vector3 {
    const i = Math.min(pieces.length - 1, Math.max(0, Math.floor(s)));
    return pointOnBezier(pieces[i], Math.min(1, Math.max(0, s - i)));
}

function reversed(c: BezierCurve): BezierCurve {
    const [a, b, d, e] = c.controls;
    return { type: 'bezier-cubic', controls: [e.clone(), d.clone(), b.clone(), a.clone()] };
}

/** `pieces` with each split into `2^k` equal parameter parts (de Casteljau: the curve is unchanged). */
function doubled(pieces: readonly BezierCurve[], k: number): BezierCurve[] {
    let out = [...pieces];
    for (let j = 0; j < k; j++) out = out.flatMap((c) => splitBezierAtParameter(c, 0.5));
    return out;
}

/** The point of the far chain square across from `a` (edge tangent `ta`): the first root of `(B(s) − a)·ta` at or after `from`. */
function acrossFrom(far: readonly BezierCurve[], a: Vector3, ta: Vector3, from: number): number | null {
    const f = (s: number) => pointAt(far, s).sub(a).dot(ta);
    const step = 1 / COURSE_CLOSE_ROOT_SAMPLES;
    let lo = Math.max(0, from - step), flo = f(lo);
    while (lo < far.length) {
        if (flo === 0) return lo;
        const hi = Math.min(far.length, lo + step);
        const fhi = f(hi);
        if (fhi === 0) return hi;
        if (Math.sign(fhi) !== Math.sign(flo)) {
            let a0 = lo, b0 = hi;
            for (let it = 0; it < ROOT_BISECTIONS; it++) {
                const m = (a0 + b0) / 2;
                if (Math.sign(f(m)) === Math.sign(flo)) a0 = m; else b0 = m;
            }
            return (a0 + b0) / 2;
        }
        lo = hi;
        flo = fhi;
    }
    return null;
}

/**
 * The panel from node `i0` on: the longest run whose far rail stays within
 * `lap` of its targets at every node, as a chain started on the target.
 */
function panelFrom(pieces: readonly BezierCurve[], targets: readonly Vector3[], i0: number, lap: number): CourseChain | null {
    const node = (i: number) => (i < pieces.length ? pieces[i].controls[0] : pieces[i - 1].controls[3]);
    const build = (i1: number) => {
        const ideal = targets.slice(i0, i1 + 1).map((t, k) => t.clone().sub(node(i0 + k)));
        if (ideal.some((r) => !(r.length() > 0))) return null;
        const chain = coneChain(pieces.slice(i0, i1), ideal.map((r) => r.clone().normalize()), ideal[0].length());
        if (!chain.ok) return null;
        const onTarget = chain.rulings.every((r, k) => node(i0 + k).clone().addScaledVector(r, chain.widths[k]).distanceTo(targets[i0 + k]) <= lap);
        return onTarget ? chain : null;
    };
    // Doubling, then bisection, on the panel's last node.
    let good = build(i0 + 1);
    if (!good) return null;
    let lo = i0 + 1, hi = lo;
    while (lo < pieces.length) {
        const next = Math.min(pieces.length, i0 + 2 * (lo - i0));
        const c = build(next);
        if (!c) { hi = next; break; }
        good = c;
        lo = hi = next;
    }
    while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        const c = build(m);
        if (c) { good = c; lo = m; } else hi = m;
    }
    return good;
}

/** Panels laid end to end into one course chain; a joint node keeps the ending panel's width and ruling. */
function joined(parts: readonly CourseChain[]): CourseChain {
    const out: CourseChain = { ok: true, chains: [], pieces: [], widths: [], rulings: [], joints: [] };
    for (const c of parts) {
        const first = out.chains.length === 0;
        if (!first) out.joints.push(out.pieces.length);
        const panel = out.chains.length;
        out.chains.push(...c.chains);
        out.pieces.push(...c.pieces.map((p): CoursePiece => ({ ...p, panel: panel + p.panel })));
        out.widths.push(...(first ? c.widths : c.widths.slice(1)));
        out.rulings.push(...(first ? c.rulings : c.rulings.slice(1)));
    }
    return out;
}

/**
 * The closing course between the near edge (where the course starts) and
 * the far edge (the section at the region's end): rulings across, panels
 * within `lap` of the far edge, nodes doubled until `deviation` (the fit's
 * measure) is within `bound`. `null` where no such course is found.
 * @internal
 */
export function closingCourse(
    skin: Skin,
    near: CourseEdge,
    far: CourseEdge,
    lap: number,
    deviation: (ruled: RuledEdge, chain: CourseChain) => number,
    bound: number,
): { ruled: RuledEdge; chain: CourseChain; deviation: number } | null {
    if (near.closed || far.closed) return null;
    // The far edge runs the same way as the near one.
    const a0 = near.nodes[0].p, aN = near.nodes[near.nodes.length - 1].p;
    const b0 = far.nodes[0].p, bN = far.nodes[far.nodes.length - 1].p;
    const farPieces = a0.distanceTo(b0) + aN.distanceTo(bN) <= a0.distanceTo(bN) + aN.distanceTo(b0)
        ? far.pieces
        : far.pieces.map(reversed).reverse();
    for (let k = 0; k <= COURSE_CLOSE_MAX_DOUBLINGS; k++) {
        const pieces = doubled(near.pieces, k);
        const n = pieces.length;
        // Each node's target: square across on the far edge; the ends run to its ends.
        const targets: Vector3[] = [];
        let last = 0;
        for (let i = 0; i <= n; i++) {
            if (i === 0 || i === n) {
                targets.push(pointAt(farPieces, i === 0 ? 0 : farPieces.length));
                continue;
            }
            const s = acrossFrom(farPieces, pieces[i].controls[0], derivative(pieces[i], 0), last);
            if (s === null) return null;
            targets.push(pointAt(farPieces, s));
            last = s;
        }
        const parts: CourseChain[] = [];
        for (let i0 = 0; i0 < n;) {
            const panel = panelFrom(pieces, targets, i0, lap);
            if (!panel) break;
            parts.push(panel);
            i0 += panel.pieces.length;
        }
        if (parts.reduce((m, c) => m + c.pieces.length, 0) < n) continue;
        const chain = joined(parts);
        const ruled = ruledNodes(skin, near, pieces, chain);
        const dev = deviation(ruled, chain);
        if (dev <= bound) return { ruled, chain, deviation: dev };
    }
    return null;
}

/** The near edge's nodes at the chain's rulings, for the fit's measure and report. */
function ruledNodes(skin: Skin, near: CourseEdge, pieces: BezierCurve[], chain: CourseChain): RuledEdge {
    let seed: SkinPoint = near.nodes[0];
    const nodes: CourseNode[] = chain.rulings.map((ruling, i) => {
        const p = i < pieces.length ? pieces[i].controls[0] : pieces[i - 1].controls[3];
        const proj = projectToSkin(skin, p, seed);
        const sp: SkinPoint = { p: p.clone(), face: proj.face, u: proj.u, v: proj.v };
        seed = sp;
        const fr = skinFrame(sp);
        const tangent = derivative(i < pieces.length ? pieces[i] : pieces[i - 1], i < pieces.length ? 0 : 1).normalize();
        return { at: sp, tangent, ruling: ruling.clone(), kappa: fr ? normalCurvature(fr, ruling) : 0, conjugate: true };
    });
    return { pieces, nodes };
}
