/**
 * ADR-108 D8 (ruling 1(b)), Layer 4 — the EAGER half of "imprint on
 * commit".
 *
 * An ordinary operation (a drawn line, arc or circle; a Move, Rotate,
 * Scale or Offset) that leaves open geometry crossing other geometry in
 * the same Context imprints the crossing when it commits, as part of the
 * same undo step: a wire is split where it pierces a face (K2), and an
 * open face is cut where it meets another face (K3, then K7). Closed
 * solids are not imprinted against each other; they composite live.
 *
 * The work (`CommitImprint.ts`) reads the K1, K2 and K3 solvers and the
 * general imprint, which are all off first paint. This module holds the
 * types, the lookup of the loaded implementation, and the loader. The
 * command glue runs the implementation when
 * it has loaded and otherwise waits for it.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelPart } from '../kernelPart';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';

/**
 * What an operation created or moved: the geometry to imprint against the
 * rest of the mesh. Ids that are no longer in the mesh are ignored.
 * @internal
 */
export interface CommitImprintSubject {
    /** Vertices the operation created or moved: every face and wire on them is a subject. */
    vertexIds?: Iterable<string>;
    /** Half-edges the operation created (either half of a pair will do). */
    halfEdgeIds?: Iterable<string>;
    /** Faces the operation created. */
    faceIds?: Iterable<string>;
}

/**
 * Something the imprint did not do, with a sentence a user can act on
 * (ADR-108 D9; each reason is a row of the plan's §8).
 * @internal
 */
export interface CommitImprintNote {
    faceId: string;
    reason: string;
    message: string;
}

/**
 * What the imprint did.
 * @internal
 */
export interface CommitImprintReport {
    /** Vertices made on wires where they pierce a face (K2). */
    pierces: number;
    /** Faces cut along a curve where they meet another face (K7). */
    cutFaces: number;
    /**
     * Vertices welded where a wire was brought across or onto other
     * geometry (`CommitJoin.ts`). Absent when none were.
     */
    joins?: number;
    /**
     * ADR-110 phase 4: faces the operation drew that lay on a solid's face
     * with the same outline, removed, and the solid faces they lay on (the
     * face around each, a flange, joined onto the solid's edge as a new
     * use). Absent when none.
     */
    joinedFaces?: number;
    /** Cuts that were not made, worth telling the user about. */
    notes: CommitImprintNote[];
    /** The self-crossing pass, when the operation asked for it (`SelfCrossing.ts`). */
    self?: SelfCrossingReport;
}

/**
 * One place where an operation's result crosses itself (`SelfCrossing.ts`).
 * @internal
 */
export interface SelfCrossingPlace {
    /** `crossing` (along a curve), `overlap`, `touch`, or `rulings` (two straight lines of one face meet). */
    kind: 'crossing' | 'overlap' | 'touch' | 'rulings';
    /** A point where it crosses. */
    at: { x: number; y: number; z: number };
    /** In a closed shell (reported, not cut). */
    closed: boolean;
}

/**
 * What the self-crossing pass found and did (ADR-108 Layer 4).
 * @internal
 */
export interface SelfCrossingReport {
    /** Places found before anything was cut. */
    found: SelfCrossingPlace[];
    /** Faces of an open result cut where it crosses itself. */
    cutFaces: number;
    /** Places left as they are (a closed shell, a touch, one face's rulings, a cut not made). */
    reported: SelfCrossingPlace[];
    /** Closed shells that crossed themselves, now the union of what they wound round (`SelfUnion.ts`). */
    resolved?: number;
}

/**
 * The lazily-loaded implementation.
 * @internal
 */
export interface CommitImprintImpl {
    /**
     * The subject of an operation that started from `before` (a mesh
     * snapshot, `HalfEdgeMesh.toJSON()`): vertices that are new or moved,
     * half-edges and faces that are new.
     */
    subjectSince(mesh: HalfEdgeMesh, before: unknown): CommitImprintSubject;
    /**
     * Whether anything in the mesh is near enough to the subject to be
     * crossed by it (a bounds test; no solve). `false` means
     * {@link imprintCommitted} would change nothing.
     */
    hasCandidates(mesh: HalfEdgeMesh, subject: CommitImprintSubject): boolean;
    /** Imprint the subject's crossings (see `CommitImprint.ts`). */
    imprintCommitted(mesh: HalfEdgeMesh, subject: CommitImprintSubject): CommitImprintReport;
    /**
     * Where the faces `faceIds` (what an operation made) cross themselves,
     * without changing anything (`SelfCrossing.findSelfCrossings`).
     */
    findSelfCrossings(mesh: HalfEdgeMesh, faceIds: Iterable<string>): SelfCrossingPlace[];
    /**
     * Cut the open faces of `faceIds` where they cross themselves, and
     * report the rest (`SelfCrossing.resolveSelfCrossings`).
     */
    resolveSelfCrossings(mesh: HalfEdgeMesh, faceIds: Iterable<string>): SelfCrossingReport;
    /**
     * The footer line for a result that crosses itself (ADR-108 D9: the
     * operation is kept; the line says where, and what to change), or
     * `null` when there is nothing to say. `format` writes a length in
     * the display unit.
     */
    selfCrossingMessage(name: string, self: SelfCrossingReport, hint: string, format: (n: number) => string): string | null;
    /**
     * ADR-110 Q6 — cut two faces where they cross, each along every curve
     * where they meet (`Imprint.intersectAndImprint`): the pieces each face
     * is in afterwards. `null` when they do not cross (a refusal of the
     * imprint, which changes nothing).
     */
    cutFaces(mesh: HalfEdgeMesh, a: Face, b: Face): Array<{ faceId: string; pieces: Face[] }> | null;
    /**
     * ADR-110 Q6 — cut `face` alone along one curve from `start` to `end`
     * (`Imprint.imprint`), where it lies on the face.
     */
    imprintCurve(mesh: HalfEdgeMesh, curve: EdgeCurve, start: Vector3, end: Vector3, face: Face, tol: number): void;
}

let registered: CommitImprintImpl | null = null;

/**
 * Called once by `CommitImprint.ts` when its module evaluates.
 * @internal
 */
export function registerCommitImprintImpl(impl: CommitImprintImpl): void {
    registered = impl;
}

/**
 * Load (once) the imprint and every solver it reads.
 * @internal
 */
export const loadCommitImprint = kernelPart('commit-imprint', async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
    const mod = await import('./CommitImprint');
    registerCommitImprintImpl(mod.COMMIT_IMPRINT_IMPL);
    return mod;
});

/**
 * The loaded implementation, or `null` (and the load started).
 * @internal
 */
export function commitImprintImplOrNull(): CommitImprintImpl | null {
    if (!registered) void loadCommitImprint().catch(() => undefined);
    return registered;
}
