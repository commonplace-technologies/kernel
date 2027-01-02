/**
 * Curve as a core verb (ADR-130 S3): a cubic Bézier edge drawn into the
 * mesh from its four control points, its ends welded to what is
 * there (`resolveDrawVertex`), the edges it crosses split (`sketchDrawCurve`:
 * the ADR-080 arrangement where it takes the plane, else
 * `makeBezierEdgeWithCrossings`), then imprinted where it crosses other
 * geometry (ADR-108 D8), as one undo step named `Draw Curve`.
 *
 * The curve is the rail the developable pens drew before ADR-130; once
 * drawn, Loft spans two of them and Sweep carries one. {@link drawCurveStep}
 * is the synchronous commit the Curve tool runs; the verb runs the same step.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { sketchDrawCurve } from '../arrangement/ArrangementFaceSync';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import { resolveDrawVertex } from '../controller/DrawCommit';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { markPresence } from '../half-edge/PresenceMark';
import { activeAuthoringCamera, makeTracedLineage, stampTracedTopology } from '../half-edge/TracedTopologyStamp';
import type { EntityLineage } from '../lineage';
import { VERB_MIN_EXTENT_LINEAR } from '../math/tolerances/other';
import { operandExtentOf, toleranceContext } from '../ToleranceContext';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { CURVE_CODES } from './verbCodes';
import { say, sentences } from '../messages/say';

const point = z.tuple([z.number(), z.number(), z.number()]);

/**
 * Draw the cubic Bézier `controls` (the mesh's own frame) as one undo step.
 * Returns `null` when the two ends coincide (nothing runs), else the
 * command, whether it committed and the edges it made. The caller runs the
 * imprint on commit.
 * @internal
 */
export function drawCurveStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    controls: BezierCurve['controls'],
    lineage: EntityLineage,
): { command: SnapshotCommand; committed: boolean; produced: HalfEdge[] } | null {
    const [p0, , , p3] = controls;
    if (!endsPastWeld(controls)) return null;
    const curve: BezierCurve = {
        type: 'bezier-cubic',
        controls: controls.map((p) => p.clone()) as [Vector3, Vector3, Vector3, Vector3],
    };
    let produced: HalfEdge[] = [];
    // The curve's control net bounds it: the operand (operand-first weld in
    // an empty Context, decision 2026-11-11).
    const extent = operandExtentOf(controls);
    const command = new SnapshotCommand(mesh, () => toleranceContext.withOperand(extent, () => {
        const v1 = resolveDrawVertex(mesh, p0);
        const v2 = resolveDrawVertex(mesh, p3);
        // Both ends welded to one vertex: as above, the same point.
        if (v1 === v2) throw new VerbOperandError(say('zero-chord'));
        const preFaceIds = markPresence(mesh, 'faces');
        try {
            produced = sketchDrawCurve(mesh, v1, v2, endsOn(curve, v1.position, v2.position), true);
            stampTracedTopology(mesh, produced, preFaceIds, lineage);
        } finally {
            preFaceIds.release();
        }
    }), sentences(say('step.draw-curve')));
    const committed = commandManager.execute(command);
    return { command, committed, produced };
}

/**
 * `curve` with its ends on the vertices they welded to: each end control
 * moved to its vertex, and the control beside it moved with it, so the
 * curve keeps its tangent there. An end welded to a vertex already in the
 * mesh lies up to a weld from where it was given.
 */
function endsOn(curve: BezierCurve, start: Vector3, end: Vector3): BezierCurve {
    const [p0, p1, p2, p3] = curve.controls;
    const d0 = start.clone().sub(p0), d3 = end.clone().sub(p3);
    return { ...curve, controls: [start.clone(), p1.clone().add(d0), p2.clone().add(d3), end.clone()] };
}

/**
 * Whether the curve's ends lie farther apart than the weld (ends at
 * exactly the weld are joined, as `findVertexAt` reads it) the curve is
 * drawn with, read off its control net (as {@link drawCurveStep} welds):
 * ends closer than that would be welded into one, leaving no edge.
 */
function endsPastWeld(controls: BezierCurve['controls']): boolean {
    const weld = toleranceContext.withOperand(operandExtentOf(controls), () => toleranceContext.linearTimes(VERB_MIN_EXTENT_LINEAR));
    return controls[0].distanceTo(controls[3]) > weld;
}

/**
 * The Curve tool's commit: {@link drawCurveStep} on the edited geometry,
 * read as a half-edge mesh here so the tool stays on the kernel seam.
 * `null` when the geometry is not a half-edge mesh or the ends coincide.
 * @internal
 */
export function drawCurveFromPoints(
    commandManager: CommandExecutor,
    geometry: { type: string },
    controls: readonly [Vector3, Vector3, Vector3, Vector3],
    lineage: EntityLineage,
): { command: SnapshotCommand; committed: boolean } | null {
    if (geometry.type !== 'half-edge') return null;
    return drawCurveStep(commandManager, geometry as HalfEdgeMesh, [...controls] as BezierCurve['controls'], lineage);
}

/**
 * The operands of {@link drawCurve}.
 * @internal
 */
export const drawCurveParams = z.object({
    controls: z
        .tuple([point, point, point, point])
        .describe(
            "The cubic Bézier's four control points as [x, y, z] in the mesh's LOCAL frame: "
            + 'start, first handle, second handle, end. The ends weld to vertices or edges already there.',
        ),
});

/**
 * The validated operands of {@link drawCurve}.
 * @internal
 */
export type DrawCurveParams = z.infer<typeof drawCurveParams>;

/**
 * What {@link drawCurve} made.
 * @internal
 */
export interface DrawCurveValue {
    /** The half-edges the curve made (more than one where it crossed an edge). */
    edgeIds: string[];
}

/**
 * Draw a cubic Bézier curve into the mesh, as one undo step.
 * Refusals: `invalid-operands` (a coordinate that is not finite),
 * `zero-chord` (the ends are the same point).
 * @internal
 */
export function drawCurve(ctx: MeshVerbContext, params: DrawCurveParams, run?: VerbRunOptions): VerbOutcome<DrawCurveValue, typeof CURVE_CODES> {
    let edited: HalfEdgeMesh | undefined;
    try { edited = activeMesh(ctx); } catch { edited = undefined; }
    return runVerb(ctx, {
        name: sentences(say('step.draw-curve')),
        codes: CURVE_CODES,
        mesh: edited,
        imprint: { kind: 'drawn' },
        check: () => {
            const mesh = activeMesh(ctx);
            if (params.controls.some((p) => !p.every(Number.isFinite))) {
                throw new VerbOperandError(say('invalid-operands#not-finite'));
            }
            const controls = params.controls.map((p) => new Vector3(...p)) as [Vector3, Vector3, Vector3, Vector3];
            if (!endsPastWeld(controls)) {
                throw new VerbOperandError(say('zero-chord'));
            }
            return { mesh, controls };
        },
        body: (_notify, { mesh, controls }) => {
            const lineage = makeTracedLineage(activeAuthoringCamera(ctx.sceneGraph), []);
            const step = drawCurveStep(ctx.commandManager, mesh, controls, lineage);
            if (!step) throw new VerbOperandError(say('zero-chord'));
            const value: DrawCurveValue = { edgeIds: step.produced.map((h) => h.id) };
            return { committed: step.committed, value };
        },
    }, run);
}
