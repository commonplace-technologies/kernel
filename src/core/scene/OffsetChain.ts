/**
 * The offset curve of an edge chain (ADR-101 `Offset edges`) and its
 * lift, split out of `OffsetCore.ts`.
 */
import { Vector3 } from '../math/linear';
import { SnapshotCommand } from '../commands/MeshCommands';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { edgeChainOffsetArcs, edgeChainOffsetCrosses, edgeChainOffsetFeasible, edgeChainOffsetPositions, planEdgeChainOffset, type EdgeChainOffsetPlan } from '../half-edge/EdgeChainOffset';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { openEditCheck } from '../half-edge/ScopedValidation';
import { isPlaneResolveRejection } from '../half-edge/PlaneResolve';
import { drawFilledFromArrangement } from '../half-edge/FaceDetection';
import { type OffsetNoticeEnv, say, CHAIN_CODE, type OffsetStepEnv, ladderMinDistance, wrapped, run } from './OffsetStepEnv';
import { vertexAt, ladderCopiesCurve, LADDER_CURVE_KIND_REASON, makeMovedCurveEdge, faceBetweenEdgeAndCopy } from './OffsetLadder';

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
            doubled ? 'The chain doubles back.' : 'These edges cannot be offset together.',
            doubled
                ? 'Offset: the selected edges double back on themselves at a corner, so they have no parallel copy. Select edges that turn a corner instead.'
                : `Offset: ${err instanceof Error ? err.message : String(err)}`,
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
        say(env, CHAIN_CODE, 'The offset needs a distance.', 'Offset: a parallel copy needs a distance other than zero.');
        return { committed: false };
    }
    if (!edgeChainOffsetFeasible(plan, distance)) {
        const limit = distance > 0 ? plan.max! : plan.min!;
        say(
            env,
            CHAIN_CODE,
            `Too far: under ${format(Math.abs(limit))}.`,
            `Offset: at that distance an edge of the copy would shrink to nothing — it must be under ${format(Math.abs(limit))} on this side.`,
        );
        return { committed: false };
    }
    if (edgeChainOffsetCrosses(plan, distance)) {
        say(env, CHAIN_CODE, 'The copy would cross the edges.', 'Offset: at that distance the parallel copy would cross the selected edges or itself. Use a smaller distance, or select fewer edges.');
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
    }), 'Offset edges');
    if (!run(env, command, failure)) {
        if (failure.error !== null) {
            const err = failure.error;
            say(env, CHAIN_CODE, 'The offset could not be drawn.', `Offset: ${err instanceof Error ? err.message : String(err)}`);
        }
        return { committed: false };
    }
    return { committed: true };
}

/**
 * Commit the WALL of the chain through `vertexIds` moved by `offset`, out
 * of its plane (2026-10-25): every corner draws its edge to its moved
 * copy, every piece its moved copy (an arc the moved arc), so each piece
 * and its copy bound one face and the faces meet at the drawn edges, as a
 * line drawn up a wall would. ONE `SnapshotCommand` named `Offset edges`,
 * or a visible refusal and nothing run. `made` is the faces, in chain
 * order, where they can be told apart.
 * @internal
 */
export function chainLiftStep(
    mesh: HalfEdgeMesh,
    input: { vertexIds: readonly string[]; offset: Vector3 },
    env: OffsetStepEnv,
): { committed: boolean; made: string[] } {
    const { offset } = input;
    if (!(offset.length() >= ladderMinDistance())) {
        say(env, CHAIN_CODE, 'The wall needs a height.', 'Offset: a wall needs a height other than zero, off the edges\' plane.');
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
                const he = mesh.findHalfEdge(originals[i], b);
                if (!he) throw new Error('an edge of the chain no longer exists.');
                if (!ladderCopiesCurve(he)) throw new Error(LADDER_CURVE_KIND_REASON);
                return he;
            });
            const copies = originals.map((v) => vertexAt(mesh, v.position.clone().add(offset)));
            if (copies.some((c, k) => c === originals[k])) throw new Error('the copy lands on the edges themselves.');
            originals.forEach((v, k) => sketchDrawSegment(mesh, v, copies[k]));
            made = pieces.map((he, i) => {
                const rail = mesh.halfEdges.get(he.id) ?? mesh.findHalfEdge(originals[i], originals[i + 1]);
                if (!rail) throw new Error('an edge of the chain was split by the wall.');
                const copyEdges = rail.curve.type === 'line'
                    ? sketchDrawSegment(mesh, copies[i], copies[i + 1])
                    : [makeMovedCurveEdge(mesh, rail, offset, copies[i], copies[i + 1])];
                return faceBetweenEdgeAndCopy(mesh, rail, copyEdges);
            }).filter((id): id is string => id !== null);
            const errors = check.validate();
            if (errors.length > 0) throw new Error(`the result is not a valid mesh: ${errors[0]}`);
        } catch (err) {
            check.close();
            failure.error = err;
            throw err;
        }
    }), 'Offset edges');
    if (!run(env, command, failure)) {
        if (failure.error !== null) {
            const err = failure.error;
            say(env, CHAIN_CODE, 'The wall could not be drawn.', `Offset: ${err instanceof Error ? err.message : String(err)}`);
        }
        return { committed: false, made: [] };
    }
    return { committed: true, made };
}
