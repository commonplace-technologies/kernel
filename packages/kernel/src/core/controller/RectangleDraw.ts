/**
 * The kernel half of the Rectangle tool's commit,
 * shared by the rectangle tool and the `drawRectangle` verb
 * so a rectangle drawn headlessly is the rectangle the gesture draws.
 *
 * Loose geometry in the active Context (2026-09-23 ruling, ADR-017
 * §7 amendment): the four edges are drawn the way the Line tool draws a
 * segment — each corner reuses an existing vertex at that point (or
 * splits an existing edge it lies on), and each side goes through
 * `sketchDrawSegment`, so the rectangle welds to coincident vertices and
 * edges and imprints onto a face it is drawn on.
 *
 * Corners are in the mesh's own frame (the active Context's). These
 * functions mutate the mesh, so they run inside the caller's
 * `SnapshotCommand` closure.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { markPresence, type PresenceMark } from '../half-edge/PresenceMark';
import type { Vector3 } from '../math/linear';
import { SnapshotCommand } from '../commands/MeshCommands';
import { operandExtentOf, toleranceContext } from '../ToleranceContext';
import { LegacyDrawRejection, sketchDrawSegment, sketchDrawSegmentReport } from '../arrangement/ArrangementFaceSync';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import {
    drawSheetFromTemplate,
    polygonTouchesSharedEdge,
    sheetTemplateOf,
    type SheetOnSharedEdge,
} from '../half-edge/SheetOnSharedEdge';
import { stampTracedTopology } from '../half-edge/TracedTopologyStamp';
import type { EntityLineage } from '../lineage';
import { resolveDrawVertex } from './DrawCommit';
import { drawnVertexAt } from '../half-edge/CoincidentVertices';

/**
 * Four rectangle corners in order (p1 → p2 → p3 → p4 → p1), in the mesh's
 * own frame: the tools' base rectangle.
 * @internal
 */
export type RectangleCorners = readonly [Vector3, Vector3, Vector3, Vector3];

/**
 * ADR-110 phase 4 (first built as the decision of 2026-10-14, the
 * ADR-034 amendment): a rectangle with a side along an edge that already
 * has two faces, standing out of them (a fin), beside one in its plane (a
 * flange) or reaching into the solid, is a face of its own joined onto
 * that edge as a new use (`SheetOnSharedEdge.ts`). The drawing path makes
 * that face too, but the Rectangle tool resolves its corners first, which
 * splits the solid's edge, and drawing the sides re-threads the faces
 * they lie on. So the rectangle is drawn first on a copy of the mesh as a
 * separate sheet (`join: false`), and when that makes exactly one new
 * face, the same sheet is drawn into the mesh from its corners and then
 * joined onto the edges it stands on (`drawSheetFromTemplate`): the only
 * change to the solid is the split where a corner lands inside its edge
 * and the edge's radial ring. Returns the face, or `null` when the
 * rectangle is not one (it is then drawn as before).
 * @internal
 */
export function drawRectangleAsSheet(mesh: HalfEdgeMesh, rect: RectangleCorners): Face | null {
    if (!polygonTouchesSharedEdge(mesh, rect)) return null;
    const trial = mesh.clone();
    const corners = rect.map((p) => resolveDrawVertex(trial, p));
    // A corner a side's draw healed is found again where it was, as
    // `drawMarked` does: a side drawn from the dead vertex read its ring
    // through a half-edge of another vertex (tool soak, seed 2).
    const live = (v: Vertex) => (trial.vertices.get(v.id) === v ? v : resolveDrawVertex(trial, v.position));
    let sheet: SheetOnSharedEdge | null = null;
    try {
        for (let i = 0; i < 4; i++) {
            const a = (corners[i] = live(corners[i]));
            const b = (corners[(i + 1) % 4] = live(corners[(i + 1) % 4]));
            if (a === b) continue;
            sheet = sketchDrawSegmentReport(trial, a, b, { join: false }).sheet ?? sheet;
        }
    } catch (e) {
        // The trial is a probe on a copy: a side the legacy cutter refuses
        // there means the rectangle is not one sheet on the edge, and it is
        // drawn as before (fuzz hunt, revolve beside a box).
        if (e instanceof LegacyDrawRejection) return null;
        throw e;
    }
    if (!sheet || !trial.faces.has(sheet.face.id) || trial.faces.size !== mesh.faces.size + 1) return null;
    // A sheet with a side on another face's edge (a rectangle drawn over a
    // smaller sheet already standing on the edge, which it wraps) is not a
    // separate sheet: its template would redraw that side as a wire, and
    // it has a face. It is drawn as before (fuzz hunt, rectangle over the
    // profile left beside a revolve's start cap).
    if (trial.getFaceHalfEdges(sheet.face).some((h) => h.twin?.face)) return null;
    return drawSheetFromTemplate(mesh, sheetTemplateOf(trial, sheet), (p) => resolveDrawVertex(mesh, p));
}

/**
 * Draw the rectangle's four edges into `mesh` and stamp `lineage` on what
 * it created (a side that re-used an existing edge keeps
 * that edge's lineage). The Rectangle tool's commit closure.
 * @internal
 */
export function drawRectangleEdges(mesh: HalfEdgeMesh, rect: RectangleCorners, lineage: EntityLineage): void {
    const preFaceIds = markPresence(mesh, 'faces');
    const preEdgeIds = markPresence(mesh, 'halfEdges');
    try {
        // The sides are straight, in the rectangle's plane: one running
        // under a curved wall does not divide it (`makeFaceEdge`).
        drawMarked(mesh, rect, lineage, preFaceIds, preEdgeIds);
    } finally {
        preFaceIds.release();
        preEdgeIds.release();
    }
}

function drawMarked(mesh: HalfEdgeMesh, rect: RectangleCorners, lineage: EntityLineage, preFaceIds: PresenceMark, preEdgeIds: PresenceMark): void {
    // Decision 2026-10-14 — a rectangle standing on a solid's edge is
    // a separate sheet, drawn without touching the solid at all.
    const sheet = drawRectangleAsSheet(mesh, rect);
    if (sheet) {
        const fresh = mesh.getFaceHalfEdges(sheet).filter((he) => !preEdgeIds.has(he.id));
        stampTracedTopology(mesh, fresh, preFaceIds, lineage);
        return;
    }
    // Resolve every corner BEFORE drawing, so a corner that lands on an
    // existing edge splits it once (and a corner shared with a prior
    // rectangle reuses its vertex).
    const corners = rect.map((p) => resolveDrawVertex(mesh, p));
    const produced: HalfEdge[] = [];
    // A corner a side's draw healed (a point re-homed onto a coincident
    // edge, `resolveCoincidentEdgeEndpoints`) is found again where it was.
    const live = (v: Vertex) => (mesh.vertices.has(v.id) ? v : resolveDrawVertex(mesh, v.position));
    for (let i = 0; i < 4; i++) {
        const a = (corners[i] = live(corners[i]));
        const b = (corners[(i + 1) % 4] = live(corners[(i + 1) % 4]));
        if (a === b) continue;
        // Same entry point the line tool uses: crossings split, an existing
        // coincident edge is reused (weld), a chord across a face splits
        // it, and closing the loop runs face detection (ADR-006 / ADR-080).
        const drawn = sketchDrawSegment(mesh, a, b);
        produced.push(...drawn);
        // (Where two shells hold a vertex at a corner, the side may have
        // been drawn from or to the other shell's: the loop goes on from
        // the vertex the side used, so it closes, and joins one shell.)
        if (i === 0) corners[0] = live(drawnVertexAt(drawn, a));
        corners[(i + 1) % 4] = live(drawnVertexAt(drawn, b));
    }
    // Stamp only topology this gesture created.
    const fresh = produced.filter((he) => !preEdgeIds.has(he.id));
    stampTracedTopology(mesh, fresh, preFaceIds, lineage);
}

/**
 * The Rectangle's undo step: one `SnapshotCommand` named `Create
 * rectangle` around {@link drawRectangleEdges}. Built here so the tool and
 * the verb cannot name or scope it differently.
 * @internal
 */
export function rectangleCommand(mesh: HalfEdgeMesh, rect: RectangleCorners, lineage: EntityLineage): SnapshotCommand {
    // The rectangle is the operand (operand-first weld in an empty Context,
    // decision 2026-11-11).
    const extent = operandExtentOf(rect);
    return new SnapshotCommand(mesh, () => toleranceContext.withOperand(extent, () => drawRectangleEdges(mesh, rect, lineage)), sentences(say('step.create-rectangle')));
}
