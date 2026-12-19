/**
 * A wall on a developable sheet: Thicken for paper.
 *
 * The plane solve of `OffsetWall.ts` holds planes, so it refuses a face
 * whose surface is a developable held by its edges (`developable-bezier`),
 * by a directrix (`tangent-developable`), or by value (`trimmed-rail`).
 * Such a face offsets EXACTLY along its own normals: `S + d·N` is again a
 * developable, the same `(u, v)` region of the offset rail pair. On a free sheet the push already builds that slab (`DevelopableSheetOffset.offsetDevelopableSheet`): the sheet, its offset,
 * and over each edge a wall along the normals, a rail edge's wall the
 * rail pair between the two rows, by value. A wall on a free developable
 * sheet is that slab, so this plans it and the build runs the same op.
 *
 * The originals stay where they are and keep their ids (the wall keeps
 * the faces it is given, ADR-101 D4); the offset copy is new.
 *
 * Taken when every selected face is a developable sheet on its own (no
 * face across any of its edges) and the trimmed-rail evaluator is loaded.
 * A sheet of several developable pieces joined along edges (a Developable
 * Brush chain) is built by `OffsetWallDevelopableChain`, which joins the
 * pieces' offsets along the edges they share; what it cannot build is
 * refused with its reason ({@link DevelopableWallRefusal}).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { claimHalfEdges, setLoopRoot } from './LinkSplice';
import type { OffsetWallPlan } from './OffsetWall';
import type { PlaneMoveVertex } from './PlaneResolve';
import { edgeStoresRadialRing, facesAroundEdge } from './RadialRingCore';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { buildJoinedSheetWall, JoinedSheetWallRefusal, planJoinedSheetWall } from './OffsetWallDevelopableChain';
import { TOLERANCES } from '../math/KernelTolerances';
import { say, sentences } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';

const DEVELOPABLE = new Set(['developable-bezier', 'tangent-developable', 'trimmed-rail']);
/** Kinds a piece of a joined sheet may also be: a flat or ruled piece between rails. */
const JOINABLE = new Set(['planar', 'ruled']);

/**
 * Why a wall on a developable sheet is refused: what a person reads after
 * `Offset: `.
 * @internal
 */
export class DevelopableWallRefusal extends Error {
    /** The short sentence for the footer's slot. */
    readonly short: string;
    constructor(short: string, message: string) {
        super(message);
        this.short = short;
        this.name = 'DevelopableWallRefusal';
    }
}

/** The refusal while the curved-surface offset's code is still loading. */
const stillLoading = (): DevelopableWallRefusal => new DevelopableWallRefusal(sentencesAtLoad(say('wall.loading#short')), sentencesAtLoad(say('wall.loading')));

/** Is `face` a developable sheet on its own: no face across any edge, and none standing on one? */
function isLoneSheet(mesh: HalfEdgeMesh, face: Face): boolean {
    const all = mesh.getFaceHalfEdges(face, 'all');
    return all.length > 0 && all.every((h) => h.twin !== null && h.twin.face === null
        && (!edgeStoresRadialRing(h) || facesAroundEdge(h).every((g) => g === face)));
}

/**
 * The wall plan of a selection of developable sheets, or `null` when no
 * selected face is developable (the caller keeps its own refusal).
 *
 * @throws {DevelopableWallRefusal} when a developable face is selected
 *   but the wall cannot be built: it is joined to another face, or the
 *   evaluator is still loading.
 * @internal
 */
export function planDevelopableSheetWall(mesh: HalfEdgeMesh, faces: readonly Face[]): OffsetWallPlan | null {
    if (faces.length === 0) return null;
    for (const face of faces) {
        if (mesh.faces.get(face.id) !== face || !(DEVELOPABLE.has(face.surface.kind) || JOINABLE.has(face.surface.kind))) return null;
    }
    const joined = !faces.every((f) => isLoneSheet(mesh, f));
    // A Brush chain may hold every piece as `ruled` (none it classified),
    // but a ruled face on a solid is the plane solve's to refuse.
    const selected = new Set(faces);
    // A sheet: open (some edge has no face across it), and every face across an edge selected. A closed solid is not one.
    const sheet = faces.some((f) => mesh.getFaceHalfEdges(f, 'all').some((h) => !h.twin?.face))
        && faces.every((f) => mesh.getFaceHalfEdges(f, 'all').every((h) => !h.twin?.face || selected.has(h.twin.face)));
    if (!faces.some((f) => DEVELOPABLE.has(f.surface.kind) || (joined && sheet && f.surface.kind === 'ruled'))) return null;
    if (joined) return planJoinedWall(mesh, faces);
    if (!faces.every((f) => DEVELOPABLE.has(f.surface.kind))) return null;
    const impl = trimmedRailImplOrNull();
    if (!impl) throw stillLoading();
    // Each corner's copy is `p + d·N(p)`: read N off a trial offset on a
    // copy of the mesh, which also tries the op the build will run.
    const trial = new (mesh.constructor as new () => HalfEdgeMesh)();
    trial.fromJSON(mesh.toJSON());
    const moves: PlaneMoveVertex[] = [];
    for (const face of faces) {
        const corners = mesh.getFaceVertices(face, 'all');
        const scale = sheetScale(corners);
        const probe = scale * TOLERANCES.flatPatternProbeRel;
        const copy = trial.faces.get(face.id);
        if (!copy || !(probe > 0)) return null;
        try {
            impl.offset.offset(trial, copy, probe);
        } catch (err) {
            throw new DevelopableWallRefusal(sentences(say('wall.failed#short')), err instanceof Error ? err.message : String(err));
        }
        for (const v of corners) {
            const moved = trial.vertices.get(v.id);
            if (!moved) return null;
            const rate = moved.position.clone().sub(v.position).divideScalar(probe);
            moves.push({ vertex: v, origin: v.position.clone(), rate: rate.normalize() });
        }
    }
    return {
        faces: [...faces], vertices: moves, arcs: [], rings: [], halved: [], splits: [],
        boundary: faces.flatMap((f) => mesh.getFaceHalfEdges(f, 'all')), removed: [], min: null, max: null, developable: true,
    };
}

/**
 * The wall plan of a sheet of developable pieces joined along their edges
 * (`OffsetWallDevelopableChain`): checked now, built at the thickness.
 */
function planJoinedWall(mesh: HalfEdgeMesh, faces: readonly Face[]): OffsetWallPlan {
    if (!trimmedRailImplOrNull()) throw stillLoading();
    let moves: PlaneMoveVertex[];
    try {
        moves = planJoinedSheetWall(mesh, faces).moves;
    } catch (err) {
        if (err instanceof JoinedSheetWallRefusal) throw new DevelopableWallRefusal(err.short, err.message);
        throw err;
    }
    return {
        faces: [...faces], vertices: moves, arcs: [], rings: [], halved: [], splits: [],
        boundary: faces.flatMap((f) => mesh.getFaceHalfEdges(f, 'all').filter((h) => !h.twin?.face)),
        removed: [], min: null, max: null, developable: 'joined',
    };
}

/** The diagonal of the corners' box. */
function sheetScale(corners: readonly Vertex[]): number {
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of corners) { lo.min(v.position); hi.max(v.position); }
    return corners.length > 0 ? hi.distanceTo(lo) : 0;
}

/**
 * Build a wall planned by {@link planDevelopableSheetWall}: each sheet's
 * slab, the sheet where it was (its id kept) and its offset copy at
 * `distance` along its normals. Returns the copies and the faces made
 * between them.
 * @internal
 */
export function buildDevelopableSheetWall(
    mesh: HalfEdgeMesh, plan: OffsetWallPlan, distance: number,
): { copies: Face[]; rims: Face[] } {
    const impl = trimmedRailImplOrNull();
    if (!impl) throw stillLoading();
    if (plan.developable === 'joined') {
        try {
            return buildJoinedSheetWall(mesh, plan.faces, distance);
        } catch (err) {
            if (err instanceof JoinedSheetWallRefusal) throw new DevelopableWallRefusal(err.short, err.message);
            throw err;
        }
    }
    const copies: Face[] = [];
    const rims: Face[] = [];
    for (const face of plan.faces) {
        const before = new Set(mesh.faces.keys());
        const origins = mesh.getFaceVertices(face, 'all').map((v) => v.position.clone());
        impl.offset.offset(mesh, face, distance);
        // The op moved `face` to the offset and made the sheet anew where it
        // was: swap the two faces' places, so the selected face is the one
        // that stays (its id, color and the like with it).
        const made = [...mesh.faces.values()].filter((f) => !before.has(f.id));
        const stayed = made.find((f) => liesOn(mesh, f, origins));
        if (stayed) swapPlaces(mesh, face, stayed);
        copies.push(stayed ?? face);
        for (const f of made) if (f !== stayed) rims.push(f);
    }
    return { copies, rims };
}

/** Is every corner of `f` on one of `origins`, and as many? */
function liesOn(mesh: HalfEdgeMesh, f: Face, origins: readonly Vector3[]): boolean {
    const corners = mesh.getFaceVertices(f, 'all');
    if (corners.length === 0 || corners.length !== origins.length) return false;
    const band = TOLERANCES.railSurfaceIncidenceRel * Math.max(1, sheetScale(corners));
    return corners.every((v) => origins.some((o) => o.distanceTo(v.position) <= band));
}

/** Give `a` the loops and surface of `b`, and `b` those of `a`. */
function swapPlaces(mesh: HalfEdgeMesh, a: Face, b: Face): void {
    const halvesA = mesh.getFaceHalfEdges(a, 'all'), halvesB = mesh.getFaceHalfEdges(b, 'all');
    const rootsA = [a.outerLoop, ...a.innerLoops], rootsB = [b.outerLoop, ...b.innerLoops];
    const surface = a.surface;
    a.surface = b.surface;
    b.surface = surface;
    setRoots(a, rootsB);
    setRoots(b, rootsA);
    a.isSimpleCache = null;
    b.isSimpleCache = null;
    claimHalfEdges(halvesA, b);
    claimHalfEdges(halvesB, a);
}

/** Point `face`'s loops at `roots` (the outer loop's first). */
function setRoots(face: Face, roots: readonly (HalfEdge | null)[]): void {
    face.innerLoops.length = Math.max(0, roots.length - 1);
    roots.forEach((root, i) => { if (root) setLoopRoot(face, i, root); });
}
