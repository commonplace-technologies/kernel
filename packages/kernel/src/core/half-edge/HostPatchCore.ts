/**
 * ADR-026 4c-3a — the eager core of the `host-patch` face kind.
 *
 * Everything that has to exist at first paint is here, and it is tiny: the
 * registry for the host-patch implementation, its memoized loader, and the
 * typed fallbacks used while it is still loading. The implementation
 * (validator rule 18, the ADR-043 policy, and the render emitter that puts
 * a patch on its host's grid) lives in `HostPatch.ts`, reached only through
 * {@link loadHostPatchImpl} — the same split 4c-2 made for the developed-arc
 * evaluator (`DevelopedArcCore.ts`), and for the same reason: the
 * first-paint budget.
 *
 * Until the implementation is registered:
 *  - rule 18 reports `host-patch not loaded` (once, naming the
 *    first host-patch face) — the validator never silently passes one;
 *  - the ADR-043 policy REFUSES every edit on a patch (`permitted:
 *    'reject'`);
 *  - the render path emits a patch the way it emitted the same face as
 *    `planar` before this kind existed, and holed hosts take the
 *    pre-4c-3a path — i.e. nothing gets worse, and the load is started.
 *
 * A mesh only acquires a host-patch face by deserializing one (which
 * starts the load — `faceSurfaceFromJSON`) or by an op that creates one;
 * async callers `await loadHostPatchImpl()` first.
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { ChordDeviation } from './RenderDeviation';
import type { EditAnalysis, FaceKindInvariantPolicy, TopologyEdit } from './FaceKindInvariantPolicy';
import { developedArcImplOrNull, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { hasRails } from './FaceSurface';
import { editLane } from './EditLane';
import { isGridKind } from './GridCarrier';
import { say, sentences } from '../messages/say';

/**
 * ADR-026 4c-7 — is `face` a developed-circle disc: a `host-patch` whose
 * outer loop is ONE self-loop `developed-arc` trim (an imprinted decal, or
 * the cap of a bump raised from one)? Only these take the disc bump. Every
 * other `host-patch` — a Phase 4 / Q8 window pane (`uv-line` / `uv-arc`
 * trims and rulings) — keeps the ordinary sub-region path. O(1).
 * @internal
 */
export function isDevelopedDiscFace(face: Face): boolean {
    const he = face.outerLoop;
    const c = he?.curve;
    return face.surface.kind === 'host-patch' && !!he && he.next === he
        && c?.type === 'surface-trim' && c.uvCurve.type === 'developed-arc';
}

/**
 * ADR-108 D7 — is `face` a geodesic-circle disc: a `host-patch` whose outer
 * loop is ONE self-loop `geodesic-circle` trim (a circle drawn on a wall
 * that does not unroll, or the cap of a bump raised from one)? O(1).
 * @internal
 */
export function isGeodesicDiscFace(face: Face): boolean {
    const he = face.outerLoop;
    const c = he?.curve;
    return face.surface.kind === 'host-patch' && !!he && he.next === he
        && c?.type === 'surface-trim' && c.uvCurve.type === 'geodesic-circle';
}

/**
 * Is `face` a circle drawn on a curved wall — a developed disc
 * ({@link isDevelopedDiscFace}) or a geodesic one
 * ({@link isGeodesicDiscFace})? These take the disc bump, the disc
 * re-offset and the straight drill (`DevelopedDiscBump`,
 * `DevelopedDiscThroughCut`; geodesic since ADR-108 D7). O(1).
 * @internal
 */
export function isIntrinsicDiscFace(face: Face): boolean {
    return isDevelopedDiscFace(face) || isGeodesicDiscFace(face);
}

/**
 * ADR-026 4c-X — a disc ({@link isIntrinsicDiscFace}) or a piece of a split
 * circle: a `host-patch` with no holes whose every edge is a developed-arc
 * or geodesic-circle stretch on its host at its offset. These take the
 * bump and the re-offset (`DevelopedDiscBump`, `CirclePieceBump`). O(loop).
 * @internal
 */
export function isIntrinsicPatchFace(face: Face): boolean {
    if (isIntrinsicDiscFace(face)) return true;
    const s = face.surface;
    if (s.kind !== 'host-patch' || !face.outerLoop || face.innerLoops.length > 0) return false;
    let h: HalfEdge | null = face.outerLoop;
    for (let i = 0; h && i < 4096; i++) {
        const c = h.curve;
        if (c.type !== 'surface-trim' || (c.uvCurve.type !== 'developed-arc' && c.uvCurve.type !== 'geodesic-circle')
            || c.hostFaceId !== s.hostFaceId || (c.offset ?? 0) !== s.offset) return false;
        h = h.next;
        if (h === face.outerLoop) return true;
    }
    return false;
}

/**
 * ADR-026 4c-7 — is `face` the side wall of an Offset bump: a `ruled` face
 * whose two rails are `surface-trim`s? O(1).
 * @internal
 */
export function isTrimRailWall(face: Face): boolean {
    const s = face.surface;
    return s.kind === 'ruled' && s.railA.curve.type === 'surface-trim' && s.railB.curve.type === 'surface-trim';
}

/**
 * ADR-026 4c-3c, plan 2026-11-24 T5–T8 — what the on-screen renderer
 * draws from the tessellation core: every face, de-indexed into
 * triangles. A face the core filled over holes it could not trim is left
 * out and keeps the viewport's own path.
 * @internal
 */
export interface HostPatchViewportFill {
    /**
     * Face id → triangles (xyz per vertex) and matching normals, each
     * vertex's normal averaged over the face's triangles at that point;
     * `corners` maps a vertex slot that sits on a model vertex to that
     * vertex's id (the slots a drag moves and soft edges smooth).
     */
    faces: Map<string, {
        positions: number[];
        normals: number[];
        corners?: Map<number, string>;
        /**
         * A ruled strip's layout, for its curvature ramp and rulings:
         * `columns` cells along its rails, each cut into `rows`, two
         * triangles a cell, column by column.
         */
        ruling?: { columns: number; rows: number };
        /** Wound as the face's loops run already (a flat face's): not turned. */
        wound?: boolean;
    }>;
    /** Half-edge id → the rim polyline in that half-edge's walk order —
     * the very samples the host and the patch share. Both halves of a rim
     * edge are present. */
    rimPolylines: Map<string, Vector3[]>;
    /**
     * Drawn after an edit from the fill `from`: the face and rim ids
     * whose drawing differs from that fill's (added and removed ones
     * included); every other drawing is the same object.
     */
    changed?: { from: HostPatchViewportFill; faces: ReadonlySet<string>; rims: ReadonlySet<string> };
}

/**
 * The lazily-loaded implementation.
 * @internal
 */
export interface HostPatchImpl {
    /** Validator rule 18. */
    validateHostPatchFaces(mesh: HalfEdgeMesh): string[];
    /** The ADR-043 policy for `host-patch` faces. */
    analyzeEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis;
    /** ADR-026 4c-3c — the viewport fill; `null` when the mesh has no
     * host-patch face and no holed curved rail wall. `edit`: what the
     * mesh's change journal read since `last`, the caller's fill before
     * (a face no write reaches keeps its drawing). `deviation`: the chord
     * rule (the core's own by default; a host may ask for a finer one). */
    viewportFill(mesh: HalfEdgeMesh, edit?: { written: readonly unknown[]; last: HostPatchViewportFill }, deviation?: ChordDeviation): HostPatchViewportFill | null;
    /** One face's triangles from the tessellation core, and whether they
     * are wound by its loops, or drawn whole over holes it could not trim
     * (`CoreFaceTriangles`); `null` when it draws nothing for the face. */
    faceTriangles(mesh: HalfEdgeMesh, face: Face, deviation?: ChordDeviation): { positions: number[]; wound: boolean; filled: boolean } | null;
}

/**
 * Load (once) the host-patch implementation off the first-paint path. It
 * rides in the developed-arc evaluator's lazy chunk, so this is that load.
 * @internal
 */
export const loadHostPatchImpl = loadDevelopedArcEvaluator;

/**
 * ADR-026 4c-3c — does the mesh carry a `host-patch` face? O(F), no
 * allocation; the viewport asks it once per rebuild.
 * @internal
 */
export function meshHasHostPatch(mesh: HalfEdgeMesh): boolean {
    for (const f of mesh.faces.values()) if (f.surface.kind === 'host-patch') return true;
    return false;
}

/**
 * A holed CURVED rail wall — a window or decal hole on a cylinder, cone or
 * band, with or without a patch in it (an erased pane leaves none). Its
 * interior needs the host's trimmed `(u, v)` grid: the viewport's
 * earcut-with-holes fallback flattens it, and on a closed band collapses
 * it. O(1) for an unholed face.
 * @internal
 */
export function isHoledCurvedRailWall(mesh: HalfEdgeMesh, face: Face): boolean {
    return face.innerLoops.length > 0 && hasRails(face.surface) && !editLane().isEffectivelyPlanar(mesh, face);
}

/**
 * Does the viewport draw this mesh from the tessellation core — a
 * `host-patch` or `trimmed-rail` face, a holed curved rail wall
 * ({@link isHoledCurvedRailWall}), a trimmed patch, or a grid-kind face
 * (tangent developable, rational or NURBS patch)? Such a face is sampled
 * on its own cells, with its rims split where its cells cross them, so
 * its neighbors must be drawn from the same rim samples or the drawing
 * leaves T-junctions along the edges they share (plan 2026-11-24, T5).
 * O(F), no allocation; the viewport and the overlays ask it once per
 * version.
 * @internal
 */
export function meshNeedsGridFill(mesh: HalfEdgeMesh): boolean {
    for (const f of mesh.faces.values()) {
        if (f.surface.kind === 'host-patch' || f.surface.kind === 'trimmed-rail'
            || isGridKind(f.surface.kind)
            || isHoledCurvedRailWall(mesh, f) || needsGridPatchFill(f)) return true;
    }
    return false;
}

/**
 * ADR-108 K4 — a `trimmed-patch` face, or a grid-kind face with holes: the
 * viewport's own grid tessellators read the whole domain, so these are
 * drawn from the composer's cell emitter (`TrimmedPatch.ts`).
 * @internal
 */
export function needsGridPatchFill(f: Face): boolean {
    const k = f.surface.kind;
    return k === 'trimmed-patch' || (f.innerLoops.length > 0
        && isGridKind(k));
}

/** The loaded implementation, or `null` (and the load started).
 * @internal */
export function hostPatchImplOrNull(): HostPatchImpl | null {
    return developedArcImplOrNull()?.hostPatch ?? null;
}

/**
 * Validator rule 18 entry point. Free for a mesh with no host-patch face;
 * reports rather than passes a patch it cannot check yet.
 * @internal
 */
export function checkHostPatchFaces(mesh: HalfEdgeMesh): string[] {
    for (const [id, f] of mesh.faces) {
        if (f.surface.kind !== 'host-patch') continue;
        const impl = hostPatchImplOrNull();
        return impl ? impl.validateHostPatchFaces(mesh) : [`Face ${id}: host-patch not loaded`];
    }
    return [];
}

/**
 * The registry entry for `host-patch` (ADR-043). Delegates to the loaded
 * implementation; refuses every edit, with a typed violation, while it is
 * loading.
 * @internal
 */
export const HOST_PATCH_POLICY: FaceKindInvariantPolicy = {
    kind: 'host-patch',
    analyzeEdit: (face, edit, mesh) => hostPatchImplOrNull()?.analyzeEdit(face, edit, mesh)
        ?? { resultKind: 'host-patch', brokenInvariants: [], permitted: 'reject', userExplanation: sentences(say('face-kind.loading')) },
};
