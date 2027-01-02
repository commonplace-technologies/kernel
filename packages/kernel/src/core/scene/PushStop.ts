/**
 * Where a push stops, decided once before anything is built.
 *
 * A face pushed in sweeps part of its solid. Where that part runs out, the
 * push has a stop: pushed exactly to it, the push removes what it swept;
 * pushed past it, the push is refused `too-far` and names the stop
 * (decisions 2026-12-21, 2026-12-23 and 2026-12-24, "stop at the back,
 * consistently"). These parts run out that way today:
 *
 * - a rod's round side pushed in to its axis (`PushPastAxis`): the stop is
 *   the radius, and the push removes the wedge between the wall and the axis;
 * - a hole's wall of more than half a turn (not all the way round) pushed past its axis: the stop is
 *   the radius (a push to it is left to the plan, which fills the hole);
 * - the side of a screw thread (`ThreadPushLimit`, decision 2027-01-01): pulled out, the stop is where the
 *   groove beside it is full; pushed in, where the ridge behind it is gone. A push that ends within the
 *   tolerance of it lands on it, and the plan builds it;
 * - the whole lone part behind a flat face (`PushToBackFace`): the stop is
 *   the part's far end, and the push removes the part.
 *
 * Past any other back the push keeps going (decision 2026-12-24) and this
 * module answers `null`: the plan builds it.
 * @module
 */
import type { Vector3 } from '../math/linear';
import { closedBandToAxis } from '../half-edge/ClosedBandPastReach';
import { findSolidShells } from '../half-edge/DisjointShells';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { OffsetSaid } from './OffsetNotice';
import { offsetSaid } from '../half-edge/OffsetSaid';
import { pushAtLonePartBack } from './PushToBackFace';
import { holePushedPastAxis, rodPushedToAxis, rodSweepToAxis, type RodWall } from './PushPastAxis';
import { offsetFaceNormal } from '../half-edge/OffsetFaceBoundary';
import { threadPushLimit } from '../half-edge/ThreadPushLimit';
import { toleranceContext } from '../ToleranceContext';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';

/**
 * What a push does at a stop of the part it sweeps:
 * - `removed`: it landed on the stop, and `mesh` now holds the result (what it swept is gone);
 * - `lands`: it ends within the tolerance of the stop at `distance`, and is built as a push of that;
 * - `loading`: it landed on a stop whose removal needs the exact Boolean, not loaded yet;
 * - `too-far`: it runs past the stop (or the removal at the stop cannot be built); `stops` are
 *   the distances, as the call's signed distance, it can stop at. With `internal`, the developer
 *   console reads that note in place of the full sentence (the lone part's refusal, as it always has).
 * @internal
 */
export type PushStop =
    | { readonly kind: 'removed' }
    | { readonly kind: 'lands'; readonly distance: number }
    | { readonly kind: 'loading' }
    | { readonly kind: 'too-far'; readonly said: OffsetSaid; readonly internal?: string; readonly stops: number[] };

/** What {@link pushStop} reads of the push. */
interface PushAsked {
    readonly distance: number;
    readonly shear: Vector3;
    /** The operand's sign: a `−1` void's face is left to the plan, which refuses a push through its far wall (ADR-014 Q2). */
    readonly operandSign: () => string;
}

/**
 * Does pushing `face` by `distance` reach a stop of the part it sweeps (see the module)? `null` when it
 * stays short of every stop, or keeps going past a back that is no stop: the plan builds the push. The
 * model's closed shells are read at most once, through `solids`.
 * @internal
 */
export function pushStop(
    mesh: HalfEdgeMesh,
    face: Face,
    push: PushAsked,
    formatDistance: (d: number) => string,
    solids?: () => readonly ReadonlySet<string>[],
): PushStop | null {
    let shells: Set<string>[] | undefined;
    const read = solids ?? ((): readonly ReadonlySet<string>[] => (shells ??= findSolidShells(mesh).solids));
    // A rod's wall pushed in to its axis removes what it sweeps; past the axis, too far.
    const rod = rodPushedToAxis(mesh, face, push.distance, push.shear);
    if (rod) {
        const removed = rod.atAxis ? removeToAxis(mesh, face, rod) : 'past';
        if (removed !== 'past') return { kind: removed };
        return { kind: 'too-far', said: offsetSaid('offset/past-axis', { limit: rod.radius }, formatDistance), stops: [-rod.radius] };
    }
    // A hole's wall closes up at its axis: past it, too far.
    const hole = holePushedPastAxis(mesh, face, push.distance, push.shear);
    if (hole !== null) return { kind: 'too-far', said: offsetSaid('offset/hole-past-axis', { limit: hole }, formatDistance), stops: [hole] };
    // The side of a screw thread: past the full groove, or the ridge gone, too far.
    const thread = threadStop(mesh, face, push, read);
    if (thread !== null) {
        if (Math.abs(push.distance - thread) <= toleranceContext.linear) return { kind: 'lands', distance: thread };
        return { kind: 'too-far', said: offsetSaid('offset/past-thread', { limit: Math.abs(thread), way: thread > 0 ? 'out' : 'in' }, formatDistance), stops: [thread] };
    }
    // The whole lone part behind the face: pushed exactly onto its back it is deleted; past its far end, too far.
    const back = pushAtLonePartBack(mesh, face, push.distance, push.shear, read, push.operandSign() !== '-1');
    if (!back) return null;
    if (back.kind === 'emptied') {
        mesh.deleteEntities(back.ids);
        return { kind: 'removed' };
    }
    const past = back;
    return {
        kind: 'too-far',
        said: offsetSaid('offset/too-far', { what: past.what }, formatDistance),
        internal: /* internal */ `(pushed ${-push.distance}, past the back: ${past.what} at ${past.back})`,
        stops: past.stops.map((d) => -d),
    };
}

/** The stop of a thread's side pushed to within the tolerance of it or past it, as the call's signed distance; else `null`. */
function threadStop(mesh: HalfEdgeMesh, face: Face, push: PushAsked, solids: () => readonly ReadonlySet<string>[]): number | null {
    if (face.surface.kind !== 'trimmed-patch' || push.distance === 0 || push.shear.lengthSq() > 0) return null;
    const way = Math.sign(push.distance), out = offsetFaceNormal(mesh, face);
    const own = () => solids().find((ids) => ids.has(face.id));
    const limit = threadPushLimit(mesh, face, out.multiplyScalar(way), own, Math.abs(push.distance) + toleranceContext.linear);
    return limit === null ? null : way * limit;
}

/** Carve out what a rod's wall sweeps on its way to the axis; a part it empties is deleted. Why not, `mesh` untouched. */
function removeToAxis(mesh: HalfEdgeMesh, face: Face, rod: RodWall): 'removed' | 'loading' | 'past' {
    const ended = closedBandToAxis(mesh, face);
    const sweep = ended === undefined ? rodSweepToAxis(mesh, face, rod) : ended?.whole;
    if (!sweep) return 'past';
    const drill = RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading';
    if (drill === 'loading') return 'loading';
    if (!drill) return 'past';
    for (const tip of ended?.less ?? []) if (drill.carveCutterExactly(sweep, tip) !== null) return 'past';
    const why = drill.carveCutterExactly(mesh, sweep);
    if (why === null) return 'removed';
    if (!why.emptied) return 'past';
    mesh.deleteEntities(new Set([...mesh.faces.keys(), ...mesh.halfEdges.keys(), ...mesh.vertices.keys()]));
    return 'removed';
}
