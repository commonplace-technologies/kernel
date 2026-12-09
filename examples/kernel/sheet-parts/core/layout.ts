/**
 * Packs parts onto sheets. Each part is first turned to its smallest
 * bounding rectangle (rotating calipers over its convex hull, the hull by
 * Andrew's monotone chain), then placed by shelf packing: tallest first,
 * left to right along a shelf, a new shelf when the row is full, a new
 * sheet when the shelves are. A part larger than the sheet either way
 * round gets a sheet of its own and is flagged.
 */
import type { V2 } from './vec';

export interface Placed {
    part: number;
    sheet: number;
    /** Maps a part's own 2D point to the sheet: rotate by `angle`, then translate by `offset`. */
    angle: number;
    offset: V2;
    width: number;
    height: number;
    oversize: boolean;
}

export interface Sheets {
    placed: Placed[];
    count: number;
    width: number;
    height: number;
}

export function convexHull(pts: V2[]): V2[] {
    const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return p;
    const cr = (o: V2, a: V2, b: V2): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower: V2[] = [], upper: V2[] = [];
    for (const q of p) { while (lower.length >= 2 && cr(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
    for (const q of [...p].reverse()) { while (upper.length >= 2 && cr(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
    return lower.slice(0, -1).concat(upper.slice(0, -1));
}

export const rotate = (p: V2, a: number): V2 => [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a)];

/** The rotation giving the smallest bounding rectangle, wider than tall. */
export function bestRotation(pts: V2[]): { angle: number; min: V2; size: V2 } {
    const hull = convexHull(pts);
    let best = { angle: 0, min: [0, 0] as V2, size: [Infinity, Infinity] as V2 };
    const tryAngle = (ang: number): void => {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const q of hull) { const r = rotate(q, ang); x0 = Math.min(x0, r[0]); y0 = Math.min(y0, r[1]); x1 = Math.max(x1, r[0]); y1 = Math.max(y1, r[1]); }
        if ((x1 - x0) * (y1 - y0) < best.size[0] * best.size[1] - 1e-12) best = { angle: ang, min: [x0, y0], size: [x1 - x0, y1 - y0] };
    };
    for (let i = 0; i < hull.length; i++) {
        const a = hull[i], b = hull[(i + 1) % hull.length];
        tryAngle(-Math.atan2(b[1] - a[1], b[0] - a[0]));
    }
    if (best.size[1] > best.size[0]) {
        const ang = best.angle + Math.PI / 2;
        best = { angle: 0, min: [0, 0], size: [Infinity, Infinity] };
        tryAngle(ang);
    }
    return best;
}

export function packSheets(parts: V2[][], sheetW: number, sheetH: number, margin: number, gap: number): Sheets {
    const boxes = parts.map((pts, part) => ({ part, ...bestRotation(pts) }));
    const order = [...boxes].sort((a, b) => b.size[1] - a.size[1]);
    const placed: Placed[] = [];
    const innerW = sheetW - 2 * margin, innerH = sheetH - 2 * margin;
    let sheet = 0, x = margin, y = margin, shelf = 0, used = false;
    const extra: typeof order = [];
    for (const b of order) {
        let { angle, min, size } = b;
        if (size[0] > innerW || size[1] > innerH) {
            const alt = { angle: angle + Math.PI / 2 };
            // Try it standing up before calling it oversize.
            const r = bestFromAngle(parts[b.part], alt.angle);
            if (r.size[0] <= innerW && r.size[1] <= innerH) { angle = alt.angle; min = r.min; size = r.size; } else { extra.push(b); continue; }
        }
        if (x + size[0] > sheetW - margin + 1e-9) { x = margin; y += shelf + gap; shelf = 0; }
        if (y + size[1] > sheetH - margin + 1e-9) { sheet++; x = margin; y = margin; shelf = 0; }
        placed.push({ part: b.part, sheet, angle, offset: [x - min[0], y - min[1]], width: size[0], height: size[1], oversize: false });
        used = true;
        x += size[0] + gap; shelf = Math.max(shelf, size[1]);
    }
    let count = used ? sheet + 1 : 0;
    for (const b of extra) {
        placed.push({ part: b.part, sheet: count, angle: b.angle, offset: [margin - b.min[0], margin - b.min[1]], width: b.size[0], height: b.size[1], oversize: true });
        count++;
    }
    return { placed, count, width: sheetW, height: sheetH };
}

function bestFromAngle(pts: V2[], ang: number): { min: V2; size: V2 } {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of pts) { const r = rotate(q, ang); x0 = Math.min(x0, r[0]); y0 = Math.min(y0, r[1]); x1 = Math.max(x1, r[0]); y1 = Math.max(y1, r[1]); }
    return { min: [x0, y0], size: [x1 - x0, y1 - y0] };
}

export const toSheet = (p: V2, pl: Placed): V2 => { const r = rotate(p, pl.angle); return [r[0] + pl.offset[0], r[1] + pl.offset[1]]; };
