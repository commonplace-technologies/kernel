/**
 * Damage in a mesh file: where it contradicts itself, and its repair.
 *
 * A file is damaged where it states two things that can't both be true
 * (#1329). Two kinds are found:
 *
 * - a crack: a seam whose two sides miss each other by more than the
 *   part's linear tolerance (the build closes anything narrower) and no
 *   more than {@link MESH_REPAIR_REL} of its size (anything wider is an
 *   opening the file means);
 * - a fold: two triangles on one edge lying flat on each other, wound
 *   opposite ways, so the surface turns back on itself.
 *
 * Touching solids, fins, deliberate openings, corners within the file's
 * precision and uneven flat faces are not damage, and are not looked for.
 *
 * The repair moves corners, so it is applied only when asked
 * (`repair: true`) and only when no corner moves farther than
 * {@link MESH_REPAIR_REL} of the part's size. A fold is repaired by moving
 * the thinner triangle's far corner onto the shared edge, where the
 * triangle comes to nothing and its partner is cut in two at that corner;
 * a crack, by joining its sides (`closeSeams`), moving each corner no
 * farther than the widest crack.
 * @internal
 */
import { closeSeams, hypot3, IMPORT_SEAM_REL, libm, MESH_REPAIR_REL, PLANARITY_REL, stlRoundingFloor } from '@commonplace-technologies/kernel/step-support';
import type { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import type { StlMesh } from './stlMesh';
import { maxOf, pushAll } from '@commonplace-technologies/kernel/step-support';

type V3 = [number, number, number];

/**
 * One place where a mesh file contradicts itself: what kind of damage,
 * where (a point near it, in the file's units), and how big (a crack's
 * width; for a fold, the farthest its repair moves a corner).
 * @internal
 */
export interface MeshDefect {
    readonly kind: 'crack' | 'fold';
    readonly at: readonly [number, number, number];
    readonly size: number;
    /** How far the place reaches from `at`: its farthest corner. */
    readonly reach: number;
    /** Whether the place is in a piece of the file that is closed as written, each side between two triangles that run it opposite ways. */
    readonly inClosedPiece: boolean;
}

/**
 * What {@link findMeshDamage} found: each place, and the farthest a repair of all of them would move a corner.
 * @internal
 */
export interface MeshDamage {
    readonly defects: readonly MeshDefect[];
    readonly farthestMove: number;
    /** The part's diagonal, in the file's units. */
    readonly size: number;
    /** Whether every edge of the file has a triangle on both sides (or more). */
    readonly closed: boolean;
}

/** Unfolding one fold can leave another behind it (a stack of slivers): how many steps each fold may take. */
const STEPS_PER_FOLD = 24;

const at = (pos: ArrayLike<number>, v: number): V3 => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => hypot3(a[0], a[1], a[2]);

/** The point of the line through `a b` (of segment `a b`, with `clamp`) nearest `p`, with its parameter along it (0 at `a`, 1 at `b`). */
function nearestOnSegment(p: V3, a: V3, b: V3, clamp = true): { q: V3; s: number } {
    const d = sub(b, a), dd = dot(d, d);
    const t = dd > 0 ? dot(sub(p, a), d) / dd : 0;
    const s = clamp ? Math.min(1, Math.max(0, t)) : t;
    return { q: [a[0] + s * d[0], a[1] + s * d[1], a[2] + s * d[2]], s };
}

function diagonalOf(pos: ArrayLike<number>, n: number): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < n; v++) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pos[v * 3 + k]); hi[k] = Math.max(hi[k], pos[v * 3 + k]); }
    return n ? hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
}

/** Undirected edge → the triangles on it, for triangles given as `tris` (three corner indices each). */
function edgeTriangles(tris: ArrayLike<number>, nV: number): Map<number, number[]> {
    const m = new Map<number, number[]>();
    for (let t = 0; t < tris.length / 3; t++) {
        for (let k = 0; k < 3; k++) {
            const a = tris[t * 3 + k], b = tris[t * 3 + ((k + 1) % 3)];
            const key = Math.min(a, b) * nV + Math.max(a, b);
            const l = m.get(key);
            if (l) l.push(t); else m.set(key, [t]);
        }
    }
    return m;
}

function unitNormal(pos: ArrayLike<number>, tris: ArrayLike<number>, t: number): V3 | null {
    const a = at(pos, tris[t * 3]), b = at(pos, tris[t * 3 + 1]), c = at(pos, tris[t * 3 + 2]);
    const u = sub(b, a), v = sub(c, a);
    const n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = len(n);
    return l > 0 ? [n[0] / l, n[1] / l, n[2] / l] : null;
}

/** A fold: the edge `a b`, the thinner triangle `thin` with its far corner `apex`, and its partner `other`. */
interface Fold { a: number; b: number; thin: number; apex: number; other: number; move: number }

function foldsOf(pos: ArrayLike<number>, tris: ArrayLike<number>, nV: number): Fold[] {
    const flat = -libm.cos(PLANARITY_REL);
    const out: Fold[] = [];
    for (const [key, ts] of edgeTriangles(tris, nV)) {
        if (ts.length !== 2) continue;
        const n0 = unitNormal(pos, tris, ts[0]), n1 = unitNormal(pos, tris, ts[1]);
        if (!n0 || !n1 || dot(n0, n1) > flat) continue;
        const a = Math.floor(key / nV), b = key % nV;
        const apexOf = (t: number) => [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]].find((v) => v !== a && v !== b)!;
        const reach = (t: number) => { const p = at(pos, apexOf(t)); return len(sub(p, nearestOnSegment(p, at(pos, a), at(pos, b), false).q)); };
        const [thin, other] = reach(ts[0]) <= reach(ts[1]) ? [ts[0], ts[1]] : [ts[1], ts[0]];
        out.push({ a, b, thin, apex: apexOf(thin), other, move: reach(thin) });
    }
    return out;
}

/** A crack: an open corner `v` within the crack band of an open side `a b` it is not on, `gap` from it. */
interface Crack { v: number; a: number; b: number; gap: number }

function cracksOf(pos: ArrayLike<number>, tris: ArrayLike<number>, nV: number, size: number): Crack[] {
    const lo = IMPORT_SEAM_REL * size, hi = MESH_REPAIR_REL * size;
    const open: [number, number][] = [];
    for (const [key, ts] of edgeTriangles(tris, nV)) if (ts.length === 1) open.push([Math.floor(key / nV), key % nV]);
    if (!open.length) return [];
    // Open sides by their least x, swept: a side is near a corner only if their x ranges meet within `hi`.
    const sides = open.map(([a, b]) => ({ a, b, x0: Math.min(pos[a * 3], pos[b * 3]) - hi, x1: Math.max(pos[a * 3], pos[b * 3]) + hi })).sort((s, t) => s.x0 - t.x0);
    const corners = [...new Set(open.flat())].sort((u, v) => pos[u * 3] - pos[v * 3]);
    const out: Crack[] = [];
    let first = 0;
    for (const v of corners) {
        const x = pos[v * 3], p = at(pos, v);
        let best: Crack | undefined;
        for (let i = first; i < sides.length && sides[i].x0 <= x; i++) {
            const s = sides[i];
            if (s.x1 < x || s.a === v || s.b === v) continue;
            const gap = len(sub(p, nearestOnSegment(p, at(pos, s.a), at(pos, s.b)).q));
            if (gap <= hi && (!best || gap < best.gap)) best = { v, a: s.a, b: s.b, gap };
        }
        // Nearer than the linear tolerance is one seam already (the build closes it); a crack only past it.
        if (best && best.gap > lo) out.push(best);
        while (first < sides.length && sides[first].x1 < x - hi) first++;
    }
    return out;
}

/** Triangles joined into places: each group of folds whose triangles touch is one place. */
function places<T>(items: T[], verticesOf: (t: T) => number[]): T[][] {
    const parent = new Map<number, number>();
    const find = (x: number): number => { let r = x; while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
    for (const it of items) { const [v0, ...rest] = verticesOf(it); if (!parent.has(v0)) parent.set(v0, v0); for (const v of rest) { if (!parent.has(v)) parent.set(v, v); parent.set(find(v), find(v0)); } }
    const groups = new Map<number, T[]>();
    for (const it of items) { const r = find(verticesOf(it)[0]); const g = groups.get(r); if (g) g.push(it); else groups.set(r, [it]); }
    return [...groups.values()];
}

/**
 * Where `mesh` contradicts itself: its cracks and folds, one entry for
 * each place, with the farthest a repair of all of them would move a
 * corner.
 * @internal
 */
export function findMeshDamage(mesh: StlMesh): MeshDamage {
    const { pos, tri, nV } = mesh;
    const size = diagonalOf(pos, nV);
    const defects: MeshDefect[] = [];
    let farthestMove = 0;
    const center = (vs: number[]): V3 => { const s: V3 = [0, 0, 0]; for (const v of vs) for (let k = 0; k < 3; k++) s[k] += pos[v * 3 + k] / vs.length; return s; };
    const reachOf = (c: V3, vs: number[]) => maxOf(vs.map((v) => len(sub(at(pos, v), c))));
    for (const g of places(foldsOf(pos, tri, nV), (f) => [tri[f.thin * 3], tri[f.thin * 3 + 1], tri[f.thin * 3 + 2]])) {
        const move = maxOf(g.map((f) => f.move));
        const c = center(g.flatMap((f) => [f.a, f.b]));
        defects.push({ kind: 'fold', at: c, size: move, reach: reachOf(c, g.flatMap((f) => [f.a, f.b, f.apex])), inClosedPiece: g.every((f) => mesh.closed[mesh.component[f.thin]]) });
        farthestMove = Math.max(farthestMove, move);
    }
    for (const g of places(cracksOf(pos, tri, nV, size), (c) => [c.v, c.a, c.b])) {
        const gap = maxOf(g.map((c) => c.gap));
        const c = center(g.map((x) => x.v));
        defects.push({ kind: 'crack', at: c, size: gap, reach: reachOf(c, g.flatMap((x) => [x.v, x.a, x.b])), inClosedPiece: false });
        farthestMove = Math.max(farthestMove, gap);
    }
    let closed = true;
    for (const ts of edgeTriangles(tri.subarray(0, mesh.nT * 3), nV).values()) if (ts.length === 1) { closed = false; break; }
    return { defects, farthestMove, size, closed };
}

/**
 * Whether a repair of `damage` stays within {@link MESH_REPAIR_REL} of the part's size.
 * @internal
 */
export const repairable = (damage: MeshDamage): boolean => damage.farthestMove <= MESH_REPAIR_REL * damage.size;

/**
 * `mesh`'s triangles, as flat corners (nine numbers each), with its folds
 * and cracks repaired: each fold's thinner triangle has its far corner
 * moved onto the shared edge and is left out, its partner cut in two
 * there; each crack's sides joined. Returns the corners and the farthest
 * any corner moved.
 * @internal
 */
export function repairMeshDamage(mesh: StlMesh, damage: MeshDamage): { corners: Float64Array; moved: number } {
    const positions = Array.from(mesh.pos.subarray(0, mesh.nV * 3));
    const start = positions.slice();
    let tris = Array.from(mesh.tri.subarray(0, mesh.nT * 3));
    let big = 0;
    for (const x of positions) big = Math.max(big, Math.abs(x));
    // Two corners this close are one point to the file's own rounding.
    const near = stlRoundingFloor(big, mesh.roundoff);
    const rounds = STEPS_PER_FOLD * (damage.defects.length + 1);
    for (let round = 0; round < rounds; round++) {
        const folds = foldsOf(positions, tris, positions.length / 3);
        if (!folds.length) break;
        let did = false;
        const gone = new Set<number>(), touched = new Set<number>();
        const added: number[] = [];
        const byEdge = edgeTriangles(tris, positions.length / 3);
        const used = new Set(tris);
        const hits = (x: V3, r: number) => { for (const v of used) if (len(sub(x, at(positions, v))) <= r) return true; return false; };
        const nV = positions.length / 3;
        const across = (u: number, w: number, not: number) => {
            const ts = byEdge.get(Math.min(u, w) * nV + Math.max(u, w))?.filter((t) => t !== not);
            return ts && ts.length === 1 ? ts[0] : undefined;
        };
        // Joining corner `v` onto corner `e` keeps the surface a surface only when the corners next to both are the
        // far corners of the triangles on side v–e (the link condition of an edge collapse); otherwise a side would
        // end up between four triangles.
        const collapses = (v: number, e: number) => {
            const nextTo = (x: number) => { const r = new Set<number>(); for (let t = 0; t < tris.length / 3; t++) { const c = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]]; if (c.includes(x)) for (const y of c) if (y !== x) r.add(y); } return r; };
            const nv = nextTo(v), ne = nextTo(e), far = new Set<number>();
            for (const t of byEdge.get(Math.min(v, e) * nV + Math.max(v, e)) ?? []) for (const y of [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]]) if (y !== v && y !== e) far.add(y);
            for (const y of nv) if (y !== e && ne.has(y) && !far.has(y)) return false;
            return true;
        };
        for (const f of folds) {
            if (touched.has(f.thin) || touched.has(f.apex)) continue;
            // The far corner onto the line of the shared edge: the thin triangle's three corners then lie on one line,
            // and the triangle across its longest side is cut in two at the middle one.
            const p = at(positions, f.apex), { q, s } = nearestOnSegment(p, at(positions, f.a), at(positions, f.b), false);
            // Landing on an end (within the file's rounding, where the weld would join them), the corner joins that end:
            // the thin triangle comes to nothing and nothing is cut.
            const end = [f.a, f.b].find((e) => len(sub(q, at(positions, e))) <= near);
            if (end !== undefined && !collapses(f.apex, end)) continue;
            if (end !== undefined) {
                for (let k = 0; k < 3; k++) positions[f.apex * 3 + k] = positions[end * 3 + k];
                touched.add(f.thin); touched.add(f.apex); gone.add(f.thin);
                tris = tris.map((v) => (v === f.apex ? end : v));
                did = true;
                break;
            }
            const [mid0, u, w] = s < 0 ? [f.a, f.apex, f.b] : s > 1 ? [f.b, f.a, f.apex] : [f.apex, f.a, f.b];
            const o = across(u, w, f.thin);
            if (o === undefined || touched.has(o)) continue;
            // Landing on another corner it shares a triangle with, the corner joins it (the side between them comes to
            // nothing, with the triangles on it), and that corner is the one the triangle across is cut at.
            let mid = mid0;
            if (mid0 === f.apex) {
                const ring = new Set<number>();
                for (let t = 0; t < tris.length / 3; t++) {
                    const c = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
                    if (c.includes(f.apex)) for (const v of c) if (v !== f.apex) ring.add(v);
                }
                const onto = [...ring].find((v) => v !== f.a && v !== f.b && len(sub(q, at(positions, v))) <= near);
                if (onto === undefined && hits(q, near)) continue;
                if (onto !== undefined) {
                    const co = [tris[o * 3], tris[o * 3 + 1], tris[o * 3 + 2]];
                    const farO = co.find((v) => v !== u && v !== w)!;
                    if (co.includes(onto) || !collapses(f.apex, onto) || byEdge.has(Math.min(onto, farO) * nV + Math.max(onto, farO))) continue;
                    touched.add(onto);
                    tris = tris.map((v) => (v === f.apex ? onto : v));
                    mid = onto;
                }
            }
            const c = [tris[o * 3], tris[o * 3 + 1], tris[o * 3 + 2]];
            if (c.includes(mid)) continue;
            // The cut's new side must not be one the surface already has, or it would lie between four triangles.
            const far = c.find((v) => v !== u && v !== w)!;
            if (byEdge.has(Math.min(mid, far) * nV + Math.max(mid, far))) continue;
            if (mid === mid0) for (let k = 0; k < 3; k++) positions[f.apex * 3 + k] = q[k];
            touched.add(f.thin); touched.add(o); touched.add(f.apex);
            gone.add(f.thin); gone.add(o);
            const k = c.findIndex((v, i) => (v === u && c[(i + 1) % 3] === w) || (v === w && c[(i + 1) % 3] === u));
            const [x, y, z] = [c[k], c[(k + 1) % 3], c[(k + 2) % 3]];
            added.push(x, mid, z, mid, y, z);
            did = true;
            break;
        }
        const kept: number[] = [];
        for (let t = 0; t < tris.length / 3; t++) {
            if (gone.has(t)) continue;
            const c = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
            if (c[0] !== c[1] && c[1] !== c[2] && c[0] !== c[2]) pushAll(kept, c);
        }
        tris = kept.concat(added);
        if (!did) break;
    }
    let joined = 0;
    if (damage.defects.some((d) => d.kind === 'crack')) {
        const widest = maxOf(damage.defects.filter((d) => d.kind === 'crack').map((d) => d.size));
        // Each triangle its own face; the planes are not read by the seam closer's join and split.
        const soup = { positions, tris, triFace: Array.from({ length: tris.length / 3 }, (_, t) => t), triPlane: new Array<number>((tris.length / 3) * 4).fill(0) };
        closeSeams(soup, widest);
        tris = soup.tris;
        joined = widest;
    }
    // A seam's corners are joined by index, not moved, so a crack counts at its width.
    let moved = joined;
    for (let v = 0; v < start.length / 3; v++) moved = Math.max(moved, len(sub(at(positions, v), at(start, v))));
    const corners = new Float64Array(tris.length * 3);
    for (let i = 0; i < tris.length; i++) for (let k = 0; k < 3; k++) corners[i * 3 + k] = positions[tris[i] * 3 + k];
    return { corners, moved };
}

/**
 * Whether a fold of `damage` in a piece closed as written lies on an opening of a body the read built from the file
 * (in meters, `meters` to the meter from the file's unit): the read could not resolve that fold. A piece open as
 * written, or with sides among three triangles or more, may come in open for its own reasons.
 * @internal
 */
export function foldOnOpening(damage: MeshDamage, bodies: readonly HalfEdgeMesh[], meters: number): boolean {
    const folds = damage.defects.filter((d) => d.kind === 'fold' && d.inClosedPiece);
    if (!folds.length) return false;
    const slack = IMPORT_SEAM_REL * damage.size * meters;
    for (const mesh of bodies) for (const h of mesh.halfEdges.values()) {
        if (!h.face || (h.twin && h.twin.face) || !h.prev) continue;
        const a = h.prev.vertex.position, b = h.vertex.position;
        const pa: V3 = [a.x, a.y, a.z], pb: V3 = [b.x, b.y, b.z];
        for (const f of folds) {
            const p: V3 = [f.at[0] * meters, f.at[1] * meters, f.at[2] * meters];
            if (len(sub(nearestOnSegment(p, pa, pb).q, p)) <= f.reach * meters + slack) return true;
        }
    }
    return false;
}
