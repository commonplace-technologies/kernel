/**
 * The developable authoring tools as core verbs:
 *
 * - **Make Developable** (ADR-009 F3b): one cubic Bezier rail and a ruling
 *   family; the partner rail is solved and the patch made by
 *   `HalfEdgeMesh.makeDevelopableBezierFaceFromRail`.
 * - **Developable Brush** (ADR-032, ADR-031 §6): two cubic rails; a
 *   `developable-bezier` face, a chain of developable faces
 *   (`buildDevelopableChain`), or a ruled fallback
 *   (`developableBrushStep.ts`, loaded lazily).
 * - **Tangent Developable** (ADR-031 F5c): a cubic directrix and a ruling
 *   range, `HalfEdgeMesh.makeTangentDevelopableFace`.
 *
 * Each step here ({@link makeDevelopableStep}, {@link tangentDevelopableStep},
 * and `developableBrushStep`) is the one undo step its tool's commit also
 * runs, so the gesture and a headless call build the same model. Points
 * are in the mesh's LOCAL frame (the tools map their clicks into
 * it before the step).
 * @internal
 */
import { say, sentences } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { makeDevelopablePartner, type RulingFamily } from '../math/BezierMath';
import { kernelPart } from '../kernelPart';
import type { DevelopableBrushKind } from './developableBrushStep';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbResult, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { DEVELOP_CODES } from './verbCodes';
import { VERB_ZERO_LENGTH_LINEAR } from '../math/tolerances/other';
import { toleranceContext } from '../ToleranceContext';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';

const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const v3 = (p: readonly [number, number, number]) => new Vector3(p[0], p[1], p[2]);

/** A cubic Bezier's four control points, as `[x, y, z]` tuples. */
const cubicControls = (what: string) => z
    .tuple([vec3, vec3, vec3, vec3])
    .describe(
        `${what}: a cubic Bezier's four control points [P0, P1, P2, P3] as [x, y, z] tuples in the `
        + "mesh's LOCAL frame. P0 and P3 are its ends; P1 and P2 its handles.",
    );

const cubicOf = (c: readonly (readonly [number, number, number])[]): BezierCurve => ({
    type: 'bezier-cubic',
    controls: [v3(c[0]), v3(c[1]), v3(c[2]), v3(c[3])],
});

/** Below this, two points are one: a share of the model's weld. */
const zeroLength = (): number => toleranceContext.linearTimes(VERB_ZERO_LENGTH_LINEAR);

function requireSpan(curve: BezierCurve, rail: 'first' | 'second' | 'only'): void {
    if (curve.controls[0].distanceTo(curve.controls[3]) < zeroLength()) {
        throw new VerbOperandError(say('degenerate-rail', { rail }));
    }
}

// ─── Make Developable ──────────────────────────────────────────────────

/**
 * What {@link makeDevelopableStep} did.
 * @internal
 */
export interface MakeDevelopableStepResult {
    committed: boolean;
    /** The developable patch, when it committed. */
    face?: Face;
}

/**
 * Draw rail `curve` (in the mesh's own frame) as a fresh Bezier wire and
 * solve its developable partner for `family`, as ONE
 * {@link SnapshotCommand} named `Make Developable`, through the W13 gate.
 * A solver refusal throws inside the command, which rolls it back.
 * @internal
 */
export function makeDevelopableStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    curve: BezierCurve,
    family: RulingFamily,
): MakeDevelopableStepResult {
    const made = { face: null as Face | null };
    const command = new SnapshotCommand(mesh, () => {
        made.face = null;
        // Vertex reuse: snapping to existing vertices is handled
        // by snapping (the click positions came from
        // snap.position). For F3b we don't deduplicate
        // against close-but-not-snapped existing vertices —
        // dedup is a follow-up if a workflow demands it.
        const v0 = mesh.addVertex(curve.controls[0].clone());
        const v3 = mesh.addVertex(curve.controls[3].clone());
        const rail = mesh.makeBezierEdge(v0, v3, curve);
        const face = mesh.makeDevelopableBezierFaceFromRail(rail, family);
        if (!face) {
            // Solver-detected degeneracy, or the F2 ladder check
            // unexpectedly rejected the pair. Either is a bug to
            // investigate; for the user we just abort the commit
            // and let the snapshot rollback take care of cleanup.
            throw new Error(
                'makeDevelopable: makeDevelopableBezierFaceFromRail returned null',
            );
        }
        made.face = face;
    }, sentences(say('step.make-developable')));
    const committed = commandManager.execute(command);
    const face = committed && made.face && mesh.faces.has(made.face.id) ? made.face : undefined;
    return face ? { committed: true, face } : { committed: false };
}

/**
 * The operands of {@link makeDevelopable}.
 * @internal
 */
export const makeDevelopableParams = z.object({
    kind: z.literal('rail').describe('Which form of `develop`: `rail`, a strip between two rails.'),
    rail: cubicControls(/* internal */ 'The rail'),
    family: z
        .discriminatedUnion('kind', [
            z.object({
                kind: z.literal('cylindrical').describe('Parallel rulings: the partner rail is the rail moved by `offset`.'),
                offset: vec3.describe(
                    'The ruling vector [x, y, z] (nonzero): the partner rail is the rail moved by it.',
                ),
            }),
            z.object({
                kind: z.literal('conic').describe('Rulings through one apex: the partner rail is the rail scaled about `apex`.'),
                apex: vec3.describe('The cone apex [x, y, z], not on a control point of the rail.'),
                scale: z.number().finite().describe('The scale about the apex taking the rail to its partner; not 0 or 1.'),
            }),
        ])
        .describe('The ruling family the partner rail is solved from; every result is developable.'),
});

/**
 * The validated operands of {@link makeDevelopable}.
 * @internal
 */
export type MakeDevelopableParams = z.infer<typeof makeDevelopableParams>;

/**
 * Make a developable Bezier patch from one rail and a ruling family in
 * the mesh, as one undo step. The value is the patch's face id.
 * Refusals: `degenerate-rail` (the rail's ends coincide) and
 * `degenerate-ruling` (a zero offset, a scale of 0 or 1, an apex on a
 * control point).
 * @internal
 */
export function makeDevelopable(
    ctx: MeshVerbContext,
    params: MakeDevelopableParams,
    run?: VerbRunOptions,
): VerbOutcome<{ faceId: string }, typeof DEVELOP_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: sentences(say('step.make-developable')),
        codes: DEVELOP_CODES,
        mesh,
        check: () => {
            const m = mesh ?? activeMesh(ctx);
            const curve = cubicOf(params.rail);
            requireSpan(curve, 'only');
            const f = params.family;
            const family: RulingFamily = f.kind === 'cylindrical'
                ? { kind: 'cylindrical', offset: v3(f.offset) }
                : { kind: 'conic', apex: v3(f.apex), scale: f.scale };
            // The solver's own degeneracy guards, before anything runs.
            try {
                makeDevelopablePartner(curve, family);
            } catch (e) {
                throw new VerbOperandError(say('degenerate-ruling'), undefined, e instanceof Error ? e.message : String(e));
            }
            // The face the rulings make, tried on a throwaway mesh: a
            // partner the solver gives but no face can take (a negative
            // scale puts the apex between the rails, so every ruling
            // crosses it) is refused here, not thrown from the commit.
            const probe = new HalfEdgeMesh();
            const rail = probe.makeBezierEdge(probe.addVertex(curve.controls[0].clone()), probe.addVertex(curve.controls[3].clone()), curve);
            if (!probe.makeDevelopableBezierFaceFromRail(rail, family)) {
                throw new VerbOperandError(say('degenerate-ruling'), undefined, /* internal */ 'no developable face spans the rail and its partner');
            }
            return { m, curve, family };
        },
        body: (_notify, { m, curve, family }) => {
            const step = makeDevelopableStep(ctx.commandManager, m, curve, family);
            return step.committed && step.face
                ? { committed: true, value: { faceId: step.face.id } }
                : { committed: false };
        },
    }, run);
}

// ─── Developable Brush ─────────────────────────────────────────────────

/**
 * The undo entry's name, in the app and headlessly.
 * @internal
 */
export const DEVELOPABLE_BRUSH_NAME = sentencesAtLoad(say('step.developable-brush'));

/**
 * ADR-108 Layer 4 — what to change when the Brush's strip crosses itself.
 * @internal
 */
export const DEVELOPABLE_BRUSH_SELF_CROSSING_HINT = sentencesAtLoad(say('self-crossing.hint#developableBrush'));

/**
 * The Brush's step module, loaded on first use (the chain decomposition
 * and its builder ride in the Brush's chunk, not first paint).
 * @internal
 */
export const loadDevelopableBrushStep = kernelPart('developable-brush-step', () => import('./developableBrushStep'));

/**
 * The operands of {@link developableBrush}.
 * @internal
 */
export const developableBrushParams = z.object({
    railA: cubicControls('Rail A'),
    railB: cubicControls(/* internal */ 'Rail B (its P0 faces rail A\'s P0, as the Brush draws them)'),
    fitTolerance: z
        .number()
        .positive()
        .optional()
        .describe(
            'Where no exact chain spans the rails, how far a chain of cone and cylinder faces fitted along them '
            + 'may move rail B (model units; default the model tolerance). Past it the Brush makes one ruled face. '
            + 'No one value suits every design: set it from the material and the fabrication tolerance (a user '
            + 'preference); the ruled-face warning says how far a fit would have moved rail B.',
        ),
    creased: z
        .boolean()
        .optional()
        .describe(
            'Where no exact chain spans the rails, make cone faces that meet both rails exactly, folded along the '
            + 'rulings they share, instead of a fitted chain or a ruled face (default false).',
        ),
});

/**
 * The validated operands of {@link developableBrush}.
 * @internal
 */
export type DevelopableBrushParams = z.infer<typeof developableBrushParams>;

/**
 * What {@link developableBrush} made.
 * @internal
 */
export interface DevelopableBrushValue {
    /** `developable-bezier` (whole), `chain`, `fitted`, `creased`, or the `ruled` fallback. */
    kind: DevelopableBrushKind;
    /** The faces made, in chain order. */
    faceIds: string[];
}

/**
 * Commit two rails as the Developable Brush does, in the mesh,
 * as one undo step, and imprint the strip as the tool does. A ruled
 * fallback is a `warning` notice saying why the pair is not developable; a
 * chain is a `status` notice naming its pieces. Refusals:
 * `degenerate-rail` (a rail's ends coincide).
 * @internal
 */
export function developableBrush(
    ctx: MeshVerbContext,
    params: DevelopableBrushParams,
): Promise<VerbResult<DevelopableBrushValue>> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    let lane: Awaited<ReturnType<typeof loadDevelopableBrushStep>> | null = null;
    return runVerb<DevelopableBrushValue>(ctx, {
        name: DEVELOPABLE_BRUSH_NAME,
        mesh,
        // A chain's cone pieces are `trimmed-rail` faces, whose evaluator
        // rides in the developed-arc chunk (the tool warms it too).
        load: [async () => { lane = await loadDevelopableBrushStep(); }, loadDevelopedArcEvaluator],
        imprint: { kind: 'drawn', selfCrossing: { hint: DEVELOPABLE_BRUSH_SELF_CROSSING_HINT } },
        body: (notify) => {
            const m = mesh ?? activeMesh(ctx);
            const loaded = lane;
            if (!loaded) throw new Error('Developable Brush: the step did not load.');
            const railA = cubicOf(params.railA);
            const railB = cubicOf(params.railB);
            requireSpan(railA, 'first');
            requireSpan(railB, 'second');
            const step = loaded.developableBrushStep(ctx.commandManager, m, railA, railB, undefined, { fitTolerance: params.fitTolerance, creased: params.creased });
            if (!step.committed || !step.kind) return { committed: false };
            const notice = loaded.developableBrushNotice(step);
            if (notice) notify(notice);
            return { committed: true, value: { kind: step.kind, faceIds: step.faces.map((f) => f.id) } };
        },
    });
}

// ─── Tangent Developable ───────────────────────────────────────────────

/**
 * Why a directrix and ruling range make no tangent developable (the
 * tool's footer error, and the verb's `degenerate-directrix` message).
 * @internal
 */
export const TANGENT_DEVELOPABLE_DEGENERATE_MESSAGE =
    'Tangent Developable failed: directrix or ruling range ' +
    'is degenerate (coincident controls, zero-width strip, ' +
    'or non-finite inputs).';

/**
 * What {@link tangentDevelopableStep} did.
 * @internal
 */
export interface TangentDevelopableStepResult {
    committed: boolean;
    /** The tangent-developable face, when it committed. */
    face?: Face;
    /** The builder refused the inputs on a probe mesh; nothing ran. */
    degenerate?: boolean;
}

/**
 * Whether the ruling at either end of the strip is shorter than a share of
 * the weld: the directrix's tangent vanishes there (a handle on its end
 * point), so the strip's end edge would have no length.
 */
function endRulingHasNoLength(directrix: BezierCurve, sRange: readonly [number, number]): boolean {
    const [p0, p1, p2, p3] = directrix.controls;
    const width = Math.abs(sRange[1] - sRange[0]);
    return Math.min(p0.distanceTo(p1), p2.distanceTo(p3)) * 3 * width < zeroLength();
}

/**
 * Make the tangent developable of `directrix` over `sRange` (in the mesh's
 * own frame) as ONE {@link SnapshotCommand} named `Tangent Developable`,
 * through the W13 gate. The builder is dry-run on a throwaway mesh first,
 * so degenerate inputs come back `degenerate` with no command run.
 * @internal
 */
export function tangentDevelopableStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    directrix: BezierCurve,
    sRange: readonly [number, number],
): TangentDevelopableStepResult {
    // Pre-flight: probe whether the kernel will accept this
    // directrix + sRange. The probe runs on a throwaway mesh so
    // it doesn't perturb the live mesh's spatial index even on
    // success.
    const probe = new HalfEdgeMesh();
    if (endRulingHasNoLength(directrix, sRange) || probe.makeTangentDevelopableFace(directrix, sRange) === null) {
        return { committed: false, degenerate: true };
    }
    const made = { face: null as Face | null };
    const command = new SnapshotCommand(
        mesh,
        () => {
            made.face = mesh.makeTangentDevelopableFace(directrix, sRange);
            if (!made.face) {
                // Defense-in-depth — pre-flight should have caught
                // this. If it slips through, throw so SnapshotCommand
                // rolls back the mesh cleanly.
                throw new Error(
                    'tangentDevelopable: makeTangentDevelopableFace ' +
                    'returned null despite pre-flight check passing.',
                );
            }
        },
        sentences(say('step.tangent-developable')),
    );
    const committed = commandManager.execute(command);
    const face = committed && made.face && mesh.faces.has(made.face.id) ? made.face : undefined;
    return face ? { committed: true, face } : { committed: false };
}

/**
 * The operands of {@link tangentDevelopable}.
 * @internal
 */
export const tangentDevelopableParams = (() => {
    const kind = z.literal('tangent').describe("Which form of `develop`: `tangent`, a strip along a curve's tangents.");
    const directrix = cubicControls(/* internal */ 'The directrix');
    const far = z
        .number()
        .positive()
        .finite()
        .describe(
            'How far the strip runs along each tangent: the surface is c(t) + s·c′(t) for s from nearDistance to farDistance.',
        );
    const near = z
        .number()
        .finite()
        .optional()
        .describe('Where the strip starts along each tangent; below farDistance. Default 0 (the directrix itself).');
    return z.object({ kind, directrix, farDistance: far, nearDistance: near });
})();

/**
 * The validated operands of {@link tangentDevelopable}.
 * @internal
 */
export type TangentDevelopableParams = z.infer<typeof tangentDevelopableParams>;

/**
 * Make a tangent-developable face from a cubic directrix in the edited
 * Context, as one undo step. The value is the face's id. Refusals:
 * `degenerate-directrix` (coincident controls, non-finite inputs, an
 * empty ruling range).
 * @internal
 */
export function tangentDevelopable(
    ctx: MeshVerbContext,
    params: TangentDevelopableParams,
    run?: VerbRunOptions,
): VerbOutcome<{ faceId: string }, typeof DEVELOP_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: sentences(say('step.tangent-developable')),
        codes: DEVELOP_CODES,
        mesh,
        check: () => mesh ?? activeMesh(ctx),
        body: (_notify, m) => {
            const step = tangentDevelopableStep(
                ctx.commandManager, m, cubicOf(params.directrix), [params.nearDistance ?? 0, params.farDistance],
            );
            if (step.degenerate) {
                throw new VerbOperandError(TANGENT_DEVELOPABLE_DEGENERATE_MESSAGE, 'degenerate-directrix');
            }
            return step.committed && step.face
                ? { committed: true, value: { faceId: step.face.id } }
                : { committed: false };
        },
    }, run);
}
