/**
 * Revolve as a core verb: sweep a profile (a closed
 * face, or an open chain of free wire edges) about an axis through an
 * angle, with the walls exact surfaces of revolution where the Revolve
 * tool makes them so (`RevolveCompose.ts`).
 *
 * {@link revolveStep} is the one undo step; the Revolve tool's commits
 * run it too, so the gesture and a headless call build the same model.
 * The verb then imprints as the tool does, checking the result for
 * crossing itself unless its meridian provably cannot (ADR-108 D8).
 *
 * Operands: the profile as a face id or the wire's edge ids; the axis as
 * two points (the sweep turns right-handed about `from` → `to`, as the
 * tool's axis edge does from its start to its end); the angle in degrees,
 * as the tool's typed value is (360 is a full turn, the seam welded).
 * @internal
 */
import { z } from 'zod';
import { Vector3 } from '../math/linear';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import {
    applyRevolve,
    planRevolve,
    revolveSweepOfDegrees,
    REVOLVE_SELF_CROSSING_HINT,
    type PlanRevolveOptions,
    type RevolveAxis,
    type RevolvePlan,
    type RevolveRefusal,
    type RevolveSweep,
} from '../half-edge/RevolveCompose';
import {
    resolveOpenWireChain,
    revolveProfileRejection,
    type RevolveProfile,
} from '../half-edge/RevolveOperands';
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { RevolveRunNesting } from '../half-edge/RevolveNesting';
import { loadPaperCheck, newFacesNotPaper, notPaperNotice } from './paperNotice';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { REVOLVE_CODES } from './verbCodes';
import { say, sentences } from '../messages/say';
import { loadRadialRing } from '../half-edge/RadialRingCore';
import { loadMadeShellUnion, madeShellUnion } from './madeShellUnion';

const point = z.tuple([z.number(), z.number(), z.number()]);

/**
 * The operands of {@link revolveVerb}.
 * @internal
 */
export const revolveParams = z.object({
    profile: z
        .discriminatedUnion('kind', [
            z.object({
                kind: z.literal('face').describe('A closed profile: one face.'),
                faceId: z
                    .string()
                    .min(1)
                    .describe(
                        "A face id of the mesh: no holes, at least three corners, its edges lines, "
                        + 'arcs, ellipses or cubic Béziers. It becomes the solid\'s start.',
                    ),
            }),
            z.object({
                kind: z.literal('wire').describe('An open profile: a chain of free wire edges (a sphere, a dome, a shell).'),
                edgeIds: z
                    .array(z.string().min(1))
                    .min(1)
                    .describe(
                        'Half-edge ids (either half of each edge) of one open chain of free wire edges, no face on '
                        + 'either side, in any order. The wire is consumed by the revolve.',
                    ),
            }),
        ])
        .describe('The profile to revolve.'),
    axis: z
        .object({
            from: point.describe("A point on the axis, as [x, y, z] in the mesh's local frame."),
            to: point.describe(
                "A second point on the axis, as [x, y, z] in the mesh's local frame. The sweep turns "
                + 'right-handed about the direction from `from` to `to`.',
            ),
        })
        .describe('The axis the profile turns about: a straight line through two distinct points.'),
    degrees: z
        .number()
        .positive()
        .max(360)
        .finite()
        .describe('The sweep angle in degrees, in (0, 360]; 360 is a full turn (the seam is welded closed).'),
});

/**
 * The validated operands of {@link revolveVerb}.
 * @internal
 */
export type RevolveParams = z.infer<typeof revolveParams>;

/**
 * The operands of {@link revolveVerb} as its checks read them: `degrees`
 * (the amount) may be left out, and a commit refuses it missing with
 * `invalid-operands`.
 * @internal
 */
export type RevolveCheckParams = Omit<RevolveParams, 'degrees'> & { degrees?: RevolveParams['degrees'] };

/**
 * What {@link revolveStep} did.
 * @internal
 */
export interface RevolveStepResult {
    committed: boolean;
    /** The undo step, when it committed (the imprint's subject). */
    command?: SnapshotCommand;
    /** The meridian cannot cross itself: the self-crossing check may be skipped. */
    simple: boolean;
    /** Why the kernel refused, before anything ran; the mesh is untouched. */
    refusal?: RevolveRefusal;
    /** The kernel's reason, when the build threw and was rolled back. */
    error?: string;
}

/**
 * Revolve `profile` about `axis` through `sweep` as ONE
 * {@link SnapshotCommand} named `Revolve`, through the W13 gate. The
 * revolve is planned first: a refusal comes back typed with no command
 * run. A kernel throw rolls the command back and comes back as `error`.
 * No imprint runs here: the caller imprints (`simple` says whether the
 * self-crossing check is needed).
 * @internal
 */
export function revolveStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    profile: RevolveProfile,
    axis: RevolveAxis,
    sweep: RevolveSweep,
    options: PlanRevolveOptions = {},
): RevolveStepResult {
    const planned = planRevolve(mesh, profile, axis, options);
    if (!planned.ok) return { committed: false, simple: false, refusal: planned };
    return revolvePlannedStep(commandManager, mesh, planned.plan, sweep);
}

/**
 * {@link revolveStep} for a revolve already planned (`planRevolve`): the
 * one undo step, with no second plan.
 * @internal
 */
export function revolvePlannedStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    plan: RevolvePlan,
    sweep: RevolveSweep,
): RevolveStepResult {
    let simple = false;
    let kernelError: string | undefined;
    const command = new SnapshotCommand(mesh, () => {
        try {
            const before = new Set(mesh.faces.keys());
            const applied = applyRevolve(mesh, plan, sweep);
            simple = applied.simple;
            if (plan.across?.nesting) combineNestedPieces(mesh, applied.pieces, plan.across.nesting);
            else if (plan.across && sweep.radians > Math.PI) uniteOverlappingHalves(mesh, before);
        } catch (err) {
            kernelError = err instanceof Error ? err.message : String(err);
            throw err; // let SnapshotCommand roll the mesh back
        }
    }, sentences(say('step.revolve')));
    if (!commandManager.execute(command)) return { committed: false, simple: false, error: kernelError };
    return { committed: true, command, simple };
}

/**
 * A profile across its axis is revolved as one closed shell for each side
 * of the axis (`RevolveAcrossAxis.ts`). Past half a turn the side beyond
 * the axis sweeps back into the near side's, so the two overlap: they
 * are united into the one solid they stand for, or the revolve is
 * refused, so its volume never counts the overlap twice.
 * `before`: the face ids before the revolve.
 */
function uniteOverlappingHalves(mesh: HalfEdgeMesh, before: ReadonlySet<string>): void {
    const ops = madeShellUnion();
    const shells = ops.madeClosedShells(mesh, new Set([...mesh.faces.keys()].filter((id) => !before.has(id))));
    if (!ops.overlappingShellPair(mesh, shells)) return;
    const united = ops.uniteMadeShells(mesh, shells);
    if (united.ok) return;
    throw Object.assign(new Error(sentences(say('revolve.self-crossing-not-united'))), {
        reason: 'unsupported-geometry',
        cause: united.detail,
    });
}

/**
 * A face its axis meets in more than two places is revolved as one closed
 * shell for each run of its outline between them (`RevolveNesting.ts`):
 * they are combined by how they nest into the face's solid of revolution,
 * or the revolve is refused. `pieces`: each run's faces, in the plan's
 * order.
 */
function combineNestedPieces(mesh: HalfEdgeMesh, pieces: readonly (readonly Face[])[] | undefined, nesting: readonly RevolveRunNesting[]): void {
    const live = (pieces ?? []).map((faces) => faces.filter((f) => mesh.faces.get(f.id) === f));
    const refuse = (cause: string) => Object.assign(new Error(sentences(say('revolve.self-crossing-not-united'))), { reason: 'unsupported-geometry', cause });
    if (live.length !== nesting.length || live.some((faces) => faces.length === 0)) throw refuse('pieces-unmatched');
    const united = madeShellUnion().combineNestedShells(mesh, live, nesting);
    if (!united.ok) throw refuse(united.detail);
}

/** The profile the operands name, read from `mesh`, or a typed refusal. */
function profileOf(mesh: HalfEdgeMesh, params: RevolveParams['profile']): RevolveProfile {
    if (params.kind === 'face') {
        const face = mesh.faces.get(params.faceId);
        if (!face) throw new VerbOperandError(say('unknown-face', { face: params.faceId }));
        const rejection = revolveProfileRejection(mesh, face);
        if (rejection) {
            throw new VerbOperandError(say(`revolve/${rejection}`, { face: params.faceId }));
        }
        return { kind: 'face', face };
    }
    const edges: HalfEdge[] = [];
    for (const id of params.edgeIds) {
        const he = mesh.halfEdges.get(id);
        if (!he) throw new VerbOperandError(say('unknown-edge', { edge: id }));
        if (he.face !== null || (he.twin && he.twin.face !== null)) {
            throw new VerbOperandError(say('profile-not-a-wire', { edge: id }));
        }
        edges.push(he);
    }
    const chain = resolveOpenWireChain(edges);
    if (!chain) {
        throw new VerbOperandError(say('profile-not-open-chain'));
    }
    return { kind: 'wire', chain };
}

/**
 * Revolve a profile about an axis in the mesh, as one undo step,
 * and imprint what it made as the tool does. `created.faces` is what the
 * revolve made (what the app leaves selected). Refusals: `unknown-face`,
 * `unknown-edge`, `profile-not-a-wire`, `profile-not-open-chain`, the
 * profile predicate's (`has-holes`, `too-few-corners`,
 * `curved-edge`), and the kernel's own (`RevolveRefusalReason`:
 * `degenerate-axis`, `axis-pierces-face`, `curve-meets-axis`, …).
 *
 * The developed-arc chunk (the cone tip and the curved patches) is loaded
 * first, so the walls are exact wherever the tool makes them so. Walls
 * that are not paper (a curved profile turned makes a torus or a sphere,
 * doubly curved) come back as a `revolve.not-developable` warning.
 * @internal
 */
export function revolveVerb(
    ctx: MeshVerbContext,
    params: RevolveCheckParams,
    run?: VerbRunOptions,
): VerbOutcome<undefined, typeof REVOLVE_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: sentences(say('step.revolve')),
        codes: REVOLVE_CODES,
        load: [loadDevelopedArcEvaluator, loadPaperCheck, loadMadeShellUnion, loadRadialRing],
        mesh,
        imprint: { kind: 'drawn', selfCrossing: { hint: REVOLVE_SELF_CROSSING_HINT } },
        check: () => {
            // The angle as `revolveParams` reads it, (0, 360]: a host that
            // calls the verb without parsing must not commit 0°, a solid of
            // no volume whose end faces lie on each other.
            const d = params.degrees;
            if (d !== undefined && !(d > 0 && d <= 360)) {
                throw new VerbOperandError(say('revolve/invalid-operands', { why: 'range', degrees: d }));
            }
            const m = mesh ?? activeMesh(ctx);
            const profile = profileOf(m, params.profile);
            const origin = new Vector3(...params.axis.from);
            const direction = new Vector3(...params.axis.to).sub(origin);
            const planned = planRevolve(m, profile, { origin, direction });
            if (!planned.ok) throw new VerbOperandError(planned.message, planned.reason);
            return { m, plan: planned.plan };
        },
        body: (notify, { m, plan }) => {
            if (params.degrees === undefined) throw new VerbOperandError(say('revolve/invalid-operands', { why: 'missing', degrees: 0 }));
            const facesBefore = new Set(m.faces.keys());
            const step = revolvePlannedStep(ctx.commandManager, m, plan, revolveSweepOfDegrees(params.degrees));
            // A curved profile turned about the axis makes doubly curved walls (§6 rule 1: say so).
            const curved = step.committed ? newFacesNotPaper(m, facesBefore).length : 0;
            if (curved > 0) notify(notPaperNotice('revolve.not-developable', curved));
            // A simple meridian cannot cross itself: imprint without the check.
            return step.simple ? { committed: step.committed, imprint: { kind: 'drawn' as const } } : { committed: step.committed };
        },
    }, run);
}
