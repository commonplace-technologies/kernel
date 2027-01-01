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
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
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
import { say } from '../messages/say';
import { resolveClosedPathLoop } from './pathLoop';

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
            'The path: half-edge ids (either half of each edge) of one chain of free wire edges, '
            + 'no face on either side, in any order: open, or closed in one loop for a ring with no end caps. '
            + 'The path is consumed by the sweep.',
        ),
    orientation: z
        .enum(['follow', 'keep'])
        .optional()
        .describe(
            "'follow' (the default) turns the profile with the path. 'keep' keeps the profile's orientation and "
            + 'moves it along the path, exact along lines, arcs, ellipses and cubic Béziers; the path must cross the '
            + "profile's plane one way all along it.",
        ),
    position: z
        .enum(['center', 'keep'])
        .optional()
        .describe(
            "'center' (the default) moves the profile onto the path, the mean of its corners on the path's start. "
            + "'keep' sweeps it where it is drawn, from the end of the path nearer it, keeping its distance from the "
            + 'path; exact along lines and arcs, else refused.',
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
                throw new VerbOperandError(say('unknown-face', { face: params.profileFaceId }));
            }
            for (const id of params.pathEdgeIds) {
                const he = m.halfEdges.get(id);
                if (!he) throw new VerbOperandError(say('unknown-edge', { edge: id }));
                if (he.face !== null || (he.twin && he.twin.face !== null)) {
                    throw new VerbOperandError(say('path-not-a-wire', { edge: id }));
                }
            }
            const selection = new Set(params.pathEdgeIds);
            const chain = resolveOpenPathChainFromSelection(m, selection) ?? resolveClosedPathLoop(m, selection, profileFace);
            if (!chain) {
                throw new VerbOperandError(say('path-not-open-chain'));
            }
            const path = params.position === 'keep' ? fromNearerEnd(m, profileFace, chain) : chain;
            return { m, profileFace, path };
        },
        body: (notify, { m, profileFace, path }) => {
            const before = new Set(m.faces.keys());
            const step = sweepPathStep(m, { profileFace, ...path }, ctx.commandManager, {
                frameMode: params.orientation === 'keep' ? 'translation' : undefined,
                placed: placed ?? (params.position === 'keep' ? 'as-drawn' : undefined),
            });
            if (!step.committed) return { committed: false };
            // Every wall is flat, ruled or mitered exactly where the path
            // allows it; a corner too tight for a polygon profile to miter
            // is swept faceted, and the walls into it twist; a curved
            // profile edge carried without turning makes a translational
            // patch (§6 rule 1: say so).
            const lost = notPaper(m, [...m.faces.values()].filter((f) => !before.has(f.id) || f === profileFace)).length;
            if (lost > 0) notify(notPaperNotice('sweep.not-developable', lost));
            // One solid made by the exact union crosses nothing of its own: not looked for again.
            return step.united ? { committed: true, imprint: { kind: 'drawn' } } : { committed: true };
        },
    }, run);
}

/** The path run from its end nearer the profile: a profile kept where it is drawn starts the sweep there. */
function fromNearerEnd(mesh: HalfEdgeMesh, profileFace: Face, chain: OpenPathChain): OpenPathChain {
    const corners = mesh.getFaceVertices(profileFace).map((v) => v.position);
    const reach = (p: Vector3) => Math.min(...corners.map((c) => c.distanceTo(p)));
    const first = chain.pathHalfEdges[0].twin!.vertex.position;
    const last = chain.pathHalfEdges[chain.pathHalfEdges.length - 1].vertex.position;
    if (!(reach(last) < reach(first))) return chain;
    return {
        pathHalfEdges: chain.pathHalfEdges.map((h) => h.twin!).reverse(),
        pathEdgeIds: chain.pathEdgeIds,
        pathVertexIds: [...chain.pathVertexIds].reverse(),
    };
}

type OpenPathChain = NonNullable<ReturnType<typeof resolveOpenPathChainFromSelection>>;
