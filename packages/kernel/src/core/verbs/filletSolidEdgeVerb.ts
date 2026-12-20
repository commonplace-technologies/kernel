/**
 * Solid-edge Fillet as a core verb (ADR-108 K9 row 3):
 * replace a straight edge between two flat faces of a solid with a rounded
 * face of the given radius (`SolidEdgeFillet.ts`). Registered under the
 * headless-only id `action.filletSolidEdge`: the app's `tool.fillet` also
 * covers the 2D corner fillet, which is not a verb yet.
 *
 * {@link filletSolidEdgeStep} is the one undo step; the Fillet tool's
 * solid-edge commit runs it too, so the gesture and a headless call build
 * the same model. The verb then imprints as the tool does.
 * @internal
 */
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import {
    applySolidEdgeFillet,
    planSolidEdgeFilletFor,
    type SolidFilletRefusal,
} from '../half-edge/SolidEdgeFillet';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { FILLET_CODES } from './verbCodes';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import { planCreaseFillet } from './filletCrease';
import { editLane, editLaneOpsLoaded } from '../half-edge/EditLane';
import { say, sentences } from '../messages/say';

/**
 * The undo entry's name, in the app and headlessly.
 * @internal
 */
export const SOLID_FILLET_NAME = 'Fillet';

/**
 * The operands of {@link filletSolidEdgeVerb}.
 * @internal
 */
export const filletSolidEdgeParams = z.object({
    kind: z.literal('edge').optional().describe("Which form of `fillet`: `edge`, round a solid's edge. Inferred from the fields when left out; required from 0.2.0."),
    edgeId: z
        .string()
        .min(1)
        .describe(
            "A half-edge id (either half) of the mesh: a straight edge between two flat faces "
            + 'of a solid, each end a corner where three edges meet.',
        ),
    radius: z
        .number()
        .positive()
        .finite()
        .describe('The fillet radius, in model units. It must fit on the faces beside the edge.'),
});

/**
 * The validated operands of {@link filletSolidEdgeVerb}.
 * @internal
 */
export type FilletSolidEdgeParams = z.infer<typeof filletSolidEdgeParams>;

/**
 * The operands of {@link filletSolidEdgeVerb} as its checks read them:
 * `radius` (the amount) may be left out; a commit refuses it missing.
 * @internal
 */
export type FilletSolidEdgeCheckParams = Omit<FilletSolidEdgeParams, 'radius'> & { radius?: number };

/**
 * What {@link filletSolidEdgeStep} did.
 * @internal
 */
export interface SolidFilletStepResult {
    committed: boolean;
    /** The rounded face, when it committed. */
    faceId?: string;
    /** The undo step, when it committed (the imprint's subject). */
    command?: SnapshotCommand;
    /** Why the kernel refused, before anything ran; the mesh is untouched. */
    refusal?: SolidFilletRefusal;
}

/**
 * Fillet edge `edgeId` at `radius` as ONE {@link SnapshotCommand} named
 * `Fillet`, through the W13 gate. The edge is read and planned first: a
 * refusal comes back typed with no command run. The plan is made again
 * inside the command, on the mesh as it then is.
 * @internal
 */
export function filletSolidEdgeStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    edgeId: string,
    radius: number,
): SolidFilletStepResult {
    const edge = mesh.halfEdges.get(edgeId);
    if (!edge) return { committed: false };
    const plan = planSolidEdgeFilletFor(mesh, edge, radius);
    // ADR-125 D7: a corner Fillet's own surgery cannot take (a round is
    // already there, or more edges meet) gets the late Gothic crease.
    if (!plan.ok && plan.reason === 'vertex-blend') return creaseStep(commandManager, mesh, edge, radius);
    if (!plan.ok) return { committed: false, refusal: plan };
    const made = { faceId: null as string | null };
    const command = new SnapshotCommand(mesh, () => {
        made.faceId = null;
        const live = mesh.halfEdges.get(edgeId);
        const again = live ? planSolidEdgeFilletFor(mesh, live, radius) : null;
        // The preflight passed on this mesh; a refusal here rolls back.
        if (!again?.ok) throw new Error(again?.message ?? 'Fillet: the edge is no longer there.');
        made.faceId = applySolidEdgeFillet(mesh, again).face.id;
    }, SOLID_FILLET_NAME);
    if (!commandManager.execute(command) || !made.faceId) return { committed: false };
    return { committed: true, faceId: made.faceId, command };
}

/** ADR-125 D7 — the creased round, as one `Fillet` command (`filletCrease.ts`). */
function creaseStep(commandManager: CommandExecutor, mesh: HalfEdgeMesh, edge: HalfEdge, radius: number): SolidFilletStepResult {
    if (!(radius > 0) || !Number.isFinite(radius)) {
        return { committed: false, refusal: { ok: false, reason: 'invalid-radius', message: sentences(say('invalid-radius', { radius })) } };
    }
    const crease = planCreaseFillet(mesh, edge, radius);
    if (!crease.ok) return { committed: false, refusal: crease };
    const before = new Set(mesh.faces.keys());
    const command = new SnapshotCommand(mesh, () => {
        if (!(editLaneOpsLoaded() && editLane().cloneMeshInto(crease.result, mesh))) mesh.fromJSON(crease.result.toJSON());
    }, SOLID_FILLET_NAME);
    if (!commandManager.execute(command)) return { committed: false };
    // The round: a new face that is not flat.
    const fresh = [...mesh.faces.values()].filter((f) => !before.has(f.id));
    const face = fresh.find((f) => f.surface.kind !== 'planar') ?? fresh[0];
    return face ? { committed: true, faceId: face.id, command } : { committed: false };
}

/**
 * Fillet one edge of a solid in the mesh, as one undo step, and
 * imprint what it made as the tool does. The value is the rounded face's
 * id. Refusals: `unknown-edge`, and the kernel's own reasons
 * (`not-a-solid-edge`, `radius-too-large` naming the largest radius that
 * fits, `vertex-blend`, …; `SolidFilletRefusalReason`). Where the
 * surgery cannot take a corner (another round there, more than three
 * edges), the round runs on until it meets what is there, the ADR-125 D7
 * corner (`filletCrease.ts`); `vertex-blend` then means that cut was
 * refused too, and its message says why.
 * @internal
 */
export function filletSolidEdgeVerb(
    ctx: MeshVerbContext,
    params: FilletSolidEdgeCheckParams,
    run?: VerbRunOptions,
): VerbOutcome<{ faceId: string }, typeof FILLET_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: SOLID_FILLET_NAME,
        codes: FILLET_CODES,
        mesh,
        load: [loadExactBooleanEngine],
        imprint: { kind: 'drawn' },
        check: () => {
            const m = mesh ?? activeMesh(ctx);
            if (!m.halfEdges.has(params.edgeId)) {
                throw new VerbOperandError(say('unknown-edge', { edge: params.edgeId }));
            }
            return m;
        },
        body: (_notify, m) => {
            if (params.radius === undefined) throw new VerbOperandError(say('fillet/invalid-operands'));
            const step = filletSolidEdgeStep(ctx.commandManager, m, params.edgeId, params.radius);
            if (step.refusal) {
                const { maxRadius, message, reason } = step.refusal;
                const format = ctx.formatDistance ?? ((n: number) => String(n));
                const fit = maxRadius !== undefined ? ` The largest radius that fits is just under ${format(maxRadius)}.` : '';
                throw new VerbOperandError(`${message}${fit}`, reason);
            }
            return step.committed && step.faceId
                ? { committed: true, value: { faceId: step.faceId } }
                : { committed: false };
        },
    }, run);
}
