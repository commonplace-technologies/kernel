/**
 * `showFlat()`'s drawing: an unfold pattern, a paper model's page or an
 * SVG string, as one SVG string the page shows in its Flat view. No DOM
 * here: it runs in the worker and is tested in Node.
 */
import * as kernel from '@commonplace-technologies/kernel';

type P2 = readonly [number, number];

interface PieceLike {
    loops: readonly (readonly P2[])[];
    scores?: readonly (readonly [P2, P2])[];
    rulings?: readonly (readonly [P2, P2])[];
    edges?: readonly { role: string; path: readonly P2[]; foldDegrees?: number }[];
}
interface PatternLike { islands: readonly { pieces: readonly PieceLike[] }[] }
type PageLike = Parameters<typeof kernel.paperPageSVG>[0];

const isPattern = (x: unknown): x is PatternLike => typeof x === 'object' && x !== null && Array.isArray((x as PatternLike).islands);
const isPage = (x: unknown): x is PageLike =>
    typeof x === 'object' && x !== null && Array.isArray((x as { lines?: unknown }).lines) && typeof (x as { width?: unknown }).width === 'number';
const isPaperModel = (x: unknown): x is { pages: PageLike[] } =>
    typeof x === 'object' && x !== null && Array.isArray((x as { pages?: unknown }).pages);

const num = (v: number): string => (Math.round(v * 1e4) / 1e4).toString();

/** Islands side by side, left to right, a tenth of the tallest apart. */
export function patternSVG(pattern: PatternLike): string {
    const boxes = pattern.islands.map((island) => {
        let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
        for (const piece of island.pieces) for (const loop of piece.loops) for (const [x, y] of loop) {
            x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        }
        return Number.isFinite(x0) ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 };
    });
    const tallest = Math.max(1e-9, ...boxes.map((b) => b.y1 - b.y0), ...boxes.map((b) => b.x1 - b.x0));
    const gap = tallest / 10;
    const shift: [number, number][] = [];
    let at = 0;
    let height = 0;
    for (const b of boxes) {
        shift.push([at - b.x0, -b.y0]);
        at += b.x1 - b.x0 + gap;
        height = Math.max(height, b.y1 - b.y0);
    }
    const width = Math.max(gap, at - gap);
    // The page's y runs down: flip so the pattern reads as it was laid out.
    const pt = (i: number, [x, y]: P2): string => `${num(x + shift[i][0])} ${num(height - (y + shift[i][1]))}`;
    const fills: string[] = [];
    const lines: string[] = [];
    pattern.islands.forEach((island, i) => {
        for (const piece of island.pieces) {
            fills.push(`<path class="piece" d="${piece.loops.map((l) => `M${l.map((p) => pt(i, p)).join('L')}Z`).join('')}"/>`);
            for (const [a, b] of piece.rulings ?? []) lines.push(`<path class="ruling" d="M${pt(i, a)}L${pt(i, b)}"/>`);
            for (const [a, b] of piece.scores ?? []) lines.push(`<path class="score" d="M${pt(i, a)}L${pt(i, b)}"/>`);
            const edges = piece.edges ?? [];
            if (edges.length === 0) {
                for (const l of piece.loops) lines.push(`<path class="cut" d="M${l.map((p) => pt(i, p)).join('L')}Z"/>`);
            }
            for (const e of edges) {
                // A fold of (nearly) nothing is a smooth seam between faces of one sheet: drawn light, not as a crease.
                const degrees = e.foldDegrees ?? 0;
                const role = e.role !== 'fold' ? e.role : Math.abs(degrees) < 0.5 ? 'seam' : degrees > 0 ? 'mountain' : 'valley';
                lines.push(`<path class="${role}" d="M${e.path.map((p) => pt(i, p)).join('L')}"/>`);
            }
        }
    });
    const pad = gap / 2;
    // Stroke widths in screen pixels whatever the pattern's units.
    const style = 'path{fill:none;stroke:#1a1a1a;stroke-width:1.25;vector-effect:non-scaling-stroke;stroke-linejoin:round}'
        + '.piece{fill:#f7f7f5;stroke:none}.ruling{stroke:#9aa0a6;stroke-width:.6}.score{stroke-dasharray:3 4;stroke-width:.8}'
        + '.valley{stroke-dasharray:9 5}.mountain{stroke-dasharray:12 4 2 4}.touch,.seam{stroke:#9aa0a6}';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(-pad)} ${num(-pad)} ${num(width + 2 * pad)} ${num(height + 2 * pad)}">`
        + `<style>${style}</style><rect x="${num(-pad)}" y="${num(-pad)}" width="${num(width + 2 * pad)}" height="${num(height + 2 * pad)}" fill="#fff"/>`
        + `${fills.join('')}${lines.join('')}</svg>`;
}

/**
 * What `showFlat(x)` draws: `x` an unfold `Pattern`, a `PaperModel` (its
 * first page), one of its pages, or an SVG string.
 */
export function flatSVG(x: unknown): string {
    if (typeof x === 'string') {
        if (!/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/.test(x)) throw new Error('showFlat(text) takes an SVG string.');
        return x;
    }
    if (isPattern(x)) return patternSVG(x);
    if (isPaperModel(x)) {
        if (x.pages.length === 0) throw new Error('showFlat(model): the paper model has no pages.');
        return kernel.paperPageSVG(x.pages[0]);
    }
    if (isPage(x)) return kernel.paperPageSVG(x);
    throw new Error('showFlat(x) takes a pattern from unfold(), a paper model or one of its pages, or an SVG string.');
}
