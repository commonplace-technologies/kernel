/**
 * The kernel's pick contract: what snapping reads of the model to find
 * the snaps under the cursor, exactly.
 *
 * `KernelQuery.ts` reads the model by id for tools and MCP;
 * `KernelTessellation.ts` hands the renderer triangles. This is the third
 * reading: the exact geometry a snap lands on. The face a ray meets and
 * where, an edge's own curve (line, arc, ellipse, Bézier, NURBS trim) with
 * the point nearest a ray and its parameter, the vertices and edges the
 * spatial index holds near a ray or a point, a face's plane and bounds.
 * Never triangles: a snap is on the curve or the surface itself, as it
 * was before the contract. The curve–curve and curve–face solves ride in
 * the lazy half (`KernelPickExact.ts`).
 *
 * Callers get ids, numbers and `three` math values, never a `Face`, a
 * `HalfEdge` or the mesh, so the kernel behind it can change without the
 * snap code changing. It is a seam module: any host file may import it.
 *
 * ## Ids
 *
 * The kernel's own, as {@link KernelQuery} has them. An edge is named by
 * the id of one of its HALVES (the spatial index names halves), and the
 * answer is about that half: its start is its origin, its end its
 * vertex. {@link KernelPick.edgeKey} names the edge whichever half is
 * asked (once per edge, as the index walk wants it).
 *
 * ## Values
 *
 * Every point handed back is a fresh `Vector3` the caller owns. Two
 * readings are the kernel's own records and must be read, never changed:
 * the curve of {@link KernelPick.edgeCurve} (an edge's exact geometry, as
 * plain data) and the items of the region queries (the spatial index's
 * entries, whose positions are the vertices' own).
 *
 * ## Frame
 *
 * Everything is in the mesh's own frame. A caller drawing the mesh
 * through a placement carries the cursor ray in through its inverse and
 * the answers out through it.
 *
 * Reads never throw for an unknown id: they answer `null`, `false` or an
 * empty list.
 * @internal
 */
import { Vector3, type Ray } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { newellNormal } from './ShortCurvedLoop';
import { canonicalHalfByPosition } from './CanonicalHalfEdge';
import { halfEdgeCurveMidpoint, nearestOnHalfEdgeCurveToRay } from './CurvedEdgeGeometry';
import { computeFaceBoundingSphere, sphereWithinReach, type FaceBoundingSphere, type FaceSweepReach } from './FaceBounds';
import { edgeOf, facesAroundEdge, halfEdgesOfEdge } from './RadialRingCore';
import { registerPickMesh } from './PickMesh';
import { JournalMap } from './KernelJournal';
import { FaceSphereTable } from './FaceSphereTable';
import { arcMidpoint, nearestPointOnArcToRay } from '../math/ArcMath';
import { ellipseNormal, nearestPointOnEllipseToRay, pointOnEllipse } from '../math/EllipseMath';
import { TOLERANCES } from '../math/KernelTolerances';
import type { RaycastBudget, SpatialItem } from '../spatial/SpatialIndex';
import type { KernelHost } from './KernelHost';
import { editLane } from './EditLane';

export type { ArcCurve, EdgeCurve, EllipseCurve } from './EdgeCurve';
export { LINE_CURVE } from './EdgeCurve';
export type { FaceBoundingSphere, FaceSweepReach } from './FaceBounds';

/**
 * A vertex or an edge the spatial index holds near a ray or a point: its
 * id (a half-edge's for an edge), kind and indexed position. The kernel's
 * own entry: read it, never change it.
 * @internal
 */
export type PickItem = SpatialItem;

/**
 * The point of an edge's curve nearest a ray, and its parameter (0 at the
 * edge's start, 1 at its end).
 * @internal
 */
export interface EdgeRayPoint {
    point: Vector3;
    t: number;
}

/**
 * An axis-aligned box, in the mesh's frame.
 * @internal
 */
export interface PickBox {
    min: Vector3;
    max: Vector3;
}

/**
 * The read side of the kernel a snap needs. {@link kernelPick} makes (or
 * finds) the one for a kernel instance; one per instance, so it can key a
 * cache the way the instance would.
 * @internal
 */
export interface KernelPick {
    readonly kind: 'half-edge';

    vertexCount(): number;
    /** Half-edges, both halves of every edge counted. */
    halfEdgeCount(): number;
    faceCount(): number;
    /** The box of every vertex, or `null` for an empty model. */
    boundingBox(): PickBox | null;

    // ─── the spatial index, by region ────────────────────────────────

    /**
     * The vertices and edges within `radius` of the ray between `near`
     * and `far` along it (a thick ray through the index; `budget` bounds
     * its work).
     */
    itemsNearRay(
        origin: Vector3, direction: Vector3, near: number, far: number, radius: number, budget?: RaycastBudget,
    ): PickItem[];
    /** The vertices and edges within `radius` of `position`. */
    itemsNear(position: Vector3, radius: number): PickItem[];
    /**
     * {@link itemsNearRay} in pieces along one ray, each `[near, far]`
     * with its own radius, gathered once.
     */
    itemsNearRaySteps(
        origin: Vector3, direction: Vector3,
        pieces: readonly { near: number; far: number; radius: number }[], budget?: RaycastBudget,
    ): PickItem[];
    /** The box of the index's occupied cells, or `null` when it holds nothing. */
    itemBounds(): PickBox | null;

    // ─── vertices ────────────────────────────────────────────────────

    vertexPosition(vertexId: string): Vector3 | null;
    /** Whether a vertex lies within `tolerance` of `position`. */
    hasVertexAt(position: Vector3, tolerance: number): boolean;

    // ─── edges (by either half's id) ─────────────────────────────────

    /** Every half-edge's id, in model order (both halves of each edge). */
    halfIds(): string[];
    hasEdge(halfId: string): boolean;
    /** The other half's id, or `null` for a dangling half. */
    edgeTwin(halfId: string): string | null;
    /** Whether the half has a twin (`false` for a dangling half or an unknown id). */
    edgeHasTwin(halfId: string): boolean;
    /** The id every half of the edge answers with (one half of one use): visit an edge once by it. */
    edgeKey(halfId: string): string | null;
    /** Every half of the edge, this one and its twin first, then each other use's. */
    edgeHalves(halfId: string): string[];
    /** The faces around the edge, one per use side (a face on both sides of a slit twice). */
    edgeFaces(halfId: string): string[];
    /** The half that runs from the lexicographically smaller end (x, then y, then z): the same for either half asked. */
    edgeByPosition(halfId: string): string | null;
    /** A seam edge (drawn smooth, its faces read as one surface). */
    edgeSoft(halfId: string): boolean;
    /** The edge's exact curve, the kernel's own record (read it, never change it). */
    edgeCurve(halfId: string): EdgeCurve | null;
    /** The vertex the half leaves (its twin's), or `null` for a dangling half. */
    edgeStartId(halfId: string): string | null;
    edgeEndId(halfId: string): string | null;
    edgeStart(halfId: string): Vector3 | null;
    edgeEnd(halfId: string): Vector3 | null;
    /**
     * The middle of the edge: of the chord for a line, of the parameter
     * for an arc or an ellipse, by length along any other curve. `null`
     * where the curve cannot be evaluated (or its evaluator has not loaded).
     */
    edgeMidpoint(halfId: string): Vector3 | null;
    /**
     * The point of the edge's curve nearest the ray, with its parameter:
     * in closed form on a line, an arc or an ellipse, by the curve's own
     * evaluator on any other. `null` where the curve cannot be evaluated.
     */
    edgeNearestToRay(halfId: string, origin: Vector3, direction: Vector3): EdgeRayPoint | null;

    // ─── faces ───────────────────────────────────────────────────────

    hasFace(faceId: string): boolean;
    /**
     * Visit each face in model order (`exterior`: leaving out the interior
     * faces); `visit` returns `true` to stop. The face being visited is the
     * one the face reads below are cheapest for.
     */
    forEachFace(visit: (faceId: string) => boolean | void, options?: { exterior?: boolean }): void;
    /**
     * {@link forEachFace} with each face's {@link faceSphere} in hand: the
     * face sweep of a pick, its broad phase read in the kernel without
     * building the outline. `sphere` is one scratch record, rewritten for
     * every face: read it in `visit`, never keep it. With `near`, a face
     * whose sphere is beyond that reach of its ray is not visited (the
     * cull runs on the kernel's packed rows, before any face is read).
     */
    forEachFaceSphere(
        visit: (faceId: string, sphere: Readonly<FaceBoundingSphere>) => boolean | void,
        options?: { exterior?: boolean; near?: FaceSweepReach },
    ): void;
    /**
     * A conservative bounding sphere of the face's true extent (curved
     * edges and surface included) into `out`; `maxRsq = Infinity` when
     * it has none. `false` for an unknown id.
     */
    faceSphere(faceId: string, out: FaceBoundingSphere): boolean;
    /**
     * Where the ray first meets the face inside its trimmed boundary, into
     * `out`: the exact surface for a flat face, the face's own surface
     * strip for a curved one, holes left out. `false` when it misses.
     */
    faceRaycast(faceId: string, ray: Ray, out: Vector3): boolean;
    /** The outline's corner ids, in loop order. */
    faceVertexIds(faceId: string): string[];
    /** Whether any outline corner is in `vertexIds`. */
    faceTouches(faceId: string, vertexIds: ReadonlySet<string>): boolean;
    /** Every half-edge on the face's boundary (outline and holes), in loop order. */
    faceBoundaryHalves(faceId: string): string[];
    /**
     * The face's plane normal (unnormalized, as the outline's path normal
     * reads it) when it is one plane: a flat outline of three or more
     * corners, or a disc or lens whose boundary arc or ellipse gives it.
     * `null` for a curved face.
     */
    facePlaneNormal(faceId: string): Vector3 | null;
    /**
     * The Newell normal (unnormalized) of a flat outline of three or more
     * corners; `null` for a curved face or one with fewer corners.
     */
    faceOutlineNormal(faceId: string): Vector3 | null;
}

const copy = (v: Vector3): Vector3 => new Vector3(v.x, v.y, v.z);

class HalfEdgePick implements KernelPick {
    readonly kind = 'half-edge' as const;
    private readonly mesh: HalfEdgeMesh;
    /** The face {@link forEachFace} is visiting, and its outline once read. */
    private sweepFace: Face | null = null;
    private sweepVerts: Vertex[] | null = null;
    /** The face spheres kept between sweeps, once a sweep has run on a journaled mesh (ADR-120 P3). */
    private spheres: FaceSphereTable | null = null;

    constructor(mesh: HalfEdgeMesh) { this.mesh = mesh; }

    vertexCount() { return this.mesh.vertices.size; }
    halfEdgeCount() { return this.mesh.halfEdges.size; }
    faceCount() { return this.mesh.faces.size; }

    boundingBox(): PickBox | null {
        const bb = this.mesh.getBoundingBox();
        return bb ? { min: copy(bb.min), max: copy(bb.max) } : null;
    }

    itemsNearRay(
        origin: Vector3, direction: Vector3, near: number, far: number, radius: number, budget?: RaycastBudget,
    ): PickItem[] {
        return this.mesh.spatialIndex.raycast(origin, direction, near, far, radius, budget);
    }

    itemsNear(position: Vector3, radius: number): PickItem[] {
        return this.mesh.spatialIndex.query(position, radius);
    }

    itemsNearRaySteps(
        origin: Vector3, direction: Vector3,
        pieces: readonly { near: number; far: number; radius: number }[], budget?: RaycastBudget,
    ): PickItem[] {
        return this.mesh.spatialIndex.raycastSteps(origin, direction, pieces, budget);
    }

    itemBounds(): PickBox | null {
        return this.mesh.spatialIndex.getOccupiedBounds();
    }

    vertexPosition(vertexId: string): Vector3 | null {
        const v = this.mesh.vertices.get(vertexId);
        return v ? copy(v.position) : null;
    }

    hasVertexAt(position: Vector3, tolerance: number): boolean {
        return this.mesh.findVertexAt(position, tolerance) !== null;
    }

    halfIds(): string[] { return [...this.mesh.halfEdges.keys()]; }

    hasEdge(halfId: string): boolean { return this.mesh.halfEdges.has(halfId); }

    edgeTwin(halfId: string): string | null {
        return this.mesh.halfEdges.get(halfId)?.twin?.id ?? null;
    }

    edgeHasTwin(halfId: string): boolean {
        return !!this.mesh.halfEdges.get(halfId)?.twin;
    }

    edgeKey(halfId: string): string | null {
        const h = this.mesh.halfEdges.get(halfId);
        return h ? edgeOf(h).id : null;
    }

    edgeHalves(halfId: string): string[] {
        const h = this.mesh.halfEdges.get(halfId);
        return h ? halfEdgesOfEdge(h).map((x) => x.id) : [];
    }

    edgeFaces(halfId: string): string[] {
        const h = this.mesh.halfEdges.get(halfId);
        return h ? facesAroundEdge(h).map((f) => f.id) : [];
    }

    edgeByPosition(halfId: string): string | null {
        const h = this.mesh.halfEdges.get(halfId);
        return h ? canonicalHalfByPosition(h).id : null;
    }

    edgeSoft(halfId: string): boolean {
        return !!this.mesh.halfEdges.get(halfId)?.isSoft;
    }

    edgeCurve(halfId: string): EdgeCurve | null {
        return this.mesh.halfEdges.get(halfId)?.curve ?? null;
    }

    edgeStartId(halfId: string): string | null {
        return this.mesh.halfEdges.get(halfId)?.twin?.vertex.id ?? null;
    }

    edgeEndId(halfId: string): string | null {
        return this.mesh.halfEdges.get(halfId)?.vertex.id ?? null;
    }

    edgeStart(halfId: string): Vector3 | null {
        const v = this.mesh.halfEdges.get(halfId)?.twin?.vertex;
        return v ? copy(v.position) : null;
    }

    edgeEnd(halfId: string): Vector3 | null {
        const v = this.mesh.halfEdges.get(halfId)?.vertex;
        return v ? copy(v.position) : null;
    }

    edgeMidpoint(halfId: string): Vector3 | null {
        const h = this.mesh.halfEdges.get(halfId);
        if (!h) return null;
        const c = h.curve;
        if (c.type === 'arc') return arcMidpoint(c);
        if (c.type === 'ellipse') return pointOnEllipse(c, 0.5);
        if (c.type === 'line') {
            return h.twin ? new Vector3().addVectors(h.twin.vertex.position, h.vertex.position).multiplyScalar(0.5) : null;
        }
        return halfEdgeCurveMidpoint(h, this.mesh);
    }

    edgeNearestToRay(halfId: string, origin: Vector3, direction: Vector3): EdgeRayPoint | null {
        const h = this.mesh.halfEdges.get(halfId);
        if (!h) return null;
        const c = h.curve;
        if (c.type === 'arc') return nearestPointOnArcToRay(c, origin, direction);
        if (c.type === 'ellipse') return nearestPointOnEllipseToRay(c, origin, direction);
        if (c.type === 'line') return h.twin ? nearestOnSegmentToRay(h.twin.vertex.position, h.vertex.position, origin, direction) : null;
        return nearestOnHalfEdgeCurveToRay(h, origin, direction, this.mesh);
    }

    hasFace(faceId: string): boolean { return this.face(faceId) !== undefined; }


    forEachFace(visit: (faceId: string) => boolean | void, options?: { exterior?: boolean }): void {
        const exterior = options?.exterior === true;
        const outerFace = this.sweepFace;
        const outerVerts = this.sweepVerts;
        try {
            for (const face of this.mesh.faces.values()) {
                if (exterior && face.kind === 'interior') continue;
                this.sweepFace = face;
                this.sweepVerts = null;
                if (visit(face.id) === true) break;
            }
        } finally {
            this.sweepFace = outerFace;
            this.sweepVerts = outerVerts;
        }
    }

    forEachFaceSphere(
        visit: (faceId: string, sphere: Readonly<FaceBoundingSphere>) => boolean | void,
        options?: { exterior?: boolean; near?: FaceSweepReach },
    ): void {
        const exterior = options?.exterior === true;
        const near = options?.near ?? null;
        const outerFace = this.sweepFace;
        const outerVerts = this.sweepVerts;
        try {
            // ADR-120 P3: on a journaled mesh the spheres are kept between
            // sweeps, and a face is read again only when the journal says
            // something its sphere depends on was written.
            const faces = this.mesh.faces;
            if (faces instanceof JournalMap) {
                this.spheres ??= new FaceSphereTable(this.mesh, faces);
                this.spheres.sweep(exterior, near, (face) => {
                    this.sweepFace = face;
                    this.sweepVerts = null;
                }, visit);
                return;
            }
            const sphere: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
            for (const face of faces.values()) {
                if (exterior && face.kind === 'interior') continue;
                computeFaceBoundingSphere(face, null, sphere);
                if (near && !sphereWithinReach(near, sphere.cx, sphere.cy, sphere.cz, sphere.maxRsq)) continue;
                this.sweepFace = face;
                this.sweepVerts = null;
                if (visit(face.id, sphere) === true) break;
            }
        } finally {
            this.sweepFace = outerFace;
            this.sweepVerts = outerVerts;
        }
    }

    faceSphere(faceId: string, out: FaceBoundingSphere): boolean {
        const face = this.face(faceId);
        if (!face) return false;
        computeFaceBoundingSphere(face, null, out);
        return true;
    }

    faceRaycast(faceId: string, ray: Ray, out: Vector3): boolean {
        const face = this.face(faceId);
        return face ? editLane().raycastFace(face, this.outline(face), ray, out) : false;
    }

    faceVertexIds(faceId: string): string[] {
        const face = this.face(faceId);
        return face ? this.outline(face).map((v) => v.id) : [];
    }

    faceTouches(faceId: string, vertexIds: ReadonlySet<string>): boolean {
        const face = this.face(faceId);
        return face ? this.outline(face).some((v) => vertexIds.has(v.id)) : false;
    }

    faceBoundaryHalves(faceId: string): string[] {
        const face = this.face(faceId);
        return face ? this.mesh.getFaceEdges(face, 'all').map((h) => h.id) : [];
    }

    facePlaneNormal(faceId: string): Vector3 | null {
        const face = this.face(faceId);
        if (!face) return null;
        const verts = this.outline(face);
        if (verts.length >= 3) {
            if (!this.mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)) return null;
            return this.mesh.computePathNormal(verts);
        }
        if (face.surface?.kind === 'planar' && face.outerLoop?.curve.type === 'arc') {
            return face.outerLoop.curve.normal.clone();
        }
        if (face.surface?.kind === 'planar' && face.outerLoop?.curve.type === 'ellipse') {
            return ellipseNormal(face.outerLoop.curve);
        }
        return null;
    }

    faceOutlineNormal(faceId: string): Vector3 | null {
        const face = this.face(faceId);
        if (!face) return null;
        const verts = this.outline(face).map((v) => v.position);
        if (verts.length < 3) return null;
        if (!this.mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)) return null;
        return newellNormal(verts);
    }

    // ─── internals ───────────────────────────────────────────────────

    /** The face an id names: the one being visited without a lookup. */
    private face(faceId: string): Face | undefined {
        const s = this.sweepFace;
        return s !== null && s.id === faceId ? s : this.mesh.faces.get(faceId);
    }

    /** A face's outline corners, read once while it is being visited. */
    private outline(face: Face): Vertex[] {
        if (face !== this.sweepFace) return this.mesh.getFaceVertices(face);
        return (this.sweepVerts ??= this.mesh.getFaceVertices(face));
    }
}

/** The point of segment `a → b` nearest the ray's line, clamped to the segment. */
function nearestOnSegmentToRay(a: Vector3, b: Vector3, origin: Vector3, direction: Vector3): EdgeRayPoint {
    const u = new Vector3().subVectors(b, a);
    const d = direction.clone().normalize();
    const w = new Vector3().subVectors(a, origin);
    const uu = u.dot(u), ud = u.dot(d), uw = u.dot(w), dw = d.dot(w);
    const den = uu - ud * ud;
    let t = den > 0 ? (ud * dw - uw) / den : 0;
    if (!(t > 0)) t = 0; else if (t > 1) t = 1;
    return { point: a.clone().addScaledVector(u, t), t };
}

const picks = new WeakMap<HalfEdgeMesh, HalfEdgePick>();

/**
 * The pick side of a kernel instance (a Context's `geometry`, or a
 * composed assembly's mesh), or `null` when it is not one this kernel
 * reads. The same object for the same instance, every call; it reads the
 * model live, so it never goes stale.
 * @internal
 */
export function kernelPick(geometry: KernelHost | unknown): KernelPick | null {
    if (!(geometry instanceof HalfEdgeMesh)) return null;
    let pick = picks.get(geometry);
    if (!pick) {
        pick = new HalfEdgePick(geometry);
        picks.set(geometry, pick);
        registerPickMesh(pick, geometry);
    }
    return pick;
}
