/**
 * The kernel's unfold read side: a face developed, or a set of faces
 * unfolded into nets, as plain data a headless caller can cut from
 * (`KernelQuery.develop` / `KernelQuery.unfold`).
 *
 * The geometry is the flattener's (`FlatPattern`): planar faces laid flat,
 * developable faces through the kernel's isometric development, and the
 * ADR-098 routes for faces that cannot lie flat, each piece with its
 * measured strain. What this module adds is **provenance**. Every edge of
 * every piece is reported with the half-edge it came from, whether it is a
 * fold (the island is hinged on it, straight or curved), a touch (a
 * curved seam whose two pieces are laid touching at its midpoint) or a
 * cut, the faces across it, and for a fold its signed dihedral angle, so
 * a pattern can be labeled, seamed and scored without reading the model
 * again.
 *
 * Coordinates are model units on the page, `y` up. Nothing here changes
 * the mesh.
 * @internal
 */
import { say } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import { edgeGlueGap } from '../half-edge/GluedSeam';
import { Vector2 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { facesAroundEdge } from '../half-edge/RadialRingCore';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { foldDegreesAt } from './FoldDihedral';
import { withPartBudgets } from './PatternBudget';
import { readPageCurve, type DenseCache, type PageCurveReading } from './PageCurves';
import { thickenPattern, type FoldDeduction, type PatternMaterial } from './ThickPattern';
import type { TightFold } from '../folding/TightFolds';
import { RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import {
    patternDeviation, flatPieceOfFace, halfOfFaceOnEdge, unwrapNet, type FlatPiece, type HingeKind, type NetOptions,
} from './FlatPattern';
import { hypot2 } from '../math/hypot';
import type { Writable } from '../math/Writable';

/** A piece while it is laid out: its edges are filled in after it is made. */
type BuiltPiece = Omit<Writable<PatternPiece>, 'edges'> & { edges: Writable<PatternEdge>[] };

/**
 * A point or vector in a plane as plain numbers: on a flat pattern or a
 * page (millimeters), or in plan (east, north).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Point2 = readonly [number, number];

/**
 * How a piece was flattened. `planar` and `developed` are exact
 * isometries; `strips` (ADR-098 rigid route), `stretch` (ARAP) and `gore`
 * are approximate, with their strain stated.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PatternMethod = 'planar' | 'developed' | 'strips' | 'stretch' | 'gore';

/**
 * One boundary edge of a piece on the page.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PatternEdge {
    /** The half-edge of the piece's face this is (its loop's own half). */
    readonly halfEdgeId: string;
    /** The faces on the other side of the edge (none on an open boundary). */
    readonly mateFaceIds: readonly string[];
    /**
     * `fold`: the island is hinged on this edge (straight or curved), and
     * its mate is in the same island. `touch`: the mate is in the island,
     * laid touching this piece at the edge's midpoint (curved runs that
     * cannot fold, such as a cylinder's rail and its cap): a seam to join.
     * `cut`: the island's boundary here.
     */
    readonly role: 'fold' | 'touch' | 'cut';
    /** The edge on the page, from its start to its end along the face's loop. */
    readonly path: readonly Point2[];
    /**
     * For a fold: the dihedral angle in degrees of the mate relative to
     * this face about the edge (ADR-123's reading: positive is a mountain
     * seen from the faces' front, negative a valley, 0 flat).
     */
    readonly foldDegrees?: number;
    /**
     * The edge's curve on the page (set on the edges of exact pieces):
     * a line, arc, ellipse or Bézier that is the edge's own curve, or a
     * cubic Bézier spline fitted to it, with how far it may be from the
     * edge. `path` is the same edge as chords within the part's chord
     * budget.
     */
    readonly curve?: PageCurveReading;
}

/**
 * One face (or one gore of a face) on the page.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PatternPiece {
    /** The face the piece is laid from. */
    readonly faceId: string;
    /** How the piece was laid flat. */
    readonly method: PatternMethod;
    /** `true` for an isometry: every length on the page is the length on the face. */
    readonly exact: boolean;
    /** Largest relative edge-length strain measured on the piece (0 when exact). */
    readonly strain: number;
    /** `false` when an approximate piece could not meet the tolerance asked. */
    readonly withinTolerance: boolean;
    /** `loops[0]` is the outer boundary; the rest are holes. */
    readonly loops: readonly Point2[][];
    /** Score lines inside the piece: the folds between the strips of a split face. */
    readonly scores: readonly [Point2, Point2][];
    /** Rulings of a developed piece, as guides. */
    readonly rulings: readonly [Point2, Point2][];
    /** The face's boundary edges. A self-closed edge whose vertex has no place on the page is left out. */
    readonly edges: readonly PatternEdge[];
    /** Set on a gore: which of how many. */
    readonly gore?: {
        /** Which gore this is, from 0. */
        readonly index: number;
        /** How many gores the face was cut into. */
        readonly goreCount: number;
    };
}

/**
 * Pieces hinged into one connected net.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PatternIsland {
    /** The island's pieces; the first is the one the island was laid from. */
    readonly pieces: readonly PatternPiece[];
}

/**
 * Why a face has no piece.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PatternRefusalCode = 'unknown-face' | 'not-developable' | 'not-exact' | 'failed';

/**
 * A face left off a pattern, and why.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PatternRefusal {
    /** The face left off. */
    readonly faceId: string;
    /** Why, as a code to branch on. */
    readonly code: PatternRefusalCode;
    /** Why, in a sentence. */
    readonly message: string;
}

/**
 * Options for {@link developFace} and {@link unfoldFaces}.
 * @internal
 */
export interface UnfoldOptions extends NetOptions {
    /**
     * Refuse a face that has no exact development (`not-exact`) instead of
     * flattening it approximately. Default `false`.
     */
    readonly exactOnly?: boolean;
    /**
     * Unfold for a plate (ADR-135 D4, reading 2): the faces are the plate's
     * mold lines on `material.side`, and each fold's bend deduction comes
     * off the pattern ({@link thickenPattern}). Absent, or of thickness 0,
     * the faces are unfolded as they are.
     */
    readonly material?: PatternMaterial;
    /**
     * Read each edge's curve on the page (`PatternEdge.curve`). Default
     * `true`. A curve with no exact plane form is fitted to a dense run of
     * the edge, which can cost several times the unfold itself; `false`
     * leaves every edge its chords only.
     */
    readonly curves?: boolean;
}

/**
 * A pattern: its islands, and the faces left off.
 * @internal
 */
export interface Pattern {
    /** The connected nets. */
    readonly islands: readonly PatternIsland[];
    /** The faces left off, each with why. */
    readonly refused: readonly PatternRefusal[];
    /**
     * Set when `features` were given to `unfold`: each countersink and
     * engraving at its place on the page, on the piece of its face
     * (`faceId`). A feature whose face has no flat piece is left out.
     */
    readonly features?: readonly (
        | {
            /** A cone round a hole, so a screw head sits flush. */
            readonly kind: 'countersink';
            /** The face whose piece it lies on. */
            readonly faceId: string;
            /** Cut into the side the faces look toward (`front`) or the other (`back`). */
            readonly side: 'front' | 'back';
            /** The center of its wide circle, on the page. */
            readonly center: Point2;
            /** The cone's included angle, in degrees. */
            readonly degrees: number;
            /** The wide circle's diameter. */
            readonly diameter: number;
        }
        | {
            /** A shallow pocket cut to a set depth, such as lettering. */
            readonly kind: 'engraving';
            /** The face whose piece it lies on. */
            readonly faceId: string;
            /** Cut into the side the faces look toward (`front`) or the other (`back`). */
            readonly side: 'front' | 'back';
            /** Its floor's outline, on the page. */
            readonly outline: readonly Point2[];
            /** How far below the face it is cut from. */
            readonly depth: number;
        }
    )[];
    /**
     * Set when a `material` was asked: the deduction taken at each fold
     * (`ok` true), or why none could be (`ok` false; the pattern is then the
     * faces as drawn).
     */
    readonly thickness?:
        | {
            /** True: the deductions were taken. */
            readonly ok: true;
            /** The deduction taken at each fold. */
            readonly deductions: readonly FoldDeduction[];
            /** With the material's `minFoldRadius`: each fold tighter than it allows (empty when none). */
            readonly tightFolds?: readonly TightFold[];
        }
        | {
            /** False: no deduction could be taken; `refused` says why. */
            readonly ok: false;
            /** Why no deduction could be taken. */
            readonly refused: {
                /** Why, as a code: a hem's mold line, or a curved fold. */
                readonly code: 'hem-mold-line' | 'curved-fold';
                /** The fold that could not be thickened. */
                readonly halfEdgeId: string;
                /** Why, in a sentence. */
                readonly message: string;
            };
        };
}

/**
 * {@link developFace}'s answer.
 * @internal
 */
export type DevelopResult =
    | {
        /** The face was laid flat. */
        readonly ok: true;
        /** The face's piece; the first of `pieces`. */
        readonly piece: PatternPiece;
        /** Every piece: more than one when the face was split into strips or gores. */
        readonly pieces: readonly PatternPiece[];
    }
    | {
        /** The face has no piece. */
        readonly ok: false;
        /** Why. */
        readonly refusal: PatternRefusal;
    };

const MESSAGES: Record<PatternRefusalCode, string> = {
    'unknown-face': sentencesAtLoad(say('unfold/unknown-face')),
    'not-developable': sentencesAtLoad(say('unfold/not-developable')),
    'not-exact': sentencesAtLoad(say('unfold/not-exact')),
    failed: sentencesAtLoad(say('unfold/failed')),
};

function refusal(faceId: string, code: PatternRefusalCode): PatternRefusal {
    return { faceId, code, message: MESSAGES[code] };
}

/**
 * Develop one face onto the page, on its own. A face split into gores
 * comes back as several pieces (`pieces`); `piece` is the first.
 * @internal
 */
export function developFace(mesh: HalfEdgeMesh, faceId: string, options: UnfoldOptions = {}): DevelopResult {
    const pattern = unfoldFaces(mesh, [faceId], { ...options, connect: false });
    if (pattern.refused.length > 0) return { ok: false, refusal: pattern.refused[0] };
    const pieces = pattern.islands.flatMap((i) => i.pieces);
    return { ok: true, piece: pieces[0], pieces };
}

/**
 * Unfold `faceIds` (every face when omitted) into nets: each face
 * flattened, adjacent ones hinged along shared edges (folds, straight or
 * curved, longest first; then curved seams that can only touch), a hinge
 * whose face would overlap its island cut instead, and the caller's
 * `seams` never hinged. With `connect: false` each face is its own island.
 * @internal
 */
export function unfoldFaces(
    mesh: HalfEdgeMesh,
    faceIds?: readonly string[],
    options: UnfoldOptions & { connect?: boolean } = {},
): Pattern {
    return withPartBudgets(mesh, () => unfoldFacesIn(mesh, faceIds, options));
}

function unfoldFacesIn(mesh: HalfEdgeMesh, faceIds: readonly string[] | undefined, options: UnfoldOptions & { connect?: boolean }): Pattern {
    const refused: PatternRefusal[] = [];
    const faces: Face[] = [];
    const seen = new Set<string>();
    for (const id of faceIds ?? [...mesh.faces.keys()]) {
        if (seen.has(id)) continue;
        seen.add(id);
        const face = mesh.faces.get(id);
        if (!face) { refused.push(refusal(id, 'unknown-face')); continue; }
        if (options.exactOnly) {
            const probe = flatPieceOfFace(mesh, face, options);
            if (typeof probe === 'string') { refused.push(refusal(id, probe)); continue; }
            if (!probe.exact) { refused.push(refusal(id, 'not-exact')); continue; }
        }
        faces.push(face);
    }
    const net = unwrapNet(mesh, faces, options.connect ?? true, options);
    // `unwrapNet` counts its refusals; name them.
    const placed = new Set<string>();
    for (const island of net.islands) {
        for (const p of island.pieces) placed.add(baseFaceId(p.faceId));
        for (const id of island.strips ?? []) placed.add(id);
    }
    for (const face of faces) {
        if (placed.has(face.id)) continue;
        const why = flatPieceOfFace(mesh, face, options);
        refused.push(refusal(face.id, typeof why === 'string' ? why : 'failed'));
    }

    const islands: PatternIsland[] = net.islands.map((island) => {
        // A folded curved sheet's pieces are read on its flat copy (ADR-123 O7 C4b), and named by its strips.
        const m = island.mesh ?? mesh;
        const toCopy = (id: string) => island.faceOf?.get(id) ?? id;
        const strip = new Map([...(island.faceOf ?? [])].map(([s, c]) => [c, s]));
        const fromCopy = (id: string) => strip.get(id) ?? id;
        const hinged = new Map<string, Hinged>();
        for (const h of island.hinges ?? []) {
            const half = m.halfEdges.get(h.edgeId);
            if (!half) continue;
            hinged.set(half.id, { to: h.to, kind: h.kind });
            // The mate's own half: the twin, or on a radial edge (ADR-110)
            // the mate's use of it.
            const to = m.faces.get(h.to);
            const own = to ? halfOfFaceOnEdge(to, half) : null;
            if (own) hinged.set(own.id, { to: h.from, kind: h.kind });
        }
        const faceIdsInIsland = new Set(island.pieces.map((p) => toCopy(baseFaceId(p.faceId))));
        const curves: CurveContext = {
            read: options.curves ?? true,
            flatten: (f) => { const p = flatPieceOfFace(m, f, options); return typeof p === 'string' ? null : p; },
            cache: new Map(),
        };
        const laid = island.pieces.map((p) => patternPiece(m, island.mesh ? { ...p, faceId: toCopy(p.faceId) } : p, hinged, faceIdsInIsland, curves));
        if (!island.mesh) foldClosingEdges(m, laid);
        return {
            pieces: laid.map((q) => {
                if (!island.mesh) return q;
                const degrees = island.curvedFoldDegrees?.[0];
                const edges = q.edges.map((e) => ({ ...e, mateFaceIds: e.mateFaceIds.map(fromCopy), ...(e.role === 'fold' && typeof degrees === 'number' ? { foldDegrees: degrees } : {}) }));
                return { ...q, faceId: fromCopy(q.faceId), edges };
            }),
        };
    });
    const pattern: Pattern = { islands, refused };
    const material = options.material;
    if (!material || !(material.thickness > 0)) return pattern;
    const thick = thickenPattern(pattern, material);
    if (!thick.ok) {
        const { code, halfEdgeId, message } = thick;
        return { ...pattern, thickness: { ok: false, refused: { code, halfEdgeId, message } } };
    }
    return { ...thick.pattern, thickness: { ok: true, deductions: thick.folds, ...(thick.tightFolds ? { tightFolds: thick.tightFolds } : {}) } };
}

/** A gore's piece id (`face#goreN`) names its face. */
function baseFaceId(id: string): string {
    const i = id.indexOf('#gore');
    return i < 0 ? id : id.slice(0, i);
}

function methodOf(p: FlatPiece): PatternMethod {
    if (p.gore) return 'gore';
    if (p.kind === 'planar') return 'planar';
    if (p.exact) return 'developed';
    if (p.strainMap) return 'stretch';
    return 'strips';
}

const pt = (v: Vector2): Point2 => [v.x, v.y];

interface Hinged { to: string; kind: HingeKind }

/** What reading an edge's page curve needs: the face's piece read again, and the pieces read densely so far. */
interface CurveContext { read: boolean; flatten: (face: Face) => FlatPiece | null; cache: DenseCache }

function patternPiece(
    mesh: HalfEdgeMesh,
    piece: FlatPiece,
    hinged: ReadonlyMap<string, Hinged>,
    island: ReadonlySet<string>,
    curves: CurveContext,
): BuiltPiece {
    const faceId = baseFaceId(piece.faceId);
    const face = mesh.faces.get(faceId);
    const out: BuiltPiece = {
        faceId,
        method: methodOf(piece),
        exact: piece.exact,
        strain: piece.exact ? 0 : piece.strain?.relative ?? 0,
        withinTolerance: piece.withinTolerance ?? true,
        loops: piece.loops.map((ring) => ring.map(pt)),
        scores: (piece.folds ?? []).map(([a, b]) => [pt(a), pt(b)]),
        rulings: piece.rulings.map(([a, b]) => [pt(a), pt(b)]),
        edges: [],
    };
    if (piece.gore) { out.gore = { ...piece.gore }; return out; }
    if (!face) return out;
    out.edges = pieceEdges(mesh, face, piece, hinged, island);
    if (piece.exact && curves.read) {
        for (const e of out.edges) {
            const h = mesh.halfEdges.get(e.halfEdgeId);
            const reading = h ? readPageCurve(mesh, face, h, e.path, piece.anchors, piece.kind === 'planar', curves.flatten, curves.cache) : null;
            if (reading) e.curve = reading;
        }
    }
    return out;
}

/**
 * An island is hinged along a tree, so an edge that closes a loop of
 * hinges (round an interior vertex of a scored sheet, say) is not a hinge.
 * When both its sides lie on the same line on the page, the paper is
 * not parted there: it is a fold of the island, not a cut. Each such pair
 * of halves becomes `fold`, with its angle.
 */
function foldClosingEdges(mesh: HalfEdgeMesh, pieces: BuiltPiece[]): void {
    const byHalf = new Map<string, Writable<PatternEdge>>();
    let scale = 0;
    for (const p of pieces) {
        for (const e of p.edges) byHalf.set(e.halfEdgeId, e);
        for (const ring of p.loops) for (const [x, y] of ring) scale = Math.max(scale, Math.abs(x), Math.abs(y));
    }
    const eps = Math.max(scale, TOLERANCES.zeroVectorLength) * RESIDUAL_REL * 16;
    const near = (a: Point2, b: Point2) => hypot2(a[0] - b[0], a[1] - b[1]) <= eps;
    for (const p of pieces) {
        for (const e of p.edges) {
            if (e.role !== 'cut' || e.mateFaceIds.length !== 1) continue;
            const h = mesh.halfEdges.get(e.halfEdgeId);
            const mateFace = mesh.faces.get(e.mateFaceIds[0]);
            const twin = h?.twin;
            if (!h || !mateFace || !twin || twin.face !== mateFace || edgeGlueGap(h) !== undefined) continue; // a glued seam stays cut (ADR-308)
            const other = byHalf.get(twin.id);
            if (!other || other.role !== 'cut' || other.path.length !== e.path.length) continue;
            const n = e.path.length;
            if (!e.path.every((q, i) => near(q, other.path[n - 1 - i]))) continue;
            for (const [edge, half, mate] of [[e, h, mateFace], [other, twin, h.face]] as const) {
                if (!mate) continue;
                edge.role = 'fold';
                const deg = foldDegreesAt(mesh, half, mate, patternDeviation(mesh, mate));
                if (deg !== null) edge.foldDegrees = deg;
            }
        }
    }
}

/**
 * Every boundary edge of `face` as it lies on `piece`: the run of the
 * piece's loop between the edge's two corners. The loop is walked forward
 * (the face's own loop order) unless that run is the wrong length for the
 * edge or passes another corner, which a reflected or reversed
 * development would give.
 */
function pieceEdges(
    mesh: HalfEdgeMesh,
    face: Face,
    piece: FlatPiece,
    hinged: ReadonlyMap<string, Hinged>,
    island: ReadonlySet<string>,
): Writable<PatternEdge>[] {
    const out: Writable<PatternEdge>[] = [];
    let scale = 0;
    for (const ring of piece.loops) for (const p of ring) scale = Math.max(scale, Math.abs(p.x), Math.abs(p.y));
    const eps = Math.max(scale, TOLERANCES.zeroVectorLength) * RESIDUAL_REL * 16;
    const cornerIds = new Set(piece.anchors.keys());

    for (const start of [face.outerLoop, ...(face.innerLoops ?? [])]) {
        if (!start) continue;
        let h: HalfEdge = start;
        let steps = 0;
        do {
            const path = edgePath(mesh, h, piece, cornerIds, eps);
            if (path) {
                const mates = matesOf(face, h);
                const hinge = hinged.get(h.id);
                const role = hinge && island.has(hinge.to) ? hinge.kind : 'cut';
                const edge: Writable<PatternEdge> = { halfEdgeId: h.id, mateFaceIds: mates, role, path };
                if (role === 'fold') {
                    const deg = foldDegreesAt(mesh, h, mesh.faces.get(hinge!.to)!, patternDeviation(mesh, face));
                    if (deg !== null) edge.foldDegrees = deg;
                }
                out.push(edge);
            }
            if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) break;
            h = h.next;
        } while (h !== start);
    }
    return out;
}

/**
 * The faces across `h`: every face around the edge but `face` itself,
 * except that a closed band's seam (both halves on `face`) names `face`.
 */
function matesOf(face: Face, h: HalfEdge): string[] {
    const around = facesAroundEdge(h);
    const others = around.filter((f) => f !== face).map((f) => f.id);
    if (h.twin?.face === face) others.unshift(face.id);
    return others;
}

/** Length of an edge on the face, at the flattener's own sampling. */
function edgeLength3(mesh: HalfEdgeMesh, h: HalfEdge): number {
    if (!h.curve || h.curve.type === 'line') return (h.twin?.vertex.position ?? h.vertex.position).distanceTo(h.vertex.position);
    const s = tessellateHalfEdge(h, patternDeviation(mesh, h.face ?? undefined), mesh);
    let l = 0;
    for (let i = 1; i < s.length; i++) l += s[i - 1].distanceTo(s[i]);
    return l;
}

function edgePath(
    mesh: HalfEdgeMesh,
    h: HalfEdge,
    piece: FlatPiece,
    corners: ReadonlySet<string>,
    eps: number,
): Point2[] | null {
    const recorded = piece.edgePaths?.get(h.id);
    if (recorded && recorded.length >= 2) return recorded.map(pt);
    const uId = h.twin?.vertex.id ?? h.prev?.vertex.id;
    const vId = h.vertex.id;
    if (!uId) return null;
    const a = piece.anchors.get(uId);
    const b = piece.anchors.get(vId);
    if (!a || !b) return null;
    const straight = !h.curve || h.curve.type === 'line';
    if (straight && uId !== vId) return [pt(a), pt(b)];
    const want = edgeLength3(mesh, h);
    const others = [...corners].filter((id) => id !== uId && id !== vId).map((id) => piece.anchors.get(id)!);
    let best: { path: Vector2[]; err: number } | null = null;
    for (const ring of piece.loops) {
        const iu = nearest(ring, a, eps);
        const iv = nearest(ring, b, eps);
        if (iu < 0 || iv < 0) continue;
        for (const dir of [1, -1] as const) {
            const path = walk(ring, iu, iv, dir, uId === vId);
            if (path.length < 2) continue;
            if (path.slice(1, -1).some((p) => others.some((o) => o.distanceTo(p) <= eps))) continue;
            let len = 0;
            for (let i = 1; i < path.length; i++) len += path[i - 1].distanceTo(path[i]);
            const err = Math.abs(len - want) / Math.max(want, eps);
            if (!best || err < best.err) best = { path, err };
        }
    }
    return best ? best.path.map(pt) : null;
}

function nearest(ring: readonly Vector2[], p: Vector2, eps: number): number {
    let best = -1, d = Infinity;
    for (let i = 0; i < ring.length; i++) {
        const di = ring[i].distanceTo(p);
        if (di < d) { d = di; best = i; }
    }
    return d <= eps ? best : -1;
}

function walk(ring: readonly Vector2[], from: number, to: number, dir: 1 | -1, full: boolean): Vector2[] {
    const n = ring.length;
    const out = [ring[from]];
    let i = from;
    for (let k = 0; k < n; k++) {
        i = (i + dir + n) % n;
        out.push(ring[i]);
        if (i === to && (!full || k > 0)) return out;
    }
    return [];
}

