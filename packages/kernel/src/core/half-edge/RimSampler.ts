/**
 * The shared rim sampler of the face tessellation core (plan 2026-11-24,
 * slice T2′; it was `BspEdgeSampler` in `bsp/TessellationGateway.ts`,
 * moved unchanged): one densification per EDGE for a whole mesh, so two
 * faces meeting on an edge emit the same points along it, with the
 * frames each face kind is triangulated on. The face samplers
 * ({@link ./FaceSamplers.ts}) read it; the BSP gateway is their first
 * emitter.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { projectPointToRuledUV } from './PointLocation';
import { isIntrinsicCircleTrim } from './EdgeCurve';
import { requireDevelopedArcImpl } from './DevelopedArcCore';
import { isTrimRailWall } from './HostPatchCore';
import type { UvPoint } from '../math/RuledStripTrim';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';
import { flipRailPair, projectToRailPair, railPairNormal, railPairSignature } from '../math/RailPairSurface';
import {
    type RailFrame,
    makeRailFrame,
    planRailFrame,
    splitLoopRim,
    loopUV,
    uvSignedArea,
} from './TrimmedRail';
import { resolveSeamShift, resolveSeamThroughRings } from '../math/ClosedBandSeam';
import { type GridSurfaceValue, tangentDevelopableRails } from '../math/GridSurface';
import { gridSurfaceOfFace, splitGridRim } from './TrimmedPatch';
import { fixedSideLines } from './FixedSideLines';
import { isFlatTrimmedRail } from './FlatRailPair';
import {
    buildTrimFrame,
    developedTrimWalksForward,
    hasStripRails,
    isBumpWallOn,
    isClosedBand,
    pointOnRuling,
    routesToStrip,
    tdRailEdges,
    twinIsSelf,
    type RimUV,
    type TrimFrame,
} from './RimSamplerFrames';
import { splitHoleRingEdgesAtColumns } from './RimSamplerSplits';
import { booleanRule, type SamplingRule } from './SamplingRule';
import { publishChainRims } from './RuledChainSampling';
import { isTwistedRuledChain } from './RuledChain';


/**
 * Per-edge boundary densification for one {@link tessellateMeshForBsp}
 * pass — the single source of truth for "how many samples does THIS
 * edge contribute, and where exactly are they?".
 *
 * **Why an edge-level (not face-level) density.** Two faces meeting on
 * a curved edge must emit the SAME points along it, or the triangle
 * soup opens along the shared boundary (a T-junction at best, a crack
 * at worst) and `MeshBoolean`'s watertight postcondition fails. Before
 * this existed each emitter picked its own density: the ruled strip
 * sampled its rails at a clamped uniform `N`, while the planar
 * ear-clip used the face's CORNER VERTICES ONLY and never densified an
 * arc boundary at all. So an arc-bounded cap chorded its boundary
 * (≥3 corners) or emitted nothing whatsoever (a digon cap has 2
 * vertices ⇒ `< 3` ⇒ dropped) next to a wall emitted at full strip
 * density — no closed solid with a curved wall could be Boolean'd,
 * holes or not.
 *
 * **The density rule.** Two tiers, both keyed on the edge (shared by
 * a twin pair), never on the visiting face:
 *
 *  1. *Base* — the edge's own adaptive sample count under the Boolean
 *     chord budget (`tessellateHalfEdge`), capped at
 *     `MAX_TESSELLATION_DENSITY + 1`. A straight edge yields 2 (its
 *     endpoints), so a polyhedral operand tessellates exactly as it did
 *     before this pass existed.
 *  2. *Rail unification* — a ruled / developable-bezier strip needs its
 *     two rails at EQUAL `N` (each strip cell spans one `u` column of
 *     both), and at least `MIN_TESSELLATION_DENSITY + 1` so a coarse
 *     curved patch still partitions. So every strip face raises both of
 *     its rails to `clamp(max(countA, countB), MIN + 1, MAX + 1)`.
 *     Because `clamp` is monotone this reproduces the pre-existing
 *     strip `N` exactly; what is new is that the raise is recorded ON
 *     THE EDGE, so the neighboring cap reads the same count. Rails can
 *     be shared by two strip faces (stacked coaxial bands), so the
 *     raise is iterated to a fixpoint — counts only increase and are
 *     bounded by `MAX + 1`, so it terminates.
 *
 * **Bitwise agreement across the twin pair.** Matching counts alone
 * would leave the two sides sampling at `i/(N−1)` versus `1 − i/(N−1)`
 * — mathematically the same abscissae, but not always the same double.
 * So the polyline is computed ONCE per edge and the twin is served the
 * reversed array: the two faces reference literally the same points.
 *
 * Arrays handed out are **read-only** — every consumer clones before
 * pushing into a {@link BspPolygon}.
 * @internal
 */
export class RimSampler {
    /** Sample count per edge; written for both members of a twin pair. */
    private readonly countByEdge = new Map<HalfEdge, number>();
    /** Densified origin→dest polyline per half-edge (twin = reversed). */
    private readonly polylineByEdge = new Map<HalfEdge, Vector3[]>();
    /** Tier-3 override for a trimmed strip's hole-ring edges: the base
     * polyline PLUS the `u`-column crossings the strip's own clipping
     * introduces on that rim. Consumed by {@link denseLoopPolygon} (the
     * face across the rim) but deliberately NOT by the strip itself —
     * see {@link splitHoleRingEdgesAtColumns}. */
    private readonly rimPolylineByEdge = new Map<HalfEdge, Vector3[]>();
    /** Per grid-face id, the `(u, v)` each rim crossing its own split minted. */
    readonly mintedUVByFace = new Map<string, Map<Vector3, UvPoint>>();
    /** Memoized `u`-seam placement per CLOSED-band face id (see
     * {@link seamShiftOf}). `null` records "no seam misses the rings". */
    private readonly seamShiftByFace = new Map<string, number | null>();
    /** Per closed-band face id, the inner loops its seam runs THROUGH, when
     * no ruling misses every opening. */
    private readonly seamRingByFace = new Map<string, readonly number[]>();
    /** The `(u, v)` the arcs meeting at a vertex share ({@link sharedCorner}). */
    private readonly cornerUV = new Map<Face, Map<Vertex, UvPoint>>();
    /** Per-half-edge rim `(u, v)` on a rail host (see {@link rimUVOf});
     * the twin is served the reverse. */
    private readonly rimUVByEdge = new Map<HalfEdge, { host: Face; rim: RimUV }>();
    /** Memoized trimmed-strip frame per rail host id (see
     * {@link trimFrameOf}). */
    private readonly trimFrameByFace = new Map<string, TrimFrame>();
    private readonly railFrameByFace = new Map<string, RailFrame>();
    /** One frame per rail pair, by value ({@link railFrameOf}). */
    private readonly railFrameByRails = new Map<string, RailFrame>();
    /** The rows of each strip face that twists, as `v` values from 0 to 1
     * (see {@link rowsOf}); `null` for one row per column. */
    private readonly rowsByFace = new Map<string, readonly number[] | null>();
    /** Every half-edge that is a rail of a strip face (both of a pair). */
    private readonly stripRails = new Set<HalfEdge>();
    /** Each twisted `ruled-chain` face's rows ({@link chainRowsOf}). */
    private readonly chainRowsByFace = new Map<string, readonly number[]>();

    private readonly mesh: HalfEdgeMesh;
    /** How finely this pass samples ({@link SamplingRule}). */
    readonly rule: SamplingRule;

    /** A pass over `mesh` under `rule`, or the Boolean's at chord `rule`. */
    constructor(mesh: HalfEdgeMesh, rule: SamplingRule | number) {
        this.mesh = mesh;
        this.rule = typeof rule === 'number' ? booleanRule(rule) : rule;
        this.unifyStripRails();
        this.placeClosedBandSeams();
        this.publishChainRails();
        this.publishTwistRows();
        this.splitHoleRingsAtColumns();
        this.splitTrimmedRailRims();
        this.splitGridRims();
    }

    /**
     * The rows a strip face that does not unroll is cut into, as `v`
     * values ascending from `0` to `1`; `null` for one row per column
     * (every developable wall: a cylinder, a cone, a torsal band).
     *
     * One row of triangles per `u`-column holds the chord budget only where
     * the surface is linear in `v` along each column; on a twisted cell the
     * triangles leave the surface by `|S_uv·n̂|·Δu·Δv / 4`. The rows come
     * from `RuledTwistGrid.planRuledRows` at the strip's own columns (fixed
     * by the rails, shared with every face across a rail) and hold the
     * larger of the Boolean chord and the render deviation, the budget the
     * compose converter and the viewport hold the same face to: the chord
     * (1e-6) is out of reach under the density cap for any visible twist,
     * as it is for a curved rail. Settled once, after the rail counts.
     */
    rowsOf(face: Face): readonly number[] | null {
        const hit = this.rowsByFace.get(face.id);
        if (hit !== undefined) return hit;
        let rows: readonly number[] | null = null;
        if (hasStripRails(face) && routesToStrip(this.mesh, face)) {
            const N = this.stripDensityOf(face);
            const a = this.polylineOf(face.surface.railA);
            const b = this.polylineOf(face.surface.railB).slice().reverse();
            if (N >= 2 && a.length === N && b.length === N) {
                const lines = this.rule.rowLines(face, a, b);
                if (lines && lines.length > 2) rows = lines.map((j) => j / (N - 1));
            }
        }
        this.rowsByFace.set(face.id, rows);
        return rows;
    }

    /**
     * The points of a twisted strip's side at `u = side` (`0` or `1`),
     * from `v = 0` (rail A) to `v = 1` (rail B), each with its `v`: the
     * polylines of the loop edges between the two rails, which is what the
     * faces across them read. `null` when the side is not a run of
     * straight edges between the rails' ends (the strip then uses its own
     * rows there).
     */
    sideChainOf(face: Face, side: 0 | 1, a: Vector3, b: Vector3): Array<{ v: number; p: Vector3 }> | null {
        if (!hasStripRails(face)) return null;
        const { railA, railB } = face.surface;
        const loop = this.mesh.getFaceEdges(face, 'outer');
        const ia = loop.indexOf(railA);
        const ib = loop.indexOf(railB);
        if (ia < 0 || ib < 0) return null;
        // u = 1: from rail A's end to rail B's start; u = 0: from rail B's
        // end back to rail A's start (walked from B to A).
        const from = side === 1 ? ia : ib;
        const to = side === 1 ? ib : ia;
        const edges: HalfEdge[] = [];
        for (let k = (from + 1) % loop.length; k !== to; k = (k + 1) % loop.length) {
            if (loop[k] === railA || loop[k] === railB) return null;
            edges.push(loop[k]);
        }
        if (edges.length === 0) return null;
        const pts: Vector3[] = [];
        for (const he of edges) {
            if (he.curve.type !== 'line') return null;
            const poly = this.polylineOf(he);
            for (let j = pts.length === 0 ? 0 : 1; j < poly.length; j++) pts.push(poly[j]);
        }
        if (side === 0) pts.reverse();
        const d = new Vector3().subVectors(b, a);
        const L2 = d.lengthSq();
        if (!(L2 > 0)) return null;
        const chain = pts.map((p) => ({ v: new Vector3().subVectors(p, a).dot(d) / L2, p }));
        chain[0].v = 0;
        chain[chain.length - 1].v = 1;
        for (let k = 1; k < chain.length; k++) if (!(chain[k].v >= chain[k - 1].v)) return null;
        return chain;
    }

    /**
     * The rows of a twisted `ruled-chain` face the core draws, `v` from
     * `0` to `1` (`[0, 1]`: one row); `null` when it is not drawn as a
     * chain ({@link publishChainRails}).
     */
    chainRowsOf(face: Face): readonly number[] | null {
        return this.chainRowsByFace.get(face.id) ?? null;
    }

    /**
     * ADR-100 amendment — publish each twisted `ruled-chain` face's
     * columns on its rails and its rows on its end rulings
     * (`RuledChainSampling.publishChainRims`), after the strips' rails
     * have settled (an edge a strip governs keeps its points) and before
     * any other rim is split.
     */
    private publishChainRails(): void {
        const io = {
            polylineOf: (he: HalfEdge) => this.polylineOf(he),
            isFixed: (he: HalfEdge) => this.stripRails.has(he) || this.rimPolylineByEdge.has(he) || this.polylineOfRaw(he).length !== 2,
            setRimPolyline: (he: HalfEdge, points: Vector3[]) => this.setRimPolyline(he, points),
            columns: this.rule.chainColumns,
            rowLines: this.rule.rowLines,
        };
        for (const face of this.mesh.faces.values()) {
            if (face.surface.kind !== 'ruled-chain' || !isTwistedRuledChain(this.mesh, face)) continue;
            const rows = publishChainRims(this.mesh, face, io);
            if (rows) this.chainRowsByFace.set(face.id, rows);
        }
    }

    /**
     * Publish a twisted strip's rows on its sides: each side that is one
     * straight edge, not a rail of a strip (whose own count governs it)
     * and not already published, gets the strip's row points
     * `S(side, v_r)`, so the face across it (a flat side of a box with a
     * twisted top) meets every one. Runs after the rail counts settle and
     * before the hole rims are split (they are split at the rows too).
     */
    private publishTwistRows(): void {
        for (const face of this.mesh.faces.values()) {
            if (!hasStripRails(face)) continue;
            const rows = this.rowsOf(face);
            if (!rows) continue;
            const { railA, railB } = face.surface;
            const N = this.stripDensityOf(face);
            const a = this.polylineOf(railA);
            const b = this.polylineOf(railB).slice().reverse();
            const loop = this.mesh.getFaceEdges(face, 'outer');
            const ia = loop.indexOf(railA);
            const ib = loop.indexOf(railB);
            if (ia < 0 || ib < 0 || loop.length !== 4) continue;
            for (const side of [1, 0] as const) {
                const he = loop[((side === 1 ? ia : ib) + 1) % 4];
                if (he === railA || he === railB || he.curve.type !== 'line') continue;
                if (this.stripRails.has(he) || this.rimPolylineByEdge.has(he)) continue;
                const base = this.polylineOfRaw(he);
                if (base.length !== 2) continue;
                const i = side === 1 ? N - 1 : 0;
                const inner = rows.slice(1, -1).map((v) => pointOnRuling(a[i], b[i], v));
                if (side === 0) inner.reverse();
                this.setRimPolyline(he, [base[0], ...inner, base[1]]);
            }
        }
    }

    /** ADR-026 §G — a `trimmed-rail` face's surface on this pass's `u`-grid
     * (the Boolean chord budget, under the same density clamp as a strip),
     * cut into rows where it twists.
     * ADR-108 K4 — also a tangent developable over a cubic Bézier, which is
     * a rail pair ({@link tdFrameOf}). */
    railFrameOf(face: Face): RailFrame | null {
        if (face.surface.kind === 'tangent-developable') return this.tdFrameOf(face);
        if (face.surface.kind !== 'trimmed-rail') return null;
        if (isFlatTrimmedRail(face)) return null; // planar: {@link isFlatTrimmedRail}
        let frame = this.railFrameByFace.get(face.id);
        if (!frame) {
            // ONE frame per rail pair: the pieces of one wall a cut left
            // (each carrying its own copy of the pair) share their rims, so
            // they must cut them at the same columns and rows, and read the
            // samples one of them made at the `(u, v)` it made them at
            // (`RailFrame.uvOfSample`).
            const sig = railPairSignature(face.surface.rails);
            frame = this.railFrameByRails.get(sig);
            if (!frame) {
                const N = this.rule.railColumns(face.surface.rails, this.mesh);
                // Cut into rows where the surface does not unroll, at the
                // budget the strips' rows hold ({@link rowsOf}).
                frame = planRailFrame(
                    face.surface.rails, N, this.rule.railRowDeviation(face.surface.rails), this.rule.railRows,
                    this.rule.maxColumns,
                );
                this.railFrameByRails.set(sig, frame);
            }
            this.railFrameByFace.set(face.id, frame);
        }
        return frame;
    }

    /** Faces {@link tdFrameOf} has answered `null` for. */
    private readonly noTdFrame = new Set<string>();

    /**
     * ADR-108 K4 — a tangent developable over a cubic Bézier as the rail
     * pair it is (`GridSurface.tangentDevelopableRails`), wound so the
     * face's outer loop runs counter-clockwise in `(u, v)`. Its columns are
     * the samples of its two `s`-boundary edges, which the strip
     * unification gave one count ({@link tdRailEdges}), so the strips
     * beside it (an extruded slab's walls) share every rim point.
     */
    private tdFrameOf(face: Face): RailFrame | null {
        if (face.surface.kind !== 'tangent-developable' || this.noTdFrame.has(face.id)) return null;
        let frame = this.railFrameByFace.get(face.id);
        if (frame) return frame;
        let rails = tangentDevelopableRails(face.surface);
        if (!rails || !face.outerLoop) { this.noTdFrame.add(face.id); return null; }
        const edges = tdRailEdges(this.mesh, face);
        const N = edges
            ? this.countOf(edges[0])
            : this.rule.railColumns(rails, this.mesh);
        const pts: Vector3[] = [];
        for (const he of this.mesh.getFaceEdges(face, 'outer')) {
            const s = this.polylineOf(he);
            for (let i = 0; i + 1 < s.length; i++) pts.push(s[i]);
        }
        if (pts.length < 3) { this.noTdFrame.add(face.id); return null; }
        if (uvSignedArea(loopUV(rails, pts)) < 0) rails = flipRailPair(rails);
        frame = makeRailFrame(rails, N);
        this.railFrameByFace.set(face.id, frame);
        return frame;
    }

    /** ADR-108 K4 — the cells of a grid-kind (or `trimmed-patch`) face this
     * pass emits it on: even lines for the chord budget, plus the samples
     * of any strip beside it along a domain side. `null` for a face that
     * goes another way. */
    gridFrameOf(face: Face): { g: GridSurfaceValue; uGrid: number[]; vGrid: number[] } | null {
        const hit = this.gridFrameByFace.get(face.id);
        if (hit !== undefined) return hit;
        let frame: { g: GridSurfaceValue; uGrid: number[]; vGrid: number[] } | null = null;
        const g = gridSurfaceOfFace(face);
        if (g && !this.railFrameOf(face) && face.outerLoop) {
            const loops: HalfEdge[][] = [this.mesh.getFaceEdges(face, 'outer')];
            for (let li = 0; li < face.innerLoops.length; li++) loops.push(this.mesh.getFaceEdges(face, li));
            const extra = fixedSideLines(g, loops, (he) => this.polylineOf(he), (p) => p, (he) => this.edgeIsFixed(he));
            const lines = this.rule.gridLines(this.mesh, face, g, extra);
            frame = { g, ...lines };
        }
        this.gridFrameByFace.set(face.id, frame);
        return frame;
    }

    private readonly gridFrameByFace = new Map<string, { g: GridSurfaceValue; uGrid: number[]; vGrid: number[] } | null>();

    /** An edge whose samples a strip across it has fixed. */
    private edgeIsFixed(he: HalfEdge): boolean {
        const f = he.twin?.face;
        return !!f && (routesToStrip(this.mesh, f) || !!this.tdFrameOf(f));
    }

    /**
     * ADR-108 K4 — the rim pass for grid-kind faces: each rim edge split at
     * the face's cell lines, recorded on the EDGE so the face across reads
     * the same points. An edge a strip has fixed is left alone (its
     * samples are cell lines already, {@link gridFrameOf}).
     */
    private splitGridRims(): void {
        for (const face of this.mesh.faces.values()) {
            const frame = gridSurfaceOfFace(face) ? this.gridFrameOf(face) : null;
            if (!frame) continue;
            const loops: Array<'outer' | number> = ['outer', ...face.innerLoops.map((_, i) => i)];
            const own = new Map<Vector3, UvPoint>(); this.mintedUVByFace.set(face.id, own);
            for (const loop of loops) {
                const edges = this.mesh.getFaceEdges(face, loop);
                const split = memoGridRimSplit(face, loop, frame, edges, (he) => this.polylineOf(he), (he) => this.edgeIsFixed(he),
                    () => {
                        const minted = new Map<Vector3, UvPoint>();
                        const out = splitGridRim<Vector3>(
                            frame.g, edges,
                            (he) => this.polylineOf(he), (p) => p,
                            (point, uv) => { minted.set(point, uv); return point; },
                            (he) => this.edgeIsFixed(he),
                            frame.uGrid, frame.vGrid,
                        );
                        return { out, minted };
                    });
                for (const [point, uv] of split.minted) own.set(point, uv);
                for (const [he, points] of split.out) this.setRimPolyline(he, points);
            }
        }
    }

    /**
     * ADR-026 §G — the tier-3 rim pass for `trimmed-rail` faces. Such a
     * face is triangulated per `u`-column of its own surface (per cell,
     * where it has rows), which cuts its rim at every column and row it
     * crosses; those crossings are recorded on
     * the EDGE here, before anything is emitted, so the face across each
     * rim edge reads the same points. A strip face across an edge keeps
     * its rail samples as they are (its own grid is fixed by them).
     */
    private splitTrimmedRailRims(): void {
        for (const face of this.mesh.faces.values()) {
            const frame = this.railFrameOf(face);
            if (!frame) continue;
            const loops: Array<'outer' | number> = ['outer', ...face.innerLoops.map((_, i) => i)];
            for (const loop of loops) {
                const split = splitLoopRim<Vector3>(
                    frame, this.mesh.getFaceEdges(face, loop),
                    (he) => this.polylineOf(he), (p) => p,
                    (u, v) => frame.at(u, v),
                    // A curved strip across the edge keeps its own rail
                    // samples — unless it is the wall of a bump standing ON
                    // this face (slice 4): that wall is emitted from these
                    // very samples, lifted (`publishBumpStack`).
                    (he) => !!he.twin?.face && routesToStrip(this.mesh, he.twin.face)
                        && !isBumpWallOn(he.twin.face, face),
                    (he) => !this.rimPolylineByEdge.has(he),
                );
                for (const [he, points] of split) this.setRimPolyline(he, points);
            }
            for (let li = 0; li < face.innerLoops.length; li++) {
                for (const he of this.mesh.getFaceEdges(face, li)) this.publishBumpStack(he, face, frame);
            }
        }
    }

    /**
     * ADR-026 §G slice 4 — the lifted rims of a bump stack standing on a
     * `trimmed-rail` host's hole edge `he`: each wall's far rail is the
     * near rail's own point list, every point moved along the host's front
     * normal to that rail's offset (the wall's rungs are normal segments,
     * rule 7d). The wall and the cap across each rim then read one list.
     */
    private publishBumpStack(he: HalfEdge, host: Face, frame: RailFrame): void {
        let near: HalfEdge | null = he.twin;
        for (let hop = 0; near && hop < 64; hop++) {
            const wall = near.face;
            if (!wall || !isBumpWallOn(wall, host) || !hasStripRails(wall)) return;
            const { railA, railB } = wall.surface;
            const far = railA === near ? railB : railB === near ? railA : null;
            if (!far || far.curve.type !== 'surface-trim' || near.curve.type !== 'surface-trim') return;
            const dOffset = (far.curve.offset ?? 0) - (near.curve.offset ?? 0);
            const lifted = this.polylineOf(near).map((p) => {
                const uv = projectToRailPair(frame.rails, p);
                return p.clone().addScaledVector(railPairNormal(frame.rails, uv.u, uv.v), dOffset);
            });
            // The far rail walks the ring the other way.
            this.setRimPolyline(far, lifted.reverse());
            near = far.twin;
        }
    }

    /**
     * The shared sample count for `he`'s edge (≥ 2 for any edge with a
     * twin; 1 for a boundary half-edge whose origin can't be resolved).
     */
    countOf(he: HalfEdge): number {
        const hit = this.countByEdge.get(he);
        if (hit !== undefined) return hit;
        const n = this.baseCount(he);
        this.setCount(he, n);
        return n;
    }

    /**
     * The densified polyline for `he`, from its origin to its
     * destination inclusive, at the edge's shared density. Read-only:
     * the same array (or its reverse) is served to the neighboring
     * face.
     */
    polylineOf(he: HalfEdge): readonly Vector3[] {
        const rim = this.rimPolylineByEdge.get(he);
        if (rim) return rim;
        return this.polylineOfRaw(he);
    }

    /**
     * The polyline WITHOUT any tier-3 rim augmentation — what the
     * trimmed strip feeds its own `(u, v)` hole rings. The strip must
     * see the un-split ring: re-introducing the crossings as ring
     * vertices changes its `earcut` input, which both multiplies the
     * triangle count and puts ring vertices ON the column lines where
     * they T-junction against the neighboring column's pieces.
     */
    polylineOfRaw(he: HalfEdge): readonly Vector3[] {
        const hit = this.polylineByEdge.get(he);
        if (hit) return hit;
        const twin = he.twin;
        if (twin) {
            const twinPolyline = this.polylineByEdge.get(twin);
            if (twinPolyline) {
                // Serve the reverse of the twin's array so both faces
                // reference the identical points — no `1 − u` re-
                // evaluation and therefore no last-bit divergence.
                const reversed = twinPolyline.slice().reverse();
                this.polylineByEdge.set(he, reversed);
                return reversed;
            }
        }
        const n = this.countOf(he);
        const polyline = n < 2
            // No resolvable origin (a boundary half-edge) — the
            // destination alone, matching `tessellateHalfEdge`.
            ? [he.vertex.position.clone()]
            // Off the seam spans at a curve's ends: each is one point, and
            // a share of the samples there would pile copies of it there.
            : sampleHalfEdgeUniform(he, n, this.mesh, true);
        this.polylineByEdge.set(he, polyline);
        return polyline;
    }

    /**
     * The strip density for a ruled / developable-bezier face: the
     * unified count its two rails share. Returns 0 when the face
     * carries no rail pair.
     */
    stripDensityOf(face: Face): number {
        if (!hasStripRails(face)) return 0;
        return this.countOf(face.surface.railA);
    }

    /**
     * Where to put the `u` seam of a holed CLOSED band (a monogon /
     * full-circle wall), as a whole number of grid columns — see
     * {@link ../math/ClosedBandSeam.ts}. `null` means no placement misses
     * every hole ring, which is the surviving `closed-band-wall`
     * rejection.
     *
     * Memoized per face because both the tier-3 rim split (which runs in
     * the constructor) and the emission path need the SAME answer: they
     * both work in the rotated domain, and disagreeing about where its
     * origin sits would put the rim points the neighbor reads at
     * different `u` columns than the band's own clipping uses.
     */
    seamShiftOf(face: Face): number | null {
        const memo = this.seamShiftByFace.get(face.id);
        if (memo !== undefined) return memo;
        const shift = this.computeSeamShift(face);
        this.seamShiftByFace.set(face.id, shift);
        return shift;
    }

    private computeSeamShift(face: Face): number | null {
        if (!hasStripRails(face)) return null;
        const N = this.countOf(face.surface.railA);
        if (N < 2 || this.countOf(face.surface.railB) !== N) return null;
        const rings: number[][] = [];
        for (let li = 0; li < face.innerLoops.length; li++) {
            const ring: number[] = [];
            for (const he of this.mesh.getFaceEdges(face, li)) {
                // Descriptor `(u, v)` for a developed ring (ADR-026 4c-4 —
                // `u` unwrapped; `resolveSeamShift` wraps it), the rail-pair
                // inverse otherwise.
                const rim = this.rimUVOf(he, face);
                // An un-invertible rim is not this pass's to report —
                // the emission path raises the typed rejection.
                if (rim.failed) return null;
                const start = ring.length === 0 ? 0 : 1;
                for (let j = start; j < rim.uv.length; j++) ring.push(rim.uv[j][0]);
            }
            rings.push(ring);
        }
        const clear = resolveSeamShift(rings, N - 1);
        // (A host cut in rows as well, one that twists, keeps the refusal.)
        if (clear !== null || this.rule.refineForSeams || this.rowsOf(face) !== null) return clear;
        // The openings leave no ruling clear and this rule
        // takes no finer columns (the Boolean's, at its density cap): the
        // seam runs through one opening, cut there by the triangulation.
        const through = resolveSeamThroughRings(rings, N - 1);
        if (!through) return null;
        this.seamRingByFace.set(face.id, through.rings);
        return through.shift;
    }

    /**
     * The inner loops of a closed band that its seam runs through (see
     * {@link seamShiftOf}): empty when the seam misses every loop.
     */
    seamRingsOf(face: Face): readonly number[] {
        if (this.seamShiftOf(face) === null) return [];
        return this.seamRingByFace.get(face.id) ?? [];
    }

    /**
     * The `(u, v)` of every sample of `he`'s shared densification
     * ({@link polylineOfRaw} — same count, same order) on the rail host
     * `host`, in the host's OWN frame (not seam-shifted).
     *
     * **The descriptor fast path (ADR-026 4c-4).** A `developed-arc` trim
     * on `host` carries its ring as a circle in the host's development, so
     * its `(u, v)` is read straight off the descriptor at the very curve
     * parameters its polyline was sampled at — no `projectPointToRuledUV`
     * inversion, so no inversion failure, and `u` comes back UNWRAPPED
     * about the center (a ring across a closed band's seam is contiguous;
     * consumers wrap it). Every other rim edge is inverted sample by
     * sample, exactly as before this path existed.
     *
     * Memoized per EDGE: the face across the rim (the host-patch disc, or
     * the outer disc of a nested decal) is served the reverse of the same
     * array, so the two sides triangulate the identical `(u, v)` numbers
     * and their rim crossings agree bitwise.
     */
    rimUVOf(he: HalfEdge, host: Face): RimUV {
        const hit = this.rimUVByEdge.get(he);
        if (hit && hit.host === host) return hit.rim;
        const twin = he.twin;
        if (twin) {
            const t = this.rimUVByEdge.get(twin);
            if (t && t.host === host && !t.rim.failed) {
                const rim: RimUV = { ...t.rim, uv: t.rim.uv.slice().reverse() };
                this.rimUVByEdge.set(he, { host, rim });
                return rim;
            }
        }
        const rim = this.computeRimUV(he, host);
        this.rimUVByEdge.set(he, { host, rim });
        return rim;
    }

    private computeRimUV(he: HalfEdge, host: Face): RimUV {
        const lifted = this.liftedRimUV(he, host);
        if (lifted) return lifted;
        const samples = this.polylineOfRaw(he);
        const c = he.curve;
        if (isIntrinsicCircleTrim(c) && c.hostFaceId === host.id && he.twin && samples.length >= 2) {
            const n = samples.length;
            const forward = developedTrimWalksForward(he, c, host);
            const ts: number[] = [];
            for (let i = 0; i < n; i++) {
                const t = i / (n - 1);
                ts.push(forward ? t : 1 - t);
            }
            const uv: UvPoint[] = requireDevelopedArcImpl(c).developedArcUVAt(c, host, ts);
            // A self-loop's `t = 1` sample is its `t = 0` sample (its
            // polyline snaps both to the one vertex), but the descriptor
            // evaluates `sin 2π ≈ −2.4e-16`, not 0. Pin the closing sample
            // to the opening one: the ring is de-duplicated by whichever
            // face walks it, and the host (reverse walk) and the disc
            // (forward walk) would otherwise keep DIFFERENT representatives
            // of the same rim point.
            if (twinIsSelf(he)) uv[n - 1] = uv[0];
            else {
                uv[0] = this.sharedCorner(he.twin.vertex, host, uv[0]);
                uv[n - 1] = this.sharedCorner(he.vertex, host, uv[n - 1]);
            }
            return { uv, residual: 0, failed: false, fromDescriptor: true };
        }
        const uv: UvPoint[] = [];
        let residual = 0;
        let failed = false;
        for (const p of samples) {
            const inv = projectPointToRuledUV(p, host);
            if (!inv) { failed = true; break; }
            const d = Math.sqrt(inv.distSq);
            if (d > residual) residual = d;
            uv.push([inv.u, inv.v]);
        }
        return { uv, residual, failed, fromDescriptor: false };
    }

    /**
     * The one `(u, v)` every circle arc ending at `v` on `host` has there:
     * the first arc's. A circle cut by another keeps the vertex it was
     * drawn from, where two of its arcs meet, and each inverts the
     * development for itself: on a wall that unrolls numerically (an
     * oblique cylinder) two inputs a last bit apart come back 1e-11 apart,
     * and the faces either side of the rim, walking it opposite ways, each
     * kept the other arc's. Arcs on different turns of a closed band keep
     * their own.
     */
    private sharedCorner(v: Vertex, host: Face, uv: UvPoint): UvPoint {
        let corners = this.cornerUV.get(host);
        if (!corners) this.cornerUV.set(host, (corners = new Map()));
        const at = corners.get(v);
        if (!at) corners.set(v, uv);
        return at && Math.abs(at[0] - uv[0]) <= PARAM_RESOLUTION && Math.abs(at[1] - uv[1]) <= PARAM_RESOLUTION ? at : uv;
    }

    /**
     * ADR-026 4c-7 — the rim `(u, v)` of a bump wall's LIFTED rail (rail
     * B, or its twin on the cap), taken from the wall's rail A: the lift
     * runs along the host normal, so the two rims are the same `(u, v)`
     * list, rail B walking it the other way (the ruled pairing
     * `A(u) ↔ B(1 − u)`). `pushBumpWallFace` evaluates its top row from
     * rail A's numbers; reading the cap's boundary off rail B's own
     * descriptor instead re-evaluated the circle at `1 − t` for `t` and
     * left rim points a last bit apart from the wall's. One source
     * shares them bitwise.
     * Recurses down a stack of bumps to the host's hole ring. `null` when
     * `he` is not a lifted rail on `host` (the caller computes its own).
     */
    private liftedRimUV(he: HalfEdge, host: Face): RimUV | null {
        if (he.curve.type !== 'surface-trim' || he.curve.hostFaceId !== host.id) return null;
        for (const [rail, reverse] of [[he, true], [he.twin, false]] as const) {
            const wall = rail?.face;
            if (!rail || !wall || wall === host || !isTrimRailWall(wall) || !hasStripRails(wall)) continue;
            const { railA, railB } = wall.surface;
            if (railB !== rail || railA.curve.type !== 'surface-trim' || railA.curve.hostFaceId !== host.id) continue;
            const base = this.rimUVOf(railA, host);
            if (base.failed || base.uv.length !== this.polylineOfRaw(he).length) return null;
            return { ...base, uv: reverse ? base.uv.slice().reverse() : base.uv.slice() };
        }
        return null;
    }

    /**
     * The trimmed-strip frame of a HOLED curved rail host: its settled
     * strip density, its (seam-rotated) rail samples, its orientation and
     * its one surface evaluator. Built once per host and shared by the
     * host strip AND every `host-patch` face lying on it (ADR-026 4c-4),
     * so a patch is triangulated in exactly the frame, on exactly the
     * `u`-grid, and through exactly the evaluator the host's hole is.
     *
     * @throws {BooleanTessellationRejection} (naming the host) when the
     *         host cannot be framed — the same typed rejections, in the
     *         same order, the holed strip always raised.
     */
    trimFrameOf(host: Face): TrimFrame {
        const hit = this.trimFrameByFace.get(host.id);
        if (hit) return hit;
        const frame = buildTrimFrame(host, this);
        this.trimFrameByFace.set(host.id, frame);
        return frame;
    }

    /**
     * A holed closed band whose openings leave no column line between
     * them for its seam (`closed-band-wall`: eight windows round a
     * cylinder, a few hundredths of a turn apart) takes finer columns,
     * doubled until one falls in a gap, under the rule's `refineForSeams`
     * and its column cap. The Boolean's rule refuses the band instead.
     */
    private placeClosedBandSeams(): void {
        if (!this.rule.refineForSeams) return;
        for (let round = 0; round < 12; round++) {
            let changed = false;
            for (const face of this.mesh.faces.values()) {
                if (face.innerLoops.length === 0 || !hasStripRails(face) || !isClosedBand(face)) continue;
                if (!routesToStrip(this.mesh, face)) continue;
                if (this.seamShiftOf(face) !== null) continue;
                // An opening that does not invert is no seam's to place.
                const rings = face.innerLoops.flatMap((_, li) => this.mesh.getFaceEdges(face, li));
                if (rings.some((he) => this.rimUVOf(he, face).failed)) continue;
                const { railA, railB } = face.surface;
                const N = this.countOf(railA);
                const n = Math.min(2 * N - 1, this.rule.maxColumns);
                if (n <= N) continue;
                this.setCount(railA, n);
                this.setCount(railB, n);
                changed = true;
            }
            if (!changed) return;
            this.seamShiftByFace.clear();
            this.seamRingByFace.clear();
            this.unifyStripRails();
        }
    }

    /** Record `n` on both members of `he`'s twin pair. */
    private setCount(he: HalfEdge, n: number): void {
        this.countByEdge.set(he, n);
        if (he.twin) this.countByEdge.set(he.twin, n);
        // A count change invalidates any polyline already cached for
        // this edge (only reachable during the constructor's fixpoint,
        // before any emission has run).
        this.polylineByEdge.delete(he);
        if (he.twin) this.polylineByEdge.delete(he.twin);
    }

    /**
     * Tier 1: the edge's own adaptive count under the chord budget,
     * capped above. NOT clamped from below — raising every straight
     * edge to the strip minimum would multiply a polyhedron's BSP input
     * for no gain.
     *
     * The adaptive polyline is built only to be counted (a tight chord
     * against a meter-scale arc produces thousands of samples that the
     * cap then discards down to `MAX + 1`). That transient is deliberate
     * — deriving the count from the sag formula directly would fork
     * `tessellateHalfEdge`'s per-curve-kind logic — and it is paid once
     * per curved EDGE per Boolean call, which is the same order the strip
     * path already paid per rail. Straight edges short-circuit at 2.
     */
    private baseCount(he: HalfEdge): number {
        return this.rule.edgeCount(he, this.mesh);
    }

    /**
     * Record the tier-3 rim polyline for `he`'s edge. The twin is given
     * the reverse, so the face across the rim references the identical
     * points. The base polyline and the counts are left untouched — the
     * strip still reads those via {@link polylineOfRaw}.
     */
    private setRimPolyline(he: HalfEdge, points: Vector3[]): void {
        this.rimPolylineByEdge.set(he, points);
        if (he.twin) {
            this.rimPolylineByEdge.set(he.twin, points.slice().reverse());
        }
    }

    /** Tier 3: split hole-ring edges at the strip's `u`-column
     * boundaries (see {@link splitHoleRingEdgesAtColumns}). Runs after
     * the rail unification, because the column grid is derived from the
     * settled strip density. */
    private splitHoleRingsAtColumns(): void {
        for (const face of this.mesh.faces.values()) {
            if (face.innerLoops.length === 0) continue;
            if (!routesToStrip(this.mesh, face)) continue;
            splitHoleRingEdgesAtColumns(
                this.mesh, face, this,
                (he, points) => this.setRimPolyline(he, points),
            );
        }
    }

    /** Tier 2: raise both rails of every strip face to their shared
     * density, iterated to a fixpoint (a rail may belong to two strip
     * faces). */
    private unifyStripRails(): void {
        const stripFaces: Face[] = [];
        // ADR-108 K4 — a tangent developable over a cubic Bézier's two
        // `s`-boundary edges are its rails (`tdFrameOf`).
        const tdPairs: Array<[HalfEdge, HalfEdge, Face]> = [];
        for (const face of this.mesh.faces.values()) {
            if (routesToStrip(this.mesh, face)) stripFaces.push(face);
            else if (face.surface.kind === 'tangent-developable' && tangentDevelopableRails(face.surface)) {
                const e = tdRailEdges(this.mesh, face);
                if (e) tdPairs.push([e[0], e[1], face]);
            }
        }
        if (stripFaces.length === 0 && tdPairs.length === 0) return;
        for (const face of stripFaces) {
            if (!hasStripRails(face)) continue;
            for (const rail of [face.surface.railA, face.surface.railB]) {
                this.stripRails.add(rail);
                if (rail.twin) this.stripRails.add(rail.twin);
            }
        }
        // A tangent developable's rails are settled here too.
        for (const [a, b] of tdPairs) {
            for (const rail of [a, b]) {
                this.stripRails.add(rail);
                if (rail.twin) this.stripRails.add(rail.twin);
            }
        }
        // Counts only increase and are capped at MAX + 1, so the
        // fixpoint is reached in at most that many rounds; the face
        // count is the tighter practical bound.
        const maxRounds = stripFaces.length + tdPairs.length + 1;
        const pairs: Array<[HalfEdge, HalfEdge, Face]> = [
            ...stripFaces.filter(hasStripRails).map((f) => [f.surface.railA, f.surface.railB, f] as [HalfEdge, HalfEdge, Face]),
            ...tdPairs,
        ];
        const { minColumns, maxColumns } = this.rule;
        for (let round = 0; round < maxRounds; round++) {
            let changed = false;
            for (const [railA, railB, face] of pairs) {
                let n = Math.max(this.countOf(railA), this.countOf(railB), this.rule.twistColumns(face, railA, railB, this.mesh));
                if (n < minColumns) n = minColumns;
                if (n > maxColumns) n = maxColumns;
                if (this.countOf(railA) !== n) {
                    this.setCount(railA, n);
                    changed = true;
                }
                if (this.countOf(railB) !== n) {
                    this.setCount(railB, n);
                    changed = true;
                }
            }
            if (!changed) return;
        }
    }
}

// ---------------------------------------------------------------------------
// The grid rim split, kept across builds of the sampler
// ---------------------------------------------------------------------------

/** One loop's split: each changed half-edge's samples, as references into the input (`[edge, sample]`) or a minted point. */
interface GridRimSplitMemo {
    key: string;
    out: Array<[number, Array<[number, number] | Vector3>]>;
    minted: Array<[Vector3, UvPoint]>;
}

const gridRimSplits = new WeakMap<Face, Map<string, GridRimSplitMemo>>();
const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
function objectId(o: object): number {
    let id = objectIds.get(o);
    if (id === undefined) objectIds.set(o, (id = nextObjectId++));
    return id;
}

/**
 * {@link splitGridRim} for one loop of a grid face, kept from the last
 * build of a sampler while everything it reads is the same: the surface
 * (by identity: a grid surface is not changed in place), the cell lines,
 * and each loop edge's id, curve (by identity), whether a strip across it
 * fixed it, and its samples going in, point for point. The split projects
 * every cell-line crossing of every rim onto the surface by Newton–Raphson
 * refinement, most of a curved part's sampler build (NIST CTC 02: 1.2 of
 * 1.3 s), and an edit leaves most faces' rims as they were.
 *
 * A kept split hands back the samples it took in as the objects passed in
 * now (points are read by identity downstream: the face's minted `(u, v)`),
 * and the points it minted as the same objects as before, with their
 * `(u, v)`.
 */
function memoGridRimSplit(
    face: Face,
    loop: 'outer' | number,
    frame: { g: GridSurfaceValue; uGrid: readonly number[]; vGrid: readonly number[] },
    edges: readonly HalfEdge[],
    samplesOf: (he: HalfEdge) => readonly Vector3[],
    fixed: (he: HalfEdge) => boolean,
    split: () => { out: Map<HalfEdge, Vector3[]>; minted: Map<Vector3, UvPoint> },
): { out: Map<HalfEdge, Vector3[]>; minted: Iterable<[Vector3, UvPoint]> } {
    const per = edges.map(samplesOf);
    const parts: Array<string | number> = [objectId(frame.g), frame.uGrid.join(), frame.vGrid.join()];
    edges.forEach((he, e) => {
        parts.push(he.id, objectId(he.curve), fixed(he) ? 1 : 0, per[e].length);
        for (const p of per[e]) parts.push(p.x, p.y, p.z);
    });
    const key = parts.join(',');
    let byLoop = gridRimSplits.get(face);
    if (!byLoop) gridRimSplits.set(face, (byLoop = new Map()));
    const hit = byLoop.get(String(loop));
    if (hit && hit.key === key) {
        const out = new Map<HalfEdge, Vector3[]>();
        for (const [e, refs] of hit.out) out.set(edges[e], refs.map((r) => (Array.isArray(r) ? per[r[0]][r[1]] : r)));
        return { out, minted: hit.minted };
    }
    const fresh = split();
    const at = new Map<Vector3, [number, number]>();
    per.forEach((samples, e) => samples.forEach((p, i) => { if (!at.has(p)) at.set(p, [e, i]); }));
    const out: GridRimSplitMemo['out'] = [];
    for (const [he, points] of fresh.out) {
        out.push([edges.indexOf(he), points.map((p) => (fresh.minted.has(p) ? p : at.get(p) ?? p))]);
    }
    byLoop.set(String(loop), { key, out, minted: [...fresh.minted] });
    return fresh;
}
