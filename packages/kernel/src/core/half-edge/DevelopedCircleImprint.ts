/**
 * ADR-026 Phase 4c, slice 4c-3b — `imprintDevelopedCircle`: imprint an
 * exact on-surface circle (a decal) onto a curved face.
 *
 * The circle is a `SurfaceTrim` whose `uvCurve` is a full-sweep
 * `developed-arc` (§4c.3) on the RAIL host, carried by one self-loop edge.
 * One half becomes an inner loop of the face it was drawn on; the other
 * half bounds a new disc face whose surface is `{ kind: 'host-patch',
 * hostFaceId: <rail host>, offset: 0 }` (§4c.7).
 *
 *   ΔV = +1, ΔE = +1, ΔF = +1, ΔH = +1  ⇒  Δ(V − E + F − H) = 0; C, G kept.
 *
 * **Shared with the planar imprint.** The topology is built by
 * `ImprintMonogon.attachMonogon`, the same builder `imprintMonogon` uses —
 * the ADR's "one shared op" at the level where the two really are one.
 * The VALIDATION is not shared: the planar op measures a circle against a
 * plane, this one against a development, and each refuses on its own
 * terms before the builder runs.
 *
 * **Where it lives.** This module (like the evaluator it drives) is off
 * the first-paint path; nothing eager imports it. Callers import it
 * statically from a lazily loaded module (the Circle tool, 4c-6), or
 * `await import()` it.
 *
 * **Refusals** — a typed {@link DevelopedTrimRejection}, the mesh
 * untouched, for:
 *  - `face-not-in-mesh`;
 *  - `host-kind-unsupported`: the face is not a rail host, nor a
 *    `host-patch` (offset 0) on one;
 *  - `development-deferred` / `degenerate-host`: the rail host has no
 *    development and no geodesic circle either (a flat rail pair: the
 *    planar imprint's; rails the evaluators do not read; a collapsed
 *    ruling);
 *  - ADR-108 D7: a host that does NOT unroll (`non-developable-host` from
 *    the development) takes a `geodesic-circle` trim instead — the points
 *    at geodesic distance `radius` from the center. Its own refusals:
 *    `past-cut-locus` (geodesics from the center meet before `radius`: the
 *    ring crosses itself, or its copy round a closed band),
 *    `geodesic-unconverged`, and `invalid-radius` / `exits-host-face` /
 *    `wraps-band` / `crosses-edge` as for a developed circle;
 *  - `invalid-radius` / `exits-host-face` / `wraps-band`: slice 4c-1's
 *    disc admissibility (`checkDiscAdmissible`);
 *  - `crosses-edge`: the ring touches, crosses or encloses an existing
 *    boundary of the face — an opening, another decal, or (for a nested
 *    decal) the patch's own rim. Crossings are 4c-X.
 *  - `exits-host-face` also when the center lies in an existing opening, or
 *    (nested) outside the patch.
 *
 * **Seam straddle (monogon walls): the pillar moves (S-a, slice 4c-S).**
 * The center's `u` is stored canonical in `[0, 1)` and the ring is
 * evaluated as continuous `u` about it (§4c.6 S-b), so a decal centered on
 * the seam ruling is exact on the wall. When the new ring (or anything
 * else drawn on the wall) meets the wall's seam PILLAR, the imprint then
 * relocates the pillar to the ruling farthest from every drawing
 * (`ClosedBandSeamRelocation.relocateSeamIfStraddled`): the rails are
 * re-parameterized and every trim on the wall has its `u` rewritten, so
 * no edge of the wall runs through the decal. Same command, same undo
 * step. Where no ruling is clear of the drawings the S-b encoding stays
 * (exact, validator clean; the pillar still crosses a decal), and
 * `result.seam` says so. `opts.relocateSeam: false` keeps S-b outright
 * (the pre-4c-S behavior; tests of the S-b reading use it).
 */
import { say, sentences } from '../messages/say';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import type { RailPairValue } from '../math/RailPairSurface';
import { railHostOf, isRailView } from './RailHostView';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { bindSurfaceTrimHost, type IntrinsicCircleTrim } from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { tessellateHalfEdge, sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { projectPointToRuledUV } from './PointLocation';
import { DevelopedTrimRejection } from './DevelopedArcCore';
import { RAIL_ACCESS, developSurfaceTrimHost, developedArcTrimPointsAt } from './DevelopedArcHost';
import { admitGeodesicCircle } from './GeodesicCircleTrim';
import { geodesicRingPolygon, pointInGeodesicRing } from '../math/GeodesicCircle';
import { attachMonogon, type ImprintMonogonResult } from './ImprintMonogon';
import { relocateSeamIfStraddled, type SeamRelocationOutcome } from './ClosedBandSeamRelocation';
import { acrossRailBandSeam } from './RailBandSeam';
import {
    canonicalU,
    checkDiscAdmissible,
    developPoint,
    type DevelopedPoint,
    type AnyDevelopment,
} from '../math/RuledDevelopment';
import { relativeCoincidenceTolerance } from '../math/ScaleRelativeTolerance';
import { deviationOf } from './RenderDeviation';
import { hypot2 } from '../math/hypot';

/**
 * What {@link imprintDevelopedCircle} built.
 * @internal
 */
export interface ImprintDevelopedCircleResult extends ImprintMonogonResult {
    /** The shared rim curve (both halves carry it): a developed arc, or
     * (ADR-108 D7) a geodesic circle on a host that does not unroll. Read
     * off the disc's edge each time, so it is the live record. */
    trim: IntrinsicCircleTrim;
    /** The rail host the trim and the disc name. */
    railHost: Face;
    /** ADR-026 4c-S — what the seam-pillar check did (`null` when it did
     * not run: `opts.relocateSeam: false`). A `relocated` outcome means
     * `trim.uvCurve.center[0]` was rewritten by `−deltaU`. */
    seam: SeamRelocationOutcome | null;
}

/**
 * What {@link admitDevelopedCircle} resolved: the rail host and the
 * canonical center the imprint builds from.
 */
interface DevelopedCircleAdmission {
    railHost: Face;
    c: [number, number];
    /** ADR-108 D7 — which trim kind the host takes. */
    kind: 'developed-arc' | 'geodesic-circle';
}

/**
 * Every refusal {@link imprintDevelopedCircle} makes, in the same order,
 * with no mutation — the imprint's validation, shared with the dry run
 * ({@link checkDevelopedCircle}).
 * @throws {DevelopedTrimRejection} when refused.
 */
function admitDevelopedCircle(
    mesh: HalfEdgeMesh,
    face: Face,
    center: readonly [number, number],
    radius: number,
    startAngle = 0,
    own: HalfEdge | null = null,
): DevelopedCircleAdmission {
    if (mesh.faces.get(face.id) !== face || !face.outerLoop) {
        throw new DevelopedTrimRejection('face-not-in-mesh', sentences(say('face-not-in-mesh#face-longer-model')));
    }
    // ── The rail host ───────────────────────────────────────────────
    const s = face.surface;
    let railHost: Face | undefined;
    if (hasRails(s)) railHost = face;
    else if (s.kind === 'host-patch' && s.offset === 0) railHost = mesh.faces.get(s.hostFaceId);
    // ADR-026 §G slice 3 — a `trimmed-rail` face (or a patch on one) is
    // hosted through its rail view: the virtual full-domain wall the face
    // is a region of. The face's own outer loop then bounds the circle,
    // exactly as a pane's does.
    else if (s.kind === 'trimmed-rail') railHost = face;
    if (railHost && railHost.surface.kind === 'trimmed-rail') railHost = railHostOf(railHost) ?? undefined;
    if (!railHost || !hasRails(railHost.surface)) {
        throw new DevelopedTrimRejection(
            'host-kind-unsupported',
            sentences(say('host-kind-unsupported#circle-curved-face')),
        );
    }
    const hd = developSurfaceTrimHost(railHost);
    // ADR-108 D7 — a wall that does not unroll takes the geodesic circle.
    if (!hd.ok && hd.reason === 'non-developable-host') {
        return admitGeodesic(mesh, face, railHost, center, radius, startAngle, own);
    }
    if (!hd.ok) {
        const reason = hd.reason === 'host-kind-unsupported' ? 'host-kind-unsupported'
            : hd.reason === 'non-developable-host' ? 'non-developable-host'
                : hd.reason === 'degenerate-host' ? 'degenerate-host'
                    : 'development-deferred';
        throw new DevelopedTrimRejection(reason, circleRefusal(reason, hd.detail));
    }
    const dev = hd.development;

    // ── Admissibility on the host (4c-1) ────────────────────────────
    const c: [number, number] = [canonicalU(dev, center[0]), center[1]];
    const adm = checkDiscAdmissible(dev, c, radius);
    if (!adm.ok) throw new DevelopedTrimRejection(adm.reason, adm.detail);

    // ── Admissibility on the face: no crossings, not in a hole ──────
    const dc = developPoint(dev, c[0], c[1]);
    const touch = radius + relativeCoincidenceTolerance(dev.scale);
    const loops: { heads: HalfEdge[]; mustContain: boolean }[] = [];
    // (A `trimmed-rail` face is never its own rail host: its view is.)
    if (face !== railHost) loops.push({ heads: mesh.getFaceEdges(face, 'outer'), mustContain: true });
    for (let li = 0; li < face.innerLoops.length; li++) {
        if (own && isOwnLoop(face.innerLoops[li], own)) continue;
        loops.push({ heads: mesh.getFaceEdges(face, li), mustContain: false });
    }
    // A `trimmed-rail` face's loops are placed on its own surface, where
    // none of them crosses `u = 0` (its outer loop may run the whole way
    // round, which "the copy nearest the center" would tear apart).
    const ownRails = face.surface.kind === 'trimmed-rail' ? face.surface.rails : null;
    for (const { heads, mustContain } of loops) {
        const ring = ownRails
            ? developedOwnLoop(mesh, ownRails, dev, heads)
            : developedLoop(mesh, railHost, dev, heads, c[0]);
        if (!ring) {
            throw new DevelopedTrimRejection(
                'crosses-edge',
                sentences(say('crosses-edge#existing-edge-face')),
            );
        }
        if (pointInPolygon(dc, ring) !== mustContain) {
            throw new DevelopedTrimRejection(
                'exits-host-face',
                mustContain ? sentences(say('exits-host-face#center-outside')) : sentences(say('exits-host-face#center-in-opening')),
            );
        }
        for (let i = 0; i < ring.length; i++) {
            if (distanceToSegment(dc, ring[i], ring[(i + 1) % ring.length]) < touch) {
                throw new DevelopedTrimRejection(
                    'crosses-edge',
                    sentences(say('crosses-edge#circle-touches-crosses')),
                );
            }
        }
    }

    return { railHost, c, kind: 'developed-arc' };
}

/**
 * ADR-108 D7 — the admission of a geodesic circle on a rail host that does
 * not unroll: the disc must be embedded on the host
 * (`GeodesicCircleTrim.admitGeodesicCircle`: inside the domain, short of
 * the cut locus), and clear of every loop of `face` — the center inside
 * the outer loop (unless `face` is the host itself) and outside every
 * opening, the ring crossing and touching none of them, and enclosing
 * none. The loops are placed in the host's `(u, v)` (each point on the
 * copy nearest the center on a closed band), where the ring is.
 * @throws {DevelopedTrimRejection} when refused.
 */
function admitGeodesic(
    mesh: HalfEdgeMesh,
    face: Face,
    railHost: Face,
    center: readonly [number, number],
    radius: number,
    startAngle: number,
    own: HalfEdge | null = null,
): DevelopedCircleAdmission {
    if (!hasRails(railHost.surface)) {
        throw new DevelopedTrimRejection('host-kind-unsupported', sentences(say('host-kind-unsupported#circle-curved-face-2')));
    }
    const { railA, railB } = railHost.surface;
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    const c: [number, number] = [closed ? center[0] - Math.floor(center[0]) : center[0], center[1]];
    if (c[0] >= 1) c[0] = 0;
    const adm = admitGeodesicCircle(railHost, c, radius, RAIL_ACCESS, startAngle);
    if (!adm.ok) throw new DevelopedTrimRejection(adm.reason, adm.detail);
    const ring = adm.ring;
    const poly = geodesicRingPolygon(ring);
    if (!poly) throw new DevelopedTrimRejection('degenerate-host', sentences(say('degenerate-host#wall-folds-pinches-2')));
    const ringPts = developedArcTrimPointsAt(geodesicTrim(railHost, c, radius, startAngle), railHost, poly.map((_, i) => i / poly.length));
    const scale = ring.surface.scale;
    const touch = relativeCoincidenceTolerance(scale);

    const loops: { heads: HalfEdge[]; mustContain: boolean }[] = [];
    if (face !== railHost) loops.push({ heads: mesh.getFaceEdges(face, 'outer'), mustContain: true });
    for (let li = 0; li < face.innerLoops.length; li++) {
        if (own && isOwnLoop(face.innerLoops[li], own)) continue;
        loops.push({ heads: mesh.getFaceEdges(face, li), mustContain: false });
    }
    const ownRails = face.surface.kind === 'trimmed-rail' ? face.surface.rails : null;
    for (const { heads, mustContain } of loops) {
        const placed = placeLoopUV(mesh, railHost, heads, ownRails, closed, c[0]);
        if (!placed) {
            throw new DevelopedTrimRejection('crosses-edge', sentences(say('crosses-edge#existing-edge-face')));
        }
        const { uv, pts } = placed;
        if (pointInUVPolygon(c, uv) !== mustContain) {
            throw new DevelopedTrimRejection(
                'exits-host-face',
                mustContain ? sentences(say('exits-host-face#center-outside')) : sentences(say('exits-host-face#center-in-opening')),
            );
        }
        if (uvPolygonsCross(poly, uv) || (!mustContain && uv.some(([u, v]) => pointInGeodesicRing(poly, false, u, v)))
            || polylinesWithin(ringPts, pts, touch)) {
            throw new DevelopedTrimRejection(
                'crosses-edge',
                sentences(say('crosses-edge#circle-touches-crosses')),
            );
        }
    }
    return { railHost, c, kind: 'geodesic-circle' };
}

/** The `geodesic-circle` trim the imprint builds (unbound). */
function geodesicTrim(railHost: Face, c: readonly [number, number], radius: number, startAngle: number): IntrinsicCircleTrim {
    return {
        type: 'surface-trim',
        hostFaceId: railHost.id,
        uvCurve: { type: 'geodesic-circle', center: [c[0], c[1]], radius, startAngle, sweepAngle: 2 * Math.PI },
    };
}

/** A face loop's tessellation and its `(u, v)` on the rail host. */
function placeLoopUV(
    mesh: HalfEdgeMesh,
    railHost: Face,
    loop: HalfEdge[],
    ownRails: RailPairValue | null,
    closed: boolean,
    uc: number,
): { uv: Array<[number, number]>; pts: Vector3[] } | null {
    const pts: Vector3[] = [];
    for (const he of loop) {
        const s = tessellateHalfEdge(he, deviationOf(he), mesh);
        if (s.length < 2) return null;
        for (let k = 0; k + 1 < s.length; k++) pts.push(s[k]);
    }
    if (pts.length < 2) return null;
    if (ownRails) {
        const impl = trimmedRailImplOrNull();
        if (!impl) return null;
        return { uv: impl.loopUV(ownRails, pts).map(([u, v]) => [u, v] as [number, number]), pts };
    }
    const uv: Array<[number, number]> = [];
    for (const p of pts) {
        const r = projectPointToRuledUV(p, railHost);
        if (!r) return null;
        uv.push([closed ? r.u + Math.round(uc - r.u) : r.u, r.v]);
    }
    return { uv, pts };
}

function pointInUVPolygon(p: readonly [number, number], poly: ReadonlyArray<[number, number]>): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i], b = poly[j];
        if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) {
            inside = !inside;
        }
    }
    return inside;
}

function cross2(a: readonly number[], b: readonly number[], c: readonly number[]): number {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/** Does any edge of closed polygon `a` cross any edge of closed polygon `b`? */
function uvPolygonsCross(a: ReadonlyArray<[number, number]>, b: ReadonlyArray<[number, number]>): boolean {
    for (let i = 0; i < a.length; i++) {
        const p = a[i], q = a[(i + 1) % a.length];
        for (let j = 0; j < b.length; j++) {
            const r = b[j], t = b[(j + 1) % b.length];
            const d1 = cross2(r, t, p), d2 = cross2(r, t, q), d3 = cross2(p, q, r), d4 = cross2(p, q, t);
            if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0)) && d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0) return true;
        }
    }
    return false;
}

/** Is any point of `a` within `tol` of the closed polyline `b`, in space? */
function polylinesWithin(a: readonly Vector3[], b: readonly Vector3[], tol: number): boolean {
    const ab = new Vector3(), ap = new Vector3();
    for (const p of a) {
        for (let j = 0; j < b.length; j++) {
            const s = b[j], e = b[(j + 1) % b.length];
            ab.subVectors(e, s);
            ap.subVectors(p, s);
            const l2 = ab.lengthSq();
            const t = l2 > 0 ? Math.max(0, Math.min(1, ap.dot(ab) / l2)) : 0;
            if (ap.addScaledVector(ab, -t).length() < tol) return true;
        }
    }
    return false;
}

/** Is the inner loop headed by `head` the ring `own` (either half)? */
function isOwnLoop(head: HalfEdge, own: HalfEdge): boolean {
    return head === own || head === own.twin;
}

/**
 * ADR-107 Q3 — would the circle `trim` still be admitted on its host as it
 * stands now? The imprint's own admission ({@link admitDevelopedCircle}),
 * run for a circle that is already in the mesh: `face` is the face the
 * ring is a hole of, and the ring's own loop (`own`, either half) is left
 * out of the loops it must stay clear of. Used after a host's rails have
 * changed under a transform, to decide whether the circle can stay.
 *
 * @returns `null` when the circle is admitted, with the trim kind the host
 *          now takes (a wall that stopped unrolling takes a geodesic
 *          circle, ADR-108 D7); else the refusal.
 * @internal
 */
export function readmitHostedCircle(
    mesh: HalfEdgeMesh,
    face: Face,
    trim: IntrinsicCircleTrim,
    own: HalfEdge,
): { kind: 'developed-arc' | 'geodesic-circle' } | DevelopedTrimRejection {
    const c = trim.uvCurve;
    try {
        return { kind: admitDevelopedCircle(mesh, face, c.center, c.radius, c.startAngle, own).kind };
    } catch (e) {
        if (e instanceof DevelopedTrimRejection) return e;
        throw e;
    }
}

/**
 * ADR-026 4c-6 — the imprint's DRY RUN: would {@link imprintDevelopedCircle}
 * accept this circle? Runs exactly the imprint's refusals, in the same
 * order, and never touches the mesh. The Circle tool calls it on every
 * pointer move to color its preview (§4c.9 step 3), so a refusal is
 * shown before the click rather than after it.
 *
 * @returns `null` when the circle would imprint, else the refusal the
 *          imprint would throw.
 * @internal
 */
export function checkDevelopedCircle(
    mesh: HalfEdgeMesh,
    face: Face,
    center: readonly [number, number],
    radius: number,
): DevelopedTrimRejection | null {
    try {
        admitDevelopedCircle(mesh, face, center, radius);
        return null;
    } catch (e) {
        if (e instanceof DevelopedTrimRejection) return e;
        throw e;
    }
}

/**
 * Imprint a developed circle of on-surface radius `radius` about the
 * surface parameter `center` onto `face`. See the module header.
 *
 * @param face - A rail-pair face, or a `host-patch` (offset 0) on one — a
 *        nested decal names the SAME rail host.
 * @param center - `(u, v)` on the rail host; `u` is canonicalized on a
 *        closed band.
 * @param radius - On-surface radius (developed arc length), world units.
 * @param opts.startAngle - Angle of the rim vertex (`t = 0`), from the
 *        developed `+∂S/∂u` at the center. Default 0.
 * @param opts.relocateSeam - ADR-026 4c-S: move a monogon wall's seam
 *        pillar off the new decal when it meets it. Default `true`.
 * @throws {DevelopedTrimRejection} when refused; the mesh is untouched.
 * @internal
 */
export function imprintDevelopedCircle(
    mesh: HalfEdgeMesh,
    face: Face,
    center: readonly [number, number],
    radius: number,
    opts: { startAngle?: number; relocateSeam?: boolean } = {},
): ImprintDevelopedCircleResult {
    let admitted: DevelopedCircleAdmission;
    try {
        admitted = admitDevelopedCircle(mesh, face, center, radius, opts.startAngle ?? 0);
    } catch (err) {
        // A `trimmed-rail` band's seam is an edge: a circle across it moves it (4c-S).
        const moved = err instanceof DevelopedTrimRejection && err.reason === 'crosses-edge' && opts.relocateSeam !== false
            ? acrossRailBandSeam(mesh, face, center[0], (u) => admitDevelopedCircle(mesh, face, [u, center[1]], radius, opts.startAngle ?? 0))
            : null;
        if (!moved) throw err;
        admitted = moved.value;
    }
    const { railHost, c, kind } = admitted;

    // ── Build (shared with the planar imprint) ──────────────────────
    // +2π: the ring winds counter-clockwise about the host's front, so the
    // hole in the host winds against its outer loop (ADR-006, rule 15(g))
    // and the disc faces the host's way.
    const circle = { center: c, radius, startAngle: opts.startAngle ?? 0, sweepAngle: 2 * Math.PI };
    const trim: IntrinsicCircleTrim = kind === 'geodesic-circle'
        ? { type: 'surface-trim', hostFaceId: railHost.id, uvCurve: { type: 'geodesic-circle', ...circle } }
        : { type: 'surface-trim', hostFaceId: railHost.id, uvCurve: { type: 'developed-arc', ...circle } };
    // The cache names the face in the mesh; a view is resolved at each use.
    bindSurfaceTrimHost(trim, mesh.faces.get(railHost.id) ?? railHost);
    const [p0, pc] = [developedArcTrimPointsAt(trim, railHost, [0])[0], surfacePoint(railHost, c)];
    const built = attachMonogon(
        mesh, face, p0, trim, { kind: 'host-patch', hostFaceId: railHost.id, offset: 0 }, pc,
    );
    // ── 4c-S: the seam pillar never crosses a decal ─────────────────
    // `trim` reads the rim's curve when asked: a curve record is never
    // written in place (`EdgeCurveCopy.ts`), so the pillar move, and any
    // later carry, assign a new one, and the result still describes it.
    // (A rail view has no pillar to move: a `trimmed-rail` face's seam is
    // an edge of it, and a circle across an edge is refused above.)
    const seam = opts.relocateSeam === false || isRailView(railHost) ? null : relocateSeamIfStraddled(mesh, railHost);
    const discEdge = built.discEdge;
    return {
        ...built,
        get trim(): IntrinsicCircleTrim { return discEdge.curve as IntrinsicCircleTrim; },
        railHost,
        seam,
    };
}

/** Toast-ready sentence for a host with no v1 development. */
function circleRefusal(reason: string, detail: string): string {
    switch (reason) {
        case 'non-developable-host':
            // (Not raised by the imprint since ADR-108 D7: such a host takes
            // the geodesic circle. Kept for a caller that asks the
            // development alone.)
            return `A circle can't be drawn exactly on this face: it doesn't unroll flat (${detail}).`;
        case 'development-deferred':
            return `Circles on this kind of curved face aren't supported yet; cylinders and cones are (${detail}).`;
        default:
            return `A circle can't be drawn on this face (${detail}).`;
    }
}

/** `S(u, v) = (1 − v)·A(u) + v·B(1 − u)` — the disc's index position. */
function surfacePoint(host: Face, uv: readonly [number, number]): Vector3 {
    if (!hasRails(host.surface)) return new Vector3();
    const [a] = sampleHalfEdgeAtParameters(host.surface.railA, [uv[0]]);
    const [b] = sampleHalfEdgeAtParameters(host.surface.railB, [1 - uv[0]]);
    return a.multiplyScalar(1 - uv[1]).addScaledVector(b, uv[1]);
}

/**
 * A face loop in the developed plane, each point on the periodic copy
 * nearest the circle's center `uc` (so a loop near the seam of a closed
 * band is measured the short way). Validation only: loop vertices reach
 * `(u, v)` by the rail-pair inverse.
 */
function developedLoop(
    mesh: HalfEdgeMesh,
    host: Face,
    dev: AnyDevelopment,
    loop: HalfEdge[],
    uc: number,
): DevelopedPoint[] | null {
    const out: DevelopedPoint[] = [];
    for (const he of loop) {
        const pts = tessellateHalfEdge(he, deviationOf(he), mesh);
        if (pts.length < 2) return null;
        // Each edge's last point is the next edge's first.
        for (let k = 0; k + 1 < pts.length; k++) {
            const uv = projectPointToRuledUV(pts[k], host);
            if (!uv) return null;
            const u = dev.closed ? uv.u + Math.round(uc - uv.u) : uv.u;
            out.push(developPoint(dev, u, uv.v));
        }
    }
    return out.length >= 2 ? out : null;
}

/** A loop of a `trimmed-rail` face in the developed plane, placed through
 * the face's own `(u, v)` (continuous, inside `[0, 1]²`). */
function developedOwnLoop(
    mesh: HalfEdgeMesh,
    rails: RailPairValue,
    dev: AnyDevelopment,
    loop: HalfEdge[],
): DevelopedPoint[] | null {
    const pts: Vector3[] = [];
    for (const he of loop) {
        const s = tessellateHalfEdge(he, deviationOf(he), mesh);
        if (s.length < 2) return null;
        for (let k = 0; k + 1 < s.length; k++) pts.push(s[k]);
    }
    if (pts.length < 2) return null;
    const impl = trimmedRailImplOrNull();
    if (!impl) return null;
    return impl.loopUV(rails, pts).map(([u, v]) => developPoint(dev, u, v));
}

function pointInPolygon(p: DevelopedPoint, poly: readonly DevelopedPoint[]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i], b = poly[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
            inside = !inside;
        }
    }
    return inside;
}

function distanceToSegment(p: DevelopedPoint, a: DevelopedPoint, b: DevelopedPoint): number {
    const abx = b.x - a.x, aby = b.y - a.y;
    const len2 = abx * abx + aby * aby;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2));
    return hypot2(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}
