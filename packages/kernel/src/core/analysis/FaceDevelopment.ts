/**
 * FaceDevelopment — the flat pattern of a curved face through the
 * kernel's own isometric development `D(u, v)` (`RuledDevelopment`,
 * ADR-026 §4c.2).
 *
 * The rail-pair unfolders in `Unfold.ts` lay a cylinder out as
 * "rail arc length × ruling length" and a cone as a sector about an
 * estimated apex. That is right only for a RIGHT cylinder and a RIGHT
 * CIRCULAR cone, it reads the face's two rails and nothing else (so a
 * window or decal cut into the wall vanished from its pattern), and it
 * measured the rail along a 16-point polyline (≈ 0.2 % short on a half
 * circle). The development the Circle tool already trusts has none of
 * those limits: it recognizes the right cylinder and cone exactly, in
 * closed form, and gives the map every point of the face goes through.
 *
 * So a face is flattened by reading EVERY boundary loop — outer and
 * inner — as `(u, v)` samples, and mapping them through `D`:
 *
 *  - the host's own rails: `u` straight from the rail parameter
 *    (`v = 0` / `1`), no inversion;
 *  - a `surface-trim` on the host (a window or decal rim): its
 *    descriptor's own `(u, v)`;
 *  - a straight edge lying on the surface (a ruling — a seam, a jamb):
 *    its two endpoints, since a ruling develops to a straight segment;
 *  - anything else: densified in 3D and inverted onto the surface
 *    (`projectPointToRuledUV`).
 *
 * A `host-patch` face (a decal disc or a window pane on a curved wall,
 * ADR-026 §4c.7) is flattened through its HOST's development: it lies on
 * the host's surface, so the same map is its isometry.
 *
 * A developable face outside the two closed forms — oblique and
 * Bézier-rail cylinders, oblique cones, Lang–Röschel `developable-bezier`
 * patches, the `torsal` class — goes through the ADR's general formula
 * instead, integrated by quadrature (`TorsalDevelopment`, the forward
 * half of slice 4c-T). A cylinder over an arc or an ellipse (an elliptic
 * cylinder, an oblique one) is the exception (ADR-107): its rulings are
 * one vector, so it unrolls by the arc length of its perpendicular
 * section, which is an ellipse (`ConicCylinderDevelopment`). Every kind
 * of development is a {@link PageMap}; everything downstream reads only
 * that.
 *
 * What this does NOT flatten is reported, never approximated here: a
 * surface with `K ≠ 0` comes back `'not-developable'`; a torsal face
 * whose table cannot be built (an edge of regression on the domain)
 * comes back `'deferred'` for the caller's strip unroll.
 */
import { TOLERANCES } from '../math/KernelTolerances';
import { Vector2, type Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { railHostOf } from '../half-edge/RailHostView';
import { isIntrinsicCircleTrim, isIntrinsicCircleUV, isSurfaceTrim, SurfaceTrimUnresolved } from '../half-edge/EdgeCurve';
import {
    sampleUVCurve,
    surfaceTrimSampleCount,
    tessellateHalfEdge,
    tessellateSurfaceTrim,
} from '../half-edge/EdgeTessellation';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import { projectPointToRuledUV } from '../half-edge/PointLocation';
import { selfLoopTrimForward } from '../half-edge/DevelopedArcCore';
import {
    RAIL_ACCESS,
    developSurfaceTrimHost,
    developedArcPoints,
    developedArcUVSamples,
} from '../half-edge/DevelopedArcTrim';
import { developPoint, type RuledDevelopment } from '../math/RuledDevelopment';
import { developTorsalPoint, type TorsalDevelopment } from '../math/TorsalDevelopment';
import {
    conicCylinderDevelopment,
    developConicCylinderPoint,
    type ConicCylinderDevelopment,
} from '../math/ConicCylinderDevelopment';
import { ellipseFromArc, pointOnEllipse, reverseEllipse } from '../math/EllipseMath';
import type { EllipseCurve } from '../half-edge/EdgeCurve';
import { RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { edgeOf } from '../half-edge/RadialRingCore';
import { developConeTip } from './ConeTipDevelopment';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * One flattened curved face, before it becomes a `FlatPiece`.
 * @internal
 */
export interface DevelopedFace {
    /** `loops[0]` is the outer boundary; the rest are holes. */
    loops: Vector2[][];
    /** A few rulings, as dashed guides. */
    rulings: [Vector2, Vector2][];
    /** Where each corner vertex landed (ambiguous ones left out). */
    anchors: Map<string, Vector2>;
    /**
     * Each boundary half-edge's run on the page, origin to destination
     * along its loop (both ends included), by half-edge id. Unlike
     * `anchors` it is never ambiguous: a monogon wall's seam and its two
     * self-loop rails each have their own run.
     */
    edgePaths?: Map<string, Vector2[]>;
    /** Developed lengths of the host's two rails. */
    railALength: number;
    railBLength: number;
}

/**
 * Why a face has no development here.
 *
 * - `not-developable`: `K ≠ 0` (twisted quad, hypar, hyperboloid).
 * - `deferred`: developable, but its torsal table could not be built —
 *   the caller may unroll it strip by strip.
 * - `unsupported`: not a rail-pair face (nor a patch on one), or a
 *   lifted Offset cap.
 * - `failed`: a boundary could not be read onto the surface (a trim that
 *   will not evaluate, a point that will not invert, a hole straddling a
 *   closed band's seam).
 * @internal
 */
export type DevelopmentRefusal = 'not-developable' | 'deferred' | 'unsupported' | 'failed';

/** Rulings drawn as guides on a developed band. */
const GUIDE_RULINGS = 9;
/** Samples along a straight edge that does NOT lie on the surface. */
const OFF_SURFACE_LINE_SAMPLES = 33;
/** Cap on a developed rail's sample count. */
const MAX_RAIL_SAMPLES = 4096;
/** Initial intervals and bisection depth for sampling a torsal rail. */
const TORSAL_RAIL_START = 8;
const TORSAL_RAIL_DEPTH = 12;

/**
 * A development, as the flattener sees it: `D(u, v)` and what it needs
 * to sample the host's own rails.
 */
interface PageMap {
    /** Both rails are self-loops: `u` wraps. */
    closed: boolean;
    /** The rails' length scale (tolerance anchor). */
    scale: number;
    map(u: number, v: number): { x: number; y: number };
    /** Exact developed length of the rail at `v` (0 = A, 1 = B). */
    railLength(v: number): number;
    /** Ascending `u` in [0, 1] along the rail at `v`, within the chord budget. */
    railParams(v: number, deviation: number): number[];
}

function closedFormMap(dev: RuledDevelopment): PageMap {
    return {
        closed: dev.closed,
        scale: dev.scale,
        map: (u, v) => developPoint(dev, u, v),
        railLength: (v) => railLength(dev, v),
        railParams: (v, deviation) => {
            const n = railSampleCount(dev, v, deviation);
            return Array.from({ length: n }, (_, i) => i / (n - 1));
        },
    };
}

function torsalMap(dev: TorsalDevelopment, closed: boolean): PageMap {
    const map = (u: number, v: number) => developTorsalPoint(dev, u, v);
    return {
        closed,
        scale: dev.scale,
        map,
        railLength: (v) => (v === 0 ? dev.railALength : dev.railBLength),
        railParams: (v, deviation) => adaptiveParams((u) => map(u, v), deviation),
    };
}

/**
 * ADR-107 — a cylinder over an arc or an ellipse (an elliptic cylinder,
 * an oblique circular or elliptic one): unrolled by the section's arc
 * length, rulings straight (`ConicCylinderDevelopment`). A right
 * cylinder's rails develop to straight lines, so two samples are exact.
 */
function conicCylinderMap(dev: ConicCylinderDevelopment): PageMap {
    const map = (u: number, v: number) => developConicCylinderPoint(dev, u, v);
    return {
        closed: dev.closed,
        scale: dev.scale,
        map,
        railLength: () => dev.railLength,
        railParams: (v, deviation) => (dev.railsStraight ? [0, 1] : adaptiveParams((u) => map(u, v), deviation)),
    };
}

/** Samples, each side, that a rail must match its conic at. */
const CONIC_CHECK_SAMPLES = 16;
/** Band (of the surface's extent) for "is this rail that conic" and "is the ruling constant". */
const CONIC_CHECK_REL = TOLERANCES.railSurfaceIncidenceRel;

/**
 * The rail `he` as a conic in SURFACE parameterization (`u ↦ he` sampled
 * at `reversed ? 1 − u : u`), or `null` when it is not an arc or an
 * ellipse, or the kernel's sampler does not walk it as that conic.
 */
function surfaceConic(he: HalfEdge, reversed: boolean): EllipseCurve | null {
    const c = he.curve;
    if (!c || (c.type !== 'arc' && c.type !== 'ellipse')) return null;
    const e = c.type === 'arc' ? ellipseFromArc(c) : c;
    const at = (u: number) => RAIL_ACCESS.sampleRail(he, [reversed ? 1 - u : u])[0];
    const q = at(0.25);
    const fwd = pointOnEllipse(e, 0.25).distanceToSquared(q) <= pointOnEllipse(e, 0.75).distanceToSquared(q);
    // `at(u)` is the curve at `u` or at `1 − u`; the reversed curve reads
    // the second as its own parameter.
    return fwd ? e : reverseEllipse(e);
}

/**
 * A cylinder over a conic, when the host is one: both rails arcs or
 * ellipses, and `B(u) − A(u)` the same vector at every `u` (checked
 * against the kernel's own rail samples).
 */
function conicCylinderOf(host: Face): ConicCylinderDevelopment | null {
    if (!hasRails(host.surface)) return null;
    const { railA, railB } = host.surface;
    const a = surfaceConic(railA, false);
    const b = surfaceConic(railB, true);
    if (!a || !b) return null;
    const us = Array.from({ length: CONIC_CHECK_SAMPLES + 1 }, (_, i) => i / CONIC_CHECK_SAMPLES);
    const aPts = RAIL_ACCESS.sampleRail(railA, us);
    const bPts = RAIL_ACCESS.sampleRail(railB, us.map((u) => 1 - u));
    const ruling = pointOnEllipse(b, 0.5).sub(pointOnEllipse(a, 0.5));
    const dev = conicCylinderDevelopment(a, ruling);
    if (!dev) return null;
    const band = CONIC_CHECK_REL * dev.scale;
    for (let i = 0; i < us.length; i++) {
        const pa = pointOnEllipse(a, us[i]);
        const pb = pointOnEllipse(b, us[i]);
        if (pa.distanceTo(aPts[i]) > band || pb.distanceTo(bPts[i]) > band) return null;
        if (pb.sub(pa).distanceTo(ruling) > band) return null;
    }
    return dev;
}

/**
 * `u` samples of a developed curve `u ↦ f(u)` on [0, 1], bisected until
 * each chord's midpoint lies within `deviation` of the curve's.
 */
function adaptiveParams(f: (u: number) => { x: number; y: number }, deviation: number): number[] {
    const out: number[] = [0];
    const walk = (a: number, b: number, pa: { x: number; y: number }, pb: { x: number; y: number }, depth: number) => {
        const m = (a + b) / 2;
        const pm = f(m);
        const sag = hypot2(pm.x - (pa.x + pb.x) / 2, pm.y - (pa.y + pb.y) / 2);
        if (depth < TORSAL_RAIL_DEPTH && sag > deviation) {
            walk(a, m, pa, pm, depth + 1);
            walk(m, b, pm, pb, depth + 1);
        } else {
            out.push(b);
        }
    };
    for (let i = 0; i < TORSAL_RAIL_START; i++) {
        const a = i / TORSAL_RAIL_START, b = (i + 1) / TORSAL_RAIL_START;
        walk(a, b, f(a), f(b), 0);
    }
    return out;
}

/**
 * The host's development: closed form when `RuledDevelopment` has one,
 * else the torsal table (after the kernel's own developability test).
 */
function hostPageMap(host: Face): PageMap | DevelopmentRefusal {
    if (!hasRails(host.surface)) return 'unsupported';
    const hd = developSurfaceTrimHost(host);
    if (hd.ok) {
        const dev = hd.development;
        if (dev.class !== 'torsal') return closedFormMap(dev);
        // ADR-107: a cylinder over an ellipse (or an oblique one over a
        // circle) unrolls by the section's arc length, exactly; any other
        // torsal surface (an elliptic frustum included) by the table.
        const cyl = conicCylinderOf(host);
        return cyl ? conicCylinderMap(cyl) : torsalMap(dev, dev.closed);
    }
    if (hd.reason === 'non-developable-host') return 'not-developable';
    if (hd.reason === 'host-kind-unsupported') return 'unsupported';
    // Developable-looking, but no development was built: rails the torsal
    // table does not read, or a degenerate table. The caller may strip-unroll.
    return 'deferred';
}

/**
 * Flatten `face` through its (or its host's) development, at a chord
 * budget of `deviation` world units.
 * @internal
 */
export function developFace(
    mesh: HalfEdgeMesh,
    face: Face,
    deviation: number,
): DevelopedFace | DevelopmentRefusal {
    // The surface the face lies on: its own, or its host's.
    let host: Face = face;
    if (face.surface.kind === 'host-patch') {
        if (face.surface.offset !== 0) return 'unsupported';
        const h = mesh.faces.get(face.surface.hostFaceId);
        if (!h) return 'failed';
        host = h;
    }
    // A cone tip (a `trimmed-rail` face whose one rail is a point: an exact
    // Revolve's tip, a cone piece of a Developable Brush chain) has no rail
    // view; it develops about its apex (`ConeTipDevelopment`).
    const tip = host === face ? developConeTip(mesh, face, deviation) : null;
    if (tip) return tip;
    // ADR-106 Phase 4 — a `trimmed-rail` face (a wall a Boolean cut, a
    // sheet cut along the curve it shares with another) carries its
    // surface by value: develop it through its rail view, the whole
    // patch its region lies in. Its own loops, the cut included, are then
    // placed on the page like any face's.
    // (A patch on such a face — a circle drawn on a wall a crossing circle
    // has cut, ADR-026 4c-X — reads the same view.)
    if (host.surface.kind === 'trimmed-rail') {
        const view = railHostOf(host);
        if (!view) return 'failed';
        host = view;
    }
    const dev = hostPageMap(host);
    if (typeof dev === 'string') return dev;

    const loops: HalfEdge[] = [];
    if (face.outerLoop) loops.push(face.outerLoop);
    for (const start of face.innerLoops ?? []) loops.push(start);

    const uvLoops: UVLoop[] = [];
    try {
        for (const start of loops) {
            const ring = loopUV(mesh, host, dev, start, deviation);
            if (!ring) return 'failed';
            if (ring.uv.length >= 3) uvLoops.push(ring);
        }
    } catch (err) {
        if (err instanceof SurfaceTrimUnresolved) return 'failed';
        throw err;
    }
    if (uvLoops.length === 0) return 'failed';

    // A closed band's `u` is defined modulo 1. Put the outer loop at
    // `u ≥ 0` and each hole inside it; a hole that straddles the seam
    // would be split by the pattern's own cut, so it is refused.
    if (dev.closed) {
        const outer = uvLoops[0];
        const [minU] = uRange(outer.uv);
        shiftU(outer.uv, -Math.round(minU));
        const [lo, hi] = uRange(outer.uv);
        const slack = RESIDUAL_REL;
        for (let i = 1; i < uvLoops.length; i++) {
            const ring = uvLoops[i];
            const [a, b] = uRange(ring.uv);
            shiftU(ring.uv, -Math.floor((a + b) / 2 - lo));
            const [a2, b2] = uRange(ring.uv);
            if (a2 < lo - slack || b2 > hi + slack) return 'failed';
        }
    }

    const toPage = ([u, v]: UV) => {
        const p = dev.map(u, v);
        return new Vector2(p.x, p.y);
    };

    const anchors = new Map<string, Vector2>();
    const ambiguous = new Set<string>();
    const tol = dev.scale * RESIDUAL_REL;
    const edgePaths = new Map<string, Vector2[]>();
    const pageLoops = uvLoops.map(({ uv, corners, ends }) => {
        const page = uv.map(toPage);
        collectEdgePaths(page, ends, edgePaths);
        corners.forEach((id, i) => {
            if (!id || ambiguous.has(id)) return;
            const prev = anchors.get(id);
            if (!prev) anchors.set(id, page[i]);
            else if (prev.distanceTo(page[i]) > tol) {
                // A vertex met twice at different places (a monogon wall's
                // one vertex at both ends of its rail) anchors nothing.
                anchors.delete(id);
                ambiguous.add(id);
            }
        });
        return page;
    });

    const rulings: [Vector2, Vector2][] = [];
    if (host === face) {
        const [lo, hi] = uRange(uvLoops[0].uv);
        for (let i = 0; i < GUIDE_RULINGS; i++) {
            const u = lo + ((hi - lo) * i) / (GUIDE_RULINGS - 1);
            rulings.push([toPage([u, 0]), toPage([u, 1])]);
        }
    }

    return {
        loops: pageLoops,
        rulings,
        anchors,
        edgePaths,
        railALength: dev.railLength(0),
        railBLength: dev.railLength(1),
    };
}

/**
 * Split one page loop into its half-edges' runs: `ends[i]` names the
 * half-edge whose destination is sample `i`; its run starts at the
 * previous such sample (cyclically), so a loop of one self-loop edge is
 * the whole ring, start sample repeated at the end.
 * @internal
 */
export function collectEdgePaths(
    page: readonly Vector2[],
    ends: readonly (string | null)[],
    out: Map<string, Vector2[]>,
): void {
    const n = page.length;
    const at: number[] = [];
    for (let i = 0; i < n; i++) if (ends[i]) at.push(i);
    for (let k = 0; k < at.length; k++) {
        const to = at[k];
        const from = at[(k + at.length - 1) % at.length];
        const run = [page[from]];
        let i = from;
        do {
            i = (i + 1) % n;
            run.push(page[i]);
        } while (i !== to);
        out.set(ends[to]!, run);
    }
}

// ─────────────────────────────────────────────────────────────────────

type UV = [number, number];
interface UVLoop { uv: UV[]; corners: (string | null)[]; ends: (string | null)[] }

/** The developed length of the rail at `v` (0 = A, 1 = B), exact. */
function railLength(dev: RuledDevelopment, v: number): number {
    if (dev.class === 'cylindrical') return dev.width;
    const rho = dev.rhoA + v * (dev.rhoB - dev.rhoA);
    return Math.abs(rho * dev.phiRate);
}

function uRange(uv: readonly UV[]): [number, number] {
    let lo = Infinity, hi = -Infinity;
    for (const [u] of uv) { if (u < lo) lo = u; if (u > hi) hi = u; }
    return [lo, hi];
}

function shiftU(uv: UV[], k: number): void {
    if (k === 0) return;
    for (const p of uv) p[0] += k;
}

/**
 * One boundary loop as `(u, v)` samples in walk order, each edge
 * contributing everything after its origin; `corners[i]` is the vertex
 * id at a sample that ends an edge. On a closed band `u` is kept
 * continuous (each sample within half a turn of the one before). `null`
 * on a corrupt walk or a sample that does not invert.
 */
function loopUV(
    mesh: HalfEdgeMesh,
    host: Face,
    dev: PageMap,
    start: HalfEdge,
    deviation: number,
): UVLoop | null {
    const uv: UV[] = [];
    const corners: (string | null)[] = [];
    const ends: (string | null)[] = [];
    let h: HalfEdge = start;
    let steps = 0;
    do {
        const samples = edgeUV(mesh, host, dev, h, deviation);
        if (!samples || samples.length === 0) return null;
        // On a closed band each edge's samples are already continuous
        // in `u` (a rail read from its parameter, a trim from its
        // descriptor, an inverted edge unwrapped as it was read), but
        // an edge may start a whole turn from where the last one
        // ended: shift the EDGE, never a sample — a cylinder's rail is
        // two samples a full turn apart.
        const shift = dev.closed && uv.length > 0 ? Math.round(uv[uv.length - 1][0] - samples[0][0]) : 0;
        // Drop the origin sample (the previous edge's destination),
        // unless it is the only one.
        const from = samples.length > 1 ? 1 : 0;
        for (let i = from; i < samples.length; i++) {
            uv.push([samples[i][0] + shift, samples[i][1]]);
            corners.push(i === samples.length - 1 ? h.vertex.id : null);
            ends.push(i === samples.length - 1 ? h.id : null);
        }
        if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return null;
        h = h.next;
    } while (h !== start);
    return { uv, corners, ends };
}

/** One half-edge's `(u, v)` samples, origin → destination. */
function edgeUV(
    mesh: HalfEdgeMesh,
    host: Face,
    dev: PageMap,
    h: HalfEdge,
    deviation: number,
): UV[] | null {
    if (!h.twin || !hasRails(host.surface)) return null;
    const { railA, railB } = host.surface;
    const c = h.curve;

    // The host's own rails: `u` from the rail parameter. `h` is on a rail
    // when it is a half of the rail's edge (ADR-110 phase 2: of any of its
    // uses); it runs the rail's way only when it is the rail itself or
    // ends where the rail ends (a self-loop's other half runs back).
    const onRail = (r: HalfEdge, name: 'A' | 'B'): 'A' | 'B' | 'A-rev' | 'B-rev' | null => {
        if (edgeOf(h) !== edgeOf(r)) return null;
        const sameWay = h.vertex === r.vertex && h.vertex !== r.twin?.vertex;
        return sameWay ? name : name === 'A' ? 'A-rev' : 'B-rev';
    };
    const railSide = h === railA ? 'A' : h === railB ? 'B' : onRail(railA, 'A') ?? onRail(railB, 'B');
    if (railSide) {
        const v = railSide.startsWith('A') ? 0 : 1;
        const params = dev.railParams(v, deviation);
        // The params ascend in u; a rail walks its OWN way (A: u 0 → 1,
        // B: u 1 → 0), so read them as the walk parameter s.
        const walk = railSide.startsWith('A') ? params : params.map((u) => 1 - u).reverse();
        const out: UV[] = [];
        for (const s of walk) {
            // Rail A walks u: 0 → 1; rail B walks u: 1 → 0 (S reads B(1 − u)).
            const forwardU = railSide.startsWith('A') ? s : 1 - s;
            out.push([railSide.endsWith('rev') ? 1 - forwardU : forwardU, v]);
        }
        return out;
    }

    // A trim on this host: its descriptor's own (u, v).
    if (isSurfaceTrim(c) && c.hostFaceId === host.id) {
        if ((c.offset ?? 0) !== 0) return null;
        if (isIntrinsicCircleTrim(c)) {
            const uvs = developedArcUVSamples(c, host, RAIL_ACCESS, deviation);
            let forward: boolean | null;
            if (h.twin.vertex === h.vertex) forward = selfLoopTrimForward(h);
            else {
                const [p0] = developedArcPoints(c, host, RAIL_ACCESS, [0]);
                forward = p0.distanceToSquared(h.twin.vertex.position) <= p0.distanceToSquared(h.vertex.position);
            }
            if (forward === null) return null;
            return forward ? uvs : uvs.slice().reverse();
        }
        if (isIntrinsicCircleUV(c.uvCurve)) return null;
        const uvs = sampleUVCurve(c.uvCurve, surfaceTrimSampleCount(c.uvCurve, deviation));
        const poly = tessellateSurfaceTrim(c, host, mesh, deviation);
        if (!poly || poly.length !== uvs.length) return null;
        const forward = poly[0].distanceToSquared(h.twin.vertex.position) <= poly[0].distanceToSquared(h.vertex.position);
        return forward ? uvs : uvs.slice().reverse();
    }

    // A straight edge: a ruling if it lies on the surface (two points
    // develop it exactly), else densified and inverted.
    if (!c || c.type === 'line') {
        const a = h.twin.vertex.position;
        const b = h.vertex.position;
        const mid = a.clone().lerp(b, 0.5);
        const onSurface = projectPointToRuledUV(mid, host);
        const band = dev.scale * RESIDUAL_REL;
        if (onSurface && onSurface.distSq <= band * band) return invertAll(host, [a, b], dev.closed);
        const pts: Vector3[] = [];
        for (let i = 0; i < OFF_SURFACE_LINE_SAMPLES; i++) {
            pts.push(a.clone().lerp(b, i / (OFF_SURFACE_LINE_SAMPLES - 1)));
        }
        return invertAll(host, pts, dev.closed);
    }

    // Anything else: densify in 3D and invert.
    return invertAll(host, tessellateHalfEdge(h, deviation, mesh), dev.closed);
}

/**
 * Invert points onto the host. On a closed band `u` is unwrapped sample
 * to sample (each within half a turn of the one before), so a run across
 * the seam stays continuous; the samples are dense, so no step is near
 * half a turn.
 */
function invertAll(host: Face, pts: readonly Vector3[], closed: boolean): UV[] | null {
    const out: UV[] = [];
    for (const p of pts) {
        const uv = projectPointToRuledUV(p, host);
        if (!uv) return null;
        let u = uv.u;
        if (closed && out.length > 0) u += Math.round(out[out.length - 1][0] - u);
        out.push([u, uv.v]);
    }
    return out;
}

/**
 * Samples for a host rail so its developed image holds the chord budget:
 * a cylinder's rail develops to a straight line (two points are exact),
 * a cone's to a circular arc of radius `ρ`.
 */
function railSampleCount(dev: RuledDevelopment, v: number, deviation: number): number {
    if (dev.class === 'cylindrical') return 2;
    const rho = dev.rhoA + v * (dev.rhoB - dev.rhoA);
    const turn = Math.abs(dev.phiRate);
    if (!(rho > 0) || !(turn > 0)) return 2;
    const step = rho > deviation ? 2 * libm.acos(1 - deviation / rho) : Math.PI / 2;
    return Math.min(MAX_RAIL_SAMPLES, Math.max(2, Math.ceil(turn / step) + 1));
}
