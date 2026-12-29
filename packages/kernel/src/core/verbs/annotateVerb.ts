/**
 * Annotate faces: set their color and tags, as one undo step named
 * `Annotate`. Both are saved with the face (`saveModel`) and carried to
 * the pieces when a face is split, as `became` reports it. The kernel never
 * reads either to decide geometry.
 * @internal
 */
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { internTagSet } from '../tags/TagSet';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { ANNOTATE_CODES } from './verbCodes';
import { say, sentences } from '../messages/say';

/**
 * The operands of {@link annotateFaces}.
 * @internal
 */
export const annotateParams = z
    .object({
        faceIds: z.array(z.string().min(1)).min(1).describe('The faces to annotate. Duplicates are allowed.'),
        color: z
            .string()
            .min(1)
            .max(64)
            .nullable()
            .optional()
            .describe('A CSS color string, e.g. `#b5533c`, kept as given. `null` takes the faces\' color away; left out, it stays as it is.'),
        tags: z
            .array(z.string().min(1))
            .optional()
            .describe('The faces\' tags, in place of the ones they had; `[]` takes them away. Left out, they stay as they are.'),
    })
    .refine((p) => p.color !== undefined || p.tags !== undefined, { message: /* internal */ 'Give a `color`, `tags`, or both.', path: ['color'] });

/**
 * The operands of the kernel's `annotate`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface AnnotateParams {
    /** The faces to annotate. At least one; each must be a face of the model. */
    readonly faceIds: readonly string[];
    /** A CSS color string, kept as given; `null` takes the color away. Left out, the color stays. */
    readonly color?: string | null;
    /** The tags, in place of the ones each had before; `[]` takes them away. Left out, they stay. */
    readonly tags?: readonly string[];
}

/**
 * Set the color and tags of `faceIds` as one undo step.
 * Refusal: `unknown-face` (an id that is no face of the model; nothing changes).
 * @internal
 */
export function annotateFaces(ctx: MeshVerbContext, params: AnnotateParams, run?: VerbRunOptions): VerbOutcome<undefined, typeof ANNOTATE_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    const name = sentences(say('step.annotate'));
    return runVerb(ctx, {
        name,
        codes: ANNOTATE_CODES,
        mesh,
        check: () => {
            const m = activeMesh(ctx);
            const unknown = params.faceIds.find((id) => !m.faces.has(id));
            if (unknown !== undefined) throw new VerbOperandError(say('unknown-face', { face: unknown }));
            return m;
        },
        body: (_notify, m) => {
            const tags = params.tags === undefined ? undefined : internTagSet(params.tags) ?? null;
            const committed = ctx.commandManager.execute(new SnapshotCommand(m, () => {
                for (const id of new Set(params.faceIds)) {
                    const face = m.faces.get(id)!;
                    // Fields kept by the face's journal: cleared by writing
                    // `undefined` (`delete` leaves them as they were).
                    if (params.color !== undefined) face.color = params.color ?? undefined;
                    if (tags !== undefined) face.tags = tags ?? undefined;
                }
            }, name));
            return { committed };
        },
    }, run);
}
