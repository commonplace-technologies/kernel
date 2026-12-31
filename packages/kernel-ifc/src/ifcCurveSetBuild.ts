/**
 * Curve sets built (`IfcGeometricSet`, `IfcGeometricCurveSet`): each curve
 * drawn as the kernel's own lines and arcs, left as detached wires (a
 * closed flat curve, such as a terrain contour, is not filled), and each
 * point plotted as a point mark. Each curve is drawn on its own, so curves
 * that cross are not joined where they cross (the file does not join
 * them), and every wire edge and point is tagged with the IFC entity it
 * came from.
 * @internal
 */
import { meshVerbContext } from '@commonplace-technologies/kernel/step-support';
import { meshUnionOfParts } from '@commonplace-technologies/kernel/step-support';
import { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { arcInRadians, drawCenterRadiusArc } from '@commonplace-technologies/kernel/step-support';
import { drawCurve as drawBezier } from '@commonplace-technologies/kernel/step-support';
import { eraseEntities } from '@commonplace-technologies/kernel/step-support';
import { drawPolyline } from '@commonplace-technologies/kernel/step-support';
import { drawPoints } from '@commonplace-technologies/kernel/step-support';
import { halves } from './ifcSweptDiskBuild';
import type { V3 } from './ifcModel';
import type { CurveSet, PathPiece3 } from './ifcSweptDisk';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * What {@link buildCurveSets} made: one mesh of wires and point marks (null
 * when nothing was drawn), the entity each wire edge (by both its half-edge
 * ids) and each point mark (by vertex id) came from, and why each curve not
 * drawn was refused.
 * @internal
 */
export interface CurveSetsBuilt {
    mesh: HalfEdgeMesh | null;
    sources: Record<string, number>;
    refused: string[];
}

/** The runs of `path` to draw in one call each: straight pieces end to end, one arc (cut in two past half a turn), or one cubic Bézier. */
function runs(path: readonly PathPiece3[]): PathPiece3[][] {
    const out: PathPiece3[][] = [];
    for (const p of path) {
        const last = out[out.length - 1];
        if (!p.arc && !p.bezier && last && !last[0].arc && !last[0].bezier) last.push(p);
        else if (p.arc && p.arc.sweep > Math.PI) pushAll(out, halves(p).map((h) => [h]));
        else out.push([p]);
    }
    return out;
}

/** One curve, in meters, as wires in a mesh of its own; or the reason it was not drawn. */
async function drawCurve(path: readonly PathPiece3[], at: (q: V3) => V3): Promise<HalfEdgeMesh | string> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    for (const run of runs(path)) {
        const b = run[0].bezier;
        const drawn = b
            ? await drawBezier(ctx, { controls: [at(run[0].from), at(b[0]), at(b[1]), at(run[0].to)] })
            : run[0].arc
            ? await drawCenterRadiusArc(ctx, arcInRadians({ center: at(run[0].arc.center), start: at(run[0].from), normal: run[0].arc.normal, sweep: run[0].arc.sweep }))
            : await drawPolyline(ctx, { points: [at(run[0].from), ...run.map((p) => at(p.to))] });
        if (!drawn.ok) return drawn.error?.code ?? 'refused';
    }
    // A closed flat curve closes a face: the curve is the file's, the face is not.
    if (mesh.faces.size) await eraseEntities(ctx, { entityIds: [...mesh.faces.keys()] });
    return mesh;
}

/**
 * Every curve and point of `sets`, in meters (`metersPerUnit` from the IR's
 * units), as wires and point marks in one mesh.
 * @internal
 */
export async function buildCurveSets(sets: readonly CurveSet[], metersPerUnit = 1): Promise<CurveSetsBuilt> {
    const k = metersPerUnit;
    const at = (q: V3): V3 => [q[0] * k, q[1] * k, q[2] * k];
    const parts: HalfEdgeMesh[] = [];
    const sources: Record<string, number> = {};
    const refused: string[] = [];
    for (const set of sets) {
        for (const w of set.wires) {
            const made = await drawCurve(w.path, at);
            if (typeof made === 'string') { refused.push(`IfcGeometricSet: a curve was not drawn (${made})`); continue; }
            for (const id of made.halfEdges.keys()) sources[id] = w.entity;
            parts.push(made);
        }
        if (set.points.length) {
            const mesh = new HalfEdgeMesh();
            const plotted = await drawPoints(meshVerbContext(mesh), { points: set.points.map((p) => at(p.at)) });
            if (!plotted.ok || !plotted.value) { refused.push(`IfcGeometricSet: its points were not plotted (${plotted.error?.code ?? 'refused'})`); continue; }
            plotted.value.vertexIds.forEach((id, i) => { sources[id] = set.points[i].entity; });
            parts.push(mesh);
        }
    }
    // Ids are kept where free, and each part's are fresh: the tags still name them.
    const mesh = parts.length ? meshUnionOfParts(parts[0], parts.slice(1)) : null;
    return { mesh, sources, refused };
}
