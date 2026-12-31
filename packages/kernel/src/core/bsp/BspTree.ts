/**
 * ADR-036 Phase 2 — Binary Space Partitioning tree for Boolean operations.
 *
 * A BSP tree is the substrate the Thibault-Naylor 1987 Boolean
 * algorithm consumes. Each internal node carries a splitting plane
 * (anchor + outward normal) and two children — `front` (positive side
 * of the plane) and `back` (negative side). On-plane polygons are
 * stored at the node itself. Leaves have no plane.
 *
 * **Front/back classification: band first, then the exact sign.** A
 * vertex within the chord band of a plane (`booleanChord`, scaled to the
 * operands) is on it; outside the band by more than the floating dot
 * product's rounding, its side is that product's sign. Only between the
 * two, which happens only at coordinates around `1e7` times the band and
 * up, is the side asked of the exact `planeSide` predicate
 * ({@link ../math/ExactPredicates.ts}), for the plane as its anchor and
 * normal doubles give it. So the band, not the exact predicate, is what
 * keeps a vertex that mathematically lies on the plane out of the wrong
 * child (see {@link classifyVertexAgainstPlane}).
 *
 * **Splitter selection.** v1 uses the simplest workable heuristic:
 * pick the first polygon in the input list. The literature surveys a
 * dozen smarter heuristics — minimum-spanning, balance-weighted, etc.
 * — and they each give a constant-factor improvement on average case
 * input. Picking the first polygon is the published Thibault-Naylor
 * default and gives a deterministic build that the test suite can
 * compare against by structural equality. Phase 3+ may revisit if
 * profile data shows the heuristic dominates Boolean cost.
 *
 * **Spanning-polygon split.** When a polygon has vertices on both
 * sides of the splitter, the polygon is split: edges that cross the
 * plane get a new vertex at the crossing, and the polygon is divided
 * into a front fragment and a back fragment. The crossing point is
 * computed in double precision (the resulting vertex is the new
 * polygon's data, and later classifications read its rounded
 * coordinates, within the band of the plane it was cut on). Each fragment is re-triangulated by fan-from-first-
 * vertex; both fragments are convex by construction because they're
 * sub-polygons of a triangle clipped by a plane.
 *
 * **Empty-input handling.** Building from an empty polygon list
 * returns `null` for the root. Classifying a point against `null`
 * has no defined semantics, so the entry point requires `tree: BspNode`
 * (non-null). Callers that may produce empty trees check for `null`
 * before classifying.
 *
 * @see ../math/ExactPredicates.ts
 * @see ADR-036
 */

import { checkWork } from '../WorkLimits';
import type { RailPairValue } from '../math/RailPairSurface';
import type { GridSurfaceValue } from '../math/GridSurface';
import { Vector3 } from '../math/linear';
import { planeSide } from '../math/ExactPredicates';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';
import { booleanChord, booleanZeroCross } from './BooleanScale';
import { DegenerateBspPlane } from '../half-edge/DegeneracyErrors';
import { hypot3 } from '../math/hypot';

/**
 * Source-face back-pointer carried on each {@link BspPolygon}. Used in
 * Phase 6 (face re-tagging) to recover the parametric face descriptor
 * after the Boolean operation completes.
 * @internal
 */
export interface SourceFaceTag {
    /** Stable identifier for the input mesh ('A' or 'B' in the binary
     * Boolean convention). Pass-through; the BSP does not interpret it. */
    meshId: string;
    /** Stable identifier for the source face within its mesh. */
    faceId: string;
    /** Face kind, captured at tessellation time so re-tagging in Phase 6
     * can decide whether adjacent re-merged triangles came from the same
     * parametric surface. */
    sourceKind:
        | 'planar'
        | 'ruled'
        | 'ruled-chain'
        | 'developable-bezier'
        | 'tangent-developable'
        | 'rational-bezier-bicubic-patch'
        | 'nurbs-surface-bicubic'
        | 'host-patch'
        | 'trimmed-rail'
        | 'trimmed-patch';
    /** The face went through a CURVED tessellator: its fragments are
     * facets of a curved surface, not pieces of one plane. Absent means
     * planar (a `ruled` flat quad is planar). */
    curved?: boolean;
    /** ADR-026 §G — the source's rail-pair surface, by value, when the
     * face is a curved `ruled` / `developable-bezier` strip (or a
     * `trimmed-rail` region of one) whose rails could be captured. The
     * re-fit (`TrimmedRailRefit.ts`) puts the trimmed result back on it.
     * Absent: the face keeps today's faceted output. */
    rails?: RailPairValue;
    /** ADR-026 §G slice 3 — set on a `host-patch` at offset 0 (a decal or
     * a window pane lying on its wall): the tag of the wall whose surface
     * the patch is a piece of. Only the curved re-fit reads it (it groups
     * a patch's fragments with its wall's); every other consumer sees the
     * patch's own lineage. */
    host?: SourceFaceTag;
    /** ADR-108 K4 — a grid-kind source's surface, by value (the grid
     * descriptor itself, or a `trimmed-patch` face's `patch`). The re-fit
     * puts the trimmed result back on it as a `trimmed-patch` face. */
    patch?: GridSurfaceValue;
}

/**
 * A planar polygon carried as BSP leaf content. In Phase 2 these are
 * always triangles (the tessellation gateway emits triangles), but the
 * data structure does not enforce triangle-ness — a future slice that
 * accepts pre-triangulated quads would not need a structural change.
 *
 * `vertices` form a CCW outer loop in world space. `normal` is the
 * outward face normal computed from the vertex winding.
 * @internal
 */
export interface BspPolygon {
    /** Vertex positions in CCW winding (when viewed from `normal`'s
     * positive side). For triangles, length === 3. */
    vertices: readonly Vector3[];
    /** Outward face normal — `(v1 − v0) × (v2 − v0)` normalized. Stored
     * rather than recomputed because the BSP build sees the same polygon
     * many times.
     *
     * **This is the polygon's OWN plane normal, not its source face's.**
     * {@link buildBspTree} uses `splitter.normal` with `vertices[0]` as
     * the splitting plane, so a normal that does not belong to the
     * polygon partitions space with a plane the polygon is not in — the
     * classification is then unsound. On a curved source face (a
     * cylinder band, a twisted patch) the surface normal varies across
     * the face, so the tessellation gateway derives this per triangle
     * rather than sharing one face-level reference; only genuinely
     * planar faces share a single normal across their triangles. */
    normal: Vector3;
    /** Optional back-pointer to the source face for Phase 6 re-tagging.
     * `undefined` for polygons that did not come from a kernel face
     * (e.g. synthesized fragments produced inside the BSP build itself
     * inherit the parent polygon's `sourceFace`, but the field can also
     * be absent for caller-supplied test polygons). */
    sourceFace?: SourceFaceTag;
}

/**
 * BSP tree node. The {@link buildBspTree} entry point produces a
 * recursive `BspNode` tree; leaves (and internal nodes' empty children)
 * are represented by absent (`null`) pointers, not separate "leaf"
 * variants.
 * @internal
 */
export interface BspNode {
    /**
     * Splitting plane — `anchor` is any point on the plane (typically
     * the first vertex of the splitter polygon) and `normal` is the
     * plane's outward normal (the polygon's own normal). `null` for
     * the empty / pass-through case (only ever observed if the build
     * was somehow handed a node with no polygons; not produced by
     * `buildBspTree` for non-empty input). */
    plane: { anchor: Vector3; normal: Vector3 } | null;
    /** Polygons whose every vertex is coplanar with `plane`. Includes
     * the splitter polygon itself plus any co-planar polygons found
     * later during the partition. */
    polygons: BspPolygon[];
    /** {@link anyPolygonContainsPoint} on `polygons`, read without them as objects (a lazy node's packed bin). */
    onPlaneContains?(point: Vector3): boolean;
    /** Subtree of polygons that lie strictly in front of `plane`. */
    front: BspNode | null;
    /** Subtree of polygons that lie strictly behind `plane`. */
    back: BspNode | null;
}

/**
 * Per-vertex classification against a plane. Mirrors the categories
 * the Thibault-Naylor algorithm distinguishes.
 *
 * Exported so {@link ./Classify.ts} (Phase 3) can share the same
 * classification primitive used by the Phase 2 builder — the
 * band-then-exact-sign convention is the round-trip invariant that
 * ties Phase 2 BSP construction to Phase 3 polygon classification.
 * @internal
 */
export type VertexSide = 'front' | 'back' | 'on';

/** Per-polygon classification — the union over all its vertices'
 * classifications. Exported for use by Phase 3 classifiers that
 * @internal
 * aggregate per-vertex sides into a polygon-level decision. */
export type PolygonSide = 'front' | 'back' | 'on' | 'spanning';

/**
 * Build a BSP tree from a list of triangulated polygons.
 *
 * Algorithm (Thibault-Naylor 1987, §2):
 *
 *   1. Empty input → return `null`.
 *   2. Pick the first polygon as the splitter. Its plane (anchor =
 *      polygon vertex 0, normal = polygon's `normal`) becomes the
 *      node's splitting plane.
 *   3. Classify every other polygon against the plane ({@link classifyVertexAgainstPlane}):
 *      - all vertices coplanar → "on-plane"; goes into `polygons`.
 *      - all vertices on the front side (possibly with some `on`) →
 *        "strictly front"; goes into the front child's input.
 *      - all vertices on the back side (possibly with some `on`) →
 *        "strictly back"; goes into the back child's input.
 *      - vertices on both sides → "spanning"; split the polygon at the
 *        plane (one new vertex per crossing edge) and route the
 *        sub-fragments to the appropriate child.
 *   4. Recurse on the front and back inputs.
 *
 * The returned root represents the same polyhedron the input polygons
 * defined: every leaf is "deep in" one of the half-spaces, the
 * internal-node planes are the union of face planes.
 *
 * @param polygons The triangulated input polygons. Caller is responsible
 *        for ensuring `normal` is consistent with `vertices` winding.
 * @returns Root of the BSP tree, or `null` for empty input.
 * @internal
 */
export function buildBspTree(polygons: readonly BspPolygon[]): BspNode | null {
    if (polygons.length === 0) return null;
    // Built with an explicit work list, not by recursion: the tree of a
    // convex soup is a chain as deep as the soup is long (every polygon
    // is behind every other), and a few thousand triangles of a curved
    // operand overflowed the call stack. Each node is the same as the
    // recursive build's; only the order the nodes are filled in differs.
    const root = partitionNode(toRunList(polygons));
    const work: Array<{ node: BspNode; front: RunList; back: RunList }> = [root];
    while (work.length > 0) {
        checkWork();
        const { node, front, back } = work.pop()!;
        if (front.polys.length > 0) {
            const child = partitionNode(front);
            node.front = child.node;
            work.push(child);
        }
        if (back.polys.length > 0) {
            const child = partitionNode(back);
            node.back = child.node;
            work.push(child);
        }
    }
    return root.node;
}

/**
 * A polygon list with the bounding boxes of some of its runs: `polys[start
 * … end)` lies in `box` (min x, y, z, then max x, y, z). A node whose
 * plane a run's box is wholly on one side of, well clear of the on-plane
 * band, bins the run without reading its vertices: each of them would
 * have been read to that side (see {@link partitionNode}). Runs are
 * disjoint and in order; a polygon need not be in one.
 * @internal
 */
export interface RunList {
    polys: BspPolygon[];
    runs: Array<{ start: number; end: number; box: Float64Array }>;
}

/** Polygons per run: long enough to skip, short enough to stay tight. */
const RUN_LENGTH = 16;

/**
 * Grows `box` to hold `poly`'s vertices; a `NaN` coordinate makes it `NaN` (never skipped).
 * @internal
 */
export function growBox(box: Float64Array, poly: BspPolygon): void {
    for (const v of poly.vertices) {
        if (Number.isNaN(v.x) || Number.isNaN(v.y) || Number.isNaN(v.z)) box[0] = NaN;
        if (v.x < box[0]) box[0] = v.x;
        if (v.y < box[1]) box[1] = v.y;
        if (v.z < box[2]) box[2] = v.z;
        if (v.x > box[3]) box[3] = v.x;
        if (v.y > box[4]) box[4] = v.y;
        if (v.z > box[5]) box[5] = v.z;
    }
}

/**
 * A box that holds nothing yet.
 * @internal
 */
export function emptyBox(): Float64Array {
    return Float64Array.of(Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity);
}

/**
 * Builds a node's child list: polygons appended one by one are boxed in
 * runs of {@link RUN_LENGTH}, and a run of the parent binned whole keeps
 * its box.
 */
class RunListBuilder {
    readonly list: RunList = { polys: [], runs: [] };
    private openStart = 0;
    private openBox = emptyBox();
    /** `polys[… boxed)` are in a run or in `openBox`. */
    private boxed = 0;

    /** Closes the run being boxed, if it has polygons. */
    private close(): void {
        const end = this.list.polys.length;
        if (end > this.openStart) {
            this.list.runs.push({ start: this.openStart, end, box: this.openBox });
            this.openBox = emptyBox();
        }
        this.openStart = end;
    }

    /** Boxes the polygons appended to `list.polys` since the last call. */
    took(): void {
        const polys = this.list.polys;
        for (let i = this.boxed; i < polys.length; i++) {
            growBox(this.openBox, polys[i]);
            if (i + 1 - this.openStart === RUN_LENGTH) {
                this.list.runs.push({ start: this.openStart, end: i + 1, box: this.openBox });
                this.openStart = i + 1;
                this.openBox = emptyBox();
            }
        }
        this.boxed = polys.length;
    }

    /** Appends a whole run of the parent, keeping its box. */
    takeRun(polys: readonly BspPolygon[], start: number, end: number, box: Float64Array): void {
        this.took();
        this.close();
        const at = this.list.polys.length;
        for (let i = start; i < end; i++) this.list.polys.push(polys[i]);
        this.list.runs.push({ start: at, end: at + (end - start), box });
        this.openStart = this.boxed = this.list.polys.length;
    }

    finish(): RunList {
        this.took();
        this.close();
        return this.list;
    }
}

/**
 * `polygons` as a {@link RunList}, boxed in runs.
 * @internal
 */
export function toRunList(polygons: readonly BspPolygon[]): RunList {
    const builder = new RunListBuilder();
    for (const poly of polygons) builder.list.polys.push(poly);
    return builder.finish();
}

/**
 * One node of {@link buildBspTree}: the first polygon is the splitter —
 * deterministic and matches the published reference algorithm (see the
 * file-level docstring on heuristic selection); the rest are classified
 * against its plane into the node and the inputs of its two children.
 * The child `drop` names (`FRONT` or `BACK`; 0 for neither) is left
 * empty: its tree's readers never reach it (`LazyBspTree.ts`).
 * @internal
 */
export function partitionNode(input: RunList, drop = 0): { node: BspNode; front: RunList; back: RunList } {
    const polygons = input.polys;
    const splitter = polygons[0];
    const anchor = splitter.vertices[0];
    const normal = splitter.normal;

    // The splitter is on its own plane by construction; start the
    // on-plane bin with it and then classify the rest.
    const onPlane: BspPolygon[] = [splitter];
    const frontBuilder = new RunListBuilder();
    const backBuilder = new RunListBuilder();
    const front = frontBuilder.list.polys;
    const back = backBuilder.list.polys;

    // The side of a vertex, as `classifyVertexAgainstPlane` decides it,
    // with its floating-point test read here: the normal's length is the
    // node's, not each vertex's (`Math.hypot` per vertex was most of the
    // build — a convex operand's chain-shaped tree classifies n² of
    // them), and a polygon on one side is binned without a list of its
    // vertices' sides. The exact predicate is asked exactly where it was,
    // and a spanning polygon is split as `classifyPolygon` splits it.
    const ax = anchor.x, ay = anchor.y, az = anchor.z;
    const nx = normal.x, ny = normal.y, nz = normal.z;
    const nLen = hypot3(nx, ny, nz);
    const sideBits = (p: Vector3): number => {
        if (nLen > 0) {
            const dx = p.x - ax;
            const dy = p.y - ay;
            const dz = p.z - az;
            const dist = (dx * nx + dy * ny + dz * nz) / nLen;
            if (Math.abs(dist) <= planeDistanceTolerance()) return 0;
            if (Math.abs(dist) > DOT_ROUNDING_REL * (Math.abs(dx) + Math.abs(dy) + Math.abs(dz))) return dist > 0 ? FRONT : BACK;
        }
        const side = classifyVertexAgainstPlane(p, anchor, normal);
        return side === 'front' ? FRONT : side === 'back' ? BACK : 0;
    };
    // The side `drop` names is not kept: what would go there goes to a
    // sink emptied after each polygon.
    const sink: BspPolygon[] = [];
    const frontBin = drop === FRONT ? sink : front;
    const backBin = drop === BACK ? sink : back;
    const classifyOne = (poly: BspPolygon): void => {
        const verts = poly.vertices;
        let bits = 0;
        for (let k = 0; k < verts.length; k++) bits |= sideBits(verts[k]);
        if (bits === 0) onPlane.push(poly);
        else if (bits === FRONT) frontBin.push(poly);
        else if (bits === BACK) backBin.push(poly);
        else classifyPolygon(poly, anchor, normal, onPlane, frontBin, backBin);
        sink.length = 0;
    };

    // A run's box wholly on one side of the plane ({@link boxSideOfPlane})
    // is binned whole: every vertex in it would be read to that side.
    const runSide = (box: Float64Array): number => boxSideOfPlane(box, anchor, normal);

    const runs = input.runs;
    let next = 0;
    for (let i = 1; i < polygons.length;) {
        while (next < runs.length && runs[next].end <= i) next++;
        const run = next < runs.length && runs[next].start === i ? runs[next] : null;
        const side = run ? runSide(run.box) : -1;
        if (run && side === drop) {
            i = run.end;
            continue;
        }
        if (run && side === BACK) {
            backBuilder.takeRun(polygons, run.start, run.end, run.box);
            i = run.end;
            continue;
        }
        if (run && side === FRONT) {
            frontBuilder.takeRun(polygons, run.start, run.end, run.box);
            i = run.end;
            continue;
        }
        const end = run ? run.end : i + 1;
        for (; i < end; i++) classifyOne(polygons[i]);
        frontBuilder.took();
        backBuilder.took();
    }

    return {
        node: { plane: { anchor, normal }, polygons: onPlane, front: null, back: null },
        front: frontBuilder.finish(),
        back: backBuilder.finish(),
    };
}

/**
 * A side of a plane, as {@link partitionNode} and {@link boxSideOfPlane} name it.
 * @internal
 */
export const FRONT = 1, BACK = 2;

/**
 * The side of the plane through `anchor` with normal `normal` that the
 * whole of `box` (min x, y, z, then max x, y, z) is on by twice the
 * on-plane band, or -1. Every point in a box with a side is read to that
 * side by {@link classifyVertexAgainstPlane}: its distance is within the
 * band of the box's bound (the rounding of the three sums is under
 * `RUN_ROUNDING · (extent + magnitude)`, and the guard keeps that under
 * the band), and so is its rounding test (`extent` bounds the offset's
 * L1 norm). A box the guard does not admit (or a `NaN` in it) has no side.
 * @internal
 */
export function boxSideOfPlane(box: Float64Array, anchor: Vector3, normal: Vector3): number {
    const nLen = hypot3(normal.x, normal.y, normal.z);
    if (!(nLen > 0)) return -1;
    const band = planeDistanceTolerance();
    const ax = anchor.x, ay = anchor.y, az = anchor.z;
    const ux = normal.x / nLen, uy = normal.y / nLen, uz = normal.z / nLen;
    const cx = (box[0] + box[3]) / 2 - ax, hx = (box[3] - box[0]) / 2;
    const cy = (box[1] + box[4]) / 2 - ay, hy = (box[4] - box[1]) / 2;
    const cz = (box[2] + box[5]) / 2 - az, hz = (box[5] - box[2]) / 2;
    const extent = Math.abs(cx) + Math.abs(cy) + Math.abs(cz) + hx + hy + hz;
    // The center's rounding scales with the coordinates themselves.
    const magnitude = Math.max(Math.abs(box[0]), Math.abs(box[1]), Math.abs(box[2]),
        Math.abs(box[3]), Math.abs(box[4]), Math.abs(box[5]), Math.abs(ax), Math.abs(ay), Math.abs(az));
    if (!(RUN_ROUNDING * (extent + magnitude) < band)) return -1;
    const dc = cx * ux + cy * uy + cz * uz;
    const r = hx * Math.abs(ux) + hy * Math.abs(uy) + hz * Math.abs(uz);
    if (dc + r < -2 * band) return BACK;
    if (dc - r > 2 * band) return FRONT;
    return -1;
}

/**
 * Tolerance for treating a vertex as on the splitter plane.
 *
 * Reuses the `booleanTessellationChord` bucket from ADR-041 — this
 * is the same magnitude scale at which the gateway introduces chord
 * error, so collapse-to-plane has to admit anything that could have
 * landed on the plane within that error budget. A vertex within it is
 * on the plane whatever its exact side. */
const planeDistanceTolerance = booleanChord;

/** Bound on the rounding of a unit-normal dot product, relative to the
 * offset's L1 norm (a few ulps; generous). */
const DOT_ROUNDING_REL = 64 * FLOAT64_EPSILON;

/** Bound on the rounding of a run box's plane distance, relative to its
 * extent (generous: the sums are a few ulps). */
const RUN_ROUNDING = 1024 * FLOAT64_EPSILON;

/**
 * Classify a single vertex `p` against the plane through `anchor` with
 * outward normal `normal`.
 *
 * **Band first, then the exact sign.** Within the chord band
 * ({@link planeDistanceTolerance}, scaled by `BooleanScale`) the vertex
 * is on the plane, whatever its exact side. Outside the band by more
 * than the floating dot product's rounding, the side is that product's
 * sign, which no exact computation could change. Only between the two
 * (a band narrower than the dot product's rounding: coordinates around
 * `1e7` times the band and up) is the side asked of {@link planeSide},
 * the exact sign of `(p − anchor) · normal` for the plane exactly as
 * its doubles give it.
 *
 * Until 2026-11-24 that last case called `orient3d`
 * on `anchor`, `anchor + b`, `anchor + c` for a basis `(b, c)` of the
 * plane; the two sums are rounded at those coordinates, so the exact
 * predicate answered for a tilted plane and was wrong about half the
 * times it was reached.
 *
 * **Convention (round-trip invariant for Phase 2 ↔ Phase 3).** Phase 3's
 * classifier (`./Classify.ts`, `./PlaneEdgeIntersect.ts`) inherits the
 * band through this same entry point, so a vertex placed on the
 * splitting plane during Phase 2 construction is on-plane in Phase 3.
 *
 * @returns `'on'` if `p` is on the plane (within chord tolerance);
 *          `'front'` if on the positive-normal side; `'back'` if on
 *          the negative-normal side.
 * @internal
 */
export function classifyVertexAgainstPlane(
    p: Vector3,
    anchor: Vector3,
    normal: Vector3,
): VertexSide {
    const dx = p.x - anchor.x;
    const dy = p.y - anchor.y;
    const dz = p.z - anchor.z;
    const nLen = hypot3(normal.x, normal.y, normal.z);
    if (!(nLen > 0)) throw new DegenerateBspPlane('classifyVertexAgainstPlane'); // read all 'on'
    const planeDist = (dx * normal.x + dy * normal.y + dz * normal.z) / nLen;
    if (Math.abs(planeDist) <= planeDistanceTolerance()) return 'on';
    if (Math.abs(planeDist) > DOT_ROUNDING_REL * (Math.abs(dx) + Math.abs(dy) + Math.abs(dz))) return planeDist > 0 ? 'front' : 'back';
    const side = planeSide(p, anchor, normal);
    return side > 0 ? 'front' : side < 0 ? 'back' : 'on';
}

/**
 * Classify a polygon against a plane and route its triangles into the
 * appropriate bins. May split spanning polygons.
 *
 * The split path:
 *   1. Walk vertices in winding order. At each `i → (i+1)` edge whose
 *      endpoints are on opposite sides, compute the intersection
 *      with the plane (one new vertex per crossing edge).
 *   2. Collect the resulting front and back sub-polygons (one of each;
 *      both are convex because the source was a triangle).
 *   3. If a sub-polygon has > 3 vertices, fan-triangulate from its
 *      first vertex.
 *   4. Push each triangle into `frontBin` / `backBin` as appropriate.
 *
 * On-plane polygons are pushed verbatim into `onBin`.
 *
 * @param poly The polygon to classify.
 * @param anchor Plane anchor.
 * @param normal Plane outward normal.
 * @param onBin Output bin for on-plane polygons.
 * @param frontBin Output bin for front polygons.
 * @param backBin Output bin for back polygons.
 * @internal
 */
export function classifyPolygon(
    poly: BspPolygon,
    anchor: Vector3,
    normal: Vector3,
    onBin: BspPolygon[],
    frontBin: BspPolygon[],
    backBin: BspPolygon[],
): void {
    const sides: VertexSide[] = poly.vertices.map((v) =>
        classifyVertexAgainstPlane(v, anchor, normal),
    );

    const polyClass = aggregateSides(sides);

    if (polyClass === 'on') {
        // Every vertex is on-plane. The polygon's own normal may agree
        // or disagree with the splitter's; the BSP doesn't care for
        // tree-construction purposes (Phase 4 recombination will). We
        // just store it on the on-plane bin.
        onBin.push(poly);
        return;
    }

    if (polyClass === 'front') {
        frontBin.push(poly);
        return;
    }

    if (polyClass === 'back') {
        backBin.push(poly);
        return;
    }

    // Spanning: split.
    splitSpanningPolygon(poly, sides, anchor, normal, frontBin, backBin);
}

/**
 * Aggregate per-vertex classifications into a single polygon-level
 * class. Pure switch on the multiset of vertex sides — encapsulated
 * here for clarity at the call site.
 *
 * Exported so Phase 3 (`./Classify.ts`) can reuse the same aggregation
 * rule used by the Phase 2 builder. A polygon spans iff its vertex
 * sides include both `'front'` and `'back'`; pure `'on'` requires
 * every vertex on-plane.
 * @internal
 */
export function aggregateSides(sides: readonly VertexSide[]): PolygonSide {
    let hasFront = false;
    let hasBack = false;
    for (const s of sides) {
        if (s === 'front') hasFront = true;
        else if (s === 'back') hasBack = true;
    }
    if (hasFront && hasBack) return 'spanning';
    if (hasFront) return 'front';
    if (hasBack) return 'back';
    return 'on';
}

/**
 * Split a spanning polygon at the splitter plane and route the
 * resulting sub-fragments into the front / back bins.
 *
 * The algorithm walks edges in winding order. For each edge `i → j`:
 *   - both endpoints on the same side or one on-plane: the edge
 *     contributes its `i`-th vertex to the corresponding sub-polygon.
 *   - endpoints on opposite sides: the edge crosses the plane; compute
 *     the crossing point and push it onto BOTH sub-polygons (it lives
 *     on the new shared boundary).
 *
 * Each side's piece is kept as one convex polygon ({@link pushConvexPiece}),
 * with the parent's source-face metadata.
 */
function splitSpanningPolygon(
    poly: BspPolygon,
    sides: readonly VertexSide[],
    anchor: Vector3,
    normal: Vector3,
    frontBin: BspPolygon[],
    backBin: BspPolygon[],
): void {
    const frontVerts: Vector3[] = [];
    const backVerts: Vector3[] = [];
    const n = poly.vertices.length;
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const vi = poly.vertices[i];
        const vj = poly.vertices[j];
        const si = sides[i];
        const sj = sides[j];

        // Add vi to whichever bin(s) match its side.
        if (si !== 'back') frontVerts.push(vi);
        if (si !== 'front') backVerts.push(vi);

        // If the edge `vi → vj` crosses the plane, add the crossing
        // point to BOTH bins (it's on the shared boundary).
        if (
            (si === 'front' && sj === 'back') ||
            (si === 'back' && sj === 'front')
        ) {
            const intersection = planeEdgeIntersection(vi, vj, anchor, normal);
            frontVerts.push(intersection);
            backVerts.push(intersection);
        }
    }

    pushConvexPiece(frontVerts, poly, frontBin);
    pushConvexPiece(backVerts, poly, backBin);
}

/**
 * Compute the intersection of the edge from `v0` to `v1` with the
 * plane through `anchor` perpendicular to `normal`.
 *
 * Uses the parametric form `p(t) = v0 + t · (v1 − v0)`. The crossing
 * `t` satisfies `(p(t) − anchor) · normal = 0`, i.e.
 *
 *     t = ((anchor − v0) · normal) / ((v1 − v0) · normal).
 *
 * The denominator is non-zero whenever the edge actually crosses
 * (which is what `splitSpanningPolygon` already verified before
 * calling this); a near-zero denominator is treated as no crossing
 * and the function returns a copy of `v0` (which is harmless because
 * a degenerate-near-parallel edge has both endpoints classified `on`,
 * so the polygon won't reach this branch).
 *
 * Exported so Phase 3 (`./Classify.ts`, `./PlaneEdgeIntersect.ts`)
 * uses the same parametric-linear intersection used by the Phase 2
 * builder — the intersection point's exact-arithmetic snap to the
 * plane is left to the next-level descent (the on-plane
 * classification at the next BSP node picks up sub-tolerance drift
 * via the chord-band test).
 * @internal
 */
export function planeEdgeIntersection(
    v0: Vector3,
    v1: Vector3,
    anchor: Vector3,
    normal: Vector3,
): Vector3 {
    const dx = v1.x - v0.x;
    const dy = v1.y - v0.y;
    const dz = v1.z - v0.z;
    const denom = dx * normal.x + dy * normal.y + dz * normal.z;
    if (denom === 0) {
        return new Vector3(v0.x, v0.y, v0.z);
    }
    const t =
        ((anchor.x - v0.x) * normal.x +
            (anchor.y - v0.y) * normal.y +
            (anchor.z - v0.z) * normal.z) /
        denom;
    return new Vector3(v0.x + t * dx, v0.y + t * dy, v0.z + t * dz);
}

/**
 * Push one side's piece of a split polygon into `bin` as one convex
 * polygon (a convex polygon cut by a plane is convex), with the parent's
 * normal and source face, unless every triangle of its fan from
 * `verts[0]` is degenerate (a crossing on an existing vertex).
 *
 * Not its fan: each triangle of a fan is split again further down, and a
 * triangle cut in two is three triangles, so the pieces of one input
 * triangle grew by about half at each level a plane crossed it, where the
 * cells a polygon is cut into grow no faster than the planes' arrangement.
 * On Thingi10K 110905 (364 triangles, corpus box subtract) that was two
 * million fragments at one node and out of memory; as polygons the tree
 * has 364 nodes. A node's plane is its first polygon's, anchored at its
 * first vertex, which is the fan's first vertex too, so the tree's planes
 * are the fan's, and the region in each on-plane bin is the same.
 */
function pushConvexPiece(
    verts: readonly Vector3[],
    parent: BspPolygon,
    bin: BspPolygon[],
): void {
    for (let k = 1; k < verts.length - 1; k++) {
        if (isDegenerateTriangle(verts[0], verts[k], verts[k + 1])) continue;
        bin.push({ vertices: verts.slice(), normal: parent.normal, sourceFace: parent.sourceFace });
        return;
    }
}

/**
 * Zero-area / collinear triangle check used to suppress degenerate
 * fragments produced by spanning splits. Tests the area squared
 * against the kernel's generic zero-vector tolerance, squared.
 */
function isDegenerateTriangle(a: Vector3, b: Vector3, c: Vector3): boolean {
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const ez = b.z - a.z;
    const fx = c.x - a.x;
    const fy = c.y - a.y;
    const fz = c.z - a.z;
    const cx = ey * fz - ez * fy;
    const cy = ez * fx - ex * fz;
    const cz = ex * fy - ey * fx;
    const areaSq = cx * cx + cy * cy + cz * cz;
    // 2*area = |cross|. A genuinely zero-area triangle has |cross| under
    // the kernel's zero-vector tolerance, scaled as an area to the
    // operands (`booleanZeroCross`). The chord-tolerance band already
    // protects against legitimate-but-small triangles.
    const floor = booleanZeroCross();
    return areaSq < floor * floor;
}

/**
 * Classify a point against a BSP tree.
 *
 * Algorithm: at each internal node, test the point against the
 * splitting plane by {@link classifyVertexAgainstPlane} (same path as the build-time
 * classification, for consistency). If the point lands on the plane,
 * we have to check the on-plane polygons to distinguish "on the
 * boundary" from "passing through": for the tree's polyhedron
 * interpretation, a point coplanar with a face is `'on'` iff it
 * is inside any of the on-plane polygons.
 *
 * Otherwise we descend into the appropriate child. When the chosen
 * child is `null`, we've reached a leaf:
 *   - Front-leaf reached by a positive-side descent → `'out'`
 *   - Back-leaf reached by a negative-side descent → `'in'`
 *
 * This matches the BSP convention that "front" is the outward side of
 * the polyhedron and "back" is the inward side. The convention is set
 * up at build time by the polygon-normal direction passed in via
 * `BspPolygon.normal`.
 *
 * @param point Query point.
 * @param tree Non-null root of the BSP tree.
 * @returns `'in'` if `point` is strictly inside, `'out'` if strictly
 *          outside, `'on'` if on a boundary face within tolerance.
 * @internal
 */
export function classifyPointAgainstBspTree(
    point: Vector3,
    tree: BspNode,
): 'in' | 'out' | 'on' {
    let node: BspNode = tree;
    // Loop invariant: `node` is a non-null BSP node we have not yet
    // classified against. We loop until we either find an on-plane hit
    // (return `'on'`) or fall off the tree into a `null` child — the
    // last descent direction determines `'in'` vs `'out'`.
    while (true) {
        const plane = node.plane;
        if (plane === null) {
            // Defensive: a plane-less internal node should not be
            // produced by `buildBspTree`, but if a caller constructs
            // one by hand we treat it as a pass-through to whichever
            // child exists. If both are absent, this node is a leaf
            // representing exterior space.
            const next = node.front ?? node.back;
            if (next === null) return 'out';
            node = next;
            continue;
        }
        const side = classifyVertexAgainstPlane(point, plane.anchor, plane.normal);
        if (side === 'on') {
            // The point is coplanar with this node's splitter. For a
            // polyhedral solid, "on the boundary" iff the point falls
            // inside one of the on-plane polygons. If it does, return
            // `'on'`; otherwise descend into the front child because a
            // point on a face's plane but outside the face polygon is
            // exterior unless another partition catches it.
            if (node.onPlaneContains ? node.onPlaneContains(point) : anyPolygonContainsPoint(node.polygons, point)) return 'on';
            const next = node.front;
            if (next === null) return 'out';
            node = next;
            continue;
        }
        const next = side === 'front' ? node.front : node.back;
        if (next === null) {
            return side === 'front' ? 'out' : 'in';
        }
        node = next;
    }
}

/**
 * Test whether `point` is inside any of the supplied co-planar
 * polygons. Used by {@link classifyPointAgainstBspTree} to detect the
 * `'on'` case for a point coplanar with a node's splitter.
 *
 * Each polygon is tested via 2D barycentric containment after
 * projecting both the polygon and the point onto a dominant-axis
 * 2D plane (drop the coordinate whose normal component is largest).
 * The test uses {@link orient2d}-equivalent sign tests via barycentric
 * sub-triangles for triangles; for >3-vertex polygons we walk the
 * boundary and test "all sub-triangles in fan agree."
 * @internal
 */
export function anyPolygonContainsPoint(
    polygons: readonly BspPolygon[],
    point: Vector3,
): boolean {
    for (const poly of polygons) {
        if (polygonContains2DProjection(poly, point)) return true;
    }
    return false;
}

/**
 * Dominant-axis 2D containment test for a single polygon. The polygon
 * is assumed planar (which holds for any polygon in `node.polygons`
 * — they all share the splitting plane), so projection onto the plane
 * least-degenerate to the normal is lossless.
 *
 * For a triangle `(a, b, c)`, the point `p` is inside iff the
 * barycentric weights computed from cross products all have the same
 * sign as the triangle's overall winding. For >3-vertex polygons,
 * fan-triangulate from vertex 0 and test if any sub-triangle contains
 * the point.
 *
 * @returns true if `point` lies inside (or on the boundary of) the
 *          polygon's 2D projection.
 */
function polygonContains2DProjection(
    poly: BspPolygon,
    point: Vector3,
): boolean {
    const ax = Math.abs(poly.normal.x);
    const ay = Math.abs(poly.normal.y);
    const az = Math.abs(poly.normal.z);
    // Drop the coordinate that the normal points most strongly along.
    // This keeps the projected polygon non-degenerate (preserves area).
    let project: (v: Vector3) => { x: number; y: number };
    if (ax >= ay && ax >= az) {
        project = (v) => ({ x: v.y, y: v.z });
    } else if (ay >= ax && ay >= az) {
        project = (v) => ({ x: v.x, y: v.z });
    } else {
        project = (v) => ({ x: v.x, y: v.y });
    }

    const projected = poly.vertices.map(project);
    const p = project(point);

    // Fan-triangulate from `projected[0]` and test containment in each
    // sub-triangle.
    for (let k = 1; k < projected.length - 1; k++) {
        if (pointInTriangle2D(p, projected[0], projected[k], projected[k + 1])) {
            return true;
        }
    }
    return false;
}

/**
 * Point-in-triangle test in 2D via sign-consistent barycentric cross
 * products. Returns true if all three sub-cross-products have the same
 * sign (or zero — boundary inclusive).
 */
function pointInTriangle2D(
    p: { x: number; y: number },
    a: { x: number; y: number },
    b: { x: number; y: number },
    c: { x: number; y: number },
): boolean {
    return pointInTriangle2DXY(p.x, p.y, a.x, a.y, b.x, b.y, c.x, c.y);
}

/**
 * {@link pointInTriangle2D} on bare coordinates.
 * @internal
 */
export function pointInTriangle2DXY(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
    const s1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    const s2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
    const s3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
    const hasNeg = s1 < 0 || s2 < 0 || s3 < 0;
    const hasPos = s1 > 0 || s2 > 0 || s3 > 0;
    return !(hasNeg && hasPos);
}
