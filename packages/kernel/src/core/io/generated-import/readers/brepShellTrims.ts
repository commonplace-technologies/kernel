/**
 * The trims of a joined shell's trimmed face made to meet as the kernel
 * reads them (rule 27(e)), and the probes the import check tests them by
 * (`brepShell`, shared by the `.3dm` and STEP readers). A file's pcurves
 * meet within its tolerance on the surface; the kernel joins them to its
 * own resolution in each direction of the domain, and reads two trims as
 * meeting across a pole only where both are on the pole's side and the
 * vertex between them is the pole.
 * @internal
 */
import { bezierPoint, nurbsDomain, nurbsSurfacePoint } from '../importNurbs';
import type { ImportNurbsSurface, ImportShell, ImportShellTrim, Vec3 } from '../ImportIR';
import { PARAM_RESOLUTION } from '../../../math/tolerances/basis';
import type { TrimChain } from './rhino3dmTrims';
import { SHELL_TRIM_SNAP_REL, TRIM_PROBE_OWN_LINE, TRIM_PROBE_STEP_REL, TRIM_PROBE_TANGENT_STEP } from '../../../math/tolerances/io';
import { hypot2, hypot3 } from '../../../math/hypot';

const dist = (a: readonly number[], b: readonly number[]) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * A loop's trims with the gaps in `(u, v)` between neighbors closed, each
 * pair's ends moved to their midpoint. A loose file's pcurves, one
 * per edge, each fitted to its own edge, meet only within the file's
 * tolerance on the surface; the kernel reads a loop's trims as one closed
 * curve in `(u, v)` (rule 27(e)). A gap is closed only where the surface
 * takes both ends and their midpoint within `fitTol` of each other (not
 * across a seam, where the ends meet in space but the midpoint is on the
 * far side), and not across a pole's collapsed side (`afterPole[k]`: a
 * singular trim stood before trim `k`). Each trim's deviation from its
 * edge is measured afterwards, so the move is paid for in its tolerance,
 * and the file's own trims are kept where one would leave its edge.
 * @internal
 */
export function joinTrims(given: readonly TrimChain[], afterPole: readonly boolean[], s: ImportNurbsSurface, fitTol: number): TrimChain[] {
    const cut = given.map((c) => [...c]);
    const n = cut.length;
    for (let k = 0; k < n; k++) {
        const j = (k + 1) % n;
        if (afterPole[j] || !cut[k].length || !cut[j].length) continue;
        const pa = cut[k][cut[k].length - 1].controls[3], pb = cut[j][0].controls[0];
        if (pa[0] === pb[0] && pa[1] === pb[1]) continue;
        const mid: Vec3 = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2];
        const sa = nurbsSurfacePoint(s, pa[0], pa[1]), sb = nurbsSurfacePoint(s, pb[0], pb[1]), sm = nurbsSurfacePoint(s, mid[0], mid[1]);
        if (!(dist(sa, sb) <= fitTol && dist(sa, sm) <= fitTol && dist(sb, sm) <= fitTol)) continue;
        // A piece that is one point (where a chain was cut at its own joint) moves whole, and stays one point.
        const point = (z: TrimChain[number]) => z.controls.every((q) => q[0] === z.controls[0][0] && q[1] === z.controls[0][1]);
        const last = cut[k].length - 1, z = cut[k][last];
        cut[k][last] = { ...z, controls: point(z) ? [mid, mid, mid, mid] : [z.controls[0], z.controls[1], z.controls[2], mid] };
        const y = cut[j][0];
        cut[j][0] = { ...y, controls: point(y) ? [mid, mid, mid, mid] : [mid, y.controls[1], y.controls[2], y.controls[3]] };
    }
    return cut;
}

/**
 * Whether a closed loop of trims crosses itself in `(u, v)`, read at 16
 * points a piece.
 * @internal
 */
export function chainCrosses(loop: TrimChain): boolean {
    const p = loop.flatMap((z) => Array.from({ length: 16 }, (_, i) => bezierPoint(z, i / 16)));
    const n = p.length, side = (a: Vec3, b: Vec3, c: Vec3) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (let i = 0; i + 2 < n; i++) for (let j = i + 2; j < n - (i ? 0 : 1); j++) {
        const a = p[i], b = p[i + 1], c = p[j], d = p[(j + 1) % n];
        if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
    return false;
}

/** The probes a trimmed face is checked by, at most this many. */
const MAX_PROBES = 16;

/**
 * Points beside a face's trims in `(u, v)`, a small step either side of
 * each trim's middle: the left one inside the face, the right one outside
 * (openNURBS: the face lies to the left of every trim, outer loop and
 * inner alike). A point nearer another trim than half its step is skipped,
 * and so is one whose step crosses a trim: past its own a hair from its
 * middle, or any other from the middle on (a sliver between two edges
 * that run a hair apart, or on one line in `(u, v)`).
 * @internal
 */
export function trimProbes(loops: TrimChain[], s: ImportNurbsSurface): { uv: [number, number]; inside: boolean }[] {
    const [u0, u1, v0, v1] = nurbsDomain(s);
    const step = TRIM_PROBE_STEP_REL * hypot2(u1 - u0, v1 - v0);
    const poly: [number, number][][] = loops.map((l) => l.flatMap((z) => Array.from({ length: 16 }, (_, i) => { const q = bezierPoint(z, i / 16); return [q[0], q[1]] as [number, number]; })));
    const near = (q: [number, number], skip: [number, number]) => poly.some((ring) => ring.some((a, i) => {
        const b = ring[(i + 1) % ring.length];
        if (a === skip || b === skip) return false;
        const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
        return hypot2(q[0] - a[0] - dx * t, q[1] - a[1] - dy * t) < step / 2;
    }));
    // Whether the step from a trim's middle to its probe crosses a trim: a strip narrower than the step (a
    // thread's flank between two helices) puts the probe past the trim across it, on the wrong side.
    // A crossing past the probe's own piece counts from the middle on: a trim running a hair beside it (a
    // sliver between two edges) is crossed there.
    const crosses = (m: [number, number], q: [number, number], own: [number, number]) => poly.some((ring, r) => ring.some((a, i) => {
        const b = ring[(i + 1) % ring.length];
        const from = r === own[0] && Math.floor(i / 16) === own[1] ? TRIM_PROBE_OWN_LINE : 0;
        const rx = q[0] - m[0], ry = q[1] - m[1], sx = b[0] - a[0], sy = b[1] - a[1];
        const den = rx * sy - ry * sx;
        if (den === 0) return false;
        const t = ((a[0] - m[0]) * sy - (a[1] - m[1]) * sx) / den, u = ((a[0] - m[0]) * ry - (a[1] - m[1]) * rx) / den;
        // Past the trim's own line at the middle (a hair from it) or any other from it, within the step, on the segment.
        return (from ? t > from : t >= 0) && t <= 1 && u >= 0 && u <= 1;
    }));
    // Whether ring `r`'s segment `i` is of piece `zi` of loop `li` (16 to a piece).
    const own = (r: number, i: number, li: number, zi: number) => r === li && Math.floor(i / 16) === zi;
    const besideOther = (m: [number, number], li: number, zi: number) => poly.some((ring, r) => ring.some((a, i) => {
        if (own(r, i, li, zi)) return false;
        const b = ring[(i + 1) % ring.length];
        const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((m[0] - a[0]) * dx + (m[1] - a[1]) * dy) / l2)) : 0;
        return hypot2(m[0] - a[0] - dx * t, m[1] - a[1] - dy * t) < step;
    }));
    // A crossing within its first or last sixteenth is where it meets its neighbors, not across it.
    const crossedBy = (z: TrimChain[number], li: number, zi: number) => {
        const pts = Array.from({ length: 17 }, (_, i) => { const q = bezierPoint(z, i / 16); return [q[0], q[1]] as [number, number]; });
        return pts.slice(1, 15).some((p, k) => {
            const q = pts[k + 2];
            return poly.some((ring, r) => ring.some((a, i) => {
                if (own(r, i, li, zi)) return false;
                const b = ring[(i + 1) % ring.length];
                const rx = q[0] - p[0], ry = q[1] - p[1], sx = b[0] - a[0], sy = b[1] - a[1];
                const den = rx * sy - ry * sx;
                if (den === 0) return false;
                const t = ((a[0] - p[0]) * sy - (a[1] - p[1]) * sx) / den, u = ((a[0] - p[0]) * ry - (a[1] - p[1]) * rx) / den;
                return t >= 0 && t <= 1 && u >= 0 && u <= 1;
            }));
        });
    };
    const out: { uv: [number, number]; inside: boolean }[] = [];
    for (const [li, l] of loops.entries()) for (const [zi, z] of l.entries()) {
        if (out.length >= MAX_PROBES) return out;
        // A piece shorter than the probes' step (a sliver where a chain was cut a hair from its own joint) has no side to probe.
        const span = z.controls.reduce((n, q, i) => (i ? n + hypot2(q[0] - z.controls[i - 1][0], q[1] - z.controls[i - 1][1]) : 0), 0);
        if (!(span > step)) continue;
        // Nor does one that doubles back on itself (its controls run more than twice its chord): its tangent at
        // its middle says nothing of which side the face is on (a pcurve swinging across a nearly collapsed side
        // of its surface, where a swing in `u` is no length on the surface: ABC 00062635).
        const c0 = z.controls[0], c3 = z.controls[3];
        if (span > 2 * hypot2(c3[0] - c0[0], c3[1] - c0[1])) continue;
        const a = bezierPoint(z, 0.5 - TRIM_PROBE_TANGENT_STEP), b = bezierPoint(z, 0.5 + TRIM_PROBE_TANGENT_STEP), m = bezierPoint(z, 0.5);
        const dx = b[0] - a[0], dy = b[1] - a[1], d = hypot2(dx, dy);
        if (!(d > 0)) continue;
        const nx = -dy / d, ny = dx / d;
        const mid: [number, number] = [m[0], m[1]];
        // Nor does one another trim runs beside or across: within a step of its middle (two edges a hair apart
        // in (u, v), a slit: ABC 00072932), or crossing it (a pcurve that loops past its neighbor's at their
        // vertex: ABC 00074482). Which side the face is on there is not the side the trim's tangent says.
        if (besideOther(mid, li, zi) || crossedBy(z, li, zi)) continue;
        for (const [sign, inside] of [[1, true], [-1, false]] as const) {
            const q: [number, number] = [m[0] + sign * step * nx, m[1] + sign * step * ny];
            if (q[0] < u0 || q[0] > u1 || q[1] < v0 || q[1] > v1 || near(q, mid) || crosses(mid, q, [li, zi])) continue;
            out.push({ uv: q, inside });
        }
    }
    return out;
}

/**
 * A trimmed face's fitted trims (one loop's) made to meet: each piece
 * that is one point dropped, each control a rounding past a side put on
 * it, each piece started where the last one ends, each end a hair off a
 * pole's side put on it. A move the surface sees is paid for in the
 * trim's tolerance.
 * @internal
 */
export function closeTrimGaps(ts: ImportShellTrim[], s: ImportNurbsSurface, fitTol: number): void {
    // Each trim starts exactly where the one before it ends (and each piece where the last one did), when
    // they are that near: a fitted trim meets its neighbor to the reader's resolution, the kernel checks to its own.
    const [du0, du1, dv0, dv1] = nurbsDomain(s);
    const snapU = SHELL_TRIM_SNAP_REL * (du1 - du0), snapV = SHELL_TRIM_SNAP_REL * (dv1 - dv0);
    // A piece that is one point in (u, v) (a cut at a vertex its trim already ends at) is dropped from a trim
    // that has others: it carries nothing, and a search for the nearest point along the trim stalls on it.
    // A run of them at an end can reach farther on the surface than any one (a thread's long, thin domain): the
    // trim's end moves that far off its corner, and its tolerance takes it (ABC 00061595).
    const S = (q: readonly number[]) => nurbsSurfacePoint(s, q[0], q[1]);
    for (const t of ts) {
        const kept = t.pieces.filter((z) => !z.controls.every((q) => Math.abs(q[0] - z.controls[0][0]) <= snapU && Math.abs(q[1] - z.controls[0][1]) <= snapV));
        if (kept.length && kept.length < t.pieces.length) {
            const moved = Math.max(dist(S(t.pieces[0].controls[0]), S(kept[0].controls[0])), dist(S(t.pieces[t.pieces.length - 1].controls[3]), S(kept[kept.length - 1].controls[3])));
            t.pieces = kept;
            t.tolerance += moved;
        }
        // A control past a side by no more than that (rounding in a cut or an inversion) is put on it.
        for (const z of t.pieces) z.controls = z.controls.map((q) => [
            q[0] < du0 && q[0] >= du0 - snapU ? du0 : q[0] > du1 && q[0] <= du1 + snapU ? du1 : q[0],
            q[1] < dv0 && q[1] >= dv0 - snapV ? dv0 : q[1] > dv1 && q[1] <= dv1 + snapV ? dv1 : q[1],
        ]) as typeof z.controls;
    }
    // Each piece starts where the last one ends, where they are one point on the surface (within the fit
    // tolerance) a hair apart in `(u, v)` (within the probes' step): the import check accepts such a gap, but
    // the kernel checks each direction against its own side, so on a domain far longer one way than the
    // other (a band whose `v` runs a few thousandths against a `u` of one) it is still open there. The start
    // is moved onto the end, and its trim's tolerance takes what that moves its image on the surface.
    const reach = TRIM_PROBE_STEP_REL * hypot2(du1 - du0, dv1 - dv0);
    const pieces = ts.flatMap((t) => t.pieces.map((z) => ({ z, t })));
    for (let k = 0; k < pieces.length; k++) {
        const a = pieces[(k - 1 + pieces.length) % pieces.length].z.controls[3], { z, t } = pieces[k], b = z.controls[0];
        if (a === b) continue;
        // Snapped (its move on the surface paid for too: after a run dropped above, it can be more than a hair).
        if (Math.abs(a[0] - b[0]) <= snapU && Math.abs(a[1] - b[1]) <= snapV) { t.tolerance += dist(S(a), S(b)); z.controls[0] = [a[0], a[1]]; continue; }
        if (!(hypot2(a[0] - b[0], a[1] - b[1]) <= reach)) continue;
        const d = dist(nurbsSurfacePoint(s, a[0], a[1]), nurbsSurfacePoint(s, b[0], b[1]));
        if (!(d <= fitTol)) continue;
        t.tolerance += d;
        z.controls[0] = [a[0], a[1]];
    }
    // A trim's end a hair off a pole's side (the side of the surface that is one point) is put on it: the
    // kernel reads two trims as meeting across a pole only where both ends are on its side.
    for (const v of poleSides(s)) for (const t of ts) {
        const first = t.pieces[0], last = t.pieces[t.pieces.length - 1];
        for (const [z, i] of [[first, 0], [last, 3]] as const) {
            const q = z.controls[i];
            if (q[1] === v || !(Math.abs(q[1] - v) <= TRIM_PROBE_STEP_REL * (dv1 - dv0))) continue;
            const d = dist(nurbsSurfacePoint(s, q[0], q[1]), nurbsSurfacePoint(s, q[0], v));
            if (!(d <= fitTol)) continue;
            t.tolerance += d;
            z.controls[i] = [q[0], v];
        }
    }
}

/**
 * The vertices `verts` of a trimmed face put on its surface's pole where
 * they are within `tol` of it, the edges of `out` that end there with
 * them.
 * @internal
 */
export function putVerticesOnPoles(s: ImportNurbsSurface, verts: readonly number[], out: Omit<ImportShell, 'fallback'>, tol: number): void {
    const [, , dv0, dv1] = nurbsDomain(s);
    // A vertex a hair off a pole (a cone's apex, read from the file a few 1e-11 off the axis), within the shell's tolerance, is put on it:
    // the kernel reads two trims as meeting across a pole only at a vertex there to its own resolution.
    for (const j of [0, s.countV - 1]) {
        if (!poleSides(s).includes(j ? dv1 : dv0)) continue;
        const pole = s.controls[j];
        for (const w of verts) {
            if (out.vertices[w] === pole || !(dist(out.vertices[w], pole) <= tol)) continue;
            out.vertices[w] = [pole[0], pole[1], pole[2]];
            // Its edges' curves end there too.
            for (const e of out.edges) if (e.bezier && (e.from === w || e.to === w)) {
                const c = e.bezier.controls;
                e.bezier = { ...e.bezier, controls: c.map((q, i) => ((i === 0 && e.from === w) || (i === c.length - 1 && e.to === w) ? [pole[0], pole[1], pole[2]] : q)) };
            }
        }
    }
}

/**
 * Does an edge of the loops `loops` run along the `v`-side `j` of `s`'s net, from one
 * corner to the other, between vertices farther apart than `apart`, its curve (`edges`)
 * staying by the side all the way? Then the side has length, and is not a pole however
 * near its controls lie (ABC 00067825: a fillet 25 µm across, the side within the
 * surface's closure tolerance `near`). An edge that only ends at the two corners and
 * runs across the face says nothing of the side.
 * @internal
 */
export function edgeAlongVSide(
    s: ImportNurbsSurface, j: number, loops: readonly { trims: readonly { edge: number; sv: number; ev: number }[] }[],
    edges: readonly { domain: number[]; pointAt(t: number): number[] }[], vertices: readonly Vec3[], near: number, apart: number,
): boolean {
    const p = s.controls[j], q = s.controls[(s.countU - 1) * s.countV + j];
    if (!(dist(p, q) > apart)) return false;
    const bySide = (x: readonly number[]) => Math.min(dist(x, p), dist(x, q)) <= near;
    const staysBy = (e: number) => {
        const c = edges[e], [t0, t1] = [c.domain[0], c.domain[c.domain.length - 1]];
        for (let k = 0; k <= SIDE_EDGE_SAMPLES; k++) if (!bySide(c.pointAt(t0 + (t1 - t0) * k / SIDE_EDGE_SAMPLES))) return false;
        return true;
    };
    return loops.some((l) => l.trims.some(({ edge, sv, ev }) => {
        if (edge < 0 || sv < 0 || ev < 0) return false;
        const a = vertices[sv], b = vertices[ev];
        return dist(a, b) > apart && ((dist(a, p) <= near && dist(b, q) <= near) || (dist(a, q) <= near && dist(b, p) <= near)) && staysBy(edge);
    }));
}

/** How many pieces {@link edgeAlongVSide} cuts an edge into to see that it stays by the side. */
const SIDE_EDGE_SAMPLES = 16;

/**
 * The `v`-sides of the surface whose row of controls is one point (its poles), as `v` values.
 * @internal
 */
export function poleSides(s: ImportNurbsSurface): number[] {
    const [, , v0, v1] = nurbsDomain(s);
    return ([[0, v0], [s.countV - 1, v1]] as const).filter(([j]) => {
        const c = s.controls[j];
        for (let i = 1; i < s.countU; i++) {
            const q = s.controls[i * s.countV + j];
            if (q[0] !== c[0] || q[1] !== c[1] || q[2] !== c[2]) return false;
        }
        return true;
    }).map(([, v]) => v);
}

/**
 * Does a `v`-side of the surface's net collapse to one point (a pole, written exactly by the reader)?
 * @internal
 */
export function hasVPole(s: ImportNurbsSurface): boolean {
    return [0, s.countV - 1].some((j) => {
        const c = s.controls[j];
        for (let i = 1; i < s.countU; i++) {
            const q = s.controls[i * s.countV + j];
            if (q[0] !== c[0] || q[1] !== c[1] || q[2] !== c[2]) return false;
        }
        return true;
    });
}

/** Points sampled along each Bézier piece of a chain in `(u, v)`. */
const SEAM_CROSS_SAMPLES = 16;

/**
 * Whether another trim of a loop crosses one of its own seams in `(u, v)`:
 * an edge the loop runs both ways (`seam(i)` is true of its trims), whose
 * trim another of the loop's trims passes through, not only touches at an
 * end. The loop is then no closed curve across that seam (a thread run on
 * past the seam of a chamfer's cone, ABC 00067941: the loop cut along the
 * seam crosses itself, and the face is pinched there); read with the seam
 * let go, it is a band bounded by its loops alone.
 * @internal
 */
export function seamCrossed(chains: readonly TrimChain[], seam: (i: number) => boolean): boolean {
    const poly = (c: TrimChain) => c.flatMap((z, k) => Array.from({ length: SEAM_CROSS_SAMPLES + (k === c.length - 1 ? 1 : 0) }, (_, i) => bezierPoint(z, i / SEAM_CROSS_SAMPLES)));
    const lines = chains.map(poly), all = lines.flat();
    // A point within resolution of a chain's end (in each direction of the domain) is that end: a touch, not a crossing.
    const span = [0, 1].map((k) => { let lo = Infinity, hi = -Infinity; for (const p of all) { lo = Math.min(lo, p[k]); hi = Math.max(hi, p[k]); } return (hi - lo) * PARAM_RESOLUTION; });
    const ends = lines.flatMap((l) => [l[0], l[l.length - 1]]);
    const atEnd = (x: number[]) => ends.some((e) => Math.abs(e[0] - x[0]) <= span[0] && Math.abs(e[1] - x[1]) <= span[1]);
    // Segment `a` of `P` and segment `c` of `Q` meet at a point that is no chain's end.
    const meet = (P: Vec3[], a: number, Q: Vec3[], c: number) => {
        const [p, r, q, w] = [P[a], P[a + 1], Q[c], Q[c + 1]];
        const ex = r[0] - p[0], ey = r[1] - p[1], fx = w[0] - q[0], fy = w[1] - q[1];
        const den = ex * fy - ey * fx;
        if (den === 0) return false;
        const t = ((q[0] - p[0]) * fy - (q[1] - p[1]) * fx) / den, u = ((q[0] - p[0]) * ey - (q[1] - p[1]) * ex) / den;
        return t >= 0 && t <= 1 && u >= 0 && u <= 1 && !atEnd([p[0] + t * ex, p[1] + t * ey]);
    };
    for (let i = 0; i < chains.length; i++) {
        if (!seam(i)) continue;
        const s = lines[i];
        for (let j = 0; j < chains.length; j++) {
            if (seam(j)) continue;
            const o = lines[j];
            for (let a = 0; a + 1 < s.length; a++) for (let b = 0; b + 1 < o.length; b++) if (meet(s, a, o, b)) return true;
        }
    }
    return false;
}

/**
 * Whether each loop of chains closes as it runs in coordinate `k` of
 * `(u, v)` (0 for `u`, 1 for `v`): no step from one trim's end to the next
 * one's start of half the closed direction's `period` or more, so no loop
 * winds round that direction or crosses its seam.
 * @internal
 */
export function loopsCloseIn(loops: readonly (readonly TrimChain[])[], k: 0 | 1, period: number): boolean {
    for (const l of loops) {
        const live = l.filter((c) => c.length);
        for (let i = 0; i < live.length; i++) {
            const a = live[i][live[i].length - 1].controls[3], b = live[(i + 1) % live.length][0].controls[0];
            if (Math.abs(a[k] - b[k]) >= period / 2) return false;
        }
    }
    return true;
}

/**
 * How far a chain runs in `(u, v)`: the lengths of its pieces' chords.
 * @internal
 */
export function chainRun(chain: TrimChain): number {
    return chain.reduce((n, z) => n + hypot2(z.controls[3][0] - z.controls[0][0], z.controls[3][1] - z.controls[0][1]), 0);
}
