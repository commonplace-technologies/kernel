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
import { radiansOperand } from '../deprecatedNames';
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { degenerateLoopAreaFloorSq } from '../half-edge/FaceDetection';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import {
    FULL_TURN_TOLERANCE,
    addSectorPrismShell,
    sectorRadius,
    type BaseSector,
} from '../half-edge/SectorPrismBuilder';
import { stampNewTopology } from '../half-edge/TracedTopologyStamp';
import type { EntityLineage } from '../lineage';
import { TOLERANCES } from '../math/KernelTolerances';
import { hypot2 } from '../math/hypot';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { CUBOID_CODES } from './verbCodes';
import { VERB_MIN_EXTENT_LINEAR, VERB_OPERAND_REL, ZERO_NORMAL_LENGTH_SQ } from '../math/tolerances/other';
import { operandExtentOf, toleranceContext } from '../ToleranceContext';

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
            kind: z.literal('rectangle').optional().describe('A four-cornered base. Give `kind` (or the deprecated `shape`); required from 0.2.0.'),
            shape: z.literal('rectangle').optional().describe('Deprecated: use `kind`. Removed in 0.2.0.'),
            corners: z
                .tuple([point, point, point, point])
                .describe(
                    "The base's four corners in order around it, as [x, y, z] points in the mesh's "
                    + 'local frame. They must lie on one plane and enclose an area.',
                ),
        }),
        ...(() => {
            const sector = {
                kind: z.literal('sector').optional().describe('A disc, or a wedge of one. Give `kind` (or the deprecated `shape`); required from 0.2.0.'),
                shape: z.literal('sector').optional().describe('Deprecated: use `kind`. Removed in 0.2.0.'),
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
                z.object({
                    ...sector,
                    sweep: z.number().positive().describe('The earlier name of sweepDegrees, in radians, read until 0.2.0.'),
                }),
            ] as const;
        })(),
    ])
    .refine((b) => (b.kind ?? b.shape) !== undefined)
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
export function resolveVolumeOperands(base: CuboidParams['base'], height: number): VolumeBase {
    if (!(Math.abs(height) >= toleranceContext.linearTimes(VERB_MIN_EXTENT_LINEAR))) {
        throw new VerbOperandError(`A height of ${height} raises nothing.`, 'degenerate-height');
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
            throw new VerbOperandError('The base corners enclose no area.', 'degenerate-base');
        }
        n.normalize();
        // Relative to the base's own size at any scale (no floor of one unit).
        const size = Math.max(corners[0].distanceTo(corners[2]), corners[1].distanceTo(corners[3]));
        for (const c of corners) {
            if (Math.abs(c.clone().sub(corners[0]).dot(n)) > VERB_OPERAND_REL * size) {
                throw new VerbOperandError('The base corners do not lie on one plane.', 'non-planar-base');
            }
        }
        return { shape: 'rectangle', corners };
    }
    const normal = v(base.normal);
    if (normal.lengthSq() < ZERO_NORMAL_LENGTH_SQ) throw new VerbOperandError('The sector normal is zero.', 'degenerate-base');
    normal.normalize();
    const sector: BaseSector = { center: v(base.center), rim: v(base.rim), normal, sweep: radiansOperand(base, 'sweepDegrees', 'sweep')! };
    const radius = sectorRadius(sector);
    if (!(radius > TOLERANCES.minExtrudeDistance)) {
        throw new VerbOperandError('The sector has no radius: `rim` is on `center`.', 'degenerate-base');
    }
    if (Math.abs(sector.rim.clone().sub(sector.center).dot(normal)) > VERB_OPERAND_REL * radius) {
        throw new VerbOperandError('`rim` is not in the plane through `center` normal to `normal`.', 'rim-off-plane');
    }
    if (!(sector.sweep > FULL_TURN_TOLERANCE) || sector.sweep > 2 * Math.PI + FULL_TURN_TOLERANCE) {
        throw new VerbOperandError(`A sweep of ${sector.sweep} is outside (0, 2π].`, 'invalid-sweep');
    }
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
    return base.shape === 'rectangle' ? 'Create cuboid' : 'Create cylinder';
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
        name: 'Cuboid',
        codes: CUBOID_CODES,
        mesh,
        check: () => toleranceContext.withOperand(extent, () => ({ base: resolveVolumeOperands(params.base, params.height), target: mesh ?? activeMesh(ctx) })),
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
