/**
 * The layer order of a flat-folded sheet, and whether it
 * has one. Folded flat, a sheet's panels lie in one plane and coincide;
 * which lies on which is not in their positions. It is decided by the
 * creases (Jason Ku's Flat-Folder; Demaine and O'Rourke, *Geometric
 * Folding Algorithms*, ch. 12): one variable per pair of overlapping
 * panels, "which is above", and these constraints on them:
 *
 * - **Mountain and valley.** Across a crease folded shut, a valley lays
 *   each panel on the other's front, a mountain on its back.
 * - **Taco and tortilla.** A panel that lies across the line of a crease
 *   folded shut does not lie between that crease's two panels (it would
 *   have to pass through the fold); nor does a panel joined, across the
 *   same line, by a crease left flat.
 * - **Taco and taco.** Two creases folded shut on the same line, their
 *   panels on the same side of it, nest or stand apart: neither pair
 *   lies half inside the other.
 * - **Tortilla and tortilla.** Two flat creases on the same line: the
 *   panels either side of one lie on those either side of the other in
 *   the same order.
 * - **Transitivity.** Three panels over one place have no cycle.
 *
 * Unit propagation (generalized arc consistency over each constraint's
 * table), then search with a step budget. The answer is an order for
 * every overlapping pair, `not-flat-foldable` with the creases whose
 * constraints conflicted, or `undecided` when the budget ran out: never a
 * wrong order. Global flat-foldability is NP-hard (Bern and Hayes 1996),
 * which is why the budget exists; real patterns decide by propagation.
 *
 * Nothing is stored: the order is derived from the sheet on demand
 * (ADR-091).
 *
 * @module
 */
import earcut from 'earcut';
import type { FoldSheet } from './FoldSheet';
import { MOUNTAIN_SIGN } from './FoldSheet';
import { FOLD_CONTACT_GAP, FOLD_CONTACT_SHRINK, FOLD_OVERLAP_REL, FOLD_STEP_ANGLE } from '../math/tolerances/folding';
import { TINY } from '../math/tolerances/basis';
import { hypot2, hypot3 } from '../math/hypot';

/**
 * A layer order, or why there is none.
 * @internal
 */
export type LayerOrderResult =
    /**
     * `above` holds, for each pair of overlapping panels (key `"i,j"`,
     * `i < j`), the panel on top, seen from the ground panel's front.
     */
    | { readonly verdict: 'order'; readonly above: ReadonlyMap<string, number>; readonly steps: number }
    /** No order exists; `creases` are those whose constraints conflicted. */
    | { readonly verdict: 'not-flat-foldable'; readonly creases: readonly number[]; readonly steps: number }
    /** The budget ran out before an order was found or ruled out. */
    | { readonly verdict: 'undecided'; readonly steps: number }
    /** The sheet is not folded flat: a crease is neither flat nor shut, or a panel leaves the plane. */
    | { readonly verdict: 'not-flat' };

/**
 * How many constraint revisions the search may make before it says
 * `undecided`. A count, not a tolerance.
 * @internal
 */
export const LAYER_ORDER_BUDGET = 200_000;

/**
 * The most panels the Fold tool and `FoldChecks.checkFlatFold` order layers
 * for: the overlap pairs grow as the square of the panels, the triples
 * as the cube. A count, not a tolerance.
 * @internal
 */
export const LAYER_CHECK_MAX_PANELS = 400;

type P2 = readonly [number, number];

/** A constraint: a table of the value tuples its pair variables may take (0: lower index above, 1: higher above). */
interface Constraint {
    readonly vars: readonly number[];
    readonly tuples: readonly (readonly number[])[];
    readonly creases: readonly number[];
}

/**
 * What else {@link layerOrder} may be told.
 * @internal
 */
export interface LayerOrderOptions {
    /** Constraint revisions before `undecided` (default {@link LAYER_ORDER_BUDGET}). */
    readonly budget?: number;
    /** The direction "above" means, a unit vector normal to the plane (default the ground panel's front). */
    readonly up?: readonly [number, number, number];
    /**
     * Shut creases whose sign is not given: they keep their two panels
     * folded on one another (taco constraints) but say nothing of which
     * lies on which. The order found then says which way each was folded.
     */
    readonly free?: ReadonlySet<number>;
    /** Pairs whose order is known: key `"i,j"` (`i < j`), value the panel on top. Pairs that do not overlap are ignored. */
    readonly fixed?: ReadonlyMap<string, number>;
}

/**
 * The layer order of `sheet` folded flat at `positions` (3 per vertex)
 * with crease angles `angles` (radians, one per crease), seen from
 * panel `ground`'s front (or from `options.up`).
 * @internal
 */
export function layerOrder(
    sheet: FoldSheet,
    positions: Float64Array,
    angles: Float64Array,
    ground: number,
    options: LayerOrderOptions = {},
): LayerOrderResult {
    const n = sheet.panelIds.length;
    const shut = sheet.creases.map((_, c) => Math.abs(Math.abs(angles[c]) - Math.PI) <= FOLD_STEP_ANGLE);
    if (sheet.creases.some((_, c) => !shut[c] && Math.abs(angles[c]) > FOLD_STEP_ANGLE)) return { verdict: 'not-flat' };

    // The plane: the ground panel's, its front up.
    const up = options.up ? [...options.up] : newell(positions, sheet.panelVertices[ground]);
    const o = sheet.panelVertices[ground][0];
    const origin = [positions[o * 3], positions[o * 3 + 1], positions[o * 3 + 2]];
    const gap = FOLD_CONTACT_GAP * sheet.scale;
    for (let v = 0; v < positions.length / 3; v++) {
        const h = (positions[v * 3] - origin[0]) * up[0] + (positions[v * 3 + 1] - origin[1]) * up[1] + (positions[v * 3 + 2] - origin[2]) * up[2];
        if (Math.abs(h) > gap) return { verdict: 'not-flat' };
    }
    const u = axisAcross(up);
    const w: [number, number, number] = [up[1] * u[2] - up[2] * u[1], up[2] * u[0] - up[0] * u[2], up[0] * u[1] - up[1] * u[0]];
    const at = (v: number): P2 => {
        const x = positions[v * 3] - origin[0], y = positions[v * 3 + 1] - origin[1], z = positions[v * 3 + 2] - origin[2];
        return [x * u[0] + y * u[1] + z * u[2], x * w[0] + y * w[1] + z * w[2]];
    };
    // Each panel's front: up (+1) or down (−1).
    const facing = sheet.panelVertices.map((loop) => {
        const m = newell(positions, loop);
        return m[0] * up[0] + m[1] * up[1] + m[2] * up[2] >= 0 ? 1 : -1;
    });
    const tris = sheet.panelVertices.map((loop, p) => triangles(loop, sheet.panelHoles?.[p] ?? [], at));
    const boxes = tris.map(boxOf);
    const minArea = FOLD_OVERLAP_REL * sheet.scale * sheet.scale;

    // Overlapping pairs, each a variable, with the convex pieces they share.
    const varOf = new Map<string, number>();
    const pieces: P2[][][] = [];
    const pairOf: [number, number][] = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        if (!boxesMeet(boxes[i], boxes[j])) continue;
        const shared: P2[][] = [];
        for (const a of tris[i]) for (const b of tris[j]) {
            const c = clipConvex(a, b);
            if (c.length >= 3 && area(c) > minArea) shared.push(c);
        }
        if (!shared.length) continue;
        varOf.set(`${i},${j}`, pairOf.length);
        pairOf.push([i, j]);
        pieces.push(shared);
    }
    const pairVar = (a: number, b: number) => varOf.get(a < b ? `${a},${b}` : `${b},${a}`);
    const constraints: Constraint[] = [];
    /** A constraint on the panels `ps` from the orders of them (bottom to top) `allowed` keeps; skipped unless every pair overlaps. */
    const ordering = (ps: readonly number[], allowed: (rank: ReadonlyMap<number, number>) => boolean, creases: readonly number[]) => {
        const vars: number[] = [];
        const pairs: [number, number][] = [];
        for (let x = 0; x < ps.length; x++) for (let y = x + 1; y < ps.length; y++) {
            const v = pairVar(ps[x], ps[y]);
            if (v === undefined) return;
            vars.push(v);
            pairs.push(pairOf[v]);
        }
        const tuples = new Map<string, number[]>();
        for (const perm of permutations(ps)) {
            const rank = new Map(perm.map((p, k) => [p, k]));
            if (!allowed(rank)) continue;
            const t = pairs.map(([i, j]) => (rank.get(i)! > rank.get(j)! ? 0 : 1));
            tuples.set(t.join(), t);
        }
        constraints.push({ vars, tuples: [...tuples.values()], creases });
    };

    // Mountain and valley: across a shut crease, a valley lays each panel on the other's front.
    const fixed = new Map<number, number>();
    const fixedBy = new Map<number, number>();
    for (const [key, top] of options.fixed ?? []) {
        const [i, j] = key.split(',').map(Number);
        const v = pairVar(i, j);
        if (v !== undefined) fixed.set(v, top === pairOf[v][0] ? 0 : 1);
    }
    for (let c = 0; c < sheet.creases.length; c++) {
        if (!shut[c] || options.free?.has(c)) continue;
        const { out: a, in: b } = sheet.creases[c];
        const v = pairVar(a, b);
        if (v === undefined) continue;
        const valley = Math.sign(angles[c]) === -MOUNTAIN_SIGN;
        // b above a when a faces up and b is on a's front (valley), or a faces down and b is on its back.
        const bAbove = (facing[a] > 0) === valley;
        const top = bAbove ? b : a;
        const value = top === pairOf[v][0] ? 0 : 1;
        if (fixed.has(v) && fixed.get(v) !== value) return { verdict: 'not-flat-foldable', creases: fixedBy.has(v) ? [fixedBy.get(v)!, c] : [c], steps: 0 };
        fixed.set(v, value);
        fixedBy.set(v, c);
    }

    // The creases as segments in the plane, with the side their panels lie on.
    const lineTol = gap;
    const seg = sheet.creases.map((c) => [at(c.start), at(c.end)] as const);
    // Which side of crease `c`'s line panel `p` lies on. Two collinear
    // creases may run opposite ways: compare sides against ONE line.
    const side = (c: number, p: number) => {
        const [s, e] = seg[c];
        const m = centroid(tris[p]);
        return Math.sign((e[0] - s[0]) * (m[1] - s[1]) - (e[1] - s[1]) * (m[0] - s[0]));
    };
    const between = (rank: ReadonlyMap<number, number>, a: number, b: number, k: number) => {
        const lo = Math.min(rank.get(a)!, rank.get(b)!), hi = Math.max(rank.get(a)!, rank.get(b)!);
        return rank.get(k)! > lo && rank.get(k)! < hi;
    };
    const shrink = FOLD_CONTACT_SHRINK * sheet.scale;
    for (let c = 0; c < sheet.creases.length; c++) {
        const { out: a, in: b } = sheet.creases[c];
        if (shut[c]) {
            // Taco and tortilla: a panel lying across the crease's line.
            for (let k = 0; k < n; k++) {
                if (k === a || k === b) continue;
                if (crossesInside(seg[c], tris[k], lineTol, shrink)) ordering([a, b, k], (r) => !between(r, a, b, k), [c]);
            }
        }
        for (let d = c + 1; d < sheet.creases.length; d++) {
            if (!collinearOverlap(seg[c], seg[d], lineTol)) continue;
            const { out: x, in: y } = sheet.creases[d];
            if (new Set([a, b, x, y]).size < 4) continue;
            if (shut[c] && shut[d]) {
                // Taco and taco, when their panels lie on the same side.
                if (side(c, a) !== side(c, x)) continue;
                ordering([a, b, x, y], (r) => between(r, a, b, x) === between(r, a, b, y) && between(r, x, y, a) === between(r, x, y, b), [c, d]);
            } else if (shut[c] !== shut[d]) {
                // Taco and a flat crease: the flat crease's panel on the taco's side does not lie inside it.
                const [t, f] = shut[c] ? [c, d] : [d, c];
                const { out: ta, in: tb } = sheet.creases[t];
                const { out: fa, in: fb } = sheet.creases[f];
                const k = side(t, fa) === side(t, ta) ? fa : fb;
                ordering([ta, tb, k], (r) => !between(r, ta, tb, k), [c, d]);
            } else {
                // Tortilla and tortilla: the same order either side of the line.
                const [p, q] = side(c, a) === side(c, x) ? [x, y] : [y, x];
                const v1 = pairVar(a, p), v2 = pairVar(b, q);
                if (v1 === undefined || v2 === undefined) continue;
                const same = (pairOf[v1][0] === a) === (pairOf[v2][0] === b);
                constraints.push({ vars: [v1, v2], tuples: same ? [[0, 0], [1, 1]] : [[0, 1], [1, 0]], creases: [c, d] });
            }
        }
    }

    // Transitivity: three panels over one place.
    for (let v = 0; v < pairOf.length; v++) {
        const [i, j] = pairOf[v];
        for (let k = j + 1; k < n; k++) {
            const vik = pairVar(i, k), vjk = pairVar(j, k);
            if (vik === undefined || vjk === undefined) continue;
            const common = pieces[v].some((piece) => tris[k].some((t) => {
                const c = clipConvex(piece, t);
                return c.length >= 3 && area(c) > minArea;
            }));
            if (common) ordering([i, j, k], () => true, []);
        }
    }

    return solve(pairOf, constraints, fixed, options.budget ?? LAYER_ORDER_BUDGET);
}

/** Propagate, then search. */
function solve(pairOf: readonly [number, number][], constraints: readonly Constraint[], fixed: ReadonlyMap<number, number>, budget: number): LayerOrderResult {
    const count = pairOf.length;
    const domain = new Uint8Array(count).fill(3); // bit 0: value 0 possible; bit 1: value 1
    const watching: number[][] = Array.from({ length: count }, () => []);
    constraints.forEach((k, i) => { for (const v of k.vars) watching[v].push(i); });
    let steps = 0;
    const blamed = new Set<number>();
    const trail: [number, number][] = [];
    const set = (v: number, d: number) => { trail.push([v, domain[v]]); domain[v] = d; };

    /** Generalized arc consistency from `queue`; false on a wipe-out. */
    const propagate = (queue: number[]): boolean | 'budget' => {
        const queued = new Uint8Array(constraints.length);
        for (const q of queue) queued[q] = 1;
        while (queue.length) {
            if (++steps > budget) return 'budget';
            const ci = queue.pop()!;
            queued[ci] = 0;
            const k = constraints[ci];
            const support = new Uint8Array(k.vars.length);
            for (const t of k.tuples) {
                if (t.every((x, m) => domain[k.vars[m]] & (1 << x))) t.forEach((x, m) => { support[m] |= 1 << x; });
            }
            for (let m = 0; m < k.vars.length; m++) {
                const v = k.vars[m];
                const d = domain[v] & support[m];
                if (d === domain[v]) continue;
                if (d === 0) { for (const c of k.creases) blamed.add(c); return false; }
                set(v, d);
                for (const w of watching[v]) if (w !== ci && !queued[w]) { queued[w] = 1; queue.push(w); }
            }
        }
        return true;
    };
    const undo = (to: number) => { while (trail.length > to) { const [v, d] = trail.pop()!; domain[v] = d; } };

    for (const [v, value] of fixed) set(v, 1 << value);
    const root = propagate(constraints.map((_, i) => i));
    if (root === 'budget') return { verdict: 'undecided', steps };
    if (!root) return { verdict: 'not-flat-foldable', creases: [...blamed].sort((a, b) => a - b), steps };

    // Depth-first search, the most constrained open pair first.
    const order = [...Array(count).keys()].sort((a, b) => watching[b].length - watching[a].length);
    const search = (): boolean | 'budget' => {
        const v = order.find((x) => domain[x] === 3);
        if (v === undefined) return true;
        for (const value of [0, 1]) {
            const mark = trail.length;
            set(v, 1 << value);
            const r = propagate([...watching[v]]);
            if (r === 'budget') return 'budget';
            if (r) {
                const deeper = search();
                if (deeper) return deeper;
            }
            undo(mark);
        }
        return false;
    };
    const found = search();
    if (found === 'budget') return { verdict: 'undecided', steps };
    if (!found) return { verdict: 'not-flat-foldable', creases: [...blamed].sort((a, b) => a - b), steps };
    const above = new Map<string, number>();
    pairOf.forEach(([i, j], v) => above.set(`${i},${j}`, domain[v] === 1 ? i : j));
    return { verdict: 'order', above, steps };
}

// ── Plane geometry ──────────────────────────────────────────────────────

function newell(p: Float64Array, loop: readonly number[]): [number, number, number] {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < loop.length; k++) {
        const a = loop[k] * 3, b = loop[(k + 1) % loop.length] * 3;
        x += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
        y += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
        z += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
    }
    const l = hypot3(x, y, z) || 1;
    return [x / l, y / l, z / l];
}

/** A unit axis across `n`. */
function axisAcross(n: readonly number[]): [number, number, number] {
    const a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const d = a[0] * n[0] + a[1] * n[1] + a[2] * n[2];
    const x = a[0] - d * n[0], y = a[1] - d * n[1], z = a[2] - d * n[2];
    const l = hypot3(x, y, z);
    return [x / l, y / l, z / l];
}

/** A panel's triangles in the plane, each counter-clockwise. */
function triangles(outline: readonly number[], holes: readonly (readonly number[])[], at: (v: number) => P2): P2[][] {
    const all = [...outline];
    const starts: number[] = [];
    for (const h of holes) { starts.push(all.length); all.push(...h); }
    const pts = all.map(at);
    const idx = earcut(pts.flat(), starts.length ? starts : undefined);
    const out: P2[][] = [];
    for (let t = 0; t < idx.length; t += 3) {
        const tri = [pts[idx[t]], pts[idx[t + 1]], pts[idx[t + 2]]];
        out.push(area(tri) < 0 ? tri.reverse() : tri);
    }
    return out;
}

function area(poly: readonly P2[]): number {
    let s = 0;
    for (let k = 0; k < poly.length; k++) {
        const a = poly[k], b = poly[(k + 1) % poly.length];
        s += a[0] * b[1] - b[0] * a[1];
    }
    return s / 2;
}

/** Sutherland–Hodgman: `subject` clipped to the convex, counter-clockwise `clip`. */
function clipConvex(subject: readonly P2[], clip: readonly P2[]): P2[] {
    let out: P2[] = [...subject];
    for (let k = 0; k < clip.length && out.length; k++) {
        const a = clip[k], b = clip[(k + 1) % clip.length];
        const inside = (p: P2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
        const input = out;
        out = [];
        for (let i = 0; i < input.length; i++) {
            const p = input[i], q = input[(i + 1) % input.length];
            const sp = inside(p), sq = inside(q);
            if (sp >= 0) out.push(p);
            if ((sp >= 0) !== (sq >= 0)) {
                const t = sp / (sp - sq);
                out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
            }
        }
    }
    return out;
}

function boxOf(tris: readonly P2[][]): [number, number, number, number] {
    const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const t of tris) for (const [x, y] of t) {
        b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
    }
    return b;
}

const boxesMeet = (a: readonly number[], b: readonly number[]) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** The centroid of a panel's largest triangle: a point inside it. */
function centroid(tris: readonly P2[][]): P2 {
    let best = tris[0];
    for (const t of tris) if (area(t) > area(best)) best = t;
    return [(best[0][0] + best[1][0] + best[2][0]) / 3, (best[0][1] + best[1][1] + best[2][1]) / 3];
}

const inTriangles = (tris: readonly P2[][], p: P2) =>
    tris.some((t) => t.every((a, k) => {
        const b = t[(k + 1) % 3];
        return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= 0;
    }));

/**
 * Whether part of the segment longer than `tol` runs through the inside
 * of the panel `tris`: points either side of it, `off` away, both inside.
 */
function crossesInside(s: readonly [P2, P2], tris: readonly P2[][], tol: number, off: number): boolean {
    const [a, b] = s;
    const len = hypot2(b[0] - a[0], b[1] - a[1]);
    if (len <= tol) return false;
    const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
    // Sample the segment where each triangle edge could cut it: between its ends and every crossing.
    const ts = [0, 1];
    for (const t of tris) for (let k = 0; k < 3; k++) {
        const p = t[k], q = t[(k + 1) % 3];
        const d = (b[0] - a[0]) * (q[1] - p[1]) - (b[1] - a[1]) * (q[0] - p[0]);
        if (Math.abs(d) < TINY) continue;
        const x = ((p[0] - a[0]) * (q[1] - p[1]) - (p[1] - a[1]) * (q[0] - p[0])) / d;
        if (x > 0 && x < 1) ts.push(x);
    }
    ts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
        if ((ts[k + 1] - ts[k]) * len <= tol) continue;
        const t = (ts[k] + ts[k + 1]) / 2;
        const m: P2 = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        if (inTriangles(tris, [m[0] + nx * off, m[1] + ny * off]) && inTriangles(tris, [m[0] - nx * off, m[1] - ny * off])) return true;
    }
    return false;
}

/** Whether two segments lie on one line and share more than `tol` of it. */
function collinearOverlap(s: readonly [P2, P2], r: readonly [P2, P2], tol: number): boolean {
    const [a, b] = s;
    const len = hypot2(b[0] - a[0], b[1] - a[1]);
    if (len <= tol) return false;
    const dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len;
    const off = (p: P2) => Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx);
    if (off(r[0]) > tol || off(r[1]) > tol) return false;
    const along = (p: P2) => (p[0] - a[0]) * dx + (p[1] - a[1]) * dy;
    const lo = Math.max(0, Math.min(along(r[0]), along(r[1])));
    const hi = Math.min(len, Math.max(along(r[0]), along(r[1])));
    return hi - lo > tol;
}

function* permutations<T>(xs: readonly T[]): Generator<T[]> {
    if (xs.length <= 1) { yield [...xs]; return; }
    for (let i = 0; i < xs.length; i++) {
        for (const rest of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) yield [xs[i], ...rest];
    }
}
