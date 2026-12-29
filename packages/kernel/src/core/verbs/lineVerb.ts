/**
 * Line as a core verb: draw a polyline into the
 * mesh through the same commit step as interactive drawing
 * (`core/controller/LineDraw.ts`: `resolveLineEnd` → `sketchDrawSegment`
 * → `makeFaceEdge` / `makeFaceEdgeWithCrossings`, the ADR-026 surface-trim
 * route on a curved host, the lineage stamp), then the
 * imprint-on-commit the tool runs (`kind: 'drawn'`, ADR-108 D8).
 *
 * The tool commits one `SnapshotCommand` per segment as the person clicks;
 * the verb draws the whole polyline as one `SnapshotCommand` named `Draw
 * Line`, segment by segment in the same order, each segment starting from
 * the vertex the one before it ended on (the tool's chain). Each segment
 * gets its own lineage record, as each of the tool's commits does.
 *
 * A point within the weld tolerance of an existing vertex of the edited
 * mesh draws from or to that vertex (what the engine's endpoint snap does
 * under the cursor); a point on an edge splits it; any other point is a
 * fresh vertex.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import { drawLineSegment, isSurfaceTrimHost, resolveLineEnd, type LineEnd } from '../controller/LineDraw';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import type { HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { loadRadialRing } from '../half-edge/RadialRingCore';
import { vertexForSegment } from '../half-edge/SharedLines';
import { activeAuthoringCamera, makeTracedLineage } from '../half-edge/TracedTopologyStamp';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { LINE_CODES } from './verbCodes';
import { VERB_ZERO_LENGTH_LINEAR } from '../math/tolerances/other';
import { operandExtentOf, toleranceContext } from '../ToleranceContext';
import { say, sentences } from '../messages/say';
import { pointTouchNotice } from './pointTouchNotice';

const vec3 = z.tuple([z.number(), z.number(), z.number()]);

/**
 * The operands of {@link drawPolyline}.
 * @internal
 */
export const drawPolylineParams = z.object({
    points: z
        .array(vec3.describe("A vertex of the polyline as [x, y, z], in the mesh's LOCAL frame."))
        .min(2)
        .describe(
            "The polyline's vertices in order, as [x, y, z] tuples in the mesh's LOCAL frame. "
            + 'A point on an existing vertex welds to it; a point on an edge splits it. Consecutive '
            + 'points must differ.',
        ),
    closed: z
        .boolean()
        .optional()
        .describe('Draw a last segment from the last point back to the first (at least three points). Default false.'),
    surfaceHostFaceId: z
        .string()
        .min(1)
        .optional()
        .describe(
            "A face of the mesh the polyline is drawn on, as a window is drawn on "
            + 'a curved wall: a ruled face with rails (a cylinder side, a four-sided ruled quad) or a '
            + 'trimmed-rail wall. Edges that deviate from straight become surface trims following the face; '
            + 'straight ones stay lines. The points must lie on that face.',
        ),
});

/**
 * The validated operands of {@link drawPolyline}.
 * @internal
 */
export type DrawPolylineParams = z.infer<typeof drawPolylineParams>;

/**
 * What {@link drawPolyline} drew.
 * @internal
 */
export interface DrawPolylineOutcome {
    /** The polyline's vertex ids in order (a closed polyline's first is not repeated). */
    vertexIds: string[];
    /** The half-edges the segments produced (one per edge piece). */
    halfEdgeIds: string[];
}

/** Below this, two consecutive points are one point: a share of the model's weld. */
const zeroLength = (): number => toleranceContext.linearTimes(VERB_ZERO_LENGTH_LINEAR);

function editedMesh(ctx: MeshVerbContext): HalfEdgeMesh | undefined {
    try { return activeMesh(ctx); } catch { return undefined; }
}

/**
 * Draw the polyline `points` into the mesh, as one undo step.
 * Refusals: `zero-length-segment` (two consecutive points, or the closing
 * pair, are one point), `invalid-operands` (a closed polyline of fewer
 * than three points, a coordinate that is not finite), `unknown-face` and
 * `not-a-ruled-host` for `surfaceHostFaceId`.
 * Notice: `point-touch` when a closed polyline meets a solid only at a
 * corner, so it stays lines.
 * @internal
 */
export function drawPolyline(ctx: MeshVerbContext, params: DrawPolylineParams, run?: VerbRunOptions): VerbOutcome<DrawPolylineOutcome, typeof LINE_CODES> {
    const name = sentences(say('step.draw-line'));
    const closed = params.closed ?? false;
    return runVerb(ctx, {
        name,
        codes: LINE_CODES,
        // A loop closed along an edge that already has two faces is joined
        // there as a new use (ADR-110 phase 4; the tool warms these when it
        // activates), and a window on a curved wall is tagged `host-patch`
        // (ADR-026 Q8) once the developed-arc chunk is in.
        load: [loadRadialRing, ...(params.surfaceHostFaceId ? [loadDevelopedArcEvaluator] : [])],
        mesh: editedMesh(ctx),
        imprint: { kind: 'drawn' },
        // A closed outline left as lines at a solid's corner says why (kernel issue 1551).
        notice: (created) => pointTouchNotice(activeMesh(ctx), created),
        check: () => {
            const mesh = activeMesh(ctx);
            const points = params.points.map((p) => {
                if (!p.every(Number.isFinite)) throw new VerbOperandError(say('draw.line/invalid-operands', { why: 'not-finite' }));
                return new Vector3(...p);
            });
            if (closed && points.length < 3) {
                throw new VerbOperandError(say('draw.line/invalid-operands', { why: 'closed' }));
            }
            const pairs = points.length - 1 + (closed ? 1 : 0);
            for (let i = 0; i < pairs; i++) {
                if (points[i].distanceTo(points[(i + 1) % points.length]) <= zeroLength()) {
                    throw new VerbOperandError(say('zero-length-segment', { why: 'short', segment: i + 1 }));
                }
            }
            const hostId = params.surfaceHostFaceId;
            if (hostId) {
                const host = mesh.faces.get(hostId);
                if (!host) throw new VerbOperandError(say('unknown-face', { face: hostId }));
                if (!isSurfaceTrimHost(host)) {
                    throw new VerbOperandError(say('not-a-ruled-host', { face: hostId }));
                }
            }
            return { mesh, points, pairs, hostId };
        },
        body: (_notify, { mesh, points, pairs, hostId }) => {

            const vertexIds: string[] = [];
            const halfEdgeIds: string[] = [];
            const authoringCamera = activeAuthoringCamera(ctx.sceneGraph);
            // The polyline's points bound it: the operand (operand-first
            // weld in an empty Context, decision 2026-11-11), so a polyline
            // a tenth of a millimeter long finds its own vertices apart.
            const extent = operandExtentOf(points);
            const command = new SnapshotCommand(mesh, () => toleranceContext.withOperand(extent, () => {
                // A point at an existing vertex is that vertex (an endpoint
                // snap); a vertex this polyline already reached is reused
                // while it is still in the mesh.
                // Where two sheets' vertices stand at one point (a shared
                // line parted for the edit), the one whose sheet holds the
                // segment (`toward` is its other end).
                const endAt = (position: Vector3, known?: Vertex, toward?: Vector3): LineEnd => {
                    let vertex = known && mesh.vertices.has(known.id) ? known : mesh.findVertexAt(position);
                    if (vertex && !known && toward) vertex = vertexForSegment(mesh, vertex, toward);
                    return vertex ? { position, vertexId: vertex.id } : { position };
                };
                const first = resolveLineEnd(mesh, endAt(points[0], undefined, points[1])).vertex;
                let from = first;
                vertexIds.push(first.id);
                for (let i = 0; i < pairs; i++) {
                    const last = closed && i === pairs - 1;
                    const to = last ? endAt(points[0], first) : endAt(points[i + 1], undefined, points[i]);
                    const drawn = drawLineSegment(mesh, endAt(points[i], from), to, {
                        lineage: makeTracedLineage(authoringCamera, []),
                        surfaceHostId: hostId ?? null,
                    });
                    if (!drawn) {
                        throw new VerbOperandError(say('zero-length-segment', { why: 'closes', segment: i + 1 }));
                    }
                    halfEdgeIds.push(...drawn.segments.map((h) => h.id));
                    from = drawn.vertex;
                    if (!last) vertexIds.push(drawn.vertex.id);
                }
            }), name);
            const committed = ctx.commandManager.execute(command);
            // A later segment may split a piece an earlier one produced:
            // report the half-edges still in the mesh.
            const value: DrawPolylineOutcome | undefined = committed
                ? { vertexIds, halfEdgeIds: halfEdgeIds.filter((id) => mesh.halfEdges.has(id)) }
                : undefined;
            return { committed, value };
        },
    }, run);
}
