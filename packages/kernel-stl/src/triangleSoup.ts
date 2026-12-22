/**
 * A triangle soup as an IR definition: each non-degenerate triangle a
 * face (closed over the degenerate ones, `leftOutTriangles.ts`; repeated
 * ones read once, `repeatedTriangles`), and the edges between gently bent neighbors soft, so a
 * tessellated curve reads as one surface once the builder has welded the
 * triangles and joined the coplanar ones. The STL reader brings a piece no
 * surface fits in this way (`stlRead.ts`).
 * @internal
 */
import { Vector3 } from '@commonplace-technologies/kernel/step-support';
import { ANGULAR_RESOLUTION_SQ } from '@commonplace-technologies/kernel/step-support';
import type { ImportDefinition, Vec3 } from '@commonplace-technologies/kernel/step-support';
import { capCorner, closeOverLeftOutTriangles } from './leftOutTriangles';
import { libm } from '@commonplace-technologies/kernel/step-support';

/**
 * Edges between triangles bent by at most this much are soft (a tessellated curve).
 * @internal
 */
const MESH_SOFT_EDGE_DEGREES = 20;

/**
 * The definition `id` of the triangles `indices` (three per triangle)
 * over the points `at(i)`; null when every triangle is degenerate.
 * @internal
 */
export function triangleSoupDefinition(
    id: string,
    name: string | undefined,
    indices: ArrayLike<number>,
    at: (i: number) => Vec3,
): ImportDefinition | null {
    let faces: ImportDefinition['faces'] = [];
    // Every triangle, and which have no area: such a one has no face, but its neighbors meet across it.
    const all: ImportDefinition['faces'] = [];
    const flat = new Set<number>();
    const normals: Vector3[] = [];
    const corners: Vec3[][] = [];
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    const skip = repeatedTriangles(indices, at);
    for (let t = 0; t + 2 < indices.length; t += 3) {
        if (skip.has(t)) continue;
        const p = [at(indices[t]), at(indices[t + 1]), at(indices[t + 2])];
        a.fromArray(p[0]); b.fromArray(p[1]); c.fromArray(p[2]);
        const n = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a));
        all.push({ outer: p });
        // A degenerate triangle has no face: no area at all, or three corners in a line to rounding.
        if (n.lengthSq() === 0 || capCorner(p, 0) >= 0) { flat.add(all.length - 1); continue; }
        faces.push({ outer: p });
        normals.push(n.normalize());
        corners.push(p);
    }
    if (faces.length === 0) return null;
    // Three points in a line between two triangles: the long side takes the middle point, or the mesh opens there.
    if (flat.size) faces = closeOverLeftOutTriangles({ id, faces: all }, flat, 0).faces;
    // Soft edges: a triangle edge shared by exactly two triangles whose
    // normals differ by more than nothing and at most the threshold.
    const key = (p: Vec3) => `${p[0].toPrecision(9)},${p[1].toPrecision(9)},${p[2].toPrecision(9)}`;
    const byEdge = new Map<string, { ends: [Vec3, Vec3]; tris: number[] }>();
    corners.forEach((p, t) => {
        for (let k = 0; k < 3; k++) {
            const u = p[k], v = p[(k + 1) % 3];
            const ku = key(u), kv = key(v);
            const e = ku < kv ? `${ku}|${kv}` : `${kv}|${ku}`;
            const entry = byEdge.get(e) ?? { ends: [u, v] as [Vec3, Vec3], tris: [] };
            entry.tris.push(t);
            byEdge.set(e, entry);
        }
    });
    const cosMax = libm.cos((MESH_SOFT_EDGE_DEGREES * Math.PI) / 180);
    const softEdges: [Vec3, Vec3][] = [];
    for (const { ends, tris } of byEdge.values()) {
        if (tris.length !== 2) continue;
        const cos = normals[tris[0]].dot(normals[tris[1]]);
        if (cos >= cosMax && cos < 1 - ANGULAR_RESOLUTION_SQ) softEdges.push(ends);
    }
    return { id, ...(name ? { name } : {}), faces, ...(softEdges.length ? { softEdges } : {}) };
}

/**
 * The triangles of a soup (by their first index) that repeat another on
 * the same three corners, to be read as fewer. A soup states a triangle
 * twice in two ways, and either way, built as written, the shell lies on
 * itself (validator rule 36b: two faces of one component on one
 * boundary and one region):
 *
 * - **Facing the same way**: the same surface written again (a model
 *   exported as several stacked copies). It is read once.
 * - **Facing opposite ways**: a sheet of no thickness with both sides
 *   written. Joined to the rest of the soup (a fin left on a solid, the
 *   wall two touching solids share) it bounds no volume, and the pair
 *   cancels: the faces beside its edges meet as they would without it.
 *   Standing free (a double-sided panel, every edge of it in such pairs
 *   only), canceling would lose it, so one side is kept, an open sheet.
 *
 * So of the triangles on one set of corners, the copies facing one way
 * cancel those facing the other, and one of the rest (if any) is kept.
 * The corners are compared exactly: a soup's repeats are written from the
 * same numbers. Near repeats are the builder's weld's.
 * @internal
 */
export function repeatedTriangles(indices: ArrayLike<number>, at: (i: number) => Vec3): Set<number> {
    type Group = { net: number; all: number[]; ways: number[]; edges: string[] };
    const groups = new Map<string, Group>();
    const uses = new Map<string, number>();
    const key = (p: Vec3): string => `${p[0]},${p[1]},${p[2]}`;
    const edge = (u: string, v: string): string => (u < v ? `${u}|${v}` : `${v}|${u}`);
    for (let t = 0; t + 2 < indices.length; t += 3) {
        const k = [key(at(indices[t])), key(at(indices[t + 1])), key(at(indices[t + 2]))];
        if (k[0] === k[1] || k[1] === k[2] || k[0] === k[2]) continue;
        const edges = [edge(k[0], k[1]), edge(k[1], k[2]), edge(k[2], k[0])];
        for (const e of edges) uses.set(e, (uses.get(e) ?? 0) + 1);
        // The corners from the least, and which way round the triangle runs them.
        const lo = k[0] < k[1] ? (k[0] < k[2] ? 0 : 2) : (k[1] < k[2] ? 1 : 2);
        const r = [k[lo], k[(lo + 1) % 3], k[(lo + 2) % 3]];
        const way = r[1] < r[2] ? 1 : -1;
        const id = way > 0 ? `${r[0]}|${r[1]}|${r[2]}` : `${r[0]}|${r[2]}|${r[1]}`;
        const g = groups.get(id);
        if (g) { g.net += way; g.all.push(t); g.ways.push(way); } else groups.set(id, { net: way, all: [t], ways: [way], edges });
    }
    const skip = new Set<number>();
    // Pairs that cancel outright, joined into sheets by the edges they share.
    const cancel: Group[] = [];
    for (const g of groups.values()) {
        if (g.all.length < 2) continue;
        if (g.net === 0) { cancel.push(g); continue; }
        // Keep the first triangle that runs the way the surplus does.
        const keep = g.all[g.ways.indexOf(Math.sign(g.net))];
        for (const t of g.all) if (t !== keep) skip.add(t);
    }
    if (!cancel.length) return skip;
    const parent = cancel.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    const sheetUses = new Map<string, number>();
    const byEdge = new Map<string, number>();
    cancel.forEach((g, i) => {
        for (const e of g.edges) {
            sheetUses.set(e, (sheetUses.get(e) ?? 0) + g.all.length);
            const j = byEdge.get(e);
            if (j === undefined) byEdge.set(e, i); else parent[find(i)] = find(j);
        }
    });
    // A sheet is joined to the rest when one of its edges is used by a triangle outside it.
    const joined = new Set<number>();
    cancel.forEach((g, i) => {
        if (g.edges.some((e) => (uses.get(e) ?? 0) > (sheetUses.get(e) ?? 0))) joined.add(find(i));
    });
    cancel.forEach((g, i) => {
        const keep = joined.has(find(i)) ? -1 : g.all[0];
        for (const t of g.all) if (t !== keep) skip.add(t);
    });
    return skip;
}
