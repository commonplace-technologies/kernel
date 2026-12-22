/**
 * ADR-108 K7 item (1): what a closed band carries in its own `(u, v)` (a
 * decal's or a window's rim, a `surface-trim` edge hosted on the band; the
 * disc inside it, a `host-patch` face) when the imprint divides the band
 * all the way round (`Imprint.splitBand`).
 *
 * The band is divided into two `trimmed-rail` pieces on its rail pair by
 * value, so each piece's `(u, v)` is the band's: a feature's curve is still
 * right where it was, and only its host changes, to the piece it lies in
 * ({@link rehostBandFeatures}). Dividing it as two `ruled` bands (a circle
 * in step with the rulings) would give each band its own `v`, which the
 * features' curves are not written in, so a band carrying features is not
 * divided that way. A cut that runs through a feature is still refused
 * (`band-hosts-features`): a feature is cut by imprinting the feature, not
 * the band ({@link cutClearOfFeatures}).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { projectToRailPair, type RailPairValue } from '../math/RailPairEval';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { bindSurfaceTrimHost, type SurfaceTrim } from './EdgeCurve';
import { BAND_FEATURE_UV_MARGIN } from '../math/tolerances/halfEdge';

/** Points read along each feature edge for its `(u, v)` box. */
const FEATURE_SAMPLES = 16;

/**
 * The features `face` hosts: its hosted trim edges (one half-edge each) and
 * the faces on its surface.
 * @internal
 */
export interface BandFeatures {
    edges: HalfEdge[];
    faces: Face[];
}

/**
 * What `face` carries in its own `(u, v)`; empty when it carries nothing.
 * @internal
 */
export function bandFeatures(mesh: HalfEdgeMesh, face: Face): BandFeatures {
    const edges: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    for (const h of mesh.halfEdges.values()) {
        if (h.curve.type !== 'surface-trim' || h.curve.hostFaceId !== face.id || seen.has(h)) continue;
        seen.add(h);
        if (h.twin) seen.add(h.twin);
        edges.push(h);
    }
    const faces = [...mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch' && f.surface.hostFaceId === face.id);
    return { edges, faces };
}

/**
 * Does `face` carry anything in its own `(u, v)`?
 * @internal
 */
export function hasBandFeatures(f: BandFeatures): boolean {
    return f.edges.length > 0 || f.faces.length > 0;
}

/**
 * Does the band carry a face of its own (a decal's disc, a window's pane)
 * that is not among `cut`, the faces the imprint cuts with it? A curve
 * that runs across such a feature would cut the band round it and leave
 * the feature whole.
 * @internal
 */
export function featuresLeftOut(f: BandFeatures, cut: readonly Face[], decal = false): boolean {
    // (Under the decal rule a curve on the wall stops at the foot of a
    // raised or recessed shape: its cap, off the wall, is never crossed.)
    return f.faces.some((x) => !cut.includes(x) && !(decal && x.surface.kind === 'host-patch' && x.surface.offset !== 0));
}

/**
 * Does the cut (`samples`, points along it) keep clear of every feature
 * edge? Each edge's `(u, v)` box on the band, grown a little, holds no cut
 * sample. An edge whose box runs across the seam (its `u` spans more than
 * half a turn) is read as everywhere in `u`: conservative, it refuses more,
 * never less.
 * @internal
 */
export function cutClearOfFeatures(
    mesh: HalfEdgeMesh, rails: RailPairValue, samples: readonly Vector3[], features: BandFeatures,
): boolean {
    const cut = samples.map((p) => projectToRailPair(rails, p));
    for (const e of features.edges) {
        const uv = sampleHalfEdgeUniform(e, FEATURE_SAMPLES, mesh).map((p) => projectToRailPair(rails, p));
        if (uv.length === 0) return false;
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (const q of uv) { u0 = Math.min(u0, q.u); u1 = Math.max(u1, q.u); v0 = Math.min(v0, q.v); v1 = Math.max(v1, q.v); }
        const wraps = u1 - u0 > 0.5;
        const m = BAND_FEATURE_UV_MARGIN;
        const inBox = (q: { u: number; v: number }) => q.v >= v0 - m && q.v <= v1 + m && (wraps || (q.u >= u0 - m && q.u <= u1 + m));
        if (cut.some(inBox)) return false;
    }
    return true;
}

/**
 * After the division, every feature lying in `other` (the new piece) is
 * hosted on it: an edge on one of its loops, a face beside such an edge, or
 * a wire inside it. The rest stay on `face`, which kept its id.
 * @internal
 */
export function rehostBandFeatures(mesh: HalfEdgeMesh, face: Face, other: Face, features: BandFeatures): void {
    const inOther = (e: HalfEdge): boolean => {
        if (e.face === other || e.twin?.face === other) return true;
        if (e.face === face || e.twin?.face === face) return false;
        return pointInFaceTrimmedTriState(mesh, e.vertex.position, other) === 'inside';
    };
    for (const e of features.edges) {
        if (!inOther(e)) continue;
        // A new record naming the other host (`EdgeCurveCopy.ts`).
        const next = new Map<unknown, SurfaceTrim>();
        for (const h of [e, e.twin]) {
            if (h?.curve.type !== 'surface-trim') continue;
            let trim = next.get(h.curve);
            if (!trim) {
                trim = { ...h.curve, hostFaceId: other.id };
                next.set(h.curve, trim);
                bindSurfaceTrimHost(trim, other);
            }
            h.curve = trim;
        }
    }
    for (const f of features.faces) {
        if (f.surface.kind !== 'host-patch') continue;
        const loop = f.outerLoop ? mesh.getFaceHalfEdges(f, 'outer') : [];
        if (loop.some((e) => e.twin?.face === other)) f.surface = { ...f.surface, hostFaceId: other.id };
    }
}

/**
 * After a cut through a feature divided the band into `pieces` (stretches
 * ending on the feature's rim, `BandFeatureCut.ts`), every feature face
 * still hosted on `face` is hosted on the piece its rim lies on, and each
 * half-edge of its loop names that host (rule 18). A cut that leaves a
 * feature's face beside no piece (a disc inside another) changes nothing.
 * @internal
 */
export function rehostOntoPieces(mesh: HalfEdgeMesh, face: Face, pieces: readonly Face[]): void {
    // The band's pieces: a decal imprinted on the band is a piece too, but hosts nothing.
    const bands = pieces.filter((p) => p.surface.kind !== 'host-patch');
    if (!bands.some((p) => p !== face)) return;
    for (const f of bandFeatures(mesh, face).faces) {
        if (f.surface.kind !== 'host-patch') continue;
        const loop = f.outerLoop ? mesh.getFaceHalfEdges(f, 'outer') : [];
        const host = loop.map((e) => e.twin?.face).find((x): x is Face => !!x && bands.includes(x));
        if (!host || host === face) continue;
        f.surface = { ...f.surface, hostFaceId: host.id };
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            if (h.curve.type !== 'surface-trim' || h.curve.hostFaceId === host.id) continue;
            // A half-edge's curve may be its twin's too: the twin keeps its own host.
            h.curve = { ...h.curve, hostFaceId: host.id };
            bindSurfaceTrimHost(h.curve, host);
        }
    }
}

/**
 * After a Boolean's selection: a feature face the result keeps, hosted on
 * a piece of its band the selection drops, or with edges naming such a
 * piece (the cut across the feature, made on the piece the cutter then
 * took away), is hosted on the kept piece of the same band, and each
 * half-edge of its loops names that host. `pieceOf` maps a piece to the
 * face it was cut from (ADR-108 K7).
 * @internal
 */
export function rehostOffDroppedPieces(mesh: HalfEdgeMesh, kept: ReadonlySet<Face>, pieceOf: ReadonlyMap<string, string> | undefined): void {
    const origin = (id: string): string => pieceOf?.get(id) ?? id;
    const dropped = (id: string): boolean => { const g = mesh.faces.get(id); return !g || !kept.has(g); };
    for (const f of kept) {
        if (f.surface.kind !== 'host-patch') continue;
        const band = origin(f.surface.hostFaceId);
        const loops = mesh.getFaceHalfEdges(f, 'all');
        const own = mesh.faces.get(f.surface.hostFaceId);
        const host = own && kept.has(own) ? own
            : loops.map((h) => h.twin?.face).find((g): g is Face => !!g && kept.has(g) && g.surface.kind !== 'host-patch' && origin(g.id) === band);
        if (!host) continue;
        if (host !== own) f.surface = { ...f.surface, hostFaceId: host.id };
        const next = new Map<unknown, SurfaceTrim>();
        for (const h of loops.flatMap((e) => [e, e.twin])) {
            if (h?.curve.type !== 'surface-trim' || h.curve.hostFaceId === host.id || !dropped(h.curve.hostFaceId) || origin(h.curve.hostFaceId) !== band) continue;
            let trim = next.get(h.curve);
            if (!trim) {
                trim = { ...h.curve, hostFaceId: host.id };
                next.set(h.curve, trim);
                bindSurfaceTrimHost(trim, host);
            }
            h.curve = trim;
        }
    }
}

/**
 * The features of `f` a cut meets: those whose rim's `(u, v)` box on the
 * band (`cutClearOfFeatures`) holds one of the points where the cut's
 * `stretches` end on a hole (a rim). A band read without rails: all of them.
 * @internal
 */
export function featuresMet(
    mesh: HalfEdgeMesh, rails: RailPairValue | null, stretches: ReadonlyArray<{ ends: readonly string[]; curve: { start: Vector3; end: Vector3 } }>, f: BandFeatures,
): BandFeatures {
    const ends = stretches.flatMap((x) => [...(x.ends[0] === 'hole' ? [x.curve.start] : []), ...(x.ends[1] === 'hole' ? [x.curve.end] : [])]);
    if (!rails) return f;
    return { edges: f.edges, faces: f.faces.filter((x) => !cutClearOfFeatures(mesh, rails, ends, { edges: mesh.getFaceHalfEdges(x, 'outer'), faces: [] })) };
}
