/**
 * HalfEdgeMeshIO — JSON serialization for {@link HalfEdgeMesh}.
 *
 * Stage 1 of the carve-up: a pure mechanical extraction of
 * the `toJSON` / `fromJSON` method bodies out of the 11k-line god-class.
 * The class facade (`HalfEdgeMesh.toJSON` / `HalfEdgeMesh.fromJSON`)
 * delegates here; signatures, return types, and the emitted JSON schema
 * are byte-identical to the pre-extraction implementation.
 *
 * The JSON schema is LOAD-BEARING. Save/load round-trips, the
 * `SnapshotCommand` undo system, and the fuzz corpus pre-state JSON all
 * depend on the exact shape emitted by {@link meshToJSON} — do not
 * change the output format here without migrating every consumer.
 *
 * Per-entity converters intentionally stay in their own modules:
 * `edgeCurveToJSON` / `edgeCurveFromJSON` live in `EdgeCurve.ts` and
 * `faceSurfaceToJSON` / `faceSurfaceFromJSON` live in `FaceSurface.ts`
 * (they are shared with non-mesh callers); this module is the
 * mesh-level orchestration only.
 */
import { shareCurveGrids, unshareCurveGrids } from './CurveGridShare';
import { newFace, newHalfEdge, newVertex } from './KernelJournal';
import { reserveEntityIds } from './EntityId';
import { editLane } from './EditLane';
import { carrierTableFromJSON, carrierTableToJSON } from './CarrierTable';
import { patchFillsFromJSON, patchFillsToJSON } from './PatchFillRecord';
import { Vector3 } from '../math/linear';
import type { SpatialItem } from '../spatial/SpatialIndex';
import { edgeCurveToJSON, edgeCurveFromJSON, LINE_CURVE, bindSurfaceTrimHost, type BezierCurve, type RationalBezierCubic } from './EdgeCurve';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { captureStoredRing, halfEdgesOfEdge, loadRadialRing, meshStoresRadialRing } from './RadialRingCore';
import { faceSurfaceToJSON, faceSurfaceFromJSON, type FaceSurface } from './FaceSurface';
import { isLangRoschelDevelopable, LANG_ROSCHEL_TOLERANCE } from '../math/LangRoschel';
import { rulingTwistRatio } from '../math/RulingTwist';
import { paramTrimFromJSON, paramTrimToJSON } from './ParametricTrim';
import { clampLoadedTolerances, hasToleranceOverCap, parseTolerance } from './EntityTolerance';
import { gluedToJSON, parseGlued } from './GluedSeam';
import { cloneEntityLineage, parseEntityLineage } from '../lineage';
import { cloneCreaseMark, parseCreaseMark, parseFoldSteps, parseFoldStrain } from '../folding/CreaseMark';
import { cloneCurvedFoldRecord, parseCurvedFoldRecord } from './CurvedFoldRecord';
import { parseTagSet, tagSetToJSON } from '../tags/TagSet';
import { parseRecognized, recognizedToJSON } from './RecognizedSurface';
import { faceSourceToJSON, parseFaceSource } from './FaceSource';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { detachWire, VertexRingCorruption, writeVertexRingFromThreading } from './VertexRing';
import { FaceLoopCorruption } from './DegeneracyErrors';
import { rebuildFaceRegion } from './FaceRegion';
import { markMayHide } from './MayHide';
import { twinGridSurfaces } from './GridSurfaceTwins';
import { meshIndexOrder } from './IndexOrder';
import { markSettled, readSettleWrites, refileWrites, touchedHalfEdges } from './IndexRefile';
import { forgetCellSize, keepCellSize, keptCellSize } from './CellSizeKeeper';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { readSettleFacts, rememberSettleFacts, settleWrites } from './SettleScope';
import { resortVertexRingByScan } from './VertexFanSort';
import { isByValueSurfaceBorne } from './CurveCarrier';
import { storeMissingSenses } from './SelfLoopSense';
import { hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * Serializes the entire mesh topology and geometry to a plain JSON object.
 *
 * Vertex positions are stored as [x, y, z] arrays. All pointer
 * relationships (twin, next, prev, face, halfEdge) are stored as IDs, and
 * the vertex ring (`rotationNext`) where it differs from `twin.next` (ADR-109 D3)
 * for later reconstruction via {@link meshFromJSON}.
 *
 * @param mesh - The mesh to serialize.
 * @returns A JSON-serializable snapshot of the mesh.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- pre-existing public signature (HalfEdgeMesh.toJSON): the schema is consumed untyped by SnapshotCommand / storage / fuzz corpus
/** @internal */
export function meshToJSON(mesh: HalfEdgeMesh): any {
    const halfEdges = Array.from(mesh.halfEdges.values(), halfEdgeToRecord);
    const curveGrids = shareCurveGrids(halfEdges);
    return {
        vertices: Array.from(mesh.vertices.values(), vertexToRecord),
        halfEdges,
        faces: Array.from(mesh.faces.values(), faceToRecord),
        ...meshRecordsToJSON(mesh),
        ...(curveGrids.length ? { curveGrids } : {}),
    };
}

/**
 * One vertex's record in {@link meshToJSON}.
 * @internal
 */
export function vertexToRecord(v: Vertex) {
    // `isPoint` follows the same omit-when-absent discipline as
    // `isSoft` below: emitted only as a literal `true`, so a mesh
    // with no plotted points serializes byte-identically to one
    // authored before points existed.
    //
    // Assigned CONDITIONALLY rather than spread as
    // `...(v.isPoint ? { isPoint: true } : {})`, which is the shape
    // used for the half-edge flags below. The spread was written that
    // way first and measured at **+20% on the unflagged path** over
    // 100k vertices (17.3 ms vs 14.4 ms, same run) — the empty-spread
    // case gives V8 a second object shape to carry, so the cost lands
    // on models with NO points at all. `SnapshotCommand` calls
    // `toJSON` on every undoable op, so that was a per-edit tax on
    // large models for a feature they never use. Assigning after the
    // literal keeps the common path on exactly the hidden class it had
    // before points existed: re-measured across repeated runs the two
    // are indistinguishable, with the ordering flipping run to run.
    // (The half-edge flags below sit on a much smaller per-op budget
    // and are left as they are.)
    const id = v.id;
    const out: {
        id: string;
        position: number[];
        halfEdge: string | undefined;
        isPoint?: true;
        tags?: string[];
        hidden?: true;
        tol?: number;
    } = { id, position: v.position.toArray(), halfEdge: v.halfEdge?.id };
    if (v.isPoint) out.isPoint = true;
    // ADR-128 D2 — assigned after the literal, as `isPoint` is.
    if (v.tags) out.tags = tagSetToJSON(v.tags);
    // Hide and Show — assigned after, for the same reason.
    if (v.hidden) out.hidden = true;
    // ADR-126 D2 — only on a tolerant vertex (assigned after, as above).
    if (v.tol !== undefined) out.tol = v.tol;
    return out;
}

/**
 * One half-edge's record in {@link meshToJSON}. It reads `twin.next`, so
 * it changes when its twin's `next` does.
 * @internal
 */
export function halfEdgeToRecord(e: HalfEdge): Record<string, unknown> {
    const id = e.id;
    const twin = e.twin;
    const out: Record<string, unknown> = {
        id,
        vertex: e.vertex.id,
        twin: twin?.id,
        next: e.next?.id,
        prev: e.prev?.id,
        face: e.face?.id,
        ...(e.isSoft ? { isSoft: true } : {}),
        ...(e.curve.type !== 'line' ? { curve: edgeCurveToJSON(e.curve) } : {}),
        // Authoring provenance. Only serialized
        // when present (default for untraced / pre-Phase-5 edges),
        // so lineage-free snapshots stay byte-identical. Cloned so
        // the emitted payload never aliases live mesh state.
        ...(e.lineage ? { lineage: cloneEntityLineage(e.lineage) } : {}),
        // Decision 2026-10-14 — a sheet edge's record of the
        // solid edge it was drawn against; only when present.
        ...(e.attachedToEdgeId ? { attachedToEdgeId: e.attachedToEdgeId } : {}),
        // ADR-123 D2 — a crease's mountain / valley mark; only when present.
        ...(e.crease ? { crease: cloneCreaseMark(e.crease) } : {}),
        // Its angle at each fold step; only when present.
        ...(e.foldSteps ? { foldSteps: [...e.foldSteps] } : {}),
        // A flexible fold's strain on the edge; only when present.
        ...(e.foldStrain !== undefined ? { foldStrain: e.foldStrain } : {}),
        // A folded curved sheet's flat state; only when present.
        ...(e.curvedFold ? { curvedFold: cloneCurvedFoldRecord(e.curvedFold) } : {}),
        // Curve-sense plan C4 — which way a whole conic's half walks it; only where stored.
        ...(e.curveForward !== undefined ? { curveForward: e.curveForward } : {}),
    };
    // ADR-109 D3, save format (ruling A,
    // 2026-10-04): the vertex ring is saved only where it differs
    // from the ring the threaded loops give, `twin.next`. Through
    // phases 1–3 it never differs, so a save is byte-identical to a
    // pre-ADR-109 one; the loader derives an absent entry (below).
    // Assigned after the literal, as `isPoint` is above, so the
    // common path keeps the object shape it had. `null` is written
    // explicitly: it is a stored "no successor", not an absent key.
    const derived = twin ? twin.next : null;
    if (e.rotationNext !== derived) out.rotationNext = e.rotationNext?.id ?? null;
    // ADR-110 D9 — the radial ring is saved only where it is
    // stored, which is only on an edge with more than one use. A
    // one-use edge (every edge until ADR-110 phase 4) writes
    // nothing, so a save is byte-identical to one made before the
    // field existed. Assigned after the literal, as above.
    if (e.radialNext) out.radialNext = e.radialNext.id;
    // ADR-006 addendum — a trimmed NURBS face's trim curve, only
    // where there is one (assigned after the literal, as above).
    if (e.paramTrim) out.paramTrim = paramTrimToJSON(e.paramTrim);
    // ADR-128 D2 — the edge's tags, only when it has some.
    if (e.tags) out.tags = tagSetToJSON(e.tags);
    // Hide and Show — only on a hidden edge (assigned after, as above).
    if (e.hidden) out.hidden = true;
    // ADR-126 D2 — only on a tolerant edge (assigned after, as above).
    if (e.tol !== undefined) out.tol = e.tol;
    // ADR-308 — only on a glued edge (assigned after, as above).
    if (e.glued !== undefined) out.glued = gluedToJSON(e.glued);
    return out;
}

/**
 * One face's record in {@link meshToJSON}.
 * @internal
 */
export function faceToRecord(f: Face) {
    return {
        id: f.id,
        // ADR-006: emit `outerLoop` going forward. `innerLoops` is
        // always emitted (empty array for faces without holes) so
        // readers can distinguish an empty-list face from a
        // legacy snapshot that predates this schema.
        outerLoop: f.outerLoop?.id,
        innerLoops: f.innerLoops.map(h => h.id),
        ...(f.color ? { color: f.color } : {}),
        ...(f.kind ? { kind: f.kind } : {}),
        ...(f.semanticType ? { semanticType: f.semanticType } : {}),
        ...(f.lid ? { lid: true } : {}),
        ...(f.surface.kind !== 'planar' ? { surface: faceSurfaceToJSON(f.surface) } : {}),
        // ADR-134 D5 — the cylinder or cone it came in on; only when known.
        ...(f.recognized ? { recognized: recognizedToJSON(f.recognized) } : {}),
        // Where the surface came from, when fitted to a mesh or a mesh's facet.
        ...(f.source ? { source: faceSourceToJSON(f.source) } : {}),
        // Authoring provenance (mirror of the
        // half-edge emission above).
        ...(f.lineage ? { lineage: cloneEntityLineage(f.lineage) } : {}),
        // ADR-128 D2 — the face's tags, only when it has some.
        ...(f.tags ? { tags: tagSetToJSON(f.tags) } : {}),
        // Hide and Show — only on a hidden face.
        ...(f.hidden ? { hidden: true as const } : {}),
    };
}

/**
 * The derivation records of {@link meshToJSON}, each only when there is one.
 * @internal
 */
export function meshRecordsToJSON(mesh: HalfEdgeMesh) {
    // ADR-091 band 4 — written only when there is one, so a mesh with no
    // revolution saves byte-identical to before (a stale one is not saved).
    const revolutions = mesh.records.revolutions.size > 0 ? editLane().revolutionsToJSON(mesh) : [];
    const sweeps = mesh.records.sweeps.size > 0 ? editLane().sweepsToJSON(mesh) : [];
    return {
        ...(revolutions.length > 0 ? { revolutions } : {}),
        ...(mesh.records.loftResamples.size > 0 ? { loftResamples: editLane().loftResamplesToJSON(mesh) } : {}),
        ...(mesh.records.loftRails.size > 0 ? { loftRails: [...mesh.records.loftRails].map(([id, r]) => ({ id, ...r })) } : {}),
        ...(sweeps.length > 0 ? { sweeps } : {}),
        ...(mesh.records.patchFills.size > 0 ? { patchFills: patchFillsToJSON(mesh) } : {}),
        ...carrierTableToJSON(mesh.records.carriers),
    };
}

/**
 * Restores the mesh from a JSON snapshot previously created by {@link meshToJSON}.
 *
 * Clears all existing data, then reconstructs vertices, half-edges,
 * faces, and all pointer relationships. The spatial index is rebuilt
 * from the restored vertices.
 *
 * @param mesh - The mesh to restore into (existing contents are cleared).
 * @param data - The JSON object produced by meshToJSON().
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- pre-existing public signature (HalfEdgeMesh.fromJSON): must accept legacy untyped snapshots (pre-ADR-006 `halfEdge` field, pre-Phase-2 label-less edges)
/** @internal */
export function meshFromJSON(mesh: HalfEdgeMesh, data: any): void {
    // A save that shares its edge curves' surfaces (`curveGrids`) has them put back first.
    const halfEdgeData: typeof data.halfEdges = unshareCurveGrids(data);
    mesh.vertices.clear();
    mesh.halfEdges.clear();
    mesh.faces.clear();
    mesh.spatialIndex.clear(); // Rebuild from added vertices
    let readTolerance = false;

    // 1. Restore Vertices
    for (const vData of data.vertices) {
        const v: Vertex = newVertex({
            id: vData.id,
            position: new Vector3().fromArray(vData.position),
            halfEdge: null, // Link later
        });
        // Parsed only from a literal `true` (`"true"`, `1`, garbage →
        // absent), so a hand-edited or newer-client payload can never
        // give a vertex an own `isPoint: undefined` key. Set after, not
        // spread in: a spread costs every vertex a copy (ADR-120 P1).
        if (vData.isPoint === true) v.isPoint = true;
        const vertexTags = parseTagSet(vData.tags);
        if (vertexTags) v.tags = vertexTags;
        if (vData.hidden === true) { v.hidden = true; markMayHide(mesh); }
        if (vData.tol !== undefined) { const tol = parseTolerance(vData.tol); if (tol !== undefined) { v.tol = tol; readTolerance = true; } }
        mesh.vertices.set(v.id, v);
        mesh.spatialIndex.insert({
            id: v.id,
            position: v.position,
            type: 'vertex'
        });
    }

    // 2. Restore Faces
    for (const fData of data.faces) {
        const f: Face = newFace({
            id: fData.id,
            outerLoop: null, // Link later (ADR-006)
            innerLoops: [],  // Populated in the second pass below
            surface: { kind: 'planar' },
        });
        if (fData.color) f.color = fData.color as string;
        if (fData.kind === 'exterior' || fData.kind === 'interior') f.kind = fData.kind as 'exterior' | 'interior';
        if (fData.semanticType === 'wall' || fData.semanticType === 'floor'
            || fData.semanticType === 'roof' || fData.semanticType === 'undefined') {
            f.semanticType = fData.semanticType as 'wall' | 'floor' | 'roof' | 'undefined';
        }
        if (fData.lid === true) f.lid = true;
        const recognized = parseRecognized(fData.recognized);
        if (recognized) f.recognized = recognized;
        const source = parseFaceSource(fData.source);
        if (source) f.source = source;
        // Restore authoring provenance. Malformed /
        // absent values parse to undefined (field omitted), matching
        // the omit-when-absent emission.
        const faceLineage = parseEntityLineage(fData.lineage);
        if (faceLineage) f.lineage = faceLineage;
        const faceTags = parseTagSet(fData.tags);
        if (faceTags) f.tags = faceTags;
        if (fData.hidden === true) { f.hidden = true; markMayHide(mesh); }
        mesh.faces.set(f.id, f);
    }

    // 3. Create HalfEdges (without linking pointers yet)
    for (const eData of halfEdgeData) {
        const e: HalfEdge = newHalfEdge({
            id: eData.id,
            vertex: mesh.vertices.get(eData.vertex)!, // Destination
            twin: null,
            next: null,
            prev: null,
            rotationNext: null,
            radialNext: null,
            face: eData.face ? mesh.faces.get(eData.face) || null : null,
            curve: eData.curve ? edgeCurveFromJSON(eData.curve) : LINE_CURVE,
            // An older document's ADR-058 Path Y `innerLoopMembership`
            // key is not read: its slits are un-threaded below (5c).
        });
        // Restore authoring provenance (mirror of
        // the face restore above).
        if (eData.isSoft) e.isSoft = true;
        const edgeLineage = parseEntityLineage(eData.lineage);
        if (edgeLineage) e.lineage = edgeLineage;
        if (typeof eData.attachedToEdgeId === 'string') e.attachedToEdgeId = eData.attachedToEdgeId;
        const crease = parseCreaseMark(eData.crease);
        if (crease) e.crease = crease;
        const foldSteps = parseFoldSteps(eData.foldSteps);
        if (foldSteps) e.foldSteps = foldSteps;
        const foldStrain = parseFoldStrain(eData.foldStrain);
        if (foldStrain !== undefined) e.foldStrain = foldStrain;
        const curvedFold = parseCurvedFoldRecord(eData.curvedFold);
        if (curvedFold) e.curvedFold = curvedFold;
        if (typeof eData.curveForward === 'boolean') e.curveForward = eData.curveForward;
        const edgeTags = parseTagSet(eData.tags);
        if (edgeTags) e.tags = edgeTags;
        if (eData.hidden === true) { e.hidden = true; markMayHide(mesh); }
        if (eData.tol !== undefined) { const tol = parseTolerance(eData.tol); if (tol !== undefined) { e.tol = tol; readTolerance = true; } }
        const glued = parseGlued(eData.glued);
        if (glued !== undefined) e.glued = glued;
        if (eData.paramTrim !== undefined) {
            const trim = paramTrimFromJSON(eData.paramTrim);
            if (trim) e.paramTrim = trim;
        }
        if (!e.vertex) console.warn(`Missing vertex ${eData.vertex} for edge ${eData.id}`);
        mesh.halfEdges.set(e.id, e);
    }

    // 3b. Ids this process draws from now on are not ones the document
    // holds (an earlier session may have drawn this process's tag).
    reserveEntityIds(mesh.vertices.keys());
    reserveEntityIds(mesh.faces.keys());
    reserveEntityIds(mesh.halfEdges.keys());

    // 4. Link Pointers
    //
    // ADR-109 D3 — the vertex ring. A save carries `rotationNext` only
    // where it differs from `twin.next` (decision, 2026-10-04); a
    // key that is present is read back here (an id, or `null` for a stored
    // "no successor"). An absent key — every half-edge of a pre-ADR-109
    // document, and every half-edge whose ring agrees with the threading —
    // is derived below from the threaded loops by today's rule,
    // `twin.next`. That derivation is the format migration.
    const deriveRing: HalfEdge[] = [];
    let storesRadialRing = false;
    for (const eData of halfEdgeData) {
        const e = mesh.halfEdges.get(eData.id)!;
        if (eData.twin) e.twin = mesh.halfEdges.get(eData.twin) || null;
        if (eData.next) e.next = mesh.halfEdges.get(eData.next) || null;
        if (eData.prev) e.prev = mesh.halfEdges.get(eData.prev) || null;
        if (typeof eData.rotationNext === 'string') {
            e.rotationNext = mesh.halfEdges.get(eData.rotationNext) || null;
        } else if (eData.rotationNext === null) {
            e.rotationNext = null;
        } else {
            deriveRing.push(e);
        }
        // ADR-110 D9 — present only on an edge with more than one use; an
        // absent key is the implicit one-use ring (`null`).
        if (typeof eData.radialNext === 'string') {
            e.radialNext = mesh.halfEdges.get(eData.radialNext) || null;
            storesRadialRing = true;
        }
    }
    // After the pass above, so every `twin` / `next` it reads is linked.
    writeVertexRingFromThreading(deriveRing);
    // A stored radial ring is checked and copied by a lazy module
    // (`RadialRing.ts`); a document that has one starts its load.
    if (storesRadialRing) void loadRadialRing().catch(() => undefined);

    shareEdgeCurves(mesh, storesRadialRing);

    // 5. Link Vertex -> HalfEdge and Face -> HalfEdge
    for (const vData of data.vertices) {
        if (vData.halfEdge) {
            const v = mesh.vertices.get(vData.id)!;
            v.halfEdge = mesh.halfEdges.get(vData.halfEdge) || null;
        }
    }
    for (const fData of data.faces) {
        const f = mesh.faces.get(fData.id)!;
        // ADR-006 schema: accept both `outerLoop` (current) and
        // legacy `halfEdge` (pre-ADR-006 snapshots). Readers MUST
        // tolerate missing `innerLoops` (treat as []).
        const outerId: string | undefined = fData.outerLoop ?? fData.halfEdge;
        if (outerId) {
            f.outerLoop = mesh.halfEdges.get(outerId) || null;
        }
        if (Array.isArray(fData.innerLoops)) {
            for (const innerId of fData.innerLoops) {
                const h = mesh.halfEdges.get(innerId);
                if (h) f.innerLoops.push(h);
            }
        }
        // ADR-002: restore face.surface, resolving rail half-edge
        // ids against the already-linked halfEdges map. Faces
        // written before ADR-002 simply lack this field and stay
        // planar (the default).
        if (fData.surface) {
            f.surface = faceSurfaceFromJSON(fData.surface, mesh.halfEdges);
            f.surface = untwistedDevelopableKind(f.surface);
        }
    }

    // ADR-058 Path Y labels of an older document (read by 5c).
    const labeled = new Set<HalfEdge>();
    for (const eData of halfEdgeData) {
        if (typeof eData.innerLoopMembership !== 'number') continue;
        const e = mesh.halfEdges.get(eData.id);
        if (e) labeled.add(e);
    }
    settleLoadedMesh(mesh, labeled);
    readMeshRecords(mesh, data);
    // Curve sense: a whole conic saved without its sense derives it once, here.
    storeMissingSenses(mesh.halfEdges.values());

    // ADR-126 D8: a saved tolerance over the cap is clamped to it.
    if (readTolerance) clampLoadedTolerances(mesh);
}

/**
 * A `developable-bezier` face saved before the ruling-twist check (every
 * control quad planar, rulings twisting) loads as the `ruled` face it is.
 * Both kinds blend the same two rails, so the surface does not move; only
 * the claim of developability goes. Any other failure of the check is left
 * for the validator to report. A `trimmed-rail` face carrying the claim as
 * its `sourceKind` drops it the same way.
 */
function untwistedDevelopableKind(surface: FaceSurface): FaceSurface {
    if (surface.kind === 'trimmed-rail') {
        if (surface.sourceKind !== 'developable-bezier') return surface;
        const { railA, railB } = surface.rails;
        if (!isCubicRail(railA) || !isCubicRail(railB)) return surface;
        const twist = rulingTwistRatio(railA.controls, railB.controls, weightsOf(railA), weightsOf(railB));
        return twist <= LANG_ROSCHEL_TOLERANCE ? surface : { ...surface, sourceKind: 'ruled' };
    }
    if (surface.kind !== 'developable-bezier') return surface;
    const check = isLangRoschelDevelopable(surface.railA, surface.railB);
    if (check.ok || check.worstTwistRatio === undefined) return surface;
    return { kind: 'ruled', railA: surface.railA, railB: surface.railB };
}

function isCubicRail(c: { type: string }): c is BezierCurve | RationalBezierCubic {
    return c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic';
}

function weightsOf(c: BezierCurve | RationalBezierCubic): readonly [number, number, number, number] {
    return c.type === 'rational-bezier-cubic' ? c.weights : [1, 1, 1, 1];
}

/**
 * Share non-line curve objects between the halves (and, ADR-110 D6, the
 * uses) of an edge after a load or a {@link cloneMesh} copy, as
 * {@link meshFromJSON} always has.
 * @internal
 */
export function shareEdgeCurves(mesh: HalfEdgeMesh, storesRadialRing: boolean): void {
    // Share non-line curve objects between twin pairs so the same
    // reference is used on both halves (downstream code — e.g.
    // `makeArcEdge` digon detection and the Bezier tessellation
    // direction resolver — relies on object identity). LineCurve
    // is a singleton — no sharing needed. Covers both arc and
    // Bezier variants identically.
    const curveShared = new Set<string>();
    // ADR-110 D6 — every use of an edge shares one curve object, as the
    // two halves of a use do: the ring's members and their twins take the
    // first member's curve.
    if (storesRadialRing) {
        for (const e of mesh.halfEdges.values()) {
            if (!e.radialNext || curveShared.has(e.id)) continue;
            const ring = captureStoredRing(e);
            if (!ring) continue;
            const curve = ring.members[0].curve;
            for (const m of ring.members) {
                for (const x of [m, m.twin]) {
                    if (!x) continue;
                    x.curve = curve;
                    curveShared.add(x.id);
                }
            }
        }
    }
    for (const e of mesh.halfEdges.values()) {
        // ADR-308: a glued seam's two sides keep their own curves.
        if (e.curve.type === 'line' || !e.twin || e.glued !== undefined) continue;
        if (curveShared.has(e.id) || curveShared.has(e.twin.id)) continue;
        e.twin.curve = e.curve;
        curveShared.add(e.id);
        curveShared.add(e.twin.id);
    }
}

/**
 * The steps of a load after every entity is made and linked (5a–6 of
 * {@link meshFromJSON}): the ADR-109 wire and slit migrations, the trim
 * hosts, the grid-surface twins and the spatial index. `labeled` holds
 * the half-edges an older document labeled with ADR-058 Path Y. Shared
 * with {@link cloneMesh}, so a copy settles as a load does.
 * @internal
 */
export function settleLoadedMesh(mesh: HalfEdgeMesh, labeled: ReadonlySet<HalfEdge>): void {
    // 5a. ADR-109 phase 4 — the format migration for free wires. A wire
    //     with no face on either side is detached: in both vertex rings
    //     and in no `.next` chain. A document saved since then records it
    //     that way (null `next` / `prev`, and the ring keys of D3); one
    //     saved before has it threaded, and is detached here. A wire
    //     whose ring does not close (a corrupt document) is left as it
    //     was loaded.
    {
        const bound = mesh.loopWalkBound();
        for (const e of mesh.halfEdges.values()) {
            if (e.face !== null || !e.twin || e.twin.face !== null) continue;
            if (e.next === null && e.prev === null && e.twin.next === null && e.twin.prev === null) continue;
            try {
                detachWire(e, bound, 'fromJSON');
            } catch (err) {
                if (!(err instanceof VertexRingCorruption) && !(err instanceof FaceLoopCorruption)) throw err;
            }
        }
    }

    // 5b. ADR-026 §4c.4.2 — rebuild every SurfaceTrim's resolved-host
    //     cache now that every face exists. The cache is not serialized;
    //     a trim whose host id is absent stays unbound (validator rule 15
    //     reports the dangling host).
    for (const e of mesh.halfEdges.values()) {
        // A document carrying an intersection edge starts the evaluator's
        // (off-first-paint) load too (ADR-106).
        if (isByValueSurfaceBorne(e.curve)) developedArcImplOrNull();
        if (e.curve.type !== 'surface-trim') continue;
        const host = mesh.faces.get(e.curve.hostFaceId);
        if (host) bindSurfaceTrimHost(e.curve, host);
        // A loaded document carrying a decal starts the (off-first-paint)
        // developed-arc evaluator load (DevelopedArcCore).
        if (e.curve.uvCurve.type === 'developed-arc' || e.curve.uvCurve.type === 'geodesic-circle') developedArcImplOrNull();
    }

    // 5c. ADR-109 phase 4 — the format migration for slits. A document
    //     saved before has every wire drawn in a face (a slit) and every
    //     bridge to an island threaded into the face's loop, with the face
    //     on both halves and an ADR-058 Path Y `innerLoopMembership` label.
    //     Each such face is re-derived from its region
    //     (`rebuildFaceRegion`): an edge with the face on both sides whose
    //     halves are on one traced cycle bounds nothing and becomes a
    //     detached wire, and an island a bridge reached becomes an inner
    //     loop again. On a flat face this holds for any such edge (an
    //     unlabeled slit of a document older than Path Y too); on a curved
    //     face only for the labeled ones, since a closed band's seam has
    //     the face on both sides as well. A line drawn across an opening
    //     (ADR-108 K9 row 2) has the face on both sides but on two of its
    //     loops; it stays. A document saved since has none of this.
    {
        const bound = mesh.loopWalkBound();
        // The slits: an edge with one face on both sides, both halves on
        // one `.next` cycle, labeled — or, on a flat face, unlabeled too.
        const slits = new Set<HalfEdge>();
        const faces = new Set<Face>();
        for (const f of mesh.faces.values()) {
            const flat = f.surface.kind === 'planar';
            for (const root of [f.outerLoop, ...f.innerLoops]) {
                const cycle: HalfEdge[] = [];
                let h: HalfEdge | null = root;
                let steps = 0;
                while (h && steps++ <= bound) {
                    cycle.push(h);
                    h = h.next;
                    if (h === root) break;
                }
                const on = new Set(cycle);
                for (const e of cycle) {
                    const t = e.twin;
                    if (!t || t.face !== f || !on.has(t)) continue;
                    if (!(flat || labeled.has(e) || labeled.has(t))) continue;
                    slits.add(e);
                    slits.add(t);
                    faces.add(f);
                }
            }
        }
        if (slits.size > 0) {
            const touched = new Set<Vertex>();
            for (const e of slits) {
                // A loop root on a slit moves to a boundary half-edge of
                // the same cycle (the rebuild below collects the loops).
                e.face = null;
                touched.add(e.vertex);
            }
            for (const f of faces) {
                const roots = [f.outerLoop, ...f.innerLoops];
                const keep = (r: HalfEdge | null): HalfEdge | null => {
                    let h = r;
                    for (let i = 0; h && i <= bound; i++) {
                        if (!slits.has(h)) return h;
                        h = h.next;
                        if (h === r) break;
                    }
                    return null;
                };
                f.outerLoop = keep(roots[0]);
                f.innerLoops = roots.slice(1).map(keep).filter((r): r is HalfEdge => r !== null);
            }
            for (const e of slits) { e.next = null; e.prev = null; }
            try {
                for (const v of touched) resortVertexRingByScan(mesh, v);
                for (const f of faces) {
                    if (mesh.faces.has(f.id) && f.outerLoop) rebuildFaceRegion(mesh, f);
                }
            } catch (err) {
                if (!(err instanceof VertexRingCorruption) && !(err instanceof FaceLoopCorruption)) throw err;
            }
        }
    }

    // 6. Rebuild spatial index for edges and faces
    //    (Step 1 only inserted vertices; edges and faces need their
    //     linked pointers which are only available after step 4/5.)
    // Before the index draws the curved edges: one evaluator per surface.
    twinGridSurfaces(mesh);
    indexEdgesAndFaces(mesh);
}

/**
 * The derivation records of a document (ADR-091 band 4), read after the
 * vertices they name; the inverse of {@link meshRecordsToJSON}.
 * @internal
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped document schema, as meshFromJSON
export function readMeshRecords(mesh: HalfEdgeMesh, data: any): void {
    // ADR-091 band 4 — after the vertices, which a record names.
    // The records' readers are on the edit lane (the host's first-paint rule), which
    // a document read awaits; a document without records never needs it.
    if (data.revolutions || data.loftResamples || data.loftRails || data.sweeps) {
        const lane = editLane();
        lane.revolutionsFromJSON(mesh, data.revolutions);
        lane.loftResamplesFromJSON(mesh, data.loftResamples);
        lane.loftRailsFromJSON(mesh, data.loftRails);
        lane.sweepsFromJSON(mesh, data.sweeps);
    } else {
        mesh.records.revolutions.clear();
        mesh.records.loftResamples.clear();
        mesh.records.loftRails.clear();
        mesh.records.sweeps.clear();
    }
    patchFillsFromJSON(mesh, data.patchFills);
    mesh.records.carriers = carrierTableFromJSON(data);
}

/**
 * How many cells across the model's box the spatial index may be at the
 * finest. The cell is never under the box's diagonal over
 * this, rounded up to a power of two, so the occupied grid is at most this
 * many cells (plus one) along each axis: the same grid a 32-unit model has
 * at unit cells, so the snapping broadphase's 2-unit floor
 * (`BROADPHASE_MIN_RADIUS`), which covers such a model whole, costs no more
 * probes on a small part than on that model.
 * @internal
 */
export const MODEL_CELLS_ACROSS = 32;

/**
 * The spatial index's cell for `mesh` (ADR-122 P1): the median edge's
 * length, rounded down to a power of two, so an edge crosses a cell or two
 * and the index costs about the same per face at every scale. The floor is
 * scale-relative: never under the model's diagonal over
 * {@link MODEL_CELLS_ACROSS} (a power of two), and never under 1 for a
 * model wider than that many units, so every model at least that wide,
 * and every model whose median edge is at least 1, keeps the cell it had.
 * Before, the floor was 1 at every scale, and a part under a unit across
 * (every meter-scale import: a NIST or ABC part is 0.1–1 m) sat in one to
 * eight cells, so each point query read the whole mesh.
 * @internal
 */
export function modelCellSize(mesh: HalfEdgeMesh): number {
    const lengths: number[] = [];
    for (const h of mesh.halfEdges.values()) {
        const t = h.twin;
        if (!t || t.id < h.id) continue;
        const d = t.vertex.position.distanceTo(h.vertex.position);
        if (d > 0) lengths.push(d);
    }
    if (lengths.length === 0) return 1;
    const sorted = Float64Array.from(lengths).sort();
    const median = sorted[sorted.length >> 1];
    const floor = Math.min(1, powerOfTwoAtLeast(diagonalOf(mesh) / MODEL_CELLS_ACROSS));
    const fine = powerOfTwoAtMost(median);
    let cell = Math.max(floor, fine);
    // A model far denser than its box can pile thousands of vertices into
    // one cell of the floor (ABC 00067941: a faceted thread, 756k items
    // in 93 cells, 92k in one, each imprint lookup reading them all): the
    // floor gives way, halving toward the median edge's cell, until no
    // cell holds more than CROWDED_CELL vertices.
    for (let k = 0; k < CROWDED_HALVINGS_MAX && cell > fine && mostVerticesInACell(mesh, cell) > CROWDED_CELL; k++) cell /= 2;
    return cell;
}

/** Vertices in one cell past which {@link modelCellSize}'s floor gives way. */
const CROWDED_CELL = 512;
/** Times at most {@link modelCellSize} halves the floor for a crowded cell (1,024 cells across). */
const CROWDED_HALVINGS_MAX = 5;

/** The most of `mesh`'s vertices in one cell of a grid of `cell`. */
function mostVerticesInACell(mesh: HalfEdgeMesh, cell: number): number {
    const counts = new Map<string, number>();
    let most = 0;
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)},${Math.floor(p.z / cell)}`;
        const n = (counts.get(k) ?? 0) + 1;
        counts.set(k, n);
        if (n > most) most = n;
    }
    return most;
}

/** The largest power of two not over `x` (`x > 0`, finite). */
function powerOfTwoAtMost(x: number): number {
    return 2 ** Math.floor(libm.log2(x));
}

/** The smallest power of two not under `x`; 0 for `x <= 0` or not finite. */
function powerOfTwoAtLeast(x: number): number {
    if (!(x > 0) || !Number.isFinite(x)) return 0;
    const p = 2 ** Math.ceil(libm.log2(x));
    return p < x ? p * 2 : p; // log2 of a non-power can round down
}

/** The diagonal of the box around `mesh`'s vertices; 0 when empty. */
function diagonalOf(mesh: HalfEdgeMesh): number {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
        if (p.z < z0) z0 = p.z; if (p.z > z1) z1 = p.z;
    }
    return x0 > x1 ? 0 : hypot3(x1 - x0, y1 - y0, z1 - z0);
}

/**
 * Index `mesh` again with cells of {@link modelCellSize} if its index has
 * others: for a mesh built edit by edit (an import, a script), whose index
 * kept the cells it was made with; a load sizes its own. Returns whether
 * it was indexed again.
 * @internal
 */
export function fitSpatialIndex(mesh: HalfEdgeMesh): boolean {
    const cell = modelCellSize(mesh);
    if (cell === mesh.spatialIndex.cellSize) return false;
    indexEdgesAndFaces(mesh, cell);
    return true;
}

/**
 * Make a state written into `mesh` in place (a journal restore of it)
 * read as a load of that state ({@link meshFromJSON}) would, in what the
 * saved records do not hold and a load derives: the curve objects shared
 * across an edge's halves and uses, the grid-surface twins, the radial
 * ring module's load, and the spatial index, built anew in the mesh's
 * order with cells of {@link modelCellSize} (a query's ties fall in the
 * order the index holds its items, and picking reads them). Returns
 * `false`, having changed nothing, when a load might also change the
 * state itself, or refuse it: a tolerance over the cap (ADR-126 D8), a
 * wire still threaded into a loop (5a of {@link settleLoadedMesh}), an
 * edge with one flat face on both sides (5c). The caller then loads it
 * whole, as before.
 * @internal
 */
export function settleAsLoaded(mesh: HalfEdgeMesh): boolean {
    // What the edit wrote since the last settle; the checks and repairs
    // below read only that when they can (`SettleScope.ts`).
    const writes = readSettleWrites(mesh);
    const scoped = writes ? settleWrites(mesh, writes) : 'whole';
    if (scoped === 'load') { rememberSettleFacts(mesh, null); forgetCellSize(mesh); return false; }
    if (scoped === 'whole') {
        if (hasToleranceOverCap(mesh) || mayBeRepairedByLoad(mesh)) { rememberSettleFacts(mesh, null); forgetCellSize(mesh); return false; }
        const storesRadialRing = meshStoresRadialRing(mesh);
        if (storesRadialRing) void loadRadialRing().catch(() => undefined);
        // A load reads every straight edge as the one LINE_CURVE.
        for (const e of mesh.halfEdges.values()) if (e.curve.type === 'line' && e.curve !== LINE_CURVE) e.curve = LINE_CURVE;
        shareEdgeCurves(mesh, storesRadialRing);
        twinGridSurfaces(mesh);
        rememberSettleFacts(mesh, readSettleFacts(mesh, storesRadialRing));
    } else {
        if (scoped.patchCurves) twinGridSurfaces(mesh);
        rememberSettleFacts(mesh, scoped);
    }
    // The index: its items are those of the state (a restore files what
    // it changes); a load's cells hold them in the mesh's order, which an
    // ordered index keeps (`IndexOrder.ts`). Built anew only when a load
    // would size its cells otherwise, the mesh has no order to keep, or
    // the journal cannot say what the edit wrote. What it wrote is filed
    // again where a load files it (`IndexRefile.ts`): an edit may move a
    // vertex and not file again the edges and faces it bounds.
    const index = mesh.spatialIndex;
    const order = meshIndexOrder(mesh);
    if (order && writes) {
        const touched = touchedHalfEdges(mesh, writes);
        markSettled(mesh);
        // The cell size a load would give, kept from what changed
        // (`CellSizeKeeper.ts`).
        let cell = keptCellSize(mesh, touched, writes.goneHalfEdges, writes.vertices);
        if (cell === null) { keepCellSize(mesh, MODEL_CELLS_ACROSS); cell = keptCellSize(mesh, [], [], [])!; }
        if (CHECK_CELL_SIZE && cell !== modelCellSize(mesh)) {
            throw new Error(`settleAsLoaded: kept cell size ${cell}, a load's ${modelCellSize(mesh)}`);
        }
        if (cell === index.cellSize) {
            refileWrites(mesh, writes, touched);
            index.setOrder(order);
            return true;
        }
    } else {
        forgetCellSize(mesh);
    }
    markSettled(mesh);
    index.clear();
    for (const v of mesh.vertices.values()) {
        index.insert({ id: v.id, position: v.position, type: 'vertex' });
    }
    indexEdgesAndFaces(mesh);
    return true;
}

/** Under vitest, every kept cell size is compared with one measured whole. */
const CHECK_CELL_SIZE: boolean = KERNEL_SELF_CHECKS;

/**
 * Whether {@link settleLoadedMesh}'s format migrations (5a, 5c) could
 * find something in `mesh`: a face-less wire with a `.next` or `.prev`,
 * or an edge with the same flat face on both sides. A superset (an edge
 * across an opening, ADR-108 K9 row 2, has it too).
 */
function mayBeRepairedByLoad(mesh: HalfEdgeMesh): boolean {
    for (const e of mesh.halfEdges.values()) {
        const t = e.twin;
        if (!t) continue;
        if (e.face === null) {
            if (t.face === null && (e.next !== null || e.prev !== null)) return true;
        } else if (t.face === e.face && e.face.surface.kind === 'planar') {
            return true;
        }
    }
    return false;
}

/**
 * Put every edge and face of `mesh` into its spatial index (vertices are
 * the caller's). Each edge's halves together (ADR-110 phase 2: every half
 * of every use), `e` first; faces through `indexFace`, so a ruled face
 * picks up the S(0.5, 0.5) centroid. The index is rebuilt
 * with cells of `cell` if it has others, and then gives back its columns'
 * spare room (ADR-122 P1).
 * @internal
 */
export function indexEdgesAndFaces(mesh: HalfEdgeMesh, cell: number = modelCellSize(mesh)): void {
    if (cell !== mesh.spatialIndex.cellSize) {
        mesh.spatialIndex.setCellSize(cell);
        for (const v of mesh.vertices.values()) {
            mesh.spatialIndex.insert({ id: v.id, position: v.position, type: 'vertex' });
        }
    }
    // Filed in the order an ordered index keeps (`IndexOrder.ts`).
    const index = mesh.spatialIndex;
    index.inOrder = true;
    try {
        fileEdgesAndFaces(mesh);
    } finally {
        index.inOrder = false;
    }
    index.setOrder(meshIndexOrder(mesh));
    index.trim();
}

/** Every edge, each edge's halves together, then every face, into the index. */
function fileEdgesAndFaces(mesh: HalfEdgeMesh): void {
    const indexedEdges = new Set<string>();
    for (const e of mesh.halfEdges.values()) {
        if (indexedEdges.has(e.id)) continue;
        for (const x of halfEdgesOfEdge(e)) {
            if (indexedEdges.has(x.id)) continue;
            const startV = x.twin ? x.twin.vertex : x.vertex;
            const endV = x.vertex;
            mesh.spatialIndex.insert({
                id: x.id,
                position: startV.position,
                type: 'edge',
                start: startV.position,
                end: endV.position,
            } as SpatialItem);
            indexedEdges.add(x.id);
        }
    }
    for (const f of mesh.faces.values()) {
        if (!f.outerLoop) continue;
        // A face whose loop does not close loads unindexed: a document
        // holding one still opens, for the validator to report.
        try { mesh.indexFace(f); } catch (err) {
            if (!(err instanceof FaceLoopCorruption)) throw err;
            mesh.onWarning?.(`load: ${err.message}`);
        }
    }
}
