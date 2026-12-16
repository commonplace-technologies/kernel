/**
 * ADR-112 — a paper model: the pattern of a set of faces made buildable.
 *
 * `paperModel` unfolds the faces (`Unfolding.unfoldFaces`), numbers the
 * seams and parts (`PaperSeams`, P1), puts glue flaps on the straight
 * seams (`PaperFlaps`, P2), lays the parts out on pages of real paper at
 * a real scale (`PaperLayout`, P0), and draws each page as lines and
 * text in millimeters (`PageDrawing`), which `PaperOutput` writes as SVG
 * (layered by line type, for cutting machines) and PDF.
 *
 * Everything here is derived (ADR-112 D1, ADR-091): nothing is stored.
 * What the builder decides (seam numbers to keep, flap sides) comes in as
 * options, which ADR-112 P4's build sheet will record.
 *
 * Headless and pure: it reads the mesh, never changes it.
 * @internal
 */
import { toDegrees, withEarlierValues } from '../deprecatedNames';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { foldStyle } from './FlatSheetSVG';
import { placeFlaps, type FlapSide, type PaperFlaps } from './PaperFlaps';
import {
    MM_PER_METER, fitScale, layoutPages, toPage, type FixedPlacement, type PagePoint, type PaperLayout, type PaperSpec, type PartPlacement,
} from './PaperLayout';
import { numberPaperModel, seamKey, type EdgeRef, type PaperNumbering, type PreviousNumbering } from './PaperSeams';
import { unfoldFaces, type Pattern, type PatternEdge, type PatternPiece, type Point2, type UnfoldOptions } from './Unfolding';
import type { PageCurve } from './PageCurves';
import { transformPageCurve, type PageSimilarity } from './PageCurveDraw';
import { PAPER_PROBE_REL } from '../math/tolerances/folding';
import { hypot2 } from '../math/hypot';
import type { Writable } from '../math/Writable';

/**
 * The layers a page's lines are drawn on: one per action a cutting
 * machine takes (ADR-112 D7), and a view drawing's (`ViewDrawing`): its
 * visible edges, silhouettes, hidden edges and muted (ghost) lines.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PaperLayer = 'cut' | 'mountain' | 'valley' | 'flat' | 'fold' | 'score' | 'guide' | 'registration'
    | 'visible' | 'silhouette' | 'hidden' | 'ghost';

/**
 * A line on a page, millimeters, `y` up.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PageLine {
    /** The kind of line, which sets its pen. */
    readonly layer: PaperLayer;
    /** The line's points, in order. */
    readonly points: readonly PagePoint[];
    /** A fold's signed angle, degrees (mountain positive). */
    readonly degrees?: number;
    /** Set on the fold line at the base of a glue flap. */
    readonly flap?: true;
    /** A closed shape printed solid in its layer's ink (registration marks, a view line's widened end), not a stroke. */
    readonly fill?: true;
    /**
     * The model edge the line is (its key, `PaperSeams.seamKey`), and what
     * it is on the pattern: a fold, a seam's cut, or a flap's fold, with
     * the seam side (`PaperSeam.sides` index) the flap is on.
     */
    readonly edge?: {
        /** The model edge's key. */
        readonly key: string;
        /** What the line is on the pattern. */
        readonly role: 'fold' | 'seam' | 'flap';
        /** For a flap, the seam side it is on. */
        readonly side?: 0 | 1;
    };
    /**
     * The line's true curve on the page (millimeters, `y` up) when it is
     * not straight: an arc, an elliptic arc or a Bézier spline that
     * `points` sample (`PatternEdge.curve`). Vector output draws it in
     * place of the polyline.
     */
    readonly curve?: PageCurve;
    /** The line's own ink as `#rrggbb`, in place of its layer's (a view drawing's body color). */
    readonly color?: string;
}

/**
 * How a layer's lines are drawn: width and dashes in millimeters (a width
 * of 0 is a hairline, the thinnest line the device draws), ink as `#rrggbb`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PagePen {
    /** The line's width, in millimeters; 0 for a hairline. */
    readonly width: number;
    /** The ink, as `#rrggbb`. */
    readonly color: string;
    /** Dash and gap lengths in turn, in millimeters; empty for a solid line. */
    readonly dash: readonly number[];
}

/**
 * Text on a page, millimeters, `y` up; `angle` in radians, counter-clockwise.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PageText {
    /** What the text labels: an edge, a part, a fold angle or the page. */
    readonly kind: 'edge-id' | 'part' | 'angle' | 'page';
    /** The text itself. */
    readonly text: string;
    /** Where the text is placed. */
    readonly at: PagePoint;
    /** The text's height, in millimeters. */
    readonly size: number;
    /** The text's turn, in degrees, counterclockwise. */
    readonly degrees: number;
    /** The earlier name of `degrees`, in radians, kept until 0.2.0. @deprecated Use `degrees`. */
    readonly angle: number;
}

/** A page text as drawn: its turn in radians, before {@link pageText} gives it in degrees. */
type DrawnText = Omit<PageText, 'degrees' | 'angle'> & { readonly angle: number };

/** A page text with its turn in degrees, and in radians under `angle` until 0.2.0. */
function pageText({ angle, ...t }: DrawnText): PageText {
    return withEarlierValues({ ...t, degrees: toDegrees(angle) }, { angle });
}

/**
 * A face's color printed on its part (ADR-112 D8): the piece's outline
 * and holes (even-odd), millimeters, `y` up, and the color as `#rrggbb`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PageFill {
    /** The face whose color it is. */
    readonly faceId: string;
    /** The piece's outline and holes, filled even-odd. */
    readonly rings: readonly PagePoint[][];
    /** The color, as `#rrggbb`. */
    readonly color: string;
}

/**
 * One page drawn.
 * @internal
 */
export interface PageDrawing {
    /** The page's number, from 0. */
    readonly index: number;
    /** The page's width, in millimeters. */
    readonly width: number;
    /** The page's height, in millimeters. */
    readonly height: number;
    /** The printable window (inside the margins); a tile page's lines are clipped to it. */
    readonly clip?: {
        /** The window's left edge. */
        readonly x: number;
        /** The window's bottom edge. */
        readonly y: number;
        /** The window's width. */
    readonly width: number;
        /** The window's height. */
    readonly height: number;
    };
    /** The lines drawn on the page. */
    readonly lines: readonly PageLine[];
    /** The text printed on the page. */
    readonly texts: readonly PageText[];
    /** Face colors printed under the lines (ADR-112 D8); empty when off or no face has a color. */
    readonly fills: readonly PageFill[];
    /**
     * Fills also stroked in their own color this wide, millimeters, so
     * fills that meet leave no hairline between them where a screen
     * smooths their edges (a view drawing's shade bands). Unset: no stroke.
     */
    readonly fillBleed?: number;
    /** Pens by layer, in place of the writers' own (a view drawing's style). */
    readonly pens?: Partial<Record<PaperLayer, PagePen>>;
    /**
     * Every piece's outline with its face and part number, for picking on
     * screen (ADR-112 D9's linked selection); never printed.
     */
    readonly regions: readonly {
        /** The piece's face. */
        readonly faceId: string;
        /** The piece's part number. */
        readonly part: number;
        /** The piece's outline and holes. */
        readonly rings: readonly PagePoint[][];
    }[];
    /** Set on a page printed on the back of page `of` (duplex, flipped on the long edge). */
    readonly backOf?: number;
}

/**
 * Glue-flap options, millimeters on the paper.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperFlapOptions {
    /** Depth, millimeters. Default 6. */
    readonly depth?: number;
    /** Chamfer angle at the ends, degrees. Default 45. */
    readonly angleDeg?: number;
    /** Per seam (by key): which side carries the flap, or none. */
    readonly sides?: ReadonlyMap<string, FlapSide>;
}

/**
 * Options for {@link paperModel}.
 * @internal
 */
export interface PaperOptions extends UnfoldOptions {
    /** The paper. Default A4 portrait. */
    readonly paper?: PaperSpec;
    /**
     * Model-to-paper ratio (1 is full size, 0.02 is 1:50), or `fit`: the
     * largest standard scale at which every part fits a page. Default `fit`.
     */
    readonly scale?: number | 'fit';
    /** Glue flaps, or `false` for none. Default on. */
    readonly flaps?: PaperFlapOptions | false;
    /** Number the seams. Default `true`. */
    readonly edgeIds?: boolean;
    /** Number the parts. Default `true`. */
    readonly partNumbers?: boolean;
    /** Print each fold's angle. Default `true`. */
    readonly angles?: boolean;
    /** Folds shallower than this (degrees) are not drawn. Default 0. */
    readonly foldThresholdDeg?: number;
    /** Numbers to keep from the last derivation (ADR-112 D3). */
    readonly previous?: PreviousNumbering;
    /**
     * Registration marks for print-then-cut machines (ADR-112 D7): a solid
     * square at the top-left corner of the printable area and corner marks
     * at the top-right and bottom-left; parts keep clear of them. Default off.
     */
    readonly registrationMarks?: boolean;
    /**
     * Parts placed by hand (ADR-112 D6), by the face the part is laid from
     * (`numbering.partKeys`): they stay where they were put, and the rest
     * pack round them.
     */
    readonly placements?: ReadonlyMap<string, FixedPlacement>;
    /**
     * The board's thickness on the paper, millimeters (ADR-112 D10.5): each
     * fold's bend deduction comes off the pattern so the model folds up to
     * its drawn size, the board inside the faces (`Pattern.thickness` says
     * what was taken, or why nothing could be). Default 0, paper.
     */
    readonly boardMm?: number;
    /** Print each face's color on its part (ADR-112 D8). A face without a color stays the paper's. Default on. */
    readonly colors?: boolean;
    /**
     * Also lay out, after each page, its back (ADR-112 D8): the same parts
     * mirrored for printing on both sides, flipped on the long edge,
     * carrying only the colors. Default off.
     */
    readonly backs?: boolean;
}

/**
 * A paper model.
 * @internal
 */
export interface PaperModel {
    /** The unfolded pattern the model is printed from. */
    readonly pattern: Pattern;
    /** The numbers printed on the parts and edges. */
    readonly numbering: PaperNumbering;
    /** The glue flaps. */
    readonly flaps: PaperFlaps;
    /** Where each part is placed on the pages. */
    readonly layout: PaperLayout;
    /** The model-to-paper ratio used. */
    readonly scale: number;
    /** Edges asked to stay joined (`joins`, by half-edge id) that the net had to cut, to keep from overlapping. */
    readonly unjoined: readonly string[];
    /** The key of every edge on the pattern with a face on its other side (folds and seams alike). */
    readonly edgeKeys: Set<string>;
    /** The pages, drawn. */
    readonly pages: readonly PageDrawing[];
}

const DEFAULT_PAPER: PaperSpec = { size: 'A4', orientation: 'portrait' };
const DEFAULT_FLAP_DEPTH_MM = 6;
const DEFAULT_FLAP_ANGLE = 45;
/** Edge-ID text height, millimeters, at most. */
const EDGE_ID_MM = 3;
/** Part-number text height, millimeters, at most. */
const PART_MM = 6;
/** Fold-angle text height, millimeters, at most. */
const ANGLE_MM = 2.2;
/** Page-number text height, millimeters. */
const PAGE_MM = 3;

/**
 * The paper model of `faceIds` (every face when omitted).
 * @internal
 */
export function paperModel(mesh: HalfEdgeMesh, faceIds?: readonly string[], options: PaperOptions = {}): PaperModel {
    const drawn = unfoldFaces(mesh, faceIds, { ...options, connect: true });
    const given = options.paper ?? DEFAULT_PAPER;
    // With registration marks, parts keep clear of the band the marks sit in.
    const paper: PaperSpec = options.registrationMarks
        ? { ...given, margin: (given.margin ?? 10) + REGISTRATION_CLEAR_MM }
        : given;
    const flapOpts = options.flaps === false ? null : options.flaps ?? {};
    const flapMm = flapOpts ? flapOpts.depth ?? DEFAULT_FLAP_DEPTH_MM : 0;

    let pattern = drawn;
    const outlinesOf = (extra: PaperFlaps | null) => pattern.islands.map((island, i) => [
        ...island.pieces.flatMap((p) => p.loops[0] ?? []),
        ...(extra?.flaps.filter((f) => f.side.island === i).flatMap((f) => f.tabs.flat()) ?? []),
    ]);
    // A fitted scale leaves room for the flaps round each part.
    const scale = options.scale === 'fit' || options.scale === undefined
        ? fitScale(outlinesOf(null), { ...paper, margin: (paper.margin ?? 10) + flapMm })
        : options.scale;
    const mmPerUnit = scale * MM_PER_METER;
    // ADR-112 D10.5 — board: the faces are the model's outside, the board
    // goes in behind them, and each fold's bend deduction comes off the
    // pattern (ADR-135 D4). The scale is the drawn faces' fit: taking the
    // deductions only makes the parts smaller.
    const boardMm = options.boardMm ?? 0;
    if (boardMm > 0) {
        pattern = unfoldFaces(mesh, faceIds, { ...options, connect: true, material: { thickness: boardMm / mmPerUnit, side: 'front', radius: 0 } });
    }
    const numbering = numberPaperModel(mesh, pattern, options.previous);

    const flaps: PaperFlaps = flapOpts
        ? placeFlaps(pattern, numbering.seams, { depth: flapMm / mmPerUnit, angleDeg: flapOpts.angleDeg ?? DEFAULT_FLAP_ANGLE }, flapOpts.sides)
        : { flaps: [], dropped: [] };
    const fixed = new Map<number, FixedPlacement>();
    numbering.partKeys.forEach((key, i) => { const at = options.placements?.get(key); if (at) fixed.set(i, at); });
    const layout = layoutPages(outlinesOf(flaps), mmPerUnit, paper, fixed);
    const fronts = layout.pages.map((page) => drawPage(mesh, pattern, numbering, flaps, layout, page.index, paper, given.margin ?? 10, options));
    const pages = options.backs ? fronts.flatMap((p) => [p, backOf(p)]).map((p, i) => ({ ...p, index: i })) : fronts;
    const asked = new Set(options.joins ?? []);
    const unjoined = pattern.islands.flatMap((i) => i.pieces.flatMap((p) => p.edges))
        .filter((e) => e.role !== 'fold' && asked.has(e.halfEdgeId)).map((e) => e.halfEdgeId);
    const edgeKeys = new Set<string>();
    for (const island of pattern.islands) for (const p of island.pieces) for (const e of p.edges) {
        const key = e.mateFaceIds[0] !== undefined ? seamKey(mesh, e.halfEdgeId, e.mateFaceIds[0]) : null;
        if (key) edgeKeys.add(key);
    }
    return { pattern, numbering, flaps, layout, scale, unjoined, edgeKeys, pages };
}

/**
 * {@link paperModel} for a caller holding the geometry behind the kernel
 * seam (the app's export actions): `null` when it is not a half-edge mesh.
 * @internal
 */
export function paperModelOf(geometry: unknown, faceIds?: readonly string[], options: PaperOptions = {}): PaperModel | null {
    return geometry instanceof HalfEdgeMesh ? paperModel(geometry, faceIds, options) : null;
}

/**
 * The build-sheet key (`PaperSeams.seamKey`) of edge `edgeId` of a mesh
 * behind the kernel seam: `null` unless it has a face on each side, the
 * edges a paper model can cut or hinge (ADR-112 D2, Mark Seam in 3D).
 * @internal
 */
export function paperEdgeKeyOf(geometry: unknown, edgeId: string): string | null {
    if (!(geometry instanceof HalfEdgeMesh)) return null;
    const h = geometry.halfEdges.get(edgeId);
    const mate = h?.twin?.face;
    return h?.face && mate && mate !== h.face ? seamKey(geometry, h.id, mate.id) : null;
}

function drawPage(
    mesh: HalfEdgeMesh,
    pattern: Pattern,
    numbering: PaperNumbering,
    flaps: PaperFlaps,
    layout: PaperLayout,
    index: number,
    paper: PaperSpec,
    paperMargin: number,
    options: PaperOptions,
): PageDrawing {
    const page = layout.pages[index];
    const margin = paper.margin ?? 10;
    const lines: PageLine[] = [];
    const texts: DrawnText[] = [];
    const threshold = options.foldThresholdDeg ?? 0;
    const showAngles = options.angles ?? true;

    // Seam ids and flaps by the half-edge they are on.
    const seamOf = new Map<string, number>();
    const seamKeyOf = new Map<string, { key: string; side: 0 | 1 }>();
    const halfAt = (r: EdgeRef) => pattern.islands[r.island].pieces[r.piece].edges[r.edge].halfEdgeId;
    // A run of glued edges (ADR-308): every edge is the seam's, its number goes on the middle one.
    for (const s of numbering.seams) (s.run ?? s.sides.map((r) => [r])).forEach((refs, i) => {
        for (const r of refs) seamKeyOf.set(halfAt(r), { key: s.key, side: i as 0 | 1 });
        seamOf.set(halfAt(longestOf(pattern, refs)), s.id);
    });
    const flapOn = new Map<string, (typeof flaps.flaps)[number]>();
    // The run's other edges on a flap's side: drawn by its tabs.
    const underFlap = new Set<string>();
    const seamByKey = new Map(numbering.seams.map((s) => [s.key, s]));
    for (const f of flaps.flaps) {
        flapOn.set(halfAt(f.side), f);
        const run = seamByKey.get(f.seamKey)?.run;
        if (run) for (const r of run[run[0][0] === f.side ? 0 : 1].slice(1)) underFlap.add(halfAt(r));
    }

    const fills: PageFill[] = [];
    const regions: Writable<PageDrawing['regions']> = [];
    for (const at of page.parts) {
        const island = pattern.islands[at.part];
        const map = (p: Point2) => toPage(p, at);
        const onPage: PageSimilarity = { scale: at.mmPerUnit, rotation: at.rotation, offset: at.offset };
        const curveOf = (e: PatternEdge): { curve: PageCurve } | Record<string, never> =>
            e.curve && e.curve.shape.kind !== 'line' && e.path.length > 2 ? { curve: transformPageCurve(e.curve.shape, onPage) } : {};
        const drawnFolds = new Set<string>();
        for (const piece of island.pieces) {
            const color = options.colors ?? true ? faceColor(mesh, piece.faceId) : null;
            const rings = piece.loops.map((ring) => ring.map(map));
            if (rings.length) regions.push({ faceId: piece.faceId, part: numbering.parts[at.part], rings });
            if (color && rings.length) fills.push({ faceId: piece.faceId, rings, color: color });
            if (piece.edges.length === 0) {
                for (const ring of piece.loops) lines.push({ layer: 'cut', points: [...ring, ring[0]].map(map) });
            }
            for (const edge of piece.edges) {
                const path = edge.path.map(map);
                if (edge.role === 'fold') {
                    const key = edge.mateFaceIds[0] !== undefined ? seamKey(mesh, edge.halfEdgeId, edge.mateFaceIds[0]) : null;
                    if (key && drawnFolds.has(key)) continue;
                    if (key) drawnFolds.add(key);
                    const deg = edge.foldDegrees;
                    if (deg !== undefined && Math.abs(deg) < threshold) continue;
                    const style = foldStyle(deg);
                    lines.push({
                        layer: style.kind === '' ? 'fold' : style.kind, points: path, ...curveOf(edge),
                        ...(deg !== undefined ? { degrees: deg } : {}), ...(key ? { edge: { key, role: 'fold' as const } } : {}),
                    });
                    if (showAngles && style.label) {
                        const label = alongText(path, style.label, ANGLE_MM, 1 / 5, -1);
                        if (label) texts.push({ kind: 'angle', ...label });
                    }
                    continue;
                }
                const flap = flapOn.get(edge.halfEdgeId);
                const seam = seamKeyOf.get(edge.halfEdgeId);
                if (underFlap.has(edge.halfEdgeId)) {
                    // Its part of the run is cut by the flap's tabs.
                } else if (flap) {
                    // The flap folds behind its piece: a mountain seen from the front.
                    // A curved seam's row of tabs: each folds on its chord, the
                    // notches between them cut.
                    for (const tab of flap.tabs) {
                        const o = tab.map(map);
                        lines.push({ layer: 'mountain', points: [o[0], o[1]], degrees: 180, flap: true, ...(seam ? { edge: { key: seam.key, role: 'flap' as const, side: seam.side } } : {}) });
                        lines.push({ layer: 'cut', points: [o[1], o[2], o[3], o[0]] });
                    }
                    for (const cut of flap.cuts ?? []) lines.push({ layer: 'cut', points: cut.map(map), ...(seam ? { edge: { key: seam.key, role: 'seam' as const, side: seam.side } } : {}) });
                } else {
                    lines.push({ layer: 'cut', points: path, ...curveOf(edge), ...(seam ? { edge: { key: seam.key, role: 'seam' as const, side: seam.side } } : {}) });
                }
                const id = seamOf.get(edge.halfEdgeId);
                if (id !== undefined && (options.edgeIds ?? true)) {
                    const label = alongText(path, String(id), EDGE_ID_MM, 1 / 3, insideSign(piece, edge.path));
                    if (label) texts.push({ kind: 'edge-id', ...label });
                }
            }
            for (const [a, b] of piece.scores) lines.push({ layer: 'score', points: [map(a), map(b)] });
        }
        if (options.partNumbers ?? true) {
            const label = partLabel(island.pieces, at, numbering.parts[at.part]);
            if (label) texts.push(label);
        }
    }

    const tile = page.tile;
    const clip = tile ? { x: margin, y: margin, width: page.width - 2 * margin, height: page.height - 2 * margin } : undefined;
    const overlap = paper.tileOverlap ?? 10;
    if (tile && clip) {
        // Where the next tile's paper lies over this one: line it up there.
        if (tile.column > 0) lines.push({ layer: 'guide', points: [[clip.x + overlap, clip.y], [clip.x + overlap, clip.y + clip.height]] });
        if (tile.row > 0) lines.push({ layer: 'guide', points: [[clip.x, clip.y + overlap], [clip.x + clip.width, clip.y + overlap]] });
    }
    if (options.registrationMarks) lines.push(...registrationMarks(page.width, page.height, paperMargin));
    const caption = tile
        ? `Page ${index + 1} of ${layout.pages.length} · part ${numbering.parts[tile.part]}, tile ${tile.row * tile.columnCount + tile.column + 1} of ${tile.columnCount * tile.rowCount} (row ${tile.row + 1}, column ${tile.column + 1})`
        : `Page ${index + 1} of ${layout.pages.length}`;
    texts.push({ kind: 'page', text: caption, at: [page.width / 2, paperMargin / 2], size: Math.min(PAGE_MM, paperMargin * 0.6), angle: 0 });
    return { index, width: page.width, height: page.height, ...(clip ? { clip } : {}), lines, texts: texts.map(pageText), fills, regions };
}

/** The longest of a run's edges on the pattern (by chord): where its number reads best. */
function longestOf(pattern: Pattern, refs: readonly EdgeRef[]): EdgeRef {
    const chord = (r: EdgeRef) => {
        const path = pattern.islands[r.island].pieces[r.piece].edges[r.edge].path;
        const [a, b] = [path[0], path[path.length - 1]];
        return hypot2(b[0] - a[0], b[1] - a[1]);
    };
    return refs.reduce((best, r) => (chord(r) > chord(best) ? r : best));
}

/**
 * A face's color as `#rrggbb`, or `null` when it has none or one this
 * does not read. Reads `#rgb`, `#rrggbb` (alpha dropped) and `rgb()` /
 * `rgba()`: the forms the app writes. The kernel takes no color class
 * from three (only its math types), so it reads them itself.
 */
function faceColor(mesh: HalfEdgeMesh, faceId: string): string | null {
    const raw: unknown = mesh.faces.get(faceId)?.color;
    // A loaded document may carry anything here.
    if (typeof raw !== 'string' || raw.length > 64) return null;
    const css = raw.trim().toLowerCase();
    if (!css) return null;
    const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    let m = /^#([0-9a-f]{3,4})$/.exec(css);
    if (m) return `#${[...m[1].slice(0, 3)].map((c) => c + c).join('')}`;
    m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(css);
    if (m) return `#${m[1]}`;
    m = /^rgba?\(\s*([\d.]+)(%?)[\s,]+([\d.]+)(%?)[\s,]+([\d.]+)(%?)/.exec(css);
    if (m) {
        const ch = (v: string, pct: string) => (pct ? (Number(v) * 255) / 100 : Number(v));
        if (![m[1], m[3], m[5]].every((v) => Number.isFinite(Number(v)))) return null;
        return `#${hex2(ch(m[1], m[2]))}${hex2(ch(m[3], m[4]))}${hex2(ch(m[5], m[6]))}`;
    }
    return null;
}

/**
 * The back of `front` for double-sided printing: its colors mirrored
 * across the page's vertical center (a long-edge flip), no lines or
 * numbers (they belong on the side that is cut and folded).
 */
function backOf(front: PageDrawing): PageDrawing {
    const w = front.width;
    const flip = (p: PagePoint): PagePoint => [w - p[0], p[1]];
    const clip = front.clip ? { ...front.clip, x: w - front.clip.x - front.clip.width } : undefined;
    const caption = front.texts.find((t) => t.kind === 'page');
    return {
        index: front.index, width: w, height: front.height, ...(clip ? { clip } : {}), backOf: front.index,
        lines: [], regions: [],
        texts: caption ? [{ ...caption, text: `Back of page ${front.index + 1}` }] : [],
        fills: front.fills.map((f) => ({ ...f, rings: f.rings.map((r) => r.map(flip).reverse()) })),
    };
}

/** Registration mark sizes, millimeters: the square's side, an L's arm and its thickness. */
const REGISTRATION_SQUARE_MM = 5;
const REGISTRATION_ARM_MM = 20;
const REGISTRATION_BAR_MM = 0.5;
/** How far inside the margin parts keep from the marks, millimeters. */
const REGISTRATION_CLEAR_MM = 10;

/**
 * Print-then-cut registration marks inside the margin: the solid square
 * top-left, an L at top-right and at bottom-left (the layout cutting
 * machines' print-and-cut modes look for).
 */
function registrationMarks(width: number, height: number, margin: number): PageLine[] {
    const rect = (x: number, y: number, w: number, h: number): PageLine => ({
        layer: 'registration', fill: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]],
    });
    const top = height - margin, right = width - margin;
    const s = REGISTRATION_SQUARE_MM, a = REGISTRATION_ARM_MM, t = REGISTRATION_BAR_MM;
    return [
        rect(margin, top - s, s, s),
        rect(right - a, top - t, a, t), rect(right - t, top - a, t, a),
        rect(margin, margin, a, t), rect(margin, margin, t, a),
    ];
}

/**
 * Text along a run at its middle, upright, offset to one side
 * (`side` +1 left of the run, −1 right) by most of its height; `null` on a
 * run too short for text of at least a millimeter.
 */
function alongText(
    path: readonly PagePoint[],
    text: string,
    maxSize: number,
    perLength: number,
    side: number,
): { text: string; at: PagePoint; size: number; angle: number } | null {
    let length = 0;
    for (let i = 1; i < path.length; i++) length += hypot2(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    const size = Math.min(maxSize, length * perLength);
    if (!(size >= MIN_TEXT_MM)) return null;
    // The point and direction at half the length.
    let acc = 0;
    for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        const l = hypot2(b[0] - a[0], b[1] - a[1]);
        if (acc + l >= length / 2 && l > 0) {
            const t = (length / 2 - acc) / l;
            const dx = (b[0] - a[0]) / l, dy = (b[1] - a[1]) / l;
            const off = size * 0.9 * side;
            const at: PagePoint = [a[0] + (b[0] - a[0]) * t - dy * off, a[1] + (b[1] - a[1]) * t + dx * off];
            let angle = Math.atan2(dy, dx);
            if (angle > Math.PI / 2) angle -= Math.PI;
            if (angle <= -Math.PI / 2) angle += Math.PI;
            return { text, at, size, angle };
        }
        acc += l;
    }
    return null;
}

/** Text smaller than this, millimeters, is left off. */
const MIN_TEXT_MM = 1;

/** +1 when the piece lies to the left of its edge's run on the page, −1 when to the right. */
function insideSign(piece: PatternPiece, path: readonly Point2[]): number {
    const a = path[0], b = path[path.length - 1];
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const len = hypot2(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
    const probe: Point2 = [mx + nx * len * PAPER_PROBE_REL, my + ny * len * PAPER_PROBE_REL];
    // Rotation keeps handedness, so the side in the pattern is the side on the page.
    return inLoops(piece.loops, probe) ? 1 : -1;
}

function inLoops(loops: readonly (readonly Point2[])[], p: Point2): boolean {
    let inside = false;
    for (const ring of loops) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i], b = ring[j];
            if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
        }
    }
    return inside;
}

/** The part's number, in its largest piece, upright. */
function partLabel(pieces: readonly PatternPiece[], at: PartPlacement, n: number): DrawnText | null {
    let best: PatternPiece | null = null, bestArea = 0;
    for (const p of pieces) {
        const a = Math.abs(ringArea(p.loops[0] ?? []));
        if (a > bestArea) { bestArea = a; best = p; }
    }
    if (!best) return null;
    const ring = best.loops[0];
    // The centroid, or the middle of the longest chord across if that is outside.
    let cx = 0, cy = 0, a2 = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        const c = p[0] * q[1] - q[0] * p[1];
        cx += (p[0] + q[0]) * c; cy += (p[1] + q[1]) * c; a2 += c;
    }
    let center: Point2 = a2 !== 0 ? [cx / (3 * a2), cy / (3 * a2)] : ring[0];
    if (!inLoops(best.loops, center)) center = ring.reduce<Point2>((m, p) => [m[0] + p[0] / ring.length, m[1] + p[1] / ring.length], [0, 0]);
    const sideMm = Math.sqrt(bestArea) * at.mmPerUnit;
    const size = Math.min(PART_MM, sideMm / 4);
    if (!(size >= MIN_TEXT_MM)) return null;
    return { kind: 'part', text: String(n), at: toPage(center, at), size, angle: 0 };
}

function ringArea(ring: readonly Point2[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        a += p[0] * q[1] - q[0] * p[1];
    }
    return a / 2;
}
