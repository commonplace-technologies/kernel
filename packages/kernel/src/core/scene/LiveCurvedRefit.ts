/**
 * ADR-106 Q5, option B — the live composite's curved walls, re-fitted when
 * a drag settles.
 *
 * The live compositor (manifold-3d) works on facets: a curved wall that a
 * void cuts, or that another solid meets, comes back as a band of flat
 * facets. While the composite is changing (a drag, an Offset preview) that
 * is what is drawn, because a compose must keep up with the pointer. Once
 * it has stopped changing, the scene graph asks this module for a version of
 * the SAME composite with every such band put back on its own surface, and
 * swaps it in for display, picking and snapping (live refit scheduler
 * decides when).
 *
 * **How.** Not a second Boolean: manifold has already decided the topology,
 * and every composed face knows which input face its triangles came from
 * (`ComposedFaceSources`, manifold's `MeshGL.faceID`). That lineage is
 * exactly what the Bake re-fit groups by (ADR-026 §G,
 * `bsp/TrimmedRailRefit.refitTrimmedCurvedFaces`): each input face becomes
 * a source tag, a curved one carrying its rail pair by value
 * (`railPairOfFace`), and the re-fit runs on a COPY of the composed solids.
 * Every cut vertex goes onto its surface (and onto the curve two curved
 * surfaces share, ADR-106 Phase 3), each facet band is dissolved into one
 * `ruled` / `trimmed-rail` face, and runs of chords become arcs or
 * `surface-intersection` edges. Faces, edges and vertices the re-fit did
 * not touch keep their composed ids, so most of the composite's maps carry
 * over unchanged; the rest are remapped by source ({@link remapComposition}).
 *
 * **Validate or bail.** The re-fit is a display refinement; it must never
 * change what the composite IS. It is returned only when (a) the faceted
 * composite validates as a closed `+1` solid, (b) the re-fit validates the
 * same way, (c) shell count, genus and Euler characteristic are unchanged,
 * and (d) the enclosed volume agrees within the chord tolerance of the
 * compositor's own tessellation (`|ΔV| ≤ A·2δ`, `δ` the render deviation:
 * each side is within `δ` of the true surface). Anything else returns a
 * typed bail and the faceted composite stays on screen; nothing is shown to
 * the user.
 *
 * Lazy: loaded with the BSP chunk on the first settle that needs it
 * (scene graph). Do not import it from first-paint code.
 * @internal
 */
import { carryComposedFaceTags } from '../half-edge/composedFaceTags';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import { halfEdgeToMeshGL } from '../half-edge/MeshGLConverter';
import type {
    ComposedFaceSources,
    PolyhedralCompositionResult,
    PrimaryToComposedMaps,
} from '../half-edge/LiveComposer';
import { railPairOfFace } from '../half-edge/SurfaceIntersectionImprint';
import { gridSurfaceOfFace } from '../half-edge/TrimmedPatch';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { isCurvedFaceDescription } from './IntersectionOverlay';
import type { SourceFaceTag } from '../bsp/BspTree';
import type { SourceFaceRegistry } from '../bsp/FaceRetag';
import { refitTrimmedCurvedFaces, type TrimmedRailRefitReport } from '../bsp/TrimmedRailRefit';
import { decodeComposition, decodeMesh, encodeComposition, type LiveRefitWireIn, type LiveRefitWireOut } from './LiveRefitWire';
import { meshRenderDeviation } from '../half-edge/RenderDeviation';

/**
 * Why a live re-fit was not used.
 * @internal
 */
export type LiveRefitBail =
    | 'no-lineage'
    | 'no-curved-source'
    | 'faceted-invalid'
    | 'nothing-refitted'
    | 'refit-threw'
    | 'refit-invalid'
    | 'topology-changed'
    | 'volume-disagrees';

/**
 * A composition result, re-fitted: the same maps as the composer's,
 * rebuilt for the re-fitted mesh.
 * @internal
 */
export interface LiveRefitSuccess {
    ok: true;
    result: PolyhedralCompositionResult;
    report: TrimmedRailRefitReport;
    /** Enclosed volume of the faceted and the re-fitted composite, and the tolerance they agreed within. */
    volume: { faceted: number; refitted: number; tolerance: number };
}

/** @internal */
export type LiveRefitOutcome = LiveRefitSuccess | {
    ok: false;
    reason: LiveRefitBail;
    report?: TrimmedRailRefitReport;
    /** The first validator errors, for a `refit-invalid` bail (logs only). */
    errors?: string[];
};

/**
 * The input shells a composition was made from, in the order the composer
 * numbered them (`positives[i]`, `negatives[i]`), placed in the composing
 * frame.
 * @internal
 */
export interface LiveRefitOperands {
    /** `null` for an operand with no curved face: the re-fit reads only curved sources. */
    positives: readonly (HalfEdgeMesh | null)[];
    negatives: readonly (HalfEdgeMesh | null)[];
}

/** The source tag of one input face, as the BSP gateway would have written it. */
function tagOf(meshId: string, operand: HalfEdgeMesh, face: Face): SourceFaceTag {
    const s = face.surface;
    const curved = isCurvedFaceDescription(face);
    const tag: SourceFaceTag = {
        meshId,
        faceId: face.id,
        sourceKind: s.kind,
        ...(curved ? { curved: true } : {}),
    };
    if (!curved) return tag;
    // ADR-108 K4 — a grid kind (or a region of one): its surface by value.
    const grid = gridSurfaceOfFace(face);
    if (grid) {
        tag.patch = grid;
        if (s.kind === 'trimmed-patch' && grid.kind !== 'nurbs-surface') tag.sourceKind = grid.kind;
        return tag;
    }
    const rails = railPairOfFace(face);
    if (rails) {
        tag.rails = rails.rails;
        if (s.kind === 'trimmed-rail') tag.sourceKind = rails.sourceKind;
        return tag;
    }
    // ADR-108 K4 — an Offset bump's side wall, or its lifted cap: the
    // surface by value, through the rims' host (`TrimRimRail`).
    const rims = developedArcImplOrNull()?.trimRim.railsOfFace(face) ?? null;
    if (rims) {
        tag.rails = rims;
        return tag;
    }
    // A decal or window pane lying on its wall is a piece of the wall's
    // surface (ADR-026 §G slice 3): grouped with the wall.
    if (s.kind === 'host-patch' && s.offset === 0) {
        const host = operand.faces.get(s.hostFaceId);
        const hostRails = host && host !== face ? railPairOfFace(host) : null;
        if (host && hostRails) {
            tag.host = { meshId, faceId: host.id, sourceKind: hostRails.sourceKind, curved: true, rails: hostRails.rails };
        }
    }
    return tag;
}

/** Volume and surface area of a closed mesh, on the compositor's own tessellation. */
function measure(mesh: HalfEdgeMesh): { volume: number; area: number } {
    const soup = halfEdgeToMeshGL(mesh, 1);
    const p = soup.vertProperties, t = soup.triVerts;
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), ab = new Vector3(), ac = new Vector3();
    let v6 = 0, area2 = 0;
    for (let i = 0; i < t.length; i += 3) {
        a.fromArray(p, t[i] * 3);
        b.fromArray(p, t[i + 1] * 3);
        c.fromArray(p, t[i + 2] * 3);
        v6 += a.dot(ab.copy(b).cross(c));
        area2 += ab.subVectors(b, a).cross(ac.subVectors(c, a)).length();
    }
    return { volume: v6 / 6, area: area2 / 2 };
}

function sameTopology(a: HalfEdgeMesh, b: HalfEdgeMesh): boolean {
    const ea = computeEulerPoincareCounts(a);
    const eb = computeEulerPoincareCounts(b);
    return ea.C === eb.C && ea.G === eb.G && ea.V - ea.E + ea.F - ea.H === eb.V - eb.E + eb.F - eb.H;
}

/**
 * Re-fit the curved walls of one composition. Pure: `composed.mesh` and the
 * operands are read, never changed; the re-fit runs on a copy.
 * @internal
 */
export function refitComposition(
    composed: PolyhedralCompositionResult,
    operands: LiveRefitOperands,
): LiveRefitOutcome {
    const sources = composed.faceSources;
    if (!sources) return { ok: false, reason: 'no-lineage' };
    const lineage = registryOf(sources, operands);
    if (!lineage) return { ok: false, reason: 'no-curved-source' };
    const { registry, faceSources } = lineage;

    const faceted = composed.mesh;
    if (validateMesh(faceted, '+1', { expectClosed: true }).length > 0) return { ok: false, reason: 'faceted-invalid' };

    const copy = new HalfEdgeMesh();
    copy.fromJSON(faceted.toJSON());
    let report: TrimmedRailRefitReport;
    try {
        const made = new Map<string, Set<number>>();
        report = refitTrimmedCurvedFaces(copy, faceSources, registry, made);
        // ADR-128 D2: a re-fitted wall keeps its source face's tags.
        carryComposedFaceTags(copy, made, sources.inputFaces, operands.positives, operands.negatives, made.keys());
    } catch {
        return { ok: false, reason: 'refit-threw' };
    }
    if (report.refitted.length === 0) return { ok: false, reason: 'nothing-refitted', report };
    const errors = validateMesh(copy, '+1', { expectClosed: true });
    if (errors.length > 0) return { ok: false, reason: 'refit-invalid', report, errors: errors.slice(0, 5) };
    if (!sameTopology(faceted, copy)) return { ok: false, reason: 'topology-changed', report };

    const before = measure(faceted);
    const after = measure(copy);
    // Each surface was chorded at its own render deviation.
    const dev = Math.max(meshRenderDeviation(faceted), meshRenderDeviation(copy));
    const tolerance = Math.max(before.area, after.area) * 2 * dev;
    if (!(Math.abs(before.volume - after.volume) <= tolerance)) {
        return { ok: false, reason: 'volume-disagrees', report, errors: [`volume ${before.volume} → ${after.volume} (tolerance ${tolerance})`] };
    }

    return {
        ok: true,
        result: remapComposition(composed, copy, report, registry, faceSources),
        report,
        volume: { faceted: before.volume, refitted: after.volume, tolerance },
    };
}

/**
 * Source tags for every numbered input face, and the composed face →
 * source map the re-fit groups by; `null` when no input face is curved.
 * Under the re-fit a patch lying on its wall counts as the wall, so its
 * numeric id is replaced by the wall's (as `assembleBrep` keys sources by
 * `meshId|faceId`).
 */
function registryOf(
    sources: ComposedFaceSources,
    operands: LiveRefitOperands,
): { registry: SourceFaceRegistry; faceSources: Map<string, Set<number>> } | null {
    const registry: SourceFaceRegistry = { byId: new Map() };
    const idByKey = new Map<string, number>();
    const canonical = new Map<number, number>();
    let curved = false;
    for (const [id, ref] of sources.inputFaces) {
        const operand = (ref.sign === '+1' ? operands.positives : operands.negatives)[ref.index];
        const face = operand?.faces.get(ref.faceId);
        if (!operand || !face) continue;
        const own = tagOf(`${ref.sign}${ref.index}`, operand, face);
        const tag = own.host && !own.rails ? own.host : own;
        if (tag.curved) curved = true;
        const key = `${tag.meshId}|${tag.faceId}`;
        const known = idByKey.get(key);
        if (known !== undefined) {
            canonical.set(id, known);
            if (tag === own) registry.byId.set(known, tag);
            continue;
        }
        idByKey.set(key, id);
        canonical.set(id, id);
        registry.byId.set(id, tag);
    }
    if (!curved) return null;
    const faceSources = new Map<string, Set<number>>();
    for (const [faceId, ids] of sources.composedFaceToInputFaceIds) {
        const set = new Set<number>();
        for (const id of ids) set.add(canonical.get(id) ?? id);
        faceSources.set(faceId, set);
    }
    return { registry, faceSources };
}

/**
 * The composer's maps, rebuilt for the re-fitted mesh. A face the re-fit
 * made stands for every facet of the same source it replaced: it takes
 * their run origin, their interior tag and color, and their place in the
 * primary → composed face map. Half-edges and vertices the re-fit removed
 * drop out of the maps; cut edges are re-derived from the run origins, as
 * the composer derives them.
 */
function remapComposition(
    composed: PolyhedralCompositionResult,
    mesh: HalfEdgeMesh,
    report: TrimmedRailRefitReport,
    registry: SourceFaceRegistry,
    groupedSources: ReadonlyMap<string, ReadonlySet<number>>,
): PolyhedralCompositionResult {
    const sources = composed.faceSources!;
    const sourceKey = (id: number): string | null => {
        const t = registry.byId.get(id);
        return t ? `${t.meshId}|${t.faceId}` : null;
    };
    // Old (gone) face → the source keys its triangles came from.
    const newFacesBySource = new Map<string, string[]>();
    for (const r of report.refitted) {
        if (!mesh.faces.has(r.faceId)) continue;
        const list = newFacesBySource.get(r.source) ?? [];
        list.push(r.faceId);
        newFacesBySource.set(r.source, list);
    }
    const replacedBy = new Map<string, string[]>();
    for (const [oldId, ids] of groupedSources) {
        if (mesh.faces.has(oldId)) continue;
        const repl = new Set<string>();
        for (const id of ids) {
            const key = sourceKey(id);
            for (const nf of (key && newFacesBySource.get(key)) || []) repl.add(nf);
        }
        replacedBy.set(oldId, [...repl]);
    }

    const faceOrigins = new Map<string, number>();
    for (const [id, o] of composed.faceOrigins ?? []) if (mesh.faces.has(id)) faceOrigins.set(id, o);
    const interiorFaceToNegativeIndex = new Map<string, number>();
    for (const [id, n] of composed.interiorFaceToNegativeIndex ?? []) if (mesh.faces.has(id)) interiorFaceToNegativeIndex.set(id, n);
    const composedFaceToInputFaceIds = new Map<string, Set<number>>();
    for (const [id, ids] of sources.composedFaceToInputFaceIds) {
        if (mesh.faces.has(id)) composedFaceToInputFaceIds.set(id, new Set(ids));
    }
    for (const [oldId, repl] of replacedBy) {
        const old = composed.mesh.faces.get(oldId);
        const origin = composed.faceOrigins?.get(oldId);
        const neg = composed.interiorFaceToNegativeIndex?.get(oldId);
        for (const nid of repl) {
            const nf = mesh.faces.get(nid)!;
            if (origin !== undefined && !faceOrigins.has(nid)) faceOrigins.set(nid, origin);
            if (neg !== undefined && !interiorFaceToNegativeIndex.has(nid)) interiorFaceToNegativeIndex.set(nid, neg);
            if (old) {
                if (old.kind !== undefined && nf.kind === undefined) nf.kind = old.kind;
                if (old.color !== undefined && nf.color === undefined) nf.color = old.color;
                if (old.semanticType !== undefined && nf.semanticType === undefined) nf.semanticType = old.semanticType;
            }
            const set = composedFaceToInputFaceIds.get(nid) ?? new Set<number>();
            for (const id of sources.composedFaceToInputFaceIds.get(oldId) ?? []) set.add(id);
            composedFaceToInputFaceIds.set(nid, set);
        }
    }
    const interiorFaceIds: string[] = [];
    for (const face of mesh.faces.values()) if (face.kind === 'interior') interiorFaceIds.push(face.id);

    const remapIds = (m: Map<string, Set<string>>, alive: (id: string) => boolean, faceMap: boolean) => {
        const out = new Map<string, Set<string>>();
        for (const [primary, ids] of m) {
            const next = new Set<string>();
            for (const id of ids) {
                if (alive(id)) next.add(id);
                else if (faceMap) for (const r of replacedBy.get(id) ?? []) next.add(r);
            }
            if (next.size > 0) out.set(primary, next);
        }
        return out;
    };
    const p2c = composed.primaryToComposed;
    const primaryToComposed: PrimaryToComposedMaps | undefined = p2c && {
        faces: remapIds(p2c.faces, (id) => mesh.faces.has(id), true),
        vertices: remapIds(p2c.vertices, (id) => mesh.vertices.has(id), false),
        halfEdges: remapIds(p2c.halfEdges, (id) => mesh.halfEdges.has(id), false),
    };

    // Cut edges: one face of a positive shell, one of a negative (the
    // composer's rule, on the new mesh).
    const cutEdgeOrigins = new Map<string, number>();
    const negOf = new Map<number, number>();
    for (const [faceId, n] of interiorFaceToNegativeIndex) {
        const o = faceOrigins.get(faceId);
        if (o !== undefined) negOf.set(o, n);
    }
    if (composed.cutEdgeOrigins && composed.cutEdgeOrigins.size > 0) {
        for (const he of mesh.halfEdges.values()) {
            if (!he.twin || !he.face || !he.twin.face || he.id > he.twin.id) continue;
            const a = faceOrigins.get(he.face.id), b = faceOrigins.get(he.twin.face.id);
            if (a === undefined || b === undefined) continue;
            const na = negOf.get(a), nb = negOf.get(b);
            if ((na === undefined) === (nb === undefined)) continue;
            const n = (na ?? nb)!;
            cutEdgeOrigins.set(he.id, n);
            cutEdgeOrigins.set(he.twin.id, n);
        }
    }

    return {
        mesh,
        interiorFaceIds,
        interiorFaceToNegativeIndex,
        faceOrigins,
        cutEdgeOrigins,
        primaryToComposed,
        faceSources: { composedFaceToInputFaceIds, inputFaces: sources.inputFaces },
    };
}

/**
 * One job as data in, one result as data out: what the worker runs, and
 * what the main thread runs when there is no worker. The caller must have
 * loaded the developed-arc evaluator (`trimmed-rail` validation needs it).
 * @internal
 */
export function runLiveRefitWire(input: LiveRefitWireIn): LiveRefitWireOut {
    const composed = decodeComposition(input.composed);
    const out = refitComposition(composed, {
        positives: input.positives.map(decodeMesh),
        negatives: input.negatives.map(decodeMesh),
    });
    if (!out.ok) return { id: input.id, ok: false, reason: out.reason, ...(out.report ? { report: out.report } : {}) };
    return { id: input.id, ok: true, composed: encodeComposition(out.result), report: out.report, volume: out.volume };
}
