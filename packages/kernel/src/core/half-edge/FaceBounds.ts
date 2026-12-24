/**
 * FaceBounds — conservative spatial bounds for a face's TRUE extent.
 *
 * "True" is the operative word. A face's topological corners say where its
 * boundary edges START and END, not where they GO: an arc edge bulges past
 * its chord by its sagitta, and a MAJOR arc (sweep > 180°) leaves the
 * neighborhood of its endpoints altogether — the body of a pac-man face
 * lies almost entirely outside any sphere drawn round its three corners,
 * and a `makeCircleEdge` disc has exactly ONE corner, so a corner sphere
 * has radius zero. Every bound in this module therefore grows by what each
 * boundary CURVE can reach (an arc's axis extrema, a Bezier's control
 * hull), not just by the endpoints.
 *
 * Two consumers, one source of truth:
 *
 *  - `PointLocation.faceMayContainPoint` — the `detectFace` enclosing-face
 *    prefilter (the box primitives below were extracted from it verbatim);
 *  - the host's snapping ray broad-phase rejects (the on-face pick loop and
 *    `isOccluded`), via {@link computeFaceBoundingSphere}.
 *
 * Leaf module: depends only on curve math and types, so both the
 * containment family and the raycast family can import it without an
 * import cycle.
 */
import { railHostOf } from './RailHostView';
import type { Vector3 } from '../math/linear';
import { arcBoundingBox } from '../math/ArcMath';
import { ellipseBoundingBox } from '../math/EllipseMath';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { surfaceTrimHostCache } from './EdgeCurve';
import type { RailPairValue } from '../math/RailPairEval';
import type { GridSurfaceValue } from '../math/GridSurface';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import { editLane } from './EditLane';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';

/** The sagitta allowance of a `trimmed-rail` face's chord edges (validator
 * rule 21(c)), as a fraction of its surface's scale. */
const TRIMMED_RAIL_SAG_PAD_REL = TRIM_EDGE_SAG_REL;

/**
 * Bounded-walker cap for the direct `.next` walks in this module and in
 * `PlanarFaceRaycast` — the discipline of an earlier change: a corrupt `.next`
 * chain (a rho-shaped walk that never returns to its start) must not spin.
 * These walkers run without a mesh handle, so they cannot use
 * `halfEdges.size + 1` the way `walkFaceLoop` does; 4096 boundary edges on
 * one face is far past anything authorable, and an overrun degrades to the
 * caller's conservative answer rather than throwing.
 * @internal
 */
export const MAX_BOUNDARY_WALK_STEPS = 4096;

/**
 * Grow `[minX, minY, minZ, maxX, maxY, maxZ]` to include `p`.
 * @internal
 */
export function growBox(box: Float64Array, p: Vector3): void {
    if (p.x < box[0]) box[0] = p.x;
    if (p.y < box[1]) box[1] = p.y;
    if (p.z < box[2]) box[2] = p.z;
    if (p.x > box[3]) box[3] = p.x;
    if (p.y > box[4]) box[4] = p.y;
    if (p.z > box[5]) box[5] = p.z;
}

/** Scratch boxes for {@link growBoxByCurveOnRailPairs}. */
const RAIL_HULL = [new Float64Array(6), new Float64Array(6)];

/**
 * Grow `box` by a box over the hull of a rail pair's two rails: the surface
 * `(1 − v)·A(u) + v·B(u)`, `v ∈ [0, 1]`, lies in it, and so does every trim
 * drawn on it (the `railHullBox` reading of `CurveIntersectionSolver`).
 * A trim-rim rail is bounded by its host's hull grown by its offset.
 * `false` when a rail has no cheap bound (a non-positive weight, or a
 * host chain past `depth`).
 * @internal
 */
export function growBoxByRailHull(box: Float64Array, s: RailPairValue, depth = 0): boolean {
    for (const c of [s.railA, s.railB]) {
        switch (c.type) {
            case 'segment':
                growBox(box, c.a);
                growBox(box, c.b);
                break;
            case 'arc':
            case 'ellipse': {
                const b = c.type === 'arc' ? arcBoundingBox(c) : ellipseBoundingBox(c);
                growBox(box, b.min);
                growBox(box, b.max);
                break;
            }
            case 'trim-rim': {
                const off = Math.abs(c.offset);
                const host = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
                if (depth > 4 || !Number.isFinite(off) || !growBoxByRailHull(host, c.host, depth + 1)) return false;
                for (let i = 0; i < 3; i++) {
                    if (host[i] - off < box[i]) box[i] = host[i] - off;
                    if (host[i + 3] + off > box[i + 3]) box[i + 3] = host[i + 3] + off;
                }
                break;
            }
            case 'patch-intersection':
                return false;
            default:
                if ('weights' in c && c.weights) for (const w of c.weights) if (!(w > 0)) return false;
                for (const p of c.controls) growBox(box, p);
        }
    }
    return true;
}

/** A rational surface's control net: it lies in their hull when every weight is positive. */
interface ControlNet { readonly controls: readonly Vector3[]; readonly weights: readonly number[] }

/** The net of a grid surface that has one (a tangent developable has none). */
function netOf(g: GridSurfaceValue): ControlNet | null {
    if (g.kind === 'rational-bezier-bicubic-patch') return g;
    if (g.kind === 'nurbs-surface-bicubic' || g.kind === 'nurbs-surface') return g.surface;
    return null;
}

/**
 * Each net's box, or `null` when it has none (a weight not positive, no
 * control points), by the net: a record is never written after it is
 * assigned (`JournaledFaceGrid.ts`), and an edge between two B-spline faces
 * carries both nets, shared by every edge on them. Boxing a face walked
 * both nets at each of its edges, at every kept-box check (ABC 0007
 * 00073794: nets of 4 × 807 points, a push spent most of its time here).
 */
const NET_BOX = new WeakMap<ControlNet, Float64Array | null>();

function readNetBox(net: ControlNet): Float64Array | null {
    if (!net.controls.length) return null;
    for (const w of net.weights) if (!(w > 0)) return null;
    const b = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    for (const p of net.controls) growBox(b, p);
    return b;
}

function growBoxByNet(box: Float64Array, net: ControlNet): boolean {
    let b = NET_BOX.get(net);
    if (b === undefined) NET_BOX.set(net, b = readNetBox(net));
    else if (KERNEL_SELF_CHECKS && String(b) !== String(readNetBox(net))) throw new Error('A control net was written after it was boxed.');
    if (!b) return false;
    for (let i = 0; i < 3; i++) {
        if (b[i] < box[i]) box[i] = b[i];
        if (b[i + 3] > box[i + 3]) box[i + 3] = b[i + 3];
    }
    return true;
}

/**
 * Grow `box` by what `face`'s surface reaches past its boundary edges'
 * bounds (which the caller grows the box by): a grid patch's control net,
 * untrimmed or trimmed (a dome bounded by a ring of edges bulges past
 * their hull; positive weights put it in the net's hull), and for a
 * `trimmed-rail` face the sagitta its chord edges may lie inside its true
 * boundary (validator rule 21(c)). `false` when the surface has no cheap
 * bound: a tangent developable, untrimmed or trimmed (its rulings
 * `c(t) + s·c′(t)` reach past anything this module reads), or a weight
 * that is not positive. Every other kind lies in the hull of its boundary.
 * @internal
 */
export function growBoxBySurface(box: Float64Array, face: Face): boolean {
    const s = face.surface;
    if (!s) return true;
    switch (s.kind) {
        case 'tangent-developable':
            return false;
        case 'rational-bezier-bicubic-patch':
        case 'nurbs-surface-bicubic':
            return growBoxByNet(box, netOf(s)!);
        case 'trimmed-patch': {
            const net = netOf(s.patch);
            return net !== null && growBoxByNet(box, net);
        }
        case 'trimmed-rail': {
            const pad = TRIMMED_RAIL_SAG_PAD_REL * editLane().railPairScale(s.rails);
            if (!Number.isFinite(pad)) return false;
            for (let i = 0; i < 3; i++) { box[i] -= pad; box[i + 3] += pad; }
            return true;
        }
        default:
            return true;
    }
}

/**
 * Grow `box` by a curve that lies on every one of `surfaces` (`null` for a
 * surface this module cannot bound): the meet of their rail-hull boxes.
 * Two crossing cylinders' curve is held by the box their hulls share.
 * `false` when no surface bounds it.
 */
function growBoxByCurveOnRailPairs(box: Float64Array, surfaces: readonly (RailPairValue | ControlNet | null)[]): boolean {
    const meet = [-Infinity, -Infinity, -Infinity, Infinity, Infinity, Infinity];
    let bounded = false;
    for (let k = 0; k < surfaces.length && k < RAIL_HULL.length; k++) {
        const s = surfaces[k];
        const hull = RAIL_HULL[k];
        hull[0] = hull[1] = hull[2] = Infinity;
        hull[3] = hull[4] = hull[5] = -Infinity;
        if (!s || !('railA' in s ? growBoxByRailHull(hull, s) : growBoxByNet(hull, s))) continue;
        bounded = true;
        for (let i = 0; i < 3; i++) {
            meet[i] = Math.max(meet[i], hull[i]);
            meet[i + 3] = Math.min(meet[i + 3], hull[i + 3]);
        }
    }
    if (!bounded) return false;
    // The curve lies in both hulls, so they meet; rounding can still cross
    // a pair of faces of a box that is flat on that axis.
    for (let i = 0; i < 3; i++) {
        if (meet[i] > meet[i + 3]) meet[i] = meet[i + 3] = (meet[i] + meet[i + 3]) / 2;
        if (meet[i] < box[i]) box[i] = meet[i];
        if (meet[i + 3] > box[i + 3]) box[i + 3] = meet[i + 3];
    }
    return true;
}

/**
 * Grow `box` by a half-edge's endpoints and everything its curve can sample:
 * the arc's axis extrema, or a Bezier's control hull. Every other curve kind
 * is sampled as its chord by the containment predicate (and by
 * `raycastFace`, which tessellates without a mesh handle, so a
 * `surface-trim` edge degrades to its chord there too). Returns `false` when
 * the curve has no bound (a rational Bezier with a non-positive weight).
 * @internal
 */
export function growBoxByEdge(box: Float64Array, he: HalfEdge): boolean {
    growBox(box, he.vertex.position);
    if (he.twin) growBox(box, he.twin.vertex.position);
    const c = he.curve;
    switch (c.type) {
        case 'line':
            return true;
        case 'arc': {
            const arcBox = arcBoundingBox(c);
            growBox(box, arcBox.min);
            growBox(box, arcBox.max);
            return true;
        }
        case 'ellipse': {
            // ADR-107 — the axis extrema in closed form.
            const eBox = ellipseBoundingBox(c);
            growBox(box, eBox.min);
            growBox(box, eBox.max);
            return true;
        }
        case 'rational-bezier-cubic':
        case 'rational-bezier-general':
            for (const w of c.weights) if (!(w > 0)) return false;
            for (const p of c.controls) growBox(box, p);
            return true;
        case 'bezier-cubic':
        case 'bezier-general':
            for (const p of c.controls) growBox(box, p);
            return true;
        case 'surface-trim': {
            // ADR-026 §4c.4.2 — a developed-arc ring (a self-loop decal)
            // reaches a full radius from its single vertex; its endpoints
            // bound nothing. A FULL ring is bounded by `2r + 2|offset|`
            // about its vertex (4c-7): every ring point is within
            // on-surface distance 2r of the vertex on the host, and the
            // lift `offset·N` moves each end by |offset|. That also
            // bounds an Offset bump's wall, whose points lie on normal
            // segments between its two rims. A sub-arc: no bound (safe).
            // ADR-108 D7 — a geodesic circle: every ring point is at
            // on-surface distance r from the center, so within 2r of
            // the vertex in space too (it carries no offset).
            if (c.uvCurve.type !== 'developed-arc' && c.uvCurve.type !== 'geodesic-circle') return true;
            if (he.twin?.vertex !== he.vertex) return false;
            const r = 2 * Math.abs(c.uvCurve.radius) + 2 * Math.abs(c.offset ?? 0);
            if (!Number.isFinite(r)) return false;
            growBox(box, he.vertex.position.clone().addScalar(r));
            growBox(box, he.vertex.position.clone().subScalar(r));
            return true;
        }
        case 'trim-rim':
            // A row edge lies within its offset of its host's hull.
            return growBoxByRailHull(box, { railA: c, railB: c });
        case 'patch-intersection':
            // ADR-108 K4 — the same as below, from whichever surface is a rail pair.
            // A grid side bounds it by its control net (ADR-126 D5: an imported
            // edge between two patches is solved again as their intersection).
            return growBoxByCurveOnRailPairs(box, c.surfaces.map((s) => ('rails' in s ? s.rails : netOf(s.grid))));
        case 'surface-intersection':
            // ADR-106 — the curve bows past its chord by an amount only
            // its two surfaces know; it lies on both.
            return growBoxByCurveOnRailPairs(box, c.surfaces);
        default:
            return true;
    }
}

/**
 * Curves {@link growBoxByEdge} bounds by the curve itself (axis extrema, a
 * Bézier's control hull, the hulls of the surfaces an intersection curve
 * lies on, a row edge's host hull), not by a chord reading of it.
 */
const HULL_BOUNDED: ReadonlySet<string> = new Set([
    'line', 'arc', 'ellipse', 'bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general',
    'patch-intersection', 'surface-intersection', 'trim-rim',
]);

/**
 * A box holding every point of `he`'s curve, grown by `pad` each way;
 * `null` for a curve {@link HULL_BOUNDED} does not name, or one with no
 * bound (a non-positive weight).
 * @internal
 */
export function paddedCurveBox(he: HalfEdge, pad: number): Float64Array | null {
    if (!HULL_BOUNDED.has(he.curve.type)) return null;
    const box = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    if (!growBoxByEdge(box, he)) return null;
    for (let i = 0; i < 3; i++) { box[i] -= pad; box[i + 3] += pad; }
    return box;
}

/**
 * A bounding sphere as plain numbers, so a caller's hot loop can run its
 * ray-distance test without touching a `Vector3`. `maxRsq` is the squared
 * radius; `Infinity` means "no usable bound — do not reject".
 * @internal
 */
export interface FaceBoundingSphere {
    cx: number;
    cy: number;
    cz: number;
    maxRsq: number;
}

/**
 * How far from a ray a face's sphere may lie and still be visited by a
 * sweep: the sweep skips a face whose sphere's center is farther from the
 * line `origin + t·direction` (`direction` a unit vector) than
 *
 *     r + base + slope·(|t| + r) + rel·|c|∞
 *
 * with `r` the sphere's radius, `t` where its center falls along the ray
 * and `|c|∞` the center's largest coordinate. A sphere with no bound
 * (`maxRsq = Infinity`) is always visited. It is a cull a caller asks for
 * when every face it would keep is within that reach: the caller still
 * runs its own test on what it is given.
 * @internal
 */
export interface FaceSweepReach {
    ox: number;
    oy: number;
    oz: number;
    dx: number;
    dy: number;
    dz: number;
    base: number;
    slope: number;
    rel: number;
}

/**
 * Whether a sphere (`maxRsq` its squared radius) is within `reach` of its
 * ray (see {@link FaceSweepReach}).
 * @internal
 */
export function sphereWithinReach(
    reach: FaceSweepReach, cx: number, cy: number, cz: number, maxRsq: number,
): boolean {
    if (!(maxRsq < Infinity)) return true;
    const wx = cx - reach.ox, wy = cy - reach.oy, wz = cz - reach.oz;
    const t = wx * reach.dx + wy * reach.dy + wz * reach.dz;
    const offSq = wx * wx + wy * wy + wz * wz - t * t;
    const r = Math.sqrt(maxRsq);
    const at = Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz));
    const far = r + reach.base + reach.slope * (Math.abs(t) + r) + reach.rel * at;
    return offSq <= far * far;
}

/**
 * Relative float slack on the computed sphere (~2e-10) — the same
 * `2²⁰ · ε` headroom `faceMayContainPoint` leaves on its box: far above
 * the few-ulp rounding in the arc-extrema evaluation, far below anything
 * a pick could notice.
 */
const SPHERE_FLOAT_SLACK = (1 << 20) * FLOAT64_EPSILON;

/** Scratch box for {@link computeFaceBoundingSphere}'s curved path. */
const SPHERE_BOX = new Float64Array(6);

/**
 * Write a CONSERVATIVE bounding sphere of `face`'s true extent into `out`:
 * every point a ray could hit on the face lies inside it, so a ray that
 * misses the sphere provably misses the face.
 *
 *  - **Straight-edged boundary, no surface bulge** (every polyhedral face):
 *    the vertex centroid and the farthest vertex from it. The face is inside
 *    the convex hull of its corners, so this is exact-conservative — and it
 *    is the identical sphere the two engine rejects computed inline before
 *    this helper existed, so a polyhedral model's broad phase is unchanged.
 *  - **Any curved boundary edge**: the sphere circumscribing the
 *    axis-aligned box over every outer boundary edge's reach
 *    ({@link growBoxByEdge}). A planar face lies in the hull of its boundary
 *    and a ruled surface `(1−v)·A(u) + v·B(u)` in the hull of its rails —
 *    which are themselves outer boundary edges — so the box, hence the
 *    sphere, contains both. This
 *    is what makes a monogon disc (one corner ⇒ a zero-radius corner sphere)
 *    and a major-arc face (body outside the corner sphere) boundable at all.
 *  - **Grid-surface kinds** (`rational-bezier-bicubic-patch`,
 *    `nurbs-surface-bicubic`): the control net joins the box — positive
 *    weights give the convex-hull property. A non-positive weight, a
 *    `tangent-developable` face (its ruling reach `c(t) + s·c'(t)` is not
 *    bounded by its boundary edges' hulls in any way this module can read
 *    cheaply), an unbounded curve, or a corrupt loop all yield
 *    `maxRsq = Infinity`: the caller skips the reject and pays the narrow
 *    phase. Declining to reject is always safe; rejecting wrongly makes a
 *    face unpickable.
 *
 * Inner loops are ignored on purpose: a hole lies inside the outer
 * boundary's hull and only ever removes area.
 *
 * Allocation-free for straight-edged faces (the hot case). Arc edges
 * allocate inside `arcBoundingBox`; callers that test many rays against one
 * face per frame should memoize the result for the frame (see
 * the host's occlusion-test bounds cache).
 *
 * @param face - The face to bound.
 * @param vertices - The face's outer-loop vertices (the caller's
 *        `getFaceVertices(face)`), reused so the straight-edged path does
 *        not re-walk the loop for positions; `null` to read them off the
 *        outer loop without building the list (the same sphere, bit for
 *        bit: the face sweep's path).
 * @param out - Receives the sphere.
 * @returns `true` when the sphere was read off the outer loop's corners
 *        alone (straight edges, a surface that stays in their hull): it
 *        depends only on the loop's `next`, `curve` and `vertex` and the
 *        corners' positions, which the change journal sees (ADR-120 P3).
 * @internal
 */
export function computeFaceBoundingSphere(
    face: Face,
    vertices: readonly Vertex[] | null,
    out: FaceBoundingSphere,
): boolean {
    const surface = face.surface;
    const kind = surface?.kind;
    if (surface?.kind === 'host-patch') {
        hostPatchBoundingSphere(face, surface.offset, out);
        return false;
    }

    // Does anything reach past the corners' convex hull? A rail-carrying
    // (ruled) face needs no clause of its own: its rails ARE outer-loop
    // half-edges, so the walk below sees a curved rail as a curved boundary
    // edge, and a ruled face with straight rails — every cuboid side, per
    // ADR-003 — lies in the hull of its corners like any other polygon.
    let beyondCorners =
        // ADR-026 §G — a `trimmed-rail` face bulges up to a chord's sagitta
        // past a chord-bounded boundary; take the box and pad it.
        kind === 'trimmed-rail' ||
        kind === 'trimmed-patch' ||
        kind === 'tangent-developable' ||
        kind === 'rational-bezier-bicubic-patch' ||
        kind === 'nurbs-surface-bicubic';
    const start = face.outerLoop;
    if (!beyondCorners && vertices === null) {
        // One walk reads the curves and sums the corners together.
        if (loopCornerSphere(start, out)) return true;
        beyondCorners = true;
    }
    if (!beyondCorners && start) {
        let h: HalfEdge = start;
        let steps = 0;
        do {
            if (h.curve && h.curve.type !== 'line') { beyondCorners = true; break; }
            if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) {
                out.cx = out.cy = out.cz = 0;
                out.maxRsq = Infinity;
                return false;
            }
            h = h.next;
        } while (h !== start);
    }

    const n = vertices === null ? 0 : vertices.length;
    if (!beyondCorners) {
        if (n === 0) {
            out.cx = out.cy = out.cz = 0;
            out.maxRsq = Infinity;
            return false;
        }
        let cx = 0, cy = 0, cz = 0;
        for (let i = 0; i < n; i++) {
            const p = vertices![i].position;
            cx += p.x; cy += p.y; cz += p.z;
        }
        cx /= n; cy /= n; cz /= n;
        let maxRsq = 0;
        for (let i = 0; i < n; i++) {
            const p = vertices![i].position;
            const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
            const rsq = dx * dx + dy * dy + dz * dz;
            if (rsq > maxRsq) maxRsq = rsq;
        }
        out.cx = cx; out.cy = cy; out.cz = cz;
        out.maxRsq = maxRsq;
        return false;
    }

    // Curved path — box over everything the boundary / surface can reach.
    out.cx = out.cy = out.cz = 0;
    out.maxRsq = Infinity;
    if (kind === 'tangent-developable') return false;

    const box = SPHERE_BOX;
    box[0] = box[1] = box[2] = Infinity;
    box[3] = box[4] = box[5] = -Infinity;
    // Each corner is the end of an outer-loop half-edge, which
    // `growBoxByEdge` grows the box by below.
    for (let i = 0; i < n; i++) growBox(box, vertices![i].position);
    if (start) {
        let h: HalfEdge = start;
        let steps = 0;
        do {
            if (!growBoxByEdge(box, h)) return false;
            if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return false;
            h = h.next;
        } while (h !== start);
    }
    if (!(box[3] >= box[0])) return false; // nothing grew the box
    // A patch's net, trimmed or not; a `trimmed-rail` face's sagitta (every
    // point of its region lies on a ruling segment between two points of its
    // true boundary, and its edges may be chords up to a sagitta inside it).
    if (!growBoxBySurface(box, face)) return false;
    const hx = (box[3] - box[0]) / 2;
    const hy = (box[4] - box[1]) / 2;
    const hz = (box[5] - box[2]) / 2;
    out.cx = box[0] + hx;
    out.cy = box[1] + hy;
    out.cz = box[2] + hz;
    // Relative slack: the box corners are computed, not authored, so leave
    // headroom rather than reject on a rounding tie.
    out.maxRsq = (hx * hx + hy * hy + hz * hz) * (1 + SPHERE_FLOAT_SLACK);
    return false;
}

/**
 * The straight-edged sphere of {@link computeFaceBoundingSphere} read off
 * the outer loop directly, in one walk that also reads the curves: the
 * corners in the order `getFaceVertices` gives them (each half-edge's
 * end, from `outerLoop` on), so the sums, hence the sphere, are bit for
 * bit the ones the corner list gives. `true` when `out` holds the answer
 * (the sphere, or `Infinity` for an empty, open or overlong loop);
 * `false` when an edge is curved and the caller must take the box path.
 */
function loopCornerSphere(start: HalfEdge | null, out: FaceBoundingSphere): boolean {
    out.cx = out.cy = out.cz = 0;
    out.maxRsq = Infinity;
    if (!start) return true;
    let cx = 0, cy = 0, cz = 0, n = 0;
    let h: HalfEdge = start;
    do {
        if (h.curve && h.curve.type !== 'line') return false;
        const p = h.vertex.position;
        cx += p.x; cy += p.y; cz += p.z;
        n++;
        if (!h.next || n > MAX_BOUNDARY_WALK_STEPS) return true;
        h = h.next;
    } while (h !== start);
    cx /= n; cy /= n; cz /= n;
    let maxRsq = 0;
    do {
        const p = h.vertex.position;
        const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
        const rsq = dx * dx + dy * dy + dz * dz;
        if (rsq > maxRsq) maxRsq = rsq;
        h = h.next!;
    } while (h !== start);
    out.cx = cx; out.cy = cy; out.cz = cz;
    out.maxRsq = maxRsq;
    return true;
}

/**
 * ADR-026 4c-5 — a `host-patch` face lies on its rail host's surface
 * (lifted by `offset`), so nothing of its boundary's own hull bounds it.
 *
 *  - **A full developed-circle disc** (one self-loop `developed-arc` rim):
 *    every point of the disc is within on-surface distance `2r` of its one
 *    rim vertex (the disc's developed diameter; the disc is convex in the
 *    development and inside the domain, so the straight developed segment
 *    maps to a surface curve of that length), and a chord is never longer
 *    than the curve. Center = the rim vertex, radius `2r + |offset|`.
 *  - **Anything else** (a Phase 4 pane re-tagged as a patch): the rail
 *    host's own curved-path box (the host is resolved mesh-free through
 *    the rim trim's host cache), grown by `|offset|`.
 *
 * Unresolvable ⇒ `Infinity` (no reject), as everywhere in this module.
 */
function hostPatchBoundingSphere(face: Face, offset: number, out: FaceBoundingSphere): void {
    out.cx = out.cy = out.cz = 0;
    out.maxRsq = Infinity;
    const start = face.outerLoop;
    const c = start?.curve;
    if (!start || !c || c.type !== 'surface-trim' || !(Math.abs(offset) < Infinity)) return;
    const off = Math.abs(offset);
    if (start.next === start && (c.uvCurve.type === 'developed-arc' || c.uvCurve.type === 'geodesic-circle')) {
        const p = start.vertex.position;
        // Lifted by `offset·N(uv)`: the normal turns across the disc, so
        // each of the two points moves by up to |offset| (4c-7; `+ off`
        // alone understates a wide disc on a strongly curved host).
        const r = 2 * Math.abs(c.uvCurve.radius) + 2 * off;
        out.cx = p.x; out.cy = p.y; out.cz = p.z;
        out.maxRsq = r * r * (1 + SPHERE_FLOAT_SLACK);
        return;
    }
    const real = surfaceTrimHostCache(c);
    const host = real && real.surface.kind === 'trimmed-rail' ? railHostOf(real) : real;
    if (!host || host === face || host.surface.kind === 'host-patch') return;
    computeFaceBoundingSphere(host, [], out);
    if (out.maxRsq === Infinity) return;
    const r = Math.sqrt(out.maxRsq) + off;
    out.maxRsq = r * r * (1 + SPHERE_FLOAT_SLACK);
}
