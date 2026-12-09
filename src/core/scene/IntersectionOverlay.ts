/**
 * The intersection lines of a composed assembly: where interpenetrating
 * solids meet, as the compositor found them.
 *
 * When no void takes part, the viewport draws each solid from its own mesh
 * (so every id on screen is a primary id) and lays these lines over them.
 * They are edges of the COMPOSED mesh only. No primary mesh has an edge
 * there, and nothing is cut: the union stays live.
 *
 * This is the one reading of that line set. The renderer's overlay
 * (the host's renderer) draws it and the host's snapping snaps to
 * it (intersection line snaps), so what is drawn and what is snapped are the
 * same segments by construction.
 *
 * **Which edges.** An edge of the composed mesh whose two faces came from
 * different input shells (`faceOrigins`, the compositor's per-face run
 * tag). An edge between two faces of one shell already exists in that
 * shell's primary mesh and is drawn from there. An edge with a face the
 * compositor did not tag, or with no face on one side, is skipped.
 *
 * **When there are none.** The trivial and disjoint short-circuits of
 * `getComposedAssembly` return the primary mesh with an empty `faceOrigins`:
 * nothing overlaps, nothing is read. A void-bearing assembly is drawn from
 * the composed mesh itself, so its edges (cut edges included) are ordinary
 * edges of the mesh on screen; the only lines laid over it are the curved
 * seams below.
 *
 * **Curved seams are the true curve (ADR-106, live compositing).** The
 * compositor works on facets, so where a curved face meets another face
 * its edge is a chain of chords whose vertices sit on facets, a chord's
 * sagitta off the surfaces. When the two faces' surfaces are known
 * ({@link recordSeamOperands}) and the curve evaluator has loaded
 * ({@link registerSeamCurveRefiner}), each such edge is replaced here by
 * points of the curve the two surfaces share: its ends are put on that
 * curve and it is subdivided until it follows it. The faces of the live
 * result stay as the compositor made them; the LINE is on the curve at
 * every one of its points and within an eighth of the render deviation of
 * it between them, and a point snapped along it is put on the curve
 * itself (`project`). In a void-bearing assembly these curved seams
 * are the whole overlay. An edge that cannot be put on a curve (two flat
 * faces, an unsupported surface, a seam the evaluator refuses) keeps its
 * chord.
 *
 * **Frame.** The composing definition's local frame, the frame of the
 * composed mesh.
 *
 * **Cost.** One walk of the composed mesh's half-edges per composed mesh,
 * kept in a `WeakMap`. A compose mints a fresh mesh, so the entry is never
 * stale, and it goes when the assembly cache drops the mesh.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';

import { FLOAT32_UNIT_ROUNDOFF, FLOAT64_EPSILON } from '../math/tolerances/basis';

/**
 * One drawn intersection line: a straight segment between two vertices of
 * the composed mesh.
 * @internal
 */
export interface IntersectionSegment {
    /** The composed half-edge it was read from. A name for the line, never an id of a primary mesh. */
    readonly id: string;
    readonly start: Vector3;
    readonly end: Vector3;
    /** The composed vertex at each end. Names only, as `id`. */
    readonly startId: string;
    readonly endId: string;
    /**
     * Whether this segment is the first to reach its start / end vertex.
     * Lines meet at their ends; a consumer that wants each end once reads
     * it from the segment that owns it. An end in the run of a curve is
     * owned by no segment: a curve has ends only where it stops or turns
     * a corner.
     */
    readonly ownsStart: boolean;
    readonly ownsEnd: boolean;
    /**
     * A step along a curve (see "Curved seams" above). Its middle is no
     * midpoint of anything.
     */
    readonly curve?: true;
    /**
     * For a step along a curve: the point of the curve itself near `p`
     * (on both surfaces to rounding), in the overlay's frame, or `null`
     * when there is none near. A step is a chord of the curve; a point
     * snapped between its ends is put on the curve with this.
     */
    readonly project?: (p: Vector3) => Vector3 | null;
}

/**
 * The intersection lines of one composed assembly.
 * @internal
 */
export interface IntersectionOverlay {
    readonly segments: readonly IntersectionSegment[];
    /**
     * Vertices and half-edges (both halves) of the COMPOSED mesh that are
     * the compositor's facets, not the model's. Where the composed mesh is
     * itself what is drawn and picked (a void-bearing assembly), a
     * point-placing query does not offer them.
     *
     * - Half-edges: the facet chords of every seam put on a curve (the
     *   curve is offered instead).
     * - Vertices: the vertices of those chords, and, in a void-bearing
     *   assembly with a curved face, every vertex that is on no seam and
     *   is no operand's vertex: the corners of a curved wall's facets.
     *   Union mode picks each solid from its own mesh, which has none.
     *
     * Empty when no seam was put on a curve.
     */
    readonly facetVertexIds: ReadonlySet<string>;
    readonly facetEdgeIds: ReadonlySet<string>;
}

/**
 * What {@link intersectionOverlayOf} reads of `getComposedAssembly`'s result.
 * @internal
 */
export interface IntersectionOverlaySource {
    mesh: HalfEdgeMesh;
    faceOrigins: ReadonlyMap<string, number>;
    interiorFaceIds: readonly string[];
}

/**
 * One input shell of a compose: its run origin (the value `faceOrigins`
 * carries for faces that came from it) and its mesh, placed in the
 * composing definition's frame.
 * @internal
 */
export interface SeamOperand {
    origin: number;
    mesh: HalfEdgeMesh;
    /**
     * ADR-108 K4 — the child Context whose subtree the shell came from,
     * when a child joins with the solids placed inside it. Seams between
     * two shells of one group are that child's own lines, drawn by its
     * own composite; the overlay here leaves them out.
     */
    group?: string;
}

/**
 * One seam edge to put on its curve.
 * @internal
 */
export interface SeamEdge {
    start: Vector3;
    end: Vector3;
    /** The composed vertex at each end: seams that share an id share that end. */
    startId: string;
    endId: string;
    /** Run origins of the two faces the edge separates. */
    originA: number;
    originB: number;
}

/**
 * One seam put on the line its two faces' surfaces share.
 * @internal
 */
export interface RefinedSeam {
    /** From the seam's start to its end, two or more points. Seams that share a vertex share its point. */
    points: Vector3[];
    /** At least one of the two surfaces is curved. `false`: two flat faces, a straight line. */
    curved: boolean;
    /** Names the pair of surfaces: seams with one key are pieces of one line. */
    key: string;
    /** A curved seam: the point of the curve near `p`, or `null`. Holds the two surfaces by value, no mesh. */
    project?: (p: Vector3) => Vector3 | null;
}

/**
 * The curve evaluator's entry point (host code, loaded with
 * the compositor). One entry per seam; `null` keeps the chord.
 * @internal
 */
export type SeamCurveRefiner = (
    operands: readonly SeamOperand[],
    seams: readonly SeamEdge[],
) => Array<RefinedSeam | null>;

let refiner: SeamCurveRefiner | null = null;

/**
 * Called once when the curve evaluator has loaded.
 * @internal
 */
export function registerSeamCurveRefiner(next: SeamCurveRefiner | null): void {
    refiner = next;
}

const operandsOf = new WeakMap<HalfEdgeMesh, readonly SeamOperand[]>();

/**
 * Is a face not flat by its description: a region of a rail surface, a
 * face between curved rails, a twisted quad, a patch on a curved wall, or
 * a grid kind? Reads no geometry but a straight-railed quad's four corners.
 * @internal
 */
export function isCurvedFaceDescription(face: Face): boolean {
    const s = face.surface;
    if (s.kind === 'planar') return false;
    if (s.kind !== 'ruled' && s.kind !== 'developable-bezier') return true;
    if (s.railA.curve.type !== 'line' || s.railB.curve.type !== 'line') return true;
    const a0 = s.railA.twin?.vertex.position, b0 = s.railB.twin?.vertex.position;
    if (!a0 || !b0) return false;
    // Straight rails: flat unless the fourth corner leaves the plane
    // of the other three.
    const e = new Vector3().subVectors(s.railA.vertex.position, a0);
    const n = new Vector3().subVectors(b0, a0).cross(e);
    const off = Math.abs(n.dot(new Vector3().subVectors(s.railB.vertex.position, a0)));
    return off > FLOAT64_EPSILON * 1024 * n.length() * e.length();
}

/**
 * Does `mesh` have a face that is not flat by its description
 * ({@link isCurvedFaceDescription}; ADR-108 K4: every kind's seams are put
 * on their curves)? One pass over the faces.
 * @internal
 */
export function hasCurvedFace(mesh: HalfEdgeMesh): boolean {
    for (const face of mesh.faces.values()) if (isCurvedFaceDescription(face)) return true;
    return false;
}

/**
 * The compositor records the shells a composed mesh was made from, so its
 * curved seams can be put on their curves. Keyed by the composed mesh; it
 * goes when the assembly cache drops the mesh. Nothing is kept when every
 * shell is flat-faced: such an assembly has no curved seam, and its
 * overlay is the compositor's own edges.
 * @internal
 */
export function recordSeamOperands(composed: HalfEdgeMesh, operands: readonly SeamOperand[]): void {
    if (operands.some((o) => hasCurvedFace(o.mesh))) operandsOf.set(composed, operands);
    const groups = new Map<number, string>();
    for (const o of operands) if (o.group !== undefined) groups.set(o.origin, o.group);
    if (groups.size > 0) groupsOf.set(composed, groups);
}

const groupsOf = new WeakMap<HalfEdgeMesh, ReadonlyMap<number, string>>();

/**
 * A live re-fit that left some faces faceted is
 * swapped in for the composite it re-fitted: its faces keep their run
 * origins, so the shells recorded for the faceted composite are the
 * shells of the re-fitted one. Carry them over, so the seams of the faces
 * still faceted are put on their curves there too.
 * @internal
 */
export function carrySeamOperands(from: HalfEdgeMesh, to: HalfEdgeMesh): void {
    const operands = operandsOf.get(from);
    if (operands) operandsOf.set(to, operands);
    const groups = groupsOf.get(from);
    if (groups) groupsOf.set(to, groups);
}

const NO_IDS: ReadonlySet<string> = new Set();
const EMPTY: IntersectionOverlay = Object.freeze({
    segments: Object.freeze([]) as readonly IntersectionSegment[],
    facetVertexIds: NO_IDS,
    facetEdgeIds: NO_IDS,
});

/**
 * The composed vertices that are the image of no operand vertex: a
 * spatial hash of the operands' vertices, each composed vertex matched
 * within a rounding band of the coordinates (the compositor moves the
 * vertices it is given by at most float32 rounding).
 */
function verticesOfNoOperand(mesh: HalfEdgeMesh, operands: readonly SeamOperand[]): Set<string> {
    let magnitude = 1;
    for (const o of operands) {
        for (const v of o.mesh.vertices.values()) {
            magnitude = Math.max(magnitude, Math.abs(v.position.x), Math.abs(v.position.y), Math.abs(v.position.z));
        }
    }
    // Two float32 steps of the largest coordinate, and some.
    const band = 64 * FLOAT32_UNIT_ROUNDOFF * magnitude;
    const cell = (x: number): number => Math.floor(x / band);
    const grid = new Map<string, Vector3[]>();
    for (const o of operands) {
        for (const v of o.mesh.vertices.values()) {
            const p = v.position;
            const key = `${cell(p.x)}|${cell(p.y)}|${cell(p.z)}`;
            const list = grid.get(key);
            if (list) list.push(p); else grid.set(key, [p]);
        }
    }
    const out = new Set<string>();
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        const cx = cell(p.x), cy = cell(p.y), cz = cell(p.z);
        let found = false;
        for (let dx = -1; dx <= 1 && !found; dx++) {
            for (let dy = -1; dy <= 1 && !found; dy++) {
                for (let dz = -1; dz <= 1 && !found; dz++) {
                    for (const q of grid.get(`${cx + dx}|${cy + dy}|${cz + dz}`) ?? []) {
                        if (q.distanceTo(p) <= band) { found = true; break; }
                    }
                }
            }
        }
        if (!found) out.add(v.id);
    }
    return out;
}

interface Entry {
    faceOrigins: ReadonlyMap<string, number>;
    overlay: IntersectionOverlay;
}

const cache = new WeakMap<HalfEdgeMesh, Entry>();

let walks = 0;

/**
 * How many times a composed mesh has been walked. For the tests that hold
 * the memo to its claim (one walk per composed mesh).
 * @internal
 */
export function intersectionOverlayWalkCount(): number {
    return walks;
}

/**
 * The intersection lines the viewport lays over `assembly`, in the
 * composing definition's local frame. Empty (and nothing is read) when
 * nothing was composed. When a void takes part, only the curved seams.
 * @internal
 */
export function intersectionOverlayOf(assembly: IntersectionOverlaySource | null | undefined): IntersectionOverlay {
    if (!assembly) return EMPTY;
    const { mesh, faceOrigins } = assembly;
    if (faceOrigins.size === 0) return EMPTY;
    // A void-bearing assembly is drawn from the composed mesh itself: its
    // straight seams are edges on screen already. Only its curved seams,
    // put on their true curves, are laid over it.
    const curvedOnly = assembly.interiorFaceIds.length > 0;
    const operands = operandsOf.get(mesh);
    if (curvedOnly && (!refiner || !operands)) return EMPTY;

    const cached = cache.get(mesh);
    if (cached && cached.faceOrigins === faceOrigins) return cached.overlay;

    walks++;
    const groups = groupsOf.get(mesh);
    const seams: Array<{ id: string; twinId: string; edge: SeamEdge }> = [];
    for (const he of mesh.halfEdges.values()) {
        const twin = he.twin;
        if (!twin) continue;
        // One half per edge. Either half gives the same segment (its ends
        // swapped), so the id compare is immaterial here.
        if (he.id > twin.id) continue;
        if (!he.face || !twin.face) continue;
        // A seam of a re-fitted face (a partial live re-fit, the exactness work) is an edge of the exact face: an arc, a
        // `surface-intersection` or a ruling, drawn on its curve by the mesh
        // on screen already, and a corner of the model, not of a facet.
        if (isCurvedFaceDescription(he.face) || isCurvedFaceDescription(twin.face)) continue;
        const a = faceOrigins.get(he.face.id);
        const b = faceOrigins.get(twin.face.id);
        // Same origin: an edge of one shell, drawn from its primary mesh.
        // Either side untagged: cannot be classified.
        if (a === undefined || b === undefined || a === b) continue;
        // Two shells of one child's subtree: the child draws that line.
        const ga = groups?.get(a);
        if (ga !== undefined && ga === groups!.get(b)) continue;
        seams.push({
            id: he.id,
            twinId: twin.id,
            edge: {
                start: twin.vertex.position.clone(),
                end: he.vertex.position.clone(),
                startId: twin.vertex.id,
                endId: he.vertex.id,
                originA: a,
                originB: b,
            },
        });
    }

    // Each seam on the line its two surfaces share, where that is known.
    let refined: Array<RefinedSeam | null> = [];
    if (refiner && operands && seams.length > 0) {
        try {
            refined = refiner(operands, seams.map((x) => x.edge));
        } catch {
            // The overlay is a drawing aid: a seam that cannot be refined
            // keeps its chord, it never takes the frame down.
            refined = [];
        }
    }
    const lineOf = (i: number): RefinedSeam | null => {
        const r = refined[i];
        return r && r.points.length >= 2 ? r : null;
    };

    // A vertex in the run of a curve: exactly two seams meet there, both
    // steps of one curve. Anything else is an end or a corner.
    const meets = new Map<string, { count: number; key: string | null; run: boolean }>();
    seams.forEach((seam, i) => {
        const r = lineOf(i);
        const key = r && r.curved ? r.key : null;
        for (const id of [seam.edge.startId, seam.edge.endId]) {
            const m = meets.get(id);
            if (!m) meets.set(id, { count: 1, key, run: key !== null });
            else {
                m.count++;
                m.run = m.run && key !== null && key === m.key;
            }
        }
    });
    const inRun = (id: string): boolean => {
        const m = meets.get(id);
        return !!m && m.run && m.count === 2;
    };

    const segments: IntersectionSegment[] = [];
    const facetVertexIds = new Set<string>();
    const facetEdgeIds = new Set<string>();
    const reached = new Set<string>();
    const owns = (id: string): boolean => {
        if (inRun(id)) return false;
        const first = !reached.has(id);
        reached.add(id);
        return first;
    };
    seams.forEach((seam, i) => {
        const r = lineOf(i);
        const { startId, endId } = seam.edge;
        if (!r || !r.curved) {
            // A straight line, already an edge on screen where the
            // composed mesh itself is drawn.
            if (curvedOnly) return;
            segments.push({
                id: seam.id,
                start: r ? r.points[0] : seam.edge.start,
                end: r ? r.points[r.points.length - 1] : seam.edge.end,
                startId,
                endId,
                ownsStart: owns(startId),
                ownsEnd: owns(endId),
            });
            return;
        }
        // One segment per step along the curve. The points between the
        // seam's two vertices are names of this line only, and ends of
        // nothing.
        facetEdgeIds.add(seam.id).add(seam.twinId);
        facetVertexIds.add(startId).add(endId);
        const last = r.points.length - 1;
        for (let k = 0; k < last; k++) {
            segments.push({
                id: k === 0 ? seam.id : `${seam.id}~${k}`,
                start: r.points[k],
                end: r.points[k + 1],
                startId: k === 0 ? startId : `${seam.id}~${k}`,
                endId: k + 1 === last ? endId : `${seam.id}~${k + 1}`,
                ownsStart: k === 0 && owns(startId),
                ownsEnd: k + 1 === last && owns(endId),
                curve: true,
                project: r.project,
            });
        }
    });

    if (curvedOnly && facetEdgeIds.size > 0) {
        // The corners of a curved wall's facets. A vertex on a seam that
        // kept its chord (two flat faces) stays: that is a corner of the
        // solid.
        const onSeam = new Set<string>();
        for (const seam of seams) onSeam.add(seam.edge.startId).add(seam.edge.endId);
        // A corner of a re-fitted curved face (a partial live re-fit) is
        // the model's, not a facet's.
        const onExact = new Set<string>();
        for (const face of mesh.faces.values()) {
            if (!isCurvedFaceDescription(face)) continue;
            for (const v of mesh.getFaceVertices(face)) onExact.add(v.id);
        }
        for (const id of verticesOfNoOperand(mesh, operands!)) {
            if (!onSeam.has(id) && !onExact.has(id)) facetVertexIds.add(id);
        }
    }

    const overlay: IntersectionOverlay = segments.length > 0
        ? { segments, facetVertexIds, facetEdgeIds }
        : EMPTY;
    cache.set(mesh, { faceOrigins, overlay });
    return overlay;
}
