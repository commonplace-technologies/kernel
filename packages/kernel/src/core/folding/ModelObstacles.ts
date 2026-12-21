/**
 * The rest of the model a folding sheet can
 * reach, as triangles for `PanelContact`.
 *
 * Rigid panels keep every distance within a panel, so wherever the fold
 * goes, a vertex of the sheet stays within its distance from the ground
 * panel measured across panels (the shortest chain of straight hops, each
 * inside one panel). The sheet never leaves the ground panel's box grown
 * by the longest such distance (and by how far a curved side bulges past
 * its panel's corners): its **reach**. Only faces near the reach
 * are read, once, when the fold is planned.
 *
 * Read through `kernelQuery()` only (the kernel-query boundary). A face's box is
 * read from its corners; a curved face can bulge past them, so its box is
 * grown by its own size before the test, and its triangles (the
 * viewport's, `KernelQuery.faceTriangles`) are what count.
 *
 * @module
 */
import type { KernelQuery } from '../half-edge/KernelQuery';
import type { FoldSheet } from './FoldSheet';
import type { ContactObstacles } from './PanelContact';
import { hypot3 } from '../math/hypot';

/**
 * The longest distance across panels from the ground panel `ground` to a
 * vertex of `sheet` (Dijkstra on hops inside each panel).
 * @internal
 */
function sheetReach(sheet: FoldSheet, ground: number): number {
    const p = sheet.positions;
    const n = sheet.vertexIds.length;
    const dist = new Float64Array(n).fill(Infinity);
    const done = new Uint8Array(n);
    const panelsOf: number[][] = Array.from({ length: n }, () => []);
    sheet.panelVertices.forEach((loop, k) => { for (const v of loop) panelsOf[v].push(k); });
    for (const v of sheet.panelVertices[ground]) dist[v] = 0;
    const d = (a: number, b: number) => hypot3(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
    let far = 0;
    for (;;) {
        let v = -1;
        for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (v < 0 || dist[i] < dist[v])) v = i;
        if (v < 0) break;
        done[v] = 1;
        far = Math.max(far, dist[v]);
        for (const k of panelsOf[v]) {
            for (const w of sheet.panelVertices[k]) {
                if (done[w]) continue;
                const via = dist[v] + d(v, w);
                if (via < dist[w]) dist[w] = via;
            }
        }
    }
    // A curved side bulges past its panel's corners:
    // add the farthest any filled panel's point lies from its corners.
    let bulge = 0;
    sheet.panelFill?.forEach((fill, k) => {
        if (!fill) return;
        for (let i = 0; i < fill.length; i += 3) {
            let near = Infinity;
            for (const v of sheet.panelVertices[k]) near = Math.min(near, hypot3(fill[i] - p[v * 3], fill[i + 1] - p[v * 3 + 1], fill[i + 2] - p[v * 3 + 2]));
            bulge = Math.max(bulge, near);
        }
    });
    return far + bulge;
}

/**
 * The faces of the model `q` reads, other than `sheetFaces`, that a sheet
 * folding about `ground` can reach, as triangles.
 * @internal
 */
export function readModelObstacles(q: KernelQuery, sheet: FoldSheet, ground: number, sheetFaces: readonly string[]): ContactObstacles {
    const reach = sheetReach(sheet, ground);
    const p = sheet.positions;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of sheet.panelVertices[ground]) {
        for (let a = 0; a < 3; a++) {
            lo[a] = Math.min(lo[a], p[v * 3 + a] - reach);
            hi[a] = Math.max(hi[a], p[v * 3 + a] + reach);
        }
    }
    const skip = new Set(sheetFaces);
    const meets = (min: readonly number[], max: readonly number[]) =>
        min[0] <= hi[0] && max[0] >= lo[0] && min[1] <= hi[1] && max[1] >= lo[1] && min[2] <= hi[2] && max[2] >= lo[2];
    const triangles: Float64Array[] = [];
    const faceIds: string[] = [];
    for (const id of q.faceIds()) {
        if (skip.has(id)) continue;
        const face = q.face(id);
        if (!face) continue;
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (const loop of [face.outline, ...face.holes]) {
            for (const v of loop) {
                const x = q.position(v);
                if (!x) continue;
                for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], x[a]); max[a] = Math.max(max[a], x[a]); }
            }
        }
        // A curved side bulges past its corners (a disc has one corner):
        // its drawn points bound it.
        for (const e of face.edgeIds) {
            if (q.edge(e)?.curve === 'line') continue;
            for (const x of q.edgePolyline(e) ?? []) {
                for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], x[a]); max[a] = Math.max(max[a], x[a]); }
            }
        }
        if (!(min[0] <= max[0])) continue;
        if (!face.flat) {
            const grow = hypot3(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
            for (let a = 0; a < 3; a++) { min[a] -= grow; max[a] += grow; }
        }
        if (!meets(min, max)) continue;
        const tris = q.faceTriangles(id);
        if (!tris) continue;
        // Keep the triangles in reach.
        const kept: number[] = [];
        for (let i = 0; i + 9 <= tris.length; i += 9) {
            const tmin = [0, 1, 2].map((a) => Math.min(tris[i + a], tris[i + 3 + a], tris[i + 6 + a]));
            const tmax = [0, 1, 2].map((a) => Math.max(tris[i + a], tris[i + 3 + a], tris[i + 6 + a]));
            if (meets(tmin, tmax)) for (let k = 0; k < 9; k++) kept.push(tris[i + k]);
        }
        if (kept.length) {
            triangles.push(Float64Array.from(kept));
            faceIds.push(id);
        }
    }
    return { triangles, faceIds };
}
