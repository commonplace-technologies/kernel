/**
 * Point as a core verb: plot free point marks in the
 * mesh, each a fresh, free vertex.
 * A plotted point is a vertex with no edge, flagged `isPoint`
 * (`addVertex(p, { point: true })`), always a fresh vertex even where one
 * already stands (decision 2026-09-18, see the point tool).
 *
 * The undo step is the tool's own `AddVerticesCommand` (`plotPointsStep`,
 * `core/controller/PointDraw.ts`); it names its mesh as the W13 gate's
 * `validationTarget`. The Point tool runs no imprint after it commits, so
 * neither does the verb.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { plotPointsStep } from '../controller/PointDraw';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { POINT_CODES } from './verbCodes';
import { say, sentences } from '../messages/say';

const vec3 = z.tuple([z.number(), z.number(), z.number()]);

/**
 * The operands of {@link plotPoints}.
 * @internal
 */
export const plotPointsParams = z.object({
    points: z
        .array(vec3.describe("A point as [x, y, z], in the mesh's LOCAL frame."))
        .min(1)
        .describe(
            "Where to plot, as [x, y, z] tuples in the mesh's LOCAL frame. Each is a fresh, free "
            + 'point mark, even where a vertex already stands; all of them are one undo step.',
        ),
});

/**
 * The validated operands of {@link plotPoints}.
 * @internal
 */
export type PlotPointsParams = z.infer<typeof plotPointsParams>;

/**
 * What {@link plotPoints} made.
 * @internal
 */
export interface PlotPointsOutcome {
    /** The new point vertices' ids, in the order given. */
    vertexIds: string[];
}

/**
 * Plot point marks at `points` in the mesh, as one undo step.
 * Refuses a coordinate that is not finite (`invalid-operands`).
 * @internal
 */
export function plotPoints(ctx: MeshVerbContext, params: PlotPointsParams, run?: VerbRunOptions): VerbOutcome<PlotPointsOutcome, typeof POINT_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: sentences(say('step.draw-points')),
        codes: POINT_CODES,
        mesh,
        check: () => {
            const target = activeMesh(ctx);
            if (params.points.some((p) => !p.every(Number.isFinite))) {
                throw new VerbOperandError(say('invalid-operands#not-finite'));
            }
            return target;
        },
        body: (_notify, target) => {
            const command = plotPointsStep(ctx.commandManager, target, params.points.map((p) => new Vector3(...p)));
            if (!command) return { committed: false };
            const value: PlotPointsOutcome = { vertexIds: [...command.getCreatedIds()] };
            return { committed: true, value };
        },
    }, run);
}
