import { editLane } from './EditLane';
import { FaceLoopCorruption, refuseZeroLengthEdge } from './DegeneracyErrors';
import { MeshHistoryRecords } from './MeshHistoryRecords';
import { newEntityId, randomUuid } from './EntityId';
import { Vector3 } from '../math/linear';
import { SpatialIndex } from '../spatial/SpatialIndex';
import type { IGeometryKernel, KernelBoundingBox } from '../IGeometryKernel';
import { meshBoundingBox } from './MeshBoundingBox';
import { toVector3, toVector3s, type Vec3Like, type Vec3Out } from '../math/Vec3Like';
import { LINE_CURVE, isArc, isBezier, type EdgeCurve, type ArcCurve, type BezierCurve, type EllipseCurve, type RationalBezierCubic, type SurfaceTrim } from './EdgeCurve';
import { ellipseFoci, pointOnEllipse } from '../math/EllipseMath';
import type { NurbsCurveCubic } from '../math/NurbsMath';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import {
    JournalMap,
    JournaledFace,
    JournaledHalfEdge,
    JournaledVertex,
    KernelJournal,
    insertionSerial,
    entityMap,
    newHalfEdge,
    newVertex,
    type JournalReader,
} from './KernelJournal';
import type { ParametricTrimCurve } from './ParametricTrim';
import type { CreaseMark } from '../folding/CreaseMark';
import type { CurvedFoldRecord } from './CurvedFoldRecord';
import type { TagSet } from '../tags/TagSet';
import { hasRails, type FaceSurface } from './FaceSurface';
import type { RecognizedSurface } from './RecognizedSurface';
import type { FaceSource } from './FaceSource';
import { meshToJSON, meshFromJSON, indexEdgesAndFaces, fitSpatialIndex } from './HalfEdgeMeshIO';
import { findEdgeAtPoint, nearestPointOnEdge } from './MeshEdgePick';
import { invalidateFaceSimpleCacheAtVertex, isFaceOuterLoopSimple, isLoopSimple } from './MeshFaceSimple';
import { fillHole, punchHole } from './MeshHoles';
import { computePathNormal } from './MeshNormals';
import { countConnectedComponents, getConnectedComponent } from './MeshConnectivity';
import { orientFreeWireCornersForClosure } from './FreeWireCorner';
import { deleteEntitiesFrom } from './MeshDelete';
import { linkEdgePairAtVertex } from './VertexFanSort';
import type { DuplicateEntitiesMap } from './DuplicateEntities';
import { arcMidpoint } from '../math/ArcMath';
import type { RulingFamily } from '../math/BezierMath';
import { activeWeldTolerance } from './Cutter';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { curvedEdgeOpsOrNull, halfEdgeCurveMidpoint, edgeDrawPolyline, type BezierKindCurve, isFreeformCurve } from './CurvedEdgeGeometry';
import { curveIntersectionSolverOrNull } from '../math/CurveIntersection';
import { cloneEntityLineage, type EntityLineage } from '../lineage';
// Debug logging gate — extracted to `HalfEdgeDebug.ts` so carved-out kernel modules (`FaceDetection.ts`, …) share
// it without a runtime import cycle. Default OFF; flip via
// `window.__HALFEDGE_DEBUG__ = true` or `VITE_HALFEDGE_DEBUG=true`.
import { halfEdgeDebug } from './HalfEdgeDebug';
import { collectVertexFans, halfEdgesOfEdge } from './RadialRingCore';
import { detachWire } from './VertexRing';
import { CurvedEdgeIndexBook } from './CurvedEdgeIndexBook';
import type { ImprintMonogonResult } from './ImprintMonogon';
import { facesAroundVertexRegion, rebuildFaceRegion, traceRegionCycle } from './FaceRegion';
import { detectFacePair as detectFacePairImpl, detectFromArrangement } from './FaceDetection';
// The builders load with the tools that call them (`CurvedSurfaceBuildersCore.ts`).
import { requireCurvedSurfaceBuilders } from './CurvedSurfaceBuildersCore';
import {
    pointInFaceTrimmedTriState as pointInFaceTrimmedTriStateImpl,
    isFaceOuterLoopPlanar as isFaceOuterLoopPlanarImpl,
    projectPointToRuledUV as projectPointToRuledUVImpl,
} from './PointLocation';
import { FACE_PLANARITY } from '../math/tolerances/halfEdge';
import { deviationOf } from './RenderDeviation';
import { markCarried } from './CreationTags';

// --- Interfaces ---

/**
 * A directed half of an undirected edge. Twinned half-edges form the full edge; `next` chains form face/boundary loops.
 *
 * @since 2025-Q4
 * @stability stable
 * @public
 */
export interface HalfEdge {
    /** The half-edge's id. Never reused within a mesh. */ id: string;
    /** The vertex this half-edge points to. */ vertex: Vertex;
    /** The opposite half-edge of the same edge, running the other way. */ twin: HalfEdge | null;
    /** The next half-edge around this half-edge's face loop, or `null` on a wire. */ next: HalfEdge | null;
    /** The previous half-edge around this half-edge's face loop, or `null` on a wire. */ prev: HalfEdge | null;
    /**
     * ADR-109 — the vertex ring, stored apart from the face loops.
     *
     * The next OUTGOING half-edge from this half-edge's origin vertex
     * (`twin.vertex`), in ring order. The order is the one the threaded
     * loops give today: `h.rotationNext === h.twin.next`, so walking
     * `h, h.rotationNext, h.rotationNext.rotationNext, …` visits a
     * vertex's outgoing half-edges in the same sequence as the classic
     * `h → h.twin.next` walk (clockwise in the ADR-053 sector sort's
     * counter-clockwise `final` order: each step goes to the
     * PREVIOUS entry of that order).
     *
     * Since phase 4 a wire (no face on either side: a slit or bridge
     * inside a face, a line through a solid, a free wire) is in the ring
     * and in no `.next` chain, so the ring and the threading differ by
     * exactly those wires; validator rule 25 checks the rest agree. `null`
     * when the ring has no successor.
     */
    rotationNext: HalfEdge | null;
    /**
     * ADR-110 — the radial ring: the faces around this half-edge's edge.
     *
     * An edge is one or more USES; a use is a twin pair (`h`, `h.twin`),
     * each half with a face or a free side. Where three or more faces meet
     * on an edge, it has more than one use, and `radialNext` links the
     * face-bearing half-edges of every use in the order their faces are
     * met turning about the edge (ADR-110 D1/D2).
     *
     * `null` means the edge has ONE use, which is every edge until ADR-110
     * phase 4: the ring is then implicit (`twin` when both halves have a
     * face, `h` alone when only `h` has one, no ring on a free half).
     * Read it through `RadialRing.radialNextOf`, which supplies that
     * default. A free half-edge (`face === null`) is in no ring and stores
     * `null` even on an edge with more than one use. Saved only where
     * non-null (ADR-110 D9); validator rule 29 checks a stored ring.
     */
    radialNext: HalfEdge | null;
    /** The face this half-edge bounds, or `null` when no face lies on this side. */ face: Face | null;
    /** Whether the edge is soft: drawn as a smooth fold between its faces rather than as a crease. */ isSoft?: boolean;
    /** The edge's curve. A straight edge carries the shared line curve. */ curve: EdgeCurve;
    /**
     * Authoring provenance. Stamped by the modeling tools' commit path: the authoring camera
     * (a drawing-plane `Camera` id, or `'world'`), the authoring
     * operation id, and — when the edge was traced along construction /
     * projected geometry — the `tracedFrom` source ids. Both halves of a
     * twinned pair carry the same record. Absent on untraced /
     * pre-Phase-5 edges (absence ≡ no recorded provenance). Serialized
     * omit-when-absent by `HalfEdgeMeshIO`, so `SnapshotCommand`
     * undo/redo and save/load carry it for free. Data substrate only
     * (ADR-010): the kernel never reads it.
     */
    lineage?: EntityLineage;
    /**
     * A sheet's edge drawn along an edge of a solid (decision
     * 2026-10-14, ADR-034 amendment; `SheetOnSharedEdge.ts`): the id of
     * the solid's half-edge running the same way along that edge when the
     * sheet closed. Saved omit-when-absent, carried by undo/redo, re-pointed
     * by a copy that copies that edge too and dropped otherwise. Nothing
     * reads it yet: it is the record ADR-110's load migration uses to join
     * exactly those sheets whose recorded edge still coincides with their
     * own. It may name a half-edge that no longer exists.
     */
    attachedToEdgeId?: string;
    /**
     * ADR-006 addendum (built 2026-10-18, "Sew and trim" part 2) — this
     * half-edge's run along its face's surface, in that surface's own
     * `(u, v)`: the curve its 3D curve is the image of, within
     * `paramTrim.tolerance`. Only on a half-edge of a `trimmed-patch` face
     * (a `.3dm` import's trimmed NURBS face); the twin carries its own.
     * The 3D curve stays the authority: a consumer reads the trim only
     * while its ends map onto this half-edge's vertices, and an edit that
     * changes the curve drops it (`splitEdge` cuts it in two). Saved
     * omit-when-absent; validator rule 27(e). See `ParametricTrim.ts`.
     */
    paramTrim?: ParametricTrimCurve;
    /**
     * ADR-123 D2 — a crease's mountain / valley mark (`CreaseMark.ts`): intent, never geometry.
     * `foldSteps`: its angle after each fold step (`parseFoldSteps`); `foldStrain`: a flexible
     * Fold's strain from the flat sheet (`FlexFoldSolver`). Both halves, saved omit-when-absent.
     */
    crease?: CreaseMark;
    /** The crease's fold angle after each step of its sheet's fold sequence, in degrees, positive for a mountain. Absent when the crease stayed flat at every step. */ foldSteps?: number[];
    /** The strain a flexible fold left at this crease, measured from the flat sheet. Absent on a rigid fold. */ foldStrain?: number;
    /**
     * ADR-123 D10 (C4b) — on each piece of a folded curved
     * crease, the sheet's exact flat state (`CurvedFoldRecord.ts`), which
     * Fold Curved Crease's fold back to flat reads. Both halves, saved
     * omit-when-absent; an edit that retires the edge drops it.
     */
    curvedFold?: CurvedFoldRecord;
    /** Curve-sense: a self-loop's stored walking sense (`SelfLoopSense.ts`); saved omit-when-absent (C4). */
    curveForward?: boolean;
    /**
     * ADR-128 D2 — the tags this edge carries (`TagSet.ts`): interned,
     * absent when untagged, the same set on both halves. Saved
     * omit-when-absent; no kernel operation reads it to decide geometry.
     */
    tags?: TagSet;
    /**
     * Hide and Show (ADR-128 D3, per entity): set by Hide selection, cleared
     * by Show all. Both halves carry it. Only ever a literal `true`, saved
     * omit-when-absent. Hidden means not drawn, picked, snapped to or
     * reached by bulk verbs; the kernel never reads it, so a hidden edge
     * still bounds its faces. Read through `KernelVisibility.ts`, which also
     * hides an edge whose every face is hidden.
     */
    hidden?: true;
    /** ADR-126 D2: the edge's tolerance, on both halves; absent means exact. See `EntityTolerance.ts`. */ tol?: number;
    /** ADR-308: a glued seam's gap, on both halves; saved omit-when-absent, never a tolerance. See `GluedSeam.ts`. */ glued?: number;
}

/**
 * A mesh vertex: a position plus one outgoing half-edge into the rotation fan.
 *
 * @since 2025-Q4
 * @stability stable
 * @public
 */
export interface Vertex {
    /** The vertex's id. Never reused within a mesh. */ id: string;
    /** Where the vertex is, in world space. */ position: Vec3Out;
    /** One half-edge leaving this vertex, or `null` when the vertex has no edges. */ halfEdge: HalfEdge | null;
    /**
     * A **plotted point mark** — the zero-dimensional authored entity
     * (AutoCAD's `POINT`, the first mark in a drafting app's
     * mark core). Set by the point tool; the renderer draws a
     * screen-constant cross at every flagged vertex.
     *
     * The flag exists because `halfEdge === null` is NOT the same
     * question. An isolated vertex can also be topological residue —
     * `deleteEntities` does not remove an erased edge's now-isolated
     * endpoints — and residue is not a mark the user authored. Keying
     * the glyph on the flag rather than on isolation is what keeps
     * erasing an edge from sprouting two points the user never plotted.
     *
     * Absence discipline (a lesson from drafting apps'
     * construction flags): only ever a literal `true`, never an
     * own `isPoint: undefined` key, and serialized omit-when-absent by
     * `HalfEdgeMeshIO` — so a mesh authored before points existed
     * round-trips byte-identically.
     *
     * Data only: no kernel operation reads it. A flagged vertex that
     * later acquires edges (a line drawn to it) keeps the flag and keeps
     * its glyph, which is a drafting app's behavior — the mark records the
     * user's intent and persists until erased.
     */
    isPoint?: true;
    /**
     * ADR-128 D2 — the tags a plotted point carries (`TagSet.ts`).
     * Meaningful on an `isPoint` vertex only; absent when untagged.
     */
    tags?: TagSet;
    /** Hide and Show: a hidden plotted point (see `HalfEdge.hidden`). Points only. */
    hidden?: true;
    /** ADR-126 D2: its own tolerance, stored only above its edges'. See `EntityTolerance.ts`. */
    tol?: number;
}

/**
 * Loop selector for face boundary traversal. Used by `getFaceEdges`,
 * `getFaceVertices`, and `getFaceHalfEdges` to disambiguate "which loop"
 * once a face has inner loops (ADR-006).
 *
 * - `'outer'` (default) — walk only the outer boundary loop. Matches
 *   pre-ADR-006 behavior; safe for any caller that doesn't care about
 *   holes.
 * - `'all'` — walk the outer loop followed by every inner loop, in
 *   order. Concatenated; loops are not separated in the output.
 * - A non-negative integer `n` — walk `innerLoops[n]` only.
 *
 * @since 2026-Q2
 * @stability stable
 * @public
 */
export type FaceLoopSelector = 'outer' | 'all' | number;

/**
 * R2 — tri-state result of a point-in-face containment query.
 *
 * - `'inside'`       — the query point lies on the face's trimmed
 *                      region (within the outer loop AND not inside
 *                      any inner loop). Definitive.
 * - `'outside'`      — the query point is definitively NOT on the
 *                      face's trimmed region. Reasons include: off
 *                      the face's plane / surface, outer-loop ray
 *                      cast missed, or in an inner loop (hole).
 * - `'indeterminate'` — outer loop accepted the point, but at least
 *                      one inner loop couldn't be checked due to
 *                      degenerate projection (planar branch) or
 *                      bilinear-inverse non-convergence (ruled
 *                      branch). The point MIGHT be in a hole. The
 *                      old boolean predicate silently defaulted to
 *                      `true` in this case ("warn and continue");
 *                      callers that need a strict answer should
 *                      treat `'indeterminate'` as `'outside'` (the
 *                      conservative default for hole-routing).
 *
 * The public boolean wrapper `pointInFaceTrimmed` collapses
 * `'indeterminate'` to `false`. Callers that want to distinguish
 * "definitely outside" from "couldn't tell" should use the
 * tri-state variant `pointInFaceTrimmedTriState`.
 *
 * @since 2026-Q2
 * @stability stable
 * @public
 */
export type ContainmentResult = 'inside' | 'outside' | 'indeterminate';

/**
 * A bounded region on a surface, delimited by an outer loop of half-edges
 * and zero or more inner loops (holes).
 *
 * **Boundary representation (ADR-006).** A face carries its boundary as
 * `outerLoop` plus the optional `innerLoops` array. Inner loops *trim*
 * the active region of the underlying surface without changing the
 * surface type — a quad with a drilled hole remains a ruled surface
 * whose `surface` descriptor references only outer-loop half-edges.
 * Faces without holes have `innerLoops === []` (the common case).
 *
 * **Orientation convention (ADR-006 Layer 1).** The outer loop is wound
 * counter-clockwise when viewed from the face's outward-facing ("positive")
 * side. Each inner loop is wound clockwise when viewed from the same
 * side. Both conventions produce the same outward-pointing face normal
 * under the right-hand rule. This convention gives face front/back
 * coloring a stable meaning — front color renders on the positive (air)
 * side, back color on the negative (material) side — and sets up a
 * future signed-manifold design (ETH Sculptor-style solid/void duality).
 *
 * Per ADR-002 orientation is still "weak" (a convention, not a
 * kernel-enforced invariant); operations try to respect it but the
 * validator does not yet reject faces that violate it.
 *
 * **Identity contract.** A face's `id` is stable across operations that
 * translate or reshape the face. In particular, an extrusion moves the
 * clicked face's ID with the translated cap — the face that used to be
 * at the base plane ends up at the new top, still carrying the same id
 * (material, layer, selection follow). A new face id is minted for any
 * "backfill" face synthesized to close the resulting manifold.
 *
 * @since 2025-Q4
 * @stability stable
 * @public
 */
export interface Face {
    /** The face's id. Never reused within a mesh. */ id: string;
    /**
     * One half-edge on the face's outer boundary loop. Walk `next` from
     * here to traverse the full outer boundary. Every face has exactly
     * one outer loop.
     *
     * May be transiently `null` during face construction (between the
     * `faces.set(id, face)` and the first edge being stitched in).
     * Operations on faces pulled from `mesh.faces` can assume non-null.
     * H4 validation will enforce `outerLoop !== null` as a kernel invariant.
     */
    outerLoop: HalfEdge | null;
    /**
     * One half-edge per inner boundary loop (hole). Empty array for
     * faces without holes. Each entry points at some half-edge on the
     * corresponding inner loop; the full loop is recovered by following
     * `next`. Inner loops are wound opposite to the outer loop so both
     * produce the same outward-pointing face normal.
     *
     * Inner loops are a flat list: nested geometry (island-in-lake-
     * in-island) is represented as additional faces, not as nested
     * inner loops on one face.
     */
    innerLoops: HalfEdge[];
    /** What the face is in a building, when the host has said: a wall, a floor or a roof. */ semanticType?: 'wall' | 'floor' | 'roof' | 'undefined';
    /** The face's color, as a CSS color string such as `'#ff0000'`. Absent when the face has none of its own. */ color?: string;
    /**
     * ADR-007 — face role after solid/void composition.
     *
     * - `'exterior'` — outer surface of a '+1' (solid) component, facing air.
     * - `'interior'` — a '+1' face trimmed against a '-1' (void) component; it
     *   looks into the void's negative space. Attributes (color, semanticType)
     *   are inherited from the void at composition time.
     *
     * Derived by the composition engine; never authored by users or tools.
     * Undefined on faces that haven't been through composition.
     */
    kind?: 'exterior' | 'interior';
    /**
     * A face closed across a flat outline whose every neighbor lies off its
     * plane and faces away from it (`detectFace`): the last face of a
     * tetrahedron, or the base of a pyramid drawn sides first. It may also
     * be a face nobody wants: the eaves of a hip roof drawn before its
     * walls, or the equator of an octahedron drawn a half at a time. So it
     * is provisional: a loop drawn later that needs its edges from the far
     * side takes it out (`SheetReorientation.reorientSheetsToClose`).
     */
    lid?: true;
    /**
     * ADR-002 — describes the face interior. Every face has a surface:
     * {kind: 'planar'} for flat faces, {kind: 'ruled'} for curved.
     * Planar is the degenerate case of a ruled surface.
     *
     * Ruled-surface rails (when `surface.kind === 'ruled'`) reference
     * half-edges on the **outer loop** only. Inner loops do not
     * participate in the surface definition — they trim the active
     * region without changing the surface type (ADR-006).
     */
    surface: FaceSurface;
    /** ADR-134 D5: the cylinder or cone the face came in on, a claim checked before use (`RecognizedSurface.ts`). @internal */
    recognized?: RecognizedSurface;
    /** Kernel issue 660: where the face's surface came from when it was fitted to a mesh or is a mesh's facet (`FaceSource.ts`). @internal */ source?: FaceSource;
    /**
     * Memoized result of `HalfEdgeMesh.isLoopSimple(face.outerLoop)`.
     *
     * - `null` / `undefined` — unknown, recompute on next read.
     * - `true` — outer boundary loop is simple (typical face boundary,
     *   slit, or properly-nested slit chain).
     * - `false` — outer boundary loop has crossed twin pairs (the
     *   figure-eight signature).
     *
     * Lifecycle: read via `HalfEdgeMesh.isFaceOuterLoopSimple(face)`,
     * which lazily computes if null. Invalidated (set to `null`) by every
     * mutation in `HalfEdgeMesh.ts` that touches a face's outer-loop
     * topology — `sortEdgesAtVertex` (every incident face),
     * `splitFace` (both halves), `splitEdge` (both incident faces),
     * `extrudeFace` (new top + side faces), `killEdge` (surviving
     * merged face), `killVertex` (the touched face), `reverseFaceWinding`
     * (every face in the reversed component), `loftBetweenEdges` and the
     * surface-face constructors (new face), `fromJSON` (all caches reset).
     *
     * Validator rule 13 reads through this cache, so it walks only the
     * outer loops of faces mutated since the last validation.
     */
    isSimpleCache?: boolean | null;
    /**
     * Authoring provenance. Stamped by the modeling tools' commit path when the face's
     * boundary was authored (loop-close detection / face split), and
     * carried forward by `extrudeFace` onto derived faces (side walls +
     * backfill) so a prism raised from a traced plan footprint keeps its
     * plan-camera origin. Absent on untraced / pre-Phase-5 faces.
     * Serialized omit-when-absent by `HalfEdgeMeshIO`. Data substrate
     * only (ADR-010): the kernel never reads it (the extrude
     * carry-forward is a data copy, not a behavior).
     */
    lineage?: EntityLineage;
    /**
     * ADR-128 D2 — the tags this face carries (`TagSet.ts`): interned,
     * absent when untagged. A split face's parts keep it. Saved
     * omit-when-absent; no kernel operation reads it to decide geometry.
     */
    tags?: TagSet;
    /** Hide and Show: a hidden face (see `HalfEdge.hidden`). Split faces keep it. */
    hidden?: true;
}

// --- Half-Edge Mesh Class ---

/**
 * Half-edge mesh data structure implementing the IGeometryKernel interface.
 *
 * Uses the doubly-connected edge list (DCEL) representation to store
 * vertices, directed half-edges, and faces with full adjacency information.
 * Provides Euler operators (MEV, MFE, KEV, KFE) for topological editing,
 * automatic face detection via BFS cycle finding with coplanarity checks,
 * and a spatial index for efficient raycasting and proximity queries.
 *
 * Coordinate system: Z-up, unitless world-space.
 *
 * @since 2025-Q4
 * @stability stable
 * @public
 */
export class HalfEdgeMesh implements IGeometryKernel {
    /** Always `'half-edge'`: names the kind of mesh. */ readonly type = 'half-edge' as const;
    /** The mesh's id. */ id: string = randomUuid();

    /**
     * ADR-120 — what was written to this mesh's entities, for the readers
     * that listen (`KernelJournal.ts`). The maps below record into it.
     * @internal
     */
    readonly journal: KernelJournal = new KernelJournal();
    /** Every vertex in the mesh, by id. */ vertices: Map<string, Vertex> = entityMap<Vertex>(this.journal);
    /** Every half-edge in the mesh, by id. Each edge appears twice, once for each half. */ halfEdges: Map<string, HalfEdge> = entityMap<HalfEdge>(this.journal);
    /** Every face in the mesh, by id. */ faces: Map<string, Face> = entityMap<Face>(this.journal);
    /** Plan 122 H3 — the feature history (revolve, loft, sweep, patch fill records). Saved. */
    readonly records: MeshHistoryRecords = new MeshHistoryRecords();

    /** The index the mesh's picks and nearness queries read. Kept up to date by every edit. */ spatialIndex: SpatialIndex = new SpatialIndex(1.0);

    /**
     * Runtime configuration knobs.
     *
     * Loop walks are not configured here: every `.next` walk is bounded by
     * {@link loopWalkBound} (the half-edge count), which only a corrupt
     * chain can exceed.
     *
     * - `routeInscribedLoopsAsHoles` — ADR-006 H2. When `true` (the
     *   default), a closed loop drawn inside a face becomes a pane plus
     *   an inner loop of that face. Shell builders (`CuboidBuilder`)
     *   turn it off around the closing edge of their base wire, which is
     *   transient (it is extruded, and its twin cycle closed as the
     *   bottom cap, in the next two calls) and must not become a hole of
     *   whatever face it happens to lie on.
     */
    config = {
        /** Whether a closed loop drawn inside a face becomes a new face and a hole in the old one. On by default. */ routeInscribedLoopsAsHoles: true,
    };
    /** Called with a sentence when an edit does less than was asked and goes on, or `null` for no warnings. */ onWarning: ((msg: string) => void) | null = null;

    /**
     * Debug postcondition hook for the edge-construction
     * path. When installed (see DevEdgeConstructionValidation.ts), it is
     * invoked after every mutating exit of `makeFaceEdge`, after each
     * full `makeFaceEdgeWithCrossings` chain, and — per a 2026-07-25
     * review — after `makeArcEdge` (both
     * the wire-pair and splitFace exits), `splitEdge`, `killVertex`,
     * `killEdge`, and `splitFaceByExistingWireChain`, giving per-OP
     * write-time attribution (the per-COMMAND DevCommandValidation layer
     * only attributes to the whole gesture). Held as an injected hook —
     * not a direct `validateMesh` call — because HalfEdgeMesh must not
     * import MeshValidator (dependency direction). `null` (the default)
     * is zero-cost.
     */
    static debugEdgeConstructionValidator:
        | ((mesh: HalfEdgeMesh, label: string) => void)
        | null = null;

    /** Invoke the hook if installed. */
    /** @internal (`MeshKill.ts`, `MeshSplitEdge.ts`) */
    debugValidateAfterEdgeConstruction(label: string): void {
        HalfEdgeMesh.debugEdgeConstructionValidator?.(this, label);
    }

    constructor() {
        // ADR-108 K1 — start loading the exact curve × curve solver (kept
        // off first paint) as soon as there is a mesh, so it is in place
        // before the first stroke that crosses a Bézier or a trim. From module
        // scope: a `.catch` here held `this` until microtasks ran (fuzz soak OOM).
        curveIntersectionSolverOrNull();
        // A curved edge is indexed where its CURVE runs. Every site that
        // inserts or updates an edge item hands the index only the edge's
        // two ends, so the index asks here for the shape (see
        // `SpatialIndex.edgeShape`). Before this, a circle's item sat in
        // its one vertex's cell and a wide arc's along its chord: a snap
        // or a pick beside the curve, away from those cells, never saw it.
        this.spatialIndex.edgeShape = (id) => this.edgeIndexShape(id);
        // ADR-122 P1 slice 2: a vertex or edge item that reads the mesh's
        // own positions is kept as its id, and made again when a query
        // returns it.
        this.spatialIndex.itemSource = {
            holds: (item) => {
                if (item.type === 'vertex') return this.vertices.get(item.id)?.position === item.position;
                const he = this.halfEdges.get(item.id);
                const start = he?.twin?.vertex.position;
                return !!start && item.start === start && item.position === start && item.end === he!.vertex.position;
            },
            make: (id, type) => {
                if (type === 'vertex') {
                    const v = this.vertices.get(id);
                    return v && { id, position: v.position, type };
                }
                const he = this.halfEdges.get(id);
                const start = he?.twin?.vertex.position;
                return start && { id, position: start, type, start, end: he!.vertex.position };
            },
        };
    }

    /**
     * The polyline (and, for an arc, the center) a curved half-edge is
     * put in the spatial index along; `null` for a straight edge, an
     * unknown id, or a curve that cannot be resolved (the index then
     * walks the chord, as it always did).
     */
    private edgeIndexShape(id: string): { path: Vector3[]; also?: Vector3[] } | null {
        const he = this.halfEdges.get(id);
        if (!he || !he.twin || he.curve.type === 'line') {
            this.curvedIndexBook.noteStraight(id);
            return null;
        }
        // What the index is about to hold for this edge, for
        // `syncCurvedEdgeIndex` to compare the edge against later.
        this.curvedIndexBook.noteIndexed(he);
        // A freeform curve's split, cuts and nearest points live off first
        // paint (`CurvedEdgeOps`): start loading them as soon as one exists.
        if (isFreeformCurve(he.curve)) curvedEdgeOpsOrNull();
        try {
            // Along its own render deviation; its midpoint, a snap ON the
            // curve up to that sag off the polyline, has a cell of its own,
            // so a query there finds the edge at any scale
            // (the host's hover-point anchoring).
            const path = edgeDrawPolyline(he, this, deviationOf(he));
            if (path.length <= 2 && he.twin.vertex !== he.vertex) return null;
            if (isArc(he.curve)) return { path, also: [he.curve.center, arcMidpoint(he.curve)] };
            // ADR-107 slice 4 — an ellipse's center and foci are snaps too,
            // off the curve.
            if (he.curve.type === 'ellipse') {
                return { path, also: [he.curve.center, pointOnEllipse(he.curve, 0.5), ...(ellipseFoci(he.curve) ?? [])] };
            }
            const mid = halfEdgeCurveMidpoint(he, this);
            return mid ? { path, also: [mid] } : { path };
        } catch {
            // A trim whose evaluator has not loaded: the chord, for now.
            return null;
        }
    }

    /** What {@link syncCurvedEdgeIndex} keeps (`CurvedEdgeIndexBook`). */
    private readonly curvedIndexBook = new CurvedEdgeIndexBook();

    /** The half-edges {@link curvedHalfEdges} found curved, and the journal as it last read it. */
    private curvedSet: { readonly reader: JournalReader; readonly edges: Set<HalfEdge> } | null = null;

    /**
     * Every half-edge whose curve is not a line, for a pass that has
     * nothing to do on a straight edge (the curve reconciler). With the
     * change journal on, kept up to date from the journal's writes, so a
     * call costs what changed since the last one; otherwise, and when the
     * journal cannot say, a walk of every half-edge. In no particular
     * order. Valid until the next write.
     * @internal
     */
    curvedHalfEdges(): Iterable<HalfEdge> {
        const all = this.halfEdges;
        if (!(all instanceof JournalMap)) return [...all.values()].filter((he) => he.curve.type !== 'line');
        const c = (this.curvedSet ??= { reader: this.journal.listen(), edges: new Set() });
        const read = c.reader.read();
        if (read.untracked) {
            c.edges.clear();
            for (const he of all.values()) if (he.curve.type !== 'line') c.edges.add(he);
            return c.edges;
        }
        for (const e of read.entities) {
            if (!(e instanceof JournaledHalfEdge)) continue;
            if (all.get(e.id) === e && e.curve.type !== 'line') c.edges.add(e);
            else c.edges.delete(e);
        }
        return c.edges;
    }

    /** The half-edges {@link openHalfEdges} found with no twin, and the journal as it last read it. */
    private openSet: { readonly reader: JournalReader; readonly edges: Set<HalfEdge> } | null = null;

    /**
     * Every half-edge with no twin (a half-open edge, which a valid mesh
     * never holds), kept up to date from the change journal as
     * {@link curvedHalfEdges} is. In no particular order. Valid until the
     * next write.
     * @internal
     */
    openHalfEdges(): Iterable<HalfEdge> & { readonly size: number } {
        const all = this.halfEdges;
        if (!(all instanceof JournalMap)) return new Set([...all.values()].filter((he) => !he.twin));
        const c = (this.openSet ??= { reader: this.journal.listen(), edges: new Set() });
        const read = c.reader.read();
        if (read.untracked) {
            c.edges.clear();
            for (const he of all.values()) if (!he.twin) c.edges.add(he);
            return c.edges;
        }
        for (const e of read.entities) {
            if (!(e instanceof JournaledHalfEdge)) continue;
            if (all.get(e.id) === e && !e.twin) c.edges.add(e);
            else c.edges.delete(e);
        }
        return c.edges;
    }

    /** The half-edges {@link borderHalfEdges} found on a border, and the journal as it last read it. */
    private borderSet: { readonly reader: JournalReader; readonly edges: Set<HalfEdge> } | null = null;

    /**
     * Every half-edge on a face with no face across it (a sheet's border,
     * a face's edge to a wire): `h.face` set, `h.twin?.face` not. Kept up
     * to date from the change journal: a write to `h` or to its twin is
     * all that changes either side, so each written half-edge and its twin
     * are re-read. In no particular order. Valid until the next write.
     * @internal
     */
    borderHalfEdges(): Iterable<HalfEdge> & { readonly size: number } {
        const all = this.halfEdges;
        const onBorder = (he: HalfEdge): boolean => he.face !== null && !he.twin?.face;
        if (!(all instanceof JournalMap)) return new Set([...all.values()].filter(onBorder));
        const c = (this.borderSet ??= { reader: this.journal.listen(), edges: new Set() });
        const read = c.reader.read();
        if (read.untracked) {
            c.edges.clear();
            for (const he of all.values()) if (onBorder(he)) c.edges.add(he);
            return c.edges;
        }
        const reread = (he: HalfEdge): void => {
            if (all.get(he.id) === he && onBorder(he)) c.edges.add(he);
            else c.edges.delete(he);
        };
        for (const e of read.entities) {
            if (!(e instanceof JournaledHalfEdge)) continue;
            reread(e);
            if (e.twin) reread(e.twin);
        }
        return c.edges;
    }

    /** The faces {@link facesToReconcile} found, and the journal as it last read it. */
    private reconcileSet: { readonly reader: JournalReader; readonly faces: Set<Face> } | null = null;

    /**
     * Every face the post-split repair can change: a `ruled-chain`, or a
     * railed face (ruled, developable) whose boundary is not four edges.
     * Kept up to date from the change journal: a written face, the face of
     * each written half-edge (a loop change writes a `.next` on the loop),
     * and every face already in the set are read again. In no particular
     * order. Valid until the next write.
     * @internal
     */
    facesToReconcile(): Iterable<Face> & { readonly size: number } {
        const all = this.faces;
        const needs = (f: Face): boolean =>
            f.surface.kind === 'ruled-chain' || (hasRails(f.surface) && this.getFaceHalfEdges(f).length !== 4);
        if (!(all instanceof JournalMap)) return new Set([...all.values()].filter(needs));
        const c = (this.reconcileSet ??= { reader: this.journal.listen(), faces: new Set() });
        const read = c.reader.read();
        if (read.untracked) {
            c.faces.clear();
            for (const f of all.values()) if (needs(f)) c.faces.add(f);
            return c.faces;
        }
        const reread = new Set<Face>(c.faces);
        for (const e of read.entities) {
            if (e instanceof JournaledFace) reread.add(e);
            else if (e instanceof JournaledHalfEdge && e.face) reread.add(e.face);
        }
        for (const f of reread) {
            if (all.get(f.id) === f && needs(f)) c.faces.add(f);
            else c.faces.delete(f);
        }
        return c.faces;
    }

    /** The box {@link vertexBounds} last answered, the journal as it read it, and the insertion serial then. */
    private boundsState: { readonly reader: JournalReader; min: Vector3; max: Vector3; serial: number; deletions: number; moves: number } | null = null;

    /**
     * The box of every vertex's position (empty: `min` above `max`). Kept
     * from the change journal: an edit that only added vertices grows the
     * last box; one that moved or removed a vertex that was there at the
     * last call (it may have held a side of the box) walks every vertex,
     * as does an untracked read. Exact either way. The vectors are the
     * mesh's: read, do not keep.
     * @internal
     */
    vertexBounds(): { readonly min: Vec3Out; readonly max: Vec3Out } {
        const all = this.vertices;
        const walk = (min: Vector3, max: Vector3): void => {
            min.set(Infinity, Infinity, Infinity);
            max.set(-Infinity, -Infinity, -Infinity);
            for (const v of all.values()) {
                const p = v.position;
                if (p.x < min.x) min.x = p.x;
                if (p.x > max.x) max.x = p.x;
                if (p.y < min.y) min.y = p.y;
                if (p.y > max.y) max.y = p.y;
                if (p.z < min.z) min.z = p.z;
                if (p.z > max.z) max.z = p.z;
            }
        };
        if (!(all instanceof JournalMap)) {
            const min = new Vector3(), max = new Vector3();
            walk(min, max);
            return { min, max };
        }
        const b = (this.boundsState ??= { reader: this.journal.listen(), min: new Vector3(), max: new Vector3(), serial: 0, deletions: -1, moves: -1 });
        const read = b.reader.read();
        // (A vertex removed and put back since the last call carries a new
        // stamp: any removal walks again.)
        let full = read.untracked || all.deletions !== b.deletions;
        // A vertex that was there at the last call can have left a side of
        // the box only by moving: with no position written since, its
        // other writes (its ring, its half-edge) leave the box as it was.
        const moved = this.journal.positionWrites !== b.moves;
        const grown: Vector3[] = [];
        if (!full) {
            for (const e of read.entities) {
                if (!(e instanceof JournaledVertex)) continue;
                if (e._inserted <= b.serial) {
                    if (moved) { full = true; break; }
                    continue;
                }
                if (all.get(e.id) === e) grown.push(e.position);
            }
        }
        if (full) walk(b.min, b.max);
        else for (const p of grown) { b.min.min(p); b.max.max(p); }
        b.serial = insertionSerial();
        b.deletions = all.deletions;
        b.moves = this.journal.positionWrites;
        return b;
    }

    /** The half-edges {@link softHalfEdges} found soft, and the journal as it last read it. */
    private softSet: { readonly reader: JournalReader; readonly edges: Set<HalfEdge> } | null = null;

    /**
     * Every soft half-edge, for a pass that has nothing to do away from a
     * softened edge (the viewport's smoothed normals). Kept up to date
     * from the change journal as {@link curvedHalfEdges} is. In no
     * particular order. Valid until the next write.
     * @internal
     */
    softHalfEdges(): Iterable<HalfEdge> & { readonly size: number } {
        const all = this.halfEdges;
        if (!(all instanceof JournalMap)) return new Set([...all.values()].filter((he) => he.isSoft));
        const c = (this.softSet ??= { reader: this.journal.listen(), edges: new Set() });
        const read = c.reader.read();
        if (read.untracked) {
            c.edges.clear();
            for (const he of all.values()) if (he.isSoft) c.edges.add(he);
            return c.edges;
        }
        for (const e of read.entities) {
            if (!(e instanceof JournaledHalfEdge)) continue;
            if (all.get(e.id) === e && e.isSoft) c.edges.add(e);
            else c.edges.delete(e);
        }
        return c.edges;
    }

    /**
     * Bring the spatial index up to date with every curved edge whose
     * SHAPE changed since it was indexed while nothing re-indexed it: an
     * arc re-fitted or demoted to a line with its ends where they were
     * (`CurveReconciler`), a curve assigned to an edge after it was made,
     * a trim whose wall moved, a developed circle indexed before its
     * evaluator had loaded.
     *
     * Sites that move VERTICES re-index the edges at them, and need not
     * call this. It exists for the changes no vertex move announces, and
     * runs at the command boundary (the command manager, beside the curve
     * reconciler), so the index a tool reads between commands is the
     * model's. A few point evaluations per curved edge; nothing is
     * tessellated unless it changed. With the change journal on, the
     * edges looked at are those the journal saw written since the last
     * call (an edge assigned a curve, the edges at a moved vertex) and the
     * trims, so the cost follows what changed, not the model's size
     * (`CurvedEdgeIndexBook`); otherwise (and on the first call) every
     * half-edge is.
     *
     * @returns how many half-edges were re-indexed.
     * @internal
     */
    syncCurvedEdgeIndex(): number {
        const book = this.curvedIndexBook;
        const { edges, whole } = book.candidates(this);
        let reindexed = 0;
        for (const he of edges) {
            if (!he.twin || !book.changed(he)) continue;
            const start = he.twin.vertex.position;
            this.spatialIndex.update({ id: he.id, position: start, type: 'edge', start, end: he.vertex.position });
            reindexed++;
        }
        if (whole) book.forgetGone(this);
        return reindexed;
    }

    /**
     * Re-enter both halves of an edge in the spatial index: after its
     * CURVE changed with its ends where they were (a line re-tagged as a
     * surface trim), since the index holds the cells of the old shape.
     *
     * @internal
     */
    reindexEdgePair(he: HalfEdge): void {
        for (const h of halfEdgesOfEdge(he)) {
            if (!h || !h.twin) continue;
            const start = h.twin.vertex.position;
            this.spatialIndex.update({ id: h.id, position: start, type: 'edge', start, end: h.vertex.position });
        }
    }

    /** Every half-edge in the mesh, by id: the same map as `halfEdges`. */ get edges(): Map<string, HalfEdge> {
        return this.halfEdges;
    }

    /**
     * Set or clear the color of a face.
     * Pass null to remove a custom color (revert to default rendering).
     */
    setFaceColor(faceId: string, color: string | null): void {
        const face = this.faces.get(faceId);
        if (!face) {
            console.warn(`setFaceColor: face ${faceId} not found`);
            return;
        }
        if (color === null) {
            delete face.color;
        } else {
            face.color = color;
        }
    }

    /** The axis-aligned box of all vertices in the mesh, or null if it has none. */
    boundingBox(): KernelBoundingBox | null {
        return meshBoundingBox(this);
    }
    /** The earlier name of `boundingBox`, kept until 0.2.0. @deprecated Use `boundingBox`. */
    getBoundingBox(): KernelBoundingBox | null { return this.boundingBox(); }

    /**
     * Deletes a set of entities (faces, edges, and/or vertices) from the mesh.
     *
     * Processes deletions in dependency order: faces first, then half-edges,
     * then vertices. Deleting a vertex cascades to all its connected half-edges.
     * Pointer cleanup ensures remaining topology stays consistent.
     *
     * @param ids - Set of entity IDs (face, half-edge, or vertex) to remove.
     */
    deleteEntities(ids: Set<string>) {
        deleteEntitiesFrom(this, ids);
    }

    /**
     * Adds a standalone vertex to the mesh.
     *
     * @param position - World position (stored by reference; callers that
     *   reuse the vector should pass a clone).
     */
    addVertex(positionIn: Vec3Like, opts?: {
        /** `true` marks the vertex as a plotted point ({@link Vertex.isPoint}), drawn as a cross; left out or `false`, a plain construction vertex. */ point?: boolean }): Vertex {
        const position = toVector3(positionIn);
        const vertex: Vertex = newVertex({
            id: newEntityId(),
            position,
            halfEdge: null,
            ...(opts?.point === true ? { isPoint: true as const } : {}),
        });
        this.vertices.set(vertex.id, vertex);
        this.spatialIndex.insert({
            id: vertex.id,
            position: vertex.position,
            type: 'vertex'
        });
        return vertex;
    }

    /**
     * Helper to create a HalfEdge pair between two vertices.
     * Does NOT link next/prev or face.
     *
     * @internal Non-`private` so the curved-surface builder family
     * (`CurvedSurfaceBuilders.ts`) can mint edge
     * pairs with the exact pre-extraction call sequence. Not public
     * kernel API — external callers use `makeFaceEdge` /
     * `makeEdgeVertex`, which also wire rotation and faces.
     */
    createHalfEdgePair(v1: Vertex, v2: Vertex, curve: EdgeCurve = LINE_CURVE): { h1: HalfEdge, h2: HalfEdge } {
        const h1: HalfEdge = newHalfEdge({
            id: newEntityId(),
            vertex: v2, // h1 goes v1 -> v2
            twin: null,
            next: null,
            prev: null,
            rotationNext: null,
            radialNext: null,
            face: null,
            curve,
        });

        const h2: HalfEdge = newHalfEdge({
            id: newEntityId(),
            vertex: v1, // h2 goes v2 -> v1
            twin: null, // will link below
            next: null,
            prev: null,
            rotationNext: null,
            radialNext: null,
            face: null,
            curve,
        });

        h1.twin = h2;
        h2.twin = h1;

        this.halfEdges.set(h1.id, h1);
        this.halfEdges.set(h2.id, h2);

        this.spatialIndex.insert({
            id: h1.id,
            position: v1.position,
            type: 'edge',
            start: v1.position,
            end: v2.position
        });
        this.spatialIndex.insert({
            id: h2.id,
            position: v2.position,
            type: 'edge',
            start: v2.position,
            end: v1.position
        });

        return { h1, h2 };
    }

    /**
     * Euler Operator: Make Edge Vertex (MEV).
     *
     * Creates a vertex at `position`, joined to `startVertex` by an edge spliced into its rotation.
     *
     * @param startVertex - The existing vertex to extrude from.
     * @param position - World-space position for the new vertex.
     * @returns The newly created half-edge (startVertex -> new) and the new vertex.
     * @throws ZeroLengthEdge when `position` is `startVertex`'s own.
     */
    makeEdgeVertex(startVertex: Vertex, positionIn: Vec3Like): {
        /** The new half-edge, running from `startVertex` to the new vertex. */ edge: HalfEdge,
        /** The new vertex. */ vertex: Vertex } {
        const position = toVector3(positionIn);
        refuseZeroLengthEdge('makeEdgeVertex', startVertex, position);
        const newVertex = this.addVertex(position);
        const { h1, h2 } = this.createHalfEdgePair(startVertex, newVertex); // h1: start->new, h2: new->start
        // Linked detached (no face either side): see `makeFaceEdge` step 5.
        linkEdgePairAtVertex(this, startVertex, h1, h2, true);
        // The tip's ring is h2 alone; the wire is in no `.next` chain.
        newVertex.halfEdge = h2;
        h2.rotationNext = h2;

        return { edge: h1, vertex: newVertex };
    }

    /**
     * Euler Operator: Make Face Edge (MFE).
     *
     * The full contract is on `makeFaceEdge`, which this calls.
     */
    makeFaceEdge(
        v1: Vertex,
        v2: Vertex,
        skipFaceDetection: boolean = false,
        allowDigon: boolean = false,
    ): HalfEdge {
        return editLane().makeFaceEdge(this, v1, v2, skipFaceDetection, allowDigon);
    }

    /**
     * Create one or more arc edges between two existing vertices, auto-
     * splitting any existing edge that the new arc crosses and partitioning
     * the input arc into sub-arcs at every intersection point. The arc
     * sibling of {@link makeFaceEdgeWithCrossings} — closes an earlier bug.
     *
     * The full contract is on `makeArcEdgeWithCrossings`, which this calls.
     */
    makeArcEdgeWithCrossings(
        v1: Vertex,
        v2: Vertex,
        arc: ArcCurve,
        allowDigon: boolean = false,
    ): HalfEdge[] {
        return editLane().makeArcEdgeWithCrossings(this, v1, v2, arc, allowDigon);
    }

    /**
     * Creates an arc edge between two existing vertices.
     *
     * Similar to {@link makeFaceEdge} but attaches an {@link EdgeCurve} to the
     * half-edge pair so renderers and downstream tools know the edge is curved.
     *
     * When {@link allowDigon} is true and a wire edge already connects v1
     * and v2 (no face on either side), this builds a *parallel* edge pair
     * and explicitly forms the resulting 2-cycle as a digon face. This is
     * how chord+arc half-disks and arc+arc lenses are constructed.
     *
     * @param v1 - The first (origin) vertex.
     * @param v2 - The second (destination) vertex.
     * @param curve - The arc curve definition for this edge.
     * @param skipFaceDetection - When true, creates topology only without
     *        checking for closed loops.
     * @param allowDigon - When true, build a digon face if a wire edge
     *        already exists between v1 and v2. Default false.
     * @returns The half-edge directed from v1 to v2.
     */
    /**
     * Create a cubic Bezier edge pair between `v1` and `v2`, attaching
     * the same {@link BezierCurve} object reference to both halves
     * (twin-sharing, per ADR-009 F1 / ADR-008 Phase 3 precedent).
     *
     * The full contract is on `makeBezierEdge`, which this calls.
     */
    makeBezierEdge(
        v1: Vertex,
        v2: Vertex,
        curve: BezierCurve,
        skipFaceDetection: boolean = false,
        allowDigon: boolean = false,
    ): HalfEdge {
        return editLane().makeBezierEdge(this, v1, v2, curve, skipFaceDetection, allowDigon);
    }

    /**
     * F5a Phase 2a — create a rational cubic Bezier wire edge between
     * two existing vertices. Mirrors `makeBezierEdge` for the
     * `RationalBezierCubic` variant of `EdgeCurve`.
     *
     * The full contract is on `makeRationalBezierEdge`, which this calls.
     */
    makeRationalBezierEdge(
        v1: Vertex,
        v2: Vertex,
        curve: import('./EdgeCurve').RationalBezierCubic,
        skipFaceDetection: boolean = false,
        allowDigon: boolean = false,
    ): HalfEdge {
        return editLane().makeRationalBezierEdge(this, v1, v2, curve, skipFaceDetection, allowDigon);
    }

    /**
     * F5b-kernel — create a general-degree non-rational Bezier wire edge
     * between two existing vertices. Mirrors {@link makeBezierEdge} for
     * the new `BezierGeneralEdgeCurve` variant of {@link EdgeCurve} (any
     * degree `n ≥ 1`).
     *
     * The full contract is on `makeBezierGeneralEdge`, which this calls.
     */
    makeBezierGeneralEdge(
        v1: Vertex,
        v2: Vertex,
        curve: import('./EdgeCurve').BezierGeneralEdgeCurve,
        skipFaceDetection: boolean = false,
        allowDigon: boolean = false,
    ): HalfEdge {
        return editLane().makeBezierGeneralEdge(this, v1, v2, curve, skipFaceDetection, allowDigon);
    }

    /**
     * F5b-kernel — create a general-degree rational Bezier wire edge
     * between two existing vertices. Mirrors {@link makeRationalBezierEdge}
     * for the new `RationalBezierGeneralEdgeCurve` variant of
     * {@link EdgeCurve} (any degree `n ≥ 1`).
     *
     * The full contract is on `makeRationalBezierGeneralEdge`, which this calls.
     */
    makeRationalBezierGeneralEdge(
        v1: Vertex,
        v2: Vertex,
        curve: import('./EdgeCurve').RationalBezierGeneralEdgeCurve,
        skipFaceDetection: boolean = false,
        allowDigon: boolean = false,
    ): HalfEdge {
        return editLane().makeRationalBezierGeneralEdge(this, v1, v2, curve, skipFaceDetection, allowDigon);
    }

    /** Joins `v1` to `v2` with an edge along `curve`, and makes a face where it closes a loop (none with `skipFaceDetection`; a loop of two edges only with `allowDigon`). Returns the half-edge from `v1` to `v2`. */ makeArcEdge(
        v1: Vertex,
        v2: Vertex,
        curve: EdgeCurve,
        skipFaceDetection: boolean = false,
        allowDigon: boolean = false,
    ): HalfEdge {
        return editLane().makeArcEdge(this, v1, v2, curve, skipFaceDetection, allowDigon);
    }

    /**
     * ADR-026 Phase 4 — decide whether the straight chord `originPos →
     * destPos` across an explicit ruled host face should be carried as a
     * curvature-following {@link SurfaceTrim} (`uv-line`) or left as an
     * exact straight {@link LINE_CURVE}, and return the trim to attach
     * when it should curve.
     *
     * The host is passed in explicitly (rather than discovered via
     * {@link findCommonFace}) because the authoring tools know the host
     * from the host's snapping face hit, and the window-authoring
     * gesture draws **wire** edges that are not yet on the host's
     * boundary loop at creation time (they become an inner loop via
     * ADR-006 H2 only when the loop closes) — so `findCommonFace` would
     * return `null` mid-gesture. A position-based, explicit-host
     * decision is robust to that ordering and to the trims being
     * attached as a post-pass.
     *
     * Both endpoints are projected into the host's `(u, v)` parameter
     * space via {@link projectPointToRuledUV}. The candidate `uv-line`
     * trim is tessellated on the host (the same rail-pair evaluation
     * `tessellateSurfaceTrim` uses for rendering) and the maximum
     * perpendicular deviation of those on-surface samples from the
     * straight chord is measured:
     *
     *  - **Chord lies on the surface** (deviation ≤
     *    {@link SURFACE_TRIM_RULING_REL}): the edge is effectively a
     *    ruling (`Δu ≈ 0` on a cylinder — a vertical window edge). The
     *    straight `LineCurve` is geometrically exact, so we return
     *    `null` and the caller keeps the line. This is the §Decision-3
     *    carve-out: "vertical edges ARE surface rulings → already
     *    straight in 3D → keep LineCurve."
     *  - **Chord deviates** (the horizontal window edge that bends
     *    across the cylinder): return a `SurfaceTrim` whose `uvCurve`
     *    interpolates `uvA → uvB` in parameter space, so rendering /
     *    selection follow the host curvature.
     *
     * Returns `null` (keep the straight line) when:
     *  - the host is not a ruled-with-rails surface (planar faces, etc.
     *    — no false-positive trims on flat geometry), or a `ruled` face
     *    that is flat (`isEffectivelyPlanar`),
     *  - either endpoint's UV inversion fails (degenerate rulings),
     *  - the two endpoints project to the same `(u, v)` (degenerate), or
     *  - the candidate trim cannot be tessellated on the host.
     *
     * Pure decision helper — performs no topology mutation.
     *
     * @param originPos - Chord origin world position (on the host surface).
     * @param destPos - Chord destination world position (on the host surface).
     * @param host - The ruled host face the chord lies on.
     * @returns The `SurfaceTrim` to attach (curving edge), or `null`
     *          to keep an exact straight `LINE_CURVE`.
     */
    surfaceTrimForChord(
        originPosIn: Vec3Like,
        destPosIn: Vec3Like,
        host: Face,
    ): SurfaceTrim | null {
        const originPos = toVector3(originPosIn);
        const destPos = toVector3(destPosIn);
        return editLane().surfaceTrimForChord(this, originPos, destPos, host);
    }

    /**
     * Creates a closed circular arc edge as a single-vertex monogon and
     * builds the enclosed disk face directly.
     *
     * Topology produced:
     *   - 1 new vertex at center + radius * refAxis (the t=0 point of the arc)
     *   - 1 half-edge pair (h1, h2), both pointing from the vertex to itself
     *   - h1.next = h1, h1.prev = h1  (length-1 inside-face cycle)
     *   - h2.next = h2, h2.prev = h2  (length-1 outside cycle, no face)
     *   - 1 disk face with halfEdge = h1
     *
     * The full ArcCurve has sweepAngle = 2π and is shared by both halves
     * of the pair (same convention as ordinary arc edges).
     *
     * Bypasses {@link detectFace} entirely — the face is constructed
     * directly because length-1 cycles are otherwise rejected as
     * degenerate by the generic detector.
     *
     * @param center - World-space center of the circle.
     * @param radius - Radius (must be > 0).
     * @param normal - Plane normal (will be normalized).
     * @param seamAxis - Optional direction from the center to the circle's
     *        one vertex (its t=0 point). Projected into the plane; when it
     *        is absent or along the normal a stable axis is picked.
     * @returns The new vertex, edge, and face.
     */
    makeCircleEdge(
        centerIn: Vec3Like,
        radius: number,
        normalIn: Vec3Like,
        seamAxisIn?: Vec3Like,
    ): {
        /** The circle's one vertex, at its start. */ vertex: Vertex;
        /** The circle's one edge, starting and ending at `vertex`. */ edge: HalfEdge;
        /** The disc the circle bounds. */ face: Face } {
        const center = toVector3(centerIn);
        const normal = toVector3(normalIn);
        const seamAxis = seamAxisIn === undefined ? undefined : toVector3(seamAxisIn);
        return editLane().makeCircleEdge(this, center, radius, normal, seamAxis);
    }

    /**
     * ADR-026 Phase 4c (slice 4c-0) — imprint a closed one-edge curve onto
     * `face`: one vertex, one self-loop edge, a new disc face bounded by it,
     * and the other half-edge attached to `face` as an inner loop.
     * `ΔV = ΔE = ΔF = ΔH = +1`, so the Euler characteristic is unchanged.
     *
     * v1 is the planar case (full-circle `ArcCurve`, geometrically planar
     * host, `planar` disc); the curved-host developed-circle case reuses
     * this signature in later slices. Refusals throw a typed
     * `ImprintMonogonRejection` before the mesh is touched. Implementation
     * in `ImprintMonogon.ts`.
     *
     * @param face - The host face.
     * @param vertexPos - The rim vertex (the curve's `t = 0` point).
     * @param curve - The closed rim curve.
     * @param discSurface - Surface descriptor for the new disc face.
     * @internal
     */
    imprintMonogon(
        face: Face,
        vertexPosIn: Vec3Like,
        curve: EdgeCurve,
        discSurface: FaceSurface,
    ): ImprintMonogonResult {
        const vertexPos = toVector3(vertexPosIn);
        return editLane().imprintMonogon(this, face, vertexPos, curve, discSurface);
    }

    /**
     * THE step bound for every `.next` loop walk on this mesh — the
     * bounded-walker discipline, which exists to stop a CORRUPT
     * chain (a rho-shaped walk that never returns to its start) from
     * spinning forever. It is not a geometric limit.
     *
     * `halfEdges.size + 1`: a well-formed loop visits each half-edge at
     * most once, so it closes within `halfEdges.size` steps whatever its
     * length. The bound can therefore only fire on corruption, and a
     * walk that hits it has done `O(|halfEdges|)` work — linear, never
     * quadratic.
     *
     * Face detection, `punchHole`, `fillHole`, the
     * wire-chain propagation and the slit-promotion pass used a fixed
     * `maxFaceDetectionDepth` of 50 instead, which capped legitimate loop
     * LENGTH: a 51-gon prism threw and a 51-segment Line-tool polygon
     * silently made no face. `walkFaceLoop`, validator rule 2 and
     * {@link isLoopSimple} (the fix to the same 50-cap
     * false positive) already used this bound; now every walker does.
     * @internal
     */
    loopWalkBound(): number {
        return this.halfEdges.size + 1;
    }

    /**
     * THE bounded face-loop walker. Every face-loop accessor on this
     * class is a thin wrapper around this one method, so there is exactly
     * one place that decides what a "face loop" is and exactly one place
     * that bounds the walk.
     *
     * Since ADR-109 phase 4 a face loop is the face's boundary and
     * nothing else: a slit or bridge inside the face is a wire, in the
     * vertex rings and in no `.next` chain (ADR-058 Path Y's `simple` /
     * `threaded` views retired with it). The wires lying in a face are
     * read off the rings (`FaceRegion.ts`).
     *
     * `site` names the calling accessor and is used verbatim in the
     * step-cap warning, so each wrapper reports under its own name
     * (an earlier regression asserts the warning text contains
     * `getFaceVertices`, and the renderer's toast is more useful when
     * it names the accessor that overran).
     *
     * Bound: `halfEdges.size + 1`. A well-formed loop closes back to
     * `start` in at most boundary-length steps, so the cap can only fire
     * on an already-corrupted chain — a rho-shaped walk that never
     * returns to its start. Without it the walker runs forever and
     * freezes the tab. On overrun, or a null `.next`
     * mid-walk, it throws `FaceLoopCorruption`: a partial
     * loop is type-identical to a whole one, and its corners give a unit
     * normal of the wrong plane. Readers that must go on past a broken
     * face (load, paint, the command seam's sweeps) catch it per face.
     *
     * @internal Kernel-internal traversal primitive. Public callers use
     * the named accessors below.
     */
    walkFaceLoop(
        face: Face,
        opts: {
            loop?: FaceLoopSelector;
            site: string;
        },
    ): HalfEdge[] {
        const { site } = opts;
        const loop: FaceLoopSelector = opts.loop ?? 'outer';
        const edges: HalfEdge[] = [];
        const maxSteps = this.loopWalkBound();
        const walk = (start: HalfEdge | null) => {
            if (!start) return;
            let h: HalfEdge | null = start;
            let steps = 0;
            do {
                edges.push(h);
                if (!h.next) throw new FaceLoopCorruption(site, face.id, 'no-successor', `after ${steps + 1} half-edges`);
                h = h.next;
                if (++steps > maxSteps) throw new FaceLoopCorruption(site, face.id, 'does-not-close', `no return to the start in ${maxSteps} steps`);
            } while (h !== start);
        };
        if (loop === 'outer') {
            walk(face.outerLoop);
        } else if (loop === 'all') {
            walk(face.outerLoop);
            for (const inner of face.innerLoops) walk(inner);
        } else if (loop >= 0 && loop < face.innerLoops.length) {
            walk(face.innerLoops[loop]);
        }
        return edges;
    }

    /**
     * Returns all half-edges forming the boundary loop of a face (the
     * outer loop by default, or `innerLoops[loop]`, or `'all'`).
     *
     * @param face - The face to query.
     * @returns An ordered array of half-edges around the face boundary.
     */
    getFaceHalfEdges(face: Face, loop: FaceLoopSelector = 'outer'): HalfEdge[] {
        return this.walkFaceLoop(face, {
            loop,
            site: 'getFaceHalfEdges',
        });
    }

    /**
     * ADR-109 phase 4 — take `h`'s edge out of the threading when it has
     * no face on either side: a wire is detached, in both vertex rings and
     * in no `.next` chain (`detachWire`). Every wire is, whether it lies in
     * a face (a slit or bridge), in a boundary gap, or nowhere.
     *
     * @internal
     */
    detachIfFree(h: HalfEdge): void {
        if (h.face !== null || !h.twin || h.twin.face !== null) return;
        detachWire(h, this.loopWalkBound(), 'detachIfFree');
    }

    // --- Topological Queries ---

    /** The half-edge running from `v1` to `v2`, or `null` when no edge joins them. */ findHalfEdge(v1: Vertex, v2: Vertex): HalfEdge | null {
        if (!v1.halfEdge) return null;
        // Bound the vertex-circulation walker. The standard
        // DCEL rotation (`h = h.twin.next`) only closes back to
        // `v1.halfEdge` when the local rotation is well-formed. A
        // transient mid-mutation state (e.g. during `makeArcEdge`'s call
        // path through `sortEdgesAtVertex` after `splitEdgesByCutter`
        // partitions an existing arc) can leave the rotation chasing a
        // chain that never returns to `v1.halfEdge`, spinning forever.
        // This is the same family as the bounded
        // `getFaceHalfEdges` and `getFaceVertices`;
        // identical defense applies — bound by `halfEdges.size + 1`.
        //
        // ADR-109 phase 3 — the walk reads the stored ring, which an
        // operation writes only when it has finished, so a transient
        // threading state no longer reaches it. A ring that does not
        // close, has a member with no successor, or has a member that
        // does not leave `v1` is corruption: it throws
        // `VertexRingCorruption` rather than answering `null` ("no such
        // edge"), which a caller would read as license to add one.
        //
        // ADR-110 phase 2 — every fan at v1 (D4): the edge between v1 and
        // v2 may be in a fan other than the anchor's.
        for (const fan of collectVertexFans(v1, this.loopWalkBound(), 'findHalfEdge')) {
            for (const h of fan) if (h.vertex === v2) return h;
        }
        return null;
    }

    /** A face both vertices lie on, on its outer boundary or on a wire inside it, or `null` when they share none. */ findCommonFace(v1: Vertex, v2: Vertex): Face | null {
        // The faces around v1 — those of its ring, then (ADR-109 phase 4)
        // those the wires at v1 lie in — and the first whose outer region
        // also holds v2. A ring that does not close throws
        // `VertexRingCorruption` (ADR-109 phase 3; the
        // bounded-walker discipline).
        if (!v1.halfEdge) return null;
        for (const f of facesAroundVertexRegion(this, v1, 'findCommonFace')) {
            if (this.isVertexInFace(v2, f)) return f;
        }
        return null;
    }

    /**
     * Every face whose outer region holds both `v1` and `v2` (the faces
     * `findCommonFace` returns the first of).
     * @internal
     */
    facesContainingBoth(v1: Vertex, v2: Vertex): Face[] {
        const out: Face[] = [];
        if (!v1.halfEdge) return out;
        for (const f of facesAroundVertexRegion(this, v1, 'facesContainingBoth')) {
            if (this.isVertexInFace(v2, f)) out.push(f);
        }
        return out;
    }

    /**
     * Shared warning for the step-cap guard family.
     *
     * The ADR-080 Phase 0 fuzz harness observed one probabilistic
     * ~9-minute non-termination in the kernel draw path (unpinned
     * UUIDs; an id-order-sensitive corruption feeding an unbounded
     * `.next` / rotation walk). Every loop walk on the draw / erase
     * cascade is therefore budgeted at `halfEdges.size + 1` steps —
     * a VALID loop visits each half-edge at most once, so the cap
     * can only fire on an already-corrupted chain (rho-shaped walk
     * that never returns to its start). On exhaustion the walk bails
     * out of just that sub-operation instead of hanging the tab.
     * Structural fix: ADR-080 Phases 2–3 (arrangement-derived faces).
     *
     * Public (not private) because the same guard pattern covers the
     * out-of-band walks in `EulerOperators.ts` (KEF / getVertexDegree)
     * and `DisjointShells.ts` (shellAabb) — one warning format for
     * every cap site.
     */
    warnStepCapExceeded(site: string, maxSteps: number): void {
        const msg =
            `${site} walk exceeded ${maxSteps} steps without closing — ` +
            `corrupted topology chain; bailing out of this sub-operation ` +
            `to avoid non-termination (step-cap guard).`;
        if (this.onWarning) this.onWarning(msg);
        else console.warn(msg);
    }

    /**
     * Whether `v` is on the outer region of `f`: its outer loop, a wire
     * lying in it off that loop (a slit), or an island a wire joins to it
     * (a bridge) — what the threaded outer loop visited while ADR-058
     * Path Y threaded slits into it. Read off the vertex rings
     * (`FaceRegion.traceRegionCycle`). Bounded.
     */
    isVertexInFace(v: Vertex, f: Face): boolean {
        if (!f.outerLoop) return false;
        // This runs on EVERY `makeFaceEdge` (via
        // `findCommonFace`); a corrupt ring or loop that does not close is
        // bounded, warned and answered `false`.
        const traced = traceRegionCycle(this, f.outerLoop, f);
        if (!traced) {
            this.warnStepCapExceeded(`isVertexInFace: face ${f.id} outer region`, this.loopWalkBound());
            return false;
        }
        for (const h of traced) if (h.vertex === v) return true;
        return false;
    }

    // --- Face Management ---

    /**
     * Test whether a 4-edge loop can host a `ruled` surface descriptor.
     *
     * A ruled quad has two opposite edges as rails (the curves the
     * surface interpolates between) and the OTHER two opposite edges
     * as straight rulings. The validator rejects a ruled surface whose
     * rulings carry a non-line curve (`makeQuadRuledSurface` blindly
     * assigns rails to edges[0] / edges[2] without checking that
     * edges[1] / edges[3] are lines).
     *
     * Returns true iff at least one of the two valid rail orientations
     * has both rulings as plain `line` curves:
     *   - rails={0,2}, rulings={1,3} both lines, OR
     *   - rails={1,3}, rulings={0,2} both lines.
     *
     * The four-line case (both pairs all-line, i.e. a planar quad)
     * returns true under either orientation — `makeQuadRuledSurface`'s
     * twist-heuristic picks the orientation; either is valid.
     *
     * Reason this guard didn't exist before: `splitFace` was only
     * exercised by `makeFaceEdge`'s wire path (no existing edge), where
     * the new edge is always a line. An earlier fix routes curved-and-
     * line digon scenarios into `splitFace`, which can now produce a
     * mixed loop (e.g. 3 arcs + 1 line) where the surface-descriptor
     * inference would otherwise build an invalid ruled surface.
     *
     * @internal Non-`private` so `detectFace` (`FaceDetection.ts`) shares the exact ruled-quad admission
     * polarity with `splitFace` / `splitFaceByExistingWireChain`
     * (which stay on the class — they are the topology kernel). Not
     * public kernel API.
     */
    canBeRuledQuad(edges: HalfEdge[]): boolean {
        if (edges.length !== 4) return false;
        // An ellipse (ADR-107 slice 2) is a rail like an arc, never a ruling.
        const isLine = (he: HalfEdge): boolean =>
            !isArc(he.curve) && !isBezier(he.curve) && he.curve.type !== 'surface-intersection'
            && he.curve.type !== 'patch-intersection' && he.curve.type !== 'ellipse' && he.curve.type !== 'trim-rim';
        // Rails on {0,2} → rulings on {1,3} must be straight.
        if (isLine(edges[1]) && isLine(edges[3])) return true;
        // Rails on {1,3} → rulings on {0,2} must be straight.
        if (isLine(edges[0]) && isLine(edges[2])) return true;
        return false;
    }

    /**
     * Test whether the half-edge loop starting at `startEdge` is "simple":
     * it closes within {@link loopWalkBound} steps without revisiting a
     * half-edge, and no edge has both halves on it.
     *
     * The full contract is on `isLoopSimple`, which this calls.
     */
    isLoopSimple(startEdge: HalfEdge): boolean {
        return isLoopSimple(this, startEdge);
    }

    /**
     * Lazily-cached simplicity check for a face's outer
     * boundary loop. Reads `face.isSimpleCache`; if null/undefined,
     * recomputes via `isLoopSimple(face.outerLoop)` and stores the
     * result. Returns `true` for faces with a null `outerLoop` (no
     * loop = vacuously simple; rule 2 already catches null-outer-loop).
     *
     * The full contract is on `isFaceOuterLoopSimple`, which this calls.
     */
    isFaceOuterLoopSimple(face: Face): boolean {
        return isFaceOuterLoopSimple(this, face);
    }

    /**
     * ADR-106 Phase 4 — split `face` by a new edge carrying `curve`
     * between two vertices that are already on its outer loop. Returns the
     * new half-edge; the two faces are its own and its twin's. The caller
     * owns the geometric contract (the curve lies in the face and meets
     * its boundary only at the two vertices) and sets both faces'
     * surfaces afterwards.
     * @internal
     */
    splitFaceAlongCurve(face: Face, vA: Vertex, vB: Vertex, curve: EdgeCurve): HalfEdge {
        return this.splitFace(face, vA, vB, curve);
    }

    /**
     * For {@link splitFace}: put the chord half `out` (leaving `v`) into
     * `v`'s ring in `face`'s sector, when `face`'s loops arrive at `v`
     * exactly once and that sector holds no wire. Returns `false`,
     * changing nothing, otherwise.
     */
    private insertChordInFaceSector(face: Face, v: Vertex, out: HalfEdge): boolean {
        let arrival: HalfEdge | null = null;
        const bound = this.loopWalkBound();
        for (const root of [face.outerLoop, ...face.innerLoops]) {
            let h: HalfEdge | null = root;
            let steps = 0;
            while (h && steps++ <= bound) {
                if (h.vertex === v && h.face === face) {
                    if (arrival) return false;
                    arrival = h;
                }
                h = h.next;
                if (h === root) break;
            }
        }
        if (!arrival || !arrival.twin || !arrival.next) return false;
        const t = arrival.twin;
        if (t.rotationNext !== arrival.next) return false;
        t.rotationNext = out;
        out.rotationNext = arrival.next;
        if (!v.halfEdge) v.halfEdge = out;
        invalidateFaceSimpleCacheAtVertex(this, v);
        return true;
    }

    /**
     * Split `face` by a new edge `vA → vB` carrying `curve` (MEF).
     *
     * ADR-109 phase 4: the chord goes into both vertex rings by the sort,
     * as a wire (so its place among the edges and wires at each end is
     * geometric, not a hand splice), and the face is then re-derived from
     * its region (`FaceRegion.rebuildFaceRegion`). Where the chord, with
     * the wires already lying in the face, divides the region, the face is
     * split: it keeps the part the chord's twin bounds, as it always did,
     * and the other part is a new face. Wires that divide with the chord
     * (the bar of a T drawn stem-first) become boundary edges too; wires
     * that do not (a slit elsewhere, a bridge to an island) stay wires,
     * and each lies in whichever part its ring sector is in. A chord that
     * divides nothing (from the outline to an island: a bridge) or would
     * bound a part with no area stays a wire. A chord that does not lie in
     * the face at either end is a wire outside it, and face detection runs
     * on it as on any new wire.
     *
     * Replaces ADR-058 Path Y's splice of the threaded loop, its
     * simple-view lookups, the slit-tip and sector arrival rules and the
     * slit-promotion post-pass (`promoteFaceSeparatorSlits`).
     *
     * @param face - The face to split. `vA` and `vB` must be in its region.
     * @param curve - The new edge's curve (default a straight line).
     *        Passed IN so both sub-faces' surface descriptors are derived
     *        from the loop's real curve types.
     * @returns The new half-edge from vA → vB.
     *
     * @internal
     */
    splitFace(
        face: Face,
        vA: Vertex,
        vB: Vertex,
        curve: EdgeCurve = LINE_CURVE,
    ): HalfEdge {
        const { h1: hAB, h2: hBA } = this.createHalfEdgePair(vA, vB, curve);
        // Where the face passes through an end once and its sector there
        // holds no wire, the chord goes into that sector directly (the
        // face's corner is the only place it can be); anywhere else the
        // vertex sort places it among the edges and wires at that end.
        if (!this.insertChordInFaceSector(face, vA, hAB)) linkEdgePairAtVertex(this, vA, hAB, hBA, true, face);
        if (!this.insertChordInFaceSector(face, vB, hBA)) linkEdgePairAtVertex(this, vB, hBA, hAB, true, face);
        const rebuilt = rebuildFaceRegion(this, face, { chord: hAB });
        if (!rebuilt.split && !rebuilt.chordInRegion) {
            // Not in the face at either end: an ordinary wire.
            this.detectFacePair(hAB, hBA);
        }
        if (!vA.halfEdge || !this.halfEdges.has(vA.halfEdge.id)) vA.halfEdge = hAB;
        if (!vB.halfEdge || !this.halfEdges.has(vB.halfEdge.id)) vB.halfEdge = hBA;
        halfEdgeDebug(`Split face ${face.id} via edge ${vA.id.slice(0, 4)}→${vB.id.slice(0, 4)} (${rebuilt.faces.length} part(s))`);
        return hAB;
    }

    /**
     * Inserts a face into the spatial index by computing its centroid.
     *
     * Centroid rules:
     * - **Ruled faces (≥3 corner vertices)**: evaluate the bilinear
     *   surface midpoint `S(0.5, 0.5) = 0.5 · (A(0.5) + B(0.5))`, where
     *   `A` and `B` are the face's rails. For straight rails this
     *   coincides with the vertex average (chord midpoints equal rail
     *   midpoints), so planar quads are unchanged. For *curved* rails
     *   (arcs) this lands on the actual surface center rather than on
     *   the chord-plane average — e.g. an extruded half-disk's curved
     *   side face has its index entry at the top of the arc, not on the
     *   chord.
     * - **Planar faces (≥3 corner vertices)**: vertex average. For a
     *   planar polygon, the vertex average is a cheap and stable
     *   approximation of the centroid and is exact on regular polygons
     *   and any triangle. This is the regression-guarded fast path.
     * - **Small cycles (monogons / digons, < 3 corner vertices)**: the
     *   corner average lies on the boundary itself, so we compute the
     *   centroid from the curved edges' arc centers — falling back to
     *   corner-average only for the (rare) 2-corner straight digon.
     */
    /**
     * Public alias for {@link indexFace} so external helpers
     * can refresh the spatial index after mutating
     * face topology in place.
     */
    reindexFace(face: Face): void {
        this.spatialIndex.remove(face.id);
        this.indexFace(face);
    }

    /** @internal Index again with cells sized to the mesh, for a mesh built edit by edit. */ fitSpatialIndex(): boolean { return fitSpatialIndex(this); }
    /**
     * Run `build` with the spatial index suspended, then index the mesh
     * from scratch when the index is next used. For batch builds that
     * make and kill many elements (a Boolean result put together from its
     * triangles and merged back into n-gons): kept live, every kill
     * re-indexes the growing survivor face, which is quadratic in its
     * size. `build` must not query the index.
     * Nested calls rebuild once, at the outermost.
     * @internal
     */
    withSpatialIndexDeferred<T>(build: () => T): T {
        const index = this.spatialIndex;
        if (index.suspended) return build();
        index.suspended = true;
        try {
            return build();
        } finally {
            index.suspended = false;
            // Built when the index is next used: a composite drawn once
            // and replaced on the next drag frame is never queried.
            index.deferRebuild(() => {
                for (const v of this.vertices.values()) {
                    index.insert({ id: v.id, position: v.position, type: 'vertex' });
                }
                indexEdgesAndFaces(this);
            });
        }
    }

    /**
     * @internal Non-`private` so `meshFromJSON` (`HalfEdgeMeshIO.ts`) can rebuild the face spatial index during
     * snapshot restore with the exact pre-extraction call sequence.
     * Not public kernel API — external callers use {@link reindexFace},
     * which also removes the stale index entry first.
     */
    indexFace(face: Face): void {
        const vertices = this.getFaceVertices(face);
        if (vertices.length === 0) return;

        const centroid = new Vector3();
        if (vertices.length >= 3) {
            const midpoint = this.ruledSurfaceMidpoint(face);
            if (midpoint) {
                centroid.copy(midpoint);
            } else {
                // Planar or failed-sampling fallback: vertex average is
                // exact for planar faces (and coincides with the ruled
                // midpoint when rails are straight).
                for (const v of vertices) centroid.add(v.position);
                centroid.divideScalar(vertices.length);
            }
        } else {
            // Small cycle (monogon/digon): use the average of all
            // arc centers on the face boundary as the centroid.
            const halfEdges = this.getFaceHalfEdges(face);
            let arcCount = 0;
            for (const he of halfEdges) {
                if (isArc(he.curve) || he.curve.type === 'ellipse') {
                    centroid.add(he.curve.center);
                    arcCount++;
                }
            }
            if (arcCount > 0) {
                centroid.divideScalar(arcCount);
            } else {
                // Fall back to vertex average — last resort
                for (const v of vertices) centroid.add(v.position);
                centroid.divideScalar(vertices.length);
            }
        }
        this.spatialIndex.insert({ id: face.id, position: centroid, type: 'face' });
    }

    /**
     * Evaluate a ruled face at `S(0.5, 0.5)` for use as a spatial-index
     * centroid. Returns `null` for non-ruled faces (so the caller uses
     * the vertex-average fast path). Also returns `null` if rail
     * sampling fails — defensive guard against corrupt surface data.
     *
     * See {@link indexFace} for the full motivation. By
     * ADR-003/004 the boundary walks rail A in forward (u=0→1) and
     * rail B in reverse (u=1→0), so both rails' `u=0.5` samples
     * coincide with the surface's `u=0.5` midpoint.
     */
    private ruledSurfaceMidpoint(face: Face): Vector3 | null {
        if (!hasRails(face.surface)) return null;
        const { railA, railB } = face.surface;
        const aSamples = sampleHalfEdgeUniform(railA, 3);
        const bSamples = sampleHalfEdgeUniform(railB, 3);
        const aMid = aSamples[1];
        const bMid = bSamples[1];
        if (!aMid || !bMid) return null;
        return new Vector3().addVectors(aMid, bMid).multiplyScalar(0.5);
    }

    /**
     * Compute an average "face normal" over a vertex path via Newell's
     * method. Semantics and caller contract:
     *
     * The full contract is on `computePathNormal`, which this calls.
     */
    computePathNormal(vertices: Vertex[]): Vec3Out {
        return computePathNormal(this, vertices);
    }

    /**
     * Point-in-face containment test. Used by `detectFace` to decide
     * whether a newly closed loop should be routed into an existing
     * face's `innerLoops` (ADR-006, H2+).
     *
     * Dispatches on the face's underlying surface (ADR-008):
     *
     * - **Planar outer loops** (the default, and ruled descriptors
     *   that happen to be flat) use a 2D ray-cast in the face's
     *   tangent frame. Arc edges on the outer loop are densified
     *   adaptively so the crossing count correctly accounts for arc
     *   bulges — the old predicate tested only vertex positions and
     *   misclassified points inside an outward bulge or outside an
     *   inward bite.
     *
     * - **Ruled outer loops that are genuinely non-planar** invert
     *   the face's bilinear parameterization at the query point and
     *   check whether the resulting (u, v) falls inside the patch
     *   with acceptable residual. This unblocks punching holes
     *   through twisted ruled quads. Inner loops are projected into
     *   the same `(u, v)` space and the sample is even-odd-tested
     *   against every projected polygon — samples that land inside a
     *   hole return false (ADR-008 H4 full).
     *
     * Planar branch: after the on-plane + outer-loop test succeeds,
     * every inner loop is projected into the same 2D tangent frame
     * and the sample is even-odd tested against each projected
     * polygon — samples that land inside a hole return false
     * (symmetric with the ruled branch's fix).
     *
     * @param point - Query point in world space.
     * @param face - Candidate enclosing face.
     * @param planarTolerance - Max allowed distance from the face's plane
     *   (planar branch) or from the bilinear patch (ruled branch).
     *
     * @internal Non-`private` so `detectFace` (`FaceDetection.ts`) can run the ADR-006 H2 hole-routing
     * containment checks with the exact pre-extraction semantics. Not
     * public kernel API. The containment family this method fronts
     * (`pointInFaceTrimmedTriState` + planar/ruled branches) lives in
     * `PointLocation.ts`; this boolean front
     * stays on the class and dispatches through
     * `this.pointInFaceTrimmedTriState` so instance-level overrides
     * (see `PointInFace.triState.test.ts`) keep intercepting.
     */
    pointInFaceTrimmed(pointIn: Vec3Like, face: Face, planarTolerance = FACE_PLANARITY): boolean {
        const point = toVector3(pointIn);
        // Backward-compatible boolean wrapper around the tri-state
        // version. Treats 'indeterminate' as 'outside' — the safe
        // default for hole-routing callers that need a definitive
        // inside-the-face answer. Callers that want to distinguish
        // 'indeterminate' from 'outside' should call
        // `pointInFaceTrimmedTriState` directly.
        return this.pointInFaceTrimmedTriState(point, face, planarTolerance) === 'inside';
    }

    /**
     * R2 — tri-state containment predicate.
     *
     * Returns one of:
     *   - `'inside'`     — point is on the face's trimmed region
     *                      (within outer loop, NOT in any inner loop).
     *   - `'outside'`    — definitively on the OPPOSITE side of some
     *                      boundary (outer loop ray cast misses, or
     *                      the point lies inside a definitively-traced
     *                      inner loop).
     *   - `'indeterminate'` — couldn't fully resolve. Specifically:
     *                      (a) an inner loop's UV inversion didn't
     *                      converge, or (b) an inner loop projected
     *                      to fewer than 3 distinct 2D points. The
     *                      face's outer loop accepted the point but
     *                      we can't confirm it's not in a hole.
     *
     * Callers that need a strict `inside` (the default for hole-
     * routing and H2 enclosing-face search) should treat
     * `'indeterminate'` as `'outside'`. Callers that want maximum
     * recall (e.g., validation passes that warn-and-proceed) can
     * treat `'indeterminate'` as `'inside'` with explicit awareness
     * of the uncertainty.
     *
     * Replaces the prior "warn and silently continue" smell where an
     * inner-loop inversion failure was hidden and the function
     * defaulted to `true` (in-face) without surfacing the uncertainty.
     *
     * @internal
     */
    pointInFaceTrimmedTriState(
        pointIn: Vec3Like,
        face: Face,
        planarTolerance = FACE_PLANARITY,
    ): ContainmentResult {
        const point = toVector3(pointIn);
        // Implementation extracted to PointLocation.ts — this facade delegate keeps the call sites and
        // instance-level overridability
        // (PointInFace.triState.test.ts) unchanged.
        return pointInFaceTrimmedTriStateImpl(this, point, face, planarTolerance);
    }

    /**
     * Planarity check on a face's outer-loop vertices: do they all lie
     * within `tol` of the Newell plane? Called by `pointInFaceTrimmed`
     * to pick between the planar ray-cast branch and the ruled UV-space
     * branch.
     *
     * Also used by the offset tool as the geometric planarity
     * gate for the offset gesture (ADR-003 quad invariant — every quad
     * carries a `ruled` descriptor, even when its four corners are
     * coplanar; the descriptor alone is not a reliable curvature signal
     * post-ADR-003). The offset tool needs a single face plane to offset
     * perpendicular to; a face whose outer loop is geometrically planar
     * has one, regardless of whether its surface descriptor is `planar`
     * or `ruled`. Twisted ruled surfaces (cylinder sides, half-disk
     * extrude sides) fail this test and are correctly refused.
     */
    isFaceOuterLoopPlanar(face: Face, tol: number): boolean {
        // Implementation extracted to PointLocation.ts — this facade delegate is the public API.
        return isFaceOuterLoopPlanarImpl(this, face, tol);
    }

    /**
     * Public ADR-026 Phase 2(a-curved) — project a world-space point
     * onto a ruled (or developable-bezier) face's `(u, v)` parameter
     * space, returning the parameter pair that minimizes the residual
     * distance to the patch.
     *
     * Thin wrapper over `invertRuledBilinear` (`PointLocation.ts`) so the
     * sub-region bump path (`SubRegionExtrude.extrudeFaceSubRegionBump`)
     * can locate each inscribed-loop vertex's host `(u, v)` and ask
     * `RuledSurface.normalAt` for the true surface normal there.
     * Centralizing the monogon self-loop flip resolution (the G2
     * `useFlippedB` xy-distance heuristic) in this one place — rather
     * than re-deriving it in the bump module — keeps the parameter
     * convention single-sourced.
     *
     * @param point - The world-space query point (expected to lie on or
     *        near the face's surface — typically an inner-loop vertex).
     * @param face - A face whose `surface` exposes a `(railA, railB)`
     *        rail pair (`kind: 'ruled'` or `'developable-bezier'`). The
     *        rail pair is read directly; the bilinear blend
     *        `S(u, v) = (1 − v)·A(u) + v·B(1 − u)` is the same for both
     *        kinds (only the rail curve TYPE differs, which the rail
     *        samplers already dispatch on).
     * @returns `{ u, v, distSq }` — the best parameter pair (with `v`
     *        clamped to `[0, 1]`; `u` unclamped) and the squared residual
     *        distance — or `null` when the face is not ruled-with-rails
     *        or the inverse cannot be computed (every sampled ruling
     *        degenerate).
     */
    projectPointToRuledUV(
        pointIn: Vec3Like,
        face: Face,
    ): {
        /** The parameter along the face's rails. Not clamped. */ u: number;
        /** The parameter across the face, from one rail to the other, clamped to [0, 1]. */ v: number;
        /** The squared distance from the point to the surface point at `(u, v)`. */ distSq: number } | null {
        const point = toVector3(pointIn);
        // Implementation extracted to PointLocation.ts — this facade delegate is the public API. The
        // implementation reads only its arguments, so no mesh
        // reference is threaded.
        return projectPointToRuledUVImpl(point, face);
    }

    /**
     * Attach a closed half-edge loop as an inner loop (hole) of a face.
     * All half-edges in the loop (walked via `.next`) get `face` set to
     * `face`; the loop's start is appended to `face.innerLoops`.
     *
     * The full contract is on `punchHole`, which this calls.
     */
    punchHole(face: Face, innerLoopStart: HalfEdge): number {
        return punchHole(this, face, innerLoopStart);
    }

    /**
     * Remove an inner loop (hole) from a face. The half-edges of the
     * loop have their `face` set to `null` (they become boundary / wire
     * edges).
     *
     * The full contract is on `fillHole`, which this calls.
     */
    fillHole(face: Face, innerLoopIndex: number): void {
        return fillHole(this, face, innerLoopIndex);
    }

    /**
     * Runs face detection on BOTH half-edges of a newly created edge.
     *
     * Not just a convenience wrapper over two `detectFace` calls: the
     * ORDER of those calls decides which of the two candidate loops
     * becomes a face, because the first to mint makes the second look
     * like an outer boundary. See `detectFacePair` in `FaceDetection.ts`
     * for what it prefers and why.
     *
     * @param h1 - The half-edge in the direction the edge was created.
     * @param h2 - Its twin.
     *
     * @internal
     */
    detectFacePair(h1: HalfEdge, h2: HalfEdge, orientSheets: boolean = false) {
        // Settle the sense of any free wire corner the
        // closing loops pass through before `.next` is walked.
        orientFreeWireCornersForClosure(this, h1, h2);
        // Implementation lives in FaceDetection.ts
        // — this facade delegate keeps the private visibility unchanged.
        // A drawn line's second side is looked at again once the first has
        // closed a face: that face may be a sheet wound against another
        // the second side's skew loop runs along (`SheetReorientation`).
        // ADR-080 W23: a flat loop is filled from the arrangement.
        detectFromArrangement(h1.curve.type !== 'line', () => detectFacePairImpl(this, h1, h2, orientSheets
            ? (second) => { editLane().orientSheetsAlongSkewLoop(this, [second]); }
            : undefined));
    }

    /**
     * Splits an existing edge at a specific point, creating a new vertex.
     * 
     * @param edge - The half-edge to split.
     * @param position - The position for the new vertex.
     * @returns The new Vertex.
     */
    splitEdge(edge: HalfEdge, positionIn: Vec3Like): Vertex {
        const position = toVector3(positionIn);
        return editLane().splitEdge(this, edge, position);
    }

    /** The vertices around a face, in loop order: its outline (`'outer'`, the default), its outline then every hole (`'all'`), or the hole at an index. */ getFaceVertices(face: Face, loop: FaceLoopSelector = 'outer'): Vertex[] {
        // A face loop is its boundary (ADR-109 phase 4: no threaded
        // slits), so this is a simple polygon's corners.
        //
        // The per-call-site `site` label is what lets this delegate to
        // the shared walker without re-tagging overruns: an earlier
        // regression asserts the onWarning text contains
        // "getFaceVertices".
        return this.walkFaceLoop(face, {
            loop,
            site: 'getFaceVertices',
        }).map((he) => he.vertex);
    }


    /**
     * Serializes the entire mesh topology and geometry to a plain JSON object.
     *
     * Vertex positions are stored as [x, y, z] arrays. All pointer
     * relationships (twin, next, prev, face, halfEdge) are stored as IDs
     * for later reconstruction via {@link fromJSON}.
     *
     * @returns A JSON-serializable snapshot of the mesh.
     */
    toJSON(): unknown {
        // Implementation extracted to HalfEdgeMeshIO.ts — this facade delegate is the public API.
        return meshToJSON(this);
    }

    /**
     * Restores the mesh from a JSON snapshot previously created by {@link toJSON}.
     *
     * Clears all existing data, then reconstructs vertices, half-edges,
     * faces, and all pointer relationships. The spatial index is rebuilt
     * from the restored vertices.
     *
     * @param data - The JSON object produced by toJSON().
     */
    fromJSON(data: unknown): void {
        // Implementation extracted to HalfEdgeMeshIO.ts — this facade delegate is the public API.
        meshFromJSON(this, data);
    }

    /** The edge nearest a point, measured to its true curve, when it lies within `tolerance` (default 0.1); otherwise `null`. */ findEdgeAtPoint(pointIn: Vec3Like, tolerance: number = 0.1): HalfEdge | null {
        return findEdgeAtPoint(this, pointIn, tolerance);
    }

    /**
     * The point of `edge` nearest `point`, on its true curve: the segment
     * for a line, the arc or ellipse itself, the nearest point of a Bezier
     * or a trim. `null` when the curve cannot be evaluated (as
     * {@link findEdgeAtPoint} skips such an edge).
     *
     * A caller that splits an edge found NEAR a point (within
     * `findEdgeAtPoint`'s tolerance) splits it here: `splitEdge` cuts an
     * arc or ellipse at the point's angle and puts the new vertex at the
     * point given, so a point off the curve left the sub-arcs' ends off
     * their vertex (found by the tool fuzzer, `offset-disc-and-chord-arc-gap`).
     */
    nearestPointOnEdge(edge: HalfEdge, pointIn: Vec3Like): Vec3Out | null {
        return nearestPointOnEdge(this, edge, pointIn);
    }

    /** The half-edges around a face, in loop order: its outline (`'outer'`, the default), its outline then every hole (`'all'`), or the hole at an index. */ getFaceEdges(face: Face, loop: FaceLoopSelector = 'outer'): HalfEdge[] {
        // Mirrors `getFaceVertices` so callers receive parallel arrays:
        // `extrudeFace` and other downstream consumers index into both
        // expecting same-length results.
        return this.walkFaceLoop(face, {
            loop,
            site: 'getFaceEdges',
        });
    }

    /**
     * Number of connected manifold components (disjoint shells) in the mesh.
     * Two faces belong to the same component when they share at least one
     * edge — i.e. one face's half-edge has a twin whose face is the other.
     * Inner loops participate in adjacency the same way as outer loops, so a
     * plug face inside an annulus' hole is counted in the same component as
     * the annulus.
     *
     * The full contract is on `countConnectedComponents`, which this calls.
     */
    countConnectedComponents(): number {
        return countConnectedComponents(this);
    }

    /**
     * Reverses the winding of a face's outer loop (and every inner loop,
     * per ADR-006 orientation convention). If the face belongs to a 2D
     * sheet component with neighbors reachable through its inner loops
     * (e.g. an annulus face whose hole contains a plug face), the whole
     * component is reversed atomically so orientation stays consistent
     * across the shared edges.
     *
     * The full contract is on `reverseFaceWinding`, which this calls.
     */
    reverseFaceWinding(face: Face): void {
        return editLane().reverseFaceWinding(this, face);
    }

    /** The ids of every vertex, half-edge and face connected to the entity with id `startId`, that entity included. */ getConnectedComponent(startId: string): Set<string> {
        return getConnectedComponent(this, startId);
    }

    /**
     * Extrudes a face along its normal, creating side walls and a new top face.
     *
     * Builds pillar edges from each base vertex to a new top vertex, connects
     * the top vertices into a closed loop (top face), and stitches quad side
     * faces between the base and top. The original face is consumed.
     *
     * **Arc edges (ADR-002):** when a base edge carries an arc curve, the
     * corresponding top edge receives an independent clone of that arc with
     * the same radius/sweep/normal, and the side face is tagged as a ruled
     * surface. The top arc's center is translated
     * by the extrude offset so that the top face geometry matches the base
     * face geometry. For interactive drag (distance === 0 at call time), the
     * caller must receive the list of top arc curves via the `out` parameter
     * and translate their centers in lockstep with the top vertex positions.
     *
     * **Tapered extrude (ADR-002 Level 2):** when `scale !== 1`, each top
     * vertex is moved toward/away from the base loop's `taperPivot` (the
     * center its arcs share, else its area centroid) by `scale`,
     * producing a frustum whose top cross-section is a scaled copy of the
     * base. Scaled top arcs have their center and radius scaled around the
     * same pivot. Arc-bounded side faces are tagged as ruled surfaces.
     * Straight-edge side faces remain planar
     * trapezoids (not tagged as ruled). `scale === 1` is Level 1 behavior
     * exactly.
     *
     * **Apex collapse (ADR-002 Level 2b):** when `scale === 0` (within
     * tolerance), rail B degenerates to a single apex vertex. The top face
     * disappears; each side face becomes a triangle sharing the apex.
     * A FREE face (no neighbor across any edge) is reused as the bottom
     * cap with reversed winding, so the result is a closed pyramid/cone
     * solid. A face that has a neighbor (the top of a closed box) is
     * removed and the fan takes its place. The apex vertex is
     * published on the `out` parameter as `apexVertex`, and `topFace` is
     * `undefined` (no top face exists). Callers can also retrieve the
     * apex from the returned vertex array (length 1 in this case).
     * `scale < 0` is still rejected.
     *
     * @param face - The face to extrude.
     * @param distance - Offset distance along the face normal. Zero creates
     *        topology only (useful for interactive drag).
     * @param out - Optional out-parameter receiving the top face, top arc
     *        curves, and (for apex collapse) the apex vertex.
     *        Safe to omit.
     * @param scale - Uniform scale factor applied to the top cross-section
     *        around the base loop's `taperPivot`. Default 1 (parallel extrude).
     *        Must be >= 0. `scale === 0` triggers the apex-collapse path.
     * @returns The newly created top vertices, in the same winding order as
     *          the original face vertices. For apex collapse, returns a
     *          single-element array containing the apex vertex.
     */
    extrudeFace(
        face: Face,
        distance: number,
        out?: {
            /** The face at the top of the extrusion. Absent when the top closes to a point. */ topFace?: Face;
            /** The arc and ellipse curves of the top's loops, so a caller can move them with the top. */ topArcCurves?: Array<ArcCurve | EllipseCurve>;
            /** The Bezier curves of the top's loops, so a caller can move their control points with the top. */ topBezierCurves?: BezierKindCurve[];
            /** The vertex the top closes to when `scale` is 0. */ apexVertex?: Vertex;
            /** The vertices of wires inside the face that were carried up to the top. */ carriedVertices?: Vertex[];
            /** The positions the top's copied surface-crossing curves pass through, so a caller can move them with the top. */ carriedPoints?: Vec3Out[] },
        scale: number = 1,
    ): Vertex[] {
        // Lineage carry-forward. When the source face
        // carries an authoring-provenance record (e.g. a plan-camera
        // traced footprint), every face this extrusion derives (side
        // walls + the backfill cap; the translated source cap keeps its
        // own record by identity) receives a clone of it, so the
        // plan-camera origin travels into the prism. A pure data copy in
        // the facade — it wraps every impl path (regular, tapered, apex
        // collapse, tangent-developable) without touching topology code,
        // and costs nothing when the source has no lineage.
        const sourceLineage = face.lineage;
        const preFaceIds = sourceLineage ? new Set(this.faces.keys()) : null;
        // ADR-128 D2 — the face the gesture moves is the source face, carried:
        // it keeps its tags (the walls and the cap left behind are new).
        const o: NonNullable<typeof out> = out ?? {};
        const sourceTags = face.tags;
        const result = requireCurvedSurfaceBuilders().extrudeFace(this, face, distance, o, scale);
        if (o.topFace && o.topFace !== face) {
            if (sourceTags && !o.topFace.tags) o.topFace.tags = sourceTags;
            markCarried(o.topFace);
        }
        if (sourceLineage && preFaceIds) {
            for (const [id, f] of this.faces) {
                if (!preFaceIds.has(id) && !f.lineage) {
                    f.lineage = cloneEntityLineage(sourceLineage);
                }
            }
        }
        return result;
    }

    /**
     * Creates a general ruled surface face between two existing boundary
     * half-edges (the "rails"). The resulting face is bounded by the two
     * rail edges plus two new straight "ruling" edges connecting their
     * endpoints.
     *
     * The full contract is on `loftBetweenEdges`, which this calls.
     */
    loftBetweenEdges(railAEdge: HalfEdge, railBEdge: HalfEdge): Face | null {
        return requireCurvedSurfaceBuilders().loftBetweenEdges(this, railAEdge, railBEdge);
    }

    /**
     * ADR-028 Phase R1.1 — weld two open boundary rings into a closed
     * tube of ruled-quad faces (the seam closure for a full-2π revolve).
     *
     * The full contract is on `weldSeamRingsToTube`, which this calls.
     */
    weldSeamRingsToTube(
        ringA: Vertex[],
        ringAFree: HalfEdge[],
        ringB: Vertex[],
        ringBFree: HalfEdge[],
    ): Face[] {
        return requireCurvedSurfaceBuilders().weldSeamRingsToTube(this, ringA, ringAFree, ringB, ringBFree);
    }

    /**
     * ADR-028 Phase R2 — build a faceted surface of revolution from an
     * OPEN profile, collapsing axis-touching endpoints to a single pole
     * apex (sphere / dome construction).
     *
     * This is the open-wire-chain sibling of {@link revolveProfileFaceted}
     * (which consumes a closed `Face`). Where the closed path extrudes a
     * cap ring N times, an open profile has no cap to extrude — so this
     * builds the station rings of vertices explicitly and wires every band
     * face from scratch in one consistent DCEL pass (the same manual-wiring
     * idiom as {@link extrudeFaceApexCollapse} and
     * {@link weldSeamRingsToTube}: no `sortEdgesAtVertex` mid-construction,
     * which would read half-built loops — ADR-053 Risk #1).
     *
     * ## Pole collapse
     *
     * A profile endpoint flagged on the axis (`poleFlags[j] === true`)
     * sweeps to zero radius: instead of an `N`-fold ring of coincident
     * vertices (a non-manifold zero-radius spike), all its rotated copies
     * collapse to ONE shared **apex** vertex. The band adjacent to a pole
     * is then a **triangle fan** converging on the apex (one quad rail
     * degenerates because both its endpoints are the apex); non-pole bands
     * are ordinary ruled quads. Both endpoints on the axis → two poles
     * (sphere); one endpoint → one pole (dome).
     *
     * ## Seam handling
     *
     * For a full 2π sweep the last station IS station 0 (the same ring
     * vertices are reused for the wrap-around band), so the seam carries
     * **no duplicate vertices** — the structural equivalent of the R1.1
     * {@link weldSeamRingsToTube} guarantee, achieved here by construction
     * rather than by welding two pre-existing free rings (an open build has
     * none to weld). For a partial sweep the two angular end stations get
     * planar **cap** faces closing the wedge (the profile polyline closed
     * by a chord from the last profile vertex back to the first).
     *
     * ## Topology
     *
     * - **Sphere** (both ends poles, full 2π): a closed genus-0 solid,
     *   `χ = V − E + F = 2`. Two triangle fans + `M−3` quad bands.
     * - **Dome** (one end pole, full 2π): a hemisphere-bowl open shell
     *   whose off-axis end is a free boundary ring — disk topology,
     *   `χ = 1`.
     * - **Partial sweep**: an open wedge capped at both angular ends —
     *   disk topology, `χ = 1`.
     *
     * @param profileVerts - The ordered open profile vertices `P[0..M-1]`
     *        (M ≥ 2), already present in the mesh. Walk order defines the
     *        band correspondence; the chain is treated as open (no segment
     *        between `P[M-1]` and `P[0]`).
     * @param poleFlags - Per-vertex axis-touch flags, parallel to
     *        `profileVerts`. Only the two endpoints (`0` and `M−1`) may be
     *        flagged; an interior pole would split the surface and is
     *        rejected.
     * @param rotate - Maps a profile position + station index to its
     *        rotated world position. The caller owns the axis math; this
     *        method owns only the topology.
     * @param segments - Angular subdivisions `N` (≥ 3 for a full revolve, ≥ 1 otherwise).
     * @param fullRevolve - `true` for a full-2π closure (stations
     *        `0..N−1`, wrap band `N−1 → 0`, no caps); `false` for a partial
     *        sweep (stations `0..N`, caps at stations `0` and `N`).
     * @param caps - `false` leaves a partial sweep open at its ends.
     * @returns The created faces split into `sideFaces` (the band quads /
     *          fan triangles) and `capFaces` (the two angular end caps, or
     *          `[]` for a full revolve), plus the `apexVertices` actually
     *          created (0, 1, or 2).
     */
    revolveOpenProfileRings(
        profileVerts: Vertex[],
        poleFlags: boolean[],
        rotateIn: (position: Vec3Out, station: number) => Vec3Like,
        segments: number,
        fullRevolve: boolean,
        caps = true,
    ): {
        /** The faces the profile swept out. */ sideFaces: Face[];
        /** The two end caps of a partial revolve, or none for a full one. */ capFaces: Face[];
        /** The vertices made where the profile touches the axis: none, one or two. */ apexVertices: Vertex[] } {
        const rotate = (position: Vector3, station: number): Vector3 => toVector3(rotateIn(position, station));
        return requireCurvedSurfaceBuilders().revolveOpenProfileRings(this, profileVerts, poleFlags, rotate, segments, fullRevolve, caps);
    }

    /**
     * ADR-009 F.2 — create a developable (1, 3) Bezier face between
     * two cubic-Bezier rails that satisfy the Lang–Röschel ladder
     * condition.
     *
     * The full contract is on `makeDevelopableBezierFace`, which this calls.
     */
    makeDevelopableBezierFace(railA: HalfEdge, railB: HalfEdge): Face | null {
        return requireCurvedSurfaceBuilders().makeDevelopableBezierFace(this, railA, railB);
    }

    /**
     * ADR-009 F.3a — "make developable" authoring primitive.
     *
     * The full contract is on `makeDevelopableBezierFaceFromRail`, which this calls.
     */
    makeDevelopableBezierFaceFromRail(
        rail: HalfEdge,
        family: RulingFamily,
    ): Face | null {
        return requireCurvedSurfaceBuilders().makeDevelopableBezierFaceFromRail(this, rail, family);
    }

    /**
     * ADR-031 F5c-kernel — create a tangent-developable face from a
     * cubic directrix and a constant ruling parameter range. The
     * directrix may be any of `BezierCurve` (non-rational cubic),
     * `RationalBezierCubic`, or `NurbsCurveCubic` (cubic clamped) —
     * §7 admits the first; §8 extends to the latter two.
     *
     * The full contract is on `makeTangentDevelopableFace`, which this calls.
     */
    makeTangentDevelopableFace(
        directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic,
        sRange: readonly [number, number],
    ): Face | null {
        return requireCurvedSurfaceBuilders().makeTangentDevelopableFace(this, directrix, sRange);
    }

    /**
     * ADR-009 F5a Phase 3d-kernel — create a free-standing face whose
     * interior surface is a rational bicubic Bezier patch.
     *
     * The patch carries a 4×4 net of control points and a 4×4 net of
     * positive weights, both stored row-major in flat arrays of length
     * 16. With `i` indexing the u-direction and `j` the v-direction,
     * the surface is
     *
     *   S(u, v) = (Σ_{i,j} B_i(u) B_j(v) w_{i,j} P_{i,j})
     *           / (Σ_{i,j} B_i(u) B_j(v) w_{i,j})
     *
     * for `(u, v) ∈ [0, 1]²`. The four corner controls coincide with
     * the surface corners:
     *
     *   `P_{0,0} = S(0, 0)`   `P_{3,0} = S(1, 0)`
     *   `P_{0,3} = S(0, 1)`   `P_{3,3} = S(1, 1)`
     *
     * **Boundary derivation.** The four boundary curves are themselves
     * rational cubic Beziers extracted directly from the rows / columns
     * of the 4×4 net. The face's outer loop is a 4-edge cycle whose
     * half-edge curves are exactly those derived rational cubics. The
     * boundary walk (CCW from the surface's outward normal) is:
     *
     *   `(u=0,v=0)` → `(u=1,v=0)` via row `v = 0`           — `edgeV0`
     *   `(u=1,v=0)` → `(u=1,v=1)` via column `u = 1`        — `edgeU1`
     *   `(u=1,v=1)` → `(u=0,v=1)` via row `v = 1` (reversed) — `edgeV1`
     *   `(u=0,v=1)` → `(u=0,v=0)` via column `u = 0` (reversed) — `edgeU0`
     *
     * The half-edges walk the boundary; their twins walk the outside
     * loop. Each curve object is shared between a half-edge pair via
     * the `EdgeCurve` twin-sharing convention (same pattern as
     * `ArcCurve` / `BezierCurve` / `RationalBezierCubic`).
     *
     * **Free-standing.** No twin half-edge is wired into any other
     * face; the face is created standalone with its twins left in the
     * outside loop. Mirrors `makeTangentDevelopableFace` /
     * `makeDevelopableBezierFaceFromRail`'s "fresh free face" pattern.
     *
     * **Rejection paths.** Returns `null` if any precondition fails;
     * the mesh is left untouched.
     *
     *   - `controls.length !== 16` or `weights.length !== 16`.
     *   - Any weight is `≤ 0` or non-finite (rational evaluation
     *     requires positive weights; see `RationalBezierSurfaceMath`).
     *   - Any control component is non-finite.
     *   - All four corner controls coincide (zero-area patch — would
     *     produce a degenerate boundary loop).
     *
     * Caller-side mutation of the passed-in `controls` / `weights`
     * arrays does NOT affect the face: the builder snapshots both into
     * freshly allocated arrays of fresh `Vector3` instances. The
     * boundary curves' control points are likewise fresh clones so the
     * mesh owns its full geometric state.
     *
     * @param controls Row-major 4×4 control net (length 16).
     * @param weights Row-major 4×4 weight net (length 16, all > 0).
     * @returns The newly created face, or `null` on any precondition
     *          failure.
     */
    makeRationalBezierBicubicPatchFace(
        controlsIn: readonly Vec3Like[],
        weights: readonly number[],
    ): Face | null {
        const controls = toVector3s(controlsIn);
        return requireCurvedSurfaceBuilders().makeRationalBezierBicubicPatchFace(this, controls, weights);
    }

    /**
     * ADR-035 Phase 1 — author a free-standing face carrying a full
     * `NurbsSurfaceBicubic` as its interior surface (the "single-source
     * NURBS face" design).
     *
     * The full contract is on `makeNurbsSurfaceBicubicFace`, which this calls.
     */
    makeNurbsSurfaceBicubicFace(surface: NurbsSurfaceBicubic): Face | null {
        return requireCurvedSurfaceBuilders().makeNurbsSurfaceBicubicFace(this, surface);
    }

    /**
     * Offsets a planar face inward (or outward for negative distance),
     * creating an inner face and connecting "frame" quads between the
     * original boundary and the new offset boundary.
     *
     * @param face - The face to offset.
     * @param distance - Positive = inset, negative = outset.
     * @returns The newly created inner face and its vertices, or null on failure.
     */
    offsetFace(face: Face, distance: number): {
        /** The new inner face. */ face: Face,
        /** The new inner face's vertices. */ vertices: Vertex[] } | null {
        return requireCurvedSurfaceBuilders().offsetFace(this, face, distance);
    }
    /**
     * Inverse Euler Operator: Kill Vertex (KEV-like).
     *
     * Removes a degree-2 vertex and merges its two incident edges into a
     * single edge. Commonly used to clean up collinear subdivisions after
     * edge splits. Isolated vertices (degree 0) are simply deleted.
     *
     * @param v - The vertex to remove. Must have exactly 0 or 2 incident edges.
     * @returns True if the vertex was successfully removed, false if its
     *          degree is not 0 or 2 (including a vertex whose `halfEdge`
     *          pointer is null while a half-edge is still headed at it).
     */
    killVertex(v: Vertex): boolean {
        return editLane().killVertex(this, v);
    }

    /**
     * Inverse Euler Operator: Kill Edge (KEF-like).
     *
     * The full contract is on `killEdge`, which this calls.
     */
    killEdge(edge: HalfEdge): boolean {
        return editLane().killEdge(this, edge);
    }

    /**
     * Finds and splits any edges that intersect with the segment [start, end].
     *
     * Thin wrapper around {@link splitEdgesByCutter} with a {@link LineCutter}.
     * Preserves the legacy `Vertex[]` return type for callers that don't need
     * the parameter / pre-existing flags.
     *
     * @returns Sorted list of intersection vertices (existing or newly-created),
     *          ordered by distance along the segment from `start` to `end`.
     */
    splitEdgesBySegment(startIn: Vec3Like, endIn: Vec3Like): Vertex[] {
        const start = toVector3(startIn);
        const end = toVector3(endIn);
        return editLane().splitEdgesBySegment(this, start, end);
    }

    /**
     * Find an existing vertex within `tol` of the given world-space point.
     *
     * Uses the spatial index for O(log N) lookup. Returns the closest match
     * within tolerance, or null if none.
     */
    findVertexAt(positionIn: Vec3Like, tol: number = activeWeldTolerance()): Vertex | null {
        const position = toVector3(positionIn);
        return editLane().findVertexAt(this, position, tol);
    }

    /**
     * Duplicates a set of vertices and all edges/faces fully contained
     * within that set, in place (the copy is coincident with its source;
     * the caller moves it).
     *
     * "Fully contained" means: an edge is duplicated only if both its
     * endpoints are in the vertex set; a face is duplicated only if every
     * vertex of its outer loop is in the vertex set, with each of its
     * inner loops whose vertices are. A copied edge has its own copy of
     * the source edge's curve and a copied face of its surface; see
     * `DuplicateEntities.ts` for how the copy is built and for what a
     * `surface-trim` edge or `host-patch` face becomes when its host is
     * left behind.
     *
     * Reports which copy each original became: vertex → vertex,
     * half-edge → the copy running the same way, face → the copied face.
     * A caller holding edge or face ids (a selection) can follow them
     * onto the copy. An entity with no copy has no entry.
     *
     * @param vertexIds - IDs of the vertices to duplicate.
     */
    duplicateEntitiesMapped(vertexIds: Set<string>): DuplicateEntitiesMap {
        // Implementation in DuplicateEntities.ts.
        return editLane().duplicateEntitiesMapped(this, vertexIds);
    }

    // --- IGeometryKernel Implementation Wrapper ---

    /**
     * A copy of this mesh sharing no entity or value with it: what
     * `fromJSON(toJSON())` gives, made directly (`MeshClone.ts`).
     */
    clone(): HalfEdgeMesh {
        const newMesh = new HalfEdgeMesh();
        if (!editLane().cloneMeshInto(this, newMesh)) newMesh.fromJSON(this.toJSON());
        else if (editLane().CHECK_MESH_CLONE) {
            const viaJSON = new HalfEdgeMesh();
            viaJSON.fromJSON(this.toJSON());
            const a = JSON.stringify(newMesh.toJSON()), b = JSON.stringify(viaJSON.toJSON());
            if (a !== b) throw new Error('clone: the structural copy saves differently from the JSON round trip');
        }
        return newMesh;
    }
}


