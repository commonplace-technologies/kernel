/**
 * View drawings (https://github.com/commonplace-technologies/kernel/issues/345): a model, or some of its faces, drawn from a
 * view direction as a vector page with hidden surfaces removed, in the
 * shape of a paper model's page, so `paperPageSvg`, `paperPagesPdf` and
 * the DXF package's `paperPageDxf` write it.
 */
import type { Model } from './Model';
import { meshOrNull } from './half-edge/ModelTable';
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import type { PageDrawing as PageDrawingImpl } from './analysis/PaperCraft';
import { pagesPDF } from './analysis/PaperOutput';
import {
    viewDrawing as viewDrawingImpl,
    type ViewBody as ViewBodyImpl,
    type ViewDrawing as ViewDrawingImpl,
    type ViewDrawingOptions as ViewDrawingOptionsImpl,
    type ViewFace as ViewFaceImpl,
} from './analysis/ViewDrawing';
import { VIEW_STYLES, type ViewStyle as ViewStyleImpl, type ViewStyleName as ViewStyleNameImpl } from './analysis/ViewStyles';

/**
 * One page drawn, in millimeters, `y` up: lines on layers, text, fills
 * and the regions a pointer picks. A {@link paperModel}'s pages and a
 * {@link viewDrawing} are both pages.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PageDrawing = PageDrawingImpl;

/**
 * One body of a {@link viewDrawing}: a mesh, which of its faces to draw
 * (all by default), which to draw muted, and where it is placed.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ViewBody = ViewBodyImpl;

/**
 * The options of {@link viewDrawing}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ViewDrawingOptions = ViewDrawingOptionsImpl;

/**
 * Where one face shows in a {@link viewDrawing}: a point well inside its
 * largest visible region (where a label goes), how far that point is from
 * the region's edge, and the visible area.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ViewFace = ViewFaceImpl;

/**
 * What {@link viewDrawing} returns: a page, where each face shows, and
 * the projection from model to page.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ViewDrawing = ViewDrawingImpl;

/**
 * A model, or some of its faces, drawn from a view direction as a vector
 * page: hidden surfaces removed, visible edges and the silhouettes of
 * curved faces as lines (hidden edges dashed if asked), and each face's
 * visible region filled, in one of the House display styles
 * ({@link viewStyles}) or a style of your own. Fills never overlap, so
 * they need no painting order. Pass one mesh, or
 * several bodies for an assembly view. Write the page with
 * {@link paperPageSvg}, {@link paperPagesPdf} or the DXF package's
 * `paperPageDxf`. Reads the meshes; changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function viewDrawing(scene: Model | HalfEdgeMesh | readonly ViewBodyImpl[], options: ViewDrawingOptionsImpl): ViewDrawingImpl {
    return viewDrawingImpl(meshOrNull(scene) ?? scene as readonly ViewBodyImpl[], options);
}

/**
 * How a {@link viewDrawing} looks: pens in paper millimeters (or a
 * hairline), ink, faces (paper, their own color, or none), hidden edges,
 * and the hand-drawn wobble or widened line ends.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ViewStyle = ViewStyleImpl;

/**
 * A built-in {@link ViewStyle}'s name: `'technical'`, `'sketching'`,
 * `'cad'` or `'diagrammatic'`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ViewStyleName = ViewStyleNameImpl;

/**
 * The built-in view styles, the Commonplace House Style's display
 * styles: Technical (black ink at ISO 128 pens, line ends widened, paper
 * faces), Sketching (the same, drawn by hand), CAD (hairlines, each body
 * its own color) and Diagrammatic (heavier outlines over each face's own
 * color, unlit). Frozen: copy one to change it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const viewStyles: Readonly<Record<ViewStyleNameImpl, ViewStyleImpl>> = VIEW_STYLES;

/**
 * Pages (a {@link paperModel}'s, {@link viewDrawing}s, or both) as one
 * PDF, returned as a string of single-byte characters (write it as
 * Latin-1).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperPagesPdf(pages: readonly PageDrawingImpl[], title?: string): string {
    return pagesPDF(pages, title);
}

/**
 * {@link paperPagesPdf}'s earlier name, kept until 0.2.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const paperPagesPDF = paperPagesPdf;
