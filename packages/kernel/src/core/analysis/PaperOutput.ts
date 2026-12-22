/**
 * ADR-112 D7 — a paper model's pages written out: SVG grouped into one
 * layer per line type (so a cutting machine assigns cut, score and draw
 * per layer), and a multi-page vector PDF. Sizes are millimeters on the
 * paper, so a printed page measures what the model does at its scale.
 *
 * The line styles are the flat pattern's (`FlatSheetSVG.foldStyle`): a
 * valley dashed, a mountain dash-dot, a flat fold light dotted.
 * @internal
 */
import type { PageDrawing, PageFill, PageLine, PagePen, PageText, PaperLayer } from './PaperCraft';
import { PAPER_LAYOUT_SLACK } from '../math/tolerances/folding';
import { pageCurveCubics, svgPathData } from './PageCurveDraw';
import * as libm from '../math/fdlibm';

/** SVG/PDF dash pattern and weight per layer (millimeters). */
const STYLE: Record<PaperLayer, { width: number; dash: readonly number[]; gray: number }> = {
    cut: { width: 0.25, dash: [], gray: 0 },
    mountain: { width: 0.2, dash: [3, 1, 0.5, 1], gray: 0 },
    valley: { width: 0.2, dash: [2, 1.4], gray: 0 },
    flat: { width: 0.15, dash: [0.4, 1], gray: 0.55 },
    fold: { width: 0.2, dash: [0.7, 1], gray: 0 },
    score: { width: 0.15, dash: [0.4, 1], gray: 0.35 },
    guide: { width: 0.15, dash: [1, 1], gray: 0.6 },
    registration: { width: 0, dash: [], gray: 0 },
    // A view drawing's (`ViewDrawing`): outlines heavier than the edges inside them would be
    // the draftsman's next step; one weight for edges and silhouettes keeps them reading as one shape.
    visible: { width: 0.25, dash: [], gray: 0 },
    silhouette: { width: 0.25, dash: [], gray: 0 },
    hidden: { width: 0.18, dash: [1.5, 1], gray: 0.3 },
    ghost: { width: 0.15, dash: [], gray: 0.6 },
};

/** Layer order in the file: guides under, cuts on top; a view's hidden and muted lines under its visible ones. */
const LAYERS: readonly PaperLayer[] = ['registration', 'guide', 'score', 'flat', 'fold', 'valley', 'mountain', 'cut', 'hidden', 'ghost', 'silhouette', 'visible'];

const LAYER_LABEL: Record<PaperLayer, string> = {
    cut: 'Cut', mountain: /* internal */ 'Mountain fold', valley: /* internal */ 'Valley fold', flat: /* internal */ 'Flat fold', fold: 'Fold', score: 'Score', guide: 'Guide', registration: /* internal */ 'Registration marks',
    visible: /* internal */ 'Visible edges', silhouette: 'Silhouettes', hidden: /* internal */ 'Hidden edges', ghost: 'Muted',
};

/** A number as written: a value that is not finite (a degenerate part) writes as 0, never `NaN` in a coordinate. */
function f(n: number): string {
    return Number.isFinite(n) ? Number(n.toFixed(3)).toString() : '0';
}

/** Text in an attribute or element: escaped, and the characters XML 1.0 cannot hold dropped. */
function escapeXml(s: unknown): string {
    // eslint-disable-next-line no-control-regex -- the XML 1.0 illegal characters are control characters
    return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/**
 * A fill color as `#rrggbb`, or `null` for anything else. `paperModel`
 * writes only that form; a page built by hand may carry anything, and a
 * color is written into an attribute and a PDF operator.
 */
function hexColor(c: unknown): string | null {
    return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : null;
}

/** A page's index as written into an element id. */
function pageIndex(page: PageDrawing): number {
    return Number.isSafeInteger(page.index) && page.index >= 0 ? page.index : 0;
}

/**
 * One page as SVG, `width`/`height` in millimeters and a `viewBox` in
 * millimeters. Each line type is an Inkscape layer (`<g>` with
 * `inkscape:groupmode="layer"`), which Cricut Design Space, Silhouette
 * Studio and Inkscape all read as separate groups; text is its own layer.
 * @internal
 */
export function pageSVG(page: PageDrawing, options: { hit?: boolean } = {}): string {
    const Y = (y: number) => f(page.height - y);
    const clipId = `clip-${pageIndex(page)}`;
    const clip = page.clip;
    const clipAttr = clip ? ` clip-path="url(#${clipId})"` : '';
    const body: string[] = [];
    if (clip) {
        body.push(`<defs><clipPath id="${clipId}"><rect x="${f(clip.x)}" y="${Y(clip.y + clip.height)}" width="${f(clip.width)}" height="${f(clip.height)}"/></clipPath></defs>`);
    }
    const fills = page.fills.filter((fl) => hexColor(fl.color) !== null);
    const bleed = bleedOf(page);
    if (fills.length) {
        // ADR-112 D8 — colors under every line: printed, never cut.
        body.push(`<g id="layer-color" inkscape:groupmode="layer" inkscape:label="Color" data-layer="color" ` +
            `${bleed ? `stroke-width="${f(bleed)}" stroke-linejoin="round"` : 'stroke="none"'} fill-rule="evenodd"${clipAttr}>` +
            fills.map((fl) => `<path d="${fillPath(fl, Y)}" fill="${hexColor(fl.color)}"${bleed ? ` stroke="${hexColor(fl.color)}"` : ''} data-face="${escapeXml(fl.faceId)}"/>`).join('') + `</g>`);
    }
    for (const layer of LAYERS) {
        const lines = page.lines.filter((l) => l.layer === layer);
        if (lines.length === 0) continue;
        if (layer === 'registration') {
            // Solid marks, never clipped: they sit in the margin a tile's window leaves out.
            body.push(`<g id="layer-registration" inkscape:groupmode="layer" inkscape:label="${LAYER_LABEL[layer]}" data-layer="registration" fill="#000" stroke="none">` +
                lines.map((l) => `<polygon points="${l.points.map((p) => `${f(p[0])},${Y(p[1])}`).join(' ')}"/>`).join('') + `</g>`);
            continue;
        }
        const pen = penOf(page, layer);
        const stroke = pen.color === '#000000' ? '#000' : pen.color;
        // A hairline's stroke does not scale, so neither do its dashes: written in CSS pixels, not millimeters.
        const dashUnit = pen.width === 0 ? 96 / 25.4 : 1;
        const dash = pen.dash.length ? ` stroke-dasharray="${pen.dash.map((d) => f(d * dashUnit)).join(',')}"` : '';
        // A hairline: one pixel wide at any zoom on screen.
        const hair = pen.width === 0 ? ' vector-effect="non-scaling-stroke"' : '';
        body.push(`<g id="layer-${layer}" inkscape:groupmode="layer" inkscape:label="${LAYER_LABEL[layer]}" data-layer="${layer}" ` +
            `fill="none" stroke="${stroke}" stroke-width="${pen.width === 0 ? 1 : f(pen.width)}" stroke-linecap="round" stroke-linejoin="round"${dash}${clipAttr}>` +
            lines.map((l) => (l.fill ? solidSVG(l, pen, Y) : lineSVG(l, Y, hair))).join('') + `</g>`);
    }
    if (page.texts.length) {
        body.push(`<g id="layer-text" inkscape:groupmode="layer" inkscape:label="Text" data-layer="text" fill="#000" ` +
            `font-family="Helvetica, Arial, sans-serif" text-anchor="middle" dominant-baseline="central">` +
            page.texts.map((t) => textSVG(t, Y, clip && t.kind !== 'page' ? clipAttr : '')).join('') + `</g>`);
    }
    if (options.hit) {
        // On screen, above the text, a wide transparent stroke over every
        // line of a model edge, so a click finds it (ADR-112 D2's Join/Disjoin).
        const hits = page.lines.filter((l) => l.edge).map((l) => {
            const e = l.edge!;
            const pts = l.points.map((p) => `${f(p[0])},${Y(p[1])}`).join(' ');
            return `<polyline points="${pts}" data-edge="${escapeXml(e.key)}" data-role="${escapeXml(e.role)}"${e.side !== undefined ? ` data-side="${escapeXml(e.side)}"` : ''}/>`;
        });
        // Under the edges, each piece's outline: a pointer over a part names its face.
        if (page.regions.length) {
            body.push(`<g data-layer="hit-region" fill="transparent" stroke="none" fill-rule="evenodd" pointer-events="fill">` +
                page.regions.map((r) => `<path d="${fillPath({ faceId: r.faceId, rings: r.rings, color: '' }, Y)}" data-face="${escapeXml(r.faceId)}" data-part="${escapeXml(r.part)}"/>`).join('') + `</g>`);
        }
        if (hits.length) body.push(`<g data-layer="hit" fill="none" stroke="transparent" stroke-width="${f(HIT_MM)}" pointer-events="stroke" style="cursor:pointer">${hits.join('')}</g>`);
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" ` +
        `width="${f(page.width)}mm" height="${f(page.height)}mm" viewBox="0 0 ${f(page.width)} ${f(page.height)}">` +
        body.join('') + `</svg>`;
}

/** A page's fill bleed, when it has a usable one. */
function bleedOf(page: PageDrawing): number {
    return typeof page.fillBleed === 'number' && Number.isFinite(page.fillBleed) && page.fillBleed > 0 ? page.fillBleed : 0;
}

/** A layer's pen: the page's own (a view drawing's style) when it has a usable one, else the writers'. */
function penOf(page: PageDrawing, layer: PaperLayer): PagePen {
    const own = page.pens?.[layer];
    if (own && Number.isFinite(own.width) && own.width >= 0 && hexColor(own.color) && Array.isArray(own.dash)
        && own.dash.every((d) => Number.isFinite(d) && d >= 0)) return own;
    const s = STYLE[layer];
    const g = Math.round(s.gray * 255).toString(16).padStart(2, '0');
    return { width: s.width, color: `#${g}${g}${g}`, dash: s.dash };
}

function fillPath(fl: PageFill, Y: (y: number) => string): string {
    return fl.rings.map((ring) => ring.map((p, i) => `${i === 0 ? 'M' : 'L'}${f(p[0])} ${Y(p[1])}`).join('') + 'Z').join('');
}

/** Width of a line's click target on screen, millimeters. */
const HIT_MM = 3;

/** A solid shape on a stroked layer (a widened line end), in the line's ink or the layer's. */
function solidSVG(l: PageLine, pen: PagePen, Y: (y: number) => string): string {
    return `<polygon points="${l.points.map((p) => `${f(p[0])},${Y(p[1])}`).join(' ')}" fill="${hexColor(l.color) ?? pen.color}" stroke="none"/>`;
}

function lineSVG(l: PageLine, Y: (y: number) => string, extra = ''): string {
    const own = hexColor(l.color);
    const data = `${l.degrees !== undefined ? ` data-fold-degrees="${f(l.degrees)}"` : ''}${l.flap ? ' data-flap=""' : ''}${own ? ` stroke="${own}"` : ''}${extra}`;
    // A curved line as its curve: arcs, elliptic arcs and Béziers, not the polyline that samples it.
    const d = l.curve ? svgPathData(l.curve, f, Y, f) : null;
    if (d) return `<path d="${d}"${data}/>`;
    if (l.points.length === 2) {
        const [a, b] = l.points;
        return `<line x1="${f(a[0])}" y1="${Y(a[1])}" x2="${f(b[0])}" y2="${Y(b[1])}"${data}/>`;
    }
    return `<polyline points="${l.points.map((p) => `${f(p[0])},${Y(p[1])}`).join(' ')}"${data}/>`;
}

function textSVG(t: PageText, Y: (y: number) => string, clipAttr: string): string {
    // SVG turns clockwise in its y-down frame: the page's angle negated.
    const deg = -t.degrees;
    const rot = Math.abs(deg) > PAPER_LAYOUT_SLACK ? ` transform="rotate(${f(deg)} ${f(t.at[0])} ${Y(t.at[1])})"` : '';
    const weight = t.kind === 'part' ? ' font-weight="bold"' : '';
    return `<text data-text="${escapeXml(t.kind)}" x="${f(t.at[0])}" y="${Y(t.at[1])}" font-size="${f(t.size)}"${weight}${rot}${clipAttr}>${escapeXml(t.text)}</text>`;
}

// ─────────────────────────────────────────────────────────────────────
// PDF
// ─────────────────────────────────────────────────────────────────────

/** PostScript points per millimeter. */
const PT_PER_MM = 72 / 25.4;

/** Helvetica advance widths (per 1000 em) of the characters pages print; others take the average. */
const HELVETICA: Record<string, number> = {
    ' ': 278, '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556,
    '.': 278, ',': 278, '(': 333, ')': 333, '°': 400, '·': 278, P: 667, a: 556, c: 500, e: 556, f: 278, g: 556, i: 222,
    l: 222, m: 833, n: 556, o: 556, p: 556, r: 333, t: 278, u: 556, w: 722, '-': 333,
};
const HELVETICA_BOLD_DIGIT = 556;

function textWidth(s: string, size: number, bold: boolean): number {
    let w = 0;
    for (const ch of s) w += bold && /[0-9]/.test(ch) ? HELVETICA_BOLD_DIGIT : HELVETICA[ch] ?? 556;
    return (w / 1000) * size;
}

/** A string in a PDF literal, WinAnsi-encoded (`°` and `·` are single bytes there). */
function pdfString(s: string): string {
    let out = '(';
    for (const ch of s) {
        if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
        else if (ch === '°') out += '\\260';
        else if (ch === '·') out += '\\267';
        else if (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f) out += `\\${ch.charCodeAt(0).toString(8).padStart(3, '0')}`;
        else if (ch.charCodeAt(0) < 128) out += ch;
        else out += '?';
    }
    return out + ')';
}

/**
 * A line's path operators in points: a curved line as cubic Béziers
 * (`c`; PDF has no arcs, so an arc is split into cubics within
 * `PAGE_ARC_CUBIC_DEVIATION_MM` of it), else its polyline.
 */
function strokePDF(l: PageLine, k: number): string {
    const cubics = l.curve ? pageCurveCubics(l.curve) : null;
    if (cubics && cubics.length) {
        const P = (p: readonly [number, number]) => `${f(p[0] * k)} ${f(p[1] * k)}`;
        return `${P(cubics[0][0])} m ` + cubics.map((c) => `${P(c[1])} ${P(c[2])} ${P(c[3])} c`).join(' ');
    }
    return l.points.map((p, i) => `${f(p[0] * k)} ${f(p[1] * k)} ${i === 0 ? 'm' : 'l'}`).join(' ');
}

/** `#rrggbb` as PDF color operands, 0..1. */
function pdfRGB(c: string): string {
    const n = parseInt(c.slice(1), 16);
    return `${f(((n >> 16) & 255) / 255)} ${f(((n >> 8) & 255) / 255)} ${f((n & 255) / 255)}`;
}

function pageStream(page: PageDrawing): string {
    const k = PT_PER_MM;
    const ops: string[] = [];
    const clip = page.clip;
    const fills = page.fills.filter((fl) => hexColor(fl.color) !== null);
    const bleed = bleedOf(page);
    if (fills.length) {
        ops.push('q');
        if (clip) ops.push(`${f(clip.x * k)} ${f(clip.y * k)} ${f(clip.width * k)} ${f(clip.height * k)} re W n`);
        if (bleed) ops.push(`${f(bleed * k)} w 1 j [] 0 d`);
        for (const fl of fills) {
            const n = parseInt(fl.color.slice(1), 16);
            const rgb = `${f(((n >> 16) & 255) / 255)} ${f(((n >> 8) & 255) / 255)} ${f((n & 255) / 255)}`;
            ops.push(bleed ? `${rgb} rg ${rgb} RG` : `${rgb} rg`);
            ops.push(fl.rings.map((ring) => ring.map((p, i) => `${f(p[0] * k)} ${f(p[1] * k)} ${i === 0 ? 'm' : 'l'}`).join(' ') + ' h').join(' ') + (bleed ? ' B*' : ' f*'));
        }
        ops.push('Q');
    }
    for (const layer of LAYERS) {
        const lines = page.lines.filter((l) => l.layer === layer);
        if (lines.length === 0) continue;
        if (layer === 'registration') {
            ops.push('q 0 g');
            for (const l of lines) ops.push(l.points.map((p, i) => `${f(p[0] * k)} ${f(p[1] * k)} ${i === 0 ? 'm' : 'l'}`).join(' ') + ' h f');
            ops.push('Q');
            continue;
        }
        ops.push('q');
        if (clip) ops.push(`${f(clip.x * k)} ${f(clip.y * k)} ${f(clip.width * k)} ${f(clip.height * k)} re W n`);
        const pen = penOf(page, layer);
        const ink = pdfRGB(pen.color);
        ops.push(`${ink} RG ${ink} rg ${f(pen.width * k)} w 1 J 1 j [${pen.dash.map((d) => f(d * k)).join(' ')}] 0 d`);
        for (const l of lines) {
            const own = hexColor(l.color);
            const c = own && own !== pen.color ? pdfRGB(own) : null;
            const path = l.fill
                ? l.points.map((p, i) => `${f(p[0] * k)} ${f(p[1] * k)} ${i === 0 ? 'm' : 'l'}`).join(' ') + ' h f'
                : strokePDF(l, k) + ' S';
            ops.push(c ? `q ${c} RG ${c} rg ${path} Q` : path);
        }
        ops.push('Q');
    }
    for (const t of page.texts) {
        const bold = t.kind === 'part';
        const size = t.size * k;
        const turn = t.degrees / 180 * Math.PI, c = libm.cos(turn), sn = libm.sin(turn);
        // Center the text on its point: back by half its width along the
        // baseline, and down by a third of its size.
        const w = textWidth(t.text, size, bold);
        const dx = -w / 2, dy = -size * 0.35;
        const x = t.at[0] * k + dx * c - dy * sn;
        const y = t.at[1] * k + dx * sn + dy * c;
        const clipped = clip && t.kind !== 'page';
        ops.push(`${clipped ? `q ${f(clip!.x * k)} ${f(clip!.y * k)} ${f(clip!.width * k)} ${f(clip!.height * k)} re W n ` : ''}` +
            `BT /${bold ? 'F2' : 'F1'} ${f(size)} Tf ${f(c)} ${f(sn)} ${f(-sn)} ${f(c)} ${f(x)} ${f(y)} Tm 0 g ${pdfString(t.text)} Tj ET${clipped ? ' Q' : ''}`);
    }
    return ops.join('\n');
}

/**
 * Every page as one PDF (1.4, uncompressed, Helvetica), sized in points
 * from the pages' millimeters. Returned as a string of single-byte
 * characters; write it with a Latin-1 encoding (`Uint8Array.from(s,
 * (c) => c.charCodeAt(0))`).
 * @internal
 */
export function pagesPDF(pages: readonly PageDrawing[], title = 'Paper model'): string {
    const objects: string[] = [];
    const add = (body: string) => { objects.push(body); return objects.length; };
    const catalog = add('');
    const pagesObj = add('');
    const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids: number[] = [];
    for (const page of pages) {
        const stream = pageStream(page);
        const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
        kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${f(page.width * PT_PER_MM)} ${f(page.height * PT_PER_MM)}] ` +
            `/Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`));
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((n) => `${n} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    const info = add(`<< /Title ${pdfString(title)} /Producer (Commonplace kernel) >>`);

    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
        offsets.push(out.length);
        out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return out;
}
