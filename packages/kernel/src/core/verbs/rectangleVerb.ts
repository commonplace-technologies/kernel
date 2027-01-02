/**
 * Rectangle as a core verb: draw a rectangle's four
 * edges into the mesh through the Rectangle tool's own commit
 * step (`core/controller/RectangleDraw.ts`: `rectangleCommand`, with
 * `drawRectangleAsSheet` for a rectangle standing on a solid's edge), then
 * the imprint-on-commit the tool runs (`kind: 'drawn'`, ADR-108 D8).
 *
 * The rectangle is given either as its four corners, as the tool commits
 * it, or as an origin, a first-side direction, a plane normal and the two
 * side lengths, which the verb turns into the same four corners.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { rectangleCommand, type RectangleCorners } from '../controller/RectangleDraw';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadRadialRing } from '../half-edge/RadialRingCore';
import { activeAuthoringCamera, makeTracedLineage } from '../half-edge/TracedTopologyStamp';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { RECTANGLE_CODES } from './verbCodes';
import { VERB_MIN_EXTENT_LINEAR, VERB_OPERAND_REL } from '../math/tolerances/other';
import { operandExtentOf, toleranceContext } from '../ToleranceContext';
import { say, sentences } from '../messages/say';
import { pointTouchNotice } from './pointTouchNotice';

const vec3 = z.tuple([z.number(), z.number(), z.number()]);

/**
 * The operands of {@link drawRectangle}: `corners`, or `origin`, `xAxis`,
 * `normal`, `width` and `depth` together.
 * @internal
 */
export const drawRectangleParams = z.object({
    corners: z
        .tuple([vec3, vec3, vec3, vec3])
        .optional()
        .describe(
            "The four corners in order around the rectangle, as [x, y, z] tuples in the mesh's "
            + 'LOCAL frame. Its sides must meet at right angles. '
            + 'Give this, or origin, xAxis, normal, width and depth.',
        ),
    origin: vec3.optional().describe("The first corner, as [x, y, z] in the mesh's LOCAL frame."),
    xAxis: vec3
        .optional()
        .describe('The direction of the first side from `origin`, as a LOCAL-frame vector (need not be unit length; its part along `normal` is ignored).'),
    normal: vec3.optional().describe("The rectangle's plane normal, as a LOCAL-frame vector (need not be unit length)."),
    width: z.number().optional().describe('The first side\'s length along `xAxis` (negative runs the other way); not 0.'),
    depth: z
        .number()
        .optional()
        .describe('The second side\'s length along `normal × xAxis` (negative runs the other way); not 0.'),
});

/**
 * The validated operands of {@link drawRectangle}.
 * @internal
 */
export type DrawRectangleParams = z.infer<typeof drawRectangleParams>;

/**
 * Lengths and angles below this (relative to the rectangle's own size, at
 * any scale: no floor of one unit) are none.
 */
const REL_TOL = VERB_OPERAND_REL;

/** The four corners `params` name, checked to be a rectangle. */
function cornersOf(params: DrawRectangleParams): RectangleCorners {
    const { corners, origin, xAxis, normal, width, depth } = params;
    const byFrame = origin !== undefined || xAxis !== undefined || normal !== undefined || width !== undefined || depth !== undefined;
    const numbers = [...(corners?.flat() ?? []), ...(origin ?? []), ...(xAxis ?? []), ...(normal ?? []), width ?? 0, depth ?? 0];
    if (!numbers.every(Number.isFinite)) throw new VerbOperandError(say('draw.rectangle/invalid-operands', { why: 'not-finite' }));
    if (corners) {
        if (byFrame) throw new VerbOperandError(say('draw.rectangle/invalid-operands', { why: 'both' }));
        const c: RectangleCorners = [
            new Vector3(...corners[0]), new Vector3(...corners[1]), new Vector3(...corners[2]), new Vector3(...corners[3]),
        ];
        checkRectangle(c);
        return c;
    }
    if (!origin || !xAxis || !normal || width === undefined || depth === undefined) {
        throw new VerbOperandError(say('draw.rectangle/invalid-operands', { why: 'frame' }));
    }
    if (width === 0 || depth === 0) throw new VerbOperandError(say('degenerate-rectangle', { why: 'side' }));
    const n = new Vector3(...normal);
    if (n.lengthSq() === 0) throw new VerbOperandError(say('degenerate-rectangle', { why: 'normal' }));
    n.normalize();
    const u = new Vector3(...xAxis);
    u.addScaledVector(n, -u.dot(n));
    if (u.length() <= REL_TOL * new Vector3(...xAxis).length()) {
        throw new VerbOperandError(say('degenerate-rectangle', { why: 'axis' }));
    }
    u.normalize();
    const v = new Vector3().crossVectors(n, u);
    const p0 = new Vector3(...origin);
    const p1 = p0.clone().addScaledVector(u, width);
    const p3 = p0.clone().addScaledVector(v, depth);
    const p2 = p1.clone().addScaledVector(v, depth);
    const c: RectangleCorners = [p0, p1, p2, p3];
    checkSidesPastWeld(c);
    return c;
}

/**
 * Refuse a side no longer than the weld at the rectangle's own size (the
 * floor `draw.cuboid` holds a height to): welded, it would leave a line
 * and no face.
 */
function checkSidesPastWeld([p0, p1, , p3]: RectangleCorners): void {
    const shortest = Math.min(p0.distanceTo(p1), p0.distanceTo(p3));
    const weld = toleranceContext.withOperand(operandExtentOf([p0, p1, p3]), () => toleranceContext.linearTimes(VERB_MIN_EXTENT_LINEAR));
    if (!(shortest > weld)) throw new VerbOperandError(say('degenerate-rectangle', { why: 'side' }));
}

/** Refuse four corners that are not a rectangle (the tool only ever commits one). */
function checkRectangle([p0, p1, p2, p3]: RectangleCorners): void {
    const a = p1.clone().sub(p0);
    const b = p3.clone().sub(p0);
    const size = Math.max(a.length(), b.length());
    if (!(a.length() > REL_TOL * size) || !(b.length() > REL_TOL * size)) {
        throw new VerbOperandError(say('degenerate-rectangle', { why: 'side' }));
    }
    checkSidesPastWeld([p0, p1, p2, p3]);
    const fourth = p1.clone().add(b);
    if (fourth.distanceTo(p2) > REL_TOL * size || Math.abs(a.dot(b)) > REL_TOL * a.length() * b.length()) {
        throw new VerbOperandError(say('not-a-rectangle'));
    }
}

function editedMesh(ctx: MeshVerbContext): HalfEdgeMesh | undefined {
    try { return activeMesh(ctx); } catch { return undefined; }
}

/**
 * Draw a rectangle into the mesh, as one undo step named
 * `Create rectangle`. Refusals: `invalid-operands` (neither or both forms,
 * a missing field, a number that is not finite), `degenerate-rectangle`
 * (a side of no length, a normal of none, `xAxis` along `normal`),
 * `not-a-rectangle` (four corners that are not one).
 * Notice: `point-touch` when the rectangle meets a solid only at a corner,
 * so it stays lines.
 * @internal
 */
export function drawRectangle(ctx: MeshVerbContext, params: DrawRectangleParams, run?: VerbRunOptions): VerbOutcome<undefined, typeof RECTANGLE_CODES> {
    const name = sentences(say('step.draw-rectangle'));
    return runVerb(ctx, {
        name,
        codes: RECTANGLE_CODES,
        // A rectangle closed along an edge that already has two faces is
        // joined there as a new use (ADR-110 phase 4; the tool warms these
        // when it activates).
        load: [loadRadialRing],
        mesh: editedMesh(ctx),
        imprint: { kind: 'drawn' },
        // A closed outline left as lines at a solid's corner says why.
        notice: (created) => pointTouchNotice(activeMesh(ctx), created),
        check: () => ({ mesh: activeMesh(ctx), corners: cornersOf(params) }),
        body: (_notify, { mesh, corners }) => {
            const lineage = makeTracedLineage(activeAuthoringCamera(ctx.sceneGraph), []);
            return { committed: ctx.commandManager.execute(rectangleCommand(mesh, corners, lineage)) };
        },
    }, run);
}
