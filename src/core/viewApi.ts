/**
 * View drawings (https://github.com/commonplace-technologies/kernel/issues/345): a model, or some of its faces, drawn from a
 * view direction as a vector page with hidden surfaces removed, in the
 * shape of a paper model's page, so `paperPageSVG`, `paperPagesPDF` and
 * the DXF package's `paperPageDxf` write it.
 */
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
 * curved faces as lines (hidden edges dashed if asked), and, with
 * `faceColors` or `shading`, each face's visible region filled. Fills
 * never overlap, so they need no painting order. Pass one mesh, or
 * several bodies for an assembly view. Write the page with
 * {@link paperPageSVG}, {@link paperPagesPDF} or the DXF package's
 * `paperPageDxf`. Reads the meshes; changes nothing.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function viewDrawing(scene: HalfEdgeMesh | readonly ViewBodyImpl[], options: ViewDrawingOptionsImpl): ViewDrawingImpl {
    return viewDrawingImpl(scene, options);
}

/**
 * Pages (a {@link paperModel}'s, {@link viewDrawing}s, or both) as one
 * PDF, returned as a string of single-byte characters (write it as
 * Latin-1).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperPagesPDF(pages: readonly PageDrawingImpl[], title?: string): string {
    return pagesPDF(pages, title);
}
