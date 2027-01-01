/**
 * Cuboid as a core verb: a closed box, or a cylinder
 * (a wedge of one), added as loose geometry to the mesh
 * (`addOrientedCuboidShell` / `addSectorPrismShell`), as one undo step.
 * The Void kind of the same gesture is host code; this file also
 * holds what the two share: the base the
 * gesture draws (a rectangle or a swept sector) and its checks.
 *
 * The cuboid tool's cuboid and cylinder commits call
 * {@link commitSolidVolumeStep}, the verb's synchronous core, after
 * mapping their world-space picks into the Context's frame. The tool runs
 * no imprint-on-commit, so neither does the verb.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { degenerateLoopAreaFloorSq } from '../half-edge/FaceDetection';
import { chordHasNoBearing } from '../half-edge/DegeneracyErrors';
import * as libm from '../math/fdlibm';
import { hypot2 } from '../math/hypot';
import { LINEAR_REL, scaleFor } from '../math/ScaleRelativeTolerance';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import {
    FULL_TURN_TOLERANCE,
    MAX_ARC_PIECE,
    addSectorPrismShell,
    sectorArcPoint,
    sectorRadius,
    type BaseSector,
} from '../half-edge/SectorPrismBuilder';
import { stampNewTopology } from '../half-edge/TracedTopologyStamp';
import type { EntityLineage } from '../lineage';
import { TOLERANCES } from '../math/KernelTolerances';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { CUBOID_CODES } from './verbCodes';
import { VERB_MIN_EXTENT_LINEAR, VERB_OPERAND_REL, ZERO_NORMAL_LENGTH_SQ } from '../math/tolerances/other';
import { operandExtentOf, toleranceContext } from '../ToleranceContext';
import { say, sentences } from '../messages/say';

const point = z.tuple([z.number(), z.number(), z.number()]);

/**
 * The base of a volume, in the mesh's local frame: a rectangle
 * (the straight branch of the gesture) or a swept sector (the round
 * branch).
 * @internal
 */
export const volumeBaseParam = z
    .union([
        z.object({
            kind: z.literal('rectangle').describe('A four-cornered base.'),
            corners: z
                .tuple([point, point, point, point])
                .describe(
                    "The base's four corners in order around it, as [x, y, z] points in the mesh's "
                    + 'local frame. They must lie on one plane and enclose an area.',
                ),
        }),
        ...(() => {
            const sector = {
                kind: z.literal('sector').describe('A disc, or a wedge of one.'),
                center: point.describe("The center the base turns about, as an [x, y, z] point in the mesh's local frame."),
                rim: point.describe(
                    "Where the arc starts, as an [x, y, z] point in the mesh's local frame; "
                    + 'its distance from `center` is the radius. It must lie in the base plane.',
                ),
                normal: point.describe(
                    "The base plane's normal, as an [x, y, z] vector in the mesh's local frame "
                    + '(need not be unit length). The arc turns right-handed about it.',
                ),
            };
            return [
                z.object({
                    ...sector,
                    sweepDegrees: z.number().positive().describe('How far the arc turns from `rim`, in degrees, in (0, 360]; 360 is a whole disc (a cylinder).'),
                }),
            ] as const;
        })(),
    ])
    .describe('The base the volume is raised from.');

/** The height operand every volume verb takes. */
const heightParam = z
    .number()
    .describe(
        "How far the base is raised, in the mesh's units, signed: positive along the base's normal "
        + '(for a rectangle, (c1 − c0) × (c3 − c0); for a sector, `normal`), negative against it.',
    );

/**
 * The operands of {@link cuboid}.
 * @internal
 */
export const cuboidParams = z.object({ base: volumeBaseParam, height: heightParam });

/**
 * The validated operands of {@link cuboid}.
 * @internal
 */
export type CuboidParams = z.infer<typeof cuboidParams>;

/**
 * A volume's base, resolved into the mesh's frame: what the tools hand
 * the shared steps after mapping their picks.
 * @internal
 */
export type VolumeBase =
    | { shape: 'rectangle'; corners: readonly [Vector3, Vector3, Vector3, Vector3] }
    | { shape: 'sector'; sector: BaseSector };

const v = (p: readonly [number, number, number]) => new Vector3(p[0], p[1], p[2]);

/**
 * Check a volume's operands and resolve its base. Refusals:
 * `degenerate-height` (|height| below the model's weld, the tool's own floor),
 * `degenerate-base` (no area, or a zero normal or radius),
 * `non-planar-base`, `rim-off-plane`, `invalid-sweep`.
 * @internal
 */
export function resolveVolumeOperands(base: CuboidParams['base'], height: number, target?: HalfEdgeMesh): VolumeBase {
    if (!(Math.abs(height) >= toleranceContext.linearTimes(VERB_MIN_EXTENT_LINEAR))) {
        throw new VerbOperandError(say('degenerate-height', { height }));
    }
    if ('corners' in base) {
        const corners = base.corners.map(v) as [Vector3, Vector3, Vector3, Vector3];
        // Newell's normal, as `addPolygonPrismShell` computes it.
        const n = new Vector3();
        for (let i = 0; i < 4; i++) {
            const a = corners[i];
            const b = corners[(i + 1) % 4];
            n.x += (a.y - b.y) * (a.z + b.z);
            n.y += (a.z - b.z) * (a.x + b.x);
            n.z += (a.x - b.x) * (a.y + b.y);
        }
        // ADR-083's degenerate-area floor, relative to the base's own extent.
        if (!(n.lengthSq() > degenerateLoopAreaFloorSq(corners))) {
            throw new VerbOperandError(say('degenerate-base', { why: 'area' }));
        }
        n.normalize();
        // Relative to the base's own size at any scale (no floor of one unit).
        const size = Math.max(corners[0].distanceTo(corners[2]), corners[1].distanceTo(corners[3]));
        for (const c of corners) {
            if (Math.abs(c.clone().sub(corners[0]).dot(n)) > VERB_OPERAND_REL * size) {
                throw new VerbOperandError(say('non-planar-base'));
            }
        }
        return { shape: 'rectangle', corners };
    }
    const normal = v(base.normal);
    if (normal.lengthSq() < ZERO_NORMAL_LENGTH_SQ) throw new VerbOperandError(say('degenerate-base', { why: 'normal' }));
    normal.normalize();
    const sector: BaseSector = { center: v(base.center), rim: v(base.rim), normal, sweep: base.sweepDegrees / 180 * Math.PI };
    const radius = sectorRadius(sector);
    // Far from the origin a small sector's rim can lie within the center's
    // rounding, where its side could not be drawn.
    if (!(radius > TOLERANCES.minExtrudeDistance) || chordHasNoBearing(sector.center, sector.rim)) {
        throw new VerbOperandError(say('degenerate-base', { why: 'radius' }));
    }
    if (Math.abs(sector.rim.clone().sub(sector.center).dot(normal)) > VERB_OPERAND_REL * radius) {
        throw new VerbOperandError(say('rim-off-plane'));
    }
    if (!(sector.sweep > FULL_TURN_TOLERANCE) || sector.sweep > 2 * Math.PI + FULL_TURN_TOLERANCE) {
        throw new VerbOperandError(say('invalid-sweep', { degrees: sector.sweep * 180 / Math.PI }));
    }
    // The arc's two ends within the validator's linear tolerance (of the
    // whole model, with this solid in it): a sector that thin has no area,
    // and one that near a whole turn is a disc; its two straight sides
    // would lie on each other, a fold (rule 20).
    const gap = (turn: number) => 2 * radius * libm.sin(turn / 2);
    // The scale rule 20 reads: the whole mesh with this solid's corners in it.
    const corners: Vector3[] = [];
    const pieces = Math.ceil(sector.sweep / MAX_ARC_PIECE - FULL_TURN_TOLERANCE);
    for (const p of [sector.center, ...Array.from({ length: pieces + 1 }, (_, i) => sectorArcPoint(sector, (sector.sweep * i) / pieces))]) {
        corners.push(p, p.clone().addScaledVector(normal, height));
    }
    const weld = LINEAR_REL * scaleFor([...(target?.vertices.values() ?? [])].map((p) => p.position).concat(corners));
    if (sector.sweep < Math.PI && !(gap(sector.sweep) > weld)) {
        throw new VerbOperandError(say('degenerate-base', { why: 'area' }));
    }
    if (sector.sweep > Math.PI && !(gap(2 * Math.PI - sector.sweep) > weld)) sector.sweep = 2 * Math.PI;
    return { shape: 'sector', sector };
}

/**
 * Add the closed shell `base` raised by `height` makes to `mesh`.
 * @internal
 */
export function addVolumeShell(mesh: HalfEdgeMesh, base: VolumeBase, height: number): Face[] {
    return base.shape === 'rectangle'
        ? addOrientedCuboidShell(mesh, base.corners, height)
        : addSectorPrismShell(mesh, base.sector, height);
}

/**
 * The undo name a solid of this base takes, as the tool names it.
 * @internal
 */
export function solidVolumeName(base: VolumeBase): string {
    return base.shape === 'rectangle' ? sentences(say('step.draw-cuboid')) : sentences(say('step.draw-cylinder'));
}

/**
 * Add a solid volume to `mesh` as one `SnapshotCommand`, stamping
 * `lineage` (the guides the tool's picks landed on) on what
 * it made. A shell the kernel refuses (ADR-034 non-manifold overlap)
 * rolls back; returns whether the step committed. Shared by the tool and
 * {@link cuboid}.
 * @internal
 */
export function commitSolidVolumeStep(
    mesh: HalfEdgeMesh,
    commandManager: CommandExecutor,
    base: VolumeBase,
    height: number,
    lineage?: EntityLineage | null,
): boolean {
    const command = new SnapshotCommand(
        mesh,
        () => {
            const pre = lineage
                ? { edgeIds: new Set(mesh.halfEdges.keys()), faceIds: new Set(mesh.faces.keys()) }
                : null;
            addVolumeShell(mesh, base, height);
            if (lineage && pre) stampNewTopology(mesh, pre, lineage);
        },
        solidVolumeName(base),
    );
    return commandManager.execute(command);
}

/**
 * Raise `base` by `height` into a closed solid in the mesh's
 * mesh, as one undo step (`Create cuboid` / `Create cylinder`).
 * `created.faces` is the new shell. Refusals: those of
 * {@link resolveVolumeOperands}; a shell the kernel refuses comes back
 * with the kernel's reason.
 * @internal
 */
export function cuboid(ctx: MeshVerbContext, params: CuboidParams, run?: VerbRunOptions): VerbOutcome<undefined, typeof CUBOID_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    const extent = volumeOperandExtent(params);
    return runVerb(ctx, {
        name: sentences(say('step.draw-cuboid')),
        codes: CUBOID_CODES,
        mesh,
        check: () => toleranceContext.withOperand(extent, () => ({ base: resolveVolumeOperands(params.base, params.height, mesh ?? activeMesh(ctx)), target: mesh ?? activeMesh(ctx) })),
        body: (_notify, { base, target }) => toleranceContext.withOperand(extent, () => ({ committed: commitSolidVolumeStep(target, ctx.commandManager, base, params.height) })),
    }, run);
}

/**
 * The diagonal of the box a volume fills, its operand for the weld
 * (ADR-083 D2, local tolerance): a 0.1 mm block on a site plan is
 * checked and built at a millionth of its own size, not of the site's.
 * Zero when a parameter is not a number (the checks then refuse it).
 */
function volumeOperandExtent(params: CuboidParams): number {
    const b = params.base;
    let across = 0;
    if ('corners' in b) {
        across = operandExtentOf(b.corners.map(v));
    } else {
        across = 2 * v(b.rim).distanceTo(v(b.center));
    }
    const e = hypot2(across, params.height);
    return Number.isFinite(e) ? e : 0;
}
