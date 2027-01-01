/**
 * Model geometry projected onto a drawing's plane: world-placed half-edge
 * meshes turned into plane-local 2D records under a cut convention
 * (`CutConventions.ts`). Plain geometry: the caller owns the walk over
 * its model and any caching.
 *
 * ## What is produced
 *
 * - **Edges**: every unique mesh edge, tessellated to a world polyline by
 *   `tessellateHalfEdge` (a straight edge yields its exact 2-point
 *   segment, `exact: true`; an arc, Bézier or surface-trim edge yields its
 *   tessellation, `exact: false`). Each polyline is SPLIT at the cut's
 *   depth boundaries into runs, so a wall edge crossing a plan slab
 *   yields a below-run (`'solid'`), a band-run (`'cut'`) and an overhead
 *   run (`'above'`), each with exact interpolated split points. Removed
 *   runs are dropped.
 * - **Silhouettes**: where a curved face turns away from the viewer, when
 *   hidden-line removal runs.
 * - **Vertices**: every mesh vertex as a single-point record, classified
 *   by its depth; removed vertices are dropped.
 * - **Cut traces**: where the cut surface slices a face. A face that is
 *   not a straight-edged flat polygon is cut exactly (`sectionFaceTraces`):
 *   a cylinder wall's trace is its ellipse or circle, carried in its
 *   exact form (`conic`); a cone's conic or any other curve is sampled
 *   within the render deviation (`exact: false`). A straight-edged flat
 *   face's edge crossings are collected per face, sorted along its
 *   section line (face plane ∩ cut plane) and paired even-odd into
 *   segments.
 *
 * Every record carries the SOURCE entity id (half-edge, vertex or face
 * id), so a host can trace a drawn line back to the model.
 *
 * ## Degenerate cases
 *
 * - Edge lying IN the cut plane: one whole `'cut'` run; no face trace is
 *   derived from in-plane edges (no sign change, so they never register
 *   as crossings).
 * - Edge endpoint ON the plane: no split (the run keeps its single
 *   class); the touch point registers as a face crossing and is merged
 *   with the neighbor edge's identical crossing.
 * - Face parallel to the cut plane: no trace (its section direction is
 *   degenerate).
 * - An odd crossing count after merging: the unpaired trailing point is
 *   dropped (a graze, not a section interval).
 */

import { Matrix4, Vector2, Vector3 } from '../../math/linear';

import type { Face, HalfEdge, HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import type { ArcCurve, EllipseCurve } from '../../half-edge/EdgeCurve';
import { tessellateHalfEdge } from '../../half-edge/EdgeTessellation';
import { isFirstHalfOfPair } from '../../half-edge/CanonicalHalfEdge';
import { isEffectivelyPlanar } from '../../half-edge/RuledSurface';
import { degenerateLoopAreaFloorSq } from '../../half-edge/FaceDetection';
import { sectionFaceTraces, type SectionFaceTrace as ExactFaceTrace } from '../SectionCut';
import type { ProjectionPlaneFrame } from './ProjectionPlaneFrame';
import type { CurveBetween, VisibilityTester } from './HiddenLineTypes';
import {
    CUT_DEPTH_EPS,
    classifyDepth,
    cutDepthBand,
    cutPlaneDepth,
    cutRegions,
    rangeRuns,
    type CutClassification,
    type CutConvention,
} from './CutConventions';
import { facesAroundEdge } from '../../half-edge/RadialRingCore';
import { DEPTH_SPAN_FLOOR, TRACE_MERGE_REL } from '../../math/tolerances/scene';
import { PARAM_RESOLUTION, UNIT_ZERO } from '../../math/tolerances/basis';
import { OWN_SIZE_DEVIATION, edgeDeviation, type ChordDeviation } from '../../half-edge/RenderDeviation';

/**
 * What kind of substrate record a {@link ProjectedEntity} is.
 * @internal
 */
export type ProjectedEntityKind = 'edge' | 'silhouette' | 'vertex' | 'cut-trace' | 'cut-fill';

/**
 * The treatment class of a projected record: a cut class that survives
 * the cut, or `'occluded'` — a `'solid'` run covered by something in
 * front of it.
 * @internal
 */
export type ProjectedCutClass = Exclude<CutClassification, 'removed'> | 'occluded';

/**
 * One projected record on a drawing's plane.
 * @internal
 */
export interface ProjectedEntity {
    /**
     * Stable derived id, `pe:<kind>:<placedId>[:<run>]`: the source id
     * carrying its instance path in a placed component
     * ({@link placedEntityId}). Deterministic for a given model, camera
     * and cut, so a host can refer to it across regenerations.
     */
    id: string;
    /** Record kind — see {@link ProjectedEntityKind}. */
    kind: ProjectedEntityKind;
    /** Source model entity id (half-edge / vertex / face id). */
    sourceId: string;
    /** Which entity table {@link sourceId} indexes. */
    sourceType: 'edge' | 'vertex' | 'face';
    /**
     * Convention-driven treatment class. Never `'removed'` — clipped
     * geometry is dropped, not emitted. `'occluded'` only when the
     * projection ran hidden-line removal.
     */
    cutClass: ProjectedCutClass;
    /**
     * `true` when the 2D geometry is an exact image of the source
     * (straight edge → segment; planar-face trace); `false` for
     * tessellation-fidelity records (arc/Bézier polylines, curved-face
     * traces).
     */
    exact: boolean;
    /**
     * Plane-local `(u, v)` geometry in the drawing's frame: a single point for `'vertex'`, exactly two points for an
     * exact edge run or a cut trace, `≥ 2` for a tessellated run, and a
     * `'cut-fill'`'s outer ring.
     */
    points: Vector2[];
    /** A `'cut-fill'`'s hole rings, plane-local like {@link points}. */
    holes?: Vector2[][];
    /**
     * {@link sourceId} by placement ({@link placedEntityId}): what the id is
     * built on, what `origin.entity` carries in a published drawing, and
     * the key that tells two placements of one definition apart. Absent on
     * records that name a section (`cut-fill`), which is placed by its
     * own path.
     */
    placedId?: string;
    /**
     * A `'cut-trace'` that is an ellipse or circle arc, in its
     * exact form ({@link ProjectedConic}); `points` sample it.
     */
    conic?: ProjectedConic;
    /**
     * An edge's or silhouette's run in world space, the points
     * {@link points} project, when the projection was asked to keep them.
     */
    world?: Vector3[];
}

/**
 * An ellipse or circle arc in a drawing's plane-local frame, conjugate
 * form: `c + cos θ·a + sin θ·b`, `θ` from `start` through `sweep`.
 * @internal
 */
export interface ProjectedConic {
    c: Vector2;
    a: Vector2;
    b: Vector2;
    start: number;
    sweep: number;
}

/**
 * A world-placed mesh contribution to the projection substrate.
 * @internal
 */
export interface ProjectableMeshItem {
    mesh: HalfEdgeMesh;
    /** Mesh-local → world transform (identity for the root mesh). */
    worldMatrix: Matrix4;
    /**
     * The instance chain the mesh is placed under (ids from the model
     * down; [] for the model's own mesh). Records placed in a component
     * carry it in their ids. {@link projectMeshesToPlane} cuts every item
     * it is given: a caller whose section belongs to a component passes
     * the items outside it separately, uncut (`buildVisibilityTester`
     * takes the same chain as its `scope`). Absent is read as the model.
     */
    path?: string[];
}

/**
 * The id a source entity takes in a drawing: its own id at the
 * model's top level, and `<instance path>#<id>` in a placed component, the
 * path being the instance ids from the model down joined by `/`. One
 * definition placed twice is drawn twice; the path tells the two apart.
 * Applied to every placed component, not only one placed more than once, so
 * a second placement never renames the first one's marks.
 * @internal
 */
export function placedEntityId(path: readonly string[], id: string): string {
    return path.length === 0 ? id : `${path.join('/')}#${id}`;
}

/**
 * The model id inside a {@link placedEntityId}: the part after the last
 * `#` (ids and instance paths hold none of their own).
 * @internal
 */
export function sourceIdOfPlaced(placedId: string): string {
    return placedId.slice(placedId.lastIndexOf('#') + 1);
}

/** Section-line degeneracy threshold — |n × faceNormal| below this ⇒ face ∥ cut plane. */
const SECTION_DIR_EPS = PARAM_RESOLUTION;

/**
 * One class-run of a split edge polyline ({@link splitPolylineByDepth}).
 * @internal
 */
export interface PolylineRun {
    cls: CutClassification;
    points: Vector3[];
    depths: number[];
}

/**
 * Project world-placed meshes onto a projection plane under a cut
 * convention. See the module header for the record inventory.
 *
 * @param items - The world-placed meshes.
 * @param frame - The drawing's projection-plane frame.
 * @param cut - The drawing's cut convention.
 * @param visibility - When given, every `'solid'` run is split
 *   into visible and `'occluded'` pieces, and `'solid'` vertices that are
 *   covered become `'occluded'`. Cut and overhead records are exempt.
 * @param chord - The chord each edge is sampled at: the drawing's sheet
 *   chord, or by default each curve's
 *   own render deviation.
 * @param keepWorld - Keep each edge and silhouette run's world points
 *   on its record (`world`).
 * @returns The substrate records, deterministic order (edges, vertices,
 *   traces — each in mesh iteration order).
 * @internal
 */
export function projectMeshesToPlane(
    items: readonly ProjectableMeshItem[],
    frame: ProjectionPlaneFrame,
    cut: CutConvention,
    visibility: VisibilityTester | null = null,
    chord: ChordDeviation = OWN_SIZE_DEVIATION,
    keepWorld = false,
): ProjectedEntity[] {
    const O = new Vector3(...frame.O);
    const u = new Vector3(...frame.u);
    const v = new Vector3(...frame.v);
    const n = new Vector3(...frame.n);
    const d = new Vector3(); // scratch

    const depthOf = (world: Vector3): number => d.copy(world).sub(O).dot(n);
    const uOf = (world: Vector3): number => d.copy(world).sub(O).dot(u);
    // The cut's runs along u: one for every flat cut. Each
    // run traces at its own cut surface (the camera plane, or a
    // referenced section's) and splits by its own depth bands.
    const runs = rangeRuns(cut);
    const stepped = runs.length > 1;
    const runOf = (uu: number): number => {
        let r = 0;
        for (let i = 1; i < runs.length; i++) if (uu >= runs[i].from) r = i;
        return r;
    };
    const toPlaneLocal = (world: Vector3): Vector2 => {
        d.copy(world).sub(O);
        return new Vector2(d.dot(u), d.dot(v));
    };

    // Trace crossings this close are one, and a depth this close to the
    // cut (or a u this close to a run's bound) is on it: shares of the
    // projection's size, its largest world coordinate.
    let size = 0;
    for (const item of items) {
        for (const vert of item.mesh.vertices.values()) {
            size = Math.max(size, d.copy(vert.position).applyMatrix4(item.worldMatrix).length());
        }
    }
    const traceMerge = TRACE_MERGE_REL * size;
    const band = cutDepthBand(size);

    const out: ProjectedEntity[] = [];

    /**
     * Split a world polyline at the jogs, then into its runs' depth
     * classes (clipped geometry dropped), then the `solid` runs into
     * visible and occluded pieces, and emit one record per piece.
     */
    const emitRuns = (
        kind: 'edge' | 'silhouette',
        sourceId: string,
        sourceType: 'edge' | 'face',
        placedId: string,
        idBase: string,
        world: Vector3[],
        depths: number[],
        exact: boolean,
        arc?: { curve: ArcCurve | EllipseCurve; matrix: Matrix4 },
        between?: CurveBetween,
    ) => {
        const pieces = stepped
            ? splitPolylineAtU(world, depths, world.map(uOf), runs.slice(1).map((run) => run.from), runOf)
            : [{ run: 0, points: world, depths }];
        const kept = pieces.flatMap((piece) =>
            splitPolylineByDepth(piece.points, piece.depths, runs[piece.run].cut, band).filter((r) => r.cls !== 'removed'));
        // The solid runs split where something covers them.
        const visible: { cls: ProjectedCutClass; points: Vector3[] }[] = kept.flatMap((run) =>
            visibility && run.cls === 'solid'
                ? visibility.split(run.points, run.depths, arc, between).map((p) => ({
                    cls: p.occluded ? 'occluded' as const : 'solid' as const,
                    points: p.points,
                }))
                : [{ cls: run.cls as ProjectedCutClass, points: run.points }]);
        // A closed curve's polyline starts and ends at its seam: when the
        // pieces either side of the seam share a class they are one run.
        if (visible.length > 2 && world[0].distanceTo(world[world.length - 1]) <= traceMerge) {
            const head = visible[0];
            const tail = visible[visible.length - 1];
            if (head.cls === tail.cls) {
                visible.shift();
                tail.points = [...tail.points, ...head.points.slice(1)];
            }
        }
        const multi = visible.length > 1;
        visible.forEach((run, k) => {
            if (run.points.length < 2) return;
            out.push({
                id: multi ? `${idBase}:${k}` : idBase,
                kind,
                sourceId,
                sourceType,
                placedId,
                cutClass: run.cls,
                exact,
                points: run.points.map(toPlaneLocal),
                ...(keepWorld ? { world: run.points } : {}),
            });
        });
    };

    for (const item of items) {
        const { mesh, worldMatrix } = item;
        const path = item.path ?? [];
        const placedIdOf = (id: string): string => placedEntityId(path, id);

        // Per-run, per-face crossing accumulators for the cut traces
        // (world points where a boundary edge of the face crosses the
        // run's cut surface).
        const faceCrossings = runs.map(() => new Map<Face, Vector3[]>());
        const recordCrossing = (r: number, he: HalfEdge, world: Vector3) => {
            // Every face on the edge (ADR-110 phase 2).
            for (const face of facesAroundEdge(he)) {
                const list = faceCrossings[r].get(face);
                if (list) list.push(world);
                else faceCrossings[r].set(face, [world]);
            }
        };

        // ── Edges ────────────────────────────────────────────────────
        const seenPairs = new Set<HalfEdge>();
        for (const he of mesh.halfEdges.values()) {
            // Visit each geometric edge once (the half the scan meets
            // first; twinless boundary halves as-is). The kept half names
            // the emitted entity and orients its polyline, so it follows
            // insertion order, never the random ids (#1740).
            if (!isFirstHalfOfPair(he, seenPairs)) continue;
            if (!he.twin || !he.vertex) continue; // dangling construction transient

            // The drawing's chord (its sheet's, for a camera).
            const local = tessellateHalfEdge(he, edgeDeviation(chord, he), mesh);
            if (local.length < 2) continue;
            const world = local.map((p) => p.clone().applyMatrix4(worldMatrix));
            const depths = world.map(depthOf);
            const exact = he.curve.type === 'line' && world.length === 2;

            // Crossings with every run's cut surface — for the face
            // traces (clipped to the run's u strip when paired). Points ON
            // the surface register once; sign changes interpolate.
            runs.forEach((run, r) => {
                const traceAt = cutPlaneDepth(run.cut);
                for (let i = 0; i < world.length; i++) {
                    const si = depths[i] - traceAt;
                    if (Math.abs(si) <= band) {
                        // Avoid double-recording an in-plane RUN: only record
                        // when the previous point wasn't also on the plane.
                        if (i === 0 || Math.abs(depths[i - 1] - traceAt) > band) {
                            recordCrossing(r, he, world[i]);
                        }
                        continue;
                    }
                    if (i + 1 < world.length) {
                        const sj = depths[i + 1] - traceAt;
                        if (Math.abs(sj) > band && si * sj < 0) {
                            const t = si / (si - sj);
                            recordCrossing(r, he, world[i].clone().lerp(world[i + 1], t));
                        }
                    }
                }
            });

            emitRuns('edge', he.id, 'edge', placedIdOf(he.id), `pe:edge:${placedIdOf(he.id)}`, world, depths, exact,
                he.curve.type === 'arc' || he.curve.type === 'ellipse' ? { curve: he.curve, matrix: worldMatrix } : undefined);
        }

        // ── Silhouettes ────────────────────────────────
        // A curved face's outline where it turns away from the camera:
        // it is on no edge, so only the hidden-line pass knows it.
        if (visibility) {
            visibility.silhouettes(item).forEach((sil, j) => {
                if (sil.points.length < 2) return;
                emitRuns('silhouette', sil.faceId, 'face', placedIdOf(sil.faceId), `pe:silhouette:${placedIdOf(sil.faceId)}:${j}`,
                    sil.points, sil.points.map(depthOf), sil.exact, undefined, sil.between);
            });
        }

        // ── Vertices ─────────────────────────────────────────────────
        for (const vert of mesh.vertices.values()) {
            const world = vert.position.clone().applyMatrix4(worldMatrix);
            const depth = depthOf(world);
            const cls = classifyDepth(depth, runs[stepped ? runOf(uOf(world)) : 0].cut, band);
            if (cls === 'removed') continue;
            out.push({
                id: `pe:vertex:${placedIdOf(vert.id)}`,
                placedId: placedIdOf(vert.id),
                kind: 'vertex',
                sourceId: vert.id,
                sourceType: 'vertex',
                cutClass: cls === 'solid' && visibility?.pointOccluded(world, depth) ? 'occluded' : cls,
                exact: true,
                points: [toPlaneLocal(world)],
            });
        }

        // ── Cut traces (per run, per face, on the run's cut surface) ─
        // Every face that is not a straight-edged flat polygon is cut
        // exactly.
        runs.forEach((run, r) => {
            const exactFaces = new Set<Face>();
            {
                const plane = { point: O.clone().addScaledVector(n, cutPlaneDepth(run.cut)), normal: n };
                for (const face of mesh.faces.values()) {
                    if (isStraightEdgedFlat(mesh, face)) continue; // its crossings are exact already
                    let traces: ExactFaceTrace[] | null;
                    try {
                        traces = sectionFaceTraces(mesh, face, worldMatrix, plane);
                    } catch {
                        traces = null;
                    }
                    if (traces === null) continue;
                    exactFaces.add(face);
                    const pieces = traces.flatMap((t) => (stepped ? clipTraceToU(t, uOf, run.from, run.to, band) : [t]));
                    const base = stepped ? `pe:trace:${placedIdOf(face.id)}:r${r}` : `pe:trace:${placedIdOf(face.id)}`;
                    pieces.forEach((t, k) => {
                        if (t.points.length < 2) return;
                        out.push({
                            id: pieces.length === 1 ? base : `${base}:${k}`,
                            kind: 'cut-trace',
                            sourceId: face.id,
                            placedId: placedIdOf(face.id),
                            sourceType: 'face',
                            cutClass: 'cut',
                            exact: t.exact,
                            points: t.points.map(toPlaneLocal),
                            ...(t.conic ? { conic: projectConic(t.conic, O, u, v) } : {}),
                        });
                    });
                }
            }
            for (const [face, crossings] of faceCrossings[r]) {
                if (exactFaces.has(face)) continue;
                if (crossings.length < 2) continue;

                const normal = faceWorldNormal(mesh, face, worldMatrix);
                if (!normal) continue;
                // Section line direction: cut-plane ∩ face-plane.
                const dir = new Vector3().crossVectors(n, normal);
                if (dir.lengthSq() <= SECTION_DIR_EPS) continue; // face ∥ cut plane
                dir.normalize();

                // Sort along the section line, dedupe coincident crossings
                // (a vertex on the plane arrives once per incident edge).
                const sorted = crossings
                    .map((p) => ({ p, t: p.dot(dir) }))
                    .sort((a, b) => a.t - b.t);
                const deduped: Vector3[] = [];
                for (const { p } of sorted) {
                    const last = deduped[deduped.length - 1];
                    if (last && last.distanceTo(p) <= traceMerge) continue;
                    deduped.push(p);
                }

                // Even-odd pair into section segments; an unpaired trailing
                // crossing is a tangential graze — dropped. Exactness: a
                // descriptor-planar face traces exactly, and so does an
                // ADR-003 degenerate-planar ruled quad (straight rails +
                // coplanar corners — the shared `isEffectivelyPlanar` test);
                // genuinely curved faces get chord-fidelity traces.
                const exact = face.surface.kind === 'planar'
                    || isEffectivelyPlanar(mesh, face);
                const segments: [Vector3, Vector3][] = [];
                for (let i = 0; i + 1 < deduped.length; i += 2) {
                    const seg = stepped
                        ? clipSegmentToU(deduped[i], deduped[i + 1], uOf, run.from, run.to, band)
                        : [deduped[i], deduped[i + 1]] as [Vector3, Vector3];
                    if (seg) segments.push(seg);
                }
                const base = stepped ? `pe:trace:${placedIdOf(face.id)}:r${r}` : `pe:trace:${placedIdOf(face.id)}`;
                segments.forEach(([a, b], seg) => {
                    out.push({
                        id: seg === 0 && segments.length === 1 && deduped.length <= 2 ? base : `${base}:${seg}`,
                        kind: 'cut-trace',
                        sourceId: face.id,
                        placedId: placedIdOf(face.id),
                        sourceType: 'face',
                        cutClass: 'cut',
                        exact,
                        points: [toPlaneLocal(a), toPlaneLocal(b)],
                    });
                });
            }
        });
    }

    return out;
}

/**
 * Split a world polyline at the jog lines `u = at` (ascending), inserting
 * exact interpolated points, into pieces each lying in one run. A segment
 * lying ON a jog line belongs to the run that starts there.
 * @internal
 */
export function splitPolylineAtU(
    points: readonly Vector3[],
    depths: readonly number[],
    us: readonly number[],
    ats: readonly number[],
    runOf: (u: number) => number,
): { run: number; points: Vector3[]; depths: number[] }[] {
    const pieces: { run: number; points: Vector3[]; depths: number[] }[] = [];
    let current: { run: number; points: Vector3[]; depths: number[] } | null = null;
    const push = (run: number, a: Vector3, da: number, b: Vector3, db: number) => {
        if (current && current.run === run) {
            current.points.push(b);
            current.depths.push(db);
        } else {
            current = { run, points: [a, b], depths: [da, db] };
            pieces.push(current);
        }
    };
    for (let i = 0; i + 1 < points.length; i++) {
        const u0 = us[i];
        const u1 = us[i + 1];
        // Parameters of the jog lines strictly inside the segment, in travel order.
        const ts = ats
            .filter((at) => (at > Math.min(u0, u1) && at < Math.max(u0, u1)))
            .map((at) => (at - u0) / (u1 - u0))
            .sort((a, b) => a - b);
        let a = points[i];
        let da = depths[i];
        let ta = 0;
        for (const t of [...ts, 1]) {
            const b = t === 1 ? points[i + 1] : points[i].clone().lerp(points[i + 1], t);
            const db = t === 1 ? depths[i + 1] : depths[i] + (depths[i + 1] - depths[i]) * t;
            const mid = u0 + (u1 - u0) * ((ta + t) / 2);
            push(runOf(mid), a, da, b, db);
            a = b;
            da = db;
            ta = t;
        }
    }
    return pieces;
}

/**
 * The part of segment `a–b` with `u ∈ [from, to]`, or null; a segment
 * along `u = const` within `band` of the strip is in it.
 */
function clipSegmentToU(
    a: Vector3,
    b: Vector3,
    uOf: (p: Vector3) => number,
    from: number,
    to: number,
    band: number,
): [Vector3, Vector3] | null {
    const ua = uOf(a);
    const ub = uOf(b);
    let t0 = 0;
    let t1 = 1;
    const du = ub - ua;
    if (Math.abs(du) < DEPTH_SPAN_FLOOR) {
        if (ua < from - band || ua > to + band) return null;
    } else {
        const tf = (from - ua) / du;
        const tt = (to - ua) / du;
        t0 = Math.max(t0, Math.min(tf, tt));
        t1 = Math.min(t1, Math.max(tf, tt));
    }
    if (!(t1 - t0 > UNIT_ZERO)) return null;
    return [a.clone().lerp(b, t0), a.clone().lerp(b, t1)];
}

/**
 * A flat face bounded only by straight edges: its trace from the edge
 * crossings is already exact, so the exact tracer is not asked.
 */
function isStraightEdgedFlat(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.surface.kind !== 'planar' && !(face.surface.kind === 'ruled' && isEffectivelyPlanar(mesh, face))) return false;
    for (const head of [face.outerLoop, ...face.innerLoops]) {
        if (!head) continue;
        let h: HalfEdge | null = head;
        for (let k = 0; h; k++) {
            if (k > 100000 || h.curve.type !== 'line') return false;
            h = h.next;
            if (h === head) break;
        }
    }
    return true;
}

/** An ellipse or circle trace in the drawing's plane-local frame. */
function projectConic(
    conic: NonNullable<ExactFaceTrace['conic']>, O: Vector3, u: Vector3, v: Vector3,
): ProjectedConic {
    const c = conic.center.clone().sub(O);
    return {
        c: new Vector2(c.dot(u), c.dot(v)),
        a: new Vector2(conic.axisU.dot(u), conic.axisU.dot(v)),
        b: new Vector2(conic.axisV.dot(u), conic.axisV.dot(v)),
        start: conic.startAngle,
        sweep: conic.sweepAngle,
    };
}

/**
 * The parts of an exact trace with `u ∈ [from, to]` (a jogged run's
 * strip). A trace wholly inside keeps its exact form; a cut one keeps its
 * samples, split exactly where they cross a bound, and is `exact` only
 * when it is straight. A trace within `band` of the strip is inside.
 */
function clipTraceToU(
    t: ExactFaceTrace, uOf: (p: Vector3) => number, from: number, to: number, band: number,
): ExactFaceTrace[] {
    const us = t.points.map(uOf);
    if (us.every((x) => x >= from - band && x <= to + band)) return [t];
    const straight = t.points.length === 2;
    const inside = (x: number) => x >= from && x <= to;
    const out: ExactFaceTrace[] = [];
    let cur: Vector3[] = [];
    const flush = () => {
        if (cur.length >= 2) out.push({ points: cur, conic: null, exact: straight });
        cur = [];
    };
    let isIn = inside(us[0]);
    for (let i = 0; i < t.points.length; i++) {
        const p = t.points[i];
        if (i > 0) {
            const a = t.points[i - 1], ua = us[i - 1], ub = us[i];
            for (const bound of (ua < ub ? [from, to] : [to, from])) {
                if ((ua - bound) * (ub - bound) < 0) {
                    cur.push(a.clone().lerp(p, (bound - ua) / (ub - ua)));
                    if (isIn) flush();
                    isIn = !isIn;
                }
            }
        }
        if (inside(us[i])) cur.push(p.clone());
    }
    flush();
    return out;
}

/**
 * World-space (affine-safe, Newell) normal of a face's simple outer
 * loop, or `null` when degenerate. Chord-fidelity for ruled faces —
 * good enough to orient the section line (the traces themselves come
 * from the tessellated edge crossings).
 */
function faceWorldNormal(
    mesh: HalfEdgeMesh,
    face: Face,
    worldMatrix: Matrix4,
): Vector3 | null {
    let loop: HalfEdge[];
    try {
        loop = mesh.getFaceHalfEdges(face);
    } catch {
        return null;
    }
    if (loop.length < 3) return null;
    const pts = loop.map((he) => he.vertex.position.clone().applyMatrix4(worldMatrix));
    const normal = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        normal.x += (a.y - b.y) * (a.z + b.z);
        normal.y += (a.z - b.z) * (a.x + b.x);
        normal.z += (a.x - b.x) * (a.y + b.y);
    }
    // ADR-083's degenerate-area floor, relative to the loop's own extent, so
    // a small face has a normal at any model size.
    return normal.lengthSq() <= degenerateLoopAreaFloorSq(pts) ? null : normal.normalize();
}

/**
 * Split a world polyline into contiguous runs by cut-region membership,
 * inserting exact interpolated points at every region boundary crossed.
 * A segment jumping two regions (below-band → above-band in one hop)
 * splits at BOTH boundaries in order. Points within `band` (default
 * {@link CUT_DEPTH_EPS}, the band at unit size; the projection passes
 * its size's) of a boundary belong to the boundary's `'cut'`-side region
 * per {@link classifyDepth} (inclusive-toward-cut).
 *
 * Exported for the degenerate-case test battery; production consumption
 * is via {@link projectMeshesToPlane}.
 * @internal
 */
export function splitPolylineByDepth(
    points: readonly Vector3[],
    depths: readonly number[],
    cut: CutConvention,
    band = CUT_DEPTH_EPS,
): PolylineRun[] {
    const { boundaries, classes } = cutRegions(cut);

    // Region index of a depth, honoring the classifier's inclusive-
    // toward-cut boundary posture. For halfspace, a depth within the band of
    // the plane classifies 'cut' — a class outside the region table — so
    // an all-in-plane polyline is special-cased to one 'cut' run.
    const regionOf = (s: number): number => {
        for (let b = 0; b < boundaries.length; b++) {
            if (s < boundaries[b] - band) return b;
            if (s <= boundaries[b] + band) {
                // On boundary b: side with the 'cut' class wins; if
                // neither neighbor is 'cut' (halfspace, range), take a
                // kept side — the lower first — so a touching endpoint
                // isn't clipped (the classifier keeps a point on a limit).
                if (classes[b] === 'cut') return b;
                if (classes[b + 1] === 'cut') return b + 1;
                if (classes[b] === 'removed' && classes[b + 1] !== 'removed') return b + 1;
                return b;
            }
        }
        return boundaries.length;
    };

    const onCut = cutPlaneDepth(cut);
    if (cut.kind !== 'slab' && depths.every((s) => Math.abs(s - onCut) <= band)) {
        return [{ cls: 'cut', points: points.map((p) => p.clone()), depths: [...depths] }];
    }

    const runs: PolylineRun[] = [];
    let cls = classes[regionOf(depths[0])];
    let run: PolylineRun = { cls, points: [points[0].clone()], depths: [depths[0]] };

    for (let i = 1; i < points.length; i++) {
        const r0 = regionOf(depths[i - 1]);
        const r1 = regionOf(depths[i]);
        if (r1 === r0) {
            run.points.push(points[i].clone());
            run.depths.push(depths[i]);
            continue;
        }
        // Cross every boundary between r0 and r1, in travel order.
        const step = r1 > r0 ? 1 : -1;
        for (let r = r0; r !== r1; r += step) {
            const b = step > 0 ? boundaries[r] : boundaries[r - 1];
            const s0 = depths[i - 1];
            const s1 = depths[i];
            const t = (b - s0) / (s1 - s0);
            const crossing = points[i - 1].clone().lerp(points[i], t);
            run.points.push(crossing);
            run.depths.push(b);
            runs.push(run);
            cls = classes[r + step];
            run = { cls, points: [crossing.clone()], depths: [b] };
        }
        run.points.push(points[i].clone());
        run.depths.push(depths[i]);
    }
    runs.push(run);

    // Merge adjacent same-class runs (a boundary-grazing polyline can
    // re-enter its region) and drop degenerate single-point runs.
    const merged: PolylineRun[] = [];
    for (const r of runs) {
        const last = merged[merged.length - 1];
        if (last && last.cls === r.cls) {
            // First point of r duplicates last point of last.
            last.points.push(...r.points.slice(1));
            last.depths.push(...r.depths.slice(1));
        } else {
            merged.push(r);
        }
    }
    return merged.filter((r) => r.points.length >= 2);
}
