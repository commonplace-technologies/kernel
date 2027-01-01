/**
 * The kernel's tessellation and pick contract: what the viewport draws,
 * as triangles, edge polylines and the ids they belong to.
 *
 * `KernelQuery.ts` reads the model by id; this reads it as something to
 * draw. The renderer consumes only what this hands out: typed arrays of
 * positions and normals, polylines, and the face, edge and vertex ids
 * each piece belongs to (which is what a pick or a drag maps back
 * through). Never a `Face`, a `HalfEdge` or the mesh, so the kernel
 * behind it can change without the renderer changing. It is a seam
 * module: any host file may import it.
 *
 * ## Incremental
 *
 * One tessellation per kernel instance ({@link kernelTessellation}). Each
 * {@link KernelTessellation.frame} re-emits only the faces and edges
 * whose content changed since the last frame, and hands back the same
 * record objects for the rest, so a consumer can tell what changed by
 * identity. What changed is read off the entity's content, not a version
 * counter, so no mutation site has to bump anything: the key the
 * face-model cache builds, folded into a digest (`TessellationCache.ts`
 * says what goes in it). That part is off first paint
 * ({@link loadTessellationDigest}): the first frame, which emits
 * everything anyway, starts its load, and until it lands every frame
 * re-emits everything (the first edit after it lands too, once).
 *
 * ## Equal to what the renderer drew before
 *
 * The triangles, normals, corner ids and polylines are exactly the
 * renderer's former readings (`ViewportFill.ts` holds them, lifted
 * verbatim), in the same order: faces in `mesh.faces` order, edges in
 * `mesh.halfEdges` order, each edge once. `KernelTessellation.test.ts`
 * holds the two equal.
 * @internal
 */
import { FaceLoopCorruption } from './DegeneracyErrors';
import { kernelPart } from '../kernelPart';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { Model } from '../Model';
import { meshOrNull } from './ModelTable';
import { hostPatchImplOrNull, loadHostPatchImpl, type HostPatchViewportFill } from './HostPatchCore';
import { editLane, editLaneOpsLoaded } from './EditLane';
import { faceFillTriangles } from './FaceFillTriangles';
import { edgeOf } from './RadialRingCore';
import { meshVisibility, type MeshVisibility, type VisibilityContext } from './KernelVisibility';
import { computeIsometryScore } from '../analysis/GaussianCurvature';
import {
    collectPointMarkPositions,
    edgeOverlayCurveSamples,
    emitViewportFace,
    resolveHostPatchViewportFill,
    selectedEdgeSegments,
    softEdgeSmoothNormals,
    type FaceColorContext,
    type ViewportFaceFillSinks,
} from './ViewportFill';
import type { KernelHost } from './KernelHost';
import { JournalMap, type JournalReader } from './KernelJournal';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { OWN_SIZE_DEVIATION, displayDeviationRule, quantizedLinear, type ChordDeviation } from './RenderDeviation';
import { forgetKeptDrawings } from './SamplerTape';

/**
 * What a frame is drawn with.
 * @internal
 */
export interface TessellationOptions {
    /** The curvature heatmap is on: a ruled strip carries its curvature samples and rulings. */
    readonly curvature: boolean;
    /** Face debug colors are on (they override the curvature ramp). */
    readonly faceDebug: boolean;
    /**
     * The context's `linear` (1e-6 × the model's diagonal), when set: the
     * frame draws each curve at its own render deviation, never coarser
     * than `1000 · linear` (`RenderDeviation.displayDeviationRule`), with
     * `linear` rounded to a power of two (`quantizedLinear`).
     */
    readonly linear?: number;
    /**
     * What hides an entity beyond its own flag (ADR-128 slice 2: the
     * document's hidden tags, tag visibility). Absent: the flags only.
     */
    readonly visibility?: VisibilityContext;
}

/**
 * A face's color attributes, as plain values.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceAttributes {
    /** The face's id. */
    readonly id: string;
    /** The face's color, as a CSS color string, when it has one of its own. */
    readonly color?: string;
    /** After solids and voids are composed: `'exterior'` for a face of a solid facing out, `'interior'` for one facing into a void. Absent on a face never composed. */
    readonly kind?: 'exterior' | 'interior';
}

/**
 * One face's fill: flat triangles, three vertices each.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceTriangles {
    /** The face the triangles fill. */
    readonly face: FaceAttributes;
    /** Vertices in {@link positions} (three per triangle). */
    readonly triangleVertexCount: number;
    /**
     * `x, y, z` per vertex, in model coordinates and single precision: a
     * float keeps about seven significant digits, so a million units from
     * the origin it steps by 1/16 of a unit, and detail finer than that
     * merges. The kernel's own geometry stays double precision; a host
     * drawing a model far from the origin moves it near the origin (or
     * draws about a local origin) before tessellating.
     */
    readonly positions: Float32Array;
    /** `x, y, z` per vertex. */
    readonly normals: Float32Array;
    /** The vertex slots that sit on a model vertex (the slots a drag moves), … */
    readonly cornerSlots: Uint32Array;
    /** … and that vertex's id, slot by slot. */
    readonly cornerIds: readonly string[];
    /** A ruled strip in curvature mode: `K` per column boundary, padded with 0 at the ends. */
    readonly rulingKFull?: readonly number[];
    /** A ruled strip in curvature mode: its columns. */
    readonly rulingQuadCount?: number;
    /** A ruled strip cut into rows (a face that twists): its rows. */
    readonly rulingRows?: number;
    /** A ruled strip in curvature mode: each ruling as two points, `x, y, z` each. */
    readonly rulings: Float64Array | null;
}

/**
 * One edge as the viewport inks it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EdgePolyline {
    /** The edge's id (its canonical half's). */
    readonly id: string;
    /** The id of the vertex the edge starts at. */
    readonly startId: string;
    /** The id of the vertex the edge ends at. */
    readonly endId: string;
    /** Whether the edge is soft: drawn as a smooth fold between its faces rather than as a crease. */
    readonly soft: boolean;
    /** A crease's mark (ADR-123), which the viewport draws: valley dashed, mountain dash-dot. */
    readonly crease?: 'mountain' | 'valley';
    /** Along its curve (`true`), or the chord between its ends (two points). */
    readonly curved: boolean;
    /** `x, y, z` per point, start to end. */
    readonly points: Float64Array;
}

/**
 * Everything the viewport draws of the model, and what this frame re-emitted.
 *
 * The lists are the caller's. The face and edge records in them are the
 * tessellation's own, handed out again by later frames for whatever did
 * not change: each is frozen, and its typed arrays (`positions`,
 * `normals`, `points`, …) are read-only by contract (copy before
 * changing one). None of it is the model: writing into a frame never
 * changes the model.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface TessellationFrame {
    /** Every face with a fill, in model order. */
    readonly faces: readonly FaceTriangles[];
    /** Every edge with two ends, in model order. */
    readonly edges: readonly EdgePolyline[];
    /** The faces this frame tessellated afresh (the rest are last frame's records). */
    readonly reemittedFaces: readonly string[];
    /** The edges this frame tessellated afresh. */
    readonly reemittedEdges: readonly string[];
    /**
     * Set when this frame is `from` with records added or removed: where
     * each of its edges and faces was in `from` (`-1`: not there, a new
     * record). The renderer copies the rest of `from`'s buffers in runs.
     */
    readonly spliced?: FrameSplice;
}

/**
 * Where a spliced frame's records were in the frame before it
 * ({@link TessellationFrame.spliced}).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FrameSplice {
    /** The frame before this one. */
    readonly from: TessellationFrame;
    /** `edges[i]`: the index in `from.edges` of this frame's edge `i`, or −1. */
    readonly edges: Int32Array;
    /** `faces[i]`: the index in `from.faces` of this frame's face `i`, or −1. */
    readonly faces: Int32Array;
}

/**
 * Points with the id of the entity at each: `ids[i]` is at `positions[3i..3i+2]`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface IdPoints {
    /** The entity ids, one per point. */
    readonly ids: readonly string[];
    /** `x, y, z` per point, in the order of `ids`. */
    readonly positions: Float64Array;
}

/**
 * The tessellation side of the kernel. {@link kernelTessellation} makes
 * (or finds) the one for a kernel instance.
 * @internal
 */
export interface KernelTessellation {
    /** Always `'half-edge'`: names the kind of model drawn. */
    readonly kind: 'half-edge';
    /** The model's triangles and edge polylines, re-emitting only what changed. */
    frame(options: TessellationOptions): TessellationFrame;
    /** A vertex's position (what a drag moves a corner's slots to), or `null`. */
    position(vertexId: string): readonly [number, number, number] | null;
    /** Every vertex's position. */
    vertices(): IdPoints;
    /** The average of each face's outline corners (faces with none are left out). */
    faceCentroids(): IdPoints;
    /** The plotted point marks (vertices on no edge), `x, y, z` each. */
    pointMarks(visibility?: VisibilityContext): Float64Array;
    /**
     * The selected edges' segments along their curves (an edge is lit
     * when any half of any of its uses is in `selection`), two points a
     * segment.
     */
    selectedEdgeSegments(selection: ReadonlySet<string>): Float64Array;
    /** The selected vertices' positions, in model order. */
    selectedVertexPositions(selection: ReadonlySet<string>): Float64Array;
    /** The selected faces' triangles (the surface-following fill), or `null` for none. */
    selectedFaceTriangles(selection: ReadonlySet<string>): Float32Array | null;
    /**
     * A face's isometry score (max `|K|`), for the curvature heatmap; 0 for
     * an unknown id, `null` for a face the analysis could not sample.
     */
    curvatureScore(faceId: string): number | null;
    /**
     * A face's Surface Type class (a row of geometry classes),
     * or `null` for an unknown id or before {@link loadGeometryClass} lands.
     */
    surfaceClass(faceId: string): number | null;
    /**
     * An edge's Edge Type class (a row of geometry classes),
     * by any half's id, or `null` as {@link surfaceClass}.
     */
    edgeClass(edgeId: string): number | null;
    /**
     * The curvature map's samples for a drawn face (`CurvatureField`): `K`,
     * `H` (signed against `normals`) and the larger principal curvature
     * per vertex of `positions`; `null` for an unknown id, a face whose
     * surface cannot be read, or before {@link loadGeometryClass} lands.
     */
    curvatureSamples(faceId: string, positions: Float32Array, normals: Float32Array): Float32Array | null;
    /**
     * A curved face's isocurves (`analysis/AnalysisLines.ts`), `count − 1`
     * each way, as line segments clear of the drawn chords; empty for a
     * flat face, `null` for an unknown id or before
     * {@link loadGeometryClass} lands.
     */
    isocurves(faceId: string, count: number): Float32Array | null;
    /**
     * The curvature combs of the curved edges among `edgeIds` and the
     * edges of the faces among them (every curved edge when `null`), at one
     * scale: the longest hair a tenth of the longest edge, times `gain`.
     * Line segments; empty before {@link loadGeometryClass} lands.
     */
    curvatureCombs(edgeIds: ReadonlySet<string> | null, gain: number): Float32Array;
    /** A lazy evaluator the fill waits on is not loaded yet (the face draws on its fallback meanwhile). */
    awaitsEvaluator(): boolean;
    /** Load what {@link awaitsEvaluator} waits on. */
    loadEvaluator(): Promise<unknown>;
}

type GeometryClassModule = typeof import('../analysis/GeometryClass');
let geometryClassImpl: GeometryClassModule | null = null;

/**
 * Load the surface analysis (off first paint): the Surface Type and Edge
 * Type classifier and the curvature map's samples. The tessellation's
 * `surfaceClass`, `edgeClass` and `curvatureSamples` read `null` until it
 * lands.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadGeometryClass(): Promise<void> {
    return geometryClassPart().then(() => undefined);
}

const geometryClassPart = kernelPart('geometry-class', () =>
    import('../analysis/GeometryClass').then((m) => (geometryClassImpl = m)));

/**
 * Has {@link loadGeometryClass} landed?
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function geometryClassLoaded(): boolean {
    return geometryClassImpl !== null;
}

type CacheModule = typeof import('./TessellationCache');
let cacheImpl: CacheModule | null = null;

/**
 * Load the incremental frame (`TessellationCache.ts`, with the content
 * digest it keys faces and edges by; off first paint). Until it lands
 * every frame re-emits everything, as the renderer did before the
 * contract; the first frame starts the load. Tests await it.
 * @internal
 */
export function loadTessellationDigest(): Promise<unknown> {
    return tessellationDigestPart();
}

const tessellationDigestPart = kernelPart('tessellation-digest', () =>
    import('./TessellationCache').then((m) => (cacheImpl = m)));

/**
 * Counters for the incremental tests (count-based).
 * @internal
 */
export const TESSELLATION_STATS = { faceEmits: 0, edgeEmits: 0 };

const toF64 = (pts: readonly Vector3[]): Float64Array => {
    const out = new Float64Array(pts.length * 3);
    for (let i = 0; i < pts.length; i++) {
        out[3 * i] = pts[i].x;
        out[3 * i + 1] = pts[i].y;
        out[3 * i + 2] = pts[i].z;
    }
    return out;
};

const fillTokens = new WeakMap<object, number>();

/** A fill that hands back every drawing it did. */
const NOTHING_CHANGED = { faces: new Set<string>(), rims: new Set<string>() } as const;
let nextFillToken = 1;
/** A drawing's token: the same while it is the same object; 0 for none. */
function fillTokenOf(drawing: object | undefined): number {
    if (!drawing) return 0;
    let t = fillTokens.get(drawing);
    if (t === undefined) fillTokens.set(drawing, (t = nextFillToken++));
    return t;
}

/**
 * What one frame reads and how it emits one entity: what the incremental
 * frame (`TessellationCache.ts`) is handed.
 * @internal
 */
export interface FrameSource {
    readonly mesh: HalfEdgeMesh;
    readonly options: TessellationOptions;
    readonly fill: HostPatchViewportFill | null;
    /**
     * Which drawing of one face (`'face'`) or rim (`'rim'`) in {@link fill}
     * this is: the same number while the fill hands back the same one,
     * across rebuilds of the fill that left it as it was.
     */
    readonly fillToken: (kind: 'face' | 'rim', id: string) => number;
    /**
     * The face and rim ids whose drawing in {@link fill} differs from the
     * last frame's fill (`null`: not known, or no fill).
     */
    readonly fillChanged: { faces: ReadonlySet<string>; rims: ReadonlySet<string> } | null;
    /** The edges a frame draws, in model order: each edge once, with two ends (read when called). */
    readonly edges: () => readonly HalfEdge[];
    /** Some edge is smoothed (`smooth` is read). */
    readonly hasSoft: boolean;
    /** `${faceId}|${vertexId}` → smoothed normal (smoothed edges). */
    readonly smooth: ReadonlyMap<string, Vector3>;
    emitEdge(edge: HalfEdge): EdgePolyline;
    emitFace(face: Face): FaceTriangles | null;
}

/**
 * Each edge once (ADR-110 phase 2, every use of it included), in
 * `mesh.halfEdges` order; an edge with one end is not drawn.
 */
function drawnEdges(mesh: HalfEdgeMesh): HalfEdge[] {
    const edges: HalfEdge[] = [];
    for (const edge of mesh.halfEdges.values()) if (edgeOf(edge) === edge && edge.twin) edges.push(edge);
    return edges;
}

let readFrameState: (t: HalfEdgeTessellation) => unknown;

/**
 * The incremental frame's state of `t` (`TessellationCache.ts`), for the
 * kernel's own tests; `null` for a tessellation it did not make.
 * @internal
 */
export function frameStateOf(t: KernelTessellation): unknown {
    return t instanceof HalfEdgeTessellation ? readFrameState(t) : null;
}

/**
 * The seam of a closed curved band (a cylinder's wall built from a
 * circle): an edge with the same curved face on both sides. It is a
 * real edge, kept for topology and picked like any other, but no crease
 * is there: the surface runs on smoothly across it. It is drawn as a
 * soft edge (hidden, or dashed where the style dashes soft edges), and
 * a renderer's profile line on the curved face marks the outline where
 * the seam would otherwise have stood in for it. A flat face with an edge
 * on both sides (a line across an opening, `HoleBridge`) is a drawn line
 * and stays hard.
 * @internal
 */
export function isClosedBandSeam(edge: HalfEdge): boolean {
    const face = edge.face;
    return !!face && face === edge.twin?.face && face.surface.kind !== 'planar';
}

class HalfEdgeTessellation implements KernelTessellation {
    readonly kind = 'half-edge' as const;
    readonly #mesh: HalfEdgeMesh;
    // Every field is an ES private field (`#`), so a host walking the
    // tessellation reaches none of the kernel's objects (plan 122, D6).
    /** The incremental frame's state (`TessellationCache.ts`) and its reader of the mesh's change journal (ADR-120 P4). */
    readonly #frames: { cache: unknown; journal?: JournalReader } = { cache: null };
    static { readFrameState = (t) => t.#frames.cache; }
    #fill: HostPatchViewportFill | null = null;
    /** The mesh's change journal as the fill last read it. */
    #fillReader?: JournalReader;
    /** The last fill built, kept while the journal reads no write since. */
    #fillMemo: { fill: HostPatchViewportFill | null; evaluators: string; deviation: ChordDeviation } | null = null;
    /** The lazy evaluators loaded when the last fill was built. */
    #evaluators: string | null = null;
    /** The last frame's chord rule, which the selection highlight reuses. */
    #deviation: ChordDeviation = OWN_SIZE_DEVIATION;

    constructor(mesh: HalfEdgeMesh) { this.#mesh = mesh; }

    frame(options: TessellationOptions): TessellationFrame {
        const mesh = this.#mesh;
        if (!cacheImpl) void loadTessellationDigest();
        const before = this.#fill;
        const deviation = displayDeviationRule(quantizedLinear(options.linear));
        const fill = this.resolveFill(deviation);
        this.#fill = fill;
        const fillChanged = fill === null ? null
            : fill === before ? NOTHING_CHANGED
                : fill.changed && fill.changed.from === before ? fill.changed : null;
        const hasSoft = mesh.softHalfEdges().size > 0;
        const smooth = hasSoft ? softEdgeSmoothNormals(mesh) : new Map<string, Vector3>();
        this.#deviation = deviation;
        const fillOpts = { isCurvatureOn: options.curvature, isFaceDebugOn: options.faceDebug, smoothNormalByFaceVertex: smooth, hostPatchFill: fill, deviation };
        const source: FrameSource = {
            mesh, options, fill, fillChanged, fillToken: (kind, id) => fillTokenOf(kind === 'face' ? fill?.faces.get(id) : fill?.rimPolylines.get(id)), edges: () => drawnEdges(mesh), hasSoft, smooth,
            emitEdge: (edge) => this.emitEdge(edge, fill, deviation),
            emitFace: (face) => this.emitFace(face, fillOpts),
        };
        if (cacheImpl) return withoutHidden(cacheImpl.incrementalFrame(this.#frames, source), mesh, options.visibility);
        const edges = source.edges();
        const faces: FaceTriangles[] = [];
        for (const face of mesh.faces.values()) {
            const record = source.emitFace(face);
            if (record) faces.push(record);
        }
        return withoutHidden({
            faces,
            edges: edges.map(source.emitEdge),
            reemittedFaces: [...mesh.faces.keys()],
            reemittedEdges: edges.map((e) => e.id),
        }, mesh, options.visibility);
    }

    /**
     * The fill for this frame: the last one while the mesh's change journal
     * reads no write since it was built (the fill runs the tessellation core
     * over the whole mesh, seconds on a large imported part), else built
     * afresh, keeping each face the edit left as it was (`SamplerTape`). A
     * fill waiting on a lazy evaluator is not kept, and a lazy evaluator
     * loaded since forgets every face kept.
     */
    private resolveFill(deviation: ChordDeviation): HostPatchViewportFill | null {
        const mesh = this.#mesh;
        const read = (this.#fillReader ??= mesh.journal.listen()).read();
        // A lazy evaluator that has loaded since can change what the core samples.
        const evaluators = [developedArcImplOrNull(), trimmedRailImplOrNull(), surfaceIntersectionImplOrNull(), hostPatchImplOrNull()]
            .map((impl) => (impl ? 1 : 0)).join('');
        if (evaluators !== this.#evaluators) {
            if (this.#evaluators !== null) forgetKeptDrawings();
            this.#evaluators = evaluators;
        }
        // Only a journaled mesh is read on the journal's word: a mesh with
        // plain maps (the journal switched off when it was built) writes
        // where no journal sees.
        const journaled = mesh.faces instanceof JournalMap && mesh.halfEdges instanceof JournalMap && mesh.vertices instanceof JournalMap;
        const memo = this.#fillMemo;
        // The same fill for the same chord rule (a host may ask for a finer one).
        const same = memo !== null && journaled && memo.evaluators === evaluators && memo.deviation === deviation && !read.untracked;
        if (same && read.entities.length === 0) return memo.fill;
        // After a fill of this tessellation's own, the writes since it: a
        // face they do not reach keeps its drawing unread.
        const edit = same && memo.fill ? { written: read.entities, last: memo.fill } : undefined;
        const { fill, pending } = resolveHostPatchViewportFill(mesh, edit, deviation);
        this.#fillMemo = pending ? null : { fill, evaluators, deviation };
        return fill;
    }

    private emitEdge(edge: HalfEdge, fill: HostPatchViewportFill | null, deviation: ChordDeviation): EdgePolyline {
        TESSELLATION_STATS.edgeEmits++;
        const startV = edge.twin!.vertex;
        const endV = edge.vertex;
        const samples = edgeOverlayCurveSamples(edge, fill?.rimPolylines ?? null, this.#mesh, deviation);
        // Frozen: the cache hands this record to every later frame (see `frame`).
        return Object.freeze({
            id: edge.id,
            startId: startV.id,
            endId: endV.id,
            soft: !!edge.isSoft || isClosedBandSeam(edge),
            ...(edge.crease ? { crease: edge.crease.kind } : {}),
            curved: samples !== null,
            points: toF64(samples ?? [startV.position, endV.position]),
        });
    }

    /** One set of sinks for every face of a frame: cleared, not reallocated. */
    readonly #sinks: ViewportFaceFillSinks = {
        facePositions: [], faceNormals: [], colorContexts: [], rulingPositions: [], idToIndex: new Map(),
    };

    private emitFace(face: Face, opts: Parameters<typeof emitViewportFace>[2]): FaceTriangles | null {
        TESSELLATION_STATS.faceEmits++;
        const sinks = this.#sinks;
        sinks.facePositions.length = 0;
        sinks.faceNormals.length = 0;
        sinks.colorContexts.length = 0;
        sinks.rulingPositions.length = 0;
        sinks.idToIndex.clear();
        try {
            emitViewportFace(this.#mesh, face, opts, sinks);
        } catch (e) {
            // Paint time: a face whose loop does not close is not
            // drawn, and the frame goes on (never take the
            // renderer down). `validateMesh` reports the face.
            if (!(e instanceof FaceLoopCorruption)) throw e;
            this.#mesh.onWarning?.(/* internal */ `tessellation: ${e.message}; the face is not drawn`);
            return null;
        }
        const ctx: FaceColorContext | undefined = sinks.colorContexts[0];
        if (!ctx) return null;
        const slots: number[] = [];
        const ids: string[] = [];
        for (const [id, entries] of sinks.idToIndex) {
            for (const e of entries) { slots.push(e.index); ids.push(id); }
        }
        const attrs: { -readonly [K in keyof FaceAttributes]: FaceAttributes[K] } = { id: face.id };
        if (face.color !== undefined) attrs.color = face.color;
        if (face.kind !== undefined) attrs.kind = face.kind;
        const record: { -readonly [K in keyof FaceTriangles]: FaceTriangles[K] } = {
            face: attrs,
            triangleVertexCount: ctx.triangleVertexCount,
            positions: new Float32Array(sinks.facePositions),
            normals: new Float32Array(sinks.faceNormals),
            cornerSlots: Uint32Array.from(slots),
            cornerIds: ids,
            rulings: sinks.rulingPositions.length > 0 ? toF64(sinks.rulingPositions) : null,
        };
        if (ctx.rulingKFull !== undefined) record.rulingKFull = ctx.rulingKFull;
        if (ctx.rulingNumQuads !== undefined) record.rulingQuadCount = ctx.rulingNumQuads;
        if (ctx.rulingRows !== undefined) record.rulingRows = ctx.rulingRows;
        Object.freeze(attrs);
        Object.freeze(ids);
        return Object.freeze(record);
    }

    position(vertexId: string): readonly [number, number, number] | null {
        const v = this.#mesh.vertices.get(vertexId);
        return v ? [v.position.x, v.position.y, v.position.z] : null;
    }

    vertices(): IdPoints {
        const ids: string[] = [];
        const positions = new Float64Array(this.#mesh.vertices.size * 3);
        let i = 0;
        for (const v of this.#mesh.vertices.values()) {
            ids.push(v.id);
            positions[i++] = v.position.x; positions[i++] = v.position.y; positions[i++] = v.position.z;
        }
        return { ids, positions };
    }

    faceCentroids(): IdPoints {
        const ids: string[] = [];
        const pts: number[] = [];
        for (const f of this.#mesh.faces.values()) {
            const verts = this.#mesh.getFaceVertices(f);
            if (verts.length === 0) continue;
            const center = new Vector3();
            for (const v of verts) center.add(v.position);
            center.divideScalar(verts.length);
            ids.push(f.id);
            pts.push(center.x, center.y, center.z);
        }
        return { ids, positions: Float64Array.from(pts) };
    }

    pointMarks(visibility?: VisibilityContext): Float64Array {
        // Hide and Show: a hidden point (its flag, or a hidden tag) is not drawn.
        return Float64Array.from(collectPointMarkPositions(this.#mesh, (v) => !v.hidden && !(visibility?.hides?.(v) ?? false)));
    }

    selectedEdgeSegments(selection: ReadonlySet<string>): Float64Array {
        return toF64(selectedEdgeSegments(this.#mesh, selection));
    }

    selectedVertexPositions(selection: ReadonlySet<string>): Float64Array {
        const out: number[] = [];
        if (selection.size === 0) return new Float64Array(0);
        for (const v of this.#mesh.vertices.values()) {
            if (selection.has(v.id)) out.push(v.position.x, v.position.y, v.position.z);
        }
        return Float64Array.from(out);
    }

    selectedFaceTriangles(selection: ReadonlySet<string>): Float32Array | null {
        if (selection.size === 0) return null;
        const all: number[] = [];
        for (const id of selection) {
            const face = this.#mesh.faces.get(id);
            if (!face) continue;
            // ADR-002: a curved face is highlighted on its surface, through
            // the same surface-following triangulation the offset tool hover
            // uses; ADR-026 4c-3c: a host-patch face (or its rail host) on
            // the grid triangles the fill drew.
            const positions = this.#fill?.faces.get(face.id)?.positions
                ?? faceFillTriangles(this.#mesh, face, this.#deviation);
            if (!positions) continue;
            for (let i = 0; i < positions.length; i++) all.push(positions[i]);
        }
        return all.length === 0 ? null : new Float32Array(all);
    }

    curvatureScore(faceId: string): number | null {
        const face = this.#mesh.faces.get(faceId);
        return face ? computeIsometryScore(face, this.#mesh) : 0;
    }

    surfaceClass(faceId: string): number | null {
        const face = this.#mesh.faces.get(faceId);
        return face && geometryClassImpl ? geometryClassImpl.surfaceClassIndex(this.#mesh, face) : null;
    }

    edgeClass(edgeId: string): number | null {
        const he = this.#mesh.halfEdges.get(edgeId);
        return he && geometryClassImpl ? geometryClassImpl.edgeClassIndex(he.curve) : null;
    }

    curvatureSamples(faceId: string, positions: Float32Array, normals: Float32Array): Float32Array | null {
        const face = this.#mesh.faces.get(faceId);
        return face && geometryClassImpl ? geometryClassImpl.faceCurvatureSamples(this.#mesh, face, positions, normals) : null;
    }

    isocurves(faceId: string, count: number): Float32Array | null {
        const face = this.#mesh.faces.get(faceId);
        return face && geometryClassImpl ? geometryClassImpl.faceIsocurves(this.#mesh, face, count, this.#deviation) : null;
    }

    curvatureCombs(edgeIds: ReadonlySet<string> | null, gain: number): Float32Array {
        const impl = geometryClassImpl;
        if (!impl) return new Float32Array(0);
        const picked = new Set<HalfEdge>();
        const take = (h: HalfEdge) => { picked.add(edgeOf(h)); };
        if (edgeIds === null) {
            for (const h of this.#mesh.halfEdges.values()) take(h);
        } else {
            for (const id of edgeIds) {
                const h = this.#mesh.halfEdges.get(id);
                if (h) take(h);
                const face = this.#mesh.faces.get(id);
                if (face) for (const fh of this.#mesh.getFaceHalfEdges(face)) take(fh);
            }
        }
        const curves: NonNullable<ReturnType<GeometryClassModule['combCurve']>>[] = [];
        for (const h of picked) {
            const c = impl.combCurve(h.curve);
            if (c) curves.push(c);
        }
        return impl.curvatureCombs(curves, gain);
    }

    awaitsEvaluator(): boolean {
        return (this.#mesh.faces.size > 0 && hostPatchImplOrNull() === null) || (editLaneOpsLoaded() && editLane().meshAwaitsTwistGrid(this.#mesh)); // no lane, no faces yet
    }

    loadEvaluator(): Promise<unknown> {
        return loadHostPatchImpl();
    }
}

/**
 * Hide and Show (ADR-128 D3): `frame` without the faces and edges that
 * are hidden. The frame is the cache's, whole; only what the viewport is
 * handed is filtered, so showing a face again costs no re-tessellation.
 * A filtered frame carries no splice (the renderer assembles it whole,
 * which only happens while something is hidden).
 */
function withoutHidden(frame: TessellationFrame, mesh: HalfEdgeMesh, vis?: VisibilityContext): TessellationFrame {
    const hidden: MeshVisibility | null = meshVisibility(mesh, vis);
    if (!hidden) return frame;
    return {
        faces: frame.faces.filter((f) => !hidden.faces.has(f.face.id)),
        edges: frame.edges.filter((e) => !hidden.edgeHidden(e.id)),
        reemittedFaces: frame.reemittedFaces,
        reemittedEdges: frame.reemittedEdges,
    };
}

const INSTANCES = new WeakMap<HalfEdgeMesh, HalfEdgeTessellation>();

/**
 * The tessellation of a mesh. One per mesh,
 * kept while the mesh lives: what makes {@link KernelTessellation.frame}
 * incremental.
 * @internal
 */
export function kernelTessellation(geometry: Model | HalfEdgeMesh): KernelTessellation;
/**
 * The tessellation of any value: one when it is a mesh this kernel
 * tessellates, else `null`.
 * @internal
 */
export function kernelTessellation(geometry: KernelHost | unknown): KernelTessellation | null;
export function kernelTessellation(target: KernelHost | unknown): KernelTessellation | null {
    const geometry = meshOrNull(target);
    if (!geometry) return null;
    let t = INSTANCES.get(geometry);
    if (!t) INSTANCES.set(geometry, t = new HalfEdgeTessellation(geometry));
    return t;
}
