/**
 * ADR-309 D1 and D3: a Boolean's record of which vertices it judged one
 * point. Each decision is made once and kept: the vertices judged the same
 * are merged into one class (a union–find), so "the same point" is
 * symmetric and transitive by construction, as in Segal's tolerant
 * polyhedral modeling (1990) and Jackson's local tolerances (1995).
 *
 * A decision that contradicts the record is caught when it is made, not by
 * a later step that asks again:
 *
 * - two members of one class stand farther apart than their band (A was
 *   judged B, B was judged C, and A is not near C);
 * - a class is wider than the near value of one of its members: Segal's
 *   distance to the nearest vertex judged apart from it, so the class
 *   reaches past a vertex it does not hold.
 *
 * Stage 2 adds which vertex lies on which face of the other operand
 * (vertex–face), decided once by the imprint (`CornerOnFace.ts`) and read
 * by the classifier (D4): a vertex's answer to "on the other solid's
 * boundary?" is the record's where it holds one, and is otherwise asked
 * once and kept, so every piece at the vertex reads the same answer.
 *
 * The record is per Boolean and is not saved.
 * @internal
 */
import type { Face, Vertex } from '../half-edge/HalfEdgeMesh';

/** An axis-aligned box round a class's points, kept as it grows. */
interface ClassBox { lo: [number, number, number]; hi: [number, number, number] }

const boxOf = (v: Vertex): ClassBox => {
    const { x, y, z } = v.position;
    return { lo: [x, y, z], hi: [x, y, z] };
};

/** The diagonal of the box round both boxes: no two of their points stand farther apart. */
function unionDiagonal(p: ClassBox, q: ClassBox): number {
    let s = 0;
    for (let i = 0; i < 3; i++) {
        const d = Math.max(p.hi[i], q.hi[i]) - Math.min(p.lo[i], q.lo[i]);
        s += d * d;
    }
    return Math.sqrt(s);
}

/**
 * Two vertices the record holds as one point and also as apart.
 * @internal
 */
export interface CoincidenceContradiction {
    /** Where the decision that contradicted the record was made (a seam id). */
    readonly at: string;
    readonly u: Vertex;
    readonly v: Vertex;
    /** How far apart `u` and `v` stand. */
    readonly gap: number;
}

/**
 * The record itself.
 * @internal
 */
export class CoincidenceRecord {
    private readonly parent = new Map<Vertex, Vertex>();
    private readonly members = new Map<Vertex, Vertex[]>();
    /** Where each class was last joined, for the refusal's message. */
    private readonly where = new Map<Vertex, string>();
    /** Each class's box, kept by its root. */
    private readonly box = new Map<Vertex, ClassBox>();

    private readonly band: (u: Vertex, v: Vertex) => number;
    private readonly least: number;
    /** ADR-309 stage 2: the face of the other operand each vertex was judged to lie on. */
    private readonly faceOf = new Map<Vertex, Face>();
    /** Each vertex's answer to "on the other operand's boundary?", once given. */
    private readonly onBoundary = new Map<Vertex, boolean>();

    /**
     * @param band the distance within which two vertices may be one point (ADR-309 D2).
     * @param least a distance no pair's `band` is below. Two classes whose
     *   points all fit in a box this wide join without a pairwise check, so
     *   a join costs the product of the classes' sizes only where a class is
     *   wider than the least band.
     */
    constructor(band: (u: Vertex, v: Vertex) => number, least = 0) { this.band = band; this.least = least; }

    private root(v: Vertex): Vertex {
        let r = v;
        for (let p = this.parent.get(r); p && p !== r; p = this.parent.get(r)) r = p;
        // Path compression.
        for (let x = v; x !== r;) { const p = this.parent.get(x)!; this.parent.set(x, r); x = p; }
        return r;
    }

    private classOf(v: Vertex): Vertex[] {
        if (!this.parent.has(v)) { this.parent.set(v, v); this.members.set(v, [v]); this.box.set(v, boxOf(v)); }
        return this.members.get(this.root(v))!;
    }

    /** Whether `u` and `v` are held as one point. */
    same(u: Vertex, v: Vertex): boolean {
        return u === v || (this.parent.has(u) && this.parent.has(v) && this.root(u) === this.root(v));
    }

    /**
     * Record that `u` and `v` were judged one point at `at`. Returns the
     * contradiction when the merged class would hold two vertices farther
     * apart than their band, and leaves the record unchanged then.
     */
    join(u: Vertex, v: Vertex, at: string): CoincidenceContradiction | null {
        const cu = this.classOf(u), cv = this.classOf(v);
        if (cu === cv) return null;
        const bu = this.box.get(this.root(cu[0]))!, bv = this.box.get(this.root(cv[0]))!;
        if (!(unionDiagonal(bu, bv) <= this.least)) {
            for (const x of cu) {
                for (const y of cv) {
                    const gap = x.position.distanceTo(y.position);
                    if (gap > this.band(x, y)) return { at, u: x, v: y, gap };
                }
            }
        }
        const [big, small] = cu.length >= cv.length ? [cu, cv] : [cv, cu];
        const rb = this.root(big[0]), rs = this.root(small[0]);
        this.parent.set(rs, rb);
        big.push(...small);
        this.members.delete(rs);
        const kb = this.box.get(rb)!, ks = this.box.get(rs)!;
        for (let i = 0; i < 3; i++) { kb.lo[i] = Math.min(kb.lo[i], ks.lo[i]); kb.hi[i] = Math.max(kb.hi[i], ks.hi[i]); }
        this.box.delete(rs);
        this.where.set(rb, at);
        return null;
    }

    /**
     * Record that `v` was judged to lie on `face`, a face of the other
     * operand (ADR-309 stage 2, vertex–face). The first decision stands:
     * a vertex judged on one face is not judged again on another.
     */
    placeOnFace(v: Vertex, face: Face): void {
        if (this.faceOf.has(v)) return;
        this.faceOf.set(v, face);
        this.onBoundary.set(v, true);
    }

    /** The face of the other operand `v` was judged to lie on, if any. */
    faceUnder(v: Vertex): Face | undefined {
        return this.faceOf.get(v);
    }

    /**
     * Whether `v` lies on the other operand's boundary (ADR-309 D4): `true`
     * where the record holds it on a face of it; otherwise `decide`'s
     * answer, asked once and kept, so later steps read the same answer.
     */
    isOnBoundary(v: Vertex, decide: () => boolean): boolean {
        let on = this.onBoundary.get(v);
        if (on === undefined) { on = decide(); this.onBoundary.set(v, on); }
        return on;
    }

    /** The classes of more than one vertex. */
    classes(): Vertex[][] {
        return [...this.members.values()].filter((c) => c.length > 1);
    }

    /** The largest distance between two members of `c`. */
    static width(c: readonly Vertex[]): number {
        let w = 0;
        for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) w = Math.max(w, c[i].position.distanceTo(c[j].position));
        return w;
    }

    /**
     * Segal's near-value test: a class wider than `floor` must not reach a
     * vertex it does not hold. A vertex of `others` outside the class that
     * stands nearer a member than the class is wide, and farther than
     * `floor` (within it, two vertices are one point to every step and the
     * topology decides), contradicts the record. `others` is read once,
     * through a grid with cells as wide as the widest such class.
     */
    nearValueContradiction(others: Iterable<Vertex>, floor: number): CoincidenceContradiction | null {
        // A class whose box is no wider than the floor is no wider: its width is not read.
        const wide = [...this.members.entries()]
            .filter(([r, c]) => c.length > 1 && unionDiagonal(this.box.get(r)!, this.box.get(r)!) > floor)
            .map(([, c]) => ({ c, w: CoincidenceRecord.width(c) })).filter((x) => x.w > floor);
        if (wide.length === 0) return null;
        const cell = Math.max(...wide.map((x) => x.w));
        const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
        const grid = new Map<string, Vertex[]>();
        for (const v of others) {
            const k = key(Math.floor(v.position.x / cell), Math.floor(v.position.y / cell), Math.floor(v.position.z / cell));
            const list = grid.get(k);
            if (list) list.push(v); else grid.set(k, [v]);
        }
        for (const { c, w } of wide) {
            const held = new Set(c);
            for (const m of c) {
                const ix = Math.floor(m.position.x / cell), iy = Math.floor(m.position.y / cell), iz = Math.floor(m.position.z / cell);
                for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
                    for (const o of grid.get(key(ix + dx, iy + dy, iz + dz)) ?? []) {
                        if (held.has(o)) continue;
                        const gap = m.position.distanceTo(o.position);
                        if (gap > floor && gap < w) return { at: this.where.get(this.root(m)) ?? '', u: m, v: o, gap };
                    }
                }
            }
        }
        return null;
    }
}
