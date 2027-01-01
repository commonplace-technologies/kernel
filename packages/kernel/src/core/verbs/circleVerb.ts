/**
 * Circle and Ellipse as core verbs: an exact circle
 * or ellipse drawn into the mesh as one undo step, then
 * imprinted where it crosses other geometry (ADR-108 D8), as the Circle
 * tool commits it.
 *
 * - **On a planar face** (`hostFaceId`) the circle takes the face's plane
 *   and imprints on it (`commitCircle`: a one-edge island when it touches
 *   nothing, else three arcs through `sketchDrawCurve`); so does the
 *   ellipse (`commitEllipse`).
 * - **On a curved wall** (a rail-pair face, or a `host-patch` on one) the
 *   circle is the exact on-surface circle of developed radius `radius`
 *   (ADR-026 4c-6, `CircleCurvedHost.ts`); the imprint's own refusal is
 *   the verb's. An ellipse on a curved wall is refused (slice 6 is not
 *   built).
 * - **Without a host** it is a loose parametric monogon in the plane
 *   square to `normal`, unless it meets geometry there (`commitCircle`).
 *
 * The `*Step` functions are the synchronous commits the Circle tool runs
 * from its pointer handlers; the verbs run the same steps.
 * @internal
 */
import { markPresence } from '../half-edge/PresenceMark';
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { CurvedCircleHost } from '../controller/CircleCurvedHost';
import { commitCircle } from '../controller/DrawCommit';
import type { EllipseCurve } from '../half-edge/EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { offsetFaceNormal } from '../half-edge/OffsetPlan';
import { activeAuthoringCamera, makeTracedLineage, stampTracedTopology } from '../half-edge/TracedTopologyStamp';
import type { EntityLineage } from '../lineage';
import { normalizeConic } from '../math/EllipseMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { kernelPart } from '../kernelPart';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { CIRCLE_CODES, ELLIPSE_CODES } from './verbCodes';
import { CIRCLE_MIN_RADIUS_LINEAR, VERB_OPERAND_REL, VERB_PARALLEL_SIN, ZERO_NORMAL_LENGTH_SQ } from '../math/tolerances/other';
import { toleranceContext } from '../ToleranceContext';
import { ZERO_VECTOR_LENGTH } from '../math/tolerances/shared';
import { say, sentences } from '../messages/say';
import { coordinateFloor, magnitudeFor } from '../math/ScaleRelativeTolerance';

type CurvedCircleModule = typeof import('../controller/CircleCurvedHost');
type EllipseDrawModule = typeof import('../half-edge/EllipseDraw');

let curvedModule: CurvedCircleModule | null = null;
let ellipseModule: EllipseDrawModule | null = null;

const loadCurvedCircle = kernelPart('circle-curved-host', 
    () => import('../controller/CircleCurvedHost').then((m) => { curvedModule = m; return m; }),
);
const loadEllipse = kernelPart('ellipse-draw', 
    () => import('../half-edge/EllipseDraw').then((m) => { ellipseModule = m; return m; }),
);

/**
 * The smallest radius / semi-axis the Circle tool and `tool.circle` /
 * `tool.ellipse` commit: {@link CIRCLE_MIN_RADIUS_LINEAR} × the circle's
 * OWN weld. `radius`, the one being checked, is the operand, so the weld
 * is read off it (operand first, decision 2026-11-11), and a weld the host
 * set from the model's size is only a ceiling (ADR-083 D2; decision
 * 2026-12-09, "the smallest circle depends on the circle's own size"). In
 * effect only a zero radius is refused; a guard against a stray click is
 * the drawing tool's, in screen pixels. 0.001 with no radius given.
 * @internal
 */
export function circleMinRadius(radius = 0, center?: Vector3): number {
    const least = toleranceContext.withOperand(2 * radius, () => toleranceContext.linearTimes(CIRCLE_MIN_RADIUS_LINEAR));
    // Past the center's rounding, as `makeCircleEdge` holds it: not a multiple of its distance from the origin.
    return center ? Math.max(least, 2 * coordinateFloor(magnitudeFor([center]))) : least;
}

/**
 * What one circle or ellipse step committed.
 * @internal
 */
export interface CircleStepResult {
    command: SnapshotCommand;
    committed: boolean;
    /** The half-edges drawn (for the verb's answer). */
    produced: HalfEdge[];
}

/**
 * Commit a circle (mesh frame) as one `SnapshotCommand` named
 * `Create circle`: on the planar `host` it imprints, else a loose monogon
 * (`commitCircle`). Lineage is stamped inside the command. The caller
 * runs the imprint on commit.
 * @internal
 */
export function drawCircleStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    circle: { host: Face | null; center: Vector3; radius: number; normal: Vector3; seam?: Vector3 },
    lineage: EntityLineage,
): CircleStepResult {
    let produced: HalfEdge[] = [];
    const command = new SnapshotCommand(mesh, () => {
        const preFaceIds = markPresence(mesh, 'faces');
        try {
            // `segments` (the tool's) only affects the preview, not the
            // committed geometry. The circle is the operand (its diameter).
            produced = toleranceContext.withOperand(2 * circle.radius,
                () => commitCircle(mesh, circle.host, circle.center, circle.radius, circle.normal, circle.seam));
            stampTracedTopology(mesh, produced, preFaceIds, lineage);
        } finally {
            preFaceIds.release();
        }
    }, sentences(say('step.draw-circle')));
    const committed = commandManager.execute(command);
    return { command, committed, produced };
}

/**
 * Commit the on-surface circle of developed radius `radius` on a curved
 * wall (ADR-026 §4c.9 step 4) as one `SnapshotCommand` named
 * `Create circle`, its one vertex at `startAngle` (default 0). The caller has checked the radius
 * (`checkCurvedCircle`); a refusal the imprint throws all the same rolls
 * the command back.
 * @internal
 */
export function drawCurvedCircleStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    mod: CurvedCircleModule,
    host: CurvedCircleHost,
    radius: number,
    lineage: EntityLineage,
    startAngle?: number,
): CircleStepResult {
    let produced: HalfEdge[] = [];
    const command = new SnapshotCommand(mesh, () => {
        const preFaceIds = markPresence(mesh, 'faces');
        try {
            produced = mod.imprintCurvedCircle(mesh, host, radius, startAngle);
            stampTracedTopology(mesh, produced, preFaceIds, lineage);
        } finally {
            preFaceIds.release();
        }
    }, sentences(say('step.draw-circle')));
    const committed = commandManager.execute(command);
    return { command, committed, produced };
}

/**
 * Commit a whole ellipse (mesh frame, not round) as one `SnapshotCommand`
 * named `Create ellipse`: on `host` when it is still a face of the mesh,
 * else a loose monogon (`commitEllipse`).
 * @internal
 */
export function drawEllipseStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    mod: EllipseDrawModule,
    host: Face | null,
    curve: EllipseCurve,
    lineage: EntityLineage,
): CircleStepResult {
    let produced: HalfEdge[] = [];
    const command = new SnapshotCommand(mesh, () => {
        const preFaceIds = markPresence(mesh, 'faces');
        try {
            const extent = 2 * Math.max(curve.axisU.length(), curve.axisV.length());
            produced = toleranceContext.withOperand(extent,
                () => mod.commitEllipse(mesh, host && mesh.faces.get(host.id) === host ? host : null, curve));
            stampTracedTopology(mesh, produced, preFaceIds, lineage);
        } finally {
            preFaceIds.release();
        }
    }, sentences(say('step.draw-ellipse')));
    const committed = commandManager.execute(command);
    return { command, committed, produced };
}

const point = z.tuple([z.number(), z.number(), z.number()]);
const vector = z.tuple([z.number(), z.number(), z.number()]);

const hostFaceId = z
    .string()
    .min(1)
    .optional()
    .describe(
        "A face of the mesh to draw on. A planar face: the shape takes its plane and imprints "
        + '(`center` must lie in it). A curved wall (a rail-pair face or a patch on one): an exact on-surface '
        + 'circle (Circle only). Omitted: a loose shape in the plane square to `normal`.',
    );

const normal = vector
    .optional()
    .describe(
        "The plane's normal, a vector in the mesh's local frame (need not be unit length). Default +Z; "
        + "on a planar host face, the face's own normal (a `normal` given must be parallel to it); ignored on a curved wall.",
    );

/**
 * The operands of {@link drawCircle} (`tool.circle`).
 * @internal
 */
export const drawCircleParams = z.object({
    center: point.describe(
        "The center, as [x, y, z] in the mesh's local frame. On a curved wall, a point on the wall.",
    ),
    radius: z
        .number()
        .describe('The radius (at least 1000 × the weld: 0.001 in an empty model). On a curved wall, measured on the surface (the developed radius).'),
    normal,
    hostFaceId,
    start: point
        .optional()
        .describe(
            "Where the circle's one vertex goes, as [x, y, z] in the mesh's local frame: a point on the circle, "
            + 'the radius from `center` in its plane (on a curved wall, on the wall, measured on the surface). '
            + 'Omitted: the kernel places it.',
        ),
});

/** @internal */
export type DrawCircleParams = z.infer<typeof drawCircleParams>;

/**
 * The operands of {@link drawEllipse} (`tool.ellipse`).
 * @internal
 */
export const drawEllipseParams = z.object({
    center: point.describe("The center, as [x, y, z] in the mesh's local frame."),
    axis: vector.describe(
        "The first semi-axis, a vector from the center in the mesh's local frame; its part in the "
        + "ellipse's plane is used (length at least 1000 × the weld: 0.001 in an empty model).",
    ),
    secondRadius: z
        .number()
        .describe('The second semi-axis length (at least 1000 × the weld: 0.001 in an empty model), square to `axis` in the plane. Equal to `axis` makes a circle.'),
    normal,
    hostFaceId: hostFaceId.describe(
        "A planar face of the mesh to draw on: the ellipse takes its plane and imprints (`center` "
        + 'must lie in it). A curved wall is refused. Omitted: a loose ellipse in the plane square to `normal`.',
    ),
});

/** @internal */
export type DrawEllipseParams = z.infer<typeof drawEllipseParams>;

/**
 * What a Circle or Ellipse verb drew.
 * @internal
 */
export interface DrawCircleValue {
    /** What was drawn: an ellipse with equal semi-axes is a circle. */
    shape: 'circle' | 'ellipse';
    /** The half-edges drawn. */
    edgeIds: string[];
    /** Drawn on a curved wall (an on-surface circle). */
    onCurvedWall: boolean;
}

const vec = (t: readonly [number, number, number]) => new Vector3(t[0], t[1], t[2]);

function editedMesh(ctx: MeshVerbContext): HalfEdgeMesh | undefined {
    try { return activeMesh(ctx); } catch { return undefined; }
}

/** Where a shape is drawn: a planar host and its plane, or a curved wall. */
type Placement =
    | { kind: 'plane'; host: Face | null; normal: Vector3 }
    | { kind: 'curved'; face: Face };

/** Resolve `hostFaceId` / `normal` / `center` into where the shape goes. */
function placement(
    mesh: HalfEdgeMesh,
    center: Vector3,
    params: { hostFaceId?: string; normal?: readonly [number, number, number] },
): Placement {
    const given = params.normal ? vec(params.normal) : null;
    if (given && given.length() < ZERO_VECTOR_LENGTH) throw new VerbOperandError(say('zero-normal'));
    if (params.hostFaceId === undefined) return { kind: 'plane', host: null, normal: (given ?? new Vector3(0, 0, 1)).normalize() };
    const face = mesh.faces.get(params.hostFaceId);
    if (!face) throw new VerbOperandError(say('unknown-face', { face: params.hostFaceId }));
    if (!mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)) return { kind: 'curved', face };
    const n = offsetFaceNormal(mesh, face);
    if (n.lengthSq() < ZERO_NORMAL_LENGTH_SQ) throw new VerbOperandError(say('degenerate-face'));
    n.normalize();
    if (given && given.clone().normalize().cross(n).length() > VERB_PARALLEL_SIN) {
        throw new VerbOperandError(say('normal-off-host'));
    }
    const anchor = mesh.getFaceVertices(face, 'outer')[0]?.position;
    const tol = VERB_OPERAND_REL * Math.max(1, center.length(), anchor?.length() ?? 0);
    if (!anchor || Math.abs(center.clone().sub(anchor).dot(n)) > tol) {
        throw new VerbOperandError(say('center-off-host'));
    }
    return { kind: 'plane', host: face, normal: n };
}

/**
 * The unit seam axis from `center` toward `start`, a point on the circle
 * of `radius` in the plane through `center` square to `normal` (unit).
 * `start-off-circle` when it is not on it, within the operand tolerance
 * of the radius.
 */
function seamToward(center: Vector3, start: Vector3, radius: number, normal: Vector3): Vector3 {
    const d = start.clone().sub(center);
    // Relative to the circle's own size, not to where it is: far from the
    // origin a tolerance read off the coordinates took starts well off it.
    const tol = VERB_OPERAND_REL * Math.max(1, radius);
    const off = d.dot(normal);
    const inPlane = d.addScaledVector(normal, -off);
    if (Math.abs(off) > tol || Math.abs(inPlane.length() - radius) > tol) throw new VerbOperandError(say('start-off-circle'));
    return inPlane.normalize();
}

/**
 * Draw a circle, as one undo step named `Create circle`, its one vertex
 * at `start` when given. Refusals:
 * `radius-too-small`, `zero-normal`, `unknown-face`, `degenerate-face`,
 * `normal-off-host`, `center-off-host`, `start-off-circle`, `unsupported-host`, and on a
 * curved wall the imprint's own reason (`exits-host-face`,
 * `host-kind-unsupported`, …).
 * @internal
 */
export function drawCircle(ctx: MeshVerbContext, params: DrawCircleParams, run?: VerbRunOptions): VerbOutcome<DrawCircleValue, typeof CIRCLE_CODES> {
    return runVerb(ctx, {
        name: sentences(say('step.draw-circle')),
        codes: CIRCLE_CODES,
        load: [loadCurvedCircle],
        mesh: editedMesh(ctx),
        imprint: { kind: 'drawn' },
        check: () => {
            const mesh = activeMesh(ctx);
            const center = vec(params.center);
            const minRadius = circleMinRadius(params.radius, center);
            if (!(params.radius >= minRadius)) {
                throw new VerbOperandError(say('radius-too-small', { which: 'radius', min: minRadius }));
            }
            const where = placement(mesh, center, params);
            if (where.kind === 'plane') {
                const seam = params.start ? seamToward(center, vec(params.start), params.radius, where.normal) : undefined;
                return { mesh, center, where, curved: null, seam, startAngle: undefined };
            }
            const mod = curvedModule;
            if (!mod) throw new Error('The curved-wall circle did not load.');
            if (!mod.isCurvedCircleCandidate(where.face)) {
                throw new VerbOperandError(say('unsupported-host'));
            }
            const resolved = mod.resolveCurvedCenter(mesh, where.face, center, center);
            if (!resolved) throw new VerbOperandError(say('unsupported-host'));
            if (!resolved.ok) throw new VerbOperandError(resolved.refusal.message, resolved.refusal.reason);
            const refusal = mod.checkCurvedCircle(mesh, resolved.host, params.radius);
            if (refusal) throw new VerbOperandError(refusal.message, refusal.reason);
            let startAngle: number | undefined;
            if (params.start) {
                const polar = mod.polarOnHost(mesh, resolved.host, vec(params.start));
                const tol = VERB_OPERAND_REL * Math.max(1, resolved.host.scale, params.radius);
                if (!polar || Math.abs(polar.distance - params.radius) > tol) throw new VerbOperandError(say('start-off-circle'));
                startAngle = polar.angle;
            }
            return { mesh, center, where, curved: { mod, host: resolved.host }, seam: undefined, startAngle };
        },
        body: (_notify, { mesh, center, where, curved, seam, startAngle }) => {
            const lineage = makeTracedLineage(activeAuthoringCamera(ctx.sceneGraph), []);
            if (where.kind === 'plane') {
                const step = drawCircleStep(ctx.commandManager, mesh, {
                    host: where.host, center, radius: params.radius, normal: where.normal, seam,
                }, lineage);
                const value: DrawCircleValue = { shape: 'circle', edgeIds: step.produced.map((h) => h.id), onCurvedWall: false };
                return { committed: step.committed, value };
            }
            if (!curved) throw new Error('The curved-wall circle was not checked.');
            const step = drawCurvedCircleStep(ctx.commandManager, mesh, curved.mod, curved.host, params.radius, lineage, startAngle);
            const value: DrawCircleValue = { shape: 'circle', edgeIds: step.produced.map((h) => h.id), onCurvedWall: true };
            return { committed: step.committed, value };
        },
    }, run);
}

/** The ellipse a {@link drawEllipse} call names, or the operand error it raises. */
function planEllipse(
    mesh: HalfEdgeMesh,
    params: DrawEllipseParams,
): { host: Face | null; curve: ReturnType<typeof normalizeConic>; center: Vector3; normal: Vector3 } {
    const center = vec(params.center);
    const where = placement(mesh, center, params);
    if (where.kind === 'curved') {
        throw new VerbOperandError(say('draw.ellipse/host-kind-unsupported'));
    }
    const n = where.normal;
    const a = vec(params.axis);
    const U = a.addScaledVector(n, -a.dot(n));
    const minRadius = circleMinRadius(Math.max(U.length(), params.secondRadius), center);
    if (!(U.length() >= minRadius)) {
        throw new VerbOperandError(say('radius-too-small', { which: 'first', min: minRadius }));
    }
    if (!(params.secondRadius >= minRadius)) {
        throw new VerbOperandError(say('radius-too-small', { which: 'second', min: minRadius }));
    }
    const V = new Vector3().crossVectors(n, U).normalize().multiplyScalar(params.secondRadius);
    // ADR-107 D5: a round ellipse is the circle it is.
    const curve = normalizeConic({
        type: 'ellipse', center: center.clone(), axisU: U, axisV: V, startAngle: 0, sweepAngle: Math.PI * 2,
    } satisfies EllipseCurve);
    return { host: where.host, curve, center, normal: n };
}

/**
 * Draw an ellipse, as one undo step named `Create ellipse` (`Create
 * circle` when its semi-axes are equal: it is that circle, ADR-107 D5).
 * Refusals: `radius-too-small`, `host-kind-unsupported`, and those of
 * {@link drawCircle}'s placement.
 * @internal
 */
export function drawEllipse(ctx: MeshVerbContext, params: DrawEllipseParams, run?: VerbRunOptions): VerbOutcome<DrawCircleValue, typeof ELLIPSE_CODES> {
    // Planned before the run, so a round one runs under the circle's name
    // (the imprint's undo entry takes it). An operand error is raised in
    // the body, where the runner reports it.
    let plan: ReturnType<typeof planEllipse> | null = null;
    let planError: unknown = null;
    try { plan = planEllipse(activeMesh(ctx), params); } catch (e) { planError = e; }
    const round = plan?.curve.type === 'arc';
    return runVerb(ctx, {
        name: round ? sentences(say('step.draw-circle')) : sentences(say('step.draw-ellipse')),
        codes: ELLIPSE_CODES,
        load: [loadEllipse],
        mesh: editedMesh(ctx),
        imprint: { kind: 'drawn' },
        check: () => {
            if (!plan) throw planError;
            return { plan, mesh: activeMesh(ctx) };
        },
        body: (_notify, { plan, mesh }) => {
            const lineage = makeTracedLineage(activeAuthoringCamera(ctx.sceneGraph), []);
            const curve = plan.curve;
            if (curve.type === 'arc') {
                const step = drawCircleStep(ctx.commandManager, mesh, {
                    host: plan.host, center: plan.center, radius: curve.radius, normal: plan.normal,
                }, lineage);
                const value: DrawCircleValue = { shape: 'circle', edgeIds: step.produced.map((h) => h.id), onCurvedWall: false };
                return { committed: step.committed, value };
            }
            const mod = ellipseModule;
            if (!mod) throw new Error('The ellipse commit did not load.');
            const step = drawEllipseStep(ctx.commandManager, mesh, mod, plan.host, curve, lineage);
            const value: DrawCircleValue = { shape: 'ellipse', edgeIds: step.produced.map((h) => h.id), onCurvedWall: false };
            return { committed: step.committed, value };
        },
    }, run);
}
