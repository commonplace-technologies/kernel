import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { LoftResample } from './LoftResample';

/**
 * ADR-091 band 4 — making a Loft's resample record (`LoftResample.ts`).
 * Off first paint: only the Loft tool makes one, and the eager module
 * keeps the record, its save and its reconcile (the split
 * `RecordRevolution.ts` makes for a revolve).
 * @internal
 */
function tolerance(points: readonly Vector3[]): number {
    let extent = 0;
    for (const p of points) extent = Math.max(extent, p.distanceTo(points[0]));
    return TOLERANCES.derivedFollowRel * Math.max(1, extent);
}

/**
 * Record the points a Loft added to one of its caps. `corners` are the
 * profile's own corner positions before the loft, in loop order; `sides`
 * the loft's side faces. The cap is the face beside the sides whose loop
 * is those corners plus points on the straight edges between them (the
 * kernel moves faces between caps as it extrudes, so the face is found,
 * not passed). Each such point is recorded. Returns how many were.
 * @internal
 */
export function recordLoftResamples(mesh: HalfEdgeMesh, sides: readonly Face[], corners: readonly Vector3[]): number {
    if (corners.length < 2) return 0;
    const sideSet = new Set(sides);
    const tol = tolerance([...corners]) * 10;
    const cornerIndex = (p: Vector3) => corners.findIndex((c) => c.distanceTo(p) <= tol);
    for (const cap of mesh.faces.values()) {
        if (sideSet.has(cap)) continue;
        const hes = mesh.getFaceHalfEdges(cap, 'outer');
        if (!hes.some((h) => h.twin?.face && sideSet.has(h.twin.face))) continue;
        const loop = mesh.getFaceVertices(cap);
        const isCorner = loop.map((v) => cornerIndex(v.position) >= 0);
        if (isCorner.filter(Boolean).length !== corners.length) continue;
        const found: [string, LoftResample][] = [];
        let ok = true;
        const n = loop.length;
        const first = isCorner.indexOf(true);
        for (let s = 0; s < n && ok; s++) {
            const i = (first + s) % n;
            if (!isCorner[i]) continue;
            let j = (i + 1) % n;
            const between: Vertex[] = [];
            while (!isCorner[j]) { between.push(loop[j]); j = (j + 1) % n; }
            const a = loop[i].position;
            const b = loop[j].position;
            const ab = new Vector3().subVectors(b, a);
            const len2 = ab.lengthSq();
            for (const v of between) {
                const t = len2 > 0 ? new Vector3().subVectors(v.position, a).dot(ab) / len2 : -1;
                if (!(t > 0 && t < 1) || a.clone().lerp(b, t).distanceTo(v.position) > tol) { ok = false; break; }
                found.push([v.id, { a: loop[i].id, b: loop[j].id, t }]);
            }
        }
        if (!ok) continue;
        for (const [id, r] of found) mesh.records.loftResamples.set(id, r);
        return found.length;
    }
    return 0;
}

