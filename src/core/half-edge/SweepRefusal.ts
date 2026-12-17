/**
 * Sweep along path: the typed "not supported yet" refusals of
 * `sweepProfileAlongPath`, and the checks that raise them.
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Vector3 } from '../math/linear';
import { checkCoplanarFold } from './CoplanarFold';
import { chordHasNoBearing } from './DegeneracyErrors';
import { straightLoopHasNoArea } from './DegeneracyRules';
import { faceFoldsBack } from './FoldedBackLoop';

/**
 * Why {@link sweepProfileAlongPath} refused a sweep it does not build yet
 * (decision: a typed "not supported yet" with its reason). The verb
 * runner reads `reason` as the refusal's code.
 * - `sweep.path-folds-back` — the path turns straight back on itself at a
 *   corner, so the sweep would lie on itself there.
 * - `sweep.curved-profile-path` — a profile with a curved edge on a path
 *   the exact sweep does not carry (a sharp corner beside an arc, a closed
 *   path whose frame comes back turned, or an explicit station count): the
 *   faceted sweep takes straight-edged profiles only.
 * - `sweep.walls-fold-flat` — a stretch of the path is exactly as long as
 *   the profile reaches round the corner before it, so a swept wall would
 *   lie flat against its neighbor, wound the other way (a sweep kept
 *   past a tight corner, `tightPath: 'keep'`).
 * @internal
 */
export type SweepRefusalReason =
    | 'sweep.path-folds-back' | 'sweep.curved-profile-path' | 'sweep.translation-path' | 'sweep.walls-fold-flat';

/**
 * {@link sweepProfileAlongPath}'s throw for a {@link SweepRefusalReason}.
 * @internal
 */
export class SweepRefusal extends Error {
    readonly reason: SweepRefusalReason;
    constructor(reason: SweepRefusalReason, message: string) {
        super(message);
        this.name = 'SweepRefusal';
        this.reason = reason;
    }
}

/**
 * Refuse a path that turns straight back on itself where two straight
 * edges meet (the sweep would lie on itself there, and the corner has no
 * miter plane). Runs before any mesh mutation.
 * @internal
 */
export function assertPathDoesNotFoldBack(pathHalfEdges: HalfEdge[]): void {
    for (let i = 0; i + 1 < pathHalfEdges.length; i++) {
        const a = pathHalfEdges[i];
        const b = pathHalfEdges[i + 1];
        if (a.curve.type !== 'line' || b.curve.type !== 'line' || !a.twin || !b.twin) continue;
        const tIn = a.vertex.position.clone().sub(a.twin.vertex.position).normalize();
        const tOut = b.vertex.position.clone().sub(b.twin.vertex.position).normalize();
        if (tIn.dot(tOut) <= -1 + TOLERANCES.tangentParallelism) {
            throw new SweepRefusal(
                'sweep.path-folds-back',
                `The sweep path turns straight back on itself at corner ${i + 1}, so the sweep would lie on itself there.`,
            );
        }
    }
}

/**
 * Whether the profile's outline carries a curved edge (the faceted sweep takes lines only).
 * @internal
 */
export function profileHasCurve(mesh: HalfEdgeMesh, face: Face): boolean {
    return mesh.getFaceHalfEdges(face, 'outer').some((h) => h.curve.type !== 'line');
}

/**
 * The refusal for a curved profile the faceted sweep was left to build
 * (`segmentsGiven`: the caller asked for a station count).
 * @internal
 */
export function curvedProfileRefusal(segmentsGiven: boolean): SweepRefusal {
    return new SweepRefusal(
        'sweep.curved-profile-path',
        'Sweeping a profile with curved edges along this path is not supported yet: ' +
        (segmentsGiven
            ? 'a set number of steps along the path takes straight-edged profiles only.'
            : 'the path has a sharp corner where it meets an arc, or closes with the profile turned.'),
    );
}

/**
 * Refuse a sweep kept past a tight corner (`tightPath: 'keep'`) whose
 * walls fold flat: where a stretch of the path is exactly as long as the
 * profile reaches round the corner before it, the faceted sweep leaves a
 * wall of no thickness lying in the plane of its neighbors, wound against
 * them (validator rule 20), or, where the stretch ends square to the run,
 * a wall shrunk to nothing: the corner's inner miter edge lies in the end
 * cap, so the wall between them has straight sides of no length (rule 40)
 * and no area (rule 34). The first stretch exactly as long as the profile
 * reaches round the corner after it leaves a wall lying in the start cap's
 * plane, running back along its own side (rule 43). A path a little tighter crosses itself and is
 * kept for the imprint to resolve; one a little looser miters exactly.
 * `made`: the faces the sweep made. Runs after the sweep, so the caller
 * rolls the mesh back.
 * @internal
 */
export function assertSweptWallsDoNotFoldFlat(mesh: HalfEdgeMesh, made: Iterable<Face>): void {
    const faces = [...made];
    const edges: HalfEdge[] = [];
    for (const f of faces) edges.push(...mesh.getFaceHalfEdges(f));
    if (edges.length === 0) return;
    if (checkCoplanarFold(mesh, new Set(), edges).errors.length === 0 && !wallCollapsed(mesh, faces, edges)) return;
    throw new SweepRefusal(
        'sweep.walls-fold-flat',
        'A stretch of the sweep path is exactly as long as the profile reaches round a corner at one of its ends, '
        + 'so two of the swept walls would lie flat against each other or one would shrink to nothing. '
        + 'Make that stretch a little longer or shorter.',
    );
}

/**
 * Whether a swept wall has a straight side of no length, encloses no area,
 * or has a side running back along another (rules 40, 34 and 43).
 */
function wallCollapsed(mesh: HalfEdgeMesh, faces: readonly Face[], edges: readonly HalfEdge[]): boolean {
    for (const h of edges) {
        const t = h.twin;
        if (h.curve.type === 'line' && t && t.vertex !== h.vertex && chordHasNoBearing(t.vertex.position, h.vertex.position)) return true;
    }
    for (const f of faces) {
        const loop = mesh.getFaceHalfEdges(f, 'outer');
        if (loop.length >= 3 && loop.every((h) => h.curve.type === 'line') && straightLoopHasNoArea(loop.map((h) => h.vertex.position))) return true;
        try {
            if (faceFoldsBack(mesh, f, undefined, true)) return true;
        } catch (e) {
            // A loop that cannot be read is the commit's check to report.
            if (!(e instanceof Error)) throw e;
        }
    }
    return false;
}

/**
 * Reject a path with a **zero-length segment** (coincident consecutive
 * vertices) BEFORE any strip is emitted.
 *
 * Each path segment advances the swept profile to the next station; a
 * zero-advance segment places two stations at the same point, so the strip
 * ring joining them is a degenerate **zero-area** band (coincident top + bottom
 * rings). `validateMesh` is purely topological and would not flag the collapsed
 * geometry, so — exactly like `assertPathNotTooTightForProfile` (`Sweep.ts`) — the
 * safe failure is to detect-and-reject up front rather than emit tangled output.
 *
 * Walks the ordered path polyline (origin of edge 0, then each edge's
 * destination) and throws if any consecutive pair is closer than the
 * kernel's squared zero-length floor.
 *
 * @param pathHalfEdges - Ordered path chain (head-to-tail).
 * @throws If any consecutive path-vertex pair is coincident (zero-length
 *         segment).
 * @internal
 */
export function assertPathHasNoZeroLengthSegments(
    pathHalfEdges: HalfEdge[],
): void {
    // Ordered vertex polyline of the path: origin of edge 0, then the
    // destination of each edge (same walk as assertPathNotTooTightForProfile).
    const pts: Vector3[] = [];
    const first = pathHalfEdges[0];
    pts.push((first.twin ? first.twin.vertex.position : first.vertex.position).clone());
    for (const he of pathHalfEdges) pts.push(he.vertex.position.clone());

    for (let i = 1; i < pts.length; i++) {
        if (
            pts[i].distanceToSquared(pts[i - 1]) <
            TOLERANCES.coincidentPathVertexLengthSq
        ) {
            throw new Error(
                `sweepProfileAlongPath: path segment ${i - 1} has zero length ` +
                `(coincident consecutive vertices). A zero-advance station ` +
                `would emit a degenerate zero-area strip; remove the duplicate ` +
                `path point before sweeping.`,
            );
        }
    }
}
