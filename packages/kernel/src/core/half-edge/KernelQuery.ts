/**
 * The kernel's read side: what a tool, snapping, the renderer's pick or
 * MCP may ask of the model, by entity id, with plain values back.
 *
 * The verbs (`packages/kernel/src/core/verbs`) are how the model changes; this is how it
 * is read. Neither hands out the data structure: callers get ids, numbers
 * and `[x, y, z]` points, never a `Face`, a `HalfEdge` or the mesh. That
 * is what lets the kernel behind the interface change (a Rust port, a
 * native embedding, another kernel) without its callers changing. It is
 * a seam module, so any host file may import
 * it; new code outside the kernel reads through it rather than adding to
 * the boundary's allowlist.
 *
 * Ids are the kernel's own: they persist across save and load and are
 * retired when an edit splits or erases the entity (ADR-064 D3). An edge
 * is named by the smaller id of its half-edge pair; every method that
 * takes an edge id also takes the other half's.
 *
 * Reads never throw. An unknown id, or a question the geometry cannot
 * answer (an unreadable surface, a ray that grazes everything), comes
 * back as `null` or `'unknown'`.
 * @internal
 */
import { edgeGlueGap } from './GluedSeam';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { Model } from '../Model';
import type { BodyId, EdgeId, FaceId, VertexId } from './EntityIdTypes';
import { meshOrNull } from './ModelTable';
import { collectVertexRing, isDetachedWire } from './VertexRing';
import { facesAroundEdge, isRingCorruption } from './RadialRingCore';
import type { CreaseMark } from '../folding/CreaseMark';
import { sampleHalfEdgeAtParameters, tessellateHalfEdge } from './EdgeTessellation';
import { halfEdgeCurveLength } from './CurvedEdgeGeometry';
import { classifyPointInSolid } from './ExactSolidClassify';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { faceModel, toFrame, type FaceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { projectToSurface } from '../math/CurveSurfaceSolve';
import type { KernelHost } from './KernelHost';
import {
    curveDefOf, intersectEdgePair, intersectEdgeWithFace, surfaceDefOf,
    type CurveDef, type EdgeFaceIntersection, type EdgeIntersection, type SurfaceDef, type TangentPlane,
} from './KernelQueryGeometry';
import { OWN_SIZE_DEVIATION, type ChordDeviation } from './RenderDeviation';
import { faceFillTriangles } from './FaceFillTriangles';
import { massPropertiesOrNull } from './MassPropertiesCore';
import type { MassPropertiesOptions, MassPropertiesResult } from './MassProperties';
import { unfoldingOrNull } from '../analysis/UnfoldingCore';
import type { DevelopResult, Pattern, UnfoldOptions } from '../analysis/Unfolding';
import { isFlatFace, loopTrace } from './FlatFace';
import { newellVector as newellOf } from '../math/PlanarPolygon';
import { isTier2 } from './FaceKindTier';
import type { FaceSource } from './FaceSource';
import { meshBoundingBox } from './MeshBoundingBox';
import { faceSurfaceAreaOrNull } from './FaceAreaCore';
import { degenerateLoopAreaFloorSq, PATH_NORMAL_AREA_CALIBRATION } from './DegenerateLoopFloor';
import { canonical, pickEdgeNearRay, pickFaceAlongRay, type EdgeHit, type FaceHit } from './KernelQueryPick';
import type { Writable } from '../math/Writable';
import { withDeprecatedNames } from '../deprecatedNames';

export type { EdgeHit, FaceHit } from './KernelQueryPick';
export type {
    CurveDef, EdgeCrossing, EdgeFaceIntersection, EdgeFacePoint, EdgeIntersection, SurfaceDef, TangentPlane,
} from './KernelQueryGeometry';

export type { MassPropertiesOptions, MassPropertiesRecord, MassPropertiesResult, PrincipalMoments, Tensor3 } from './MassProperties';
/**
 * Load the measuring module behind {@link KernelQuery.massProperties}, so
 * that it answers at once rather than `null` (an import that checks what it
 * built against the file's own figures awaits it).
 * @internal
 */
export { loadMassProperties } from './MassPropertiesCore';

export type {
    DevelopResult, Pattern, PatternEdge, PatternIsland, PatternMethod, PatternPiece, PatternRefusal,
    PatternRefusalCode, Point2, UnfoldOptions,
} from '../analysis/Unfolding';
/**
 * Load the unfold module behind {@link KernelQuery.develop} and
 * {@link KernelQuery.unfold}, so that they answer at once rather than `null`.
 * @internal
 */
export { loadUnfolding } from '../analysis/UnfoldingCore';

/**
 * A point or vector as plain numbers.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Point3 = readonly [number, number, number];

/**
 * The kinds of entity the kernel names.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type EntityKind = 'face' | 'edge' | 'vertex';

/**
 * A face, as plain values.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceRecord {
    /** The face's id. */
    readonly id: FaceId;
    /** The surface kind (`'planar'`, `'ruled'`, `'nurbs-surface-bicubic'`, …). */
    readonly surface: string;
    /** Whether the face is flat, whatever its surface kind (a ruled or trimmed face whose rails lie in one plane is). */
    readonly flat: boolean;
    /**
     * A doubly curved patch carried for context (an imported NURBS or Bézier
     * patch, not one of the paper surfaces): `true`. Carried, not guaranteed.
     * Its shape is kept exactly through a move, any affine map, a save, a
     * Boolean and a STEP export, but the paper promises do not hold on it: it
     * never unrolls exactly, a push shifts it rigidly or is refused, and edge
     * treatments refuse it. `docs/kernel/QUERY.md` lists what each verb does.
     */
    readonly carried: boolean;
    /** Where the face's surface came from, when fitted to a triangle mesh or one of its facets; absent on a face drawn or built exactly. */
    readonly source?: FaceSource;
    /** The outline's Newell normal (unit), traced along its edges (curved ones too), or `null` when degenerate. */
    readonly normal: Point3 | null;
    /**
     * The area of a flat face (outline less holes), measured on its edges'
     * own curves; `null` for a curved one. Until `loadKernel()` has loaded
     * the exact measure, curved edges are chorded.
     */
    readonly area: number | null;
    /** The outline's vertex ids, in loop order. */
    readonly outline: readonly VertexId[];
    /** Each hole's vertex ids, in loop order. */
    readonly holes: readonly VertexId[][];
    /** The ids of every edge on the face's boundary, holes included. */
    readonly edgeIds: readonly EdgeId[];
    /** The face's color, as a CSS color string, when it has one of its own. */
    readonly color?: string;
    /** Its tag ids (ADR-128 D2), when it has any. */
    readonly tags?: readonly string[];
}

/**
 * An edge, as plain values.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EdgeRecord {
    /** The edge's canonical id: the id of one of its halves, always the same one. */
    readonly id: EdgeId;
    /** The vertex the edge leaves, or `null` for a dangling half. */
    readonly start: VertexId | null;
    /** The vertex the edge reaches. */
    readonly end: VertexId;
    /** The curve kind (`'line'`, `'arc'`, `'bezier'`, …). */
    readonly curve: string;
    /** The faces on the edge: none for a wire, one for a boundary, two inside a shell, one more for each further use (a fin, an inner wall). */
    readonly faceIds: readonly FaceId[];
    /** A detached wire: no face on either side and in no face loop. */
    readonly wire: boolean;
    /** Whether the edge is soft: drawn as a smooth fold between its faces rather than as a crease. */
    readonly soft: boolean;
    /** Its crease mark (ADR-123 D2), when it has one. */
    readonly crease?: {
        /** Mountain or valley. */
        readonly kind: CreaseMark['kind'];
        /** The fold angle the mark asks for, in degrees, 0 (flat) to 180 (folded shut). Absent means 180. */
        readonly degrees?: number;
        /** The earlier name of `degrees`, kept until 0.2.0. @deprecated Use `degrees`. */
        readonly angle?: number;
    };
    /** Its fold angle after each step of its sheet's fold sequence, degrees, when it has one. */
    readonly foldSteps?: readonly number[];
    /** Its strain from a flexible fold (its length over its length in the flat sheet, less 1), when it has one. */
    readonly foldStrain?: number;
    /** Its tag ids (ADR-128 D2), when it has any. */
    readonly tags?: readonly string[];
    /** A glued seam (ADR-308): the gap within which its two sides match, when it is one. */
    readonly glued?: {
        /** The gap within which the seam's two sides match. */
        readonly gap: number;
    };
}

/**
 * One edge at a vertex, as the vertex's ring meets it (ADR-109): the
 * members of {@link KernelQuery.vertexRing} come in ring order, so the face
 * between one member and the next is the first's `twinFace` and the
 * second's `face`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface RingMemberRecord {
    /** The edge's canonical id. */
    readonly edgeId: EdgeId;
    /** The vertex at the edge's other end. */
    readonly to: string;
    /** The face on the side of the member before it in the ring, or `null`. */
    readonly face: string | null;
    /** The face on the side of the member after it in the ring, or `null`. */
    readonly twinFace: string | null;
    /** Whether the edge is a detached wire (ADR-109): in the ring, bounding no face. */
    readonly wire: boolean;
}

/**
 * A vertex, as plain values.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VertexRecord {
    /** The vertex's id. */
    readonly id: VertexId;
    /** Where the vertex is. */
    readonly position: Point3;
    /** The canonical ids of the edges that meet at the vertex. */
    readonly edgeIds: readonly EdgeId[];
    /** The ids of the faces that meet at the vertex. */
    readonly faceIds: readonly FaceId[];
}

/**
 * A connected piece of the model: faces, edges and vertices joined by edges.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface BodyRecord {
    /**
     * The body's id: the smallest id among its faces (edges, vertices when it
     * has none). Ids sort by age, so it is its oldest face's and lasts: a cut
     * body's piece with that face keeps it, joined bodies take the older's.
     */
    readonly id: BodyId;
    /** The ids of the body's faces. */
    readonly faceIds: readonly FaceId[];
    /** The canonical ids of the body's edges. */
    readonly edgeIds: readonly EdgeId[];
    /** The ids of the body's vertices. */
    readonly vertexIds: readonly VertexId[];
    /** Every edge has a face on both sides, so the faces bound a volume. */
    readonly closed: boolean;
}

/**
 * Where a face's parameters live: its plane frame (flat faces) or its surface's `(u, v)`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceDomain {
    /** `'plane'` when the parameters are distances in the face's plane frame, `'uv'` when they are its surface's own. */
    readonly space: 'plane' | 'uv';
    /** The smallest and largest `u` the face spans. */
    readonly u: readonly [number, number];
    /** The smallest and largest `v` the face spans. */
    readonly v: readonly [number, number];
}

/**
 * A point projected onto a face's surface.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceProjection {
    /** The projected point's `u` in the face's domain. */
    readonly u: number;
    /** The projected point's `v` in the face's domain. */
    readonly v: number;
    /** The point of the face's untrimmed surface nearest the one asked about. */
    readonly point: Point3;
    /** How far the point asked about is from `point`. */
    readonly distance: number;
}

/**
 * Where a point lies against a face's trim.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FacePointClass = 'inside' | 'outside' | 'unknown';
/**
 * Where a point lies against a solid.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type BodyPointClass = 'in' | 'out' | 'on' | 'unknown';

/**
 * The read side of the kernel. {@link kernelQuery} makes one over a
 * kernel instance.
 *
 * Every answer is a copy the caller owns: writing into it changes neither
 * the model nor the next answer, and it does not follow later edits.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface KernelQuery {
    /** Always `'half-edge'`: names the kind of model read. */
    readonly kind: 'half-edge';

    /** How many faces, edges and vertices the model has. */
    counts(): {
        /** How many faces the model has. */
        readonly faceCount: number;
        /** How many edges, each counted once. */
        readonly edgeCount: number;
        /** How many vertices. */
        readonly vertexCount: number;
        /** The earlier name of `faceCount`, kept until 0.2.0. @deprecated Use `faceCount`. */
        readonly faces: number;
        /** The earlier name of `edgeCount`, kept until 0.2.0. @deprecated Use `edgeCount`. */
        readonly edges: number;
        /** The earlier name of `vertexCount`, kept until 0.2.0. @deprecated Use `vertexCount`. */
        readonly vertices: number;
    };
    /** The model's axis-aligned bounding box, curved edges' bulge included; `null` for a model with no vertices. */
    bounds(): {
        /** The lowest x, y and z. */
        readonly min: Point3;
        /** The highest x, y and z. */
        readonly max: Point3;
    } | null;
    /** The ids of every face. */
    faceIds(): FaceId[];
    /** The canonical ids of every edge, one per edge. */
    edgeIds(): EdgeId[];
    /** The ids of every vertex. */
    vertexIds(): VertexId[];
    /** What an id names, or `null`. Either half of an edge reads as `'edge'`. */
    kindOf(id: string): EntityKind | null;
    /** The canonical id of the edge `id` names (either half), or `null`. */
    edgeIdOf(id: string): EdgeId | null;

    /** The face with this id, as plain values, or `null` when there is none. */
    face(id: FaceId): FaceRecord | null;
    /** The edge with this id (either half's), as plain values, or `null` when there is none. */
    edge(id: EdgeId): EdgeRecord | null;
    /** The vertex with this id, as plain values with the edges and faces that meet there, or `null` when there is none. */
    vertex(id: VertexId): VertexRecord | null;
    /** A vertex's position, without the scan {@link vertex} makes for what meets there. */
    position(vertexId: VertexId): Point3 | null;
    /**
     * The edges at a vertex in the order of its stored ring (ADR-109), or
     * `null` for an unknown vertex or a ring that does not close. O(degree),
     * where {@link vertex} scans the mesh and returns its edges unordered.
     */
    vertexRing(vertexId: VertexId): RingMemberRecord[] | null;

    /**
     * The face a ray meets first, on the face's own surface and inside its
     * trim (a ray through a hole goes on), in model coordinates; hidden
     * faces are passed over. `null` when it meets none or the direction is
     * zero. Scans every face.
     */
    pickFace(origin: Point3, direction: Point3): FaceHit | null;
    /**
     * The edge that passes nearest a ray, if within `maxGap` (model
     * units) of it: nearest the ray first, then nearest the origin.
     * Scans every edge.
     */
    pickEdge(origin: Point3, direction: Point3, maxGap: number): EdgeHit | null;

    /** Faces sharing an edge with `faceId`, without repeats. */
    neighborsOfFace(faceId: FaceId): FaceId[] | null;
    /** The connected pieces of the model, wires and loose points included. */
    bodies(): BodyRecord[];
    /** The piece holding `id` (any entity), or `null`. */
    bodyOf(id: string): BodyRecord | null;

    /** The point at `t` along an edge, from its start (0) to its end (1). */
    edgePointAt(edgeId: EdgeId, t: number): Point3 | null;
    /** The edge's length along its curve. */
    edgeLength(edgeId: EdgeId): number | null;
    /** The edge as a polyline within `maxDeviation` of its curve, start to end. */
    edgePolyline(edgeId: EdgeId, maxDeviation?: number): Point3[] | null;
    /**
     * A face as triangles, 9 numbers each (three corners), where the
     * viewport draws it (`FaceFillTriangles.ts`), holes left open; `null`
     * for an unknown face or one that does not tessellate.
     */
    faceTriangles(faceId: FaceId, maxDeviation?: number): Float64Array | null;

    /** The parameter ranges {@link facePointAt} takes. */
    faceDomain(faceId: FaceId): FaceDomain | null;
    /** The point of the face's surface at `(u, v)` of its {@link faceDomain}. */
    facePointAt(faceId: FaceId, u: number, v: number): Point3 | null;
    /** The surface's unit normal at `(u, v)`, on the face's front side. */
    faceNormalAt(faceId: FaceId, u: number, v: number): Point3 | null;
    /** The closest point of the face's (untrimmed) surface to `p`. */
    projectToFace(faceId: FaceId, p: Point3): FaceProjection | null;

    /**
     * The edge's curve as a definition (a line, an arc, an ellipse, a
     * Bézier), running from the edge's `start` (0) to its `end` (1) as
     * {@link edgePointAt} does; `on-surface` for a curve the kernel holds
     * on a surface, with no closed form to hand out.
     */
    edgeCurve(edgeId: EdgeId): CurveDef | null;
    /**
     * The surface the face lies on (untrimmed), as a definition: a plane,
     * cylinder, cone, sphere or torus where it is one to rounding, else
     * its rails or NURBS net; `other` for a surface with no definition to
     * hand out.
     */
    faceSurface(faceId: FaceId): SurfaceDef | null;
    /**
     * Where two edges meet, solved exactly on their own curves within the
     * kernel's tolerance: the crossings a cut would split them at, and
     * the stretches where one lies along the other. `null` when the
     * solver has no answer yet (its module still loading: `loadKernel()`
     * loads it) or none at all (an edge on a surface that is gone).
     */
    intersectEdges(edgeA: EdgeId, edgeB: EdgeId): EdgeIntersection | null;
    /**
     * Where an edge meets a face's surface, each point flagged `inside`
     * when it is on the face itself (within its trim). `null` for an edge
     * that is a curve on a surface, or a face the solver cannot read.
     */
    intersectEdgeFace(edgeId: EdgeId, faceId: FaceId): EdgeFaceIntersection | null;
    /**
     * The face's tangent plane at the point of its (untrimmed) surface
     * nearest `p`: that point, the front-side unit normal there, its
     * `(u, v)` and the distance. `null` where the surface has no normal
     * (a cone's apex) or cannot be read. Follow it with
     * {@link classifyPointOnFace} to know whether the point is on the
     * face itself.
     */
    tangentPlane(faceId: FaceId, p: Point3): TangentPlane | null;

    /** Whether `p`, on or near the face's surface, lies inside its trim. */
    classifyPointOnFace(faceId: FaceId, p: Point3): FacePointClass;
    /**
     * Where `p` lies against the solid the faces bound: by default every
     * face; `faceIds` names one closed shell.
     */
    classifyPointInBody(p: Point3, faceIds?: readonly FaceId[]): BodyPointClass;

    /**
     * Area, volume, centroid and inertia of the faces (every face by
     * default), per shell and in total, measured on their own surfaces
     * (`MassProperties.ts`). `null` while the measuring module loads (the
     * load is started; `loadMassProperties()` or `loadKernel()` awaits it).
     */
    massProperties(options?: MassPropertiesOptions): MassPropertiesResult | null;

    /**
     * One face on the page: laid flat, developed exactly, or (unless
     * `exactOnly`) flattened by the ADR-098 routes with its strain stated;
     * every edge with its provenance (`Unfolding.ts`). A typed refusal
     * when it has none. `null` while the unfold module loads (the load is
     * started; `loadUnfolding()` or `loadKernel()` awaits it).
     */
    develop(faceId: FaceId, options?: UnfoldOptions): DevelopResult | null;
    /**
     * The faces (every face by default) unfolded into nets, hinged along
     * shared straight edges, each edge reported as a fold (with its signed
     * dihedral) or a cut, and the faces left off with their reasons.
     * `connect: false` gives one island per face. `null` while the unfold
     * module loads.
     */
    unfold(faceIds?: readonly FaceId[], options?: UnfoldOptions & {
        /** When `false`, each face is its own island. Defaults to `true`. */
        readonly connect?: boolean;
    }): Pattern | null;
}

const tuple = (v: Vector3): Point3 => [v.x, v.y, v.z];
const vec = (p: Point3): Vector3 => new Vector3(p[0], p[1], p[2]);

/** Every face on `h`'s edge (ADR-110 `facesAroundEdge`), or its pair's faces on a damaged ring. */
function facesOn(h: HalfEdge): Face[] {
    try {
        return facesAroundEdge(h);
    } catch (e) {
        if (!isRingCorruption(e)) throw e;
        return [h.face, h.twin?.face].filter((f): f is Face => !!f);
    }
}

function originOf(h: HalfEdge): Vertex | null {
    return h.twin?.vertex ?? h.prev?.vertex ?? null;
}

class HalfEdgeQuery implements KernelQuery {
    readonly kind = 'half-edge' as const;
    readonly #mesh: HalfEdgeMesh;
    constructor(mesh: HalfEdgeMesh) { this.#mesh = mesh; }

    counts(): ReturnType<KernelQuery['counts']> {
        const counts = { faceCount: this.#mesh.faces.size, edgeCount: this.edgeHalves().length, vertexCount: this.#mesh.vertices.size } as ReturnType<KernelQuery['counts']>;
        return withDeprecatedNames(counts, { faces: 'faceCount', edges: 'edgeCount', vertices: 'vertexCount' });
    }
    bounds() {
        const box = meshBoundingBox(this.#mesh);
        return box ? { min: [box.min.x, box.min.y, box.min.z] as Point3, max: [box.max.x, box.max.y, box.max.z] as Point3 } : null;
    }
    faceIds() { return [...this.#mesh.faces.keys()]; }
    edgeIds() { return this.edgeHalves().map((h) => h.id); }
    vertexIds() { return [...this.#mesh.vertices.keys()]; }

    kindOf(id: string): EntityKind | null {
        if (this.#mesh.faces.has(id)) return 'face';
        if (this.#mesh.halfEdges.has(id)) return 'edge';
        if (this.#mesh.vertices.has(id)) return 'vertex';
        return null;
    }

    edgeIdOf(id: string): string | null {
        return this.half(id)?.id ?? null;
    }

    face(id: string): FaceRecord | null {
        const mesh = this.#mesh;
        const face = mesh.faces.get(id);
        if (!face) return null;
        const outline = mesh.getFaceVertices(face, 'outer');
        const flat = isFlatFace(mesh, face);
        const n = outlineNormal(mesh, face);
        return {
            id: face.id,
            surface: face.surface?.kind ?? 'planar',
            flat,
            carried: isTier2(face.surface),
            normal: n ? tuple(n) : null,
            area: flat ? flatArea(mesh, face) : null,
            outline: outline.map((v) => v.id),
            holes: face.innerLoops.map((_, i) => mesh.getFaceVertices(face, i).map((v) => v.id)),
            edgeIds: [...new Set(mesh.getFaceEdges(face, 'all').map((h) => canonical(h).id))],
            ...(face.color !== undefined ? { color: face.color } : {}),
            ...(face.tags ? { tags: [...face.tags] } : {}),
            ...(face.source ? { source: { ...face.source } } : {}),
        };
    }

    edge(id: string): EdgeRecord | null {
        const h = this.half(id);
        if (!h) return null;
        const faceIds = facesOn(h).map((f) => f.id);
        return {
            id: h.id,
            start: originOf(h)?.id ?? null,
            end: h.vertex.id,
            curve: h.curve.type,
            faceIds: [...new Set(faceIds)],
            wire: isDetachedWire(h),
            soft: h.isSoft === true,
            ...(h.crease ? { crease: creaseOf(h.crease) } : {}),
            // Read from either half: a split may pair a half that has it with a new one.
            ...(h.foldSteps ?? h.twin?.foldSteps ? { foldSteps: [...(h.foldSteps ?? h.twin!.foldSteps!)] } : {}),
            ...((h.foldStrain ?? h.twin?.foldStrain) !== undefined ? { foldStrain: (h.foldStrain ?? h.twin!.foldStrain)! } : {}),
            ...(h.tags ? { tags: [...h.tags] } : {}),
            ...(edgeGlueGap(h) !== undefined ? { glued: { gap: edgeGlueGap(h)! } } : {}),
        };
    }

    vertex(id: string): VertexRecord | null {
        const vertex = this.#mesh.vertices.get(id);
        if (!vertex) return null;
        const edgeIds = new Set<string>();
        const faceIds = new Set<string>();
        // A scan, not a ring walk: a read must not throw on a damaged ring.
        for (const h of this.#mesh.halfEdges.values()) {
            if (h.vertex !== vertex && originOf(h) !== vertex) continue;
            edgeIds.add(canonical(h).id);
            if (h.face) faceIds.add(h.face.id);
        }
        return { id: vertex.id, position: tuple(vertex.position), edgeIds: [...edgeIds], faceIds: [...faceIds] };
    }

    vertexRing(vertexId: string): RingMemberRecord[] | null {
        const vertex = this.#mesh.vertices.get(vertexId);
        if (!vertex) return null;
        let ring: HalfEdge[];
        try {
            ring = collectVertexRing(vertex, this.#mesh.loopWalkBound(), 'KernelQuery.vertexRing');
        } catch {
            return null;
        }
        return ring.map((h) => ({
            edgeId: canonical(h).id,
            to: h.vertex.id,
            face: h.face?.id ?? null,
            twinFace: h.twin?.face?.id ?? null,
            wire: isDetachedWire(h),
        }));
    }

    position(vertexId: string): Point3 | null {
        const v = this.#mesh.vertices.get(vertexId);
        return v ? tuple(v.position) : null;
    }

    pickFace(origin: Point3, direction: Point3): FaceHit | null {
        return pickFaceAlongRay(this.#mesh, origin, direction);
    }

    pickEdge(origin: Point3, direction: Point3, maxGap: number): EdgeHit | null {
        return pickEdgeNearRay(this.#mesh, origin, direction, maxGap);
    }

    neighborsOfFace(faceId: string): string[] | null {
        const face = this.#mesh.faces.get(faceId);
        if (!face) return null;
        const out = new Set<string>();
        for (const h of this.#mesh.getFaceEdges(face, 'all')) {
            for (const other of facesOn(h)) if (other !== face) out.add(other.id);
        }
        return [...out];
    }

    bodies(): BodyRecord[] {
        return this.components().bodies;
    }

    bodyOf(id: string): BodyRecord | null {
        const { bodies, byEntity } = this.components();
        const vertexId = this.anchorVertex(id);
        if (vertexId === null) return null;
        const i = byEntity.get(vertexId);
        return i === undefined ? null : bodies[i];
    }

    edgePointAt(edgeId: string, t: number): Point3 | null {
        const h = this.half(edgeId);
        if (!h || !Number.isFinite(t)) return null;
        try {
            const [p] = sampleHalfEdgeAtParameters(h, [Math.min(1, Math.max(0, t))]);
            return p ? tuple(p) : null;
        } catch {
            return null;
        }
    }

    edgeLength(edgeId: string): number | null {
        const h = this.half(edgeId);
        if (!h) return null;
        try { return halfEdgeCurveLength(h, this.#mesh); } catch { return null; }
    }

    edgePolyline(edgeId: string, maxDeviation: ChordDeviation = OWN_SIZE_DEVIATION): Point3[] | null {
        const h = this.half(edgeId);
        if (!h) return null;
        try { return tessellateHalfEdge(h, maxDeviation, this.#mesh).map(tuple); } catch { return null; }
    }

    faceTriangles(faceId: string, maxDeviation: ChordDeviation = OWN_SIZE_DEVIATION): Float64Array | null {
        const face = this.#mesh.faces.get(faceId);
        if (!face) return null;
        try {
            const fill = faceFillTriangles(this.#mesh, face, maxDeviation);
            return fill && fill.length >= 9 ? Float64Array.from(fill) : null;
        } catch { return null; }
    }

    faceDomain(faceId: string): FaceDomain | null {
        const read = this.model(faceId);
        if (!read) return null;
        const { face, model } = read;
        if (model.space === 'plane' && model.plane) {
            const pts = this.#mesh.getFaceVertices(face, 'outer').map((v) => toFrame(model.plane!, v.position));
            if (pts.length === 0) return null;
            const us = pts.map((p) => p[0]);
            const vs = pts.map((p) => p[1]);
            return { space: 'plane', u: [Math.min(...us), Math.max(...us)], v: [Math.min(...vs), Math.max(...vs)] };
        }
        if (!model.surf) return null;
        return { space: 'uv', u: [model.surf.u0, model.surf.u1], v: [model.surf.v0, model.surf.v1] };
    }

    facePointAt(faceId: string, u: number, v: number): Point3 | null {
        const read = this.model(faceId);
        if (!read) return null;
        const { model } = read;
        try {
            if (model.space === 'plane' && model.plane) {
                const f = model.plane;
                return tuple(f.origin.clone().addScaledVector(f.e1, u).addScaledVector(f.e2, v));
            }
            return model.surf ? tuple(model.surf.point(u, v)) : null;
        } catch {
            return null;
        }
    }

    faceNormalAt(faceId: string, u: number, v: number): Point3 | null {
        const read = this.model(faceId);
        if (!read) return null;
        const { face, model } = read;
        try {
            let n: Vector3;
            if (model.space === 'plane' && model.plane) {
                n = model.plane.n.clone();
            } else if (model.surf) {
                const { su, sv } = model.surf.partials(u, v);
                n = su.clone().cross(sv);
            } else {
                return null;
            }
            if (n.lengthSq() === 0) return null;
            n.normalize();
            // The front side is the outline's winding side, traced along
            // its edges as `face(id).normal` is (a curved side can wind
            // against its corners).
            const front = outlineNormal(this.#mesh, face);
            if (front && n.dot(front) < 0) n.negate();
            return tuple(n);
        } catch {
            return null;
        }
    }

    projectToFace(faceId: string, p: Point3): FaceProjection | null {
        const read = this.model(faceId);
        if (!read) return null;
        const { model } = read;
        const q = vec(p);
        try {
            if (model.space === 'plane' && model.plane) {
                const f = model.plane;
                const [u, v] = toFrame(f, q);
                const on = f.origin.clone().addScaledVector(f.e1, u).addScaledVector(f.e2, v);
                return { u, v, point: tuple(on), distance: on.distanceTo(q) };
            }
            if (!model.surf) return null;
            const pr = projectToSurface(model.surf, q);
            return { u: pr.u, v: pr.v, point: tuple(model.surf.point(pr.u, pr.v)), distance: pr.dist };
        } catch {
            return null;
        }
    }

    edgeCurve(edgeId: string): CurveDef | null {
        const h = this.half(edgeId);
        if (!h) return null;
        try { return curveDefOf(h); } catch { return null; }
    }

    faceSurface(faceId: string): SurfaceDef | null {
        const read = this.model(faceId);
        if (!read) return null;
        const { face, model } = read;
        try {
            const flat = isFlatFace(this.#mesh, face);
            const front = outlineNormal(this.#mesh, face);
            // A flat face whose surface kind has no plane of its own (a
            // `trimmed-rail` region of two rails in one plane: a thickened
            // vault's end) is that plane.
            if (flat && !model.plane && front) return planeThrough(loopTrace(this.#mesh, this.#mesh.getFaceEdges(face, 'outer')), front);
            return surfaceDefOf(face, model, flat, front);
        } catch {
            return null;
        }
    }

    intersectEdges(edgeA: string, edgeB: string): EdgeIntersection | null {
        const a = this.half(edgeA), b = this.half(edgeB);
        if (!a || !b) return null;
        try { return intersectEdgePair(this.#mesh, a, b); } catch { return null; }
    }

    intersectEdgeFace(edgeId: string, faceId: string): EdgeFaceIntersection | null {
        const h = this.half(edgeId);
        const face = this.#mesh.faces.get(faceId);
        if (!h || !face) return null;
        try { return intersectEdgeWithFace(this.#mesh, h, face); } catch { return null; }
    }

    tangentPlane(faceId: string, p: Point3): TangentPlane | null {
        const pr = this.projectToFace(faceId, p);
        if (!pr) return null;
        const normal = this.faceNormalAt(faceId, pr.u, pr.v);
        return normal ? { point: pr.point, normal, u: pr.u, v: pr.v, distance: pr.distance } : null;
    }

    classifyPointOnFace(faceId: string, p: Point3): FacePointClass {
        const face = this.#mesh.faces.get(faceId);
        if (!face) return 'unknown';
        try {
            const r = pointInFaceTrimmedTriState(this.#mesh, vec(p), face);
            return r === 'indeterminate' ? 'unknown' : r;
        } catch {
            return 'unknown';
        }
    }

    classifyPointInBody(p: Point3, faceIds?: readonly string[]): BodyPointClass {
        let faces: Face[] | undefined;
        if (faceIds) {
            faces = [];
            for (const id of faceIds) {
                const f = this.#mesh.faces.get(id);
                if (!f) return 'unknown';
                faces.push(f);
            }
        }
        const r = classifyPointInSolid(this.#mesh, vec(p), faces ? { faces } : {});
        return r.kind === 'classified' ? r.side : 'unknown';
    }

    // ─── internals ───────────────────────────────────────────────────

    private half(id: string): HalfEdge | null {
        const h = this.#mesh.halfEdges.get(id);
        return h ? canonical(h) : null;
    }

    private edgeHalves(): HalfEdge[] {
        const out: HalfEdge[] = [];
        for (const h of this.#mesh.halfEdges.values()) if (canonical(h) === h) out.push(h);
        return out;
    }

    private model(faceId: string): { face: Face; model: FaceModel } | null {
        const face = this.#mesh.faces.get(faceId);
        if (!face) return null;
        try {
            const model = cachedFaceModel(face, { faces: this.#mesh.faces }, faceModel);
            return typeof model === 'string' ? null : { face, model };
        } catch {
            return null;
        }
    }

    develop(faceId: string, options?: UnfoldOptions): DevelopResult | null {
        return unfoldingOrNull()?.developFace(this.#mesh, faceId, options) ?? null;
    }

    unfold(faceIds?: readonly string[], options?: UnfoldOptions & { connect?: boolean }): Pattern | null {
        return unfoldingOrNull()?.unfoldFaces(this.#mesh, faceIds, options) ?? null;
    }

    massProperties(options?: MassPropertiesOptions): MassPropertiesResult | null {
        try {
            return massPropertiesOrNull(this.#mesh, options);
        } catch {
            return null;
        }
    }

    /** A vertex of the entity `id` names, to find its component by. */
    private anchorVertex(id: string): string | null {
        if (this.#mesh.vertices.has(id)) return id;
        const h = this.#mesh.halfEdges.get(id);
        if (h) return h.vertex.id;
        const face = this.#mesh.faces.get(id);
        return face ? (this.#mesh.getFaceVertices(face, 'outer')[0]?.id ?? null) : null;
    }

    private components(): { bodies: BodyRecord[]; byEntity: Map<string, number> } {
        // Union-find over vertices; an edge joins its ends.
        const parent = new Map<string, string>();
        const find = (x: string): string => {
            let r = x;
            while (parent.get(r) !== r) r = parent.get(r)!;
            while (parent.get(x) !== r) { const next = parent.get(x)!; parent.set(x, r); x = next; }
            return r;
        };
        for (const id of this.#mesh.vertices.keys()) parent.set(id, id);
        for (const h of this.#mesh.halfEdges.values()) {
            const o = originOf(h);
            if (!o || !parent.has(o.id) || !parent.has(h.vertex.id)) continue;
            const a = find(o.id);
            const b = find(h.vertex.id);
            if (a !== b) parent.set(a, b);
        }
        const index = new Map<string, number>();
        const bodies: Writable<BodyRecord>[] = [];
        const at = (vertexId: string): Writable<BodyRecord> => {
            const root = find(vertexId);
            let i = index.get(root);
            if (i === undefined) {
                i = bodies.length;
                index.set(root, i);
                bodies.push({ id: '', faceIds: [], edgeIds: [], vertexIds: [], closed: true });
            }
            return bodies[i];
        };
        for (const id of this.#mesh.vertices.keys()) at(id).vertexIds.push(id);
        for (const h of this.edgeHalves()) {
            if (!parent.has(h.vertex.id)) continue;
            const body = at(h.vertex.id);
            body.edgeIds.push(h.id);
            if (facesOn(h).length < 2) body.closed = false;
        }
        for (const face of this.#mesh.faces.values()) {
            const v = this.#mesh.getFaceVertices(face, 'outer')[0];
            if (v && parent.has(v.id)) at(v.id).faceIds.push(face.id);
        }
        for (const body of bodies) {
            if (body.faceIds.length === 0) body.closed = false;
            // Ids sort by when they were drawn (`EntityId.ts`): the smallest is the oldest.
            body.id = ([body.faceIds, body.edgeIds, body.vertexIds].find((ids) => ids.length > 0)?.reduce((a, b) => (b < a ? b : a)) ?? '') as string;
        }
        const byEntity = new Map<string, number>();
        for (const [id] of parent) byEntity.set(id, index.get(find(id))!);
        return { bodies, byEntity };
    }
}

/** Area of a flat face: |Newell| / 2 of the outline, less each hole's. */
/**
 * The outline's Newell normal (unit), traced along its edges so a curved
 * side counts (a disc bounded by one circle has one corner, and a face
 * of two corners joined by arcs none to span), or `null` when degenerate.
 */
function outlineNormal(mesh: HalfEdgeMesh, face: Face): Vector3 | null {
    const walk = loopTrace(mesh, mesh.getFaceEdges(face, 'outer'));
    const n = newellOf(walk);
    const floor = degenerateLoopAreaFloorSq(walk, PATH_NORMAL_AREA_CALIBRATION);
    return walk.length >= 3 && n.lengthSq() > floor ? n.normalize() : null;
}

/**
 * A flat face's area, outline less holes: `FaceArea`'s exact boundary
 * integral, curved edges integrated on their own curves; until its module
 * has loaded (`loadKernel()` loads it), the same loops traced along their
 * edges, curved ones chorded. Never the corners alone: those chord every
 * arc (a round sweep's end cap read 64 % of its area).
 */
function flatArea(mesh: HalfEdgeMesh, face: Face): number {
    const exact = faceSurfaceAreaOrNull(mesh, face);
    if (exact !== null && Number.isFinite(exact)) return exact;
    const outer = newellOf(loopTrace(mesh, mesh.getFaceEdges(face, 'outer'))).length() / 2;
    let holes = 0;
    for (let i = 0; i < face.innerLoops.length; i++) {
        holes += newellOf(loopTrace(mesh, mesh.walkFaceLoop(face, { loop: i, site: 'KernelQuery.flatArea' }))).length() / 2;
    }
    return Math.max(0, outer - holes);
}

/** The plane of a flat walk, as a definition: through its first point,
 * facing `front`, its `u` axis along the walk's first step. */
function planeThrough(walk: readonly Vector3[], front: Vector3): SurfaceDef {
    const o = walk[0];
    const n = front.clone().normalize();
    let u = new Vector3();
    for (const p of walk) {
        u = p.clone().sub(o);
        u.addScaledVector(n, -u.dot(n));
        if (u.lengthSq() > 0) break;
    }
    if (!(u.lengthSq() > 0)) u.set(1, 0, 0).addScaledVector(n, -n.x);
    u.normalize();
    const v = new Vector3().crossVectors(n, u);
    return { kind: 'plane', origin: tuple(o), normal: tuple(n), uAxis: tuple(u), vAxis: tuple(v) };
}

/**
 * The read side of a mesh. Cheap: make one per read, or keep one; it
 * reads the model live, so it never goes stale. Given a value that may not
 * be a mesh, the second signature returns `null` for one this kernel does
 * not read.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function kernelQuery(geometry: Model | HalfEdgeMesh): KernelQuery;
/**
 * The read side of any value: a {@link KernelQuery} when it is a mesh this
 * kernel reads, else `null`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function kernelQuery(geometry: KernelHost | unknown): KernelQuery | null;
export function kernelQuery(geometry: KernelHost | unknown): KernelQuery | null {
    const mesh = meshOrNull(geometry);
    return mesh ? new HalfEdgeQuery(mesh) : null;
}

/** A crease mark as the query gives it: its angle under `degrees`, and under `angle` until 0.2.0. */
function creaseOf(mark: CreaseMark): NonNullable<EdgeRecord['crease']> {
    return withDeprecatedNames(mark.angle === undefined ? { kind: mark.kind } : { kind: mark.kind, degrees: mark.angle }, { angle: 'degrees' });
}
