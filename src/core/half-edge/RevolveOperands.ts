/**
 * The Revolve operands, store-free: the closed-profile
 * predicate, the open wire chain resolver, and the axis checks the tool's
 * picks, its selection resolver, the composed kernel (`RevolveCompose.ts`)
 * and the core verb (`revolveVerb.ts`) all share. Moved here from
 * a host tool, which re-exports them.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { edgeOf } from './RadialRingCore';
import { isProfileCurve, type ProfileCurve } from './RevolvePatch';
import { profileArcMeetsAxis } from './RevolveExact';
import { planRevolveAcrossAxis } from './RevolveAcrossAxis';
import { UNIT_ZERO_SQ } from '../math/tolerances/basis';
import { DIRECTION_IN_PLANE_DOT, REVOLVE_EXTENT_FLOOR, REVOLVE_PLANE_REL } from '../math/tolerances/halfEdge';

/**
 * Why a selected face cannot be a Revolve profile — the tool's own
 * closed-profile predicate, mirrored from the kernel's admission checks
 * in `revolveProfileFaceted` (Phase R1.0: no inner loops, ≥ 3 corners,
 * line edges only). The click pick and the selection resolver both run
 * {@link revolveProfileRejection}, so a face is refused at pick time for
 * the same reason the kernel would refuse it at commit.
 * @internal
 */
export type RevolveProfileRejection =
    | 'face-has-holes'
    | 'face-too-few-corners'
    | 'face-curved-edges';

/**
 * The closed-profile predicate (see {@link RevolveProfileRejection}).
 * Returns `null` when `face` is a usable profile.
 * @internal
 */
export function revolveProfileRejection(
    mesh: HalfEdgeMesh,
    face: Face,
): RevolveProfileRejection | null {
    if (face.innerLoops.length > 0) return 'face-has-holes';
    const outer = mesh.getFaceHalfEdges(face, 'outer');
    // ADR-028 R4 slices 3 and 4: arcs, ellipses and cubic Béziers revolve
    // exact, and are cut into pieces first, so a face of one or two of
    // them (a drawn circle, a Bézier closed by a line) has its three
    // corners by then. Any other curve is refused.
    if (outer.some((he) => he.curve.type !== 'line' && !isProfileCurve(he.curve))) return 'face-curved-edges';
    if (outer.length < 3 && !outer.some((he) => isProfileCurve(he.curve))) return 'face-too-few-corners';
    return null;
}

/**
 * An open wire chain resolved from a set of edges (ADR-028 Phase R2):
 * the profile vertices in walk order — `vertices` for the immediate
 * gesture, `ids` for reject-safe re-resolution — plus
 * `edgeIds`, BOTH half-edge ids of every chain edge, which the commit
 * consumes so the wire does not orphan inside the swept surface.
 * @internal
 */
export interface OpenWireChain {
    ids: string[];
    vertices: Vertex[];
    edgeIds: string[];
}

/**
 * ADR-028 Phase R2 — resolve a set of half-edges to a single open wire
 * chain, the ADR-sanctioned "pre-selected wire" open-profile input.
 *
 * **What counts.** A *free* (wire) edge has no face on either side
 * (`he.face === null && he.twin.face === null`) — i.e. a drawn polyline
 * that hasn't been closed into a face. The edges must form **one simple
 * open polyline**: connected end-to-end with exactly two degree-1
 * endpoint vertices and every interior vertex degree-2. A closed loop
 * (every vertex degree-2, no endpoints), a branching/Y shape (any vertex
 * degree ≥ 3), a disconnected pair of chains, or any face-bounded edge
 * all return `null`.
 *
 * **Twin contract.** Either half-edge of an undirected edge may be
 * passed (a box selection stores both); each is canonicalized to the
 * lower-id half-edge so the pair counts as one chain edge.
 *
 * The walk starts at the lower-id endpoint, so the same edge set always
 * yields the same orientation (keeps tests + undo stable).
 * @internal
 */
export function resolveOpenWireChain(edges: Iterable<HalfEdge>): OpenWireChain | null {
    // 1. Collect the wire edges as undirected edges keyed by the
    //    canonical (lower-id) half-edge. Each entry records its two
    //    endpoint vertices; `edgeIds` records BOTH half-edge ids (the
    //    surface rebuild needs every leftover wire half-edge gone).
    const undirected = new Map<string, { a: Vertex; b: Vertex }>();
    const edgeIds = new Set<string>();
    for (const he of edges) {
        const twin = he.twin;
        // A face-bounded edge disqualifies the whole set: the open-profile
        // kernel path consumes only free wires.
        if (he.face !== null || (twin && twin.face !== null)) return null;
        const origin = twin ? twin.vertex : null;
        if (!origin) return null; // wire edges always have a twin
        const key = edgeOf(he).id; // one key per edge (ADR-110 phase 2)
        if (!undirected.has(key)) undirected.set(key, { a: origin, b: he.vertex });
        edgeIds.add(he.id);
        if (twin) edgeIds.add(twin.id);
    }
    if (undirected.size === 0) return null;

    // 2. Vertex → incident-edge adjacency over just these edges.
    const adjacency = new Map<string, { vert: Vertex; neighbors: Vertex[] }>();
    const note = (v: Vertex, other: Vertex) => {
        let entry = adjacency.get(v.id);
        if (!entry) {
            entry = { vert: v, neighbors: [] };
            adjacency.set(v.id, entry);
        }
        entry.neighbors.push(other);
    };
    for (const { a, b } of undirected.values()) {
        if (a.id === b.id) return null; // degenerate self-edge
        note(a, b);
        note(b, a);
    }

    // 3. A simple open polyline has edges = vertices − 1, exactly two
    //    degree-1 endpoints, and every other vertex degree-2. (A closed
    //    loop has 0 endpoints and edges === vertices; a branch has a
    //    degree ≥ 3 vertex.) Rejects loops, branches and multi-chain
    //    sets before the walk.
    if (undirected.size !== adjacency.size - 1) return null;
    const endpoints: Vertex[] = [];
    for (const entry of adjacency.values()) {
        const deg = entry.neighbors.length;
        if (deg === 1) endpoints.push(entry.vert);
        else if (deg !== 2) return null; // a fork — not a simple chain
    }
    if (endpoints.length !== 2) return null;

    // 4. Walk end-to-end from the lower-id endpoint, following the unique
    //    unvisited neighbor each step. Connected iff the walk visits
    //    every adjacency vertex.
    const ids: string[] = [];
    const vertices: Vertex[] = [];
    const visited = new Set<string>();
    let current: Vertex = endpoints[0].id < endpoints[1].id ? endpoints[0] : endpoints[1];
    let prevId: string | null = null;
    for (let guard = 0; guard <= adjacency.size; guard++) {
        if (visited.has(current.id)) return null; // cycle — not simple
        visited.add(current.id);
        ids.push(current.id);
        vertices.push(current);
        const entry = adjacency.get(current.id);
        if (!entry) return null;
        const next = entry.neighbors.find((n) => n.id !== prevId);
        // A degree-1 endpoint with its only neighbor already consumed
        // terminates the walk.
        if (!next || (next.id === prevId && entry.neighbors.length === 1)) break;
        // A degree-2 vertex whose two neighbors are both the predecessor
        // (parallel edges) is not a simple chain.
        if (next.id === prevId) return null;
        prevId = current.id;
        current = next;
    }
    if (vertices.length !== adjacency.size) return null; // disconnected

    return { ids, vertices, edgeIds: [...edgeIds] };
}

/**
 * A Revolve profile operand: a closed face (the R1 path) or an open wire
 * chain (the R2 path).
 * @internal
 */
export type RevolveProfile =
    | { kind: 'face'; face: Face }
    | { kind: 'wire'; chain: OpenWireChain };


/**
 * Why a curved profile cannot be revolved about its axis (ADR-028 R4
 * slice 3): the axis meets a curve between its ends without crossing it
 * (`curve-meets-axis`). Since slice 7 an axis that crosses a curve cuts
 * it there instead (`RevolveAcrossAxis.ts`).
 * @internal
 */
export type CurvedProfileAxisRefusalReason = 'curve-meets-axis';

/**
 * ADR-028 R4 slice 3 — the typed refusal of a curved profile for where
 * its axis is, or `null`: a curve the axis meets between its ends. A
 * profile the axis crosses is checked piece by piece, after it is cut at
 * the axis (slice 7), so a curve that still meets it there only touches it.
 * @internal
 */
export function curvedProfileAxisRefusalOf(
    points: readonly Vector3[],
    curves: readonly (ProfileCurve | null)[],
    axis: { origin: Vector3; direction: Vector3 },
): { reason: CurvedProfileAxisRefusalReason; message: string } | null {
    if (!curves.some((c) => c)) return null;
    if (profileArcMeetsAxis(points, curves, axis)) {
        return {
            reason: 'curve-meets-axis',
            message: 'Revolve: a curved edge of the profile meets the axis between its ends, so what it sweeps would pass through itself. Pick an axis beside the curve.',
        };
    }
    return null;
}

/**
 * ADR-028 R4 slice 3 — the sentence that refuses a curved profile for
 * where its axis is, or `null` ({@link curvedProfileAxisRefusalOf}).
 * @internal
 */
export function curvedProfileAxisRefusal(
    points: readonly Vector3[],
    curves: readonly (ProfileCurve | null)[],
    axis: { origin: Vector3; direction: Vector3 },
): string | null {
    return curvedProfileAxisRefusalOf(points, curves, axis)?.message ?? null;
}

/**
 * What the axis checks read of an axis: its two ends, as a half-edge holds
 * them (`twin.vertex` → `vertex`). An edge is one; so is a guide's line
 * written as its two points (the Sweep turn).
 * @internal
 */
export interface AxisEnds {
    vertex: { position: Vector3 };
    twin?: { vertex: { position: Vector3 } } | null;
}

/** The axis edge as the kernel reads it (origin, direction), or null for a zero-length edge. */
function axisOfEdge(axis: AxisEnds): { origin: Vector3; direction: Vector3 } | null {
    const origin = axis.twin?.vertex.position ?? axis.vertex.position;
    const direction = new Vector3().subVectors(axis.vertex.position, origin);
    return direction.lengthSq() < UNIT_ZERO_SQ ? null : { origin: origin.clone(), direction };
}

/**
 * ADR-108 Layer 4 — the sentence that refuses `axis` for `profile`, or
 * `null`. An axis that crosses the profile is no longer refused as such:
 * the revolve is built as the union of what each side sweeps
 * (`RevolveAcrossAxis.ts`); only the cases that module cannot build are.
 * @internal
 */
export function acrossAxisRefusal(mesh: HalfEdgeMesh, profile: RevolveProfile, axis: AxisEnds): string | null {
    if (!axisPassesThroughProfile(mesh, profile, axis)) return null;
    const a = axisOfEdge(axis);
    if (!a) return null;
    const plan = planRevolveAcrossAxis(
        mesh,
        profile.kind === 'face'
            ? { kind: 'face', face: profile.face }
            : { kind: 'wire', vertices: profile.chain.vertices, edgeIds: profile.chain.edgeIds },
        a,
    );
    return plan.kind === 'refused' ? plan.message : null;
}

/** Corner positions of a profile, in loop / walk order. */
function profilePositions(mesh: HalfEdgeMesh, profile: RevolveProfile): Vector3[] {
    return profile.kind === 'face'
        ? mesh.getFaceVertices(profile.face).map((v) => v.position)
        : profile.chain.vertices.map((v) => v.position);
}

/**
 * Whether the INFINITE axis line runs through the profile — the one
 * geometric configuration a revolve cannot make sense of, because points
 * on either side of the axis sweep the same circles and the solid
 * self-overlaps. Two cases, both scale-relative (`1e-6 ×` the operands'
 * extent):
 *
 *   - the axis lies IN the profile's plane and the profile has corners
 *     strictly on both sides of it (a wire is tested the same way; its
 *     endpoints ON the axis — the R2 poles — count for neither side);
 *   - the axis crosses the plane of a closed face INSIDE the polygon
 *     (even-odd test in the plane; the profile is line-only, so its
 *     corners are its boundary).
 *
 * A wire with no plane of its own (a single segment, or a collinear
 * chain) takes the plane spanned by the axis and its farthest point.
 * Returns `false` for anything degenerate (a zero-length axis, a
 * collapsed profile) — those are caught at commit with their own toast.
 * @internal
 */
export function axisPassesThroughProfile(
    mesh: HalfEdgeMesh,
    profile: RevolveProfile,
    axis: AxisEnds,
): boolean {
    const points = profilePositions(mesh, profile);
    if (points.length < 2) return false;
    const a = axis.twin?.vertex.position ?? axis.vertex.position;
    const d = new Vector3().subVectors(axis.vertex.position, a);
    if (d.lengthSq() < UNIT_ZERO_SQ) return false;
    d.normalize();

    // Scale from the operands' extent.
    let extent = 0;
    for (const p of [...points, a, axis.vertex.position]) {
        extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
    }
    const tol = REVOLVE_PLANE_REL * Math.max(extent, REVOLVE_EXTENT_FLOOR);

    // Plane normal: Newell over the corners; fall back to the axis × the
    // farthest profile point for a wire with no plane of its own.
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const q = points[(i + 1) % points.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    const planar = n.lengthSq() > tol * tol;
    if (!planar) {
        let far = points[0];
        let farDist = -1;
        for (const p of points) {
            const off = new Vector3().subVectors(p, a);
            const dist = off.sub(d.clone().multiplyScalar(off.dot(d))).length();
            if (dist > farDist) {
                farDist = dist;
                far = p;
            }
        }
        if (farDist <= tol) return false; // every corner on the axis — degenerate
        n.crossVectors(d, new Vector3().subVectors(far, a));
    }
    n.normalize();

    const axisInPlane =
        Math.abs(n.dot(d)) < DIRECTION_IN_PLANE_DOT && Math.abs(n.dot(new Vector3().subVectors(a, points[0]))) < tol;
    if (axisInPlane) {
        // Straddle: corners strictly on both sides of the axis, in-plane.
        const side = new Vector3().crossVectors(n, d);
        let pos = false;
        let neg = false;
        for (const p of points) {
            const s = side.dot(new Vector3().subVectors(p, a));
            if (s > tol) pos = true;
            else if (s < -tol) neg = true;
        }
        return pos && neg;
    }
    if (profile.kind !== 'face' || !planar) return false;
    const nd = n.dot(d);
    if (Math.abs(nd) < DIRECTION_IN_PLANE_DOT) return false; // parallel but off-plane: never meets
    const t = n.dot(new Vector3().subVectors(points[0], a)) / nd;
    const hit = a.clone().addScaledVector(d, t);
    return pointInPlanarPolygon(hit, points, n);
}

/** Even-odd point-in-polygon in the plane with normal `n`, by dropping the dominant axis. */
function pointInPlanarPolygon(p: Vector3, poly: Vector3[], n: Vector3): boolean {
    const ax = Math.abs(n.x);
    const ay = Math.abs(n.y);
    const az = Math.abs(n.z);
    const project: (q: Vector3) => [number, number] =
        ax >= ay && ax >= az
            ? (q) => [q.y, q.z]
            : ay >= az
                ? (q) => [q.x, q.z]
                : (q) => [q.x, q.y];
    const [pu, pv] = project(p);
    const ring = poly.map(project);
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [iu, iv] = ring[i];
        const [ju, jv] = ring[j];
        if ((iv > pv) !== (jv > pv) && pu < ((ju - iu) * (pv - iv)) / (jv - iv) + iu) {
            inside = !inside;
        }
    }
    return inside;
}
