/**
 * A ring of a trimmed patch with a pole, opened along its collapsed side
 * (split out of `TrimmedPatch.ts`).
 * @module
 */
import type { Vector3 } from '../math/linear';
import type { UvPoint } from '../math/RuledStripTrim';
import type { GridSurfaceValue } from '../math/GridSurface';
import { openCollapsedSide } from './TrimmedRail';
import { gridPoles } from './TrimmedPatchProjection';

/**
 * {@link openCollapsedSide} for a ring of on-surface points of a patch
 * with a pole, the opened side split at the `u` cell lines it crosses
 * (each split point is the pole too), so the cell tracer meets the ring
 * at every line.
 * @internal
 */
export function openGridPole(g: GridSurfaceValue, ring: UvPoint[], pts: readonly Vector3[], uGrid: readonly number[]): { ring: UvPoint[]; src: number[] } {
    let cur = { ring, src: ring.map((_, i) => i) };
    for (const pole of gridPoles(g)) {
        const opened = openCollapsedSide(cur.ring, pole.v, (i) => pole.at(pts[cur.src[i]]));
        const out: UvPoint[] = [], src: number[] = [];
        opened.ring.forEach((p, k) => {
            const at = cur.src[opened.src[k]];
            out.push(p); src.push(at);
            const q = opened.ring[(k + 1) % opened.ring.length];
            const next = cur.src[opened.src[(k + 1) % opened.ring.length]];
            if (p[1] !== pole.v || q[1] !== pole.v || !pole.at(pts[at]) || !pole.at(pts[next])) return;
            const lines = uGrid.filter((u) => u > Math.min(p[0], q[0]) && u < Math.max(p[0], q[0]));
            if (q[0] < p[0]) lines.reverse();
            for (const u of lines) { out.push([u, pole.v]); src.push(at); }
        });
        cur = { ring: out, src };
    }
    return cur;
}

