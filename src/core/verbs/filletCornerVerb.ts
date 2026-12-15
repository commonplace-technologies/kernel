/**
 * The 2D corner Fillet as a core verb: round the
 * corner where two straight edges meet with a tangent arc of the given
 * radius and trim the corner-side stubs (`FilletCorner.ts`). This is the
 * Fillet tool's two-edge gesture: on two edges of one face of a SOLID the
 * corner is rounded by rounding the solid's third edge there, as the tool
 * does (`solidEdgeAtCorner`, `filletSolidEdgeStep`).
 *
 * {@link filletCornerStep} is the sketch corner's one undo step; the
 * Fillet tool's commit runs it too, so the gesture and a headless call
 * build the same model. The verb then imprints as the tool does.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import {
    applyFilletCorner,
    defaultFilletSides,
    filletCornerGeometry,
    filletCornerRefusal,
    solidEdgeAtCorner,
    type FilletCornerGeometry,
    type FilletCornerRefusal,
} from '../half-edge/FilletCorner';
import { filletSolidEdgeStep } from './filletSolidEdgeVerb';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { FILLET_CODES } from './verbCodes';

/**
 * The undo entry's name, in the app and headlessly.
 * @internal
 */
export const FILLET_CORNER_NAME = 'Fillet';

const point = (what: string) => z
    .object({
        x: z.number().finite().describe('x, in model units.'),
        y: z.number().finite().describe('y, in model units.'),
        z: z.number().finite().describe('z, in model units.'),
    })
    .describe(what);

/**
 * The operands of {@link filletCornerVerb}.
 * @internal
 */
export const filletCornerParams = z.object({
    kind: z.literal('corner').optional().describe('Which form of `fillet`: `corner`, round the corner two edges make. Inferred from the fields when left out; required from 0.2.0.'),
    firstEdgeId: z
        .string()
        .min(1)
        .describe("A half-edge id (either half) of the mesh: the first straight edge of the corner."),
    secondEdgeId: z
        .string()
        .min(1)
        .describe(
            'A half-edge id (either half) of the second straight edge. The two lines must meet (at a shared vertex, '
            + 'or crossing), and not be parallel.',
        ),
    radius: z
        .number()
        .positive()
        .finite()
        .describe('The fillet radius, in model units. Its tangent points must fall on both edges.'),
    firstSide: point(
        'Optional: a point on the first line on the side of the corner the fillet keeps. '
        + 'Default: the end of the first edge farther from the second line.',
    ).optional(),
    secondSide: point(
        'Optional: a point on the second line on the side of the corner the fillet keeps. '
        + 'Default: the end of the second edge farther from the first line.',
    ).optional(),
});

/**
 * The validated operands of {@link filletCornerVerb}.
 * @internal
 */
export type FilletCornerParams = z.infer<typeof filletCornerParams>;

/**
 * The operands of {@link filletCornerVerb} as its checks read them:
 * `radius` (the amount) may be left out; a commit refuses it missing.
 * @internal
 */
export type FilletCornerCheckParams = Omit<FilletCornerParams, 'radius'> & { radius?: number };

/**
 * What {@link filletCornerStep} did.
 * @internal
 */
export interface FilletCornerStepResult {
    committed: boolean;
    /** The arc pieces the fillet made, still in the mesh, when it committed. */
    arcIds: string[];
    /** The undo step, when it committed (the imprint's subject). */
    command?: SnapshotCommand;
    /** Why the kernel refused, before anything ran; the mesh is untouched. */
    refusal?: FilletCornerRefusal;
}

/**
 * Fillet the corner of edges `firstEdgeId` / `secondEdgeId` with
 * `geometry` ({@link filletCornerGeometry}) as ONE {@link SnapshotCommand}
 * named `Fillet`, through the W13 gate. The ADR-034 preflight runs first:
 * a refusal comes back typed with no command run.
 * @internal
 */
export function filletCornerStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    firstEdgeId: string,
    secondEdgeId: string,
    geometry: FilletCornerGeometry,
): FilletCornerStepResult {
    const firstEdge = mesh.halfEdges.get(firstEdgeId);
    const secondEdge = mesh.halfEdges.get(secondEdgeId);
    if (!firstEdge || !secondEdge) return { committed: false, arcIds: [] };
    const refusal = filletCornerRefusal(mesh, firstEdge, secondEdge);
    if (refusal) return { committed: false, arcIds: [], refusal };
    // What the command makes: the arc edge, by id (selection contract S1).
    const made = { arcIds: [] as string[] };
    const command = new SnapshotCommand(mesh, () => {
        made.arcIds = applyFilletCorner(mesh, firstEdgeId, secondEdgeId, geometry)?.madeArcIds ?? [];
    }, FILLET_CORNER_NAME);
    if (!commandManager.execute(command)) return { committed: false, arcIds: [] };
    return { committed: true, arcIds: made.arcIds.filter((id) => mesh.halfEdges.has(id)), command };
}

/**
 * Fillet the corner of two straight edges in the mesh, as one
 * undo step, and imprint what it made as the tool does. The value is the
 * arc pieces' ids (`arcIds`), or, at a solid's corner, the rounded face
 * (`faceId`). Refusals: `unknown-edge`, `not-a-line`, `same-edge`,
 * `invalid-geometry` (parallel, not meeting, or the radius does not fit),
 * `manifold-edge`, and at a solid's corner the solid-edge fillet's own
 * reasons (`vertex-blend`, `radius-too-large`, …), after the ADR-125 D7
 * corner has been tried.
 * @internal
 */
export function filletCornerVerb(
    ctx: MeshVerbContext,
    params: FilletCornerCheckParams,
    run?: VerbRunOptions,
): VerbOutcome<{ arcIds: string[]; faceId?: string }, typeof FILLET_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: FILLET_CORNER_NAME,
        codes: FILLET_CODES,
        mesh,
        imprint: { kind: 'drawn' },
        check: () => {
            const m = mesh ?? activeMesh(ctx);
            const a = m.halfEdges.get(params.firstEdgeId);
            const b = m.halfEdges.get(params.secondEdgeId);
            for (const [id, e] of [[params.firstEdgeId, a], [params.secondEdgeId, b]] as const) {
                if (!e) throw new VerbOperandError(`There is no edge ${id} in the mesh.`, 'unknown-edge');
            }
            if (!a || !b) throw new VerbOperandError('Fillet needs two edges.', 'unknown-edge');
            if (a.curve.type !== 'line' || b.curve.type !== 'line') {
                throw new VerbOperandError('Fillet rounds the corner of two straight edges.', 'not-a-line');
            }
            if (a === b || a.twin === b) throw new VerbOperandError('Fillet needs two different edges.', 'same-edge');
            // ADR-108 K9 — two edges of one face of a solid: round the
            // solid's edge at the corner, as the tool does.
            const solid = solidEdgeAtCorner(m, a, b);
            if (solid && !solid.ok) throw new VerbOperandError(solid.message, solid.reason);
            if (!solid) {
                const refusal = filletCornerRefusal(m, a, b);
                if (refusal) throw new VerbOperandError(refusal.message, refusal.reason);
            }
            return { m, a, b, solid };
        },
        body: (_notify, { m, a, b, solid }): { committed: boolean; value?: { arcIds: string[]; faceId?: string } } => {
            if (params.radius === undefined) throw new VerbOperandError('Fillet takes a `radius`.', 'invalid-operands');
            const sides = defaultFilletSides(a, b);
            const firstSide = params.firstSide ? new Vector3(params.firstSide.x, params.firstSide.y, params.firstSide.z) : sides.firstSide;
            const secondSide = params.secondSide ? new Vector3(params.secondSide.x, params.secondSide.y, params.secondSide.z) : sides.secondSide;
            const geometry = filletCornerGeometry(a, b, firstSide, secondSide, params.radius);
            if (!geometry) throw new VerbOperandError('Fillet geometry is invalid at this radius.', 'invalid-geometry');
            if (solid) {
                const step = filletSolidEdgeStep(ctx.commandManager, m, solid.edge.id, params.radius);
                if (step.refusal) {
                    const { maxRadius, message, reason } = step.refusal;
                    const format = ctx.formatDistance ?? ((n: number) => String(n));
                    const fit = maxRadius !== undefined ? ` The largest radius that fits is just under ${format(maxRadius)}.` : '';
                    throw new VerbOperandError(`${message}${fit}`, reason);
                }
                return step.committed && step.faceId
                    ? { committed: true, value: { arcIds: [], faceId: step.faceId } }
                    : { committed: false };
            }

            const step = filletCornerStep(ctx.commandManager, m, a.id, b.id, geometry);
            if (step.refusal) throw new VerbOperandError(step.refusal.message, step.refusal.reason);
            return step.committed ? { committed: true, value: { arcIds: step.arcIds } } : { committed: false };
        },
    }, run);
}
