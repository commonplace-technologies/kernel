/**
 * The offset curve of an edge chain (ADR-101 `Offset edges`) and its
 * lift, split out of `OffsetCore.ts`.
 */
import { Vector3 } from '../math/linear';
import { SnapshotCommand } from '../commands/MeshCommands';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { edgeChainOffsetArcs, edgeChainOffsetCrosses, edgeChainOffsetFeasible, edgeChainOffsetPositions, planEdgeChainOffset, type EdgeChainOffsetPlan } from '../half-edge/EdgeChainOffset';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { openEditCheck } from '../half-edge/ScopedValidation';
import { collectVertexFans } from '../half-edge/RadialRingCore';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { isPlaneResolveRejection } from '../half-edge/PlaneResolve';
import { drawFilledFromArrangement } from '../half-edge/FaceDetection';
import { CHAIN_CODE, ladderMinDistance, run, say, sayPair, wrapped, type OffsetNoticeEnv, type OffsetStepEnv } from './OffsetStepEnv';
import { vertexAt, ladderCopiesCurve, LADDER_CURVE_KIND_REASON, edgeLyingAt, footOf, isSwept, ladderFin, NOT_SKINNED } from './OffsetLadder';
import { say as raise, sentences } from '../messages/say';
import { offsetSaid } from '../half-edge/OffsetSaid';

// ─── The offset curve of an edge chain (ADR-101 Phase 4) ──────────────────

/**
 * Plan the offset curve of a chain (its corners in order, the plane's
 * normal, each piece's arc or `null`), or say why it has none and return
 * `null`.
 * @internal
 */
export function planChainOffset(
    points: readonly Vector3[],
    normal: Vector3,
    arcs: readonly (ArcCurve | null)[] | undefined,
    env: OffsetNoticeEnv,
): EdgeChainOffsetPlan | null {
    try {
        return planEdgeChainOffset(points, normal, arcs);
    } catch (err) {
        const doubled = isPlaneResolveRejection(err) && err.reason === 'coplanar-neighbor';
        say(
            env,
            CHAIN_CODE,
            sentences(raise(doubled ? 'chain.doubled#short' : 'chain.refused#short')),
            doubled ? sentences(raise('chain.doubled')) : err instanceof Error ? err.message : String(err),
        );
        return null;
    }
}

/**
 * Commit the offset curve of the chain through `vertexIds` at `distance`
 * (positive to the left of the chain's direction, in its plane) — ONE
 * `SnapshotCommand` named `Offset edges` — or refuse visibly and run
 * nothing. The copy and the two end connectors are drawn through the Line
 * op (an arc's copy as the Arc tools draw one), so a host face splits and
 * a free chain closes a face exactly as if they had been drawn.
 * @internal
 */
export function chainOffsetStep(
    mesh: HalfEdgeMesh,
    input: { vertexIds: readonly string[]; plan: EdgeChainOffsetPlan; distance: number },
    env: OffsetStepEnv,
): { committed: boolean } {
    const { plan, distance } = input;
    const format = env.formatDistance;
    if (!(Math.abs(distance) >= ladderMinDistance())) {
        sayPair(env, CHAIN_CODE, offsetSaid('chain.no-distance', {}, format));
        return { committed: false };
    }
    if (!edgeChainOffsetFeasible(plan, distance)) {
        const limit = distance > 0 ? plan.max! : plan.min!;
        sayPair(env, CHAIN_CODE, offsetSaid('chain.too-far', { what: 'chain', limit: Math.abs(limit) }, format));
        return { committed: false };
    }
    if (edgeChainOffsetCrosses(plan, distance)) {
        sayPair(env, CHAIN_CODE, offsetSaid('chain.crosses', {}, format));
        return { committed: false };
    }
    const positions = edgeChainOffsetPositions(plan, distance);
    const copyArcs = edgeChainOffsetArcs(plan, distance);
    const ids = [...input.vertexIds];
    const failure: { error: unknown } = { error: null };
    const command = new SnapshotCommand(mesh, wrapped(env, () => {
        // Scoped to what the step wrote (`openEditCheck`), not the whole mesh.
        const check = openEditCheck(mesh);
        try {
            // An end of the copy that lands on an existing edge has split
            // it (`vertexAt`), and its connector then runs along that
            // edge: the Line op takes a segment that is already there.
            const draw = (a: Vertex, b: Vertex) => {
                if (a !== b) sketchDrawSegment(mesh, a, b);
            };
            const originals = ids.map((id) => {
                const v = mesh.vertices.get(id);
                if (!v) throw new Error('a corner of the chain no longer exists.');
                return v;
            });
            const last = originals.length - 1;
            const copies = positions.map((p) => vertexAt(mesh, p.clone()));
            draw(originals[0], copies[0]);
            draw(originals[last], copies[last]);
            for (let i = 0; i < last; i++) {
                // An arc's copy is the concentric arc (2026-10-04),
                // drawn as the Arc tools draw one.
                const arc = copyArcs[i];
                if (arc) {
                    if (copies[i] === copies[i + 1]) throw new Error('an arc of the copy has no length.');
                    drawFilledFromArrangement(mesh, () => mesh.makeArcEdgeWithCrossings(copies[i], copies[i + 1], arc), true);
                } else draw(copies[i], copies[i + 1]);
            }
            const errors = check.validate();
            if (errors.length > 0) throw new Error(`the result is not a valid mesh: ${errors[0]}`);
        } catch (err) {
            check.close();
            failure.error = err;
            throw err;
        }
    }), sentences(raise('step.offset-edges')));
    if (!run(env, command, failure)) {
        if (failure.error !== null) {
            const err = failure.error;
            say(env, CHAIN_CODE, sentences(raise('chain.not-drawn')), err instanceof Error ? err.message : String(err));
        }
        return { committed: false };
    }
    return { committed: true };
}

/**
 * The edge of a chain's piece from `a` to `b`: the one `id` names, else the
 * only edge between them. Two corners can have a line and an arc between
 * them, or two arcs; with no `id` to say which, that is a refusal.
 */
function edgeOfPiece(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, id: string | undefined): HalfEdge | null {
    if (id !== undefined) {
        const he = mesh.halfEdges.get(id);
        return he?.twin && ((he.vertex === b && he.twin.vertex === a) || (he.vertex === a && he.twin.vertex === b)) ? he : null;
    }
    const between = collectVertexFans(a, mesh.loopWalkBound(), 'edgeOfPiece').flat().filter((h) => h.vertex === b);
    const feet = between.map((h) => footOf(mesh, h));
    if (feet.some((f) => f.type !== feet[0].type || f.middle.distanceTo(feet[0].middle) > activeWeldTolerance())) {
        throw new Error('two edges of different shapes run between the same corners of the chain.');
    }
    return between[0] ?? null;
}

/**
 * Commit the WALL of the chain through `vertexIds` moved by `offset`, out
 * of its plane (2026-10-25): every corner draws its edge to its moved
 * copy, every piece its moved copy (an arc the moved arc), so each piece
 * and its copy bound one face and the faces meet at the drawn edges, as a
 * line drawn up a wall would. ONE `SnapshotCommand` named `Offset edges`,
 * or a visible refusal and nothing run: also when any part of a piece's
 * face would stay open. `made` is the faces, in chain order; a piece whose
 * face lines already drawn there divide has none. `edgeIds`, the chain's
 * edges in order, says which edge is meant where two run between the same
 * corners; without it such a chain is refused.
 * @internal
 */
export function chainLiftStep(
    mesh: HalfEdgeMesh,
    input: { vertexIds: readonly string[]; edgeIds?: readonly string[]; offset: Vector3 },
    env: OffsetStepEnv,
): { committed: boolean; made: string[] } {
    const { offset } = input;
    if (!(offset.length() >= ladderMinDistance())) {
        sayPair(env, CHAIN_CODE, offsetSaid('chain.no-height', {}, env.formatDistance));
        return { committed: false, made: [] };
    }
    const ids = [...input.vertexIds];
    const failure: { error: unknown } = { error: null };
    let made: string[] = [];
    const command = new SnapshotCommand(mesh, wrapped(env, () => {
        // Scoped to what the step wrote (`openEditCheck`), not the whole mesh.
        const check = openEditCheck(mesh);
        try {
            const originals = ids.map((id) => {
                const v = mesh.vertices.get(id);
                if (!v) throw new Error('a corner of the chain no longer exists.');
                return v;
            });
            const pieces = originals.slice(1).map((b, i) => {
                const he = edgeOfPiece(mesh, originals[i], b, input.edgeIds?.[i]);
                if (!he) throw new Error('an edge of the chain no longer exists.');
                if (!ladderCopiesCurve(he)) throw new Error(LADDER_CURVE_KIND_REASON);
                return he;
            });
            // (Where each piece lies is read before the first is swept: filling a plane can draw an edge again.)
            const feet = pieces.map((he) => footOf(mesh, he));
            made = pieces.map((he, i) => {
                const rail = mesh.halfEdges.get(he.id) === he ? he : edgeLyingAt(mesh, feet[i]);
                if (!rail) throw new Error('an edge of the chain was split by the wall.');
                return ladderFin(mesh, rail, offset);
            }).filter((id): id is string => id !== null);
            if (!feet.every((foot) => isSwept(mesh, foot, offset))) throw new Error(NOT_SKINNED);
            const errors = check.validate();
            if (errors.length > 0) throw new Error(`the result is not a valid mesh: ${errors[0]}`);
        } catch (err) {
            check.close();
            failure.error = err;
            throw err;
        }
    }), sentences(raise('step.offset-edges')));
    if (!run(env, command, failure)) {
        if (failure.error !== null) {
            const err = failure.error;
            say(env, CHAIN_CODE, sentences(raise('chain.wall-not-drawn')), err instanceof Error ? err.message : String(err));
        }
        return { committed: false, made: [] };
    }
    return { committed: true, made };
}
