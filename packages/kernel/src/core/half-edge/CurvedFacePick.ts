/**
 * ADR-026 Phase 4c, slice 4c-5 — picking on curved rail-pair faces that
 * carry holes, and on `host-patch` faces (decals / panes lying on a wall).
 *
 * `RuledSurface.raycastFace`'s curved branch intersects the face's
 * tessellated strip and keeps the NEAREST hit. That never read
 * `face.innerLoops`, so a ray through a window in a cylinder wall reported
 * the wall; and a `host-patch` disc — which lies ON the wall, exactly where
 * the wall's own strip does — was not pickable at all (its boundary is not
 * planar, and the legacy fans only know arcs), so the wall always won.
 *
 * This module is the fix. Three pieces (ADR-026 §4c.8 "Picking"):
 *
 *  1. **All hits, with their grid `(u, v)`.** The strip is intersected for
 *     EVERY hit, sorted by distance, and each hit's `(u, v)` is read from
 *     the hit triangle's own grid parameters (barycentric interpolation of
 *     its corners' `(u_i, v)` — no inversion). That is what lets a ray
 *     through a hole reach the SAME face's far side (a monogon wall seen
 *     through its own window).
 *  2. **Hole trimming in `(u, v)`.** A hit inside any inner loop is not a
 *     hit on the face. A full developed-arc ring (a decal, one self-loop
 *     edge) is tested analytically in the host's development:
 *     `|D(u, v) − D(center)| < r`, O(1). Any other loop (a polygonal
 *     window drawn with lines, a Phase 4 `uv-line` pane) is read into a
 *     `(u, v)` polygon — its boundary polyline, each sample inverted
 *     through `projectPointToRuledUV` — and tested even-odd. A straight
 *     rim edge is a straight `(u, v)` segment, which is how both the
 *     render and the BSP paths read it (the rim
 *     follows the wall), so a pick agrees with what is drawn.
 *  3. **`host-patch` faces.** A patch has no strip of its own: it is the
 *     region of its rail host's surface inside its outer loop and outside
 *     its inner loops. It is picked on the HOST's strip, keeping the first
 *     hit whose `(u, v)` lies in that region. A nested decal therefore
 *     picks the innermost face: the wall and each enclosing patch exclude
 *     the ring that the next one in accepts.
 *
 * **Closed bands.** On a monogon wall `u` wraps. The strip spans `u ∈
 * [0, 1]` from the rail's seam; a decal's descriptor `u` is canonical and
 * its ring is unwrapped about the center. The analytic test unwraps the
 * hit `u` to the center's period; a polygon ring is made continuous
 * (each sample within half a turn of the one before, as
 * `HostPatch.rawRimRing` does) and the hit is tested at `u` and its two
 * neighboring periods — a ring cannot overlap its own periodic copy
 * (rule 15(f)), so at most one of them can be inside.
 *
 * **Superseded by the exact pick (ADR-108 K2.2).** Once this chunk is
 * loaded, `raycastFace` asks `raycastExact` (`ExactFacePick.ts`) first,
 * which solves the ray against the true surface and trims every loop in
 * its own form. The two tessellated picks below are reached only when the
 * exact pick cannot answer (a refused intersection).
 *
 * **Off the first-paint path.** This module rides in the developed-arc
 * evaluator's lazy chunk (`DEVELOPED_ARC_IMPL.pick`). Until it is loaded,
 * `raycastFace` behaves exactly as before (nearest strip hit; a patch is
 * not pickable) and starts the load. Nothing here throws out of a pick: a
 * loop that cannot be read is not a hole (the recall-preferring choice the
 * planar branch makes for an unreadable hole), and a patch whose host or
 * rings cannot be read reports `null` so the caller falls back.
 *
 * @see ADR-026 §4c.8
 * @internal
 */
import { railHostOf } from './RailHostView';
import type { Ray } from '../math/linear';
import { rayTriangle } from '../math/PinnedThreeMath';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { isGeodesicCircleTrim, isSurfaceTrim, surfaceTrimHostCache, type DevelopedArcTrim } from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { tessellateHalfEdge } from './EdgeTessellation';
import { projectPointToRuledUV } from './PointLocation';
import { tessellateRuledFace, type RuledStripGeometry } from './RuledSurface';
import { MAX_BOUNDARY_WALK_STEPS } from './FaceBounds';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { developPoint } from '../math/RuledDevelopment';
import { raycastFaceExact } from './ExactFacePick';
import { TOLERANCES } from '../math/KernelTolerances';
import { deviationOf } from './RenderDeviation';

/** The one-row strip's rows (a strip of a face that does not twist). */
const ONE_ROW: readonly number[] = [0, 1];

/**
 * Pre-reversal `(u, v)` corners of strip triangle `k`: triangle `k & 1`
 * of cell `k >> 1`, the cells running column by column, `R` rows each
 * (bounds `rows`), as `tessellateRuledFace` emits them.
 */
function cellCorners(k: number, du: number, rows: readonly number[], R: number): [number, number][] {
    const cell = k >> 1;
    const col = Math.floor(cell / R);
    const r = cell - col * R;
    const u0 = col * du, u1 = (col + 1) * du;
    const v0 = rows[r], v1 = rows[r + 1];
    return (k & 1) === 0
        ? [[u0, v0], [u1, v0], [u1, v1]]
        : [[u0, v0], [u1, v1], [u0, v1]];
}

/** One strip hit: distance along the ray, the point, and its grid `(u, v)`. */
interface StripHit {
    t: number;
    x: number;
    y: number;
    z: number;
    u: number;
    v: number;
}

/** "Is this `(u, v)` inside the loop?" */
type UVTest = (u: number, v: number) => boolean;

/**
 * Every hit of `ray` on `strip`, nearest first, with `(u, v)` from the
 * hit triangle's grid parameters. `null` when the strip does not carry
 * its grid layout (not built by `tessellateRuledFace`).
 */
function stripHits(strip: RuledStripGeometry, ray: Ray): StripHit[] | null {
    const n = strip.railSamples;
    if (n === undefined || n < 2) return null;
    const p = strip.positions;
    const rows = strip.rows ?? ONE_ROW;
    const R = rows.length - 1;
    if (p.length !== (n - 1) * R * 18) return null;
    const du = 1 / (n - 1);
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Vector3();
    const e1 = new Vector3(), e2 = new Vector3(), w = new Vector3();
    const hits: StripHit[] = [];
    for (let k = 0, i = 0; i + 8 < p.length; i += 9, k++) {
        a.set(p[i], p[i + 1], p[i + 2]);
        b.set(p[i + 3], p[i + 4], p[i + 5]);
        c.set(p[i + 6], p[i + 7], p[i + 8]);
        if (!rayTriangle(ray, a, b, c, false, hit)) continue;
        // Barycentric weights of `hit` against (a, b, c).
        e1.subVectors(b, a);
        e2.subVectors(c, a);
        w.subVectors(hit, a);
        const d00 = e1.dot(e1), d01 = e1.dot(e2), d11 = e2.dot(e2);
        const d20 = w.dot(e1), d21 = w.dot(e2);
        const den = d00 * d11 - d01 * d01;
        if (!(den > 0)) continue;
        const wb = (d11 * d20 - d01 * d21) / den;
        const wc = (d00 * d21 - d01 * d20) / den;
        const wa = 1 - wb - wc;
        // Pre-reversal corner parameters of cell (column, row) of the
        // strip (see `RuledStripGeometry.rows`):
        //   first  → (u0,v0) (u1,v0) (u1,v1)
        //   second → (u0,v0) (u1,v1) (u0,v1)
        // `reversed` swapped corners 1 and 2 of every triangle.
        const [[ua, va], [ub0, vb0], [uc0, vc0]] = cellCorners(k, du, rows, R);
        let ub = ub0, vb = vb0, uc = uc0, vc = vc0;
        if (strip.reversed) { [ub, uc] = [uc, ub]; [vb, vc] = [vc, vb]; }
        hits.push({
            t: hit.distanceTo(ray.origin),
            x: hit.x, y: hit.y, z: hit.z,
            u: wa * ua + wb * ub + wc * uc,
            v: wa * va + wb * vb + wc * vc,
        });
    }
    hits.sort((h1, h2) => h1.t - h2.t);
    return hits;
}

/** Both rails are self-loops: the band's `u` wraps (a monogon wall). */
function isClosedBand(host: Face): boolean {
    if (!hasRails(host.surface)) return false;
    const { railA, railB } = host.surface;
    return railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
}

/**
 * The analytic in-disc test for a loop that is ONE full developed-arc
 * self-loop on `host`; `undefined` when the loop is not that shape (the
 * caller takes the polygon path), `null` when the host has no v1
 * development (the loop cannot be read).
 */
function developedDiscTest(start: HalfEdge, host: Face): UVTest | null | undefined {
    const c = start.curve;
    if (start.next !== start || start.twin?.vertex !== start.vertex) return undefined;
    // ADR-108 D7 — a geodesic circle: even-odd in its own `(u, v)` ring
    // (the descriptor's samples at the render density; no inversion).
    if (isGeodesicCircleTrim(c) && c.hostFaceId === host.id) {
        return developedArcImplOrNull()?.geodesic.discTest(c, host, deviationOf(start)) ?? null;
    }
    if (!isSurfaceTrim(c) || c.uvCurve.type !== 'developed-arc' || c.hostFaceId !== host.id) return undefined;
    // A self-loop developed arc IS a full circle (rule 15(e)), so the disc
    // test is exact for it.
    const arc = (c as DevelopedArcTrim).uvCurve;
    const hd = developedArcImplOrNull()?.developHost(host);
    if (!hd || !hd.ok) return null;
    const dev = hd.development;
    const [uc, vc] = arc.center;
    const ctr = developPoint(dev, uc, vc);
    const r2 = arc.radius * arc.radius;
    return (u, v) => {
        // Unwrap to the center's period: `u` and `u ± 1` are one ruling.
        const uu = dev.closed ? u + Math.round(uc - u) : u;
        const p = developPoint(dev, uu, v);
        const dx = p.x - ctr.x, dy = p.y - ctr.y;
        return dx * dx + dy * dy < r2;
    };
}

/**
 * A loop on `host` as a `(u, v)` polygon (even-odd). `null` when the loop
 * cannot be read: a corrupt walk, a sample that does not invert, or fewer
 * than three samples.
 */
function polygonTest(start: HalfEdge, host: Face, closed: boolean): UVTest | null {
    const us: number[] = [];
    const vs: number[] = [];
    let h: HalfEdge = start;
    let steps = 0;
    do {
        // Walk order, origin → destination. The origin is the previous
        // edge's destination (a self-loop's is its own), so each edge
        // contributes everything after it.
        const samples = tessellateHalfEdge(h, deviationOf(h));
        for (let i = samples.length > 1 ? 1 : 0; i < samples.length; i++) {
            const uv = projectPointToRuledUV(samples[i], host);
            if (!uv) return null;
            let u = uv.u;
            // Continuous across a closed band's seam.
            if (closed && us.length > 0) u += Math.round(us[us.length - 1] - u);
            us.push(u);
            vs.push(uv.v);
        }
        if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return null;
        h = h.next;
    } while (h !== start);
    const n = us.length;
    if (n < 3) return null;
    const inside = (u: number, v: number): boolean => {
        let odd = false;
        for (let i = 0, j = n - 1; i < n; j = i++) {
            const vi = vs[i], vj = vs[j];
            if ((vi > v) !== (vj > v) && u < ((us[j] - us[i]) * (v - vi)) / (vj - vi) + us[i]) odd = !odd;
        }
        return odd;
    };
    return closed ? (u, v) => inside(u, v) || inside(u - 1, v) || inside(u + 1, v) : inside;
}

/** The containment test for one loop on `host`, or `null` (unreadable). */
function loopTest(start: HalfEdge, host: Face): UVTest | null {
    try {
        const disc = developedDiscTest(start, host);
        if (disc !== undefined) return disc;
        return polygonTest(start, host, isClosedBand(host));
    } catch {
        // A trim that cannot be evaluated (`SurfaceTrimUnresolved`) is an
        // unreadable loop — a pick never throws.
        return null;
    }
}

/**
 * A curved rail-pair face that carries inner loops: the nearest strip hit
 * that is not inside any hole. `null` when the strip carries no grid
 * layout (the caller keeps its nearest-hit path).
 */
function raycastHoledStrip(face: Face, strip: RuledStripGeometry, ray: Ray, out: Vector3): boolean | null {
    const hits = stripHits(strip, ray);
    if (!hits) return null;
    if (hits.length === 0) return false;
    // Unreadable holes are skipped (not a hole): prefer recall.
    const holes: UVTest[] = [];
    for (const start of face.innerLoops) {
        const test = start ? loopTest(start, face) : null;
        if (test) holes.push(test);
    }
    for (const h of hits) {
        if (holes.some((inHole) => inHole(h.u, h.v))) continue;
        out.set(h.x, h.y, h.z);
        return true;
    }
    return false;
}

/**
 * A `host-patch` face's rail host, from a rim trim's resolved-host cache
 * (no mesh handle here — the same cache every mesh-free trim consumer
 * reads). `null` when unresolved.
 */
function patchRailHost(face: Face): Face | null {
    const s = face.surface;
    const start = face.outerLoop;
    if (s.kind !== 'host-patch' || !start) return null;
    let host: Face | undefined;
    // (A patch with no trim on its outline — a window on a wall ruled both
    // ways, whose four sides are straight lines ON the wall — reads its
    // host across an edge it shares with it.)
    let across: Face | undefined;
    let h: HalfEdge = start;
    let steps = 0;
    do {
        if (isSurfaceTrim(h.curve)) { host = railHostOf(surfaceTrimHostCache(h.curve)) ?? undefined; break; }
        if (!across && h.twin?.face?.id === s.hostFaceId) across = railHostOf(h.twin.face) ?? undefined;
        if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return null;
        h = h.next;
    } while (h !== start);
    host ??= across;
    if (!host || host.id !== s.hostFaceId || !hasRails(host.surface)) return null;
    return host;
}

/**
 * ADR-026 4c-X — is `point` on the `host-patch` face (offset 0): on its
 * rail host's surface, inside its outer loop and outside its inner loops,
 * read in the host's `(u, v)` as the pick reads them. `'indeterminate'`
 * when the host or a loop cannot be read.
 */
function patchContains(face: Face, point: Vector3): 'inside' | 'outside' | 'indeterminate' {
    const s = face.surface;
    const start = face.outerLoop;
    if (s.kind !== 'host-patch' || s.offset !== 0 || !start) return 'indeterminate';
    const host = patchRailHost(face);
    if (!host) return 'indeterminate';
    let uv: ReturnType<typeof projectPointToRuledUV>;
    let inOuter: UVTest | null;
    try {
        uv = projectPointToRuledUV(point, host);
        inOuter = loopTest(start, host);
    } catch {
        return 'indeterminate';
    }
    if (!uv || !inOuter) return 'indeterminate';
    // Off the wall is outside the patch: beyond the incidence band of the
    // wall's own size.
    if (!hasRails(host.surface)) return 'indeterminate';
    const rails = [
        ...tessellateHalfEdge(host.surface.railA, deviationOf(host.surface.railA)),
        ...tessellateHalfEdge(host.surface.railB, deviationOf(host.surface.railB)),
    ];
    let extent = 0;
    for (const p of rails) extent = Math.max(extent, p.distanceTo(rails[0]));
    const band = 64 * TOLERANCES.railSurfaceIncidenceRel * extent;
    if (!(Math.sqrt(uv.distSq) <= band)) return 'outside';
    if (!inOuter(uv.u, uv.v)) return 'outside';
    for (const inner of face.innerLoops) {
        const test = inner ? loopTest(inner, host) : null;
        if (!test) return 'indeterminate';
        if (test(uv.u, uv.v)) return 'outside';
    }
    return 'inside';
}

/**
 * A `host-patch` face: the first hit on its rail host's strip whose
 * `(u, v)` lies inside the patch's outer loop and outside its inner loops.
 * A patch with a non-zero `offset` (an Offset cap, 4c-7) is picked on the
 * host's strip lifted to its offset surface. `null` when the patch cannot
 * be answered this way — an unresolved host, a host with no development
 * to lift along, or an unreadable outer loop; the caller then falls back.
 */
function raycastHostPatch(face: Face, ray: Ray, out: Vector3): boolean | null {
    const s = face.surface;
    const start = face.outerLoop;
    if (s.kind !== 'host-patch' || !start) return null;
    const host = patchRailHost(face);
    if (!host) return null;
    const hostStrip = tessellateRuledFace(host);
    // ADR-026 4c-7 — an Offset cap lies on `S + offset·N`: pick it on the
    // host's strip lifted along the host's front normal (same grid, so
    // the same `(u, v)` read-back and the same ring tests).
    const strip = hostStrip && s.offset !== 0 ? liftStrip(hostStrip, host, s.offset) : hostStrip;
    if (!strip) return null;
    const hits = stripHits(strip, ray);
    if (!hits) return null;
    if (hits.length === 0) return false;
    const inOuter = loopTest(start, host);
    if (!inOuter) return null;
    const holes: UVTest[] = [];
    for (const inner of face.innerLoops) {
        const test = inner ? loopTest(inner, host) : null;
        if (test) holes.push(test);
    }
    for (const hit of hits) {
        if (!inOuter(hit.u, hit.v)) continue;
        if (holes.some((inHole) => inHole(hit.u, hit.v))) continue;
        out.set(hit.x, hit.y, hit.z);
        return true;
    }
    return false;
}

/**
 * ADR-026 4c-7 — `strip` (the host's `tessellateRuledFace` output) with
 * every vertex lifted to `S + offset·N(u, v)`, `N` the host's analytic
 * front normal at the vertex's grid parameters. `null` when the host has
 * no surface view (ADR-108 D7: a wall that does not unroll has one), or
 * the strip carries no grid layout.
 */
function liftStrip(strip: RuledStripGeometry, host: Face, offset: number): RuledStripGeometry | null {
    const n = strip.railSamples;
    const hd = developedArcImplOrNull()?.hostSurface(host);
    if (n === undefined || n < 2 || !hd) return null;
    const p = strip.positions;
    const rows = strip.rows ?? ONE_ROW;
    const R = rows.length - 1;
    if (p.length !== (n - 1) * R * 18) return null;
    const out = p.slice();
    const du = 1 / (n - 1);
    for (let k = 0, i = 0; i + 8 < p.length; i += 9, k++) {
        // Pre-reversal corners, as `stripHits` reads them.
        const corners = cellCorners(k, du, rows, R);
        if (strip.reversed) [corners[1], corners[2]] = [corners[2], corners[1]];
        for (let c = 0; c < 3; c++) {
            const nrm = hd.frontNormal(corners[c][0], corners[c][1]);
            out[i + 3 * c] += offset * nrm.x;
            out[i + 3 * c + 1] += offset * nrm.y;
            out[i + 3 * c + 2] += offset * nrm.z;
        }
    }
    return { ...strip, positions: out };
}

/**
 * The lazily-loaded pick implementation (`DEVELOPED_ARC_IMPL.pick`).
 * @internal
 */
export interface CurvedPickImpl {
    raycastHoledStrip(face: Face, strip: RuledStripGeometry, ray: Ray, out: Vector3): boolean | null;
    raycastHostPatch(face: Face, ray: Ray, out: Vector3): boolean | null;
    /**
     * ADR-108 K2.2 — the exact pick (`ExactFacePick.ts`): the nearest
     * trimmed pierce on the face's true surface, `null` when it cannot
     * answer. `raycastFace` asks this first for every curved face (and a
     * planar face with a curved boundary edge); the two tessellated picks
     * above remain its fallback.
     */
    raycastExact(face: Face, ray: Ray, out: Vector3): boolean | null;
    /** ADR-026 4c-X — point location on a `host-patch` (offset 0), in its host's `(u, v)`. */
    patchContains(face: Face, point: Vector3): 'inside' | 'outside' | 'indeterminate';
}

/** @internal */
export const CURVED_PICK_IMPL: CurvedPickImpl = { raycastHoledStrip, raycastHostPatch, raycastExact: raycastFaceExact, patchContains };
