/**
 * The B-rep of a segmented STL mesh: each region a face on its fitted
 * surface, each run of mesh edges between the same two regions an edge,
 * each mesh vertex where three or more regions (or an open boundary) meet
 * a vertex.
 *
 * - **Vertices** are moved onto every surface they lie on by the
 *   Gauss–Newton method (the minimum-norm step, damped, for two surfaces
 *   or three that meet at a tangent); a vertex that does not reach them all
 *   within the tolerance stops the shell. Where surfaces meet at a tangent
 *   their crossing can lie far along the contact from the file's corner,
 *   so a corner the crossing would take farther than the tolerance stays
 *   at the point nearest it within half the tolerance of every surface,
 *   found by an active-set method that solves each linearized step's
 *   quadratic program exactly.
 * - **Edges** are the curves the two surfaces meet in. The chain's points
 *   are moved onto both surfaces the same way, with the midpoint of each
 *   mesh edge, and the curve is recognized from them: a line when they are
 *   collinear, a circle or an ellipse when they lie in one plane and on
 *   one (Kåsa's circle fit; for the ellipse the conic through them, the
 *   least eigenvector of the conic's design matrix), and otherwise a cubic
 *   B-spline through them, each span a Hermite cubic whose tangents are
 *   the curve's own (the cross product of the two normals), split until
 *   every span's middle lies within the tolerance of the curve. Where the
 *   two surfaces meet at a tangent and cross far along the contact from
 *   the file's edge, its points stay by the file's (as a corner does) and
 *   the midpoints that slid are left out, when the edge they give is a
 *   line, a circle, or a spline split at points held the same way, that
 *   lies on both surfaces; otherwise it runs on the crossing.
 * @internal
 */
import { heNext, vertexAt, type StlMesh } from './stlMesh';
import { demoteRegion, type StlSegmentation } from './stlSegment';
import { add, cross, dist, dot, eigenVector3, fitCircle2, len, perpendicular, scale, solveDense, sub, symmetricEigen, unit, type V3 } from './stlMath';
import { signedDistance, surfaceNormal, type FitSurface } from './stlSurface';
import { UNIT_ZERO } from '@commonplace-technologies/kernel/step-support';
import { STL_BAND_MARGIN, STL_CONIC_REACH, STL_CONIC_SAG, STL_CORNER_BAND, STL_EDGE_OFF_REL, STL_SMOOTH_COS } from '@commonplace-technologies/kernel/step-support';
import { hypot2 } from '@commonplace-technologies/kernel/step-support';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { maxOf } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export type BrepCurve =
    | { type: 'line' }
    | { type: 'circle'; center: V3; normal: V3; x: V3; radius: number }
    | { type: 'ellipse'; center: V3; normal: V3; x: V3; major: number; minor: number }
    /** A cubic B-spline in Bézier form: `3k + 1` control points, a knot at every third. */
    | { type: 'bspline'; controls: V3[]; knots: number[] };

/** @internal */
export interface BrepEdge {
    from: number;
    to: number;
    curve: BrepCurve;
}

/** @internal */
export interface BrepFace {
    region: number;
    surface: FitSurface;
    sense: 1 | -1;
    /** Each loop: edges and whether it runs them from `from` to `to`. */
    loops: { edge: number; forward: boolean }[][];
}

/** @internal */
export interface BrepShell {
    closed: boolean;
    faces: BrepFace[];
}

/** @internal */
export interface StlBrep {
    vertices: V3[];
    edges: BrepEdge[];
    shells: BrepShell[];
    /** The farthest a mesh vertex of a shell was moved onto its surfaces. */
    moved: number;
}

/**
 * Why a component's shell could not be made, and the regions at the fault.
 * @internal
 */
/** The phrases naming `surfs`, as "a plane". */
const surfaceTerms = (surfs: readonly { readonly type: string }[]) => surfs.map((x) => `term.surface-${x.type}`);

class BrepRefusal extends Error {
    readonly regions: readonly number[];
    constructor(message: string, regions: readonly number[] = []) { super(message); this.regions = regions; }
}

/**
 * The most rounds of putting curved regions back as facets before a
 * component's shell is refused: each round finds every fault, each fault
 * names its regions, and the smallest curved one of them goes back to its
 * flat groups.
 */
const MAX_DEMOTION_ROUNDS = 8;

/**
 * Build the B-rep of the mesh's components. A component whose vertices or
 * edges cannot be put on its surfaces is left out of `shells` and named in
 * `refused`.
 * @internal
 */
export function buildStlBrep(m: StlMesh, seg: StlSegmentation, tol: number): StlBrep & { refused: Map<number, string>; shellComponent: number[]; shellMoved: number[] } {
    const { regions, regionOf } = seg;
    const regionAcross = (h: number): number => (m.twin[h] < 0 ? -1 : regionOf[Math.floor(m.twin[h] / 3)]);
    const isBoundary = (h: number) => regionAcross(h) !== regionOf[Math.floor(h / 3)];
    // The loop successor of boundary half-edge h in its region.
    const succ = (h: number): number => {
        const r = regionOf[Math.floor(h / 3)];
        let g = heNext(h);
        for (let guard = 0; guard < 3 * m.nT; guard++) {
            if (isBoundary(g)) return g;
            const tw = m.twin[g];
            g = heNext(tw);
            if (regionOf[Math.floor(g / 3)] !== r) throw new BrepRefusal(sentences(say('stl-fit.boundary-open')), [r]);
        }
        throw new BrepRefusal(sentences(say('stl-fit.boundary-open')), [r]);
    };
    // Corners: three regions (an open side counting as one) meet, or a region passes twice.
    const isCorner = new Uint8Array(m.nV);
    const markCorners = () => {
        isCorner.fill(0);
        const around = new Map<number, Set<number>>();
        const outCount = new Map<string, number>();
        for (let h = 0; h < 3 * m.nT; h++) {
            if (!isBoundary(h)) continue;
            const v = m.tri[h], r = regionOf[Math.floor(h / 3)];
            let s = around.get(v);
            if (!s) around.set(v, (s = new Set()));
            s.add(r); s.add(regionAcross(h));
            const key = `${v},${r}`;
            outCount.set(key, (outCount.get(key) ?? 0) + 1);
        }
        for (const [v, s] of around) if (s.size >= 3) isCorner[v] = 1;
        for (const [key, n] of outCount) if (n > 1) isCorner[Number(key.split(',')[0])] = 1;
    };
    markCorners();

    const vertexId = new Map<number, number>();
    const vertices: V3[] = [];
    const edges: BrepEdge[] = [];
    const edgeOfHalf = new Map<number, { edge: number; forward: boolean }>();
    const refused = new Map<number, string>();
    let moved = 0;

    const regionsAt = (h: number): number[] => {
        // The surfaces of every region round the vertex boundary half-edge h leaves.
        const out = new Set<number>();
        let g = h;
        for (let guard = 0; guard < 3 * m.nT; guard++) {
            out.add(regionOf[Math.floor(g / 3)]);
            const prev = heNext(heNext(g)); // the half-edge into v in g's triangle
            const tw = m.twin[prev];
            if (tw < 0) break;
            g = tw;
            if (g === h) break;
        }
        g = h;
        for (let guard = 0; guard < 3 * m.nT; guard++) {
            const tw = m.twin[g];
            if (tw < 0) break;
            g = heNext(tw);
            if (g === h) break;
            out.add(regionOf[Math.floor(g / 3)]);
        }
        return [...out];
    };
    const surfacesAt = (h: number): FitSurface[] => regionsAt(h).map((r) => regions[r].surface);
    // Two corners joined by an edge no longer than the tolerance (a sliver of a third face ending a hair from
    // the corner) are one: the later stands for the earlier.
    const alias = new Map<number, number>();
    const same = (id: number): number => { while (alias.has(id)) id = alias.get(id)!; return id; };
    const brepVertex = (v: number, h: number): number => {
        let id = vertexId.get(v);
        if (id !== undefined) return same(id);
        const p0 = vertexAt(m, v);
        const surfs = surfacesAt(h);
        const p = placeCorner(surfs, p0, tol);
        if (!p) throw new BrepRefusal(sentences(say('stl-fit.corner-off', { surfaces: surfaceTerms(surfs), off: maxOf(surfs.map((x) => Math.abs(signedDistance(x, p0)))) })), regionsAt(h));
        moved = Math.max(moved, dist(p, p0));
        id = vertices.length;
        vertices.push(p);
        vertexId.set(v, id);
        return id;
    };

    // How far an edge may stand off its surfaces: what the STEP reader can still cut a face's trim at.
    let lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < m.nV; v++) { const p = vertexAt(m, v); lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])]; }
    const edgeCap = Math.max(tol, STL_EDGE_OFF_REL * dist(lo, hi));

    const comps = new Map<number, number[]>();
    regions.forEach((r, i) => {
        const c = m.component[r.tris[0]];
        const list = comps.get(c);
        if (list) list.push(i); else comps.set(c, [i]);
    });
    const shells: BrepShell[] = [];
    const shellComponent: number[] = [];
    const shellMoved: number[] = [];
    for (const [comp, regs] of [...comps].sort((a, b) => a[0] - b[0])) {
        moved = 0;
        for (let round = 0; ; round++) {
            const mark = { v: vertices.length, e: edges.length, ids: new Map(vertexId), halves: new Map(edgeOfHalf), alias: new Map(alias), moved };
            const faces: BrepFace[] = [];
            const faults: BrepRefusal[] = [];
            for (const r of regs) {
                try {
                    faces.push(faceOf(r));
                } catch (e) {
                    if (!(e instanceof BrepRefusal)) throw e;
                    faults.push(e);
                }
            }
            if (!faults.length) {
                shells.push({ closed: m.closed[comp], faces });
                shellComponent.push(comp);
                shellMoved.push(moved);
                break;
            }
            vertices.length = mark.v; edges.length = mark.e;
            vertexId.clear(); for (const [k, v] of mark.ids) vertexId.set(k, v);
            edgeOfHalf.clear(); for (const [k, v] of mark.halves) edgeOfHalf.set(k, v);
            alias.clear(); for (const [k, v] of mark.alias) alias.set(k, v);
            moved = mark.moved;
            // At each fault the smallest curved region goes back to its facets, and the component is tried again.
            const worst = new Set<number>();
            for (const f of faults) {
                const curved = f.regions.filter((r) => r >= 0 && regions[r].surface.type !== 'plane');
                if (curved.length) worst.add(curved.reduce((x, y) => (regions[y].tris.length < regions[x].tris.length ? y : x)));
            }
            if (!worst.size || round >= MAX_DEMOTION_ROUNDS) { refused.set(comp, faults[0].message); break; }
            for (const w of worst) for (const f of demoteRegion(seg, w)) if (f !== w) regs.push(f);
            markCorners();
        }
    }
    for (const e of edges) { e.from = same(e.from); e.to = same(e.to); }
    return { vertices, edges, shells, moved: Math.max(0, maxOf(shellMoved)), refused, shellComponent, shellMoved };

    /** Region `r` as a face: its boundary cycles, each split into edges at its corners. */
    function faceOf(r: number): BrepFace {
        const region = regions[r];
        const seen = new Set<number>();
        const loops: BrepFace['loops'] = [];
        for (const t of region.tris) for (let k = 0; k < 3; k++) {
            const h0 = 3 * t + k;
            if (!isBoundary(h0) || seen.has(h0)) continue;
            const cycle: number[] = [];
            for (let h = h0, guard = 0; !seen.has(h); h = succ(h), guard++) {
                if (guard > 3 * m.nT) throw new BrepRefusal(sentences(say('stl-fit.boundary-open')), [r]);
                seen.add(h); cycle.push(h);
            }
            const loop = loopEdges(cycle, r);
            if (loop.length) loops.push(loop);
        }
        return { region: r, surface: region.surface, sense: region.sense, loops };
    }

    /** Split a boundary cycle into edges at its corners. */
    function loopEdges(cycle: number[], r: number): { edge: number; forward: boolean }[] {
        let start = cycle.findIndex((h) => isCorner[m.tri[h]]);
        let closedEdge = false;
        if (start < 0) {
            // No corner: one closed edge, starting at the least vertex (as its other side does).
            closedEdge = true;
            let best = 0;
            cycle.forEach((h, i) => { if (m.tri[h] < m.tri[cycle[best]]) best = i; });
            start = best;
        }
        const order = [...cycle.slice(start), ...cycle.slice(0, start)];
        const out: { edge: number; forward: boolean }[] = [];
        let run: number[] = [];
        const flush = () => {
            if (!run.length) return;
            const known = edgeOfHalf.get(run[0]);
            if (known) { if (known.edge >= 0) out.push(known); }
            else {
                const tw = m.twin[run[0]];
                const other = tw >= 0 ? edgeOfHalf.get(tw) : undefined;
                // An edge between two corners made one is no edge (`edge` −1 on both sides).
                const use = other ? { edge: other.edge, forward: !other.forward } : { edge: makeEdge(run, r), forward: true };
                for (const h of run) edgeOfHalf.set(h, use);
                if (use.edge >= 0) out.push(use);
            }
            run = [];
        };
        for (const h of order) {
            if (run.length && isCorner[m.tri[h]] && !closedEdge) flush();
            run.push(h);
        }
        flush();
        return out;
    }

    function makeEdge(run: number[], r: number): number {
        const vs = [m.tri[run[0]], ...run.map((h) => m.tri[heNext(h)])];
        const from = brepVertex(vs[0], run[0]);
        const lastH = run[run.length - 1];
        const to = vs[vs.length - 1] === vs[0] ? from : brepVertex(vs[vs.length - 1], succ(lastH));
        const across = regionAcross(run[0]);
        const sA = regions[r].surface, sB = across >= 0 ? regions[across].surface : null;
        const surfs = sB ? [sA, sB] : [sA];
        // Points along the chain, on both surfaces: vertices and mesh-edge midpoints. `held`: where the two surfaces
        // meet at a tangent and cross far along the contact from the file's edge, its points stay by the file's.
        const chain = (held: boolean): { pts: V3[]; far: number; slid: boolean; dropped: V3[] } => {
            const pts: V3[] = [vertices[from]];
            const dropped: V3[] = [];
            let far = 0, slid = false;
            for (let i = 0; i + 1 < vs.length; i++) {
                const a = vertexAt(m, vs[i]), b = vertexAt(m, vs[i + 1]);
                const q = scale(add(a, b), 0.5);
                const mid = ontoAll(surfs, q, tol);
                if (!mid) throw new BrepRefusal(sentences(say('stl-fit.edge-off', { surfaces: surfaceTerms(surfs), off: maxOf(surfs.map((x) => Math.abs(signedDistance(x, a)))) })), [r, across]);
                // A side's middle stands off a curved surface by the side's sag: moved onto both surfaces it may go
                // that far and the tolerance. Farther, beside an end that slides as far, it has slid along the
                // contact and says nothing of where the file has the edge; the side's ends do.
                const slides = (v: V3) => { const e = ontoAll(surfs, v, tol); return !e || dist(e, v) > tol; };
                if (held && dist(mid, q) > tol + maxOf(surfs.map((x) => Math.abs(signedDistance(x, q)))) && (slides(a) || slides(b))) { slid = true; dropped.push(q); }
                else pts.push(mid);
                if (i + 1 < vs.length - 1) {
                    const p = held ? onSeam(surfs, b, tol) : ontoAll(surfs, b, tol);
                    if (!p) throw new BrepRefusal(sentences(say('stl-fit.edge-off#between')), [r, across]);
                    far = Math.max(far, dist(p, b));
                    pts.push(p);
                }
            }
            pts.push(vertices[to]);
            return { pts, far, slid: slid || far > tol, dropped };
        };
        // Points nearer each other than the tolerance say nothing apart: a spline span between them would be a
        // hair long, too short for a trim to be cut at (a mesh vertex beside a corner).
        const curveOf = (pts: V3[], held = false): BrepCurve => {
            const spaced = [pts[0]];
            for (let i = 1; i < pts.length - 1; i++) if (dist(pts[i], spaced[spaced.length - 1]) > STL_CONIC_SAG * tol) spaced.push(pts[i]);
            while (spaced.length > 1 && dist(spaced[spaced.length - 1], pts[pts.length - 1]) <= STL_CONIC_SAG * tol) spaced.pop();
            spaced.push(pts[pts.length - 1]);
            const on = spaced.length >= 2 ? spaced : pts;
            // A spline split at held points is kept only where it lies on both surfaces along its whole length: between
            // points off the crossing the surfaces' tangents can turn a span far off them.
            const kept = held ? recognizeCurve(on, surfs, tol, from === to, (q) => onSeam(surfs, q, tol)) : null;
            return kept && (kept.type !== 'bspline' || splineOff(kept, surfs) <= tol) ? kept : recognizeCurve(on, surfs, tol, from === to);
        };
        const heldOnSurfaces = (curve: BrepCurve, at: readonly V3[]): boolean => {
            // A spline's spans were split at points held by the file's as its own are: it is one where it lies on
            // both surfaces along its whole length.
            if (curve.type === 'bspline') return splineOff(curve, surfs) <= tol;
            if (curve.type !== 'line' && curve.type !== 'circle') return false;
            const near = (q: V3): V3 => {
                if (curve.type === 'circle') return add(curve.center, scale(unit(sub(sub(q, curve.center), scale(curve.normal, dot(sub(q, curve.center), curve.normal)))), curve.radius));
                const a = vertices[from], d = sub(vertices[to], a), l2 = dot(d, d);
                return l2 > 0 ? add(a, scale(d, Math.min(1, Math.max(0, dot(sub(q, a), d) / l2)))) : a;
            };
            return at.every((q) => surfs.every((sf) => Math.abs(signedDistance(sf, near(q))) <= tol));
        };
        let c = chain(true);
        let curve: BrepCurve | null = null;
        if (vs[0] === vs[vs.length - 1] || !c.pts.every((p) => dist(p, vertices[from]) <= tol)) {
            curve = curveOf(c.pts, c.slid);
            // A seam held by the file's points is one only where it stays on both surfaces: a line or a circle beside
            // the sides whose middles it left out, a spline (split at held points too) along its whole length.
            // Otherwise it runs on the crossing as the surfaces have it.
            if (c.slid && !heldOnSurfaces(curve, c.dropped)) { c = chain(false); curve = null; }
        }
        moved = Math.max(moved, c.far);
        const pts = c.pts;
        if (vs[0] !== vs[vs.length - 1] && pts.every((p) => dist(p, vertices[from]) <= tol)) {
            if (to !== from) alias.set(to, from);
            return -1;
        }
        curve ??= curveOf(pts);
        // A spline that halving its spans did not bring onto both surfaces (where they part between two of the
        // chain's points, or meet too shallow for a split to find the edge) would be refused by the reader with
        // the whole shell: the region is refused here, so the smaller one goes back to its facets.
        const off = curve.type === 'bspline' ? splineOff(curve, surfs) : 0;
        if (off > edgeCap) throw new BrepRefusal(sentences(say('stl-fit.edge-off', { surfaces: surfaceTerms(surfs), off })), [r, across]);
        edges.push({ from, to, curve });
        return edges.length - 1;
    }
}

/**
 * Move `p` onto every surface in `surfs` by damped minimum-norm Gauss–Newton
 * steps, or null when it does not get within `tol` of them all. `anchored`
 * (a corner): each step solves the linearized surfaces for the point nearest
 * `p`, not nearest the last step, so a corner where two of them meet at a
 * tangent does not slide along their contact (a step from the last point
 * slides a little each time, and the slides add up).
 * @internal
 */
function ontoAll(surfs: readonly FitSurface[], p: V3, tol: number, anchored = false): V3 | null {
    let x = p;
    const k = surfs.length;
    // The point met nearest all the surfaces: where two meet at a tangent (a fillet running into a plane) the
    // steps are ill-conditioned and may wander from a start already within the tolerance of both.
    let best = p, bestOff = Infinity;
    for (let it = 0; it < 50; it++) {
        const f = surfs.map((s) => signedDistance(s, x));
        const off = maxOf(f.map(Math.abs));
        if (off < bestOff) { best = x; bestOff = off; }
        if (f.every((d) => Math.abs(d) <= tol * UNIT_ZERO ** 0.25)) return x;
        const J = surfs.map((s) => surfaceNormal(s, x));
        const A = new Float64Array(k * k);
        let trace = 0;
        for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) { A[a * k + b] = dot(J[a], J[b]); if (a === b) trace += A[a * k + b]; }
        const mu = trace * UNIT_ZERO ** 0.5;
        for (let a = 0; a < k; a++) A[a * k + a] += mu;
        const from = anchored ? p : x;
        const back = sub(from, x);
        const y = solveDense(A, f.map((d, a) => d + dot(J[a], back)), k);
        if (!y) break;
        let step: V3 = [0, 0, 0];
        for (let a = 0; a < k; a++) step = add(step, scale(J[a], y[a]));
        const next = sub(from, step);
        if (dist(next, x) === 0) break;
        x = next;
    }
    const off = maxOf(surfs.map((s) => Math.abs(signedDistance(s, x))));
    if (off < bestOff) { best = x; bestOff = off; }
    return bestOff <= tol ? best : null;
}

/**
 * Where a corner the file has at `p0` goes on its surfaces: where they meet
 * (by {@link ontoAll}, anchored), or, when that is farther than `tol` from
 * `p0` (two of them meet at a tangent, and their crossing runs along the
 * contact, or three planes meet at a shallow angle), the point nearest
 * `p0` within half the tolerance of every surface, when it is nearer.
 * Null when the corner reaches none of them within `tol`.
 * @internal
 */
export function placeCorner(surfs: readonly FitSurface[], p0: V3, tol: number): V3 | null {
    const met = ontoAll(surfs, p0, tol, true);
    if (!met || dist(met, p0) <= tol) return met;
    const near = intoBand(surfs, p0, STL_CORNER_BAND * tol);
    return near && dist(near, p0) < dist(met, p0) ? near : met;
}

/** An edge's point: as a corner is placed, but from where the file has it, not anchored there. @internal */
function onSeam(surfs: readonly FitSurface[], q: V3, tol: number): V3 | null {
    const met = ontoAll(surfs, q, tol);
    if (!met || dist(met, q) <= tol) return met;
    const near = intoBand(surfs, q, STL_CORNER_BAND * tol);
    return near && dist(near, q) < dist(met, q) ? near : met;
}

/**
 * The point nearest `p` within `band` of every surface in `surfs`, or null
 * when the steps do not get there. Each step linearizes the surfaces at the
 * last point and solves the small quadratic program exactly: the nearest
 * point to `p` inside every linearized band, by an active-set method that
 * enumerates every active set (the bands the point lies on the edge of,
 * at most three in space) and keeps the nearest candidate inside them all. Where two surfaces nearly coincide or
 * meet at a tangent, holding the point on the edge of both bands would
 * send it far along their contact; the nearest point inside both rarely
 * needs to.
 * @internal
 */
function intoBand(surfs: readonly FitSurface[], p: V3, band: number): V3 | null {
    const k = surfs.length;
    // Aim a hair inside the band, so curvature between the linearized step and the surface does not leave the
    // point just outside it.
    const inner = band * (1 - STL_BAND_MARGIN);
    let x = p;
    for (let it = 0; it < 20; it++) {
        const f = surfs.map((s) => signedDistance(s, x));
        if (f.every((d) => Math.abs(d) <= band)) return x;
        const J = surfs.map((s) => surfaceNormal(s, x));
        const model = (i: number, y: V3) => f[i] + dot(J[i], sub(y, x));
        let best: V3 | null = null, bestD = Infinity;
        const pick: number[] = [], side: number[] = [];
        const visit = (from: number): void => {
            const n = pick.length;
            // The nearest point to p on the planes `J_i·(y − x) = side_i·inner − f_i` of the picked bands.
            let y: V3 | null = p;
            if (n) {
                const A = new Float64Array(n * n);
                for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) A[a * n + b] = dot(J[pick[a]], J[pick[b]]);
                const lam = solveDense(A, pick.map((i, a) => side[a] * inner - model(i, p)), n);
                if (lam) { let q: V3 = p; for (let a = 0; a < n; a++) q = add(q, scale(J[pick[a]], lam[a])); y = q; } else y = null;
            }
            if (y) {
                const d = dist(y, p);
                if (d < bestD && surfs.every((_, i) => Math.abs(model(i, y!)) <= inner + band * STL_BAND_MARGIN)) { best = y; bestD = d; }
            }
            if (n === 3) return;
            for (let i = from; i < k; i++) for (const sg of [-1, 1]) {
                pick.push(i); side.push(sg);
                visit(i + 1);
                pick.pop(); side.pop();
            }
        };
        visit(0);
        if (!best || dist(best, x) === 0) break;
        x = best;
    }
    return surfs.every((s) => Math.abs(signedDistance(s, x)) <= band) ? x : null;
}

function recognizeCurve(pts: V3[], surfs: FitSurface[], tol: number, closed: boolean, place?: (q: V3) => V3 | null): BrepCurve {
    const a = pts[0], b = pts[pts.length - 1];
    // Line: every point within tol of the chord.
    let sag = Infinity;
    if (!closed) {
        const d = unit(sub(b, a));
        sag = maxOf(pts.map((p) => len(cross(sub(p, a), d))));
        if (sag <= tol) return { type: 'line' };
    }
    // A conic only where the points bend clearly off their chord and it is no wider than their reach allows.
    const reach = STL_CONIC_REACH * maxOf(pts.map((p) => dist(p, a)));
    const conic = sag >= STL_CONIC_SAG * tol;
    // In one plane?
    let c: V3 = [0, 0, 0];
    for (const p of pts) c = add(c, p);
    c = scale(c, 1 / pts.length);
    const cov = new Float64Array(9);
    for (const p of pts) { const d = sub(p, c); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i * 3 + j] += d[i] * d[j]; }
    const normal = eigenVector3(cov, 'min').vector;
    if (conic && pts.length >= 3 && pts.every((p) => Math.abs(dot(sub(p, c), normal)) <= tol)) {
        const e1 = perpendicular(normal), e2 = cross(normal, e1);
        const xs = pts.map((p) => dot(sub(p, c), e1)), ys = pts.map((p) => dot(sub(p, c), e2));
        const circle = fitCircle2(xs, ys);
        // On the circle to the tolerance; or, where the surfaces meet tangent (a fillet into a floor) and so fix
        // the points poorly across the edge, near it and the circle itself on every surface.
        // The circle through its edge's ends exactly (in their plane, its center moved onto their bisector), so
        // a reader does not join an end a hair off it with a sliver of an edge.
        let center = circle && add(c, add(scale(e1, circle.cx), scale(e2, circle.cy)));
        let radius = circle ? circle.r : 0;
        if (center) {
            center = add(center, scale(normal, dot(sub(a, center), normal)));
            if (!closed) {
                const m = scale(add(a, b), 0.5), chord = sub(b, a), l2 = dot(chord, chord);
                if (l2 > 0) center = sub(center, scale(chord, dot(sub(center, m), chord) / l2));
            }
            radius = dist(a, center);
        }
        let axis = normal;
        const onCircle = (p: V3): V3 => { const d = sub(p, center!); const q = sub(d, scale(axis, dot(d, axis))); return add(center!, scale(unit(q), radius)); };
        const holds = (loose: boolean) => {
            const radial = pts.map((p) => dist(p, onCircle(p)));
            return radial.every((d) => d <= tol) || (loose && radial.every((d) => d <= STL_CONIC_SAG * tol) && pts.every((p) => surfs.every((sf) => Math.abs(signedDistance(sf, onCircle(p))) <= tol)));
        };
        if (center && radius <= reach && holds(true)) {
            let found: V3 = center;
            let parallel = false;
            // A parallel of a surface of revolution it lies on is that parallel exactly (its axis the surface's,
            // through its end): a rim a hair askew of a fillet's tangent circle crosses the torus's own seam there.
            for (const sf of [...surfs].sort((x, y) => Number(y.type === 'torus') - Number(x.type === 'torus'))) {
                if (sf.type !== 'torus' && sf.type !== 'cylinder' && sf.type !== 'cone') continue;
                const o = sf.type === 'torus' ? sf.center : sf.type === 'cylinder' ? sf.origin : sf.apex;
                const was: { center: V3; axis: V3; radius: number } = { center: found, axis, radius };
                axis = sf.axis;
                center = found = add(o, scale(axis, dot(sub(a, o), axis)));
                // On a plane too (a bore's rim in a box's face), the parallel lies in the plane: its center where the
                // axis meets the plane, its axis the plane's normal. A hole bored a hair askew of the face would
                // otherwise leave its rim tilted out of the face by the radius times the skew, which a second read of
                // the face, its rim written there, finds no one plane for.
                const plane = surfs.find((s): s is Extract<FitSurface, { type: 'plane' }> => s.type === 'plane');
                const across = plane ? dot(axis, plane.normal) : 0;
                if (plane && across !== 0) {
                    center = found = add(o, scale(axis, dot(sub(plane.origin, o), plane.normal) / across));
                    axis = plane.normal;
                }
                radius = dist(a, found);
                if (radius > 0 && dist(b, onCircle(b)) <= tol && holds(true)) { parallel = true; break; }
                ({ center: found, axis, radius } = was);
                center = found;
            }
            // Through three points any circle passes: a free circle wants a fourth to be told from another curve (a
            // plane's cut through a torus, which is no circle), a parallel's axis is its surface's.
            if (parallel || pts.length >= 4) {
                // Turn the normal so the points run counterclockwise about it.
                const n = turning(pts, found, axis) >= 0 ? axis : scale(axis, -1);
                return { type: 'circle', center: found, normal: n, x: unit(sub(a, found)), radius };
            }
        }
        const ellipse = fitEllipse2(xs, ys);
        if (ellipse && ellipse.a <= reach && xs.every((x, i) => ellipseDistance(ellipse, x, ys[i]) <= tol)) {
            const center = add(c, add(scale(e1, ellipse.cx), scale(e2, ellipse.cy)));
            const xDir = unit(add(scale(e1, libm.cos(ellipse.angle)), scale(e2, libm.sin(ellipse.angle))));
            const n = turning(pts, center, normal) >= 0 ? normal : scale(normal, -1);
            return { type: 'ellipse', center, normal: n, x: xDir, major: ellipse.a, minor: ellipse.b };
        }
    }
    return hermiteSpline(pts, surfs, tol, place);
}

/** The farthest a cubic B-spline in Bézier form stands off any of the surfaces, at eight points a span. */
function splineOff(c: Extract<BrepCurve, { type: 'bspline' }>, surfs: readonly FitSurface[]): number {
    let off = 0;
    for (let i = 0; i + 3 < c.controls.length; i += 3) {
        const [a, b, d, e] = c.controls.slice(i, i + 4);
        for (let k = 1; k < 8; k++) {
            const t = k / 8, u = 1 - t;
            const x = add(add(scale(a, u * u * u), scale(b, 3 * u * u * t)), add(scale(d, 3 * u * t * t), scale(e, t * t * t)));
            for (const s of surfs) off = Math.max(off, Math.abs(signedDistance(s, x)));
        }
    }
    return off;
}

/** The sign of the points' turning about `center` seen down `normal`. */
function turning(pts: V3[], center: V3, normal: V3): number {
    let s = 0;
    for (let i = 0; i + 1 < pts.length; i++) s += dot(cross(sub(pts[i], center), sub(pts[i + 1], center)), normal);
    return s;
}

interface Ellipse2 { cx: number; cy: number; a: number; b: number; angle: number }

/** The ellipse through 2D points: the conic `A x² + B xy + C y² + D x + E y + F = 0` of least algebraic residual. */
function fitEllipse2(xs: number[], ys: number[]): Ellipse2 | null {
    if (xs.length < 5) return null;
    const M = new Float64Array(36);
    const sx = Math.max(maxOf(xs.map(Math.abs)), maxOf(ys.map(Math.abs))) || 1;
    for (let i = 0; i < xs.length; i++) {
        const x = xs[i] / sx, y = ys[i] / sx, row = [x * x, x * y, y * y, x, y, 1];
        for (let r = 0; r < 6; r++) for (let k = 0; k < 6; k++) M[r * 6 + k] += row[r] * row[k];
    }
    const [A, B, C, D, E, F] = symmetricEigen(M, 6).vectors[0];
    const disc = B * B - 4 * A * C;
    if (!(disc < 0)) return null;
    const cx = (2 * C * D - B * E) / disc, cy = (2 * A * E - B * D) / disc;
    const F0 = A * cx * cx + B * cx * cy + C * cy * cy + D * cx + E * cy + F;
    const angle = 0.5 * libm.atan2(B, A - C);
    const cs = libm.cos(angle), sn = libm.sin(angle);
    const Ap = A * cs * cs + B * cs * sn + C * sn * sn, Cp = A * sn * sn - B * cs * sn + C * cs * cs;
    const a2 = -F0 / Ap, b2 = -F0 / Cp;
    if (!(a2 > 0 && b2 > 0)) return null;
    let a = Math.sqrt(a2) * sx, b = Math.sqrt(b2) * sx, ang = angle;
    if (b > a) { [a, b] = [b, a]; ang += Math.PI / 2; }
    return { cx: cx * sx, cy: cy * sx, a, b, angle: ang };
}

/** Distance of a 2D point from an ellipse, by Newton's method on the ellipse's angle parameter. */
function ellipseDistance(e: Ellipse2, x: number, y: number): number {
    const cs = libm.cos(e.angle), sn = libm.sin(e.angle);
    const u = (x - e.cx) * cs + (y - e.cy) * sn, v = -(x - e.cx) * sn + (y - e.cy) * cs;
    let t = libm.atan2(e.a * v, e.b * u);
    for (let i = 0; i < 20; i++) {
        const px = e.a * libm.cos(t), py = e.b * libm.sin(t);
        const dx = -e.a * libm.sin(t), dy = e.b * libm.cos(t);
        const g = (px - u) * dx + (py - v) * dy;
        const h = dx * dx + dy * dy + (px - u) * -px + (py - v) * -py;
        if (h === 0) break;
        t -= g / h;
    }
    return hypot2(e.a * libm.cos(t) - u, e.b * libm.sin(t) - v);
}

/** The most times a span of an edge's B-spline is halved to bring its middle onto both surfaces. */
const MAX_SPAN_SPLITS = 6;

/** Where along a span of an edge's B-spline it is checked against the surfaces. */
const SPAN_CHECKS = [0.125, 0.25, 0.5, 0.75, 0.875];

/**
 * A C¹ cubic B-spline through the points (which lie on both surfaces):
 * each span the Hermite cubic with the curve's own unit tangent at each end
 * (the cross product of the normals; the chord's direction where they are
 * parallel), scaled to the chord. A span whose middle strays past half of
 * `tol` from either surface is split at the curve's own midpoint, moved
 * onto both surfaces by `place` (onto their crossing, unless the caller
 * holds the edge's points by the file's).
 */
function hermiteSpline(pts: V3[], surfs: FitSurface[], tol: number, place: (q: V3) => V3 | null = (q) => ontoAll(surfs, q, tol)): BrepCurve {
    const tangentAt = (p: V3, toward: V3): V3 => {
        // The surfaces' crossing direction, where it agrees with the chord: where they meet tangent (a fillet
        // running into a wall) their normals' cross product is a small vector pointing anywhere.
        if (surfs.length >= 2) {
            const t = cross(surfaceNormal(surfs[0], p), surfaceNormal(surfs[1], p));
            if (len(t) > UNIT_ZERO ** 0.25 && Math.abs(dot(unit(t), unit(toward))) >= STL_SMOOTH_COS) return dot(t, toward) >= 0 ? unit(t) : scale(unit(t), -1);
        }
        const n = surfaceNormal(surfs[0], p);
        const d = sub(toward, scale(n, dot(toward, n)));
        return unit(len(d) > 0 ? d : toward);
    };
    const controls: V3[] = [pts[0]];
    const knots: number[] = [0];
    const span = (p: V3, q: V3, depth: number) => {
        const chord = dist(p, q);
        const dir = sub(q, p);
        const tp = tangentAt(p, dir), tq = tangentAt(q, dir);
        const c1 = add(p, scale(tp, chord / 3)), c2 = sub(q, scale(tq, chord / 3));
        const at = (t: number): V3 => {
            const u = 1 - t;
            return add(add(scale(p, u * u * u), scale(c1, 3 * u * u * t)), add(scale(c2, 3 * u * t * t), scale(q, t * t * t)));
        };
        const mid = at(0.5);
        // The span is kept when its quarter points lie on both surfaces to half the tolerance (a span's middle
        // alone can lie on them while the curve bulges off near an end, where the surfaces' normals turn fast:
        // by a cone's apex). Where they cross at a shallow angle the curve's own midpoint is ill-conditioned,
        // and only the surfaces say where the edge is.
        const onBoth = SPAN_CHECKS.every((t) => { const x = at(t); return surfs.every((sf) => Math.abs(signedDistance(sf, x)) <= tol / 2); });
        if (onBoth || depth >= MAX_SPAN_SPLITS || chord <= tol) {
            controls.push(c1, c2, q);
            knots.push(knots[knots.length - 1] + chord);
            return;
        }
        const onCurve = place(mid);
        if (onCurve) {
            span(p, onCurve, depth + 1);
            span(onCurve, q, depth + 1);
            return;
        }
        controls.push(c1, c2, q);
        knots.push(knots[knots.length - 1] + chord);
    };
    for (let i = 0; i + 1 < pts.length; i++) span(pts[i], pts[i + 1], 0);
    return { type: 'bspline', controls, knots };
}
