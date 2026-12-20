/**
 * ADR-112 P0 (D6) — paper, pages and auto layout for a paper model.
 *
 * Output is in physical units: model meters (ADR-102 Q7) times the
 * sheet's scale, in millimeters on the paper. Each part (an island of the
 * pattern with its flaps) is turned to the angle whose bounding rectangle
 * is smallest (rotating calipers on its hull), then packed onto pages
 * (MaxRects, best short-side fit, either way round), a gap apart, inside
 * the margins: no part crosses a page boundary. A part too big for a page
 * either way round goes on its own run of pages, tiled with an overlap
 * the builder trims and tapes.
 *
 * Page coordinates are millimeters from the page's bottom-left corner,
 * `y` up (the pattern's convention); writers flip for SVG. Parts are
 * packed from the top-left corner, and tiles run from the top-left too.
 * @internal
 */
import { PAPER_LAYOUT_SLACK } from '../math/tolerances/folding';
import type { Point2 } from './Unfolding';
import type { Writable } from '../math/Writable';
import { radiansOperand, toDegrees, withDeprecatedNames, withEarlierValues } from '../deprecatedNames';

/**
 * A named paper size.
 * @internal
 */
export type PaperName = 'A0' | 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6' | 'Letter' | 'Legal' | 'Tabloid';

/**
 * Paper sizes in millimeters, portrait (width ≤ height).
 * @internal
 */
export const PAPER_SIZES: Readonly<Record<PaperName, { width: number; height: number }>> = {
    A0: { width: 841, height: 1189 },
    A1: { width: 594, height: 841 },
    A2: { width: 420, height: 594 },
    A3: { width: 297, height: 420 },
    A4: { width: 210, height: 297 },
    A5: { width: 148, height: 210 },
    A6: { width: 105, height: 148 },
    Letter: { width: 215.9, height: 279.4 },
    Legal: { width: 215.9, height: 355.6 },
    Tabloid: { width: 279.4, height: 431.8 },
};

/**
 * The paper a pattern is laid out on.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperSpec {
    /** A named size, or a custom one in millimeters. */
    readonly size: PaperName | {
        /** The paper's width, in millimeters. */
        readonly width: number;
        /** The paper's height, in millimeters. */
        readonly height: number;
    };
    /** Which way the paper is turned. Default: portrait for a named size, as given for a custom one. */
    readonly orientation?: 'portrait' | 'landscape';
    /** Unprinted border, millimeters. Default 10. */
    readonly margin?: number;
    /** Space between parts, millimeters. Default 4. */
    readonly gap?: number;
    /** Overlap between the tiles of an oversized part, millimeters. Default 10. */
    readonly tileOverlap?: number;
}

/**
 * The old name of {@link Point2} here.
 * @internal
 */
export type PagePoint = Point2;

/**
 * How a part lands on a page: turn by `rotation` (radians, about the
 * pattern's origin) after scaling to millimeters, then move by `offset`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PartPlacement {
    /** Index of the part (island) in the input. */
    readonly part: number;
    /** The page the part is on, from 0. */
    readonly page: number;
    /** The part's turn, in degrees, about the pattern's origin. */
    readonly rotationDegrees: number;
    /** The earlier name of `rotationDegrees`, in radians, kept until 0.2.0. @deprecated Use `rotationDegrees`. */
    readonly rotation: number;
    /** The move after the turn, in millimeters. */
    readonly offset: Point2;
    /** Millimeters per pattern unit. */
    readonly mmPerUnit: number;
}

/**
 * A part's place on the paper chosen by hand (the build sheet's record):
 * its page, and the {@link PartPlacement} offset and rotation.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FixedPlacement = {
    /** The page the part is on, from 0. */
    readonly page: number;
    /** The offset's `x`, in millimeters. */
    readonly x: number;
    /** The offset's `y`, in millimeters. */
    readonly y: number;
} & (
    | {
        /** The part's turn, in degrees. */
        readonly rotationDegrees: number;
    }
    | {
        /** The earlier name of `rotationDegrees`, in radians, read until 0.2.0. @deprecated Use `rotationDegrees`. */
        readonly rotation: number;
    }
);

/** A part's place, its turn in degrees and, until 0.2.0, in radians under `rotation`. */
function placed(p: Omit<PartPlacement, 'rotation' | 'rotationDegrees'>, rotation: number): PartPlacement {
    return withEarlierValues({ ...p, rotationDegrees: toDegrees(rotation) }, { rotation });
}

/**
 * A tile of an oversized part: the window of the part's own frame this
 * page shows.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PageTile {
    /** The part tiled, by index. */
    readonly part: number;
    /** The tile's column, from 0 at the left. */
    readonly column: number;
    /** The tile's row, from 0 at the top. */
    readonly row: number;
    /** How many columns of tiles the part takes. */
    readonly columnCount: number;
    /** How many rows of tiles. */
    readonly rowCount: number;
    /** The earlier name of `column`, kept until 0.2.0. @deprecated Use `column`. */
    readonly col: number;
    /** The earlier name of `columnCount`, kept until 0.2.0. @deprecated Use `columnCount`. */
    readonly cols: number;
    /** The earlier name of `rowCount`, kept until 0.2.0. @deprecated Use `rowCount`. */
    readonly rows: number;
}

const TILE_NAMES = { col: 'column', cols: 'columnCount', rows: 'rowCount' } as const;

/**
 * One page of the layout.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperPage {
    /** The page's number, from 0. */
    readonly index: number;
    /** The paper's width, in millimeters. */
    readonly width: number;
    /** The paper's height, in millimeters. */
    readonly height: number;
    /** The parts on this page. A tile page has one, offset to show its window. */
    readonly parts: readonly PartPlacement[];
    /** On a tile page, the window of the part it shows. */
    readonly tile?: PageTile;
}

/**
 * The layout: its pages, and the parts that had to be tiled.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperLayout {
    /** The pages, in order. */
    readonly pages: readonly PaperPage[];
    /** Parts (by index) too big for a page, tiled over several. */
    readonly tiled: readonly number[];
}

/**
 * A part's outline points in pattern units: everything that must be on
 * the paper (piece boundaries and flaps).
 * @internal
 */
export type PartOutline = readonly (readonly [number, number])[];

/**

 * The paper's size in millimeters, turned as asked.

 * @internal

 */
export function paperSize(spec: PaperSpec): { width: number; height: number } {
    const s = typeof spec.size === 'string'
        ? (Object.hasOwn(PAPER_SIZES, spec.size) ? PAPER_SIZES[spec.size] : undefined)
        : spec.size;
    if (!s || !(s.width > 0 && s.height > 0 && Number.isFinite(s.width) && Number.isFinite(s.height))) {
        throw new RangeError(`paper size ${JSON.stringify(spec.size)} is not a named size or a finite positive width and height`);
    }
    const short = Math.min(s.width, s.height), long = Math.max(s.width, s.height);
    if (typeof spec.size !== 'string' && spec.orientation === undefined) return { width: s.width, height: s.height };
    return spec.orientation === 'landscape' ? { width: long, height: short } : { width: short, height: long };
}

const DEFAULT_MARGIN = 10;

/**
 * The most pages one layout makes: a scale or a placement that asks for
 * more is an error in the options, not a model to print.
 * @internal
 */
export const MAX_PAPER_PAGES = 1000;
const DEFAULT_GAP = 4;
const DEFAULT_TILE_OVERLAP = 10;

/**

 * Map a pattern point onto the page under `p`.

 * @internal

 */
export function toPage(p: readonly [number, number], at: PartPlacement): Point2 {
    const x = p[0] * at.mmPerUnit, y = p[1] * at.mmPerUnit;
    const c = Math.cos(at.rotation), s = Math.sin(at.rotation);
    return [x * c - y * s + at.offset[0], x * s + y * c + at.offset[1]];
}

/**
 * The convex hull of points (Andrew's monotone chain), counter-clockwise.
 * @internal
 */
export function convexHull(points: readonly (readonly [number, number])[]): [number, number][] {
    const p = points.map(([x, y]) => [x, y] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return p;
    const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower: [number, number][] = [];
    for (const q of p) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
        lower.push(q);
    }
    const upper: [number, number][] = [];
    for (let i = p.length - 1; i >= 0; i--) {
        const q = p[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
        upper.push(q);
    }
    upper.pop(); lower.pop();
    return lower.concat(upper);
}

/**
 * The rotation (radians) that turns `points` to the smallest-area
 * bounding rectangle, with its long side along `x`, and that rectangle's
 * width and height.
 * @internal
 */
export function minAreaRotation(points: readonly (readonly [number, number])[]): { rotation: number; width: number; height: number } {
    const hull = convexHull(points);
    let best = { rotation: 0, width: 0, height: 0, area: Infinity };
    const consider = (rotation: number) => {
        const b = boxOf(hull, rotation);
        const w = b.maxX - b.minX, h = b.maxY - b.minY;
        const area = w * h;
        // Prefer smaller area, then the turn nearest to none (stable output).
        if (area < best.area * (1 - AREA_TIE_REL) || (area <= best.area * (1 + AREA_TIE_REL) && Math.abs(rotation) < Math.abs(best.rotation))) {
            best = { rotation, width: w, height: h, area };
        }
    };
    consider(0);
    for (let i = 0; i < hull.length; i++) {
        const a = hull[i], b = hull[(i + 1) % hull.length];
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        // Turn this edge onto the x axis, normalized to (-π/2, π/2].
        let r = -angle;
        while (r <= -Math.PI / 2) r += Math.PI;
        while (r > Math.PI / 2) r -= Math.PI;
        consider(r);
    }
    if (best.height > best.width) {
        const r = best.rotation > 0 ? best.rotation - Math.PI / 2 : best.rotation + Math.PI / 2;
        best = { rotation: r, width: best.height, height: best.width, area: best.area };
    }
    return { rotation: best.rotation, width: best.width, height: best.height };
}

/** Two areas within this fraction are a tie. */
const AREA_TIE_REL = PAPER_LAYOUT_SLACK;

function boxOf(points: readonly (readonly [number, number])[], rotation: number) {
    const c = Math.cos(rotation), s = Math.sin(rotation);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of points) {
        const u = x * c - y * s, v = x * s + y * c;
        if (u < minX) minX = u; if (u > maxX) maxX = u;
        if (v < minY) minY = v; if (v > maxY) maxY = v;
    }
    return { minX, minY, maxX, maxY };
}

interface Rect { x: number; y: number; w: number; h: number }

/** One page's free space, MaxRects. */
class FreeSpace {
    free: Rect[];
    constructor(w: number, h: number) { this.free = [{ x: 0, y: 0, w, h }]; }

    /** Best short-side fit for `w × h`, or null. */
    find(w: number, h: number): { x: number; y: number; score: number } | null {
        let best: { x: number; y: number; score: number } | null = null;
        for (const r of this.free) {
            if (w > r.w + FIT_SLACK || h > r.h + FIT_SLACK) continue;
            const score = Math.min(r.w - w, r.h - h);
            if (!best || score < best.score) best = { x: r.x, y: r.y, score };
        }
        return best;
    }

    take(u: Rect): void {
        const next: Rect[] = [];
        for (const r of this.free) {
            if (u.x >= r.x + r.w || u.x + u.w <= r.x || u.y >= r.y + r.h || u.y + u.h <= r.y) { next.push(r); continue; }
            if (u.x > r.x) next.push({ x: r.x, y: r.y, w: u.x - r.x, h: r.h });
            if (u.x + u.w < r.x + r.w) next.push({ x: u.x + u.w, y: r.y, w: r.x + r.w - u.x - u.w, h: r.h });
            if (u.y > r.y) next.push({ x: r.x, y: r.y, w: r.w, h: u.y - r.y });
            if (u.y + u.h < r.y + r.h) next.push({ x: r.x, y: u.y + u.h, w: r.w, h: r.y + r.h - u.y - u.h });
        }
        // Drop rectangles inside others.
        this.free = next.filter((a, i) => !next.some((b, j) => j !== i
            && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h
            && (j < i || a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h)));
    }
}

/** Millimeters a part may overrun a free rectangle by (rounding). */
const FIT_SLACK = PAPER_LAYOUT_SLACK;

/**
 * Lay `parts` (outlines in pattern units) out on pages of `spec`, at
 * `mmPerUnit` millimeters per pattern unit.
 * @internal
 */
export function layoutPages(
    parts: readonly PartOutline[],
    mmPerUnit: number,
    spec: PaperSpec,
    fixed: ReadonlyMap<number, FixedPlacement> = new Map(),
): PaperLayout {
    const paper = paperSize(spec);
    const margin = spec.margin ?? DEFAULT_MARGIN;
    const gap = spec.gap ?? DEFAULT_GAP;
    const overlap = spec.tileOverlap ?? DEFAULT_TILE_OVERLAP;
    const areaW = paper.width - 2 * margin;
    const areaH = paper.height - 2 * margin;
    for (const [name, v] of [['margin', margin], ['gap', gap], ['tileOverlap', overlap]] as const) {
        if (!(v >= 0 && Number.isFinite(v))) throw new RangeError(`paper ${name} ${v} is not a finite millimeter count of 0 or more`);
    }
    if (!(areaW - overlap > 0 && areaH - overlap > 0)) {
        throw new RangeError(`the paper's printable area (${areaW} × ${areaH} mm) leaves nothing past the tile overlap (${overlap} mm)`);
    }
    if (!(mmPerUnit > 0 && Number.isFinite(mmPerUnit))) throw new RangeError(`scale ${mmPerUnit / MM_PER_METER} is not finite and positive`);
    for (const at of fixed.values()) {
        if (!(Number.isSafeInteger(at.page) && at.page >= 0 && at.page < MAX_PAPER_PAGES)) {
            throw new RangeError(`a placement's page ${at.page} is not a page number below ${MAX_PAPER_PAGES}`);
        }
    }

    const sized = parts.map((outline, part) => {
        const mm = outline.map(([x, y]) => [x * mmPerUnit, y * mmPerUnit] as [number, number]);
        const { rotation } = minAreaRotation(mm);
        const b = boxOf(mm, rotation);
        return { part, mm, rotation, w: b.maxX - b.minX, h: b.maxY - b.minY };
    });

    const pages: Writable<PaperPage>[] = [];
    const spaces: FreeSpace[] = [];
    const tiled: number[] = [];
    // Largest first (by its longer side, then area).
    const newPage = () => {
        if (pages.length >= MAX_PAPER_PAGES) throw new RangeError(`the layout needs more than ${MAX_PAPER_PAGES} pages`);
        spaces.push(new FreeSpace(areaW, areaH));
        pages.push({ index: pages.length, width: paper.width, height: paper.height, parts: [] });
    };
    // Parts placed by hand first, where they were put; the rest pack round them.
    for (const [part, at] of fixed) {
        const s = sized[part];
        if (!s) continue;
        while (pages.length <= at.page) newPage();
        const turn = radiansOperand(at, 'rotationDegrees', 'rotation')!;
        const b = boxOf(s.mm, turn);
        const x = at.x + b.minX - margin, y = paper.height - margin - (at.y + b.maxY);
        spaces[at.page].take({ x, y, w: b.maxX - b.minX + gap, h: b.maxY - b.minY + gap });
        pages[at.page].parts.push(placed({ part, page: at.page, offset: [at.x, at.y], mmPerUnit }, turn));
    }
    const order = [...sized].filter((s) => !fixed.has(s.part)).sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h);
    const tileParts: typeof sized = [];
    for (const s of order) {
        const fits = (w: number, h: number) => w <= areaW + FIT_SLACK && h <= areaH + FIT_SLACK;
        if (!fits(s.w, s.h) && !fits(s.h, s.w)) { tileParts.push(s); continue; }
        // Each rectangle is the part plus the gap on its far sides; the
        // last gap may run into the margin, never off the paper.
        const tries: { quarter: boolean; w: number; h: number }[] = [
            { quarter: false, w: s.w, h: s.h },
            { quarter: true, w: s.h, h: s.w },
        ].filter((t) => fits(t.w, t.h));
        let best: { page: number; x: number; y: number; score: number; quarter: boolean; w: number; h: number } | null = null;
        for (let p = 0; p < spaces.length; p++) {
            for (const t of tries) {
                const at = spaces[p].find(Math.min(t.w + gap, areaW), Math.min(t.h + gap, areaH));
                if (at && (!best || at.score < best.score)) best = { page: p, ...at, ...t };
            }
            if (best) break; // fill pages in order
        }
        if (!best) {
            newPage();
            const t = tries[0];
            best = { page: pages.length - 1, x: 0, y: 0, score: 0, ...t };
        }
        spaces[best.page].take({ x: best.x, y: best.y, w: Math.min(best.w + gap, areaW), h: Math.min(best.h + gap, areaH) });
        const rotation = s.rotation + (best.quarter ? Math.PI / 2 : 0);
        const b = boxOf(s.mm, rotation);
        pages[best.page].parts.push(placed({
            part: s.part,
            page: best.page,
            // Packed from the top of the page down.
            offset: [margin + best.x - b.minX, paper.height - margin - best.y - b.maxY],
            mmPerUnit,
        }, rotation));
    }

    // Oversized parts: each on its own run of tile pages.
    for (const s of tileParts) {
        tiled.push(s.part);
        // Landscape-long parts on the paper's long side.
        const quarter = (s.w > s.h) !== (areaW > areaH);
        const rotation = s.rotation + (quarter ? Math.PI / 2 : 0);
        const w = quarter ? s.h : s.w, h = quarter ? s.w : s.h;
        const b = boxOf(s.mm, rotation);
        const stepW = areaW - overlap, stepH = areaH - overlap;
        const cols = Math.max(1, Math.ceil((w - overlap) / stepW));
        const rows = Math.max(1, Math.ceil((h - overlap) / stepH));
        if (!(cols * rows <= MAX_PAPER_PAGES - pages.length)) throw new RangeError(`the layout needs more than ${MAX_PAPER_PAGES} pages`);
        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
                const index = pages.length;
                pages.push({
                    index,
                    width: paper.width,
                    height: paper.height,
                    parts: [placed({
                        part: s.part,
                        page: index,
                        offset: [margin - b.minX - col * stepW, paper.height - margin - b.maxY + row * stepH],
                        mmPerUnit,
                    }, rotation)],
                    tile: withDeprecatedNames({ part: s.part, column: col, row, columnCount: cols, rowCount: rows } as PageTile, TILE_NAMES),
                });
            }
        }
    }
    return { pages, tiled };
}

/**
 * Standard scales, largest first, as model-to-paper ratios.
 * @internal
 */
export const STANDARD_SCALES: readonly number[] = [1, 1 / 2, 1 / 5, 1 / 10, 1 / 20, 1 / 25, 1 / 50, 1 / 100, 1 / 200, 1 / 500, 1 / 1000];

/**
 * The largest standard scale at which every part fits a page either way
 * round (the smallest scale when none does). Pattern units are meters.
 * @internal
 */
export function fitScale(parts: readonly PartOutline[], spec: PaperSpec): number {
    const paper = paperSize(spec);
    const margin = spec.margin ?? DEFAULT_MARGIN;
    const areaW = paper.width - 2 * margin, areaH = paper.height - 2 * margin;
    const dims = parts.map((o) => minAreaRotation(o));
    for (const scale of STANDARD_SCALES) {
        const k = scale * MM_PER_METER;
        if (dims.every(({ width, height }) => (width * k <= areaW && height * k <= areaH) || (height * k <= areaW && width * k <= areaH))) {
            return scale;
        }
    }
    return STANDARD_SCALES[STANDARD_SCALES.length - 1];
}

/**

 * Millimeters in a meter.

 * @internal

 */
export const MM_PER_METER = 1000;
