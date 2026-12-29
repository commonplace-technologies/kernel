/**
 * Making a city object's surfaces kernel faces without moving a point.
 * CityJSON's surfaces are planar by the standard, but real files carry
 * surfaces that bend by centimeters (a roof measured corner by corner),
 * repeat a corner, or close a ring by stating its first corner again. A
 * kernel face is flat, so a bent surface is split into triangles on the
 * file's own corners (earcut, with every ring point kept); a repeated
 * corner is stated once. Each change is counted for the ledger.
 * @internal
 */

import type { ImportDefinition, ImportFace, Vec3 } from '@commonplace-technologies/kernel/step-support';
import { APPROXIMATION_REL, IO_LENGTH_FLOOR, hypot3, triangulateRings } from '@commonplace-technologies/kernel/step-support';

/**

 * What {@link flatFaces} changed.

 * @internal

 */
export interface FlatFaceCounts {
    /** Surfaces split into triangles because they bend. */
    bent: number;
    /** Triangles they were split into. */
    triangles: number;
    /** Corners stated twice in a row, stated once. */
    repeated: number;
    /** Surfaces with fewer than three distinct corners, left out. */
    degenerate: number;
}

/** Newell's normal of a ring (its length twice the ring's area). */
function newell(ring: readonly Vec3[]): Vec3 {
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        x += (a[1] - b[1]) * (a[2] + b[2]);
        y += (a[2] - b[2]) * (a[0] + b[0]);
        z += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return [x, y, z];
}

/**
 * The length a definition's points are judged by: the import's relative tolerance of its diagonal.
 * @internal
 */
export function definitionTolerance(def: ImportDefinition): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const f of def.faces) for (const l of [f.outer, ...(f.holes ?? [])]) for (const p of l) for (let a = 0; a < 3; a++) {
        if (p[a] < lo[a]) lo[a] = p[a];
        if (p[a] > hi[a]) hi[a] = p[a];
    }
    const diag = Number.isFinite(lo[0]) ? hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
    return Math.max(diag * APPROXIMATION_REL, IO_LENGTH_FLOOR);
}

/** A ring with each corner stated once (consecutive corners within `tol` are one). */
function once(ring: readonly Vec3[], tol: number, counts: FlatFaceCounts): Vec3[] {
    const out: Vec3[] = [];
    for (const p of ring) {
        const q = out[out.length - 1];
        if (q && hypot3(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= tol) { counts.repeated++; continue; }
        out.push(p);
    }
    while (out.length > 1) {
        const a = out[0], b = out[out.length - 1];
        if (hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > tol) break;
        out.pop();
        counts.repeated++;
    }
    return out;
}

/**
 * The definition's faces flat (see the module comment): each one returned
 * as it was, stated once, or as the triangles of a bent one. `surfaceOf[k]`
 * is the source surface each returned face came from.
 * @internal
 */
export function flatFaces(def: ImportDefinition, counts: FlatFaceCounts): { faces: ImportFace[]; surfaceOf: number[] } {
    const tol = definitionTolerance(def);
    const faces: ImportFace[] = [];
    const surfaceOf: number[] = [];
    def.faces.forEach((f, k) => {
        const outer = once(f.outer, tol, counts);
        const holes = (f.holes ?? []).map((h) => once(h, tol, counts)).filter((h) => h.length >= 3);
        if (outer.length < 3) { counts.degenerate++; return; }
        const n = newell(outer);
        const nl = hypot3(n[0], n[1], n[2]);
        if (nl === 0) { counts.degenerate++; return; }
        const u: Vec3 = [n[0] / nl, n[1] / nl, n[2] / nl];
        const c = outer[0];
        let bend = 0;
        for (const l of [outer, ...holes]) for (const p of l) bend = Math.max(bend, Math.abs((p[0] - c[0]) * u[0] + (p[1] - c[1]) * u[1] + (p[2] - c[2]) * u[2]));
        const group = f.mergeGroup !== undefined ? { mergeGroup: f.mergeGroup } : {};
        if (bend <= tol) {
            faces.push({ outer, ...(holes.length ? { holes } : {}), ...group });
            surfaceOf.push(k);
            return;
        }
        // Bent: triangles on its own corners, in the plane square to its Newell normal.
        const ax = Math.abs(u[0]) >= Math.abs(u[1]) && Math.abs(u[0]) >= Math.abs(u[2]) ? 0 : Math.abs(u[1]) >= Math.abs(u[2]) ? 1 : 2;
        const [i, j] = ax === 0 ? [1, 2] : ax === 1 ? [2, 0] : [0, 1];
        const pts = [outer, ...holes].flat();
        const flat = pts.flatMap((p) => [p[i], p[j]]);
        const holeIdx: number[] = [];
        let at = outer.length;
        for (const h of holes) { holeIdx.push(at); at += h.length; }
        const tris = triangulateRings(flat, holeIdx);
        // Earcut winds as the projection does; keep each triangle's turn with the surface's.
        const sign = u[ax] >= 0 ? 1 : -1;
        let made = 0;
        for (let t = 0; t + 2 < tris.length; t += 3) {
            const a = pts[tris[t]], b = pts[tris[t + 1]], d = pts[tris[t + 2]];
            const area = (b[i] - a[i]) * (d[j] - a[j]) - (b[j] - a[j]) * (d[i] - a[i]);
            if (area === 0) continue;
            faces.push({ outer: area * sign > 0 ? [a, b, d] : [a, d, b], ...group });
            surfaceOf.push(k);
            made++;
        }
        if (made === 0) { counts.degenerate++; return; }
        counts.bent++;
        counts.triangles += made;
    });
    return { faces, surfaceOf };
}
