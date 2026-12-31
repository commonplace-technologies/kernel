/**
 * Cone caps for the paper weld: a piece on a cone that goes round its apex
 * is one `trimmed-rail` face from a rim arc (rail A, a whole turn) to the
 * apex (rail B, a point), slit along one ruling. Also the rail frame and
 * the (angle, place along the generator) unwrapping the weld reads every
 * cylinder and cone piece by.
 */
import { APPROXIMATION_REL } from '@commonplace-technologies/kernel/step-support';
import type { Developable } from './paperSurface';
import { len, cross, dot, sub, unit, type V3 } from '../stlMath';
import type { V2 } from './paperMesh';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { maxOf } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface RailFrame { a: V3; e1: V3; e2: V3; base: V3; cone: boolean; at: (t: number, g: number) => V3 }
/**
 * A cylinder's or cone's frame: its axis, two directions across it, and the point at angle `t`, place `g` along the generator.
 * @internal
 */
export function railFrame(s: Developable & { kind: 'cylinder' | 'cone' }): RailFrame {
    const a = s.axis, e1 = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), e2 = cross(a, e1);
    const base = s.kind === 'cylinder' ? s.center : s.apex, cone = s.kind === 'cone';
    const at = (t: number, g: number): V3 => {
        const h = cone ? g * libm.cos(s.halfAngle) : g, r = cone ? g * libm.sin(s.halfAngle) : s.radius;
        return [0, 1, 2].map((i) => base[i] + h * a[i] + r * (libm.cos(t) * e1[i] + libm.sin(t) * e2[i])) as V3;
    };
    return { a, e1, e2, base, cone, at };
}
/**
 * (angle about the axis, unwrapped along the loop; place along the generator)
 * per point; with `near`, the first angle is taken on the branch nearest it.
 * @internal
 */
export function unwrap(pts: V3[], f: RailFrame, near?: number): V2[] {
    let prev = near ?? 0;
    return pts.map((p, i): V2 => {
        const q = sub(p, f.base);
        let t = libm.atan2(dot(q, f.e2), dot(q, f.e1));
        if (i > 0 || near !== undefined) { while (t - prev > Math.PI) t -= 2 * Math.PI; while (prev - t > Math.PI) t += 2 * Math.PI; }
        prev = t;
        return [t, f.cone ? len(q) : dot(q, f.a)];
    });
}
/**
 * How far the loop turns about the axis on its way round (about 0 for a disc beside the axis).
 * @internal
 */
export function windingOf(tg: V2[], pts: V3[], f: RailFrame): number {
    const q = sub(pts[0], f.base), last = tg[tg.length - 1][0];
    let x = libm.atan2(dot(q, f.e2), dot(q, f.e1));
    while (x - last > Math.PI) x -= 2 * Math.PI; while (last - x > Math.PI) x += 2 * Math.PI;
    return x - tg[0][0];
}

/**
 * A cone cap's face: a loop of rim corners that goes once round the apex,
 * as a `trimmed-rail` face from a rim arc (rail A, a whole turn) to the
 * apex (rail B, a point), slit along the ruling through its first corner
 * (`u` = 0 and 1 there). Each corner's (u, v), the face, and its surface
 * point `S(u, v)`, in the output's unit.
 * @internal
 */
export function capPlan(pts: V3[], s: Developable & { kind: 'cone' }, k: number): { start: number; uv: V2[]; surface: object; host: object; S: (uv: V2) => V3 } | string {
    const fr = railFrame(s), tg = unwrap(pts, fr), n = pts.length;
    const forward = windingOf(tg, pts, fr) > 0;
    // The slit's corner: one whose ruling the rim crosses only there, so every other corner's turn from it is
    // strictly between 0 and a whole turn; of those, the one whose corners stay farthest from the slit.
    const turnFrom = (j: number, i: number): number => ((forward ? 1 : -1) * (tg[(j + i) % n][0] - tg[j][0]) + (j + i >= n ? 2 * Math.PI : 0)) / (2 * Math.PI);
    let start = -1, margin = 0;
    for (let j = 0; j < n; j++) {
        let worst = Infinity;
        for (let i = 1; i < n; i++) { const u = turnFrom(j, i); worst = Math.min(worst, u, 1 - u); }
        if (worst > margin) { margin = worst; start = j; }
    }
    if (start < 0) return 'its outline turns back across every ruling round its cone\'s apex';
    const t0 = tg[start][0], gR = maxOf(tg.map((x) => x[1])) * 1.02;
    const uv = Array.from({ length: n }, (_, i): V2 => [i === 0 ? 0 : turnFrom(start, i), 1 - tg[(start + i) % n][1] / gR]);
    const poly: V2[] = [[0, 1], ...uv, [1, uv[0][1]], [1, 1]];
    if (uvCrossings(poly).length) return 'its outline crosses itself round its cone\'s apex';
    return { start, uv, ...capFace(s, fr, t0, forward, gR, k) };
}

/**
 * A cone cap whose outline already reaches toward the apex: at a corner
 * on the apex (a sector's tip), or along the piece's own slit (a run out
 * along one ruling and back through the same corners). The face is slit
 * there and no other way: its loop runs from the apex (that corner, or a
 * new one at the slit's tip) down the ruling it leaves along (`u` = 0 on
 * a slit), round the rim, and back up the ruling it arrives along (`u` = 1
 * on a slit). The loop's other corners at the apex (one beside it on the
 * slit) are left out: they are the apex. `null` when the loop neither
 * reaches the apex nor has a slit.
 * @internal
 */
export function apexCapPlan(loop: number[], pts: V3[], s: Developable & { kind: 'cone' }, k: number): {
    /** The loop's corner at the apex, or -1 for a new corner there. */
    apex: number; loop: number[]; uv: V2[]; lastEnd: V2; surface: object; host: object; S: (uv: V2) => V3;
} | string | null {
    const n = loop.length, g = pts.map((p) => len(sub(p, s.apex))), gMax = maxOf(g);
    const at = g.map((x) => x <= APPROXIMATION_REL * gMax);
    const cross = 'its outline crosses itself round its cone\'s apex';
    // A slit whose tip runs on past a corner at the apex: the tip and its way back are left out (that corner is the apex).
    for (let j = 0; j < n && n > 3; j++) {
        const a = (j + n - 1) % n, b = (j + 1) % n;
        if (!at[a] || at[j] || loop[a] !== loop[b]) continue;
        const ix = loop.map((_, q) => q).filter((q) => q !== j && q !== b);
        return apexCapPlan(ix.map((q) => loop[q]), ix.map((q) => pts[q]), s, k);
    }
    // The corners at the apex are one run of the loop (or the loop reaches it more than once); the face's apex is
    // the run's middle. Else the slit's tip nearest the apex leads the loop, below a new apex.
    let tip = -1, run = 0;
    const first = at.findIndex((x, j) => x && !at[(j + n - 1) % n]);
    if (first >= 0) {
        while (at[(first + run) % n]) run++;
        if (at.filter(Boolean).length !== run) return 'its outline reaches its cone\'s apex more than once';
        tip = (first + (run >> 1)) % n;
    } else {
        for (let j = 0; j < n; j++) if (n > 2 && loop[(j + n - 1) % n] === loop[(j + 1) % n] && (tip < 0 || g[j] < g[tip])) tip = j;
        if (tip < 0) return null;
    }
    // The rim's corners from the apex round to it: past the apex run, or from the slit's tip back to it.
    const idx = first >= 0
        ? Array.from({ length: n - run }, (_, q) => (first + run + q) % n)
        : Array.from({ length: n + 1 }, (_, q) => (tip + q) % n);
    if (idx.length < 2) return 'it has fewer than three corners';
    const cs = idx.map((j) => loop[j]), last = cs.length - 1;
    // The slit: corners `0..m` out from the apex and the same corners back, `last - m..last`, on one ruling.
    let m = -1;
    while (m + 1 < last - m - 1 && cs[m + 1] === cs[last - m - 1]) m++;
    const fr = railFrame(s), gR = gMax * 1.02;
    const rimFrom = Math.max(m, 0), rimTo = last - Math.max(m, 0);
    const tg = unwrap(idx.slice(rimFrom, rimTo + 1).map((j) => pts[j]), fr);
    const turn = tg[tg.length - 1][0] - tg[0][0];
    // The rim runs the way it turns: once round on a slit; on a sector, some way but not more than once round.
    if (m >= 0 ? !(Math.abs(Math.abs(turn) - 2 * Math.PI) <= Math.PI) : !(Math.abs(turn) > APPROXIMATION_REL && Math.abs(turn) <= 2 * Math.PI * (1 + APPROXIMATION_REL))) return cross;
    const forward = turn > 0, full = m >= 0 ? Math.abs(turn) : 2 * Math.PI;
    const uv = idx.map((j, q): V2 => {
        const v = 1 - g[j] / gR;
        if (q <= rimFrom && m >= 0) return [0, v];
        if (q >= rimTo && m >= 0) return [1, v];
        return [((forward ? 1 : -1) * (tg[q - rimFrom][0] - tg[0][0])) / full, v];
    });
    if (uv.some(([u]) => u < -APPROXIMATION_REL || u > 1 + APPROXIMATION_REL)) return cross;
    for (const p of uv) p[0] = Math.min(1, Math.max(0, p[0]));
    const poly: V2[] = [[uv[0][0], 1], ...uv, [uv[last][0], 1]];
    if (uvCrossings(poly).length || !(polyArea(poly) > 0)) return cross;
    return {
        apex: first >= 0 ? loop[tip] : -1, loop: cs, uv: [[uv[0][0], 1], ...uv], lastEnd: [uv[last][0], 1],
        ...capFace(s, fr, tg[0][0], forward, gR, k),
    };
}

/** Twice a closed (u, v) polygon's signed area (positive counterclockwise). */
function polyArea(l: V2[]): number {
    let a = 0;
    for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; a += p[0] * q[1] - q[0] * p[1]; }
    return a;
}

/**
 * A cap's surface: from a rim arc at `gR` along the generator (a whole turn from the ruling at angle `t0`, the
 * way the rim runs) to the apex, and its point `S(u, v)`, in the output's unit.
 */
function capFace(s: Developable & { kind: 'cone' }, fr: RailFrame, t0: number, forward: boolean, gR: number, k: number): { surface: object; host: object; S: (uv: V2) => V3 } {
    const sa = libm.sin(s.halfAngle), ca = libm.cos(s.halfAngle);
    const nrm: V3 = forward ? s.axis : [-s.axis[0], -s.axis[1], -s.axis[2]];
    const ref: V3 = [0, 1, 2].map((i) => libm.cos(t0) * fr.e1[i] + libm.sin(t0) * fr.e2[i]) as V3;
    const bi = cross(nrm, ref);
    const rimCenter: V3 = [0, 1, 2].map((i) => s.apex[i] + gR * ca * s.axis[i]) as V3;
    const railA = { type: 'arc', center: rimCenter.map((x) => x * k), normal: nrm, radius: gR * sa * k, startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: ref };
    const railB = { type: 'segment', a: s.apex.map((x) => x * k), b: s.apex.map((x) => x * k) };
    const S = ([u, v]: V2): V3 => {
        const th = 2 * Math.PI * u, r = gR * sa;
        return [0, 1, 2].map((i) => ((1 - v) * (rimCenter[i] + r * (libm.cos(th) * ref[i] + libm.sin(th) * bi[i])) + v * s.apex[i]) * k) as V3;
    };
    return { surface: { kind: 'trimmed-rail', railA, railB, sourceKind: 'ruled' }, host: { railA, railB }, S };
}

/**
 * Pairs of sides `i < j` of a closed (u, v) polygon that cross, not counting neighbors.
 * @internal
 */
export function uvCrossings(uv: V2[]): [number, number][] {
    const n = uv.length, out: [number, number][] = [];
    const o = (p: V2, q: V2, r: V2): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        const a = uv[i], b = uv[(i + 1) % n], c = uv[j], d = uv[(j + 1) % n];
        if (o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0) out.push([i, j]);
    }
    return out;
}
