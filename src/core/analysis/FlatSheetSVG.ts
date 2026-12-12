/**
 * The flat pattern's SVG (`FlatPattern.layoutFlatSheet`): cut lines,
 * fold lines styled by their direction with their angles, rulings and
 * strain maps, at full scale.
 * @module
 */
import type { Vector2 } from '../math/linear';
import type { FlatIsland, FlatPiece } from './FlatPattern';
import { RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
// The fold module's FOLD_FLAT_ANGLE is this basis value; reading the basis
// keeps the flat-pattern chunk from importing the fold tolerances chunk bare.
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { hypot2 } from '../math/hypot';

/** Millimeters in a meter, the unit every model length is in. */
const MM_PER_METER = 1000;

/** A face id as an attribute value: ids come from documents, which are not trusted. */
function attr(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A face id as an XML name (a pattern's id, referenced by `url(#…)`). */
function xmlName(s: string): string {
    return s.replace(/[^A-Za-z0-9_-]/g, (c) => `_${c.codePointAt(0)!.toString(16)}_`);
}

/**
 * Format a number for SVG attributes: meters to six places, a micron, as
 * the paper pages write millimeters to three (four places was a tenth of
 * a millimeter, coarser than the pattern it draws).
 */
function fmt(n: number): string {
    // A value that is not finite (a degenerate piece) writes as 0, never `NaN` in a coordinate.
    return Number.isFinite(n) ? n.toFixed(6) : '0';
}

/** A fold angle for its attribute, degrees to four places. */
function fmtDegrees(n: number): string {
    return Number.isFinite(n) ? n.toFixed(4) : '0';
}

/**
 * The sheet's SVG in world units (`viewBox`), `y` flipped to SVG's down,
 * sized at full scale: model lengths are meters (ADR-102 Q7), so the
 * `width` and `height` are the `viewBox` in millimeters and a printed
 * pattern measures what the model does (ADR-112 D6). The panel scales
 * the drawing to its column by CSS, which overrides the attributes.
 * Cut lines are solid ink; fold lines (hinges) by their direction seen
 * from the faces' front, as the viewport draws creases: a valley dashed,
 * a mountain dash-dot, a fold between coplanar faces a light dotted line,
 * and a fold whose direction is not known (the strips of a split face)
 * dotted ink; each signed fold is labeled with its angle
 * ({@link foldStyle}). Rulings are a light dashed guide. Ink is `currentColor`: in the panel it follows the
 * theme's text color (black ink vanished on the dark theme's plate),
 * and a downloaded file, which has no inherited color, prints black.
 * Strokes do not scale with the geometry, so a small part and a large
 * one read alike.
 * @internal
 */
export function sheetSVG(islands: readonly FlatIsland[], width: number, height: number): string {
    const pad = Math.max(width, height) * 0.03;
    const vbW = width + 2 * pad;
    const vbH = height + 2 * pad;
    const tol = Math.max(width, height, TOLERANCES.zeroVectorLength) * RESIDUAL_REL;
    const Y = (y: number) => fmt(height - y);
    const pt = (p: Vector2) => `${fmt(p.x)},${Y(p.y)}`;
    const line = (a: Vector2, b: Vector2, attrs: string) =>
        `<line x1="${fmt(a.x)}" y1="${Y(a.y)}" x2="${fmt(b.x)}" y2="${Y(b.y)}" ${attrs} vector-effect="non-scaling-stroke"/>`;
    const size = Math.max(width, height);
    // A fold line in its style, titled, and its angle written beside it.
    const foldLine = (run: readonly Vector2[], degrees: number | null | undefined): string => {
        const style = foldStyle(degrees);
        const title = `<title>${style.title}</title>`;
        const attrs = `data-fold="${style.kind}"${style.degrees !== null ? ` data-fold-degrees="${fmtDegrees(style.degrees)}"` : ''} ${style.attrs}`;
        const drawn = run.length === 2
            ? line(run[0], run[1], attrs).replace('/>', `>${title}</line>`)
            : `<polyline points="${run.map(pt).join(' ')}" ${attrs} fill="none" vector-effect="non-scaling-stroke">${title}</polyline>`;
        return drawn + (style.label ? foldLabel(run, style.label, size, Y) : '');
    };

    const parts = islands.map((island) => {
        const segs: [Vector2, Vector2][] = [...island.folds];
        for (const pair of island.curvedFolds ?? []) {
            for (const run of pair) for (let i = 1; i < run.length; i++) segs.push([run[i - 1], run[i]]);
        }
        const isFold = (a: Vector2, b: Vector2) => segs.some(([f, g]) =>
            (a.distanceTo(f) < tol && b.distanceTo(g) < tol) || (a.distanceTo(g) < tol && b.distanceTo(f) < tol));
        const pieces = island.pieces.map((piece) => {
            // Each loop as runs of cut segments, broken where a fold is.
            const d: string[] = [];
            for (const ring of piece.loops) {
                const n = ring.length;
                const cut = ring.map((p, i) => !isFold(p, ring[(i + 1) % n]));
                if (cut.every(Boolean)) {
                    d.push(ring.map((p, i) => `${i === 0 ? 'M' : 'L'}${pt(p)}`).join(' ') + ' Z');
                    continue;
                }
                // Start just after a fold so every run is contiguous.
                const start = (cut.indexOf(false) + 1) % n;
                let run: string[] = [];
                for (let k = 0; k < n; k++) {
                    const i = (start + k) % n;
                    if (cut[i]) {
                        if (run.length === 0) run.push(`M${pt(ring[i])}`);
                        run.push(`L${pt(ring[(i + 1) % n])}`);
                    } else if (run.length) { d.push(run.join(' ')); run = []; }
                }
                if (run.length) d.push(run.join(' '));
            }
            const rulings = piece.rulings.map(([a, b]) => line(a, b, 'stroke="currentColor" stroke-opacity="0.45" stroke-width="0.75" stroke-dasharray="3,3"')).join('');
            const inner = (piece.folds ?? []).map(([a, b]) => foldLine([a, b], undefined)).join('');
            return `<g data-face="${attr(piece.faceId)}">${strainMapSVG(piece, Y)}${rulings}${inner}` +
                `<path d="${d.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.25" ` +
                `stroke-linejoin="round" vector-effect="non-scaling-stroke"/></g>`;
        });
        const folds = island.folds.map(([a, b], i) => foldLine([a, b], island.foldDegrees?.[i])).join('') +
            (island.curvedFolds ?? []).map(([run], i) => foldLine(run, island.curvedFoldDegrees?.[i])).join('');
        return `<g>${pieces.join('')}${folds}</g>`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(vbW * MM_PER_METER)}mm" height="${fmt(vbH * MM_PER_METER)}mm" ` +
        `viewBox="${fmt(-pad)} ${fmt(-pad)} ${fmt(vbW)} ${fmt(vbH)}">` +
        parts.join('') + `</svg>`;
}

/**
 * ADR-098 P4 — a stretched piece's strain map: each triangle shaded in
 * ink by how far it strays from its 3D shape, darkest at the piece's
 * worst. Stretch is solid, compression hatched, so the two read apart in
 * one ink (the House's single color; the work supplies no hue).
 */
function strainMapSVG(piece: FlatPiece, Y: (y: number) => string): string {
    const map = piece.strainMap;
    if (!map) return '';
    let worst = 0;
    for (let i = 0; i < map.stretch.length; i++) worst = Math.max(worst, map.stretch[i], map.compression[i]);
    if (!(worst > 0)) return '';
    // The hatch is spaced by the piece, so it reads the same at any scale.
    let lo = Infinity, hi = -Infinity;
    for (const t of map.triangles) for (const p of t) { lo = Math.min(lo, p.x, p.y); hi = Math.max(hi, p.x, p.y); }
    const pitch = fmt((hi - lo) / 40);
    const id = `strain-hatch-${xmlName(piece.faceId)}`;
    const tri = ([a, b, c]: [Vector2, Vector2, Vector2]) =>
        `${fmt(a.x)},${Y(a.y)} ${fmt(b.x)},${Y(b.y)} ${fmt(c.x)},${Y(c.y)}`;
    const cells = map.triangles.map((t, i) => {
        const s = map.stretch[i], c = map.compression[i];
        const mag = Math.max(s, c) / worst;
        if (!(mag > 0)) return '';
        const fill = s >= c ? 'currentColor' : `url(#${id})`;
        return `<polygon data-strain="${fmt(Math.max(s, c))}" points="${tri(t)}" fill="${fill}" fill-opacity="${fmt(0.55 * mag)}"/>`;
    }).join('');
    const hatch = `<defs><pattern id="${id}" patternUnits="userSpaceOnUse" width="${pitch}" height="${pitch}" patternTransform="rotate(45)">`
        + `<line x1="0" y1="0" x2="0" y2="${pitch}" stroke="currentColor" stroke-width="${fmt((hi - lo) / 100)}"/></pattern></defs>`;
    // crispEdges: anti-aliased neighbors would leave a hairline seam
    // between every pair of translucent triangles.
    return `${hatch}<g data-strain-map="" stroke="none" shape-rendering="crispEdges">${cells}</g>`;
}


/**
 * How a fold line is drawn: `kind` (its `data-fold`), the stroke, its
 * tooltip, and the angle written beside it (none for a flat fold or one
 * whose direction is not known).
 * @internal
 */
export interface FoldStyle {
    kind: 'mountain' | 'valley' | 'flat' | '';
    degrees: number | null;
    attrs: string;
    title: string;
    label: string | null;
}

/**
 * The style of a fold of `degrees` (positive a mountain seen from the
 * faces' front, negative a valley; `null`/`undefined` not known). The
 * dashes are the viewport's crease dashes (the host's renderer's
 * crease dashes): a valley dashed, a mountain dash-dot.
 * @internal
 */
export function foldStyle(degrees: number | null | undefined): FoldStyle {
    if (degrees === null || degrees === undefined || !Number.isFinite(degrees)) {
        return { kind: '', degrees: null, attrs: 'stroke="currentColor" stroke-width="1" stroke-dasharray="2,3"', title: 'Fold', label: null };
    }
    if (Math.abs(degrees) <= (ANGULAR_RESOLUTION * 180) / Math.PI) {
        return { kind: 'flat', degrees: 0, attrs: 'stroke="currentColor" stroke-opacity="0.45" stroke-width="0.75" stroke-dasharray="1,3"', title: 'Flat: no fold', label: null };
    }
    const angle = `${Number(Math.abs(degrees).toFixed(1))}°`;
    return degrees > 0
        ? { kind: 'mountain', degrees, attrs: 'stroke="currentColor" stroke-width="1" stroke-dasharray="8,3,1.5,3"', title: `Mountain fold, ${angle}`, label: angle }
        : { kind: 'valley', degrees, attrs: 'stroke="currentColor" stroke-width="1" stroke-dasharray="6,4"', title: `Valley fold, ${angle}`, label: angle };
}

/**
 * A fold's angle written at the middle of its run, a little to one side,
 * sized by the fold (a fifth of its length) and never past a fortieth of
 * the sheet; none on a fold too short to carry a legible label.
 */
function foldLabel(run: readonly Vector2[], text: string, sheetSize: number, Y: (y: number) => string): string {
    let length = 0;
    for (let i = 1; i < run.length; i++) length += run[i].distanceTo(run[i - 1]);
    const fontSize = Math.min(length / 5, sheetSize / 40);
    if (!(fontSize > sheetSize / 250)) return '';
    const i = Math.max(1, Math.ceil(run.length / 2));
    const a = run[i - 1], b = run[Math.min(i, run.length - 1)];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l = hypot2(dx, dy) || 1;
    // To the left of the run, by most of a line of text.
    const off = fontSize * 0.8;
    const x = run.length === 2 ? (a.x + b.x) / 2 : a.x;
    const y = run.length === 2 ? (a.y + b.y) / 2 : a.y;
    return `<text data-fold-label="" x="${fmt(x - (dy / l) * off)}" y="${Y(y + (dx / l) * off)}" font-size="${fmt(fontSize)}" ` +
        `font-family="sans-serif" text-anchor="middle" dominant-baseline="central" fill="currentColor">${text}</text>`;
}
