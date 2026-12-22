/**
 * How a view drawing (`ViewDrawing.ts`) looks: its pens, inks, faces and
 * line effects, as data. The four built-in styles are the Commonplace
 * House Style's document-view display styles (HOUSE_STYLE §19, and the
 * Display Style Contract v0.8 §4–§6 that carries their law), read for a
 * printed page:
 *
 * | | Technical | Sketching | CAD | Diagrammatic |
 * |---|---|---|---|---|
 * | ink | black | black | each body's own color | black |
 * | pens, mm (hair / object / frame) | 0.18 / 0.35 / 0.70 | 0.18 / 0.35 / 0.70 | a hairline | 0.18 / 0.50 / 0.70 |
 * | line ends | widened | wobbled, overshooting | plain | plain |
 * | faces | paper, evenly lit | paper, evenly lit | paper, evenly lit | their own color, unlit |
 *
 * The pens are ISO 128-23's narrow, wide and extra-wide lines in line
 * group 0.35. Visible edges and silhouettes take the object pen (as the
 * model view draws them); hidden edges and muted lines take the hair pen,
 * hidden ones dashed by ISO 128-20 type 02 (dash 12 d, gap 3 d, `d` the
 * pen). A page has no field: the work's paper is the page's white, so a
 * paper face shows only by its light, a floor of 0.88 plus a key light
 * adding the rest by Lambert's cosine law.
 *
 * A style is plain data: copy a built-in one and change what differs.
 * @internal
 */
import type { PagePoint } from './PageCurves';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * The three pen tiers, millimeters on the paper.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ViewPens {
    /** Hidden edges, muted lines. */
    readonly hair: number;
    /** Visible edges and silhouettes: the work itself. */
    readonly object: number;
    /** Reserved for frames and borders; a view draws none yet. */
    readonly frame: number;
}

/**
 * The hand-drawn wobble (House Display Style Contract §5), in paper millimeters.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ViewWobble {
    /** How far a line strays from its path: up to half this either way. */
    readonly roughness: number;
    /** Wobbles per millimeter: the jitter field's lattice is `1 / resolution` apart. */
    readonly resolution: number;
    /** How far a line runs past each open end, as a fraction of its length (0.5 to 1 times this), capped at twice `roughness`. */
    readonly overshoot: number;
    /** A line's bow, as a fraction of `roughness`, capped at 1% of its length. */
    readonly bow: number;
}

/**
 * A view drawing's style.
 * @internal
 */
export interface ViewStyle {
    /** The style's name. */
    readonly name: string;
    /** Lines' ink as `#rrggbb`. */
    readonly ink: string;
    /** `'mono'`: every line in `ink`. `'entity'`: each body's lines in its own color (`ViewBody.color`, else `entityColors` by the body's index). */
    readonly inkPolicy: 'mono' | 'entity';
    /** Body colors by index under `'entity'`, repeated past the last. */
    readonly entityColors: readonly string[];
    /** The pens, millimeters; `null`: every line a hairline (the thinnest line the output device draws). */
    readonly pen: ViewPens | null;
    /** Hand-drawn lines, or `null` for exact ones. */
    readonly wobble: ViewWobble | null;
    /** Visible edges widened toward their ends (House Display Style Contract §6): to 1.35 times the pen over six pen widths, at most 30% of the line. */
    readonly vertexEmphasis: boolean;
    /**
     * Faces: `'paper'` (`paper` lit evenly from a fixed light, whatever color the face has), `'authored'` (the
     * face's own color, unlit), or `'none'` (no fills).
     */
    readonly faces: 'paper' | 'authored' | 'none';
    /** The paper, `#rrggbb`: a paper face's color, and an authored face's when it has none. */
    readonly paper: string;
    /** Muted (ghost) lines' ink. */
    readonly muted: string;
    /** Hidden edges left out, or drawn dashed with the hair pen. */
    readonly hidden: 'omit' | 'dashed';
}

/** The House pens (ISO 128-23 line group 0.35). */
const PENS: ViewPens = Object.freeze({ hair: 0.18, object: 0.35, frame: 0.7 });
/** Diagrammatic's heavier object pen. */
const DIAGRAM_PENS: ViewPens = Object.freeze({ hair: 0.18, object: 0.5, frame: 0.7 });

/**
 * The House categorical colors, light theme (`--cat-1` … `--cat-8`, Petroff's sequence re-lit to read as lines on white).
 * @internal
 */
export const CATEGORICAL_COLORS: readonly string[] = Object.freeze([
    '#1d69a8', '#945e00', '#4c0000', '#4e0373', '#652717', '#863b09', '#92834e', '#1b90a5',
]);

const BASE = {
    ink: '#000000',
    inkPolicy: 'mono' as const,
    entityColors: CATEGORICAL_COLORS,
    paper: '#ffffff',
    // House `--gray-50`.
    muted: '#6f6f6f',
    hidden: 'omit' as const,
};

/**
 * The built-in styles, by name.
 * @internal
 */
export const VIEW_STYLES = Object.freeze({
    technical: Object.freeze<ViewStyle>({ ...BASE, name: 'Technical', pen: PENS, wobble: null, vertexEmphasis: true, faces: 'paper' }),
    sketching: Object.freeze<ViewStyle>({
        ...BASE, name: 'Sketching', pen: PENS, vertexEmphasis: false, faces: 'paper',
        wobble: Object.freeze({ roughness: 0.15, resolution: 0.6, overshoot: 0.08, bow: 0.5 }),
    }),
    cad: Object.freeze<ViewStyle>({ ...BASE, name: 'CAD', inkPolicy: 'entity', pen: null, wobble: null, vertexEmphasis: false, faces: 'paper' }),
    diagrammatic: Object.freeze<ViewStyle>({ ...BASE, name: 'Diagrammatic', pen: DIAGRAM_PENS, wobble: null, vertexEmphasis: false, faces: 'authored' }),
});

/**
 * A built-in style's name.
 * @internal
 */
export type ViewStyleName = keyof typeof VIEW_STYLES;

/**
 * A paper face's light: this floor everywhere, plus the rest by how square it is to the key light.
 * @internal
 */
export const PAPER_FACE_FLOOR = 0.88;

/**
 * One CSS pixel (1/96 inch), millimeters: a hairline's width on screen.
 * @internal
 */
export const HAIRLINE_MM = 25.4 / 96;

/** ISO 128-20 type 02 (dashed): dash 12 d, gap 3 d, `d` the pen. */
const DASH_PEN_WIDTHS = 12;
const GAP_PEN_WIDTHS = 3;

/**
 * A dashed line's pattern for a pen `d` millimeters wide drawn with round
 * caps (each dash grows by `d`): `[12 d − d, 3 d + d]`, so the ink reads 12 d
 * on and 3 d off. A hairline's dashes are measured on one CSS pixel
 * (1/96 inch), the hairline's width on screen.
 * @internal
 */
export function dashedPattern(d: number): number[] {
    const w = d > 0 ? d : HAIRLINE_MM;
    return [(DASH_PEN_WIDTHS - 1) * w, (GAP_PEN_WIDTHS + 1) * w];
}

// ── Line-end widening (House Display Style Contract §6) ──────────────────────

const EMPHASIS_MAX = 1.35;
const EMPHASIS_RAMP_PENS = 6;
const EMPHASIS_MAX_FRACTION = 0.3;
const EMPHASIS_SAMPLES = 8;
const CAP_SAMPLES = 8;

/**
 * The ink a line adds at one widened end: a closed outline around the
 * first stretch of `points` (from `points[0]`), as wide as the pen where
 * the ramp starts and 1.35 times it at the end (a smoothstep between),
 * rounded at the end. Drawn solid over the line.
 * @internal
 */
export function endFlare(points: readonly PagePoint[], pen: number): PagePoint[] | null {
    if (points.length < 2 || !(pen > 0)) return null;
    const cum = [0];
    for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + hypot2(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    const length = cum[cum.length - 1];
    const ramp = Math.min(EMPHASIS_RAMP_PENS * pen, EMPHASIS_MAX_FRACTION * length);
    if (!(ramp > 0)) return null;
    const at = (s: number): { p: PagePoint; t: PagePoint } => {
        let i = 0;
        while (i < points.length - 2 && s > cum[i + 1]) i++;
        const a = points[i], b = points[i + 1];
        const len = cum[i + 1] - cum[i] || 1;
        const u = Math.max(0, Math.min(1, (s - cum[i]) / len));
        return { p: [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1])], t: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] };
    };
    const half = (s: number) => {
        const t = s / ramp;
        return (pen / 2) * (EMPHASIS_MAX - (EMPHASIS_MAX - 1) * t * t * (3 - 2 * t));
    };
    const left: PagePoint[] = [], right: PagePoint[] = [];
    for (let k = 0; k <= EMPHASIS_SAMPLES; k++) {
        const s = (ramp * k) / EMPHASIS_SAMPLES;
        const { p, t } = at(s);
        const h = half(s);
        left.push([p[0] - t[1] * h, p[1] + t[0] * h]);
        right.push([p[0] + t[1] * h, p[1] - t[0] * h]);
    }
    // The round end: from the right side around the back to the left.
    const { p: p0, t: t0 } = at(0);
    const h0 = half(0);
    const base = libm.atan2(-t0[0], t0[1]);
    const cap: PagePoint[] = [];
    for (let k = 1; k < CAP_SAMPLES; k++) {
        const a = base + (Math.PI * k) / CAP_SAMPLES;
        cap.push([p0[0] + h0 * libm.cos(a), p0[1] + h0 * libm.sin(a)]);
    }
    return [...left.reverse(), ...cap.reverse(), ...right];
}

// ── The wobble (House Display Style Contract §5), on the page ────────────────

/** Points per lattice cell a stroke is cut into before the field moves it. */
const SAMPLES_PER_CELL = 6;
/** A line's bow never exceeds this fraction of its length. */
const BOW_PER_LENGTH = 0.01;
/** A line's overshoot never exceeds this multiple of `roughness`. */
const OVERSHOOT_PER_ROUGHNESS = 2;

/** Mulberry32: a small seeded pseudo-random generator, the same numbers for the same seed. */
function mulberry32(seed: number): () => number {
    let a = seed | 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** One lattice point's value in −0.5..0.5 for one channel: a spatial hash. */
function latticeValue(ix: number, iy: number, channel: number): number {
    let h = Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(channel + 1, 49979693);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296 - 0.5;
}

/** Quintic fade: the field's first and second derivatives are continuous. */
function fade(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10);
}

/** The wobble field at a page point: value noise, one channel per axis, up to `±roughness / 2`. A pure function of position. */
function displacement(x: number, y: number, w: ViewWobble): PagePoint {
    const k = w.resolution > 0 ? w.resolution : 1;
    const gx = x * k, gy = y * k;
    const ix = Math.floor(gx), iy = Math.floor(gy);
    const u = fade(gx - ix), v = fade(gy - iy);
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    const d = [0, 1].map((c) => lerp(
        lerp(latticeValue(ix, iy, c), latticeValue(ix + 1, iy, c), u),
        lerp(latticeValue(ix, iy + 1, c), latticeValue(ix + 1, iy + 1, c), u), v) * w.roughness);
    return [d[0], d[1]];
}

/**
 * A line drawn by hand: past each open end by its overshoot, bowed, and
 * moved by the wobble field (so lines meeting at a point move together
 * there). `plain`: no bow and no overshoot (a silhouette ends on the rim
 * it meets). Deterministic: the same line wobbles the same way.
 * @internal
 */
export function wobbleLine(points: readonly PagePoint[], w: ViewWobble, plain = false): PagePoint[] {
    if (points.length < 2) return points.map((p) => [p[0], p[1]]);
    let length = 0;
    for (let i = 1; i < points.length; i++) length += hypot2(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    if (!(length > 0)) return points.map((p) => [p[0], p[1]]);
    const first = points[0], last = points[points.length - 1];
    const seed = (Math.round(first[0] * 73856093) + Math.round(first[1] * 19349663) + Math.round(last[0] * 83492791) + Math.round(last[1] * 49979693)) | 0;
    const rng = mulberry32(seed ^ Math.imul(Math.round(libm.log2(length) * 4), 0x9e3779b1));
    const closed = hypot2(last[0] - first[0], last[1] - first[1]) <= RESOLUTION_REL * Math.max(1, length);
    const cap = OVERSHOOT_PER_ROUGHNESS * w.roughness;
    const overStart = closed || plain ? 0 : Math.min((rng() * 0.5 + 0.5) * w.overshoot * length, cap);
    const overEnd = closed || plain ? 0 : Math.min((rng() * 0.5 + 0.5) * w.overshoot * length, cap);
    // The bow, square to the chord.
    const cx = last[0] - first[0], cy = last[1] - first[1], cl = hypot2(cx, cy);
    const bowSide = rng() - 0.5;
    const bowAmp = plain ? 0 : Math.min(w.roughness * w.bow, BOW_PER_LENGTH * length);
    const bow: PagePoint = cl > 0 ? [(-cy / cl) * 2 * bowAmp * bowSide, (cx / cl) * 2 * bowAmp * bowSide] : [0, 0];

    const step = 1 / ((w.resolution > 0 ? w.resolution : 1) * SAMPLES_PER_CELL);
    const path: PagePoint[] = [];
    const push = (a: PagePoint, b: PagePoint) => {
        const n = Math.max(1, Math.ceil(hypot2(b[0] - a[0], b[1] - a[1]) / step));
        for (let i = 1; i <= n; i++) path.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
    };
    const tangentOut = (p: PagePoint, q: PagePoint): PagePoint => {
        const l = hypot2(p[0] - q[0], p[1] - q[1]) || 1;
        return [(p[0] - q[0]) / l, (p[1] - q[1]) / l];
    };
    if (overStart > 0) {
        const t = tangentOut(first, points[1]);
        path.push([first[0] + t[0] * overStart, first[1] + t[1] * overStart]);
        push(path[0], first);
    } else {
        path.push([first[0], first[1]]);
    }
    for (let i = 1; i < points.length; i++) push(points[i - 1], points[i]);
    if (overEnd > 0) {
        const t = tangentOut(last, points[points.length - 2]);
        push(last, [last[0] + t[0] * overEnd, last[1] + t[1] * overEnd]);
    }
    let s = -overStart;
    return path.map((p, i) => {
        if (i > 0) s += hypot2(p[0] - path[i - 1][0], p[1] - path[i - 1][1]);
        const t = s / length;
        const d = displacement(p[0], p[1], w);
        const b = 4 * t * (1 - t);
        return [p[0] + bow[0] * b + d[0], p[1] + bow[1] * b + d[1]];
    });
}
