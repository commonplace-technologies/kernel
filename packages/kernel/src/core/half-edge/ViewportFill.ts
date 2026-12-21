/**
 * The viewport's tessellation of a half-edge mesh: the triangles every
 * face is filled with, the polyline every edge is inked along, the
 * smoothed normals across seam edges, and the selection highlights'
 * shapes. Lifted verbatim out of the host's renderer (which consumed
 * these readings straight off the mesh) so that the tessellation
 * contract (`KernelTessellation.ts`) can emit them per face and per edge,
 * and the renderer reads only the contract.
 *
 * Kernel-internal: callers outside the kernel read
 * `KernelTessellation.ts`, which hands out plain typed arrays and ids.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform, tessellateHalfEdge } from './EdgeTessellation';
import { MIN_RULED_RAIL_SAMPLES, straightRailsFlat } from './StraightRails';
import { edgeDrawPolyline, freeformEdgePolyline } from './CurvedEdgeGeometry';
import { hasRails } from './FaceSurface';
import { flatFill, orientFillToLoops, surfaceStrip } from './FaceTessellator';
import { hostPatchImplOrNull, type HostPatchViewportFill } from './HostPatchCore';
import { collectVertexFans, edgeOf, halfEdgesOfEdge, isRingCorruption } from './RadialRingCore';
import { ruledFaceGaussianCurvature } from '../analysis/GaussianCurvature';
import { OWN_SIZE_DEVIATION, type ChordDeviation } from './RenderDeviation';

/**
 * Per-face metadata captured during tessellation so the
 * color buffer can be rebuilt without redoing earcut / strip
 * tessellation on color-only changes (front face color /
 * interior face visual bias / definitionId).
 *
 * The tessellation memo populates this array in the same order
 * `mesh.faces.values()` yields, and the color helper walks it to
 * produce the color buffer aligned with the position / normal
 * buffers the same memo emitted.
 *
 * - `face` — the source face. Needed to resolve face-debug, curvature,
 *   and authored colors at color-recompute time.
 * - `triangleVertexCount` — how many vertex slots this face contributed
 *   to the face position buffer. The helper pushes that many copies of
 *   the resolved color for "flat per-face" faces.
 * - `rulingKFull` / `rulingNumQuads` — present only when the face is a
 *   ruled strip rendered in curvature mode. The helper uses them to
 *   re-emit the per-vertex curvature ramp without re-running
 *   `ruledFaceGaussianCurvature`. When face-debug mode is active, the
 *   helper ignores these and emits a flat debug color instead.
 */
/** @internal */
export type FaceColorContext = {
    face: Face;
    triangleVertexCount: number;
    rulingKFull?: number[];
    rulingNumQuads?: number;
    /** Cells per column of a strip cut into rows (a face that twists);
     * absent for the one-row strip. */
    rulingRows?: number;
};

/**
 * Flat `[x, y, z, …]` positions of every **plotted point mark** in
 * `mesh` — the vertices carrying `isPoint` (the point tool's entity).
 *
 * A cross needs BOTH conditions, and each rules out a different thing.
 *
 * `isPoint` rules out residue: `deleteEntities` leaves an erased edge's
 * endpoints in the mesh, so drawing every isolated vertex would sprout a
 * cross at both ends of every line the user erases — marks they never
 * plotted.
 *
 * Being FREE rules out absorbed marks: a plotted point that later
 * acquires edges (a line drawn to it, or an edge split through it) has
 * become part of the geometry, and the corner drawn there is now the
 * mark. The flag is kept rather than cleared — it still records that the
 * user plotted there, and erasing the line restores the cross — so this
 * is a rendering rule, not a mutation (decision, 2026-09-18).
 *
 * Freeness is read off `halfEdge` alone, unlike `MeshValidator`'s
 * `isolatedVertices`, which tests true incidence because it runs inside
 * kernel operations where that pointer can be transiently null. This
 * runs per render-memo rebuild, between commands, where the pointer has
 * settled — so the cheap read is the honest one here.
 *
 * Exported so the render contract is testable without mounting the
 * renderer — the convention this whole module is tested by.
 * @internal
 */
export function collectPointMarkPositions(mesh: HalfEdgeMesh, shown?: (v: Vertex) => boolean): number[] {
    const out: number[] = [];
    for (const v of mesh.vertices.values()) {
        if (!v.isPoint || v.halfEdge !== null) continue;
        if (shown && !shown(v)) continue;
        out.push(v.position.x, v.position.y, v.position.z);
    }
    return out;
}

/**
 * ADR-026 4c-3c, plan 2026-11-24 T5–T8 — the viewport's fill for `mesh`,
 * drawn from the tessellation core.
 *
 * - No face: `{ fill: null, pending: false }`.
 * - Implementation loaded: the core's fill (after `edit`, the faces it
 *   reached drawn again).
 * - Implementation NOT loaded yet (it rides the lazy
 *   `DEVELOPED_ARC_IMPL` chunk): `{ fill: null, pending: true }`. The
 *   load has been started; the mesh draws on the viewport's own path
 *   meanwhile, and the renderer rebuilds once when the load lands.
 * @internal
 */
export function resolveHostPatchViewportFill(
    mesh: HalfEdgeMesh,
    edit?: { written: readonly unknown[]; last: HostPatchViewportFill },
    deviation: ChordDeviation = OWN_SIZE_DEVIATION,
): { fill: HostPatchViewportFill | null; pending: boolean } {
    if (mesh.faces.size === 0) return { fill: null, pending: false };
    const impl = hostPatchImplOrNull();
    if (!impl) return { fill: null, pending: true };
    return { fill: impl.viewportFill(mesh, edit, deviation), pending: false };
}

/**
 * The `<Line segments>` points of the selected-edge highlight (halo and
 * core share them): every half-edge pair with either half in `selection`,
 * along its own curve.
 *
 * Fires only when the edge OR its twin is in the selection set directly.
 * Per the selection grammar, face selection and edge selection are
 * independent: single-click on a face selects only the face; the user
 * must double-click (face + boundary loop) or triple-click (entire
 * connected component) to add edges to selection. Auto-highlighting
 * face-boundary edges from face selection would conflate the two and
 * violate the grammar.
 * @internal
 */
export function selectedEdgeSegments(mesh: HalfEdgeMesh, selection: ReadonlySet<string> | undefined): Vector3[] {
    const points: Vector3[] = [];
    if (!selection || selection.size === 0) return points;
    // ADR-110 phase 2: each edge once (`edgeOf`), lit when any half of
    // any of its uses is selected.
    const visitedEdges = new Set<HalfEdge>();
    for (const edge of mesh.halfEdges.values()) {
        const key = edgeOf(edge);
        if (visitedEdges.has(key)) continue;
        visitedEdges.add(key);
        if (!halfEdgesOfEdge(edge).some((x) => selection.has(x.id))) continue;
        if (!edge.twin) {
            const start = edge.prev ? edge.prev.vertex.position : new Vector3();
            points.push(start, edge.vertex.position);
            continue;
        }
        // The highlight is the edge re-inked: along its curve. A selected
        // arc used to light up as its chord and a selected circle (one
        // vertex) as nothing.
        pushEdgeSegments(points, edge, mesh);
    }
    return points;
}

/**
 * Append `edge` to a `<Line segments>` point list as the segments of its
 * own curve ({@link edgeDrawPolyline}): one segment for a line, the
 * tessellation for an arc, a Bezier or a surface trim.
 * @internal
 */
function pushEdgeSegments(out: Vector3[], edge: HalfEdge, mesh: HalfEdgeMesh): void {
    const polyline = edgeDrawPolyline(edge, mesh);
    for (let i = 0; i + 1 < polyline.length; i++) out.push(polyline[i], polyline[i + 1]);
}

/**
 * The analytic polyline the edge overlay draws for `edge` before sketchy
 * roughness / vertex emphasis, or `null` for the plain two-point chord.
 * A host-patch rim edge (ADR-026 4c-3c) follows the samples the host and
 * the patch share; an arc is tessellated as before; so is every other
 * curved kind. A Bezier edge used to be drawn as its chord, across the
 * face whose fill follows the curve.
 *
 * A `surface-trim` with no shared rim samples is drawn on its wall when
 * `mesh` is given (the wall is what it lies on); without a mesh, or when
 * it cannot be resolved (its host gone, its evaluator not loaded yet),
 * it keeps the chord.
 * @internal
 */
export function edgeOverlayCurveSamples(
    edge: HalfEdge,
    rimPolylines: ReadonlyMap<string, Vector3[]> | null,
    mesh?: HalfEdgeMesh,
    deviation: ChordDeviation = OWN_SIZE_DEVIATION,
): Vector3[] | null {
    const rim = rimPolylines?.get(edge.id);
    if (rim && rim.length >= 2) return rim.map((p) => p.clone());
    if (edge.curve.type === 'arc' || edge.curve.type === 'ellipse') return tessellateHalfEdge(edge, deviation);
    if (edge.curve.type === 'line') return null;
    return freeformEdgePolyline(edge, mesh, deviation);
}

/**
 * Per-vertex index entries the transient-drag path patches in place
 * (see the batched geometry renderer).
 * @internal
 */
export type ViewportIndexEntry = { type: 'hard' | 'soft' | 'face', index: number, vector: Vector3 };

/**
 * The buffers {@link emitViewportFaceFill} appends to.
 * @internal
 */
export interface ViewportFaceFillSinks {
    facePositions: number[];
    faceNormals: number[];
    colorContexts: FaceColorContext[];
    rulingPositions: Vector3[];
    idToIndex: Map<string, ViewportIndexEntry[]>;
}

/**
 * The viewport's face fill: every face of `mesh`, in `mesh.faces` order,
 * appended to `sinks` as flat triangles. Lifted verbatim out of
 * the batched geometry renderer's tessellation memo (so it can be exercised
 * without mounting R3F); the only addition is the ADR-026 4c-3c
 * `hostPatchFill` branch, which draws a `host-patch` face — and the rail
 * host it lies on — from the composer's own grid emitter.
 * @internal
 */
export function emitViewportFaceFill(
    mesh: HalfEdgeMesh,
    opts: ViewportFaceFillOptions,
    sinks: ViewportFaceFillSinks,
): void {
    for (const face of mesh.faces.values()) emitViewportFace(mesh, face, opts, sinks);
}

/**
 * What {@link emitViewportFaceFill} reads besides the mesh.
 * @internal
 */
export interface ViewportFaceFillOptions {
    isCurvatureOn: boolean;
    isFaceDebugOn: boolean;
    smoothNormalByFaceVertex: ReadonlyMap<string, Vector3>;
    hostPatchFill: HostPatchViewportFill | null;
    /**
     * The frame's chord rule (`RenderDeviation.displayDeviationRule`):
     * each curve at its own deviation, capped by the model's size.
     * Unset: each curve's own.
     */
    deviation?: ChordDeviation;
}

/**
 * One face of {@link emitViewportFaceFill}: its triangles appended to
 * `sinks`, and one color context (none when the face has no fill).
 * @internal
 */
export function emitViewportFace(
    mesh: HalfEdgeMesh,
    face: Face,
    opts: ViewportFaceFillOptions,
    sinks: ViewportFaceFillSinks,
): void {
    const start = sinks.facePositions.length;
    const fill = emitFaceTriangles(mesh, face, opts, sinks);
    // The flat fill below winds its triangles to the face's own normal;
    // a surface fill is wound however its tessellator walks the surface's
    // parameters, which need not be the way round the face's loop runs.
    if (fill === 'surface') orientFillToLoops(mesh, face, sinks.facePositions, sinks.faceNormals, start, opts.deviation ?? OWN_SIZE_DEVIATION);
}

/**
 * A ruled strip's curvature ramp (Gaussian curvature `K` at each of its
 * `N` columns' rulings, `rows` cells a column) and its rulings, for the
 * color pass and the overlay. `face` has rails.
 */
function pushRulings(face: Face, triangleVertexCount: number, N: number, rowCount: number, sinks: ViewportFaceFillSinks): void {
    if (!hasRails(face.surface)) return;
    const numQuads = N - 1;
    const kSamples = ruledFaceGaussianCurvature(face, N);
    // Pad: kSamples has N-2 interior values; add 0 at endpoints
    const kFull = [0, ...kSamples, 0];

    // Color metadata: the color helper will emit the
    // per-vertex curvature ramp from kFull, OR fall
    // back to flat per-face emission if the user
    // toggles into face-debug mode without leaving
    // curvature mode.
    sinks.colorContexts.push({
        face,
        triangleVertexCount,
        rulingKFull: kFull,
        rulingNumQuads: numQuads,
        ...(rowCount > 1 ? { rulingRows: rowCount } : {}),
    });

    // Extract ruling line segments for overlay rendering.
    // Each column i connects rail A sample to rail B sample.
    // A flat face between straight rails is one quad (N = 2); its
    // grain still draws as many rulings as a strip's least.
    const { railA, railB } = face.surface;
    const lines = straightRailsFlat(railA, railB) ? Math.max(N, MIN_RULED_RAIL_SAMPLES) : N;
    const aSamples = sampleHalfEdgeUniform(railA, lines);
    const bSamples = sampleHalfEdgeUniform(railB, lines).slice().reverse();
    for (let i = 0; i < lines; i++) {
        sinks.rulingPositions.push(aSamples[i].clone());
        sinks.rulingPositions.push(bSamples[i].clone());
    }
}

/**
 * Which kind of fill {@link emitFaceTriangles} emitted: a surface's own
 * grid (`surface`), the tessellation core's, already turned to the face's
 * loops (`core`), the earcut fill of the face's boundary (`flat`), or
 * nothing.
 */
type FillKind = 'surface' | 'core' | 'flat' | 'none';

/**
 * Where slot `slot` of a fill is once {@link orientFillToLoops} has turned
 * it: an even triangle swaps its second and third corners, an odd one its
 * first and third.
 */
function turnedSlot(slot: number): number {
    const t = Math.floor(slot / 3);
    const k = slot - 3 * t;
    const swapped = t % 2 === 0 ? [0, 2, 1][k] : [2, 1, 0][k];
    return 3 * t + swapped;
}

function emitFaceTriangles(
    mesh: HalfEdgeMesh,
    face: Face,
    opts: ViewportFaceFillOptions,
    sinks: ViewportFaceFillSinks,
): FillKind {
    const { isCurvatureOn, isFaceDebugOn, smoothNormalByFaceVertex, hostPatchFill } = opts;
    const deviation = opts.deviation ?? OWN_SIZE_DEVIATION;
    // ADR-026 4c-3c — a `host-patch` face, and the rail host it lies
    // on, come off the composer's grid emitter: on the host's `u`-grid,
    // in its seam-shifted frame, sharing every rim sample. A face the
    // fill does not carry (no host-patch in the mesh, the lazy chunk
    // not loaded yet, or a face that fell back off the grid) takes the
    // path below unchanged.
    const gridFill = hostPatchFill?.faces.get(face.id);
    if (gridFill) {
        const { positions, normals, corners } = gridFill;
        const start = sinks.facePositions.length;
        for (let k = 0; k < positions.length; k++) {
            sinks.facePositions.push(positions[k]);
            sinks.faceNormals.push(normals[k]);
        }
        // A flat face's fill is wound as its loops run already.
        const turned = !gridFill.wound && orientFillToLoops(mesh, face, sinks.facePositions, sinks.faceNormals, start, deviation);
        // A slot on a model vertex (where the turn above moved it):
        // registered for a drag, and smoothed across a soft edge there,
        // as the flat fill below does.
        if (corners && corners.size > 0) {
            const P = sinks.facePositions;
            for (const [slot, ownerId] of corners) {
                const k = start + 3 * (turned ? turnedSlot(slot) : slot);
                const i = k / 3;
                let entries = sinks.idToIndex.get(ownerId);
                if (!entries) { entries = []; sinks.idToIndex.set(ownerId, entries); }
                entries.push({ type: 'face', index: i, vector: new Vector3(P[k], P[k + 1], P[k + 2]) });
                const smoothed = smoothNormalByFaceVertex.get(`${face.id}|${ownerId}`);
                if (smoothed) {
                    sinks.faceNormals[k] = smoothed.x;
                    sinks.faceNormals[k + 1] = smoothed.y;
                    sinks.faceNormals[k + 2] = smoothed.z;
                }
            }
        }
        const ruling = gridFill.ruling;
        if (ruling && isCurvatureOn && !isFaceDebugOn && hasRails(face.surface)) {
            pushRulings(face, positions.length / 3, ruling.columns + 1, ruling.rows, sinks);
        } else {
            sinks.colorContexts.push({ face, triangleVertexCount: positions.length / 3 });
        }
        return 'core';
    }

    const surface = surfaceStrip(mesh, face, deviation);
    if (surface) {
        const { strip } = surface;
        for (let k = 0; k < strip.positions.length; k += 3) {
            sinks.facePositions.push(strip.positions[k], strip.positions[k + 1], strip.positions[k + 2]);
            sinks.faceNormals.push(strip.normals[k], strip.normals[k + 1], strip.normals[k + 2]);
        }
        if (surface.kind === 'ruled' && isCurvatureOn && !isFaceDebugOn && hasRails(face.surface)) {
            // Per-vertex curvature coloring: compute K at each
            // sample point along the directrix and assign colors
            // to the strip vertices by their column index.
            // Face Debug overrides this branch — debug colors
            // are flat per-face (the dropdown enforces this in
            // the UI, but `&& !isFaceDebugOn` makes the priority
            // explicit if the two store fields drift apart).
            // A strip cut into rows (a face that twists) has
            // `rows.length − 1` cells per column, colored as
            // its column.
            const rowCount = strip.rows ? strip.rows.length - 1 : 1;
            pushRulings(face, strip.triangleVertexCount, strip.triangleVertexCount / (6 * rowCount) + 1, rowCount, sinks);
        } else {
            // Flat per-face color: metadata only, the color helper does the emission.
            sinks.colorContexts.push({ face, triangleVertexCount: strip.triangleVertexCount });
        }
        return 'surface';
    }

    // The flat fill: earcut over the dense boundary, all loops.
    const flat = flatFill(mesh, face, deviation);
    if (!flat) return 'none';
    const { points: boundaryPts, vertexIds, indices, normal } = flat;

    for (let i = 0; i < indices.length; i++) {
        const idx = indices[i];
        const p = boundaryPts[idx];
        const ownerId = vertexIds[idx];

        // Track for transient updates: only true topological
        // corners get registered. Arc-interior samples are
        // re-baked on the next full memo pass instead.
        if (ownerId) {
            const positionIndex = sinks.facePositions.length / 3;
            let entries = sinks.idToIndex.get(ownerId);
            if (!entries) { entries = []; sinks.idToIndex.set(ownerId, entries); }
            entries.push({ type: 'face', index: positionIndex, vector: p });
        }

        sinks.facePositions.push(p.x, p.y, p.z);
        // Smooth shading across seam edges: true topological
        // corners take their soft-group averaged normal when one
        // exists; arc-interior samples and hard-edged corners
        // keep the flat face normal.
        const smoothed = ownerId
            ? smoothNormalByFaceVertex.get(`${face.id}|${ownerId}`)
            : undefined;
        if (smoothed) {
            sinks.faceNormals.push(smoothed.x, smoothed.y, smoothed.z);
        } else {
            sinks.faceNormals.push(normal.x, normal.y, normal.z);
        }
    }
    // Flat per-face color metadata for the color-pass helper.
    sinks.colorContexts.push({ face, triangleVertexCount: indices.length });
    return 'flat';
}

/**
 * ── Smooth shading across seam edges (ADR-085 companion) ──
 * An earlier change hid seam edge LINES; this is the shading half of
 * the soft/smooth semantics: faces joined by an isSoft
 * edge share averaged vertex normals at their common vertices,
 * so a tangent-continuous region (composed curved band, autofold
 * warp, tessellation seams) shades smoothly instead of as flat
 * patches. Hard edges keep flat normals — creases stay creases.
 *
 * Precompute per-(face, vertex) smoothed normals for vertices
 * incident to at least one soft edge. Groups are built per
 * vertex by union-find over incident faces, joined through the
 * soft edges AT that vertex — so a hard rim edge still splits
 * the fan (a band strip and its cap never share normals). Runs
 * once per tessellation memo, O(V·deg); skipped entirely when
 * the mesh carries no soft edges.
 *
 * Keyed `${faceId}|${vertexId}`. Lifted verbatim out of the renderer's
 * tessellation memo.
 * @internal
 */
export function softEdgeSmoothNormals(mesh: HalfEdgeMesh): Map<string, Vector3> {
    const smoothNormalByFaceVertex = new Map<string, Vector3>();
    {
        // Kept from the change journal: no walk of every half-edge.
        const soft = mesh.softHalfEdges();
        if (soft.size > 0) {
            // Per-face Newell normals (outer loop; cheap and
            // orientation-consistent for the near-parallel faces the
            // 20° merge gate admits), read for the faces around a
            // smoothed edge only.
            const faceNormals = new Map<string, Vector3 | null>();
            const cap = mesh.halfEdges.size + 1;
            const faceNormalOf = (fid: string): Vector3 | null => {
                const known = faceNormals.get(fid);
                if (known !== undefined) return known;
                const f = mesh.faces.get(fid);
                let out: Vector3 | null = null;
                if (f?.outerLoop) {
                    const n = new Vector3();
                    let h = f.outerLoop;
                    let steps = 0;
                    do {
                        const a = h.twin ? h.twin.vertex.position : h.vertex.position;
                        const b = h.vertex.position;
                        n.x += (a.y - b.y) * (a.z + b.z);
                        n.y += (a.z - b.z) * (a.x + b.x);
                        n.z += (a.x - b.x) * (a.y + b.y);
                        if (!h.next) break;
                        h = h.next;
                    } while (h !== f.outerLoop && ++steps < cap);
                    if (n.lengthSq() > TOLERANCES.zeroVectorLength ** 2) out = n.normalize();
                }
                faceNormals.set(fid, out);
                return out;
            };
            // Only a vertex at the end of a smoothed edge can smooth.
            const seamEnds = new Set<Vertex>();
            for (const he of soft) {
                if (!he.twin) continue;
                seamEnds.add(he.vertex);
                seamEnds.add(he.twin.vertex);
            }

            for (const v of mesh.vertices.values()) {
                if (!v.halfEdge || !seamEnds.has(v)) continue;
                // Rotation walk: collect incident faces + the soft
                // face-pairs at this vertex.
                const incident: string[] = [];
                const softPairs: Array<[string, string]> = [];
                let sawSoft = false;
                // ADR-110 phase 2: every fan at `v`. A ring that does
                // not close leaves the vertex unsmoothed (this runs at
                // paint time and must not throw).
                let fans: HalfEdge[][];
                try {
                    fans = collectVertexFans(v, mesh.loopWalkBound(), 'softEdgeNormals');
                } catch (e) {
                    if (isRingCorruption(e)) continue;
                    throw e;
                }
                for (const fan of fans) {
                    for (const h of fan) {
                        if (h.face) incident.push(h.face.id);
                        // The soft use's partner (per use, ADR-110 D1).
                        if (h.isSoft && h.face && h.twin?.face) {
                            softPairs.push([h.face.id, h.twin.face.id]);
                            sawSoft = true;
                        }
                    }
                }
                if (!sawSoft || incident.length < 2) continue;

                // Union-find over the incident faces via soft pairs.
                const parent = new Map<string, string>();
                for (const fid of incident) parent.set(fid, fid);
                const findRoot = (x: string): string => {
                    let r = x;
                    while (parent.get(r) !== r) r = parent.get(r)!;
                    return r;
                };
                for (const [a, b] of softPairs) {
                    if (!parent.has(a) || !parent.has(b)) continue;
                    const ra = findRoot(a);
                    const rb = findRoot(b);
                    if (ra !== rb) parent.set(ra, rb);
                }
                // Average per group; assign to every member face.
                const groupSum = new Map<string, Vector3>();
                for (const fid of incident) {
                    const fn = faceNormalOf(fid);
                    if (!fn) continue;
                    const root = findRoot(fid);
                    const sum = groupSum.get(root);
                    if (sum) sum.add(fn);
                    else groupSum.set(root, fn.clone());
                }
                for (const fid of incident) {
                    const sum = groupSum.get(findRoot(fid));
                    if (!sum || sum.lengthSq() < TOLERANCES.zeroVectorLength) continue; // degenerate → flat
                    smoothNormalByFaceVertex.set(
                        `${fid}|${v.id}`,
                        sum.clone().normalize(),
                    );
                }
            }
        }
    }
    return smoothNormalByFaceVertex;
}
