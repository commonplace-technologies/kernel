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
import { WorkTooLarge, withWorkBudget } from '../WorkBudget';
import { meshWorkBudget } from './faceWorkBudget';
import { railHostOf } from './RailHostView';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails, isRuledChain } from './FaceSurface';
import { ruledVertexNormal } from './RuledSurface';
import type { UvPoint } from '../math/RuledStripTrim';
import { isSurfaceTrim } from './EdgeCurve';
import { projectPointToRuledUV } from './PointLocation';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { RimSampler } from './RimSampler';
import { meshRule } from './SamplingRule';
import { OWN_SIZE_DEVIATION, surfaceSize, type ChordDeviation } from './RenderDeviation';
import { booleanBandFor, withBooleanBand, type BooleanBand } from './BooleanScale';
import { faceSamplingKey, forgetDrawing, keepDrawing, keptDrawing, tapedSampler, type SamplerTape } from './SamplerTape';
import { sampleCoreFace } from './MeshGLEmit';
import { samplePlanarCorners } from './FaceSamplers';
import { coreFaceTriangles, faceLoops, isLocalFace } from './CoreFaceTriangles';
import { JournaledFace, JournaledHalfEdge, JournaledVertex } from './KernelJournal';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { FaceLoopCorruption } from './DegeneracyErrors';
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
 * The viewport fill (plan 2026-11-24 T5–T8): every face of the mesh drawn
 * from the tessellation core, off one rim sampler, so two faces put the
 * same points on the edge they share and the drawing has no T-junction
 * (the core splits a grid face's rims where its cells cross them, and
 * samples a patch's rims once for both sides). A ruled strip's fill says
 * its layout (`ruling`), from which the viewport draws its curvature ramp
 * and rulings. A face the core filled over holes it could not trim is
 * left out, and keeps the viewport's own path. `null` for a mesh with no
 * face.
 *
 * After an edit (`edit`: the journal's writes since the caller's last
 * fill, and that fill), only the faces the edit reached are drawn again,
 * and those whose drawing reads the sampler beyond their neighbors.
 */
function viewportFill(mesh: HalfEdgeMesh, edit?: FillEdit, deviation: ChordDeviation = OWN_SIZE_DEVIATION): HostPatchViewportFill | null {
    try {
        // The fill draws every curved face in one pass: a face's budget for each.
        return withWorkBudget(meshWorkBudget(mesh), () => drawMesh(mesh, edit, deviation));
    } catch (e) {
        // A face whose loop does not close, or a pass past its budget: no
        // fill, and the viewport's own path draws every other face, each
        // within its own budget (never take the renderer down).
        if (e instanceof FaceLoopCorruption || e instanceof WorkTooLarge) return null;
        throw e;
    }
}

function drawMesh(mesh: HalfEdgeMesh, edit: FillEdit | undefined, deviation: ChordDeviation): HostPatchViewportFill | null {
    const band = booleanBandFor([mesh]);
    // After an edit, only the faces it reached are read again.
    const side = edit ? sides.get(edit.last) : undefined;
    const reach = side && edit ? editReach(mesh, edit.written) : null;
    if (side && edit && reach) {
        sides.delete(edit.last);
        let moved = false;
        for (const f of reach) {
            const kind = mesh.faces.get(f.id) === f ? overlayKind(mesh, f) : null;
            if (kind === (side.kinds.get(f) ?? null)) continue;
            moved = true;
            if (kind === null) side.kinds.delete(f);
            else side.kinds.set(f, kind);
        }
        if (moved) side.overlaid = overlaidInOrder(mesh, side.kinds);
        return withBooleanBand(band, () => drawFromCore(mesh, band, deviation, side, edit.last, reach));
    }
    if (mesh.faces.size === 0) return null;
    const kinds = new Map<Face, OverlayKind>();
    for (const f of mesh.faces.values()) {
        const kind = overlayKind(mesh, f);
        if (kind !== null) kinds.set(f, kind);
    }
    const fresh: FillSide = {
        kinds, overlaid: overlaidInOrder(mesh, kinds), sizes: new Map(), modelSize: 0, build: '', reread: new Set(), inked: new Set(),
    };
    return withBooleanBand(band, () => drawFromCore(mesh, band, deviation, fresh, null, null));
}

/** What an edit since a caller's last fill wrote, and that fill. */
interface FillEdit {
    written: readonly unknown[];
    last: HostPatchViewportFill;
}

/** Which rims of a face are overlaid from the shared samples: a patch's, a holed wall's, a trimmed face's. */
type OverlayKind = 0 | 1 | 2;

function overlayKind(mesh: HalfEdgeMesh, f: Face): OverlayKind | null {
    const s = f.surface;
    // ADR-026 §G — a trimmed face is drawn on its own surface's grid,
    // every loop overlaid from the shared rim samples.
    if (s.kind === 'trimmed-rail') return 2;
    if (needsGridPatchFill(f)) return null;
    // ADR-026 4c-7 — a bump wall is framed on its host's grid too, and
    // its two rims are overlaid from the shared samples.
    const wallHost = isTrimRailWall(f) && hasRails(s) && isSurfaceTrim(s.railA.curve);
    if (s.kind === 'host-patch' || wallHost) return 0;
    // A holed curved wall with no patch in it (an erased pane): the
    // trimmed grid, not the viewport's flat earcut, which chords the
    // interior and collapses a closed band.
    return isHoledCurvedRailWall(mesh, f) ? 1 : null;
}

/** The overlaid faces: patches, then holed walls, then trimmed faces, each in the mesh's order. */
function overlaidInOrder(mesh: HalfEdgeMesh, kinds: ReadonlyMap<Face, OverlayKind>): Face[] {
    const out: Face[] = [];
    if (kinds.size === 0) return out;
    for (const kind of [0, 1, 2] as const) for (const f of mesh.faces.values()) if (kinds.get(f) === kind) out.push(f);
    return out;
}

/** What a fill keeps beside its faces for the next fill after an edit. */
interface FillSide {
    kinds: Map<Face, OverlayKind>;
    overlaid: Face[];
    /** Each face's size, and the largest, which sets the weld. */
    sizes: Map<Face, number>;
    modelSize: number;
    build: string;
    /**
     * The faces read again after every edit: their drawing may read the
     * sampler beyond their neighbors (any but a flat face among flat
     * faces), kept only while every read gives the same answer.
     */
    reread: Set<Face>;
    /** The faces drawn with a curved edge, inked along their samples. */
    inked: Set<Face>;
}

const sides = new WeakMap<HostPatchViewportFill, FillSide>();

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

/** A flat face's drawing from its corners, with what it was drawn from. */
const flatKept = new WeakMap<Face, {
    build: string;
    surface: object;
    loops: number;
    halves: HalfEdge[];
    /** Each half-edge's head vertex, by id: the drawing's corners name them. */
    heads: string[];
    at: number[];
    drawn: FaceFill | null;
}>();

/** Each rim's polyline in the last fill drawn. */
const keptRims = new WeakMap<HalfEdge, Vector3[]>();

/** One face's drawing in a viewport fill. */
type FaceFill = HostPatchViewportFill['faces'] extends Map<string, infer V> ? V : never;

/**
 * Every face drawn from the tessellation core, face by face
 * (`sampleCoreFace`, routed as every emitter routes it), off one rim
 * sampler, so two faces put the same points on the edge they share; and
 * the rims to ink: every loop of the overlaid faces, every curved edge
 * of a face drawn. A face filled over holes it could not trim is left out
 * (the viewport keeps its own path for it). After an edit (`last`, the
 * fill before it, and `reach`, the faces it reached), the faces it did not
 * reach keep their drawings: a flat face among flat faces unread, any
 * other while its reads of the sampler give the same answers.
 */
function drawFromCore(
    mesh: HalfEdgeMesh, band: BooleanBand, deviation: ChordDeviation,
    side: FillSide, last: HostPatchViewportFill | null, reach: ReadonlySet<Face> | null,
): HostPatchViewportFill {
    // Built when a face needs it: a flat face among flat faces does not.
    let built: RimSampler | null = null;
    const samplerNow = (): RimSampler => (built ??= new RimSampler(mesh, meshRule(deviation)));
    const rimPolylines: HostPatchViewportFill['rimPolylines'] = new Map();
    const loopsOf = (face: Face): HalfEdge[][] => faceLoops(mesh, face);
    const e1 = new Vector3();
    const e2 = new Vector3();
    const n = new Vector3();
    // The weld is a fraction of the largest face; a face no edit reached
    // is the size it was.
    const { sizes } = side;
    let modelSize = side.modelSize;
    if (last && reach) {
        let shrank = false;
        for (const f of reach) {
            const was = sizes.get(f);
            const alive = mesh.faces.get(f.id) === f;
            const size = alive ? surfaceSize(f) : 0;
            if (alive) sizes.set(f, size);
            else sizes.delete(f);
            if (was === modelSize && size < modelSize) shrank = true;
            modelSize = Math.max(modelSize, size);
        }
        if (shrank) {
            modelSize = 0;
            for (const size of sizes.values()) modelSize = Math.max(modelSize, size);
        }
    } else {
        sizes.clear();
        modelSize = 0;
        for (const f of mesh.faces.values()) {
            const size = surfaceSize(f);
            sizes.set(f, size);
            modelSize = Math.max(modelSize, size);
        }
    }
    const quant = 1 / (COMPOSER_WELD_REL * (modelSize > 0 ? Math.min(1, modelSize) : 1));
    const build = `${quant},${band.chord},${band.zeroCross},${typeof deviation === 'number' ? deviation : `${deviation.cap},${deviation.fraction ?? 1}`}`;
    // A new weld or band redraws every face.
    const whole = !last || !reach || build !== side.build;
    side.modelSize = modelSize;
    side.build = build;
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
        // A flat face's triangles are wound by its outer loop's normal.
        if (one.route === 'planar') {
            out.wound = true;
            // Curved rails: as many rulings as the rail has samples.
            const s = face.surface;
            const along = hasRails(s) && (s.railA.curve.type !== 'line' || s.railB.curve.type !== 'line')
                ? sampler.polylineOf(s.railA).length - 1 : 0;
            withFlatGrain(face, out, along);
        }
        return out;
    };
    // Every face, or after an edit the faces it reached and those read again.
    const faces: HostPatchViewportFill['faces'] = whole ? new Map() : new Map(last!.faces);
    const changedFaces = new Set<string>();
    let todo: Iterable<Face>;
    if (whole) {
        side.reread.clear();
        side.inked.clear();
        todo = mesh.faces.values();
    } else {
        const again = new Set<Face>();
        for (const f of reach!) {
            if (mesh.faces.get(f.id) === f) again.add(f);
            else {
                if (faces.delete(f.id)) changedFaces.add(f.id);
                side.reread.delete(f);
                side.inked.delete(f);
            }
        }
        for (const f of side.reread) again.add(f);
        todo = again;
    }
    // A flat face among flat faces is drawn from its corners, as the
    // sampler would draw it (each edge sampled at its two ends), when no
    // edge is shorter than the weld and no triangle folds.
    const drawFlat = (face: Face, loops: readonly (readonly HalfEdge[])[]): FaceFill | null | undefined => {
        for (const loop of loops) {
            for (const he of loop) {
                const from = he.twin?.vertex;
                if (!from || from.position.distanceTo(he.vertex.position) < weld) return undefined;
            }
        }
        // Kept while the face has the same surface, half-edges and corners
        // (a mesh the journal cannot follow redraws every face each frame).
        // A corner is its vertex as well as its place: an edit can seat a
        // half-edge on a new vertex where the old one stood, and the
        // drawing names its corners' vertices.
        const at: number[] = [];
        const halves: HalfEdge[] = [];
        const heads: string[] = [];
        for (const loop of loops) {
            for (const he of loop) {
                halves.push(he);
                heads.push(he.vertex.id);
                at.push(he.vertex.position.x, he.vertex.position.y, he.vertex.position.z);
            }
        }
        const hit = flatKept.get(face);
        if (hit && hit.build === build && hit.surface === face.surface && hit.loops === loops.length
            && hit.halves.length === halves.length && hit.halves.every((h, i) => h === halves[i])
            && hit.heads.every((id, i) => id === heads[i])
            && hit.at.every((x, i) => x === at[i])) return hit.drawn;
        const drawn = drawCorners(face, loops);
        if (drawn !== undefined) flatKept.set(face, { build, surface: face.surface, loops: loops.length, halves, heads, at, drawn });
        return drawn;
    };
    const drawCorners = (face: Face, loops: readonly (readonly HalfEdge[])[]): FaceFill | null | undefined => {
        const one = samplePlanarCorners(mesh, face);
        if (!one) return null;
        const { positions: P, triangles: T } = one;
        const out: FaceFill = { positions: [], normals: [], corners: new Map<number, string>(), wound: true };
        // By place, as the sampler names them (`vertexAt`, the last of a
        // loop's vertices at a place): a loop through one place twice on
        // two vertices (a notch whose tip is on the outline's corner)
        // names that corner once, the same in both drawings.
        const vertexOf = new Map<string, string>();
        const place = (p: Vector3): string => `${p.x},${p.y},${p.z}`;
        for (const loop of loops) for (const he of loop) vertexOf.set(place(he.vertex.position), he.vertex.id);
        for (let t = 0; t + 2 < T.length; t += 3) {
            const a = P[T[t]], b = P[T[t + 1]], c = P[T[t + 2]];
            if (a.equals(b) || b.equals(c) || a.equals(c)) return undefined;
            e1.subVectors(b, a);
            e2.subVectors(c, a);
            n.crossVectors(e1, e2);
            const len = n.length();
            const m = len > 0 ? n.divideScalar(len) : n.set(0, 0, 1);
            for (const p of [a, b, c]) {
                out.corners!.set(out.positions.length / 3, vertexOf.get(place(p))!);
                out.positions.push(p.x, p.y, p.z);
                out.normals.push(m.x, m.y, m.z);
            }
        }
        return withFlatGrain(face, out);
    };
    const weld = 1 / quant;
    for (const face of todo) {
        const loops = loopsOf(face);
        const local = isLocalFace(mesh, face, loops);
        let out = local ? drawFlat(face, loops) : undefined;
        if (out !== undefined) {
            // No read of the sampler made it: the drawing a tape kept, if
            // any, is not this one.
            forgetDrawing(face);
            if (KERNEL_SELF_CHECKS) sameDrawing(face, out, drawOne(face, samplerNow()));
        } else {
            // Kept from the last fill while every read the face's sampling
            // made of the sampler gives the same answer (`SamplerTape`).
            const key = faceSamplingKey(face, loops, build);
            const sampler = samplerNow();
            out = keptDrawing<FaceFill>(face, key, sampler);
            if (out === undefined) {
                const tape: SamplerTape = [];
                out = drawOne(face, tapedSampler(sampler, tape));
                keepDrawing(face, key, tape, out);
            }
        }
        // A drawing the same as the last fill's is that one (the frame
        // keeps a face whose drawing is the same object).
        const was = whole ? undefined : last!.faces.get(face.id);
        if (out && was && out !== was && sameFill(was, out)) out = was;
        // A flat face among flat faces reads only its corners: kept until
        // an edit reaches it.
        if (out && local) side.reread.delete(face);
        else side.reread.add(face);
        if (out && loops.some((loop) => loop.some((he) => he.curve.type !== 'line'))) side.inked.add(face);
        else side.inked.delete(face);
        if ((faces.get(face.id) ?? null) !== out) changedFaces.add(face.id);
        if (out) faces.set(face.id, out);
        else faces.delete(face.id);
    }
    if (KERNEL_SELF_CHECKS && !whole) {
        // Every face the edit did not reach draws as it did.
        for (const face of mesh.faces.values()) {
            if (reach!.has(face) || side.reread.has(face)) continue;
            sameDrawing(face, faces.get(face.id) ?? null, drawOne(face, samplerNow()));
        }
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
    for (const patch of side.overlaid) {
        if (!faces.has(patch.id)) continue;
        // A patch overlays every loop; an unpatched holed wall its openings.
        const loops: HalfEdge[][] = patch.surface.kind === 'host-patch' || patch.surface.kind === 'trimmed-rail'
            || isTrimRailWall(patch)
            ? [mesh.getFaceEdges(patch, 'outer')]
            : [];
        for (let li = 0; li < patch.innerLoops.length; li++) loops.push(mesh.getFaceEdges(patch, li));
        for (const loop of loops) {
            for (const he of loop) {
                const pts = samplerNow().polylineOf(he);
                if (pts.length < 2) continue;
                rimPolylines.set(he.id, polyOf(he, pts));
                // Every other half of the rim's edge (ADR-110 phase 2): its
                // own samples when it has as many, else these, read its way.
                for (const x of halfEdgesOfEdge(he)) {
                    if (x === he) continue;
                    const own = samplerNow().polylineOf(x);
                    const mine = runsSameWay(x, he) ? pts : [...pts].reverse();
                    rimPolylines.set(x.id, polyOf(x, own.length === pts.length ? own : mine));
                }
            }
        }
    }
    // Plan 2026-11-24 T7: every other curved edge of a face drawn here is
    // inked along the samples its faces were cut along, so the line lies
    // on the triangles.
    for (const face of side.inked) {
        if (!faces.has(face.id)) continue;
        for (const loop of loopsOf(face)) {
            for (const he of loop) {
                if (he.curve.type === 'line' || rimPolylines.has(he.id)) continue;
                const pts = samplerNow().polylineOf(he);
                if (pts.length >= 2) rimPolylines.set(he.id, polyOf(he, pts));
            }
        }
    }
    const fill: HostPatchViewportFill = { faces, rimPolylines };
    if (!whole) {
        const from = last!;
        const changedRims = new Set<string>();
        for (const [id, poly] of rimPolylines) if (from.rimPolylines.get(id) !== poly) changedRims.add(id);
        for (const id of from.rimPolylines.keys()) if (!rimPolylines.has(id)) changedRims.add(id);
        fill.changed = { from, faces: changedFaces, rims: changedRims };
        // A frame compares only the newest fill's `from` with the fill it
        // drew last, so the older fill's own link is read no more: cut,
        // or every fill of a session stays reachable from the newest
        // (#1792).
        delete from.changed;
    }
    sides.set(fill, side);
    return fill;
}

/**
 * A flat face with rails (ADR-003: every quad has them; ADR-004: they carry
 * its grain) drawn as a plane keeps its grain in the curvature view: one
 * row of `along` cells along its rails (by default its triangles two to a
 * cell), its curvature zero throughout.
 */
function withFlatGrain(face: Face, out: FaceFill, along = 0): FaceFill {
    if (!hasRails(face.surface) || face.innerLoops.length > 0) return out;
    out.ruling = { columns: Math.max(1, along || Math.ceil(out.positions.length / 18)), rows: 1 };
    return out;
}

/** Whether two drawings of a face are the same, point for point. */
function sameFill(a: FaceFill, b: FaceFill): boolean {
    const same = (x: readonly number[], y: readonly number[]): boolean => x.length === y.length && x.every((v, i) => v === y[i]);
    if (!same(a.positions, b.positions) || !same(a.normals, b.normals) || !!a.wound !== !!b.wound) return false;
    if (a.ruling?.columns !== b.ruling?.columns || a.ruling?.rows !== b.ruling?.rows) return false;
    if ((a.corners?.size ?? 0) !== (b.corners?.size ?? 0)) return false;
    for (const [slot, id] of a.corners ?? []) if (b.corners!.get(slot) !== id) return false;
    return true;
}

/** Under self-checks: `kept`, the drawing a face kept, is `fresh`, the one the sampler draws now. */
function sameDrawing(face: Face, kept: FaceFill | null, fresh: FaceFill | null): void {
    const same = kept === fresh || (kept !== null && fresh !== null
        && kept.positions.length === fresh.positions.length
        && kept.positions.every((x, i) => x === fresh.positions[i])
        && kept.normals.every((x, i) => x === fresh.normals[i])
        && [...(fresh.corners ?? [])].every(([slot, id]) => kept.corners?.get(slot) === id));
    if (!same) throw new Error(`HostPatch.viewportFill: face ${face.id} kept a drawing the sampler does not draw now`);
}

/**
 * The faces an edit may have changed the drawing of, from what the mesh's
 * change journal says was `written`: each face written and the faces
 * across its edges, the faces on each half-edge written and its twin, and
 * the faces around each vertex written. `null` (every face) when a
 * vertex's ring does not close.
 */
function editReach(mesh: HalfEdgeMesh, written: readonly unknown[]): Set<Face> | null {
    const reach = new Set<Face>();
    const around = new Set<Face>();
    const bound = mesh.loopWalkBound();
    const across = (he: HalfEdge): void => {
        if (he.face) reach.add(he.face);
        if (he.twin?.face) reach.add(he.twin.face);
        if (mesh.halfEdges.get(he.id) !== he) return;
        for (const x of halfEdgesOfEdge(he)) if (x.face) reach.add(x.face);
    };
    for (const e of written) {
        if (e instanceof JournaledFace) {
            reach.add(e);
            if (mesh.faces.get(e.id) !== e) continue;
            for (const he of mesh.getFaceEdges(e, 'outer')) across(he);
            for (let li = 0; li < e.innerLoops.length; li++) for (const he of mesh.getFaceEdges(e, li)) across(he);
        } else if (e instanceof JournaledHalfEdge) {
            across(e);
        } else if (e instanceof JournaledVertex) {
            if (mesh.vertices.get(e.id) !== e || !e.halfEdge) continue;
            let h: HalfEdge | null = e.halfEdge;
            for (let k = 0; h && k < bound; k++) {
                if (h.face) around.add(h.face);
                if (h.twin?.face) around.add(h.twin.face);
                h = h.rotationNext;
                if (h === e.halfEdge) break;
            }
            if (h !== e.halfEdge) return null;
        }
    }
    // A face that is not planar and had a corner moved may have turned
    // flat or twisted, which the faces across its edges read.
    for (const f of around) {
        reach.add(f);
        if (f.surface.kind === 'planar') continue;
        for (const he of mesh.getFaceEdges(f, 'outer')) across(he);
        for (let li = 0; li < f.innerLoops.length; li++) for (const he of mesh.getFaceEdges(f, li)) across(he);
    }
    return reach;
}

// ---------------------------------------------------------------------------
// ADR-026 4c-7 — the Offset bump: lifted rims, the side wall, the cap
// ---------------------------------------------------------------------------

/** @internal */
export const HOST_PATCH_IMPL: HostPatchImpl = {
    validateHostPatchFaces,
    analyzeEdit: analyzeHostPatchEdit,
    viewportFill,
    faceTriangles: coreFaceTriangles,
};
