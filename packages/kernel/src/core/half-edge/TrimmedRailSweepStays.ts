/**
 * ADR-026 §G slice 4 — where a `trimmed-rail` wall's own surface runs on
 * into another face across a drawn trim (a pane drawn on the wall from its
 * outline), the region the push must leave alone beyond that trim.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isSurfaceTrim } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import type { SweepRegion } from './TrimmedRailSweepPlan';

/**
 * The half-space beyond `h`, a trim of `face` along a section of its
 * surface by a plane (a `uv-line` at one `v`: on a surface of revolution,
 * a circle in a plane across the axis), when the whole face lies on one
 * side of that plane; `null` otherwise (an oblique trim, or a face on both
 * sides of it).
 * @internal
 */
export function beyondTrim(mesh: HalfEdgeMesh, face: Face, h: HalfEdge, band: number): SweepRegion | null {
    const c = h.curve;
    if (!isSurfaceTrim(c) || c.uvCurve.type !== 'uv-line' || (c.offset ?? 0) !== 0) return null;
    const pts = tessellateHalfEdge(h, deviationOf(h), mesh);
    if (pts.length < 3) return null;
    const p0 = pts[0], p1 = pts[Math.floor(pts.length / 2)], p2 = pts[pts.length - 1];
    const normal = new Vector3().crossVectors(new Vector3().subVectors(p1, p0), new Vector3().subVectors(p2, p0));
    if (normal.lengthSq() === 0) return null;
    normal.normalize();
    const off = (q: Vector3): number => normal.dot(new Vector3().subVectors(q, p0));
    if (pts.some((q) => Math.abs(off(q)) > band)) return null;
    let lo = 0, hi = 0;
    for (const e of mesh.getFaceHalfEdges(face, 'all')) {
        for (const q of tessellateHalfEdge(e, deviationOf(e), mesh)) { const d = off(q); lo = Math.min(lo, d); hi = Math.max(hi, d); }
    }
    if (lo < -band && hi > band) return null;
    // The face is on the side `hi` names; the region is the other.
    return { planes: [{ normal: hi > band ? normal.negate() : normal, point: p0.clone() }] };
}

/**
 * The column a piece `g` of the wall's own surface stands over (a pane
 * drawn on the wall), when the rest of the wall is pushed: the
 * intersection of the half-spaces each of its edges bounds (a ruling's
 * plane through the axis, a trim's section plane, a flat face's plane).
 * `null` when an edge is none of those or `g` is not on one side of each
 * (the column would not be convex).
 * @internal
 */
export function neighborColumn(
    mesh: HalfEdgeMesh, g: Face, axis: { origin: Vector3; axis: Vector3 }, band: number,
    flat: (f: Face) => { normal: Vector3; point: Vector3 } | null,
): SweepRegion | null {
    const edges = mesh.getFaceHalfEdges(g, 'all');
    const ring = edges.flatMap((e) => tessellateHalfEdge(e, deviationOf(e), mesh));
    const planes: Array<{ normal: Vector3; point: Vector3 }> = [];
    for (const e of edges) {
        const across = e.twin?.face;
        let p: { normal: Vector3; point: Vector3 } | null = null;
        if (across && flat(across)) {
            p = flat(across)!;
        } else if (e.curve.type === 'line') {
            const at = e.vertex.position;
            const n = new Vector3().crossVectors(axis.axis, new Vector3().subVectors(at, axis.origin));
            if (n.lengthSq() === 0) return null;
            p = { normal: n.normalize(), point: at.clone() };
        } else {
            p = beyondTrim(mesh, g, e, band)?.planes[0] ?? null;
            if (!p) return null;
        }
        const off = ring.map((q) => p!.normal.dot(new Vector3().subVectors(q, p!.point)));
        if (off.some((d) => d < -band) && off.some((d) => d > band)) return null;
        const into = off.some((d) => d < -band) ? p.normal.clone().negate() : p.normal.clone();
        planes.push({ normal: into, point: p.point.clone() });
    }
    return planes.length > 0 ? { planes } : null;
}

const COLUMNS = new WeakSet<SweepRegion>();

/**
 * Is `r` a pane's column ({@link staysToward}): the wall surrounds a piece
 * of its own surface, so it has no angular ends of its own.
 * @internal
 */
export function isPaneColumn(r: SweepRegion): boolean {
    return COLUMNS.has(r);
}

/**
 * What the push leaves alone toward `g`, another face of the wall's own
 * surface across rulings and drawn trims: past each ruling the wedges
 * `wedges` gives, past each trim its plane; or, where the wall lies on
 * both sides of a trim's plane (it surrounds a pane), the pane's column.
 * `null` when neither can be read.
 * @internal
 */
export function staysToward(
    mesh: HalfEdgeMesh, face: Face, g: Face, axis: { origin: Vector3; axis: Vector3 }, band: number,
    flat: (f: Face) => { normal: Vector3; point: Vector3 } | null, wedges: (h: HalfEdge) => SweepRegion[],
): SweepRegion[] | null {
    const out: SweepRegion[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'all')) {
        if (h.twin?.face !== g) continue;
        if (h.curve.type === 'line') { out.push(...wedges(h)); continue; }
        const r = beyondTrim(mesh, face, h, band);
        if (!r) {
            const column = neighborColumn(mesh, g, axis, band, flat);
            if (column) COLUMNS.add(column);
            return column ? [column] : null;
        }
        out.push(r);
    }
    return out;
}
