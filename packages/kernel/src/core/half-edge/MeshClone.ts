/**
 * MeshClone — copy a {@link HalfEdgeMesh} without a JSON round trip
 * (plan 122).
 *
 * `HalfEdgeMesh.clone()` was `fromJSON(toJSON())`: every entity became a
 * record of id strings, then every link was found again by its id. This
 * makes each entity's copy directly and links the copies through the
 * source's own objects. What it produces is, by construction, what that
 * round trip produced:
 *
 * - each field is copied exactly when `meshToJSON` would write it, and
 *   read back through the same parser `meshFromJSON` uses (tags, lineage,
 *   crease, tolerance, parametric trim, edge curve, face surface), so a
 *   copy never aliases the source's values;
 * - links are resolved in the same order and to the same entities (by
 *   identity, falling back to the id where the source points at an entity
 *   its maps do not hold, as an id lookup would);
 * - the vertex ring is copied where `meshToJSON` stores it and derived
 *   from the threading where it does not (ADR-109 D3);
 * - the load's own tail runs on the copy: curve sharing
 *   ({@link shareEdgeCurves}), the ADR-109 migrations, trim hosts, grid
 *   twins and the spatial index ({@link settleLoadedMesh}), the
 *   derivation records ({@link readMeshRecords}) and the tolerance clamp.
 *
 * `MeshClone.test.ts` checks the copy's `toJSON` against the round trip's
 * on every fixture, and `MESH_CLONE_CHECK=1` checks every clone a run makes.
 *
 * The file format is not read or written here, so it cannot change.
 */
import { Vector3 } from '../math/linear';
import { newFace, newHalfEdge, newVertex } from './KernelJournal';
import { edgeCurveToJSON, edgeCurveFromJSON, LINE_CURVE } from './EdgeCurve';
import { loadRadialRing } from './RadialRingCore';
import { faceSurfaceToJSON, faceSurfaceFromJSON } from './FaceSurface';
import { paramTrimFromJSON, paramTrimToJSON } from './ParametricTrim';
import { clampLoadedTolerances, parseTolerance } from './EntityTolerance';
import { cloneEntityLineage, parseEntityLineage } from '../lineage';
import { cloneCreaseMark, parseCreaseMark } from '../folding/CreaseMark';
import { cloneCurvedFoldRecord } from './CurvedFoldRecord';
import { parseTagSet, tagSetToJSON } from '../tags/TagSet';
import { cloneRecognized } from './RecognizedSurface';
import { writeVertexRingFromThreading } from './VertexRing';
import { markMayHide } from './MayHide';
import { meshRecordsToJSON, readMeshRecords, settleLoadedMesh, shareEdgeCurves } from './HalfEdgeMeshIO';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { hostEnvVar, KERNEL_SELF_CHECKS } from '../hostEnvironment';

/**
 * Under vitest with `MESH_CLONE_CHECK=1`, every {@link HalfEdgeMesh.clone}
 * also makes the JSON round trip and throws if the two copies save
 * differently.
 * @internal
 */
export const CHECK_MESH_CLONE: boolean =
    KERNEL_SELF_CHECKS
    && hostEnvVar('MESH_CLONE_CHECK') === '1';

const NO_LABELS: ReadonlySet<HalfEdge> = new Set();

/**
 * Whether every entity of `src` sits in its map under its own id. When
 * one does not, an id lookup and an identity lookup could disagree, and
 * {@link cloneMeshInto} leaves the copy to the JSON round trip.
 */
function keyedByOwnIds(src: HalfEdgeMesh): boolean {
    for (const [k, v] of src.vertices) if (v.id !== k) return false;
    for (const [k, e] of src.halfEdges) if (e.id !== k) return false;
    for (const [k, f] of src.faces) if (f.id !== k) return false;
    return true;
}

/**
 * Fill the empty mesh `out` with a copy of `src`. Returns `false`, having
 * changed nothing, when `src` holds an entity under another entity's id
 * (the caller then copies through JSON).
 * @internal
 */
export function cloneMeshInto(src: HalfEdgeMesh, out: HalfEdgeMesh): boolean {
    if (!keyedByOwnIds(src)) return false;
    out.vertices.clear();
    out.halfEdges.clear();
    out.faces.clear();
    out.spatialIndex.clear();
    let readTolerance = false;

    const vOf = new Map<Vertex, Vertex>();
    const eOf = new Map<HalfEdge, HalfEdge>();
    const fOf = new Map<Face, Face>();
    const vAt = (v: Vertex | null | undefined): Vertex | null =>
        v ? (vOf.get(v) ?? out.vertices.get(v.id) ?? null) : null;
    const eAt = (e: HalfEdge | null | undefined): HalfEdge | null =>
        e ? (eOf.get(e) ?? out.halfEdges.get(e.id) ?? null) : null;
    const fAt = (f: Face | null | undefined): Face | null =>
        f ? (fOf.get(f) ?? out.faces.get(f.id) ?? null) : null;

    // 1. Vertices, each indexed as it is made (meshFromJSON step 1).
    for (const s of src.vertices.values()) {
        const p = s.position;
        const v: Vertex = newVertex({ id: s.id, position: new Vector3(p.x, p.y, p.z), halfEdge: null });
        if (s.isPoint) v.isPoint = true;
        if (s.tags) { const tags = parseTagSet(tagSetToJSON(s.tags)); if (tags) v.tags = tags; }
        if (s.hidden) { v.hidden = true; markMayHide(out); }
        if (s.tol !== undefined) { const tol = parseTolerance(s.tol); if (tol !== undefined) { v.tol = tol; readTolerance = true; } }
        out.vertices.set(v.id, v);
        vOf.set(s, v);
        out.spatialIndex.insert({ id: v.id, position: v.position, type: 'vertex' });
    }

    // 2. Faces, unlinked.
    for (const s of src.faces.values()) {
        const f: Face = newFace({ id: s.id, outerLoop: null, innerLoops: [], surface: { kind: 'planar' } });
        if (s.color) f.color = s.color;
        if (s.kind === 'exterior' || s.kind === 'interior') f.kind = s.kind;
        if (s.semanticType === 'wall' || s.semanticType === 'floor'
            || s.semanticType === 'roof' || s.semanticType === 'undefined') f.semanticType = s.semanticType;
        if (s.lid) f.lid = true;
        if (s.recognized) f.recognized = cloneRecognized(s.recognized);
        if (s.source) f.source = s.source;
        if (s.lineage) { const lineage = parseEntityLineage(cloneEntityLineage(s.lineage)); if (lineage) f.lineage = lineage; }
        if (s.tags) { const tags = parseTagSet(tagSetToJSON(s.tags)); if (tags) f.tags = tags; }
        if (s.hidden) { f.hidden = true; markMayHide(out); }
        out.faces.set(f.id, f);
        fOf.set(s, f);
    }

    // 3. Half-edges, unlinked.
    for (const s of src.halfEdges.values()) {
        const e: HalfEdge = newHalfEdge({
            id: s.id,
            vertex: vAt(s.vertex)!,
            twin: null,
            next: null,
            prev: null,
            rotationNext: null,
            radialNext: null,
            face: fAt(s.face),
            curve: s.curve.type !== 'line' ? edgeCurveFromJSON(edgeCurveToJSON(s.curve)) : LINE_CURVE,
        });
        if (s.isSoft) e.isSoft = true;
        if (s.curveForward !== undefined) e.curveForward = s.curveForward;
        if (s.lineage) { const lineage = parseEntityLineage(cloneEntityLineage(s.lineage)); if (lineage) e.lineage = lineage; }
        if (s.attachedToEdgeId) e.attachedToEdgeId = s.attachedToEdgeId;
        if (s.crease) { const crease = parseCreaseMark(cloneCreaseMark(s.crease)); if (crease) e.crease = crease; }
        // Its fold-step angles and a folded curved sheet's flat state: a
        // fold dry-run on a copy reads them as the commit does (`meshToJSON` saves both).
        if (s.foldSteps) e.foldSteps = [...s.foldSteps];
        if (s.foldStrain !== undefined) e.foldStrain = s.foldStrain;
        if (s.curvedFold) e.curvedFold = cloneCurvedFoldRecord(s.curvedFold);
        if (s.tags) { const tags = parseTagSet(tagSetToJSON(s.tags)); if (tags) e.tags = tags; }
        if (s.hidden) { e.hidden = true; markMayHide(out); }
        if (s.tol !== undefined) { const tol = parseTolerance(s.tol); if (tol !== undefined) { e.tol = tol; readTolerance = true; } }
        if (s.glued !== undefined) e.glued = s.glued;
        if (s.paramTrim) { const trim = paramTrimFromJSON(paramTrimToJSON(s.paramTrim)); if (trim) e.paramTrim = trim; }
        out.halfEdges.set(e.id, e);
        eOf.set(s, e);
    }

    // 4. Links. The ring is copied where meshToJSON stores it (it differs
    //    from `twin.next`) and derived from the threading where it does not.
    const deriveRing: HalfEdge[] = [];
    let storesRadialRing = false;
    for (const [s, e] of eOf) {
        if (s.twin) e.twin = eAt(s.twin);
        if (s.next) e.next = eAt(s.next);
        if (s.prev) e.prev = eAt(s.prev);
        const derived = s.twin ? s.twin.next : null;
        if (s.rotationNext !== derived) e.rotationNext = eAt(s.rotationNext);
        else deriveRing.push(e);
        if (s.radialNext) {
            e.radialNext = eAt(s.radialNext);
            storesRadialRing = true;
        }
    }
    writeVertexRingFromThreading(deriveRing);
    if (storesRadialRing) void loadRadialRing().catch(() => undefined);
    shareEdgeCurves(out, storesRadialRing);

    // 5. Vertex → half-edge, face → loops and surface.
    for (const [s, v] of vOf) {
        if (s.halfEdge) v.halfEdge = eAt(s.halfEdge);
    }
    for (const [s, f] of fOf) {
        if (s.outerLoop) f.outerLoop = eAt(s.outerLoop);
        for (const r of s.innerLoops) {
            const h = eAt(r);
            if (h) f.innerLoops.push(h);
        }
        if (s.surface.kind !== 'planar') f.surface = faceSurfaceFromJSON(faceSurfaceToJSON(s.surface), out.halfEdges);
    }

    settleLoadedMesh(out, NO_LABELS);
    readMeshRecords(out, meshRecordsToJSON(src));
    if (readTolerance) clampLoadedTolerances(out);
    return true;
}
