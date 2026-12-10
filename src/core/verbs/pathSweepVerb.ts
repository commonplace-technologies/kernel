/**
 * Sweep / Sweep along path as a core verb: sweep a profile
 * face along an open path wire (`sweepProfileAlongPath`, ADR-029 S1),
 * consuming the path, with its operands as ids instead of the store's
 * selection. The imprint-on-commit post-step runs as the app runs it, the
 * swept result checked for crossing itself (ADR-108 Layer 4). A wall
 * that is not paper is stated with the warning `sweep.not-developable`.
 * @internal
 */
import { z } from 'zod';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import {
    PATH_SWEEP_NAME,
    SWEEP_SELF_CROSSING_HINT,
    loadPathSweep,
    resolveOpenPathChainFromSelection,
    sweepPathStep,
} from './pathSweep';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import type { SweepPlacement } from '../half-edge/SweepExact';
import { SWEEP_CODES } from './verbCodes';
import { loadPaperCheck, notPaper, notPaperNotice } from './paperNotice';

/**
 * The operands of {@link pathSweep}.
 * @internal
 */
export const pathSweepParams = z.object({
    profileFaceId: z
        .string()
        .min(1)
        .describe("The profile: a face id of the mesh. It is swept and becomes the solid's start."),
    pathEdgeIds: z
        .array(z.string().min(1))
        .min(1)
        .describe(
            'The path: half-edge ids (either half of each edge) of one open chain of free wire edges, '
            + 'no face on either side, in any order. The path is consumed by the sweep.',
        ),
    orientation: z
        .enum(['follow', 'keep'])
        .optional()
        .describe(
            "'follow' (the default) turns the profile with the path. 'keep' keeps the profile's orientation and "
            + 'moves it along the path, exact along lines, arcs, ellipses and cubic Béziers; the path must cross the '
            + "profile's plane one way all along it.",
        ),
});

/**
 * The validated operands of {@link pathSweep}.
 * @internal
 */
export type PathSweepParams = z.infer<typeof pathSweepParams>;

/**
 * Sweep `profileFaceId` along the path `pathEdgeIds` in the mesh,
 * as one undo step. `created.faces` is what the sweep made (what the app
 * leaves selected). Refusals: `unknown-face`, `unknown-edge`,
 * `path-not-a-wire` (an edge bounds a face), `path-not-open-chain`; a kernel
 * rejection comes back with the kernel's message.
 * @internal
 */
export function pathSweep(ctx: MeshVerbContext, params: PathSweepParams, run?: VerbRunOptions): VerbOutcome<undefined, typeof SWEEP_CODES> {
    return sweepAlong(ctx, params, undefined, run);
}

/**
 * {@link pathSweep} with the profile swept where it stands
 * (`SweepOptions.placed`), not moved onto the path: what an importer whose
 * format fixes the profile's place asks for. Exact or refused.
 * @internal
 */
export function pathSweepPlaced(ctx: MeshVerbContext, params: PathSweepParams, placed: SweepPlacement, run?: VerbRunOptions): VerbOutcome<undefined, typeof SWEEP_CODES> {
    return sweepAlong(ctx, params, placed, run);
}

function sweepAlong(ctx: MeshVerbContext, params: PathSweepParams, placed: SweepPlacement | undefined, run?: VerbRunOptions): VerbOutcome<undefined, typeof SWEEP_CODES> {
    let target: HalfEdgeMesh | undefined;
    try { target = activeMesh(ctx); } catch { target = undefined; }
    return runVerb(ctx, {
        name: PATH_SWEEP_NAME,
        codes: SWEEP_CODES,
        load: [loadPathSweep, loadPaperCheck],
        mesh: target,
        imprint: { kind: 'drawn', selfCrossing: { hint: SWEEP_SELF_CROSSING_HINT } },
        check: () => {
            const m = target ?? activeMesh(ctx);
            const profileFace = m.faces.get(params.profileFaceId);
            if (!profileFace) {
                throw new VerbOperandError(`There is no face ${params.profileFaceId} in the mesh.`, 'unknown-face');
            }
            for (const id of params.pathEdgeIds) {
                const he = m.halfEdges.get(id);
                if (!he) throw new VerbOperandError(`There is no edge ${id} in the mesh.`, 'unknown-edge');
                if (he.face !== null || (he.twin && he.twin.face !== null)) {
                    throw new VerbOperandError(
                        `Edge ${id} bounds a face; the path must be free wire edges.`,
                        'path-not-a-wire',
                    );
                }
            }
            const path = resolveOpenPathChainFromSelection(m, new Set(params.pathEdgeIds));
            if (!path) {
                throw new VerbOperandError(
                    'The path edges must form one open chain (two ends, no branches or loops).',
                    'path-not-open-chain',
                );
            }
            return { m, profileFace, path };
        },
        body: (notify, { m, profileFace, path }) => {
            const before = new Set(m.faces.keys());
            const step = sweepPathStep(m, { profileFace, ...path }, ctx.commandManager, {
                frameMode: params.orientation === 'keep' ? 'translation' : undefined,
                placed,
            });
            if (!step.committed) return { committed: false };
            // Every wall is flat, ruled or mitered exactly where the path
            // allows it; a corner too tight for a polygon profile to miter
            // is swept faceted, and the walls into it twist; a curved
            // profile edge carried without turning makes a translational
            // patch (§6 rule 1: say so).
            const lost = notPaper(m, [...m.faces.values()].filter((f) => !before.has(f.id) || f === profileFace)).length;
            if (lost > 0) notify(notPaperNotice('sweep.not-developable', 'Sweep along path', lost));
            return { committed: true };
        },
    }, run);
}
