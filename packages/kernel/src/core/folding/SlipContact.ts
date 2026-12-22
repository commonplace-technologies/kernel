/**
 * Slipping contact for a flexible fold (`fold` with `contact: 'slip'`):
 * panels that meet slide along each other, frictionless, and never pass
 * through. Each place two panels meet is a one-sided condition on the
 * sheet's vertex positions, the signed distance across the contact kept
 * at least a gap ({@link FOLD_SLIP_GAP} of the sheet's size; a thick
 * sheet's, more by the depth of each plate towards the other, below):
 *
 * - **corner on face**: a vertex of one panel against a triangle of
 *   another, the distance along the triangle's normal;
 * - **corner in a wedge**: a vertex against a triangle that has a corner
 *   the vertex shares a side with, where two panels around one vertex
 *   turn through each other about it (the wedge at that corner, not the
 *   triangle alone, is where they meet);
 * - **side on side**: two panel sides crossing like an X, the distance
 *   along their common normal, between their closest points.
 *
 * The side each pair keeps is the side it stood on when the step began.
 * The conditions form an active set (Nocedal and Wright, *Numerical
 * Optimization*, 2006, ch. 16): a condition joins when a step would
 * break it ({@link SlipContact.find}), is held in the flexible solver's
 * exact projection only while the step breaks it and lets go once the
 * rest of the sheet carries the pair clear (the Karush–Kuhn–Tucker sign
 * test for a projection: a held pair may push but not pull), and leaves
 * the set once its pair stands well apart or slides off the other's edge.
 * Each condition's gradient holds its normal fixed (the usual contact
 * Jacobian).
 *
 * A thick sheet (a material) keeps its plates apart, not its faces: each
 * plate lies from `lo` to `hi` along its panel's normal from the face
 * (`SheetPlate.plateExtent`), so a pair's gap grows by how far each plate
 * reaches towards the other, read where the step that breaks the pair
 * lands: a corner's
 * thickness, of each of its panels, along the contact's normal, and the
 * face's on the side the corner is. Bend bands and hinge trims are not
 * modeled; at a corner in a wedge the panels' plates are joined, so the
 * gap is the thin sheet's. The contact check, with the plates, still has
 * the last word.
 *
 * The contact check (`PanelContact`) still runs after every step as the
 * safety net, reading each step exactly (`ContactSweep.meetDuring`): a
 * step that ends crossed, or crossed on the way, is refused, never kept.
 *
 * Pure arithmetic on typed arrays.
 *
 * @module
 */
import type { FoldSheet } from './FoldSheet';
import { FOLD_SLIP_APART, FOLD_SLIP_FACE_MARGIN, FOLD_SLIP_GAP, FOLD_SLIP_PARALLEL, FOLD_SLIP_SIDE_MARGIN } from '../math/tolerances/folding';
import { hypot3 } from '../math/hypot';
import { newell } from './SheetPlate';

/** Corner on face, side on side, corner in a wedge. */
const Kind = { Face: 0, Side: 1, Wedge: 2 } as const;
type Kind = (typeof Kind)[keyof typeof Kind];

/** One condition: its kind, its four vertices, the sign of the distance it keeps, the distance, its key. */
interface SlipRow {
    readonly kind: Kind;
    readonly v: readonly [number, number, number, number];
    readonly side: number;
    readonly gap: number;
    readonly key: number;
}

/** How far outside a triangle (a barycentric weight) a corner still meets it. */
const FACE_MARGIN = FOLD_SLIP_FACE_MARGIN;
/**
 * How far from either end (a part of each side) two sides must cross to
 * meet as sides; nearer an end, the corner there against the other's face
 * holds them, and the sides' common normal is ill-defined.
 */
const SIDE_MARGIN = FOLD_SLIP_SIDE_MARGIN;
/** Sides closer to parallel than this (the sine of the angle between them) have no common normal. */
const PARALLEL = FOLD_SLIP_PARALLEL;
/** A pair standing apart by more than this part of the sheet's size leaves the active set. */
const APART = FOLD_SLIP_APART;
/** A pair closer than this part of the gap when the step begins stands on no side yet. */
const SIDED = FOLD_SLIP_APART;

/**
 * The contact conditions of one sheet, and those in the active set.
 * @internal
 */
export class SlipContact {
    /** The least distance a pair keeps, model units. */
    readonly gap: number;
    private readonly scale: number;
    private readonly nv: number;
    /** Every triangle a vertex may meet, 3 vertex indices each (a four-sided panel split both ways, as it may twist), and its panel. */
    private readonly tris: Int32Array;
    private readonly triPanel: Int32Array;
    /** Panel sides, 2 vertex indices each, and each side's panels. */
    private readonly sides: Int32Array;
    private readonly sidePanels: number[][];
    /** For each vertex, the panels it does not meet: its own, and those across a crease from all of its own. */
    private readonly skip: Set<number>[];
    /** Each panel with those across a crease from it. */
    private readonly joined: Set<number>[];
    /** Each vertex's neighbors along panel sides. */
    private readonly neighbors: Set<number>[];
    /** Each vertex's panels. */
    private readonly own: number[][];
    /** Each panel's corners, in order. */
    private readonly loops: readonly (readonly number[])[];
    /** A thick sheet's plate, from its faces along each panel's normal (zero both for a thin one). */
    private readonly lo: number;
    private readonly hi: number;
    /** Each panel's plate where its trims leave any of it (`PlateBodies.reach`), 2 per panel, read in place of `lo`, `hi`. */
    private readonly reachOf: Float64Array | null;
    /** The conditions in the active set, and which the projection holds this step. */
    private rows: SlipRow[] = [];
    private held = new Uint8Array(0);

    /**
     * `plate`: a thick sheet's plate extent `[lo, hi]` from its faces along
     * each panel's normal; `reach`, each panel's as its plate was last
     * placed (`PlateBodies.reach`), where a hinge trims a side away.
     */
    constructor(sheet: FoldSheet, plate: readonly [number, number] = [0, 0], reach?: Float64Array) {
        [this.lo, this.hi] = plate;
        this.reachOf = reach ?? null;
        this.loops = sheet.panelVertices;
        this.nv = sheet.vertexIds.length;
        this.scale = sheet.scale;
        this.gap = FOLD_SLIP_GAP * sheet.scale;
        const tris: number[] = [], triPanel: number[] = [];
        sheet.panelVertices.forEach((loop, p) => {
            if (loop.length === 4) {
                tris.push(loop[0], loop[1], loop[2], loop[0], loop[2], loop[3], loop[1], loop[2], loop[3], loop[1], loop[3], loop[0]);
                triPanel.push(p, p, p, p);
                return;
            }
            for (let k = 1; k + 1 < loop.length; k++) { tris.push(loop[0], loop[k], loop[k + 1]); triPanel.push(p); }
        });
        this.tris = Int32Array.from(tris);
        this.triPanel = Int32Array.from(triPanel);
        this.joined = sheet.panelVertices.map((_, p) => new Set([p]));
        for (const c of sheet.creases) { this.joined[c.out].add(c.in); this.joined[c.in].add(c.out); }
        const own: number[][] = Array.from({ length: this.nv }, () => []);
        sheet.panelVertices.forEach((loop, p) => { for (const v of loop) own[v].push(p); });
        this.own = own;
        this.skip = own.map((ps) => {
            const out = new Set<number>();
            for (let q = 0; q < sheet.panelVertices.length; q++) if (ps.includes(q) || ps.every((p) => this.joined[p].has(q))) out.add(q);
            return out;
        });
        const sideAt = new Map<number, number>();
        const sides: number[] = [];
        this.sidePanels = [];
        this.neighbors = Array.from({ length: this.nv }, () => new Set<number>());
        sheet.panelVertices.forEach((loop, p) => {
            for (let k = 0; k < loop.length; k++) {
                const a = loop[k], b = loop[(k + 1) % loop.length];
                const key = a < b ? a * this.nv + b : b * this.nv + a;
                let e = sideAt.get(key);
                if (e === undefined) { e = sides.length / 2; sideAt.set(key, e); sides.push(a, b); this.sidePanels.push([]); }
                this.sidePanels[e].push(p);
                this.neighbors[a].add(b);
                this.neighbors[b].add(a);
            }
        });
        this.sides = Int32Array.from(sides);
    }

    /** The active set's vertices, one list of four per condition, and a key that changes when the set does. */
    get rowVertices(): number[][] {
        return this.rows.map((r) => [...r.v]);
    }

    get key(): string {
        return this.muted ? '' : this.rows.map((r) => r.key).join(',');
    }

    get count(): number {
        return this.muted ? 0 : this.rows.length;
    }

    /** Leave the active set out of the projection (to tell a lock from a contact). */
    muted = false;

    /** The panels the active set's pairs belong to, rising: a corner's every panel, a triangle's or a side's own. */
    panels(): number[] {
        const out = new Set<number>();
        const shared = (vs: readonly number[]) => this.own[vs[0]].filter((p) => vs.every((v) => this.own[v].includes(p)));
        for (const r of this.rows) {
            const parts = r.kind === Kind.Side ? [shared([r.v[0], r.v[1]]), shared([r.v[2], r.v[3]])] : [this.own[r.v[0]], shared([r.v[1], r.v[2], r.v[3]])];
            for (const ps of parts) for (const p of ps) out.add(p);
        }
        return [...out].sort((a, b) => a - b);
    }

    /**
     * The conditions a step from `x0` to `x1` breaks, at its end or on the
     * way (where it crossed, read linearly), that are not yet in the
     * active set: added to it. How many.
     */
    find(x0: Float64Array, x1: Float64Array): number {
        const held = new Set(this.rows.map((r) => r.key));
        const thick = this.hi > this.lo;
        const normals = thick ? this.loops.map((loop) => newell(x1, loop)) : [];
        const mid = new Float64Array(x0.length);
        const g = new Float64Array(12);
        let added = 0;
        const consider = (kind: Kind, v: [number, number, number, number], key: number) => {
            if (held.has(key)) return;
            const d0 = distance(kind, v, x0, g).d;
            if (!(Math.abs(d0) > this.gap * SIDED)) return;
            const side = Math.sign(d0);
            const f1 = distance(kind, v, x1, g);
            const gap = thick && kind !== Kind.Wedge && Number.isFinite(f1.d) ? this.gap + this.depth(kind, v, side, f1.normal, normals) : this.gap;
            if (side * f1.d >= gap) return;
            const floor = kind === Kind.Side ? SIDE_MARGIN : -FACE_MARGIN;
            if (!(f1.inside >= floor)) {
                // Crossed within the step and slid off since: read where it crossed.
                if (side * d0 < gap || !Number.isFinite(f1.d)) return;
                const t = (side * d0 - gap) / (side * d0 - side * f1.d);
                for (const i of v) for (let a = 0; a < 3; a++) mid[i * 3 + a] = x0[i * 3 + a] + t * (x1[i * 3 + a] - x0[i * 3 + a]);
                if (!(distance(kind, v, mid, g).inside >= floor)) return;
            }
            this.rows.push({ kind, v, side, gap, key });
            held.add(key);
            added++;
        };
        const nt = this.tris.length / 3;
        for (let v = 0; v < this.nv; v++) {
            for (let t = 0; t < nt; t++) {
                const tv = [this.tris[t * 3], this.tris[t * 3 + 1], this.tris[t * 3 + 2]];
                if (tv.includes(v) || this.skip[v].has(this.triPanel[t])) continue;
                consider(Kind.Face, [v, tv[0], tv[1], tv[2]], v * nt + t);
                for (let c = 0; c < 3; c++) {
                    if (this.neighbors[v].has(tv[c])) consider(Kind.Wedge, [v, tv[c], tv[(c + 1) % 3], tv[(c + 2) % 3]], this.nv * nt + (v * nt + t) * 3 + c);
                }
            }
        }
        const ns = this.sides.length / 2;
        for (let i = 0; i < ns; i++) {
            for (let j = i + 1; j < ns; j++) {
                const a = this.sides[i * 2], b = this.sides[i * 2 + 1], c = this.sides[j * 2], d = this.sides[j * 2 + 1];
                if (a === c || a === d || b === c || b === d) continue;
                const pi = this.sidePanels[i], pj = this.sidePanels[j];
                if (pj.some((q) => pi.includes(q)) || !pj.some((q) => pi.some((p) => !this.joined[p].has(q)))) continue;
                consider(Kind.Side, [a, b, c, d], -1 - (i * ns + j));
            }
        }
        return added;
    }

    /**
     * How far the plates of a pair reach towards each other across the
     * contact's normal `n` (the pair's side `side` of it): a thickness
     * through a corner of panel `q` reaches `max(hi·c, lo·c)` along a
     * direction at cosine `c` to `q`'s normal; the most of the panels on
     * each end of the pair.
     */
    private depth(kind: Kind, v: readonly number[], side: number, n: Float64Array, normals: readonly (readonly number[])[]): number {
        const reach = (panels: readonly number[], towards: number) => {
            let most = 0;
            for (const q of panels) {
                const m = normals[q], c = towards * (n[0] * m[0] + n[1] * m[1] + n[2] * m[2]);
                const lo = this.reachOf ? this.reachOf[2 * q] : this.lo, hi = this.reachOf ? this.reachOf[2 * q + 1] : this.hi;
                most = Math.max(most, hi * c, lo * c);
            }
            return most;
        };
        const shared = (vs: readonly number[]) => this.own[vs[0]].filter((p) => vs.every((u) => this.own[u].includes(p)));
        // Corner on face: the face's plate towards the corner, the corner's plates towards the face.
        if (kind === Kind.Face) return reach(shared([v[1], v[2], v[3]]), side) + reach(this.own[v[0]], -side);
        // Side on side: the second side lies along `side · n` from the first.
        return reach(shared([v[0], v[1]]), side) + reach(shared([v[2], v[3]]), -side);
    }

    /** At an accepted state: the pairs standing well apart, or slid off each other, leave the active set. */
    accept(x: Float64Array): void {
        const g = new Float64Array(12);
        this.rows = this.rows.filter((r) => {
            const f = distance(r.kind, r.v, x, g);
            return r.side * f.d <= APART * this.scale && f.inside >= (r.kind === Kind.Side ? SIDE_MARGIN / 2 : -FACE_MARGIN);
        });
    }

    /** Let every pair go (the sheet put back elsewhere). */
    clear(): void {
        this.rows = [];
    }

    /** Start a projection: no condition held. */
    release(): void {
        if (this.held.length !== this.rows.length) this.held = new Uint8Array(this.rows.length);
        this.held.fill(0);
    }

    /**
     * Condition `i` at `x` as a projection row: its miss (the distance short
     * of the gap, a part of the sheet's size) with its gradient into `g`
     * (12 numbers: the four vertices'), or null when the projection does
     * not hold it now. A condition is held from when it is broken until the
     * rest carries its pair clear of the gap (it may push, never pull), and
     * only while its pair still meets. `met` says whether the row counts as
     * met: anywhere within half the gap, as the gap is clearance, not a
     * place.
     */
    row(i: number, x: Float64Array, g: Float64Array): { miss: number; met: boolean } | null {
        const r = this.rows[i];
        const f = distance(r.kind, r.v, x, g);
        const value = r.side * f.d - r.gap;
        if (!(f.inside >= (r.kind === Kind.Side ? SIDE_MARGIN / 2 : -FACE_MARGIN))) { this.held[i] = 0; return null; }
        if (value < 0) this.held[i] = 1;
        else if (value > this.gap) this.held[i] = 0;
        if (!this.held[i]) return null;
        for (let k = 0; k < 12; k++) g[k] *= r.side;
        return { miss: value / this.scale, met: value >= -this.gap / 2 };
    }
}

/** The contact normal {@link distance} last read (overwritten by the next), and none. */
const NORMAL = new Float64Array(3);
const NO_NORMAL = new Float64Array(3);

/**
 * The signed distance of a contact pair at `x`, its gradient into `g`
 * (the normal held fixed, `normal`, read before the next call), and how far inside the pair meets: the least
 * barycentric weight (a wedge: of the two corners off its apex), or the
 * least of the closest points' parameters from either end of each side.
 */
function distance(kind: Kind, v: readonly number[], x: Float64Array, g: Float64Array): { d: number; inside: number; normal: Float64Array } {
    g.fill(0);
    if (kind !== Kind.Side) {
        const p = v[0] * 3, a = v[1] * 3, b = v[2] * 3, c = v[3] * 3;
        const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
        const wx = x[c] - x[a], wy = x[c + 1] - x[a + 1], wz = x[c + 2] - x[a + 2];
        let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
        const n = hypot3(nx, ny, nz);
        if (!(n > 0)) return { d: Infinity, inside: -Infinity, normal: NO_NORMAL };
        nx /= n; ny /= n; nz /= n;
        const px = x[p] - x[a], py = x[p + 1] - x[a + 1], pz = x[p + 2] - x[a + 2];
        const d = nx * px + ny * py + nz * pz;
        const qx = px - d * nx, qy = py - d * ny, qz = pz - d * nz;
        const uu = ux * ux + uy * uy + uz * uz, uw = ux * wx + uy * wy + uz * wz, ww = wx * wx + wy * wy + wz * wz;
        const qu = qx * ux + qy * uy + qz * uz, qw = qx * wx + qy * wy + qz * wz;
        const det = uu * ww - uw * uw;
        const wb = (qu * ww - qw * uw) / det, wc = (qw * uu - qu * uw) / det, wa = 1 - wb - wc;
        const ws = [1, -wa, -wb, -wc];
        for (let s = 0; s < 4; s++) { g[s * 3] = ws[s] * nx; g[s * 3 + 1] = ws[s] * ny; g[s * 3 + 2] = ws[s] * nz; }
        NORMAL[0] = nx; NORMAL[1] = ny; NORMAL[2] = nz;
        return { d, inside: kind === Kind.Wedge ? Math.min(wb, wc) : Math.min(wa, wb, wc), normal: NORMAL };
    }
    const p = v[0] * 3, q = v[1] * 3, r = v[2] * 3, t = v[3] * 3;
    const ux = x[q] - x[p], uy = x[q + 1] - x[p + 1], uz = x[q + 2] - x[p + 2];
    const wx = x[t] - x[r], wy = x[t + 1] - x[r + 1], wz = x[t + 2] - x[r + 2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const n = hypot3(nx, ny, nz);
    const lu = hypot3(ux, uy, uz), lw = hypot3(wx, wy, wz);
    // Sides nearly parallel have no common normal to keep a distance along.
    if (!(n > PARALLEL * lu * lw)) return { d: Infinity, inside: -Infinity, normal: NO_NORMAL };
    nx /= n; ny /= n; nz /= n;
    const sx = x[r] - x[p], sy = x[r + 1] - x[p + 1], sz = x[r + 2] - x[p + 2];
    const d = nx * sx + ny * sy + nz * sz;
    // Closest points p + αu and r + βw.
    const uu = lu * lu, ww = lw * lw, uw = ux * wx + uy * wy + uz * wz;
    const su = sx * ux + sy * uy + sz * uz, sw = sx * wx + sy * wy + sz * wz;
    const det = uu * ww - uw * uw;
    const alpha = (su * ww - sw * uw) / det, beta = (su * uw - sw * uu) / det;
    const ws = [-(1 - alpha), -alpha, 1 - beta, beta];
    for (let s = 0; s < 4; s++) { g[s * 3] = ws[s] * nx; g[s * 3 + 1] = ws[s] * ny; g[s * 3 + 2] = ws[s] * nz; }
    NORMAL[0] = nx; NORMAL[1] = ny; NORMAL[2] = nz;
    return { d, inside: Math.min(alpha, 1 - alpha, beta, 1 - beta), normal: NORMAL };
}
