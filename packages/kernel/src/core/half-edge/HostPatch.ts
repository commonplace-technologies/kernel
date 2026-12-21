/**
 * ADR-026 4c-3a — the `host-patch` implementation. It rides in the
 * developed-arc evaluator's lazy chunk (`DevelopedArcTrim.ts` imports it
 * into `DEVELOPED_ARC_IMPL.hostPatch`), off the first-paint path; see
 * `HostPatchCore.ts` for the load contract and the fallbacks used while
 * it loads.
 *
 * - Validator rule 18 (`validateHostPatchFaces`).
 * - The ADR-043 policy (`policies/HostPatchPolicy.ts`).
 * - The render path: a curved rail host's trimmed grid in its seam-shifted
 *   frame, with every rim edge's frame `(u, v)` published beside its
 *   vertex indices, and a `host-patch` face triangulated on that same
 *   grid from those same rim samples — so host and patch share every rim
 *   point by index.
 * @internal
 */
import { railHostOf } from './RailHostView';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails, isRuledChain } from './FaceSurface';
import { ruledVertexNormal } from './RuledSurface';
import type { UvPoint } from '../math/RuledStripTrim';
import { isGridKind } from './GridCarrier';
import { isSurfaceTrim } from './EdgeCurve';
import { projectPointToRuledUV } from './PointLocation';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { RimSampler } from './RimSampler';
import { meshRule } from './SamplingRule';
import { OWN_SIZE_DEVIATION, surfaceSize } from './RenderDeviation';
import { booleanBandFor, withBooleanBand, type BooleanBand } from './BooleanScale';
import { faceSamplingKey, keepDrawing, keptDrawing, tapedSampler, type SamplerTape } from './SamplerTape';
import { sampleCoreFace } from './MeshGLEmit';
import {
    type HostPatchImpl,
    type HostPatchViewportFill,
    isHoledCurvedRailWall,
    isTrimRailWall, needsGridPatchFill } from './HostPatchCore';
import { analyzeHostPatchEdit } from './policies/HostPatchPolicy';
import { halfEdgesOfEdge, runsSameWay } from './RadialRingCore';
import { COMPOSER_WELD_REL, HOST_PATCH_LINE_REL } from '../math/tolerances/halfEdge';
import { surfaceTrimRulingTolerance } from './MeshSurfaceTrimEdges';

// ─── Validator rule 18 ───────────────────────────────────────────

/**
 * Rule 18 tolerance floor (world units) for a straight `line` edge on a
 * `host-patch` boundary to count as lying on the host — it must be a
 * ruling, or a chord within authoring's ruling floor
 * (`HalfEdgeMesh.surfaceTrimRulingTolerance`, `1e-6` of the host's
 * extent since ADR-083 Wave 1) of the wall. Ten times that floor absorbs
 * the rail-pair inverse's own noise; the relative term (a fraction of the
 * host's corner extent) keeps building-scale hosts honest.
 */
const HOST_PATCH_LINE_RULING_FACTOR = 10;
const HOST_PATCH_LINE_REL_TOL = HOST_PATCH_LINE_REL;

/** Chord parameters rule 18 probes on a straight boundary edge. */
const HOST_PATCH_LINE_PROBES = [0.25, 0.5, 0.75] as const;
/** Points read along a curved patch edge that is not a surface-trim. */
const HOST_PATCH_CURVE_SAMPLES = 16;
/** Edge kinds a patch at offset 0 may carry when they lie on its host: a ruling, or a cut across it. */
const ON_HOST_KINDS: ReadonlySet<string> = new Set(['line', 'arc', 'ellipse', 'surface-intersection']);

/** A trim's normal offset; `SurfaceTrim.offset` is optional (4c-2) and
 * absent means 0. Read structurally so this compiles before and after. */
function surfaceTrimOffset(trim: object): number {
    const o = (trim as { offset?: unknown }).offset;
    return typeof o === 'number' ? o : 0;
}

/**
 * 18. `host-patch` faces (ADR-026 §4c.7). A `host-patch` face is the
 * region of its rail host's surface `S(u, v) + offset·N` bounded by its
 * loops; it references the host by id, like `SurfaceTrim`. Checks:
 *
 *   (a) `hostFaceId` resolves to a face in the mesh, and is not the
 *       patch itself;
 *   (b) no chain — the host is not itself a `host-patch`;
 *   (c) the host exposes a rail pair (`ruled` / `developable-bezier`);
 *   (d) `offset` is finite;
 *   (e) every boundary half-edge (outer AND inner loops) lies on that
 *       host: a `surface-trim` must name the same host with the same
 *       offset; a straight `line` is admitted only at `offset = 0` and
 *       only when it lies on the host surface (a ruling — the vertical
 *       sides of a Phase 4 window pane); any other curve kind is an
 *       error.
 *
 * (e)'s `line` admission is a deliberate widening of the ADR's "all
 * boundary edges are trims" wording: authoring keeps a chord that lies
 * on the wall as an exact `LineCurve` (§Decision 3), so the Phase 4
 * rectangular pane — the case the Q8 retro-apply re-tags — is bounded by
 * two trims and two rulings.
 * @internal
 */
export function validateHostPatchFaces(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    for (const [fid, face] of mesh.faces) {
        const s = face.surface;
        if (s.kind !== 'host-patch') continue;
        const realHost = mesh.faces.get(s.hostFaceId);
        // ADR-026 §G slice 3 — a `trimmed-rail` host is read through its
        // rail view.
        const host = realHost && realHost !== face ? railHostOf(realHost) ?? realHost : realHost;
        if (!host || realHost === face) {
            errors.push(
                `Face ${fid}: host-patch hostFaceId ${s.hostFaceId} ` +
                (host ? 'names the patch itself' : 'does not resolve to a face in the mesh (dangling host reference)'),
            );
            continue;
        }
        if (host.surface.kind === 'host-patch') {
            errors.push(
                `Face ${fid}: host-patch host ${s.hostFaceId} is itself a host-patch — ` +
                `patches must name the rail host directly (no chains)`,
            );
            continue;
        }
        if (!hasRails(host.surface)) {
            errors.push(
                `Face ${fid}: host-patch host ${s.hostFaceId} has surface kind ` +
                `'${host.surface.kind}', which exposes no rail pair`,
            );
            continue;
        }
        if (!Number.isFinite(s.offset)) {
            errors.push(`Face ${fid}: host-patch offset ${s.offset} is not finite`);
            continue;
        }
        const heads = face.outerLoop ? [face.outerLoop, ...face.innerLoops] : [...face.innerLoops];
        let hostScale = -1;
        const cap = mesh.halfEdges.size + 1;
        for (const head of heads) {
            let h: HalfEdge = head;
            let steps = 0;
            do {
                const c = h.curve;
                if (isSurfaceTrim(c)) {
                    if (c.hostFaceId !== s.hostFaceId) {
                        errors.push(
                            `Face ${fid}: host-patch boundary half-edge ${h.id} is a surface-trim ` +
                            `on host ${c.hostFaceId}, not the patch's host ${s.hostFaceId}`,
                        );
                    } else if (surfaceTrimOffset(c) !== s.offset) {
                        errors.push(
                            `Face ${fid}: host-patch boundary half-edge ${h.id} trim offset ` +
                            `${surfaceTrimOffset(c)} != patch offset ${s.offset}`,
                        );
                    }
                } else if (ON_HOST_KINDS.has(c.type) && s.offset === 0 && h.twin) {
                    if (hostScale < 0) hostScale = scaleFor(mesh.getFaceVertices(host, 'outer').map((v) => v.position));
                    const tol = Math.max(
                        HOST_PATCH_LINE_RULING_FACTOR * surfaceTrimRulingTolerance(mesh, host),
                        HOST_PATCH_LINE_REL_TOL * hostScale,
                    );
                    const [a, b] = [h.twin.vertex.position, h.vertex.position];
                    // A line is read at its probes; a conic or a face × face curve (a
                    // cut across a decal, `BandFeatureCut.ts`) along its own samples.
                    const probes = c.type === 'line'
                        ? HOST_PATCH_LINE_PROBES.map((t) => new Vector3().lerpVectors(a, b, t))
                        : sampleHalfEdgeUniform(h, HOST_PATCH_CURVE_SAMPLES, mesh);
                    let worst = 0;
                    for (const p of probes) {
                        const uv = projectPointToRuledUV(p, host);
                        worst = Math.max(worst, uv ? Math.sqrt(uv.distSq) : Infinity);
                    }
                    if (!(worst <= tol)) {
                        errors.push(
                            `Face ${fid}: host-patch boundary half-edge ${h.id} is a ${c.type === 'line' ? 'straight line' : c.type} ` +
                            `${worst.toExponential(2)} off host ${s.hostFaceId} (tol ${tol.toExponential(2)}) — ` +
                            (c.type === 'line' ? 'a straight patch edge must be a ruling of the host' : 'a patch edge that is not a surface-trim must lie on the host'),
                        );
                    }
                } else if (h.twin) {
                    errors.push(
                        `Face ${fid}: host-patch boundary half-edge ${h.id} has curve kind ` +
                        `'${c.type}'${c.type === 'line' ? ` at offset ${s.offset}` : ''}, which does not ` +
                        `lie on host ${s.hostFaceId} — patch edges must be surface-trims on the host ` +
                        `(or, at offset 0, rulings of it)`,
                    );
                }
                if (!h.next || ++steps > cap) break;
                h = h.next;
            } while (h !== head);
        }
    }
    return errors;
}

// ─── Render path ─────────────────────────────────────────────────

// ---------------------------------------------------------------------------
// ADR-026 4c-3a — rail-host grid record, rim rings, and host-patch emission
// ---------------------------------------------------------------------------





// ---------------------------------------------------------------------------
// ADR-026 4c-3c — the on-screen renderer's fill
// ---------------------------------------------------------------------------

/**
 * The viewport fill for a mesh {@link meshNeedsGridFill} admits: its
 * host-patch faces and their rail hosts, every holed curved rail wall with
 * no patch (an erased pane), every grid-kind and trimmed face, and, drawn
 * from the same rim samples, every other face but the ruled strips.
 *
 * **Not a second emitter.** It runs the composer's own conversion
 * (`halfEdgeToMeshGL`, the tessellation core) over just those faces
 * and de-indexes the result, so the screen draws exactly the triangles the
 * composer / export path emits: the patch on its host's `u`-grid in the
 * host's seam-shifted frame, the host trimmed around it, and the two
 * sharing every rim sample by index. Same density and tolerance as the
 * composer (each curve at its own render deviation, `RenderDeviation.ts`),
 * so nothing needed parameterizing.
 *
 * A face the conversion filled over holes it could not trim is left out,
 * and keeps the viewport's own path.
 *
 * Normals are per-triangle, from the winding (the viewport's ruled strip
 * is flat-shaded per quad the same way), but on a rational patch, which
 * its own strip drew smooth. Every curved edge of a face drawn here is
 * inked along the samples its faces were cut along.
 */
function viewportFill(mesh: HalfEdgeMesh): HostPatchViewportFill | null {
    const filter = new Set<string>();
    const patches: Face[] = [];
    const holedWalls: Face[] = [];
    const trimmed: Face[] = [];
    for (const f of mesh.faces.values()) {
        const s = f.surface;
        // ADR-026 4c-7 — a bump wall is framed on its host's grid too, and
        // its two rims are overlaid from the shared samples.
        const wallHost = isTrimRailWall(f) && hasRails(s) && isSurfaceTrim(s.railA.curve)
            ? s.railA.curve.hostFaceId : null;
        if (s.kind === 'trimmed-rail') {
            // ADR-026 §G — drawn on its own surface's grid, every loop
            // overlaid from the shared rim samples.
            filter.add(f.id);
            trimmed.push(f);
            continue;
        }
        if (needsGridPatchFill(f)) {
            // ADR-108 K4 — a region of a grid surface: on its own cells.
            filter.add(f.id);
            continue;
        }
        if (s.kind !== 'host-patch' && !wallHost) {
            // A holed curved wall with no patch in it (an erased pane): the
            // trimmed grid, not the viewport's flat earcut, which chords the
            // interior and collapses a closed band.
            if (isHoledCurvedRailWall(mesh, f)) {
                filter.add(f.id);
                holedWalls.push(f);
            }
            continue;
        }
        patches.push(f);
        filter.add(f.id);
        const host = mesh.faces.get(s.kind === 'host-patch' ? s.hostFaceId : wallHost!);
        if (host && host !== f && hasRails(host.surface)) filter.add(host.id);
    }
    // Plan 2026-11-24 T5: every other face is drawn from the same rim
    // samples, or the edges it shares with the faces above open into
    // T-junctions (the core splits a grid face's rims where its cells
    // cross them, and samples a patch's rims once for both sides). A
    // ruled strip too: its fill says its layout (`ruling`), from which the
    // viewport draws its curvature ramp and rulings.
    let gridKind = false;
    for (const f of mesh.faces.values()) if (isGridKind(f.surface.kind)) { gridKind = true; break; }
    if (filter.size === 0 && !gridKind) return null;
    for (const f of mesh.faces.values()) filter.add(f.id);

    const band = booleanBandFor([mesh]);
    return withBooleanBand(band, () => drawFromCore(mesh, filter, [...patches, ...holedWalls, ...trimmed], band));
}

/**
 * The point each sample of a rim polyline is drawn at: a run of samples
 * closer than `weld` one to the next is one point (a face's sampler may
 * drop one of them as a sliver, its neighbor keep it), the run's end
 * when it reaches one (a model vertex stays put), else its least point
 * by coordinates, so the face on either side of the rim, reading it
 * either way, picks the same.
 */
function rimRepresentatives(poly: readonly Vector3[], weld: number): Vector3[] {
    const reps = poly.slice();
    const less = (a: Vector3, b: Vector3): boolean => a.x !== b.x ? a.x < b.x : a.y !== b.y ? a.y < b.y : a.z < b.z;
    let start = 0;
    for (let k = 1; k <= poly.length; k++) {
        if (k < poly.length && poly[k].distanceTo(poly[k - 1]) < weld) continue;
        if (k - start > 1) {
            const last = poly.length - 1;
            let rep: Vector3;
            if (start === 0 && k - 1 === last) rep = less(poly[0], poly[last]) ? poly[0] : poly[last];
            else if (start === 0) rep = poly[0];
            else if (k - 1 === last) rep = poly[last];
            else {
                rep = poly[start];
                for (let j = start + 1; j < k; j++) if (less(poly[j], rep)) rep = poly[j];
            }
            for (let j = start; j < k; j++) reps[j] = rep;
        }
        start = k;
    }
    return reps;
}

/**
 * A face's triangles (indices into `P`) with its outline on its rims: an
 * outline point that is not a rim sample (a cell line the face's sampler
 * crossed a hair from a vertex, where the rim split mints no point, NIST
 * FTC 10) is moved to the nearer rim sample beside it on the outline, so
 * the face across, which has only the rim samples, meets it edge for
 * edge. Triangles folded to a segment are dropped.
 */
function ontoRims(tris: readonly number[], isRim: (i: number) => boolean, P: readonly Vector3[]): number[] {
    const out: number[] = [];
    const keep = (a: number, b: number, c: number) => {
        if (a !== b && b !== c && a !== c) out.push(a, b, c);
    };
    for (let t = 0; t + 2 < tris.length; t += 3) keep(tris[t], tris[t + 1], tris[t + 2]);
    // Every point on a rim (a flat face, most strips): nothing to move.
    if (out.every(isRim)) return out;
    for (let pass = 0; pass < 4; pass++) {
        const used = new Set<string>();
        for (let t = 0; t < out.length; t += 3) for (let k = 0; k < 3; k++) used.add(`${out[t + k]}>${out[t + (k + 1) % 3]}`);
        // The outline: edges whose reverse no triangle uses.
        const along = new Map<number, number[]>();
        for (let t = 0; t < out.length; t += 3) {
            for (let k = 0; k < 3; k++) {
                const a = out[t + k], b = out[t + (k + 1) % 3];
                if (used.has(`${b}>${a}`)) continue;
                for (const [x, y] of [[a, b], [b, a]]) {
                    const list = along.get(x);
                    if (list) list.push(y);
                    else along.set(x, [y]);
                }
            }
        }
        const moved = new Map<number, number>();
        for (const [x, beside] of along) {
            if (isRim(x)) continue;
            let best = -1;
            for (const y of beside) if (isRim(y) && (best < 0 || P[y].distanceTo(P[x]) < P[best].distanceTo(P[x]))) best = y;
            if (best >= 0) moved.set(x, best);
        }
        if (moved.size === 0) break;
        const before = out.splice(0);
        for (let t = 0; t + 2 < before.length; t += 3) {
            const m = (i: number) => moved.get(i) ?? i;
            keep(m(before[t]), m(before[t + 1]), m(before[t + 2]));
        }
    }
    return out;
}

/**
 * An unholed ruled strip's layout as the core drew it, `triangles`
 * triangles: its rail samples `a`, `b` (both from the same end), its
 * `columns` cells along them and `rows` across, and the surface's normal
 * at a point drawn at `(u, v)` on a column (`null` off one). `null` when
 * the triangles are not two a cell (a strip whose rail the face across
 * split between its samples is zipped by `u`).
 */
function stripLayout(face: Face, sampler: RimSampler, triangles: number): {
    columns: number;
    rows: number;
    smooth: boolean;
    normalAt: (uv: UvPoint | null, cell: Vector3) => Vector3 | null;
} | null {
    if (!hasRails(face.surface)) return null;
    const a = sampler.polylineOf(face.surface.railA);
    const b = sampler.polylineOf(face.surface.railB).slice().reverse();
    const N = a.length;
    if (N < 2 || b.length !== N) return null;
    const rowLines = sampler.rowsOf(face);
    const rows = rowLines ? rowLines.length - 1 : 1;
    if (triangles !== 2 * (N - 1) * rows) return null;
    return {
        columns: N - 1,
        rows,
        smooth: !isRuledChain(face.surface),
        normalAt: (uv, cell) => {
            if (!uv) return null;
            const i = Math.round(uv[0] * (N - 1));
            if (i / (N - 1) !== uv[0]) return null;
            return ruledVertexNormal(a, b, i, uv[1], cell);
        },
    };
}

/** Each rim's polyline in the last fill drawn. */
const keptRims = new WeakMap<HalfEdge, Vector3[]>();

/** One face's drawing in a viewport fill. */
type FaceFill = HostPatchViewportFill['faces'] extends Map<string, infer V> ? V : never;

/**
 * Each face of `filter` drawn from the tessellation core, face by face
 * (`sampleCoreFace`, routed as every emitter routes it), off one rim
 * sampler, so two faces put the same points on the edge they share; and
 * the rims to ink: every loop of the `overlaid` faces, every curved edge
 * of a face drawn. A face filled over holes it could not trim is left out
 * (the viewport keeps its own path for it).
 */
function drawFromCore(mesh: HalfEdgeMesh, filter: ReadonlySet<string>, overlaid: readonly Face[], band: BooleanBand): HostPatchViewportFill {
    const sampler = new RimSampler(mesh, meshRule(OWN_SIZE_DEVIATION));
    const faces: HostPatchViewportFill['faces'] = new Map();
    const rimPolylines: HostPatchViewportFill['rimPolylines'] = new Map();
    const loopsOf = (face: Face): HalfEdge[][] => {
        const loops = [mesh.getFaceEdges(face, 'outer')];
        for (let li = 0; li < face.innerLoops.length; li++) loops.push(mesh.getFaceEdges(face, li));
        return loops;
    };
    const drawnIds = new Set<string>();
    const e1 = new Vector3();
    const e2 = new Vector3();
    const n = new Vector3();
    let modelSize = 0;
    for (const id of filter) {
        const face = mesh.faces.get(id);
        if (face) modelSize = Math.max(modelSize, surfaceSize(face));
    }
    const quant = 1 / (COMPOSER_WELD_REL * (modelSize > 0 ? Math.min(1, modelSize) : 1));
    const build = `${quant},${band.chord},${band.zeroCross}`;
    // One face drawn off `sampler` (`null`: left to the viewport's own path).
    const drawOne = (face: Face, sampler: RimSampler): FaceFill | null => {
        const one = sampleCoreFace(mesh, face, sampler);
        // A holed face whose holes would not trim came out FILLED: the
        // viewport keeps its own path for it.
        if (!one || one.holeFilled) return null;
        // The rim samples are the face's points on its rims, exactly as
        // its neighbors have them. A point of the face's own sampler
        // within the weld of a rim sample (a grid node the rim passes
        // through) is that sample, as the core's whole-mesh weld makes it
        // (`COMPOSER_WELD_REL` of the model's size).
        const P: Vector3[] = [];
        const exact = new Map<string, number>();
        const rimCells = new Map<string, number[]>();
        const cellOf = (p: Vector3): [number, number, number] => [Math.round(p.x * quant), Math.round(p.y * quant), Math.round(p.z * quant)];
        const exactIndex = (p: Vector3): [number, boolean] => {
            const key = `${p.x},${p.y},${p.z}`;
            const i = exact.get(key);
            if (i !== undefined) return [i, false];
            exact.set(key, P.length);
            P.push(p);
            return [P.length - 1, true];
        };
        const rimIndex = (p: Vector3): number => {
            const [i, added] = exactIndex(p);
            if (added) {
                const key = cellOf(p).join('|');
                const list = rimCells.get(key);
                if (list) list.push(i);
                else rimCells.set(key, [i]);
            }
            return i;
        };
        const weld = 1 / quant;
        const indexOf = (p: Vector3): number => {
            const known = exact.get(`${p.x},${p.y},${p.z}`);
            if (known !== undefined) return known;
            const [cx, cy, cz] = cellOf(p);
            let best = -1;
            let bestD = weld;
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
                for (const i of rimCells.get(`${cx + dx}|${cy + dy}|${cz + dz}`) ?? []) {
                    const d = P[i].distanceTo(p);
                    if (d <= bestD) {
                        bestD = d;
                        best = i;
                    }
                }
            }
            return best >= 0 ? best : exactIndex(p)[0];
        };
        // The slots on a model vertex: a rim's samples run from its
        // origin to the vertex it points at.
        const vertexAt = new Map<number, string>();
        const rimPoints = new Set<number>();
        for (const loop of loopsOf(face)) {
            for (const he of loop) {
                const poly = sampler.polylineOf(he);
                const reps = rimRepresentatives(poly, weld);
                for (let k = 0; k < poly.length; k++) {
                    const i = rimIndex(reps[k]);
                    rimPoints.add(i);
                    exact.set(`${poly[k].x},${poly[k].y},${poly[k].z}`, i);
                }
                if (poly.length > 0) vertexAt.set(rimIndex(reps[poly.length - 1]), he.vertex.id);
            }
        }
        const own = one.sampled.positions.map(indexOf);
        const raw = one.sampled.triangles;
        // An unholed ruled strip keeps every cell (two triangles each,
        // column by column, as its curvature ramp reads them), its points
        // all on its rails or its rows; any other face drops a triangle
        // folded to a segment and puts its outline on its rims.
        const strip = one.route === 'strip' && face.innerLoops.length === 0 ? stripLayout(face, sampler, raw.length / 3) : null;
        const T = strip ? raw.map((i) => own[i]) : ontoRims(raw.map((i) => own[i]), (i) => rimPoints.has(i), P);
        // A rational patch is drawn smooth, each point's normal the
        // area-weighted average of the face's triangles there, as its own
        // strip drew it (ADR-028 R4); every other face flat, per triangle.
        const smooth = face.surface.kind === 'rational-bezier-bicubic-patch' ? P.map(() => new Vector3()) : null;
        const normals: Vector3[] = [];
        for (let t = 0; t + 2 < T.length; t += 3) {
            const a = P[T[t]], b = P[T[t + 1]], c = P[T[t + 2]];
            e1.subVectors(b, a);
            e2.subVectors(c, a);
            n.crossVectors(e1, e2);
            if (smooth) for (let k = 0; k < 3; k++) smooth[T[t + k]].add(n);
            const len = n.length();
            normals.push(len > 0 ? n.clone().divideScalar(len) : new Vector3(0, 0, 1));
        }
        const out: FaceFill = { positions: [] as number[], normals: [] as number[], corners: new Map<number, string>() };
        for (let t = 0; t + 2 < T.length; t += 3) {
            for (let k = 0; k < 3; k++) {
                const p = P[T[t + k]];
                const corner = vertexAt.get(T[t + k]);
                if (corner) out.corners!.set(out.positions.length / 3, corner);
                out.positions.push(p.x, p.y, p.z);
                const sum = smooth?.[T[t + k]];
                const sl = sum ? sum.length() : 0;
                // A strip between two curves carries the surface's own
                // normal at each point, as the viewport's strip did
                // (`ruledVertexNormal`); a ruled chain each cell's.
                const ruled = strip?.smooth ? strip.normalAt(one.sampled.uv[raw[t + k]], normals[t / 3]) : null;
                const m = ruled ?? (sum && sl > 0 ? sum.clone().divideScalar(sl) : normals[t / 3]);
                out.normals.push(m.x, m.y, m.z);
            }
        }
        if (strip) return { ...out, ruling: { columns: strip.columns, rows: strip.rows } };
        return out;
    };
    for (const id of filter) {
        const face = mesh.faces.get(id);
        if (!face) continue;
        // Kept from the last fill while every read the face's sampling
        // made of the sampler gives the same answer (`SamplerTape`).
        const key = faceSamplingKey(face, loopsOf(face), build);
        let out = keptDrawing<FaceFill>(face, key, sampler);
        if (out === undefined) {
            const tape: SamplerTape = [];
            out = drawOne(face, tapedSampler(sampler, tape));
            keepDrawing(face, key, tape, out);
        }
        if (!out) continue;
        drawnIds.add(id);
        faces.set(id, out);
    }

    // Rim overlay: every loop edge of a patch that came off the grid,
    // at the samples its faces were cut along (and its twin's).
    // The last fill's polyline for a half-edge while its points are the
    // same (the frame cache keeps the rim's drawing while it is the same
    // object).
    const polyOf = (he: HalfEdge, pts: readonly Vector3[]): Vector3[] => {
        const last = keptRims.get(he);
        if (last && last.length === pts.length && last.every((p, i) => p.x === pts[i].x && p.y === pts[i].y && p.z === pts[i].z)) return last;
        const fresh = pts.map((p) => p.clone());
        keptRims.set(he, fresh);
        return fresh;
    };
    for (const patch of overlaid) {
        if (!drawnIds.has(patch.id)) continue;
        // A patch overlays every loop; an unpatched holed wall its openings.
        const loops: HalfEdge[][] = patch.surface.kind === 'host-patch' || patch.surface.kind === 'trimmed-rail'
            || isTrimRailWall(patch)
            ? [mesh.getFaceEdges(patch, 'outer')]
            : [];
        for (let li = 0; li < patch.innerLoops.length; li++) loops.push(mesh.getFaceEdges(patch, li));
        for (const loop of loops) {
            for (const he of loop) {
                const pts = sampler.polylineOf(he);
                if (pts.length < 2) continue;
                rimPolylines.set(he.id, polyOf(he, pts));
                // Every other half of the rim's edge (ADR-110 phase 2): its
                // own samples when it has as many, else these, read its way.
                for (const x of halfEdgesOfEdge(he)) {
                    if (x === he) continue;
                    const own = sampler.polylineOf(x);
                    const mine = runsSameWay(x, he) ? pts : [...pts].reverse();
                    rimPolylines.set(x.id, polyOf(x, own.length === pts.length ? own : mine));
                }
            }
        }
    }
    // Plan 2026-11-24 T7: every other curved edge of a face drawn here is
    // inked along the samples its faces were cut along, so the line lies
    // on the triangles.
    for (const id of drawnIds) {
        const face = mesh.faces.get(id)!;
        for (const loop of loopsOf(face)) {
            for (const he of loop) {
                if (he.curve.type === 'line' || rimPolylines.has(he.id)) continue;
                const pts = sampler.polylineOf(he);
                if (pts.length >= 2) rimPolylines.set(he.id, polyOf(he, pts));
            }
        }
    }
    return { faces, rimPolylines };
}

// ---------------------------------------------------------------------------
// ADR-026 4c-7 — the Offset bump: lifted rims, the side wall, the cap
// ---------------------------------------------------------------------------

/** @internal */
export const HOST_PATCH_IMPL: HostPatchImpl = {
    validateHostPatchFaces,
    analyzeEdit: analyzeHostPatchEdit,
    viewportFill,
};
