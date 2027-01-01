/**
 * Arc, 2-Point Arc and Center-Radius Arc as core verbs: an exact arc edge drawn into the mesh, its ends welded to
 * what is there (`resolveDrawVertex`), the edges it crosses split
 * (`sketchDrawCurve`: the ADR-080 arrangement where it takes the plane,
 * else `makeArcEdgeWithCrossings`), then imprinted where it crosses other
 * geometry (ADR-108 D8), as one undo step.
 *
 * Three points on one curved wall draw the arc ON the wall (ADR-108 Layer
 * 4, `ArcCurvedHost.ts`) for Arc and 2-Point Arc, as the tools do; when the
 * wall cannot take it, a warning notice says why and the 3D arc is drawn.
 *
 * {@link drawArcStep} is the synchronous commit the three Arc tools run
 * from their pointer handlers; the verbs run the same step.
 * @internal
 */
import { markPresence } from '../half-edge/PresenceMark';
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { sketchDrawCurve } from '../arrangement/ArrangementFaceSync';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { loadArcCurvedHost, planArcOnCurvedWall } from '../controller/arcCurvedHostLoader';
import { normalizeArcBasis, type ArcCurve } from '../half-edge/EdgeCurve';
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { activeAuthoringCamera, makeTracedLineage, stampTracedTopology } from '../half-edge/TracedTopologyStamp';
import type { EntityLineage } from '../lineage';
import { arcFromThreePoints, arcMidpoint } from '../math/ArcMath';
import type { VerbNoticeSink } from './VerbNotice';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { ARC_CODES } from './verbCodes';
import { PARAM_RESOLUTION, RESOLUTION_REL } from '../math/tolerances/basis';
import { ARC_COLLINEAR_SIN_SQ, VERB_MIN_EXTENT_LINEAR, VERB_ZERO_ANGLE, VERB_ZERO_LENGTH_LINEAR } from '../math/tolerances/other';
import { ZERO_VECTOR_LENGTH } from '../math/tolerances/shared';
import { operandExtentOf, toleranceContext } from '../ToleranceContext';
import { say, sentences } from '../messages/say';
import * as libm from '../math/fdlibm';

const point = z.tuple([z.number(), z.number(), z.number()]);
const vector = z.tuple([z.number(), z.number(), z.number()]);

/**
 * What one Arc commit draws: the arc through three points (Arc, 2-Point
 * Arc), or an arc built about its center (Center-Radius Arc). Points are
 * in the mesh's own frame.
 * @internal
 */
export type ArcStepInput =
    | { kind: 'through'; start: Vector3; through: Vector3; end: Vector3 }
    | { kind: 'curve'; arc: ArcCurve };

/**
 * How {@link drawArcStep} commits.
 * @internal
 */
export interface ArcStepOptions {
    /** The undo entry's name (`Draw Arc`, `Draw 2-Point Arc`, `Draw Center-Radius Arc`). */
    name: string;
    lineage: EntityLineage;
    /** Where a curved-wall fallback is reported. */
    notify: VerbNoticeSink;
}

/** Why an arc whose ends weld to one vertex is refused: by its sweep where it has one, else by its chord. */
function weldedEnds(input: ArcStepInput): 'zero-chord' | 'full-turn' | 'zero-sweep' {
    if (input.kind === 'through') return 'zero-chord';
    return Math.abs(input.arc.sweepAngle) > Math.PI ? 'full-turn' : 'zero-sweep';
}

/**
 * Commit one arc as one `SnapshotCommand` (the three Arc tools' commit,
 * and the verbs'). Three points on one curved wall are drawn on the wall
 * when the curved-wall module has loaded; otherwise the exact 3D arc.
 * Returns `null` when three collinear points make no arc (nothing runs),
 * else the command and whether it committed (it does not, and the mesh is
 * as it was, when the two ends weld to one vertex). The caller runs the imprint
 * on commit.
 * @internal
 */
export function drawArcStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    input: ArcStepInput,
    opts: ArcStepOptions,
): { command: SnapshotCommand; committed: boolean; produced: HalfEdge[]; onCurvedWall: boolean } | null {
    let arc: ArcCurve;
    let start: Vector3;
    let end: Vector3;
    if (input.kind === 'through') {
        try {
            arc = arcFromThreePoints(input.start, input.through, input.end);
        } catch {
            return null;
        }
        start = input.start;
        end = input.end;
    } else {
        arc = input.arc;
        const binormal = new Vector3().crossVectors(arc.normal, arc.refAxis);
        const at = (t: number) => arc.center.clone()
            .addScaledVector(arc.refAxis, arc.radius * libm.cos(t))
            .addScaledVector(binormal, arc.radius * libm.sin(t));
        start = at(arc.startAngle);
        end = at(arc.startAngle + arc.sweepAngle);
    }
    // ADR-108 Layer 4 — three points on one curved wall: the arc is drawn
    // ON the wall (a developed-arc trim, or a geodesic arc on a wall that
    // does not unroll, ADR-108 D7), not straight through it.
    const onWall = input.kind === 'through'
        ? planArcOnCurvedWall(mesh, input.start, input.through, input.end, opts.notify)
        : null;
    // The arc is the operand: its ends and its midpoint (operand-first
    // weld in an empty Context, decision 2026-11-11).
    const arcExtent = operandExtentOf([start, end, arcMidpoint(arc)]);
    let produced: HalfEdge[] = [];
    const command = new SnapshotCommand(mesh, () => toleranceContext.withOperand(arcExtent, () => {
        if (onWall) {
            const preFaceIds = markPresence(mesh, 'faces');
            try {
                produced = onWall.module.commitArcOnCurvedWall(mesh, onWall.plan);
                stampTracedTopology(mesh, produced, preFaceIds, opts.lineage);
            } finally {
                preFaceIds.release();
            }
            return;
        }
        // Weld each end to what is there: an existing vertex, else a split
        // of the edge it lies on (an arch struck between two points of a
        // face's edge), else a new vertex.
        const v1 = resolveDrawVertex(mesh, start);
        const v2 = resolveDrawVertex(mesh, end);
        // Both ends welded to one vertex leave no arc to draw.
        if (v1 === v2) throw new VerbOperandError(say(weldedEnds(input)));
        const preFaceIds = markPresence(mesh, 'faces');
        try {
            // `makeArcEdgeWithCrossings` (or the ADR-080 arrangement, ADR-108
            // K6) splits every edge the arc crosses and chains the arc through
            // the crossings. allowDigon=true so an arc beside a wire
            // chord between the same two vertices still closes a half-disk.
            produced = sketchDrawCurve(mesh, v1, v2, arc, true);
            // The operation's lineage on what it produced.
            stampTracedTopology(mesh, produced, preFaceIds, opts.lineage);
        } finally {
            preFaceIds.release();
        }
    }), opts.name);
    const committed = commandManager.execute(command);
    return { command, committed, produced, onCurvedWall: onWall !== null };
}

/**
 * The arc about `center` from `start` through the signed `sweep` about
 * `normal` (right hand), as the Center-Radius Arc tool builds it: the
 * radius is `|start − center|`. `null` when `start` is on `center`.
 * @internal
 */
export function centerRadiusArc(center: Vector3, start: Vector3, normal: Vector3, sweep: number): ArcCurve | null {
    const refAxis = new Vector3().subVectors(start, center);
    const radius = refAxis.length();
    if (radius < toleranceContext.linearTimes(VERB_ZERO_LENGTH_LINEAR)) return null;
    refAxis.normalize();
    // Re-establish the (normal, refAxis) orthonormal basis: the two are
    // computed independently and can drift from strict orthogonality at
    // the ULP boundary.
    return normalizeArcBasis({
        type: 'arc',
        center: center.clone(),
        normal: normal.clone(),
        radius,
        startAngle: 0,
        sweepAngle: sweep,
        refAxis,
    });
}

/**
 * The operands of {@link drawArc} (`tool.arc`).
 * @internal
 */
export const drawArcParams = z.object({
    start: point.describe("Where the arc starts, as [x, y, z] in the mesh's local frame."),
    through: point.describe("A point the arc passes through between its ends, [x, y, z] in the mesh's local frame."),
    end: point.describe("Where the arc ends, as [x, y, z] in the mesh's local frame."),
});

/** @internal */
export type DrawArcParams = z.infer<typeof drawArcParams>;

/**
 * The operands of {@link drawTwoPointArc} (`tool.arc.twoPoint`).
 * @internal
 */
export const drawTwoPointArcParams = z.object({
    start: point.describe("The chord's first end, as [x, y, z] in the mesh's local frame."),
    end: point.describe("The chord's second end, as [x, y, z] in the mesh's local frame."),
    bulge: point.describe(
        "The bulge (sagitta) point the arc passes through, off the chord, as [x, y, z] in the mesh's local frame.",
    ),
});

/** @internal */
export type DrawTwoPointArcParams = z.infer<typeof drawTwoPointArcParams>;

/**
 * The operands of `draw.arc`, either shape: through three points
 * (`start`, `through`, `end`) or about a center (`center`, `start`,
 * `sweepDegrees`, `normal`). Each shape is checked by its own schema
 * when the verb runs.
 * @internal
 */
export const drawArcEitherParams = z.object({
    start: point.describe("Where the arc starts, as [x, y, z] in the mesh's local frame. About a center, its distance from `center` is the radius."),
    through: point.optional().describe("Through three points: a point the arc passes through between its ends, [x, y, z] in the mesh's local frame."),
    end: point.optional().describe("Through three points: where the arc ends, as [x, y, z] in the mesh's local frame."),
    center: point.optional().describe("About a center: the arc's center, as [x, y, z] in the mesh's local frame."),
    normal: vector.optional().describe("About a center: the arc plane's normal, a vector in the mesh's local frame (need not be unit length). Default +Z."),
    sweepDegrees: z.number().optional().describe('About a center: the sweep from `start`, in degrees, signed about `normal` (right hand); 0 < |sweepDegrees| < 360.'),
});

/** @internal */
export type DrawArcEitherParams = z.infer<typeof drawArcEitherParams>;

/**
 * The operands of {@link drawCenterRadiusArc} (`tool.arc.centerRadius`).
 * @internal
 */
export const drawCenterRadiusArcParams = (() => {
    const center = point.describe("The arc's center, as [x, y, z] in the mesh's local frame.");
    const start = point.describe(
        "Where the arc starts, as [x, y, z] in the mesh's local frame; the radius is its distance from "
        + '`center`. It must lie in the plane through `center` square to `normal`.',
    );
    const normal = vector
        .default([0, 0, 1])
        .describe("The arc plane's normal, a vector in the mesh's local frame (need not be unit length). Default +Z.");
    return z.object({
        center, start, normal,
        sweepDegrees: z.number().describe('The sweep from `start`, in degrees, signed about `normal` (right hand); 0 < |sweepDegrees| < 360.'),
    });
})();

/** @internal */
export type DrawCenterRadiusArcParams = z.infer<typeof drawCenterRadiusArcParams>;

/**
 * {@link drawCenterRadiusArc}'s operands as a reader that has the sweep in
 * radians gives them (`sweepRadians`), so it is not turned to degrees and back.
 * @internal
 */
export type CenterRadiusArcRun = DrawCenterRadiusArcParams | (Omit<DrawCenterRadiusArcParams, 'sweepDegrees'> & { readonly sweepRadians: number });

/**
 * The run of an arc about `center` from `start` through `sweep` radians.
 * @internal
 */
export function arcInRadians(operands: Omit<DrawCenterRadiusArcInput, 'sweepDegrees'> & { readonly sweep: number }): CenterRadiusArcRun {
    const { sweep, ...where } = operands;
    const { sweepDegrees: _, ...parsed } = drawCenterRadiusArcParams.parse({ ...where, sweepDegrees: 0 });
    return { ...parsed, sweepRadians: sweep };
}

/**
 * The operands of {@link drawCenterRadiusArc} as a caller gives them:
 * `normal` may be left out (+Z).
 * @internal
 */
export type DrawCenterRadiusArcInput = z.input<typeof drawCenterRadiusArcParams>;

/**
 * What an Arc verb drew.
 * @internal
 */
export interface DrawArcValue {
    /** The half-edges drawn (one per piece between crossings). */
    edgeIds: string[];
    /** Drawn on a curved wall (a surface trim), not as a 3D arc. */
    onCurvedWall: boolean;
}

const vec = (t: readonly [number, number, number]) => new Vector3(t[0], t[1], t[2]);

function editedMesh(ctx: MeshVerbContext): HalfEdgeMesh | undefined {
    try { return activeMesh(ctx); } catch { return undefined; }
}

const COLLINEAR_SIN_SQ = ARC_COLLINEAR_SIN_SQ;

function runArc(
    ctx: MeshVerbContext,
    name: string,
    input: () => ArcStepInput,
    run: VerbRunOptions | undefined,
): VerbOutcome<DrawArcValue, typeof ARC_CODES> {
    return runVerb(ctx, {
        name,
        codes: ARC_CODES,
        load: [loadArcCurvedHost],
        mesh: editedMesh(ctx),
        imprint: { kind: 'drawn' },
        check: () => ({ mesh: activeMesh(ctx), what: input() }),
        body: (notify, { mesh, what }) => {
            const lineage = makeTracedLineage(activeAuthoringCamera(ctx.sceneGraph), []);
            const step = drawArcStep(ctx.commandManager, mesh, what, { name, lineage, notify });
            if (!step) throw new VerbOperandError(say('collinear-points'));
            const value: DrawArcValue = { edgeIds: step.produced.map((h) => h.id), onCurvedWall: step.onCurvedWall };
            return { committed: step.committed, value };
        },
    }, run);
}

function throughPoints(s: Vector3, t: Vector3, e: Vector3): ArcStepInput {
    if (s.distanceTo(e) < toleranceContext.linearTimes(VERB_MIN_EXTENT_LINEAR)) throw new VerbOperandError(say('zero-chord'));
    const ab = t.clone().sub(s);
    const ac = e.clone().sub(s);
    if (!(ab.clone().cross(ac).lengthSq() > COLLINEAR_SIN_SQ * ab.lengthSq() * ac.lengthSq())) {
        throw new VerbOperandError(say('collinear-points'));
    }
    return { kind: 'through', start: s, through: t, end: e };
}

/**
 * Draw the arc from `start` through `through` to `end` (the Arc tool's
 * three clicks), as one undo step named `Draw Arc`. Refusals:
 * `zero-chord`, `collinear-points`.
 * @internal
 */
export function drawArc(ctx: MeshVerbContext, params: DrawArcParams, run?: VerbRunOptions): VerbOutcome<DrawArcValue, typeof ARC_CODES> {
    return runArc(ctx, sentences(say('step.draw-arc')), () => throughPoints(vec(params.start), vec(params.through), vec(params.end)), run);
}

/**
 * Draw the arc on the chord `start`–`end` bulging through `bulge` (the
 * 2-Point Arc tool), as one undo step named `Draw 2-Point Arc`. Refusals:
 * `zero-chord`, `collinear-points`.
 * @internal
 */
export function drawTwoPointArc(ctx: MeshVerbContext, params: DrawTwoPointArcParams, run?: VerbRunOptions): VerbOutcome<DrawArcValue, typeof ARC_CODES> {
    return runArc(ctx, sentences(say('step.draw-two-point-arc')), () =>
        throughPoints(vec(params.start), vec(params.bulge), vec(params.end)), run);
}

/**
 * Draw the arc about `center` from `start` through `sweepDegrees` (the
 * Center-Radius Arc tool), as one undo step named `Draw Center-Radius
 * Arc`. Refusals: `zero-normal`, `zero-radius`, `start-off-plane`,
 * `zero-sweep`, `full-turn` (a whole turn is a circle: use Circle; so is a
 * sweep that ends within the weld tolerance of its start).
 * @internal
 */
export function drawCenterRadiusArc(ctx: MeshVerbContext, params: CenterRadiusArcRun, run?: VerbRunOptions): VerbOutcome<DrawArcValue, typeof ARC_CODES> {
    return runArc(ctx, sentences(say('step.draw-center-radius-arc')), () => {
        const center = vec(params.center);
        const start = vec(params.start);
        const normal = vec(params.normal);
        if (normal.length() < ZERO_VECTOR_LENGTH) throw new VerbOperandError(say('zero-normal'));
        normal.normalize();
        const radial = start.clone().sub(center);
        if (radial.length() < toleranceContext.linearTimes(VERB_ZERO_LENGTH_LINEAR)) throw new VerbOperandError(say('zero-radius'));
        if (Math.abs(radial.dot(normal)) > RESOLUTION_REL * Math.max(1, radial.length())) {
            throw new VerbOperandError(say('start-off-plane'));
        }
        const sweep = 'sweepRadians' in params ? params.sweepRadians : params.sweepDegrees / 180 * Math.PI;
        if (Math.abs(sweep) < VERB_ZERO_ANGLE) throw new VerbOperandError(say('zero-sweep'));
        if (Math.abs(sweep) >= 2 * Math.PI - PARAM_RESOLUTION) {
            throw new VerbOperandError(say('full-turn'));
        }
        const arc = centerRadiusArc(center, start, normal, sweep);
        if (!arc) throw new VerbOperandError(say('zero-radius'));
        return { kind: 'curve', arc };
    }, run);
}
