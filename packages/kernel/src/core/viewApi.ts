/**
 * View drawings (https://github.com/commonplace-technologies/kernel/issues/345): a model, or some of its faces, drawn from a
 * view direction as a vector page with hidden surfaces removed, in the
 * shape of a paper model's page, so `paperPageSvg`, `paperPagesPdf` and
 * the DXF package's `paperPageDxf` write it.
 */
import type { Model } from './Model';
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
import type { PlacedModel } from './kernelShapes';
import type { Point3 } from './half-edge/KernelQuery';
import type { Point2 } from './analysis/Unfolding';
import type { CurveDef } from './half-edge/KernelQueryGeometry';
import { curveDefOf } from './half-edge/KernelQueryGeometry';
import { canonical } from './half-edge/KernelQueryPick';
import { meshOf, meshOrNull } from './half-edge/ModelTable';
import { Matrix4, Vector2, Vector3 } from './math/linear';
import { ANGULAR_RESOLUTION, RESOLUTION_REL } from './math/tolerances/basis';
import { OWN_SIZE_DEVIATION } from './half-edge/RenderDeviation';
import { viewBasis } from './analysis/ViewGeometry';
import { projectMeshesToPlane, type ProjectableMeshItem, type ProjectedEntity } from './analysis/view/ProjectedEntities';
import { buildVisibilityTester } from './analysis/view/HiddenLine';
import type { CutConvention } from './analysis/view/CutConventions';
import type { ProjectionPlaneFrame } from './analysis/view/ProjectionPlaneFrame';
import { visibleFaces } from './analysis/view/VisibleFaces';
import { conicDef, sectionInFrame, type Section, type SectionPlane, type SectionStrip } from './sectionApi';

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
export function viewDrawing(scene: Model | readonly ViewBodyImpl[], options: ViewDrawingOptionsImpl): ViewDrawingImpl {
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


// ─── view: the lines and faces seen from a direction ────────────────

/**
 * The options of {@link view}.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ViewOptions {
    /** The direction the eye looks along: `[0, 0, -1]` looks straight down (a plan), `[0, 1, 0]` along `+Y`. Need not be unit length; must not be zero. */
    readonly direction: Point3;
    /**
     * A plane to cut at, facing the eye: only what lies beyond it is seen,
     * and its {@link Section} is returned. Its normal must lie along
     * `direction` (either way).
     */
    readonly cut?: SectionPlane;
    /** How far past the cut to look, along `direction`: a section's far limit. Needs `cut`. */
    readonly beyond?: number;
    /** Keep only this strip of the view, in its `u` (right) and `v` (up): a stepped section is built from straight runs this way. */
    readonly within?: SectionStrip;
}

/**
 * The axes of a {@link View}: a point `p` lands at `u = p · right`,
 * `v = p · up`, and lies `p · forward` along the view.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ViewFrame {
    /** Unit, to the eye's right: horizontal where it can be. */
    readonly right: Point3;
    /** Unit, up the view: `Z` up where it can be, `Y` looking straight up or down. */
    readonly up: Point3;
    /** Unit, the direction looked along. */
    readonly forward: Point3;
}

/**
 * The part every {@link ViewLine} shares.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ViewLineBase {
    /** Which body, by its index in what was given (0 for a single model). */
    readonly body: number;
    /** Whether something lies in front of this piece. */
    readonly hidden: boolean;
    /**
     * The exact curve the piece lies on, world space: for a straight piece
     * the piece itself; for a curved edge, the whole edge's curve, in the
     * definitions `query(model).edgeCurve` hands out; for a curved
     * silhouette, `{ kind: 'on-surface', curve: 'silhouette' }`.
     */
    readonly curve: CurveDef;
    /** The piece, `[u, v]` in the frame, sampled within the curve's render deviation. */
    readonly points: readonly Point2[];
    /** The piece's nearest and farthest distance along `forward`, nearest first. */
    readonly depth: readonly [number, number];
}

/**
 * One piece of a line seen in a {@link View}: a stretch of an edge, or of
 * a silhouette (where a curved face turns away from the eye), wholly
 * visible or wholly hidden.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ViewLine =
    | (ViewLineBase & {
        /** A stretch of an edge. */
        readonly kind: 'edge';
        /** The edge. */
        readonly edgeId: string;
    })
    | (ViewLineBase & {
        /** Where a curved face turns away from the eye. */
        readonly kind: 'silhouette';
        /** The face. */
        readonly faceId: string;
    });

/**
 * Where one face shows in a {@link View}: one region of it, in front of
 * everything else there. A face seen in two places gives two.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface VisibleFace {
    /** Which body, by its index in what was given. */
    readonly body: number;
    /** The face. */
    readonly faceId: string;
    /** The region's outer boundary, `[u, v]`, counter-clockwise. */
    readonly outline: readonly Point2[];
    /** The holes in it, clockwise. */
    readonly holes: readonly (readonly Point2[])[];
    /** The region's area, in the view. */
    readonly area: number;
    /** The point of the region farthest from its edge: where a label fits best. */
    readonly at: Point2;
    /** That distance: how large a label fits there. */
    readonly clearance: number;
}

/**
 * What a {@link View} could not check exactly (see {@link View.unchecked}).
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ViewUnchecked {
    /** Bodies that hide nothing, because they could not be triangulated. */
    readonly bodies: readonly number[];
    /** Curved faces whose true surface could not be read: their triangles decide what they hide, within their chord deviation. */
    readonly faces: readonly {
        /** Which body, by its index in what was given. */
        readonly body: number;
        /** The face. */
        readonly faceId: string;
    }[];
}

/**
 * What {@link view} returns.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface View {
    /** The axes the points are written in. */
    readonly frame: ViewFrame;
    /** Every piece of every edge and silhouette seen, visible or hidden. */
    readonly lines: readonly ViewLine[];
    /** Where each face shows. */
    readonly faces: readonly VisibleFace[];
    /** The section at the cut, in the view's own `(u, v)`: present when `cut` is given. */
    readonly section?: Section;
    /** What hides lines without the exact test. Both lists empty when every answer is exact. */
    readonly unchecked: ViewUnchecked;
}

const finite3 = (p: unknown): p is Point3 =>
    Array.isArray(p) && p.length === 3 && p.every((x) => typeof x === 'number' && Number.isFinite(x));
const range2 = (r: unknown): boolean =>
    r === undefined || (Array.isArray(r) && r.length === 2 && r.every((x) => typeof x === 'number' && Number.isFinite(x)) && r[0] <= r[1]);
const vec = (p: Vector3): Point3 => [p.x + 0, p.y + 0, p.z + 0];

/**
 * The view of some models from a direction: every piece of every edge and
 * silhouette, each visible or hidden, and where each face shows, as
 * geometry in the view's own 2D frame, in model units. With `cut`, only
 * what lies beyond the plane is seen, its poché hides what is behind it,
 * and its {@link section} is returned in the same frame: a plan or a
 * section drawing's geometry. Pages, pens and styles are the host's.
 *
 * Which parts of a line are hidden is decided exactly: each break lies on
 * the line where an occluder's outline crosses it, and a curved face's
 * true surface decides what it hides (where it cannot, `unchecked` says
 * so). The faces' regions are found from their triangles, within their
 * render deviation.
 *
 * An edge seen end-on (a point in the view) is left out. Pass one model,
 * or several placed models. Reads the models; changes nothing.
 *
 * @throws TypeError when `direction` is not three finite numbers or is zero; when `cut` is not a plane facing along `direction`; when `beyond` is given without `cut` or is not more than 0; when a `within` range is not two finite numbers, lower first.
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function view(scene: Model | readonly PlacedModel[], options: ViewOptions): View {
    const { direction, cut, beyond, within } = options ?? ({} as ViewOptions);
    if (!finite3(direction) || !direction.some((x) => x !== 0)) throw new TypeError('view: direction is three finite numbers, not all zero.');
    const { right, up, forward } = viewBasis(direction);
    const f = new Vector3(...forward);
    let cutDepth: number | null = null;
    if (cut !== undefined) {
        if (!cut || !finite3(cut.origin) || !finite3(cut.normal)) throw new TypeError('view: cut is { origin, normal }, each three finite numbers.');
        const n = new Vector3(...cut.normal);
        const len = n.length();
        if (!(len > 0) || n.clone().cross(f).length() > ANGULAR_RESOLUTION * len) throw new TypeError('view: the cut\'s normal must lie along direction.');
        cutDepth = new Vector3(...cut.origin).dot(f);
    }
    if (beyond !== undefined && (cutDepth === null || !(typeof beyond === 'number' && Number.isFinite(beyond) && beyond > 0))) {
        throw new TypeError('view: beyond needs a cut, and is a distance more than 0.');
    }
    if (within !== undefined && (!within || !range2(within.u) || !range2(within.v))) throw new TypeError('view: within.u and within.v are each [lower, upper].');

    const single = meshOrNull(scene);
    const bodies = single ? [{ mesh: single, matrix: undefined as ArrayLike<number> | undefined }]
        : (scene as readonly PlacedModel[]).map((p) => ({ mesh: meshOf(p.model), matrix: p.matrix }));
    const items: ProjectableMeshItem[] = bodies.map((b, i) => ({
        mesh: b.mesh, worldMatrix: b.matrix ? new Matrix4().fromArray(Array.from(b.matrix)) : new Matrix4(), path: [`${i}`],
    }));
    // The pass's frame: origin at the world's, n toward the eye.
    const n = f.clone().negate();
    const frame: ProjectionPlaneFrame = { O: [0, 0, 0], u: [...right], v: [...up], n: [n.x + 0, n.y + 0, n.z + 0] };
    const convention: CutConvention = cutDepth === null
        ? { kind: 'range', cutAt: Infinity, near: null, far: null }
        : { kind: 'range', cutAt: -cutDepth, near: 0, far: beyond ?? null };

    const section = cutDepth === null ? undefined : sectionInFrame(
        scene, { origin: f.clone().multiplyScalar(cutDepth), x: new Vector3(...right), y: new Vector3(...up), z: n },
        within ? { within } : {});
    const caps: ProjectedEntity[] = (section?.regions ?? []).map((r, k) => ({
        id: `pe:cap:${k}`, kind: 'cut-fill', sourceId: '', sourceType: 'face', cutClass: 'cut', exact: false,
        points: r.outline.points.map(([x, y]) => new Vector2(x, y)), holes: r.holes.map((h) => h.points.map(([x, y]) => new Vector2(x, y))),
    }));
    const tester = buildVisibilityTester(items, frame, convention, [], caps);
    const records = projectMeshesToPlane(items, frame, convention, tester, OWN_SIZE_DEVIATION, true);

    // A line shorter than this in the view is an edge seen end-on: a point, left out.
    // The view's extent, not its distance from the origin: a model far from the origin keeps its tolerance.
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const r of records) {
        for (const p of r.points) {
            lo = [Math.min(lo[0], p.x), Math.min(lo[1], p.y)];
            hi = [Math.max(hi[0], p.x), Math.max(hi[1], p.y)];
        }
    }
    const tiny = RESOLUTION_REL * Math.max(hi[0] - lo[0], hi[1] - lo[1], 0);
    const lines: ViewLine[] = [];
    for (const r of records) {
        if ((r.kind !== 'edge' && r.kind !== 'silhouette') || !r.world || !r.placedId) continue;
        const body = Number(r.placedId.slice(0, r.placedId.indexOf('#')));
        const hidden = r.cutClass === 'occluded';
        for (const piece of clipToStrip(r.points.map((p) => [p.x + 0, p.y + 0] as Point2), r.world, within)) {
            if (endOn(piece.points, tiny)) continue;
            const depths = piece.world.map((p) => p.dot(f));
            const depth: [number, number] = [Math.min(...depths), Math.max(...depths)];
            const straight = r.exact && piece.world.length === 2;
            const line: CurveDef | null = straight ? { kind: 'line', start: vec(piece.world[0]), end: vec(piece.world[1]) } : null;
            if (r.kind === 'silhouette') {
                lines.push({ kind: 'silhouette', faceId: r.sourceId, body, hidden, curve: line ?? { kind: 'on-surface', curve: 'silhouette' }, points: piece.points, depth });
                continue;
            }
            const he = bodies[body].mesh.halfEdges.get(r.sourceId);
            if (!he) continue;
            const own = line ?? placedCurve(curveDefOf(he), items[body].worldMatrix) ?? { kind: 'on-surface', curve: he.curve.type };
            lines.push({ kind: 'edge', edgeId: canonical(he).id, body, hidden, curve: own, points: piece.points, depth });
        }
    }

    const faces = visibleFaces(bodies, { right, up, forward }, {
        ...(cutDepth !== null ? { from: cutDepth } : {}),
        ...(cutDepth !== null && beyond !== undefined ? { to: cutDepth + beyond } : {}),
        ...(within?.u ? { u: within.u } : {}),
        ...(within?.v ? { v: within.v } : {}),
    }, (section?.regions ?? []).map((r) => [r.outline.points, ...r.holes.map((h) => h.points)]));

    const unchecked: ViewUnchecked = {
        bodies: [...tester.unchecked.items],
        faces: tester.unchecked.faces.map((x) => ({ body: x.item, faceId: x.faceId })),
    };
    const plain = (p: Point3): Point3 => [p[0] + 0, p[1] + 0, p[2] + 0];
    return { frame: { right: plain(right), up: plain(up), forward: plain(forward) }, lines, faces, ...(section ? { section } : {}), unchecked };
}

/** Whether a piece stays within `tiny` of its first point: an edge seen end-on. */
function endOn(points: readonly Point2[], tiny: number): boolean {
    const [x0, y0] = points[0];
    return points.every(([x, y]) => Math.abs(x - x0) <= tiny && Math.abs(y - y0) <= tiny);
}

/** A polyline (2D, with its world points) clipped to the strip: the pieces inside it. */
function clipToStrip(points: Point2[], world: Vector3[], strip: SectionStrip | undefined): { points: Point2[]; world: Vector3[] }[] {
    if (!strip || (!strip.u && !strip.v)) return [{ points, world }];
    let pieces = [{ points, world }];
    const bounds: ((p: Point2) => number)[] = [];
    if (strip.u) { const [a, b] = strip.u; bounds.push((p) => p[0] - a, (p) => b - p[0]); }
    if (strip.v) { const [a, b] = strip.v; bounds.push((p) => p[1] - a, (p) => b - p[1]); }
    for (const g of bounds) {
        const next: { points: Point2[]; world: Vector3[] }[] = [];
        for (const piece of pieces) {
            let cur: { points: Point2[]; world: Vector3[] } | null = null;
            for (let i = 0; i < piece.points.length; i++) {
                const p = piece.points[i], gp = g(p);
                if (i > 0) {
                    const q = piece.points[i - 1], gq = g(q);
                    if ((gq >= 0) !== (gp >= 0) && gq !== 0 && gp !== 0) {
                        const t = gq / (gq - gp);
                        const at: Point2 = [q[0] + t * (p[0] - q[0]), q[1] + t * (p[1] - q[1])];
                        const w = piece.world[i - 1].clone().lerp(piece.world[i], t);
                        if (cur) { cur.points.push(at); cur.world.push(w); next.push(cur); cur = null; } else cur = { points: [at], world: [w] };
                    }
                }
                if (gp >= 0) {
                    if (!cur) cur = { points: [], world: [] };
                    cur.points.push(p); cur.world.push(piece.world[i]);
                } else if (cur) { next.push(cur); cur = null; }
            }
            if (cur) next.push(cur);
        }
        pieces = next.filter((x) => x.points.length >= 2);
    }
    return pieces;
}

const toRadians = (degrees: number): number => degrees * Math.PI / 180;

/** A curve moved by a placement: an arc under a placement that is not a similarity becomes an elliptical arc. */
function placedCurve(def: CurveDef | null, m: Matrix4): CurveDef | null {
    if (!def) return null;
    const at = (p: Point3) => vec(new Vector3(...p).applyMatrix4(m));
    const e = m.elements;
    const along = (p: Point3) => new Vector3(
        e[0] * p[0] + e[4] * p[1] + e[8] * p[2], e[1] * p[0] + e[5] * p[1] + e[9] * p[2], e[2] * p[0] + e[6] * p[1] + e[10] * p[2]);
    switch (def.kind) {
        case 'line': return { kind: 'line', start: at(def.start), end: at(def.end) };
        case 'bezier': return { kind: 'bezier', controls: def.controls.map(at), ...(def.weights ? { weights: [...def.weights] } : {}) };
        case 'arc': {
            const ref = new Vector3(...def.refAxis).multiplyScalar(def.radius);
            const side = new Vector3(...def.normal).cross(new Vector3(...def.refAxis)).multiplyScalar(def.radius);
            return conicDef({
                center: new Vector3(...at(def.center)), axisU: along(vec(ref)), axisV: along(vec(side)),
                startAngle: toRadians(def.startDegrees), sweepAngle: toRadians(def.sweepDegrees),
            });
        }
        case 'ellipse': return conicDef({
            center: new Vector3(...at(def.center)), axisU: along(def.axisU), axisV: along(def.axisV),
            startAngle: toRadians(def.startDegrees), sweepAngle: toRadians(def.sweepDegrees),
        });
        default: return def;
    }
}
