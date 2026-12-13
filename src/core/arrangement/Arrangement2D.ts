/**
 * Arrangement2D — the ADR-080 Phase 0 spike: a standalone 2D planar
 * arrangement of line segments with its own minimal DCEL.
 *
 * Faces are DERIVED, not detected: `cells()` extracts the bounded 2-cells
 * of the current segment graph (with containment tree — a bounded cell
 * strictly inside another contributes a hole contour to the outer cell),
 * so face-hood is a function of the segment SET, never the insertion
 * sequence (order-invariance is structural).
 *
 * Tolerance discipline (ADR-080 D2):
 * - Approximation is confined to INPUT WELDING at insertion time:
 *   endpoints and computed crossing points snap to existing vertices
 *   (and vertices snap onto passing segments) within a SCALE-RELATIVE
 *   tolerance: `WELD_REL × bboxDiagonal` of the arrangement (including
 *   the incoming segment). WELD_REL = 1e-9: comfortably above the
 *   ~1e-15 relative float noise of intersection arithmetic (so exact
 *   re-draws and crossings on shared lines weld deterministically) and
 *   comfortably below any authorable feature size (a 1 km site keeps
 *   micrometer fidelity). This answers ADR-080 open question 1 in the
 *   small: the workable form is RELATIVE TO THE ARRANGEMENT'S OWN
 *   EXTENT, not a global model bbox — each plane's sketch is its own
 *   tolerance domain, so a detail plane and a site plane coexist.
 * - After welding, every topological decision (turn direction, cycle
 *   orientation, containment parity) goes through the exact-sign
 *   predicates in `predicates.ts`. No float epsilon decides topology.
 *
 * Zero imports from the half-edge kernel — the spike is standalone.
 */
import { orient2d, signedAreaSign, signedArea2, type Pt } from './predicates';
import { intersectLines, pointLineDistSq, pointSegDistSq, strictlyBetween, withinClosed } from './SegmentMeasure';
import { LINEAR_REL, WELD_REL, relativeCoincidenceTolerance } from '../math/ScaleRelativeTolerance';
import {
    canonicalClosed,
    curveBBox,
    curvePoint,
    dartTangent,
    interiorSamples,
    intersectGeoms,
    isClosedCurve,
    projectToCurve,
    rayCrossingsX,
    segmentArea2,
    subCurve,
    type Curve2D,
    type Geom,
} from './Curve2D';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import type { GridBox } from './IdGrid';
import { ArrangementIndex, curvedFragmentBox, spanBox } from './ArrangementIndex';

// Re-export the canonical constant so existing importers of
// `WELD_REL` from this module keep resolving after the deriver moved to
// `../math/ScaleRelativeTolerance` (ADR-083 D2 unification).
export { WELD_REL } from '../math/ScaleRelativeTolerance';

/** @internal */
export type SegmentId = number;

interface AVertex {
    readonly id: number;
    readonly x: number;
    readonly y: number;
}

interface Fragment {
    readonly id: number;
    /** Vertex ids, unordered pair (a < b not guaranteed). */
    a: number;
    b: number;
    /** Source segments whose support covers this fragment. */
    readonly owners: Set<SegmentId>;
    /**
     * ADR-108 K6: the fragment's curve, parameter `t = 0` at `a` and `t = 1`
     * at `b`; absent for a straight fragment. A closed curve (a circle) has
     * `a === b`.
     */
    readonly curve?: Curve2D;
}

/**
 * A bounded 2-cell of the arrangement.
 *
 * @internal
 */
export interface Cell {
    /**
     * Deterministic content-derived id: identical geometry ⇒ identical id
     * across rebuilds and insertion orders, and DISTINCT geometry ⇒
     * distinct id within one structure (canonical boundary-edge-multiset
     * signature — id-keyed maps in `cellDiff` and the D4 sync rely on
     * per-structure uniqueness). (Survival identity across MUTATIONS is
     * `cellDiff`'s job, not the id's.)
     */
    id: string;
    /** Outer boundary cycle, CCW (may traverse attached slits out-and-back). */
    outer: Pt[];
    /** Hole contours strictly inside this cell (CW cycles or zero-area wire trees). */
    holes: Pt[][];
    /** Net enclosed area: outer minus holes. Float — reporting only. */
    area: number;
    /**
     * ADR-108 K6 — present when the cell has a curved boundary: the oriented
     * pieces of its outer cycle and of each hole, read by the point-in-cell
     * and interior-point tests on the curves themselves. `outer` / `holes`
     * are then dense samples of the same boundary (one sampling per
     * fragment, so a wire tree's out-and-back still has exactly zero area).
     */
    pieces?: { outer: CellPiece[]; holes: CellPiece[][] };
}

/**
 * One oriented piece of a curved cell's boundary: a dart, its two vertex
 * coordinates and its fragment's curve (`null` = straight).
 * @internal
 */
export interface CellPiece {
    readonly from: Pt;
    readonly to: Pt;
    readonly curve: Curve2D | null;
    /** The dart walks the curve `t: 0 → 1`. */
    readonly forward: boolean;
}

/** @internal */
export interface CellDiff {
    created: Cell[];
    killed: Cell[];
    /** Surviving region identity: before↔after matched by mutual interior-point containment. */
    survived: Array<{ before: Cell; after: Cell; changed: boolean }>;
}

/**
 * One directed traversal of a fragment (ADR-080 Phase 1). The pair
 * (`frag`, `forward`) identifies the dart uniquely; `forward = true`
 * runs the fragment's `a → b` direction.
 * @internal
 */
export interface DartRec {
    readonly frag: number;
    readonly forward: boolean;
    /** Source vertex id. */
    readonly from: number;
    /** Destination vertex id. */
    readonly to: number;
}

/**
 * A cell together with the dart cycles that bound it.
 *
 * @internal
 */
export interface CellRec {
    readonly cell: Cell;
    /** Index into {@link ArrangementStructure.cycles} for the outer (CCW) cycle. */
    readonly outerCycle: number;
    /** Cycle indices parallel to `cell.holes` (CW hole contours + zero-area wire trees). */
    readonly holeCycles: number[];
}

/**
 * The full derived structure of the arrangement (ADR-080 Phase 1 —
 * consumed by the D4 sync in `ArrangementFaceSync.ts`):
 *
 * - `cycles` is a PARTITION of all darts into `.next`-closed cycles.
 *   Consecutive darts within a cycle are the DCEL `next` relation
 *   (interior kept to the left); the last dart's next is the first.
 *   This is the plane's canonical threading — the sync mirrors it
 *   onto the half-edge mesh's `next`/`prev` chains verbatim, so the
 *   mesh's face-loop structure on the plane is arrangement-derived
 *   by construction rather than re-detected.
 * - `cells` maps each bounded 2-cell to its bounding cycles. Cycles
 *   not referenced by any cell are contours of the unbounded face
 *   (silhouettes, free wire trees outside every cell).
 * @internal
 */
export interface ArrangementStructure {
    readonly cycles: DartRec[][];
    readonly cells: CellRec[];
}

/**
 * Fragment view for external consumers (the D4 sync).
 *
 * @internal
 */
export interface FragmentRec {
    readonly id: number;
    /** Vertex ids (orientation: `a → b` is the `forward` dart direction). */
    readonly a: number;
    readonly b: number;
    /** Number of source segments whose support covers this fragment. */
    readonly ownerCount: number;
    /** ADR-108 K6: the fragment's curve (`t = 0` at `a`); absent when straight. */
    readonly curve?: Curve2D;
}

/**
 * One span of an inserted curve, in the curve's own order (ADR-108 K6):
 * the fragment and whether the curve walks it `a → b`.
 * @internal
 */
export interface ChainSpan {
    readonly frag: number;
    readonly forward: boolean;
}

/** @internal */
export class Arrangement2D {
    private readonly vertices = new Map<number, AVertex>();
    private readonly fragments = new Map<number, Fragment>();
    /** vertexId → incident fragment ids. */
    private readonly incidence = new Map<number, Set<number>>();
    private readonly segments = new Map<SegmentId, { a: Pt; b: Pt; curve?: Curve2D }>();
    /** ADR-108 K6: live curved fragments (0 ⇒ every line-only code path, byte for byte). */
    private curvedCount = 0;
    /** ADR-108 K6: fragment id → the pieces it was split into (lineage, this arrangement's life). */
    private readonly splitInto = new Map<number, number[]>();
    /** ADR-108 K6: inserted curve → its spans in curve order. */
    private readonly curveChains = new Map<SegmentId, ChainSpan[]>();
    /** ADR-108 K6: set when K1 refused a pair; the arrangement is then not trustworthy. */
    private curveFailure: string | null = null;

    private nextVertexId = 1;
    private nextFragmentId = 1;
    private nextSegmentId = 1;

    // Running bbox over everything ever inserted — the welding scale.
    private minX = Infinity;
    private minY = Infinity;
    private maxX = -Infinity;
    private maxY = -Infinity;

    private structureCache: ArrangementStructure | null = null;

    /** Plan 080 A3 (`ArrangementIndex.ts`); `null` with `{ index: false }`, for the equivalence test. */
    private readonly index: ArrangementIndex | null;

    constructor(opts: { index?: boolean } = {}) {
        this.index = (opts.index ?? true) ? new ArrangementIndex() : null;
    }

    /** The live fragments `seg` owns, in id order (the full scan's order). */
    private ownedBy(seg: SegmentId): Fragment[] {
        const ids = this.index?.ownedIds(seg) ?? [...this.fragments.keys()];
        return ids.map((id) => this.fragments.get(id)).filter((f): f is Fragment => !!f && f.owners.has(seg));
    }

    // ------------------------------------------------------------------
    // Public API
    // ------------------------------------------------------------------

    /** Current welding tolerance (scale-relative). */
    weldTolerance(): number {
        if (this.minX > this.maxX) return 0;
        const dx = this.maxX - this.minX;
        const dy = this.maxY - this.minY;
        // Incremental running bbox stays here (perf-sensitive per-insert
        // path); the constant + formula live in ScaleRelativeTolerance.
        return relativeCoincidenceTolerance(Math.hypot(dx, dy), Math.max(-this.minX, this.maxX, -this.minY, this.maxY)); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
    }

    /**
     * Would inserting `a → b` leave a near-coincidence this arrangement
     * does not weld? True when an existing vertex lies within `band` of
     * the segment's interior, or an endpoint within `band` of an existing
     * fragment's interior, but farther than the weld tolerance the
     * insertion would use. Near either end of the other piece (within
     * `band`) does not count: the 3D cutter does not split there either.
     *
     * The arrangement welds at `WELD_REL × extent`; the kernel's cutter
     * welds at a user-facing band (`activeWeldTolerance`, 1e-4 or 1e-6).
     * Between the two, the routes disagree: the kernel splits the edge
     * at the vertex, the arrangement keeps a separate fragment lying a
     * hair off it (a line drawn along a rim the compositor left in
     * float32). The draw routes decline such a segment to the kernel.
     */
    hasUnweldedNearCoincidence(a: Pt, b: Pt, band: number): boolean {
        const minX = Math.min(this.minX, a.x, b.x);
        const minY = Math.min(this.minY, a.y, b.y);
        const maxX = Math.max(this.maxX, a.x, b.x);
        const maxY = Math.max(this.maxY, a.y, b.y);
        const tol = relativeCoincidenceTolerance(Math.hypot(maxX - minX, maxY - minY), Math.max(-minX, maxX, -minY, maxY)); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
        if (band <= tol) return false;
        const tol2 = tol * tol;
        const band2 = band * band;
        const dist2 = (p: Pt, q: Pt) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
        const nearOnly = (d2: number) => d2 > tol2 && d2 <= band2;
        this.refreshGrids();
        for (const v of this.verticesNear(expandBox(spanBox(a, b), band))) {
            if (dist2(v, a) <= band2 || dist2(v, b) <= band2) continue;
            if (nearOnly(pointSegDistSq(v, a, b))) return true;
        }
        for (const f of this.fragmentsNear(expandBox(spanBox(a, b), band))) {
            const p = this.vertices.get(f.a);
            const q = this.vertices.get(f.b);
            if (!p || !q) continue;
            for (const e of [a, b]) {
                if (dist2(e, p) <= band2 || dist2(e, q) <= band2) continue;
                if (nearOnly(pointSegDistSq(e, p, q))) return true;
            }
        }
        return false;
    }

    get fragmentCount(): number {
        return this.fragments.size;
    }

    get vertexCount(): number {
        return this.vertices.size;
    }

    /**
     * Insert a segment. The new segment is split at crossings with existing
     * fragments AND splits them (mutual splitting); endpoints and crossings
     * weld to existing vertices within the scale-relative tolerance;
     * existing vertices lying on the segment become chain vertices;
     * collinear overlaps share fragments (owner sets) instead of
     * duplicating. Returns the segment's id for later `removeSegment`.
     */
    insertSegment(a: Pt, b: Pt): SegmentId {
        const id = this.nextSegmentId++;
        this.segments.set(id, { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
        this.growBBox(a);
        this.growBBox(b);
        const tol = this.weldTolerance();
        this.refreshGrids();

        const va = this.weldPoint(a, tol);
        const vb = this.weldPoint(b, tol);
        if (va.id === vb.id) return id; // degenerate after welding

        const A: Pt = va;
        const B: Pt = vb;

        // --- Phase 1: gather chain vertices along A→B and split points on
        // existing fragments. Chain = existing vertices on the segment +
        // freshly-welded crossing vertices.
        const chain = new Map<number, AVertex>(); // by vertex id
        chain.set(va.id, va);
        chain.set(vb.id, vb);

        // Existing vertices lying on the open segment (welding decision —
        // distance to segment within tol). This subsumes T-junctions where
        // a fragment ENDPOINT touches the new segment's interior.
        const near = expandBox(spanBox(A, B), tol);
        for (const v of this.verticesNear(near)) {
            if (v.id === va.id || v.id === vb.id) continue;
            if (pointSegDistSq(v, A, B) <= tol * tol) chain.set(v.id, v);
        }

        // Crossings with existing fragments. Iterate over a snapshot: we
        // split fragments as we discover interior hits. (A fragment off
        // the segment's box widened by the weld tolerance can neither
        // cross it nor run along it, so the grid's candidates are enough.)
        const snapshot = this.fragmentsNear(near);
        for (const f of snapshot) {
            if (!this.fragments.has(f.id)) continue; // already replaced by a split
            if (f.curve) {
                // ADR-108 K6: a line across a curved fragment — K1 crossings.
                for (const vx of this.crossCurvedFragment(f, { a: A, b: B, curve: null }, tol)) {
                    if (vx.v.id !== va.id && vx.v.id !== vb.id) chain.set(vx.v.id, vx.v);
                }
                continue;
            }
            this.crossWithFragment(f, va, vb, tol, chain);
        }

        // --- Phase 2: order the chain along A→B by dominant-axis coordinate
        // (exact comparisons on welded coordinates).
        const pts = [...chain.values()];
        const byX = Math.abs(B.x - A.x) >= Math.abs(B.y - A.y);
        const dir = byX ? Math.sign(B.x - A.x) : Math.sign(B.y - A.y);
        pts.sort((p, q) => {
            const kp = byX ? p.x : p.y;
            const kq = byX ? q.x : q.y;
            if (kp !== kq) return (kp - kq) * dir;
            // Collinear ties along the perpendicular axis (possible only for
            // welded near-coincident chain points): stable secondary key.
            return (byX ? p.y - q.y : p.x - q.x) * dir;
        });

        // --- Phase 3: materialize fragments span-by-span; collinear spans
        // already covered by an existing fragment gain an owner instead.
        for (let i = 0; i + 1 < pts.length; i++) {
            const u = pts[i];
            const v = pts[i + 1];
            if (u.id === v.id) continue;
            const existing = this.findFragmentBetween(u.id, v.id);
            if (existing) {
                existing.owners.add(id);
                this.index?.noteOwner(id, existing.id);
            } else {
                this.createFragment(u.id, v.id, new Set([id]));
            }
        }

        this.structureCache = null;
        return id;
    }

    /**
     * ADR-108 K6 — insert a curve: a circular arc or a Bézier (any degree,
     * rational or not), in the arrangement's plane coordinates. The curved
     * sibling of {@link insertSegment}, with the same semantics: the curve is
     * split at every place it meets an existing fragment AND splits it
     * (crossings, tangential contacts and the ends of overlaps, all from
     * ADR-108 K1 `intersectCurves`); its ends and every meeting point weld to
     * existing vertices within the scale-relative tolerance; existing vertices
     * lying on it become chain vertices; a stretch that coincides with an
     * existing curved fragment (an arc over an arc of the same circle) gains
     * an owner instead of a duplicate. Two fragments between one pair of
     * vertices are allowed when their curves differ (a lens, a half-disc).
     *
     * A closed curve (a full circle) becomes a fragment from its start vertex
     * back to itself; a full circle is stored counter-clockwise.
     *
     * When K1 refuses a pair (its solver has not loaded, or no two
     * resolutions agree) the insertion carries on without that pair's
     * crossings and {@link failure} is set: the caller must discard the
     * arrangement. Returns the curve's id ({@link curveChain} gives its spans).
     *
     * `ends` (an open curve only) are the points its two ends weld at — the
     * vertices a tool drew it between, when the curve's own end points are a
     * rounding away from them.
     */
    insertCurve(curveIn: Curve2D, ends?: readonly [Pt, Pt]): SegmentId {
        const id = this.nextSegmentId++;
        const closed = isClosedCurve(curveIn);
        const curve = closed ? canonicalClosed(curveIn) : curveIn;
        const A = !closed && ends ? ends[0] : curvePoint(curve, 0);
        const B = closed ? A : ends ? ends[1] : curvePoint(curve, 1);
        this.segments.set(id, { a: A, b: B, curve });
        const bb = curveBBox(curve);
        this.growBBox({ x: bb.minX, y: bb.minY });
        this.growBBox({ x: bb.maxX, y: bb.maxY });
        const tol = this.weldTolerance();
        this.refreshGrids();

        const va = this.weldPoint(A, tol);
        const vb = closed ? va : this.weldPoint(B, tol);
        if (!closed && va.id === vb.id) {
            this.curveChains.set(id, []);
            return id; // degenerate after welding
        }

        // Chain vertices with their parameter on the curve: existing
        // vertices on its interior, then every meeting point.
        const chain: Array<{ v: AVertex; t: number }> = [];
        const seen = new Set<number>([va.id, vb.id]);
        const gBox = expandBox(curveBBox(curve), tol); // only what meets it can lie on it or cross it
        for (const v of this.verticesNear(gBox)) {
            if (seen.has(v.id)) continue;
            const pr = projectToCurve(curve, v);
            if (pr.dist <= tol && pr.t > 0 && pr.t < 1) {
                chain.push({ v, t: pr.t });
                seen.add(v.id);
            }
        }
        const g: Geom = { a: va, b: vb, curve };
        for (const f of this.fragmentsNear(gBox)) {
            if (!this.fragments.has(f.id)) continue; // replaced by a split this insertion
            if (!boxesOverlap(gBox, this.fragmentBox(f))) continue;
            for (const h of this.crossFragment(f, g, tol)) {
                if (seen.has(h.v.id)) continue;
                if (!(h.t > 0 && h.t < 1)) continue;
                chain.push(h);
                seen.add(h.v.id);
            }
        }
        chain.sort((p, q) => p.t - q.t || p.v.id - q.v.id);
        const ordered = [{ v: va, t: 0 }, ...chain, { v: vb, t: 1 }];

        const spans: ChainSpan[] = [];
        for (let i = 0; i + 1 < ordered.length; i++) {
            const u = ordered[i];
            const w = ordered[i + 1];
            if (u.v.id === w.v.id && !(closed && ordered.length === 2)) continue;
            const sub = subCurve(curve, u.t, w.t, u.v, w.v);
            const existing = this.findCurvedFragmentMatching(u.v.id, w.v.id, sub, tol);
            if (existing) {
                existing.f.owners.add(id);
                this.index?.noteOwner(id, existing.f.id);
                spans.push({ frag: existing.f.id, forward: existing.forward });
            } else {
                const f = this.createFragment(u.v.id, w.v.id, new Set([id]), sub);
                spans.push({ frag: f.id, forward: true });
            }
        }
        this.curveChains.set(id, spans);
        this.structureCache = null;
        return id;
    }

    /**
     * Remove a segment: every fragment whose support was covered by this
     * segment dies OUTRIGHT (an edge is one entity no
     * matter how many strokes drew it; erasing takes the whole edge with
     * it, including collinear-overlap sharers). Vertices stranded at
     * degree 0 are deleted. Split vertices left at degree 2 remain — they
     * do not affect the cell structure.
     */
    removeSegment(id: SegmentId): void {
        if (!this.segments.delete(id)) return;
        const dying = this.ownedBy(id);
        for (const f of dying) this.deleteFragment(f);
        this.index?.dropSegment(id);
        this.structureCache = null;
    }

    /**
     * Fragment-granular removal (ADR-080 Phase 1 — the erase gesture's
     * unit is the sub-edge between crossings, not the original drawn
     * stroke, so the D4 sync removes FRAGMENTS; `removeSegment` remains
     * the stroke-granular alternative used by the Phase 0 fuzz
     * reference). Batch semantics: every requested fragment is deleted
     * first, THEN surviving endpoint vertices left as degree-2 exactly-
     * collinear pass-throughs are healed (their two fragments merge,
     * owner sets union) — mirroring the kernel eraser's KVE collinear
     * heal so a split-then-erase round-trips to the original boundary.
     * Healing never changes the cell structure (a degree-2 collinear
     * vertex is invisible to the cycle geometry); it only normalizes
     * the fragment graph the mesh mirrors.
     *
     * Unknown ids are ignored. `segments` bookkeeping is intentionally
     * untouched: fragment-granular and stroke-granular removal are
     * alternative APIs — callers use one or the other, never both on
     * the same arrangement.
     *
     * `protectedVids` (ADR-080 Phase 2, third slice — boundary-heal
     * erases): vertices the collinear-pass-through heal must NOT touch.
     * The D4 sync passes its cluster-boundary (constraint) endpoints, so a
     * boundary T-split point stranded by an erase stays a live degree-2
     * junction of two constraint children HERE — the merge is mirrored on
     * the 3D mesh by reconcile's KVE instead, keeping the boundary change
     * paired with a validated kernel op rather than an arrangement-only
     * heal the mesh cannot see.
     * Interior pass-throughs are healed as before.
     */
    removeFragments(ids: Iterable<number>, protectedVids?: ReadonlySet<number>): void {
        const endpoints = new Set<number>();
        let any = false;
        for (const id of ids) {
            const f = this.fragments.get(id);
            if (!f) continue;
            endpoints.add(f.a);
            endpoints.add(f.b);
            this.deleteFragment(f);
            any = true;
        }
        if (!any) return;
        for (const vid of endpoints) {
            if (protectedVids?.has(vid)) continue;
            this.healCollinearPassThrough(vid);
        }
        this.structureCache = null;
    }

    /** The bounded 2-cells of the current arrangement (cached until mutation). */
    cells(): Cell[] {
        return this.structure().cells.map((c) => c.cell);
    }

    /** The full cycle/cell structure (cached until mutation). See {@link ArrangementStructure}. */
    structure(): ArrangementStructure {
        if (this.structureCache) return this.structureCache;
        this.structureCache = this.extractStructure();
        return this.structureCache;
    }

    /** All live fragments (the D4 sync's wireframe-diff view). */
    allFragments(): FragmentRec[] {
        const out: FragmentRec[] = [];
        for (const f of this.fragments.values()) out.push(fragRec(f));
        return out;
    }

    /** ADR-108 K6: the curve of fragment `fid` (`t = 0` at its `a`), or null when it is straight or gone. */
    fragmentCurve(fid: number): Curve2D | null {
        return this.fragments.get(fid)?.curve ?? null;
    }

    /** Fragments whose support is covered by segment `segId` (unordered). */
    fragmentsOwnedBy(segId: SegmentId): FragmentRec[] {
        return this.ownedBy(segId).map(fragRec);
    }

    /**
     * ADR-108 K6: the spans of an inserted curve, in the curve's own order
     * (as {@link insertCurve} made them; a later mutation does not update it).
     */
    curveChain(segId: SegmentId): readonly ChainSpan[] {
        return this.curveChains.get(segId) ?? [];
    }

    /** ADR-108 K6: the number of live curved fragments. */
    get curvedFragmentCount(): number {
        return this.curvedCount;
    }

    /**
     * ADR-108 K6: why a curved insertion could not be trusted (K1 refused a
     * pair), or `null`. A caller that gets a reason must discard the
     * arrangement.
     */
    get failure(): string | null {
        return this.curveFailure;
    }

    /** Welded coordinates of vertex `vid`, or null if it does not exist. */
    vertexPosition(vid: number): Pt | null {
        const v = this.vertices.get(vid);
        return v ? { x: v.x, y: v.y } : null;
    }

    /**
     * Diff two cell sets across one mutation. Surviving identity is
     * matched first by identical content id, then by MUTUAL interior-point
     * containment (a's representative point inside b AND b's inside a) —
     * the area-overlap criterion of ADR-080 D4 in its cheapest sound form
     * for polygons that share a region.
     */
    static cellDiff(before: readonly Cell[], after: readonly Cell[]): CellDiff {
        const survived: CellDiff['survived'] = [];
        const beforeLeft = new Map(before.map((c) => [c.id, c]));
        const afterLeft = new Map(after.map((c) => [c.id, c]));

        // Pass 1 — identical geometry.
        for (const [cid, b] of beforeLeft) {
            const a = afterLeft.get(cid);
            if (a) {
                survived.push({ before: b, after: a, changed: false });
                beforeLeft.delete(cid);
                afterLeft.delete(cid);
            }
        }

        // Pass 2 — mutual containment of representative interior points.
        const rep = new Map<string, Pt | null>();
        const repOf = (c: Cell): Pt | null => {
            if (!rep.has(c.id)) rep.set(c.id, interiorPoint(c));
            return rep.get(c.id) ?? null;
        };
        for (const b of [...beforeLeft.values()]) {
            const pb = repOf(b);
            let matched: Cell | null = null;
            for (const a of afterLeft.values()) {
                const pa = repOf(a);
                if (pa && pb && cellContains(a, pb) && cellContains(b, pa)) {
                    matched = a;
                    break;
                }
            }
            if (matched) {
                survived.push({ before: b, after: matched, changed: true });
                beforeLeft.delete(b.id);
                afterLeft.delete(matched.id);
            }
        }

        // Pass 3 — one-directional containment for boundary-degenerate
        // representatives (ADR-080 Phase 1). A cell's representative
        // point can land exactly ON the mutation's segment — e.g. a
        // rectangle's rep is the diagonal midpoint of its min-corner
        // wedge, which is precisely where a centered chord lands — so
        // the mutual test of pass 2 fails on the very gestures whose
        // identity matters most (split, heal). Fall back to
        // one-directional containment (either the after-region's rep is
        // inside the before-region, or vice versa) with deterministic
        // greedy assignment: before-cells by descending area (id
        // tie-break) each claim the largest matching after-cell.
        if (beforeLeft.size > 0 && afterLeft.size > 0) {
            const byAreaDesc = (x: Cell, y: Cell) =>
                y.area - x.area || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
            for (const b of [...beforeLeft.values()].sort(byAreaDesc)) {
                const pb = repOf(b);
                const candidates = [...afterLeft.values()]
                    .filter((a) => {
                        const pa = repOf(a);
                        return (
                            (pa !== null && cellContains(b, pa)) ||
                            (pb !== null && cellContains(a, pb))
                        );
                    })
                    .sort(byAreaDesc);
                if (candidates.length === 0) continue;
                const matched = candidates[0];
                survived.push({ before: b, after: matched, changed: true });
                beforeLeft.delete(b.id);
                afterLeft.delete(matched.id);
            }
        }

        return {
            created: [...afterLeft.values()],
            killed: [...beforeLeft.values()],
            survived,
        };
    }

    // ------------------------------------------------------------------
    // Welding + splitting (the only tolerance-bearing zone)
    // ------------------------------------------------------------------

    /** Plan 080 A3: (re)build the index's grids when due. */
    private refreshGrids(): void {
        this.index?.refresh(this.vertices, this.fragments, (f) => (f.curve ? curvedFragmentBox(f.curve) : spanBox(this.vAt(f.a), this.vAt(f.b))),
            { minX: this.minX, minY: this.minY, maxX: this.maxX, maxY: this.maxY });
    }

    /** The live vertices that may lie in `box`, in id order. */
    private verticesNear(box: GridBox): AVertex[] {
        return this.index?.verticesNear(this.vertices, box) ?? [...this.vertices.values()];
    }

    /** The live fragments whose box may meet `box` (every curved one), in id order. */
    private fragmentsNear(box: GridBox): Fragment[] {
        return this.index?.fragmentsNear(this.fragments, box) ?? [...this.fragments.values()];
    }

    private growBBox(p: Pt): void {
        if (p.x < this.minX) this.minX = p.x;
        if (p.y < this.minY) this.minY = p.y;
        if (p.x > this.maxX) this.maxX = p.x;
        if (p.y > this.maxY) this.maxY = p.y;
    }

    /**
     * Weld a point: nearest existing vertex within `tol` wins; otherwise a
     * new vertex is created — and if the point lies on a fragment interior,
     * that fragment is split at the new vertex (T-junction).
     */
    private weldPoint(p: Pt, tol: number): AVertex {
        let best: AVertex | null = null;
        let bestD = tol * tol;
        const near = expandBox(spanBox(p, p), tol);
        for (const v of this.verticesNear(near)) {
            const d = (v.x - p.x) * (v.x - p.x) + (v.y - p.y) * (v.y - p.y);
            if (d <= bestD) {
                bestD = d;
                best = v;
            }
        }
        if (best) return best;

        const nv: AVertex = { id: this.nextVertexId++, x: p.x, y: p.y };
        this.vertices.set(nv.id, nv);
        this.index?.addVertex(nv);
        this.incidence.set(nv.id, new Set());

        // T-junction: the new vertex lands on a fragment interior → split it.
        for (const f of this.fragmentsNear(near)) {
            if (!this.fragments.has(f.id)) continue; // replaced by a split this scan
            const va = this.vertices.get(f.a);
            const vb = this.vertices.get(f.b);
            if (!va || !vb) continue;
            if (f.curve) {
                // ADR-108 K6: on a curved fragment's interior → split it.
                const pr = projectToCurve(f.curve, nv);
                if (pr.dist <= tol && pr.t > 0 && pr.t < 1) this.splitFragmentAt(f, nv);
                continue;
            }
            if (pointSegDistSq(nv, va, vb) <= tol * tol) {
                this.splitFragmentAt(f, nv);
            }
        }
        return nv;
    }

    /**
     * Intersect the incoming segment (va→vb) with fragment `f`:
     * - proper crossing → weld the crossing point, split `f` there, add
     *   to `chain`;
     * - segment endpoint inside `f` → split `f` at that (already-welded)
     *   vertex;
     * - collinear overlap → split `f` at va/vb where interior, and add
     *   `f`'s endpoints on the segment to `chain` (phase 3 then welds
     *   ownership instead of duplicating fragments);
     * - `f` endpoint on the segment → already in `chain` from the vertex
     *   scan.
     */
    private crossWithFragment(
        f: Fragment,
        va: AVertex,
        vb: AVertex,
        tol: number,
        chain: Map<number, AVertex>,
    ): void {
        const p = this.vertices.get(f.a);
        const q = this.vertices.get(f.b);
        if (!p || !q) return;
        // Both ends of `f` within the weld tolerance of the new segment's
        // line: `f` runs along it (a re-draw over edges a cutter placed
        // a rounding off the line). Its supports are numerically parallel,
        // so a "crossing" of the two would be computed anywhere along them.
        const alongLine = pointLineDistSq(p, va, vb) <= tol * tol && pointLineDistSq(q, va, vb) <= tol * tol;
        if (p.id === va.id || p.id === vb.id || q.id === va.id || q.id === vb.id) {
            // Shares a vertex with the new segment: could still be collinear
            // (a re-draw over an existing edge) — handled below; a shared
            // endpoint alone needs no split.
            if (!alongLine && (orient2d(va, vb, p) !== 0 || orient2d(va, vb, q) !== 0)) return;
        }

        const o1 = orient2d(va, vb, p);
        const o2 = orient2d(va, vb, q);
        const o3 = orient2d(p, q, va);
        const o4 = orient2d(p, q, vb);

        if ((o1 === 0 && o2 === 0) || alongLine) {
            // Collinear support. Split f at va/vb where strictly interior
            // (routing the second split to whichever piece contains it);
            // f's endpoints inside [va, vb] join the chain.
            const interior: AVertex[] = [];
            if (strictlyBetween(p, q, va)) interior.push(va);
            if (strictlyBetween(p, q, vb)) interior.push(vb);
            if (interior.length === 1) {
                this.splitFragmentAt(f, interior[0]);
            } else if (interior.length === 2) {
                const [x, y] = interior;
                const [f1, f2] = this.splitFragmentAt(f, x);
                const a1 = this.vAt(f1.a);
                const b1 = this.vAt(f1.b);
                this.splitFragmentAt(strictlyBetween(a1, b1, y) ? f1 : f2, y);
            }
            if (withinClosed(va, vb, p)) chain.set(p.id, p);
            if (withinClosed(va, vb, q)) chain.set(q.id, q);
            return;
        }

        // Proper crossing: strict opposite orientations on both sides.
        if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
            const x = intersectLines(va, vb, p, q);
            if (!x) return;
            const vx = this.weldPoint(x, tol);
            chain.set(vx.id, vx);
            const piece = this.pieceContaining(f, vx);
            if (piece && vx.id !== piece.a && vx.id !== piece.b) {
                this.splitFragmentAt(piece, vx);
            }
            return;
        }

        // Endpoint-of-new-segment on f's interior (T-junction into existing):
        if (o3 === 0 && strictlyBetween(p, q, va)) this.splitFragmentAt(f, va);
        else if (o4 === 0 && strictlyBetween(p, q, vb)) this.splitFragmentAt(f, vb);
        // f's endpoint on the new segment: covered by the vertex scan.
    }

    /**
     * ADR-108 K6 — where the incoming geometry `g` meets fragment `f` (K1):
     * each meeting point is welded and `f` (or the piece of it the point now
     * lies on) is split there. Returns the welded vertices with their
     * parameter on `g`.
     */
    private crossFragment(f: Fragment, g: Geom, tol: number): Array<{ v: AVertex; t: number }> {
        const fg: Geom = { a: this.vAt(f.a), b: this.vAt(f.b), curve: f.curve ?? null };
        const hits = intersectGeoms(g, fg, tol);
        if (!hits) {
            if (!this.curveFailure) this.curveFailure = 'curve-intersection-refused';
            return [];
        }
        const out: Array<{ v: AVertex; t: number }> = [];
        for (const h of hits) {
            const vx = this.weldPoint(h.tangent ? this.tangentContactAtEnd(h.p, [g.a, g.b, fg.a, fg.b], tol) : h.p, tol);
            this.splitLineageAt(f.id, vx, tol);
            out.push({ v: vx, t: h.tA });
        }
        return out;
    }

    /**
     * A tangential contact is located only to about the square root of the
     * float resolution (the two curves separate quadratically from it): a
     * line leaving an arc along its tangent (a fillet's end) meets it again
     * ~1e-8 of the model off their shared end, beyond the weld. Such a
     * contact is that end when an end of either curve lies within the
     * human authoring band (`LINEAR_REL` × the arrangement's extent);
     * otherwise it stands where the solver put it.
     */
    private tangentContactAtEnd(p: Pt, ends: readonly Pt[], tol: number): Pt {
        const band = (tol / WELD_REL) * LINEAR_REL;
        let best: Pt = p;
        let bestD = band * band;
        for (const e of ends) {
            const d = (e.x - p.x) ** 2 + (e.y - p.y) ** 2;
            if (d <= bestD) { bestD = d; best = e; }
        }
        return best;
    }

    /** A line insertion across a curved fragment (ADR-108 K6). */
    private crossCurvedFragment(f: Fragment, g: Geom, tol: number): Array<{ v: AVertex; t: number }> {
        const fBox = this.fragmentBox(f);
        const gBox = expandBox(
            { minX: Math.min(g.a.x, g.b.x), minY: Math.min(g.a.y, g.b.y), maxX: Math.max(g.a.x, g.b.x), maxY: Math.max(g.a.y, g.b.y) },
            tol,
        );
        if (!boxesOverlap(gBox, fBox)) return [];
        return this.crossFragment(f, g, tol);
    }

    /** Make `v` a vertex of the live piece of `rootId`'s lineage it lies on (no-op when it already is one). */
    private splitLineageAt(rootId: number, v: AVertex, tol: number): void {
        const live = this.liveDescendants(rootId);
        for (const g of live) if (g.a === v.id || g.b === v.id) return;
        for (const g of live) {
            if (this.onFragmentInterior(g, v, 2 * tol)) {
                this.splitFragmentAt(g, v);
                return;
            }
        }
    }

    private liveDescendants(id: number): Fragment[] {
        const f = this.fragments.get(id);
        if (f) return [f];
        const kids = this.splitInto.get(id);
        if (!kids) return [];
        return kids.flatMap((k) => this.liveDescendants(k));
    }

    private onFragmentInterior(g: Fragment, v: Pt, tol: number): boolean {
        if (g.curve) {
            const pr = projectToCurve(g.curve, v);
            return pr.dist <= tol && pr.t > 0 && pr.t < 1;
        }
        const a = this.vAt(g.a);
        const b = this.vAt(g.b);
        if ((v.x === a.x && v.y === a.y) || (v.x === b.x && v.y === b.y)) return false;
        return pointSegDistSq(v, a, b) <= tol * tol;
    }

    private fragmentBox(f: Fragment): Box {
        if (f.curve) return curveBBox(f.curve);
        const a = this.vAt(f.a);
        const b = this.vAt(f.b);
        return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
    }

    /**
     * An existing curved fragment between `u` and `w` that IS `sub` (same
     * curve, same stretch), with the direction `sub` walks it.
     */
    private findCurvedFragmentMatching(
        u: number,
        w: number,
        sub: Curve2D,
        tol: number,
    ): { f: Fragment; forward: boolean } | null {
        const inc = this.incidence.get(u);
        if (!inc) return null;
        const mid = curvePoint(sub, 0.5);
        for (const fid of inc) {
            const f = this.fragments.get(fid);
            if (!f || !f.curve) continue;
            const fwd = f.a === u && f.b === w;
            const rev = f.a === w && f.b === u;
            if (!fwd && !rev) continue;
            if (projectToCurve(f.curve, mid).dist > 2 * tol) continue;
            if (projectToCurve(sub, curvePoint(f.curve, 0.5)).dist > 2 * tol) continue;
            if (u === w) {
                // Closed: same sense round the circle?
                const ts = dartTangent(sub, true).t;
                const tf = dartTangent(f.curve, true).t;
                return { f, forward: ts.x * tf.x + ts.y * tf.y >= 0 };
            }
            return { f, forward: fwd };
        }
        return null;
    }

    private vAt(id: number): AVertex {
        const v = this.vertices.get(id);
        if (!v) throw new Error(`Arrangement2D: missing vertex ${id}`);
        return v;
    }

    /** After earlier splits, find the surviving piece of `f`'s line span containing point `x`. */
    private pieceContaining(f: Fragment, x: Pt): Fragment | null {
        if (this.fragments.has(f.id)) return f;
        // f was split this insertion: the live straight fragment whose span
        // holds `x` (the first, as the full scan found it).
        for (const g of this.fragmentsNear(spanBox(x, x))) {
            // ADR-108 K6: a curved fragment is not its chord (an arc whose
            // two ends lie on this line would otherwise be "the piece").
            if (g.curve) continue;
            const a = this.vertices.get(g.a);
            const b = this.vertices.get(g.b);
            if (!a || !b) continue;
            if (orient2d(a, b, x) === 0 && withinClosed(a, b, x)) return g;
        }
        return null;
    }

    /** Split fragment `f` at vertex `v` (assumed on its support, interior). Returns the two pieces. */
    private splitFragmentAt(f: Fragment, v: AVertex): [Fragment, Fragment] {
        // Create the pieces BEFORE deleting f: deleteFragment garbage-collects
        // vertices whose incidence hits zero, and f's endpoints must survive.
        let c1: Curve2D | undefined;
        let c2: Curve2D | undefined;
        if (f.curve) {
            // ADR-108 K6: split the curve at the vertex's parameter; a
            // Bézier's shared end control is pinned to the vertex.
            const t = projectToCurve(f.curve, v).t;
            const pa = this.vAt(f.a);
            const pb = this.vAt(f.b);
            c1 = subCurve(f.curve, 0, t, pa, v);
            c2 = subCurve(f.curve, t, 1, v, pb);
        }
        const f1 = this.createFragment(f.a, v.id, new Set(f.owners), c1);
        const f2 = this.createFragment(v.id, f.b, new Set(f.owners), c2);
        this.splitInto.set(f.id, [f1.id, f2.id]);
        this.deleteFragment(f);
        return [f1, f2];
    }

    private createFragment(a: number, b: number, owners: Set<SegmentId>, curve?: Curve2D): Fragment {
        const f: Fragment = curve
            ? { id: this.nextFragmentId++, a, b, owners, curve }
            : { id: this.nextFragmentId++, a, b, owners };
        if (curve) this.curvedCount++;
        this.fragments.set(f.id, f);
        this.index?.addFragment(f.id, curve ? curvedFragmentBox(curve) : spanBox(this.vAt(a), this.vAt(b)), owners);
        this.incidence.get(a)?.add(f.id);
        this.incidence.get(b)?.add(f.id);
        return f;
    }

    private deleteFragment(f: Fragment): void {
        if (f.curve && this.fragments.has(f.id)) this.curvedCount--;
        this.fragments.delete(f.id);
        this.index?.dropFragment(f.id, f.owners);
        for (const vid of [f.a, f.b]) {
            const inc = this.incidence.get(vid);
            if (!inc) continue;
            inc.delete(f.id);
            if (inc.size === 0) {
                this.incidence.delete(vid);
                this.vertices.delete(vid);
            }
        }
    }

    /**
     * If vertex `vid` survives at degree 2 with EXACTLY collinear
     * fragments on both sides (orient2d === 0) and sits strictly
     * between their far endpoints (a true pass-through, not a doubled-
     * back spike), merge the two fragments into one (owners union) and
     * let the vertex garbage-collect. Called only from
     * {@link removeFragments}' heal pass.
     */
    private healCollinearPassThrough(vid: number): void {
        const w = this.vertices.get(vid);
        if (!w) return; // already GC'd by the deletions
        const inc = this.incidence.get(vid);
        if (!inc || inc.size !== 2) return;
        const [g, h] = [...inc].map((fid) => this.fragments.get(fid));
        if (!g || !h) return;
        if (g.curve || h.curve) return; // ADR-108 K6: curves are not healed (as the legacy eraser)
        const p = this.vertices.get(g.a === vid ? g.b : g.a);
        const q = this.vertices.get(h.a === vid ? h.b : h.a);
        if (!p || !q || p.id === q.id) return;
        if (orient2d(p, w, q) !== 0) return;
        if (!strictlyBetween(p, q, w)) return;
        const owners = new Set<SegmentId>([...g.owners, ...h.owners]);
        this.createFragment(p.id, q.id, owners);
        this.deleteFragment(g);
        this.deleteFragment(h); // w drops to degree 0 → GC'd here
    }

    private findFragmentBetween(a: number, b: number): Fragment | null {
        const inc = this.incidence.get(a);
        if (!inc) return null;
        for (const fid of inc) {
            const f = this.fragments.get(fid);
            if (f && !f.curve && ((f.a === a && f.b === b) || (f.a === b && f.b === a))) return f;
        }
        return null;
    }

    // ------------------------------------------------------------------
    // Cell extraction — the derived-face machinery (all exact predicates)
    // ------------------------------------------------------------------

    private extractStructure(): ArrangementStructure {
        interface Dart {
            from: AVertex;
            to: AVertex;
            frag: number;
            forward: boolean;
            twin: number;
            next: number;
            cycle: number;
            /** ADR-108 K6: the fragment's curve (absent when straight). */
            curve?: Curve2D;
        }
        const darts: Dart[] = [];
        const outgoing = new Map<number, number[]>(); // vertexId → dart indices
        const anyCurved = this.curvedCount > 0;

        for (const f of this.fragments.values()) {
            const a = this.vertices.get(f.a);
            const b = this.vertices.get(f.b);
            if (!a || !b) continue;
            const i = darts.length;
            if (f.curve) {
                darts.push({ from: a, to: b, frag: f.id, forward: true, twin: i + 1, next: -1, cycle: -1, curve: f.curve });
                darts.push({ from: b, to: a, frag: f.id, forward: false, twin: i, next: -1, cycle: -1, curve: f.curve });
            } else {
                darts.push({ from: a, to: b, frag: f.id, forward: true, twin: i + 1, next: -1, cycle: -1 });
                darts.push({ from: b, to: a, frag: f.id, forward: false, twin: i, next: -1, cycle: -1 });
            }
            (outgoing.get(a.id) ?? outgoing.set(a.id, []).get(a.id)!).push(i);
            (outgoing.get(b.id) ?? outgoing.set(b.id, []).get(b.id)!).push(i + 1);
        }

        // Sort each vertex star CCW using exact comparisons only (a star
        // with a curved dart: by tangent, then curvature — ADR-108 K6).
        for (const [vid, star] of outgoing) {
            const o = this.vAt(vid);
            if (anyCurved && star.some((k) => darts[k].curve)) {
                sortCurvedStar(star, (k) => darts[k], o);
            } else star.sort((i, j) => {
                const ti = darts[i].to;
                const tj = darts[j].to;
                const upI = isUpperDirection(o, ti);
                const upJ = isUpperDirection(o, tj);
                if (upI !== upJ) return upI ? -1 : 1;
                const cross = orient2d(o, ti, tj);
                if (cross > 0) return -1;
                if (cross < 0) return 1;
                return ti.id - tj.id; // coincident directions (welded duplicates): stable
            });
            // next(d) for a dart d ENDING at this vertex: with rev = twin(d)
            // (outgoing here), next(d) = rev's CCW-PREDECESSOR in this star
            // (faces keep their interior to the left). A single-dart star
            // self-loops: the out-and-back at a slit dead end.
            for (let k = 0; k < star.length; k++) {
                const rev = star[k];
                const pred = star[(k - 1 + star.length) % star.length];
                darts[darts[rev].twin].next = pred;
            }
        }

        // Trace cycles.
        const cycles: Dart[][] = [];
        for (let i = 0; i < darts.length; i++) {
            if (darts[i].cycle !== -1) continue;
            const cyc: Dart[] = [];
            let j = i;
            const cycleId = cycles.length;
            while (darts[j].cycle === -1) {
                darts[j].cycle = cycleId;
                cyc.push(darts[j]);
                j = darts[j].next;
                if (j < 0) break; // defensive: disconnected star bookkeeping
            }
            cycles.push(cyc);
        }

        // Classify cycles by exact-sign shoelace orientation. Cycle
        // indices are preserved so cells can reference their bounding
        // cycles in the returned structure.
        interface CycRec {
            cycIdx: number;
            pts: Pt[];
            vertexIds: Set<number>;
            /** ADR-108 K6: set for a cycle with a curved dart. */
            pieces?: CellPiece[];
            area2?: number;
        }
        const sampleCache = new Map<number, Pt[]>();
        const samplesOf = (d: Dart): Pt[] => {
            let smp = sampleCache.get(d.frag);
            if (!smp) {
                smp = interiorSamples(d.curve!);
                sampleCache.set(d.frag, smp);
            }
            return smp;
        };
        const ccw: CycRec[] = [];
        const inner: CycRec[] = [];
        for (let cycIdx = 0; cycIdx < cycles.length; cycIdx++) {
            const cyc = cycles[cycIdx];
            if (cyc.length === 0) continue;
            const vertexIds = new Set(cyc.map((d) => d.from.id));
            if (anyCurved && cyc.some((d) => d.curve)) {
                // ADR-108 K6: a curved cycle. Its samples are one sampling
                // per fragment (reversed for the reverse dart), its
                // orientation the sign of its exact area, in which a slit's
                // two darts cancel by construction (neither is counted).
                const pts: Pt[] = [];
                const pieces: CellPiece[] = [];
                const keys = new Set(cyc.map((d) => `${d.frag}:${d.forward ? 1 : 0}`));
                let area2 = 0;
                for (const d of cyc) {
                    pts.push({ x: d.from.x, y: d.from.y });
                    if (d.curve) {
                        const smp = samplesOf(d);
                        if (d.forward) for (const q of smp) pts.push(q);
                        else for (let k = smp.length - 1; k >= 0; k--) pts.push(smp[k]);
                    }
                    pieces.push({ from: d.from, to: d.to, curve: d.curve ?? null, forward: d.forward });
                    if (keys.has(`${d.frag}:${d.forward ? 0 : 1}`)) continue; // slit
                    area2 += d.from.x * d.to.y - d.to.x * d.from.y;
                    if (d.curve) area2 += d.forward ? segmentArea2(d.curve) : -segmentArea2(d.curve);
                }
                const rec: CycRec = { cycIdx, pts, vertexIds, pieces, area2 };
                if (area2 > 0) ccw.push(rec);
                else inner.push(rec);
                continue;
            }
            const pts = cyc.map((d) => ({ x: d.from.x, y: d.from.y }));
            const sign = signedAreaSign(pts);
            if (sign > 0) ccw.push({ cycIdx, pts, vertexIds });
            else inner.push({ cycIdx, pts, vertexIds });
        }

        // Build cells; assign each inner contour to the smallest CCW cycle
        // that strictly contains it. Distinct cycles sharing any vertex are
        // two sides of common boundary — never container/hole (the face
        // walk threads pinches into one cycle), so vertex-disjointness +
        // parity containment of one representative vertex is exact here.
        const cellRecs: CellRec[] = ccw.map((c) => {
            const area2 = c.area2 ?? signedArea2(c.pts);
            const minV = c.pts.reduce((m, p) => (p.x < m.x || (p.x === m.x && p.y < m.y) ? p : m));
            return {
                cell: {
                    id: `${minV.x},${minV.y}|${(area2 / 2).toPrecision(12)}`,
                    outer: c.pts,
                    holes: [],
                    area: area2 / 2,
                },
                outerCycle: c.cycIdx,
                holeCycles: [],
            };
        });

        // The smallest container is judged by the area its OUTER cycle
        // encloses: `cell.area` drops as holes are assigned below, so read
        // mid-loop it would favor a cell that already took a hole (a
        // circle round a rectangle, once it holds the rectangle, is
        // "smaller" than the rectangle and would take the rectangle's own
        // holes).
        const outerArea = cellRecs.map((r) => r.cell.area);
        for (const hole of inner) {
            const rep = this.vAt([...hole.vertexIds][0]);
            let bestIdx = -1;
            let bestArea = Infinity;
            for (let i = 0; i < ccw.length; i++) {
                if (ccw[i].vertexIds.has(rep.id)) continue; // shared boundary, not container
                const pcs = ccw[i].pieces;
                if (pcs ? !piecesParity(rep, pcs) : !parityInside(rep, ccw[i].pts)) continue;
                if (outerArea[i] < bestArea) {
                    bestArea = outerArea[i];
                    bestIdx = i;
                }
            }
            if (bestIdx >= 0) {
                cellRecs[bestIdx].cell.holes.push(hole.pts);
                cellRecs[bestIdx].holeCycles.push(hole.cycIdx);
                cellRecs[bestIdx].cell.area += (hole.area2 ?? signedArea2(hole.pts)) / 2; // CW ⇒ negative; slits ⇒ 0
            }
            // else: contour of the unbounded face — not a cell's hole.
        }

        // ADR-108 K6: a cell with any curved cycle carries its pieces.
        if (anyCurved) {
            const byIdx = new Map<number, CycRec>();
            for (const c of [...ccw, ...inner]) byIdx.set(c.cycIdx, c);
            const piecesOf = (ci: number): CellPiece[] => {
                const r = byIdx.get(ci)!;
                return r.pieces ?? cycles[ci].map((d) => ({ from: d.from, to: d.to, curve: null, forward: d.forward }));
            };
            for (const rec of cellRecs) {
                const all = [rec.outerCycle, ...rec.holeCycles];
                if (!all.some((ci) => byIdx.get(ci)?.pieces)) continue;
                rec.cell.pieces = { outer: piecesOf(rec.outerCycle), holes: rec.holeCycles.map(piecesOf) };
            }
        }

        // Refresh ids with the hole-adjusted content (deterministic
        // content id). The id is a canonical signature of the cell's
        // UNDIRECTED BOUNDARY-EDGE MULTISET (outer + holes, each edge
        // as a sorted coordinate pair, list sorted) plus area and hole
        // count — two distinct cells can never share it, unlike the
        // previous `minVertex|area` form, which collided for e.g. the
        // two congruent triangles of a corner-to-corner diagonal split
        // (both share the min corner AND the area), silently merging
        // them in the id-keyed maps of `cellDiff` and the D4 sync
        // (ADR-080 Phase 2 finding; latent on the Phase 1 sketch
        // plane too — regression in `ArrangementFaceSync.test.ts`).
        const fragHashCache = new Map<number, readonly [number, number]>();
        const fragHash = (d: Dart): readonly [number, number] => {
            let h = fragHashCache.get(d.frag);
            if (!h) {
                h = hashEdgeBits(d.from, d.to);
                if (d.curve) {
                    // ADR-108 K6: two fragments between one pair of vertices
                    // (a lens) differ by their curve — hash its midpoint too.
                    const m = curvePoint(d.curve, 0.5);
                    const hm = hashEdgeBits(m, m);
                    h = [fmix32((h[0] ^ hm[0]) >>> 0), fmix32((h[1] ^ Math.imul(hm[1], 3)) >>> 0)];
                }
                fragHashCache.set(d.frag, h);
            }
            return h;
        };
        for (const rec of cellRecs) {
            const c = rec.cell;
            let s1 = 0;
            let s2 = 0;
            let edgeCount = 0;
            for (const ci of [rec.outerCycle, ...rec.holeCycles]) {
                for (const d of cycles[ci]) {
                    // Order-independent combination (sum per lane) — no
                    // canonical sort needed, and each fragment's geometry
                    // is hashed once per extraction (cache above), so the
                    // 10k-segment perf budget holds.
                    const h = fragHash(d);
                    s1 = (s1 + h[0]) >>> 0;
                    s2 = (s2 + h[1]) >>> 0;
                    edgeCount++;
                }
            }
            c.id =
                `${s1.toString(16).padStart(8, '0')}${s2.toString(16).padStart(8, '0')}` +
                `|e${edgeCount}|${c.area.toPrecision(12)}|h${c.holes.length}`;
        }

        const cycleRecs: DartRec[][] = cycles.map((cyc) =>
            cyc.map((d) => ({ frag: d.frag, forward: d.forward, from: d.from.id, to: d.to.id })),
        );
        return { cycles: cycleRecs, cells: cellRecs };
    }
}

// ---------------------------------------------------------------------------
// Geometry helpers (module-private)
// ---------------------------------------------------------------------------

// Shared scratch for float-bit hashing (single-threaded module scope).
const _hashF64 = new Float64Array(4);
const _hashU32 = new Uint32Array(_hashF64.buffer);

/** One murmur3-style mixed absorption step (breaks the 2-adic degeneracy
 * a plain multiplicative hash has on sparse float-exponent bits). */
function mixWord(h: number, w: number): number {
    let k = Math.imul(w, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    return (Math.imul(h, 5) + 0xe6546b64) | 0;
}

/**
 * Two-lane murmur-style hash of one undirected edge's endpoint float
 * bits (endpoints canonically ordered, so both traversal directions
 * hash identically). Content-hash only — no security property needed;
 * the two independently-seeded lanes + per-cell edge count + area make
 * in-plane collisions vanishingly unlikely. Numeric bit hashing (no
 * strings) keeps `cells()` inside the ADR-080 10k-segment perf budget.
 */
function hashEdgeBits(a: Pt, b: Pt): readonly [number, number] {
    const swap = a.x > b.x || (a.x === b.x && a.y > b.y);
    const p = swap ? b : a;
    const q = swap ? a : b;
    _hashF64[0] = p.x;
    _hashF64[1] = p.y;
    _hashF64[2] = q.x;
    _hashF64[3] = q.y;
    let h1 = 0x811c9dc5 | 0;
    let h2 = 0x27220a95 | 0;
    for (let i = 0; i < 8; i++) {
        const w = _hashU32[i];
        h1 = mixWord(h1, w);
        h2 = mixWord(h2, w ^ 0x9e3779b9);
    }
    return [fmix32(h1), fmix32(h2)];
}

/** murmur3 final avalanche. */
function fmix32(h: number): number {
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
}

interface Box {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

function expandBox(b: Box, d: number): Box {
    return { minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d };
}

function boxesOverlap(a: Box, b: Box): boolean {
    return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

function fragRec(f: Fragment): FragmentRec {
    return f.curve
        ? { id: f.id, a: f.a, b: f.b, ownerCount: f.owners.size, curve: f.curve }
        : { id: f.id, a: f.a, b: f.b, ownerCount: f.owners.size };
}

/** Direction of o→t is in the upper half-plane [0°, 180°): exact comparisons. */
function isUpperDirection(o: Pt, t: Pt): boolean {
    if (t.y !== o.y) return t.y > o.y;
    return t.x > o.x; // horizontal-right belongs to the upper group (angle 0)
}

/**
 * Even-odd containment of `p` in the closed polyline `poly` (may repeat
 * edges — out-and-back slit traversals cancel in parity). `p` must not lie
 * ON the polyline; callers guarantee this via arrangement invariants
 * (vertex-disjoint cycles, no vertex on a fragment interior) or via
 * `interiorPoint`'s on-boundary rejection. Exact: coordinate comparisons +
 * orient2d only.
 */
function parityInside(p: Pt, poly: readonly Pt[]): boolean {
    let inside = false;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % n];
        const upward = a.y <= p.y && b.y > p.y;
        const downward = b.y <= p.y && a.y > p.y;
        if (!upward && !downward) continue;
        const side = orient2d(a, b, p);
        if (upward && side > 0) inside = !inside;
        else if (downward && side < 0) inside = !inside;
    }
    return inside;
}

/** `p` lies exactly on some edge of the closed polyline (exact). */
function onBoundary(p: Pt, poly: readonly Pt[]): boolean {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % n];
        if (orient2d(a, b, p) === 0 && withinClosed(a, b, p) && (a.x !== b.x || a.y !== b.y)) {
            return true;
        }
    }
    return false;
}

/**
 * `p` strictly inside the cell's region (inside outer, outside holes — combined parity).
 *
 * @internal
 */
export function cellContains(cell: Cell, p: Pt): boolean {
    if (cell.pieces) return curvedCellContains(cell.pieces, p);
    if (onBoundary(p, cell.outer)) return false;
    for (const h of cell.holes) if (onBoundary(p, h)) return false;
    let inside = parityInside(p, cell.outer);
    for (const h of cell.holes) {
        if (parityInside(p, h)) inside = !inside;
    }
    return inside;
}

/**
 * A representative point strictly inside the cell's region.
 *
 * Method: at the cell's lexicographically-minimal outer-cycle vertex `v`
 * (an extreme, hence convex, corner), take the cycle wedge (u, v, w) with
 * positive orientation. If no other boundary point of the cell lies inside
 * triangle (u, v, w), the midpoint of the diagonal u–w is interior (the
 * classic ear/diagonal lemma — in an arrangement, no edge can cross the
 * triangle without a vertex inside, because u–v and v–w are real edges).
 * Otherwise recurse on the deepest contained vertex q: midpoint of v–q.
 * Falls back to shrinking toward `v` if the float midpoint lands on the
 * boundary (denormal-scale slivers).
 * @internal
 */
export function interiorPoint(cell: Cell): Pt | null {
    if (cell.pieces) return curvedInteriorPoint(cell, cell.pieces);
    const pts = cell.outer;
    const n = pts.length;
    if (n < 3) return null;

    // All boundary points of the cell (outer + holes) — candidate blockers.
    const blockers: Pt[] = [...pts];
    for (const h of cell.holes) blockers.push(...h);

    // Occurrences of the lexicographic-min vertex with a strictly convex wedge.
    let minP = pts[0];
    for (const p of pts) if (p.x < minP.x || (p.x === minP.x && p.y < minP.y)) minP = p;
    for (let i = 0; i < n; i++) {
        const v = pts[i];
        if (v.x !== minP.x || v.y !== minP.y) continue;
        const u = pts[(i - 1 + n) % n];
        const w = pts[(i + 1) % n];
        if (orient2d(u, v, w) <= 0) continue; // degenerate/reflex occurrence (slit wedge)

        // Deepest blocker strictly inside triangle (u, v, w) or on u–w.
        let q: Pt | null = null;
        let qDepth = 0;
        for (const b of blockers) {
            if ((b.x === u.x && b.y === u.y) || (b.x === v.x && b.y === v.y) || (b.x === w.x && b.y === w.y)) continue;
            const s1 = orient2d(u, v, b);
            const s2 = orient2d(v, w, b);
            const s3 = orient2d(w, u, b);
            const insideTri = s1 >= 0 && s2 >= 0 && s3 >= 0 && !(s1 === 0 && s2 === 0);
            if (!insideTri) continue;
            const depth = Math.abs(s3); // distance-to-uw proxy (∝ orient2d magnitude)
            if (q === null || depth > qDepth) {
                q = b;
                qDepth = depth;
            }
        }

        let cand: Pt = q
            ? { x: (v.x + q.x) / 2, y: (v.y + q.y) / 2 }
            : { x: (u.x + w.x) / 2, y: (u.y + w.y) / 2 };
        // Float midpoints can land on boundary in degenerate configurations —
        // shrink toward the convex corner until strictly interior.
        for (let k = 0; k < 48; k++) {
            if (cellContains(cell, cand)) return cand;
            cand = { x: (cand.x + v.x) / 2, y: (cand.y + v.y) / 2 };
        }
    }
    return null;
}

// ---------------------------------------------------------------------------
// ADR-108 K6 — curved stars, curved containment, curved interior points
// ---------------------------------------------------------------------------

/** Two dart directions closer than this (radians) are one tangent. */
const TANGENT_TIE_RAD = PARAM_RESOLUTION;

/**
 * Sort a vertex star with a curved dart counter-clockwise: by the angle of
 * each dart's tangent where it leaves the vertex, and darts that leave along
 * one tangent by their signed curvature there (the one turning right first:
 * near the vertex it lies at the smaller angle). Two straight darts in one
 * tangent group (only possible when nearly collinear) keep their exact
 * orientation order.
 */
function sortCurvedStar(
    star: number[],
    dartOf: (k: number) => { from: AVertex; to: AVertex; forward: boolean; curve?: Curve2D },
    o: AVertex,
): void {
    const items = star.map((k) => {
        const d = dartOf(k);
        let tx: number;
        let ty: number;
        let kappa = 0;
        if (d.curve) {
            const tg = dartTangent(d.curve, d.forward);
            tx = tg.t.x;
            ty = tg.t.y;
            kappa = tg.kappa;
        } else {
            tx = d.to.x - o.x;
            ty = d.to.y - o.y;
        }
        let th = Math.atan2(ty, tx);
        if (th < 0) th += 2 * Math.PI;
        if (th > 2 * Math.PI - TANGENT_TIE_RAD) th = 0;
        return { k, th, kappa, line: !d.curve, to: d.to };
    });
    items.sort((p, q) => p.th - q.th);
    // Group runs of equal tangent; order each group by curvature.
    const out: number[] = [];
    let i = 0;
    while (i < items.length) {
        let j = i + 1;
        while (j < items.length && items[j].th - items[j - 1].th <= TANGENT_TIE_RAD) j++;
        const group = items.slice(i, j);
        group.sort((p, q) => {
            if (p.kappa !== q.kappa) return p.kappa - q.kappa;
            if (p.line && q.line) {
                const c = orient2d(o, p.to, q.to);
                if (c !== 0) return c > 0 ? -1 : 1;
            }
            return p.to.id - q.to.id || p.k - q.k;
        });
        for (const g of group) out.push(g.k);
        i = j;
    }
    for (let k = 0; k < out.length; k++) star[k] = out[k];
}

/** Even-odd containment of `p` in the closed curved boundary `pieces`. */
function piecesParity(p: Pt, pieces: readonly CellPiece[]): boolean {
    const xs: number[] = [];
    for (const pc of pieces) rayCrossingsX(pc.from, pc.to, pc.curve, pc.forward, p.y, xs);
    let n = 0;
    for (const x of xs) if (x > p.x) n++;
    return (n & 1) === 1;
}

function curvedCellContains(pieces: NonNullable<Cell['pieces']>, p: Pt): boolean {
    let inside = piecesParity(p, pieces.outer);
    for (const h of pieces.holes) if (piecesParity(p, h)) inside = !inside;
    return inside;
}

/**
 * A point strictly inside a curved cell: on a few horizontal lines across
 * the cell, the crossings with its boundary (outer and holes, on the curves
 * themselves) are sorted, and the midpoint of the widest inside interval is
 * taken; each candidate is confirmed by the same containment test.
 */
function curvedInteriorPoint(cell: Cell, pieces: NonNullable<Cell['pieces']>): Pt | null {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const q of cell.outer) {
        if (q.y < minY) minY = q.y;
        if (q.y > maxY) maxY = q.y;
    }
    if (!(maxY > minY)) return null;
    const cands: Array<{ p: Pt; w: number }> = [];
    for (const f of [0.5, 0.31, 0.69, 0.19, 0.81, 0.43, 0.57, 0.09, 0.91, 0.03, 0.97]) {
        const y = minY + f * (maxY - minY);
        const xs: number[] = [];
        for (const pc of pieces.outer) rayCrossingsX(pc.from, pc.to, pc.curve, pc.forward, y, xs);
        for (const h of pieces.holes) for (const pc of h) rayCrossingsX(pc.from, pc.to, pc.curve, pc.forward, y, xs);
        if (xs.length < 2 || xs.length % 2 !== 0) continue;
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
            const w = xs[k + 1] - xs[k];
            if (w > 0) cands.push({ p: { x: (xs[k] + xs[k + 1]) / 2, y }, w });
        }
    }
    cands.sort((a, b) => b.w - a.w);
    for (const c of cands) if (curvedCellContains(pieces, c.p)) return c.p;
    return null;
}
