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
import { hasRails } from './FaceSurface';
import { isGridKind } from './GridCarrier';
import { routesToStrip } from './RimSamplerFrames';
import { isSurfaceTrim } from './EdgeCurve';
import { projectPointToRuledUV } from './PointLocation';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { halfEdgeToMeshGL, type MeshGLGridReport } from './MeshGLConverter';
import {
    type HostPatchImpl,
    type HostPatchViewportFill,
    isHoledCurvedRailWall,
    isTrimRailWall, needsGridPatchFill } from './HostPatchCore';
import { analyzeHostPatchEdit } from './policies/HostPatchPolicy';
import { halfEdgesOfEdge, runsSameWay } from './RadialRingCore';
import { HOST_PATCH_LINE_REL } from '../math/tolerances/halfEdge';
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
    // cross them, and samples a patch's rims once for both sides). The
    // ruled strips stay on the viewport's path, which draws their
    // curvature ramp and rulings: the core samples a strip's rails as that
    // path does, unified with the faces across them.
    let gridKind = false;
    for (const f of mesh.faces.values()) if (isGridKind(f.surface.kind)) { gridKind = true; break; }
    if (filter.size === 0 && !gridKind) return null;
    for (const f of mesh.faces.values()) {
        if (filter.has(f.id)) continue;
        if (f.innerLoops.length === 0 && routesToStrip(mesh, f)) continue;
        filter.add(f.id);
    }

    const ids = new Map<string, number>();
    const byIndex: string[] = [''];
    for (const id of filter) {
        ids.set(id, byIndex.length);
        byIndex.push(id);
    }
    const report: MeshGLGridReport = { gridFaceIds: new Set(), holeFilledFaceIds: new Set() };
    const soup = halfEdgeToMeshGL(mesh, 0, filter, ids, report);
    const P = report.positions;
    const faceOf = soup.faceID;
    const faces: HostPatchViewportFill['faces'] = new Map();
    const rimPolylines: HostPatchViewportFill['rimPolylines'] = new Map();
    if (!P || !faceOf) return { faces, rimPolylines };
    const samples = report.edgeSampleIndices;

    // The position index each model vertex took: a half-edge's samples run
    // from its origin to the vertex it points at.
    const vertexAt = new Map<number, string>();
    if (samples) {
        for (const id of filter) {
            const face = mesh.faces.get(id);
            if (!face) continue;
            for (const loop of ['outer', ...face.innerLoops.map((_, i) => i)] as Array<'outer' | number>) {
                for (const he of mesh.getFaceEdges(face, loop)) {
                    const idx = samples.get(he.id);
                    if (idx && idx.length > 0) vertexAt.set(idx[idx.length - 1], he.vertex.id);
                }
            }
        }
    }

    const tri = soup.triVerts;
    const n = new Vector3();
    const e1 = new Vector3();
    const e2 = new Vector3();
    // A rational patch is drawn smooth, each point's normal the average of
    // the face's triangles there, as its own strip drew it (ADR-028 R4);
    // every other face flat, per triangle.
    const smoothSums = new Map<string, Map<number, Vector3>>();
    const triangleNormal = (a: number, b: number, c: number): Vector3 => {
        e1.set(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
        e2.set(P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]);
        return n.crossVectors(e1, e2);
    };
    const drawn = (id: string | undefined): id is string => !!id && !report.holeFilledFaceIds!.has(id);
    for (let t = 0; t < faceOf.length; t++) {
        const id = byIndex[faceOf[t]];
        if (!drawn(id) || mesh.faces.get(id)?.surface.kind !== 'rational-bezier-bicubic-patch') continue;
        let sums = smoothSums.get(id);
        if (!sums) smoothSums.set(id, sums = new Map());
        // Area-weighted: the cross product's length is twice the area.
        const w = triangleNormal(3 * tri[3 * t], 3 * tri[3 * t + 1], 3 * tri[3 * t + 2]);
        for (let k = 0; k < 3; k++) {
            const v = tri[3 * t + k];
            const sum = sums.get(v);
            if (sum) sum.add(w);
            else sums.set(v, w.clone());
        }
    }
    for (let t = 0; t < faceOf.length; t++) {
        const id = byIndex[faceOf[t]];
        // A holed face whose holes would not trim came out FILLED: the
        // viewport keeps its own path for it.
        if (!drawn(id)) continue;
        let out = faces.get(id);
        if (!out) {
            out = { positions: [], normals: [], corners: new Map() };
            faces.set(id, out);
        }
        triangleNormal(3 * tri[3 * t], 3 * tri[3 * t + 1], 3 * tri[3 * t + 2]);
        const len = n.length();
        if (len > 0) n.divideScalar(len);
        else n.set(0, 0, 1);
        const sums = smoothSums.get(id);
        for (let k = 0; k < 3; k++) {
            const v = tri[3 * t + k];
            const p = 3 * v;
            const corner = vertexAt.get(v);
            if (corner) out.corners!.set(out.positions.length / 3, corner);
            out.positions.push(P[p], P[p + 1], P[p + 2]);
            const sum = sums?.get(v);
            const sl = sum ? sum.length() : 0;
            if (sum && sl > 0) out.normals.push(sum.x / sl, sum.y / sl, sum.z / sl);
            else out.normals.push(n.x, n.y, n.z);
        }
    }

    // Rim overlay: every loop edge of a patch that came off the grid, at
    // the samples the conversion published for it (and its twin).
    const polyOf = (idx: readonly number[]): Vector3[] =>
        idx.map((i) => new Vector3(P[3 * i], P[3 * i + 1], P[3 * i + 2]));
    for (const patch of [...patches, ...holedWalls, ...trimmed]) {
        if (!samples || !report.gridFaceIds.has(patch.id) || report.holeFilledFaceIds!.has(patch.id)) continue;
        // A patch overlays every loop; an unpatched holed wall its openings.
        const loops: HalfEdge[][] = patch.surface.kind === 'host-patch' || patch.surface.kind === 'trimmed-rail'
            || isTrimRailWall(patch)
            ? [mesh.getFaceEdges(patch, 'outer')]
            : [];
        for (let li = 0; li < patch.innerLoops.length; li++) loops.push(mesh.getFaceEdges(patch, li));
        for (const loop of loops) {
            for (const he of loop) {
                const idx = samples.get(he.id);
                if (!idx || idx.length < 2) continue;
                rimPolylines.set(he.id, polyOf(idx));
                // Every other half of the rim's edge (ADR-110 phase 2): its
                // own samples when it has as many, else these, read its way.
                for (const x of halfEdgesOfEdge(he)) {
                    if (x === he) continue;
                    const tIdx = samples.get(x.id);
                    const mine = runsSameWay(x, he) ? idx : [...idx].reverse();
                    rimPolylines.set(x.id, polyOf(tIdx && tIdx.length === idx.length ? tIdx : mine));
                }
            }
        }
    }
    // Plan 2026-11-24 T7: every other curved edge of a face drawn here is
    // inked along the samples its faces were cut along, so the line lies
    // on the triangles.
    if (samples) {
        for (const id of faces.keys()) {
            const face = mesh.faces.get(id);
            if (!face) continue;
            for (const loop of ['outer', ...face.innerLoops.map((_, i) => i)] as Array<'outer' | number>) {
                for (const he of mesh.getFaceEdges(face, loop)) {
                    if (he.curve.type === 'line' || rimPolylines.has(he.id)) continue;
                    const idx = samples.get(he.id);
                    if (idx && idx.length >= 2) rimPolylines.set(he.id, polyOf(idx));
                }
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
