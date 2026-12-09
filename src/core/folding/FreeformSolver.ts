/**
 * Edit a sheet while it is folded (Tachi, "Freeform
 * Variations of Origami", 2010). A vertex is dragged in the folded state
 * and the crease pattern changes so the sheet follows: every panel stays
 * flat and every interior vertex developable (its sector angles sum to
 * 360°), so the result still unfolds to a flat sheet, now a different
 * one. Asked to, it also keeps each interior vertex flat-foldable
 * (Kawasaki: its alternate sector angles sum to 180°).
 *
 * The variables are the positions of the sheet's vertices, all but the
 * ground panel's, which hold still. The constraints are, per interior
 * vertex, its developability (and Kawasaki), and per panel of four
 * corners or more, each further corner in the plane of three of them. A
 * drag step moves the dragged vertex towards its target as far as the
 * constraints allow to first order (the step projected onto the null
 * space of their Jacobian `J`), then Newton steps of least norm bring the
 * constraints back to zero. Both solve `(J Jᵀ + μI) y = …` directly
 * over the sparse `J` ({@link SparseNormalSolver}).
 *
 * @module
 */
import type { FoldSheet } from './FoldSheet';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { SparseNormalSolver } from './NormalSolve';
import { FOLD_CLOSURE, FOLD_CONTACT_GAP, FREEFORM_STALL_REL } from '../math/tolerances/folding';
import { hypot3 } from '../math/hypot';

/**
 * The longest drag step, as a fraction of the sheet's size: short enough
 * that the constraints stay near their first order. A step, not a tolerance.
 * @internal
 */
export const FREEFORM_STEP = 0.05;

/** How many drag steps a reshape may take. A count. */
const MAX_STEPS = 400;
/** How many Newton steps bring the constraints back after a drag step. A count. */
const MAX_NEWTON = 30;

/**
 * Why a sheet cannot be reshaped.
 * @internal
 */
export type FreeformRefusal =
    /** The sheet has a hole: developability round it is a loop condition this solver does not keep. */
    | 'has-holes'
    /** A panel has a curved side. */
    | 'curved-sides'
    /** The vertex is not one of the sheet's, or it is the ground panel's, which holds still. */
    | 'fixed-vertex'
    /** Flat-foldable asked of an interior vertex of an odd number of creases, which never is. */
    | 'odd-vertex'
    /** The constraints did not close at the start: the sheet is not developable (or flat-foldable) as it is. */
    | 'not-closed';

/**
 * What a reshape reached.
 * @internal
 */
export type FreeformResult =
    | {
          readonly ok: true;
          /** `reached`; `stopped` where the constraints let it go no further towards the target; `contact` short of passing through. */
          readonly outcome: 'reached' | 'stopped' | 'contact';
          /** Every vertex's position after the reshape, 3 per vertex (the sheet's order). */
          readonly positions: Float64Array;
          /** How far the dragged vertex is from its target. */
          readonly distance: number;
      }
    | { readonly ok: false; readonly reason: FreeformRefusal };

/** A sparse row of `J`: variable indices (3 per free vertex coordinate) and their derivatives. */
interface Row {
    readonly at: number[];
    readonly d: number[];
}

/**
 * Drag vertex `vertex` (index into the sheet's vertices) of `sheet`, as it
 * is folded now, towards `target`, the panel `ground` holding still.
 * @internal
 */
export function reshapeFolded(
    sheet: FoldSheet,
    ground: number,
    vertex: number,
    target: readonly [number, number, number],
    options: {
        flatFoldable?: boolean;
        /** Whether the sheet at these positions passes through itself or the model (`PanelContact.step`): the drag stops short of it. */
        blocked?: (positions: Float64Array) => boolean;
    } = {},
): FreeformResult {
    if (sheet.holeLoops.length > 0 || sheet.panelHoles.some((h) => h.length > 0)) return { ok: false, reason: 'has-holes' };
    if (sheet.panelCurvedEdges.some((e) => e.length > 0)) return { ok: false, reason: 'curved-sides' };
    const pinned = new Set(sheet.panelVertices[ground]);
    if (vertex < 0 || vertex >= sheet.vertexIds.length || pinned.has(vertex)) return { ok: false, reason: 'fixed-vertex' };
    if (options.flatFoldable && sheet.rings.some((r) => r.length % 2 === 1)) return { ok: false, reason: 'odd-vertex' };

    const x = Float64Array.from(sheet.positions);
    const s = sheet.scale;
    const system = new Constraints(sheet, pinned, x, options.flatFoldable === true);
    if (!system.close(x)) return { ok: false, reason: 'not-closed' };

    const reach = FOLD_CONTACT_GAP * s;
    const maxStep = FREEFORM_STEP * s;
    const g = new Float64Array(x.length);
    let distance = dist(x, vertex, target);
    let contact = false;
    for (let k = 0; k < MAX_STEPS && distance > reach; k++) {
        // The step the drag asks for, no longer than a step.
        g.fill(0);
        const scale = Math.min(1, maxStep / distance);
        for (let a = 0; a < 3; a++) g[vertex * 3 + a] = (target[a] - x[vertex * 3 + a]) * scale;
        const asked = hypot3(g[vertex * 3], g[vertex * 3 + 1], g[vertex * 3 + 2]);
        const free = system.project(x, g);
        // How far the dragged vertex moves along what was asked.
        const along = (free[vertex * 3] * g[vertex * 3] + free[vertex * 3 + 1] * g[vertex * 3 + 1] + free[vertex * 3 + 2] * g[vertex * 3 + 2]) / asked;
        if (along <= FREEFORM_STALL_REL * asked) break;
        const before = Float64Array.from(x);
        for (let i = 0; i < x.length; i++) x[i] += free[i];
        if (!system.close(x)) {
            x.set(before);
            break;
        }
        const now = dist(x, vertex, target);
        if (now >= distance) {
            x.set(before);
            break;
        }
        if (options.blocked?.(x)) {
            x.set(before);
            contact = true;
            break;
        }
        distance = now;
    }
    return { ok: true, outcome: distance <= reach ? 'reached' : contact ? 'contact' : 'stopped', positions: x, distance };
}

function dist(x: Float64Array, v: number, t: readonly [number, number, number]): number {
    return hypot3(t[0] - x[v * 3], t[1] - x[v * 3 + 1], t[2] - x[v * 3 + 2]);
}

/**
 * The constraints of a sheet being reshaped: their values and sparse
 * Jacobian at a state, and the two least-norm solves.
 */
class Constraints {
    /** Each sector: the vertex at its corner, the two it runs between, and whether it is reflex. */
    private readonly sectors: { v: number; a: number; b: number; reflex: boolean }[] = [];
    /** Per interior vertex, its sectors in ring order. */
    private readonly rings: number[][] = [];
    /** Per extra panel corner: three corners spanning the panel's plane, then the corner. */
    private readonly planes: [number, number, number, number][] = [];
    private readonly cube: number;
    private readonly pinned: ReadonlySet<number>;
    private readonly kawasaki: boolean;
    /** The last solve's pattern and its factor's ordering, reused while the rows keep their pattern. */
    private readonly pattern: PatternCache = {};

    constructor(sheet: FoldSheet, pinned: ReadonlySet<number>, rest: Float64Array, kawasaki: boolean) {
        this.pinned = pinned;
        this.kawasaki = kawasaki;
        this.cube = sheet.scale ** 3;
        sheet.interior.forEach((v, k) => {
            const ring = sheet.rings[k];
            const other = (j: number) => {
                const c = sheet.creases[ring[j].crease];
                return c.start === v ? c.end : c.start;
            };
            const ids: number[] = [];
            ring.forEach((entry, j) => {
                const a = other(j), b = other((j + 1) % ring.length);
                // Reflex when the sector turns the long way round the panel's front.
                const n = sheet.panelNormals.subarray(entry.after * 3, entry.after * 3 + 3);
                const u = sub(rest, a, v), w = sub(rest, b, v);
                const c = cross(w, u);
                ids.push(this.sectors.length);
                this.sectors.push({ v, a, b, reflex: n[0] * c[0] + n[1] * c[1] + n[2] * c[2] < 0 });
            });
            this.rings.push(ids);
        });
        for (const loop of sheet.panelVertices) {
            if (loop.length < 4) continue;
            // Three corners that span the panel at rest: the first, the
            // farthest from it, and the farthest off the line through the
            // two. Corners at fixed places round the loop can be in a line
            // (a side split where creases meet it), and a plane through a
            // line holds the panel to nothing.
            const p0 = loop[0];
            let p1 = loop[1], far = -1;
            for (const q of loop) {
                const d = sub(rest, q, p0);
                const l = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
                if (l > far) { far = l; p1 = q; }
            }
            const axis = sub(rest, p1, p0);
            let p2 = loop[2], off = -1;
            for (const q of loop) {
                const c = cross(axis, sub(rest, q, p0));
                const l = c[0] * c[0] + c[1] * c[1] + c[2] * c[2];
                if (l > off) { off = l; p2 = q; }
            }
            for (const q of loop) if (q !== p0 && q !== p1 && q !== p2) this.planes.push([p0, p1, p2, q]);
        }
    }

    /** The column of a vertex's coordinate, or −1 when the vertex is pinned. */
    private col(v: number, axis: number): number {
        return this.pinned.has(v) ? -1 : v * 3 + axis;
    }

    /** The constraints' values at `x` and their rows. */
    private evaluate(x: Float64Array): { r: number[]; rows: Row[] } {
        const theta: number[] = [];
        const grads: Map<number, [number, number, number]>[] = [];
        for (const s of this.sectors) {
            const u = sub(x, s.a, s.v), w = sub(x, s.b, s.v);
            const c = cross(u, w);
            const sinL = hypot3(c[0], c[1], c[2]);
            const cosL = u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
            const t = Math.atan2(sinL, cosL);
            const sign = s.reflex ? -1 : 1;
            theta.push(s.reflex ? 2 * Math.PI - t : t);
            // dθ/du = −(component of w across u, unit) / |u|, likewise for w.
            const du = across(u, w), dw = across(w, u);
            const lu = hypot3(u[0], u[1], u[2]), lw = hypot3(w[0], w[1], w[2]);
            const ga: [number, number, number] = [-sign * du[0] / lu, -sign * du[1] / lu, -sign * du[2] / lu];
            const gb: [number, number, number] = [-sign * dw[0] / lw, -sign * dw[1] / lw, -sign * dw[2] / lw];
            const g = new Map<number, [number, number, number]>();
            add(g, s.a, ga);
            add(g, s.b, gb);
            add(g, s.v, [-ga[0] - gb[0], -ga[1] - gb[1], -ga[2] - gb[2]]);
            grads.push(g);
        }
        const r: number[] = [];
        const rows: Row[] = [];
        const push = (value: number, parts: { k: number; w: number }[]) => {
            const g = new Map<number, [number, number, number]>();
            for (const { k, w } of parts) for (const [v, d] of grads[k]) add(g, v, [d[0] * w, d[1] * w, d[2] * w]);
            r.push(value);
            rows.push(this.row(g));
        };
        for (const ring of this.rings) {
            push(ring.reduce((sum, k) => sum + theta[k], 0) - 2 * Math.PI, ring.map((k) => ({ k, w: 1 })));
            if (this.kawasaki) push(ring.reduce((sum, k, j) => sum + (j % 2 === 0 ? theta[k] : -theta[k]), 0), ring.map((k, j) => ({ k, w: j % 2 === 0 ? 1 : -1 })));
        }
        for (const [p0, p1, p2, q] of this.planes) {
            const a = sub(x, p1, p0), b = sub(x, p2, p0), c = sub(x, q, p0);
            const n = cross(a, b);
            r.push((n[0] * c[0] + n[1] * c[1] + n[2] * c[2]) / this.cube);
            const g = new Map<number, [number, number, number]>();
            const k = 1 / this.cube;
            const d1 = cross(b, c), d2 = cross(c, a);
            add(g, q, [n[0] * k, n[1] * k, n[2] * k]);
            add(g, p1, [d1[0] * k, d1[1] * k, d1[2] * k]);
            add(g, p2, [d2[0] * k, d2[1] * k, d2[2] * k]);
            add(g, p0, [-(n[0] + d1[0] + d2[0]) * k, -(n[1] + d1[1] + d2[1]) * k, -(n[2] + d1[2] + d2[2]) * k]);
            rows.push(this.row(g));
        }
        // A constraint on held vertices only (the ground panel's own) is no constraint on the motion.
        const kept = rows.map((_, i) => i).filter((i) => rows[i].at.length > 0);
        return { r: kept.map((i) => r[i]), rows: kept.map((i) => rows[i]) };
    }

    private row(g: Map<number, [number, number, number]>): Row {
        const at: number[] = [], d: number[] = [];
        for (const [v, grad] of g) for (let a = 0; a < 3; a++) {
            const c = this.col(v, a);
            if (c >= 0 && grad[a] !== 0) {
                at.push(c);
                d.push(grad[a]);
            }
        }
        return { at, d };
    }

    /** `g` less its part across the constraints at `x`: the first-order motion that keeps them. */
    project(x: Float64Array, g: Float64Array): Float64Array {
        const { rows } = this.evaluate(x);
        const jg = rows.map((row) => row.at.reduce((s, c, i) => s + row.d[i] * g[c], 0));
        const y = solveNormal(rows, jg, x.length, this.pattern);
        const out = Float64Array.from(g);
        rows.forEach((row, i) => row.at.forEach((c, k) => { out[c] -= row.d[k] * y[i]; }));
        return out;
    }

    /** Newton steps of least norm until every constraint is within {@link FOLD_CLOSURE}; whether they got there. */
    close(x: Float64Array): boolean {
        for (let k = 0; k <= MAX_NEWTON; k++) {
            const { r, rows } = this.evaluate(x);
            if (r.every((v) => Math.abs(v) <= FOLD_CLOSURE)) return true;
            if (k === MAX_NEWTON) return false;
            const y = solveNormal(rows, r, x.length, this.pattern);
            rows.forEach((row, i) => row.at.forEach((c, j) => { x[c] -= row.d[j] * y[i]; }));
        }
        return false;
    }
}

/** A {@link SparseNormalSolver} and the pattern it was built on. */
interface PatternCache {
    entryRow?: Int32Array;
    entryCol?: Int32Array;
    columns?: number;
    solver?: SparseNormalSolver;
}

/**
 * Solve `(J Jᵀ + μ I) y = b` over the sparse rows of `J`, directly
 * ({@link SparseNormalSolver}). `μ`, {@link UNIT_ZERO} of the largest
 * row's square, keeps a row that vanishes (a vertex laid flat, where
 * developability is second order) from making the system singular. The
 * solver (its row ordering and envelope) is reused from `cache` while the
 * rows keep the same pattern; only the values are factored again.
 */
function solveNormal(rows: readonly Row[], b: readonly number[], n: number, cache: PatternCache): Float64Array {
    let count = 0;
    for (const row of rows) count += row.at.length;
    const entryRow = new Int32Array(count);
    const entryCol = new Int32Array(count);
    const values = new Float64Array(count);
    let e = 0;
    let largest = 0;
    rows.forEach((row, i) => {
        let sq = 0;
        row.at.forEach((c, k) => {
            entryRow[e] = i;
            entryCol[e] = c;
            values[e++] = row.d[k];
            sq += row.d[k] * row.d[k];
        });
        largest = Math.max(largest, sq);
    });
    if (!(cache.solver && cache.columns === n && cache.solver.rows === rows.length && sameArray(cache.entryRow!, entryRow) && sameArray(cache.entryCol!, entryCol))) {
        cache.solver = new SparseNormalSolver(rows.length, n, entryRow, entryCol);
        cache.entryRow = entryRow;
        cache.entryCol = entryCol;
        cache.columns = n;
    }
    return cache.solver.solve(values, null, UNIT_ZERO * largest, Float64Array.from(b));
}

function sameArray(a: Int32Array, b: Int32Array): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

function sub(x: Float64Array, a: number, b: number): [number, number, number] {
    return [x[a * 3] - x[b * 3], x[a * 3 + 1] - x[b * 3 + 1], x[a * 3 + 2] - x[b * 3 + 2]];
}

function cross(a: readonly number[], b: readonly number[]): [number, number, number] {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** The unit vector across `u`, in the plane of `u` and `w`, towards `w`; zero when they are parallel. */
function across(u: readonly number[], w: readonly number[]): [number, number, number] {
    const uu = u[0] * u[0] + u[1] * u[1] + u[2] * u[2];
    const k = (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / uu;
    const p: [number, number, number] = [w[0] - k * u[0], w[1] - k * u[1], w[2] - k * u[2]];
    const l = hypot3(p[0], p[1], p[2]);
    return l > 0 ? [p[0] / l, p[1] / l, p[2] / l] : [0, 0, 0];
}

function add(g: Map<number, [number, number, number]>, v: number, d: readonly number[]): void {
    const was = g.get(v);
    if (was) {
        was[0] += d[0];
        was[1] += d[1];
        was[2] += d[2];
    } else {
        g.set(v, [d[0], d[1], d[2]]);
    }
}
