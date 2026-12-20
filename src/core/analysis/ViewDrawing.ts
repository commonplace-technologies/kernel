/**
 * A view drawing: a model, or some of its faces, drawn from a view
 * direction as a vector page (`PageDrawing`), so the paper model's writers
 * (`PaperOutput` SVG and PDF, `paperDxf`) write it unchanged.
 *
 * Hidden surfaces are removed in object space, by a planar arrangement
 * and point location rather than a depth buffer:
 *
 * 1. The faces are tessellated at a chord deviation set on the PAPER (a
 *    twentieth of a millimeter by default), and projected along the view.
 * 2. Every line across which the front surface can change goes into one
 *    `Arrangement2D`: the faces' edges, the contours of curved faces (the
 *    tessellation edges where the surface turns from facing the viewer to
 *    facing away) and, when shading, the lines where a curved face's shade
 *    steps. The arrangement splits them at every crossing.
 * 3. Each cell of the arrangement has one front surface, found at an
 *    interior point by casting a ray along the view (`FrontGrid`). Each
 *    piece of line is visible when nothing lies in front of it at its
 *    midpoint, its own faces left out.
 * 4. Cells with the same face (and shade) are dissolved into one region by
 *    a second arrangement of only the lines between different faces, so a
 *    fill follows the face, not its triangles, and fills never overlap: no
 *    painter's order.
 *
 * Lines are drawn as the curves they are where that is known: a visible
 * stretch of a circle or ellipse edge is an elliptic arc on the page, and
 * the silhouette of a developable face (cylinder, cone, developable
 * sweep) is its exact ruling (`ViewSilhouette.ts`). Other silhouettes and
 * curved edges are polylines within the chord deviation.
 *
 * Headless and pure: reads the meshes, never changes them.
 * @internal
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelTessellation, type TessellationFrame } from '../half-edge/KernelTessellation';
import { Arrangement2D, interiorPoint, type Cell } from '../arrangement/Arrangement2D';
import type { PageDrawing, PageFill, PageLine, PagePen, PaperLayer } from './PaperCraft';
import { pageEllipse, type PageCurve, type PagePoint } from './PageCurves';
import type { Point3 } from '../half-edge/KernelQuery';
import type { Point2 } from './Unfolding';
import { FrontGrid, Placement, poleOfInaccessibility, viewBasis, viewDot, type ViewVec } from './ViewGeometry';
import { silhouetteRulings } from './ViewSilhouette';
import { dashedPattern, endFlare, PAPER_FACE_FLOOR, VIEW_STYLES, wobbleLine, type ViewStyle, type ViewStyleName } from './ViewStyles';
import { hypot2, hypot3 } from '../math/hypot';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL, RESOLUTION_REL } from '../math/tolerances/basis';
import { placedMesh, type Body } from '../kernelShapes';
import type { Model } from '../Model';
import type { Writable } from '../math/Writable';

export type { ViewVec } from './ViewGeometry';

/**
 * One model of a view (a placed model), and which of its faces to draw.
 * Give `model`, or, until 0.3.0, `mesh`.
 * @internal
 */
export interface ViewBody {
    /** The model, in its own frame. */
    readonly model?: Model;
    /**
     * The model's mesh, for a body of the older shape.
     * @deprecated Give `model`; this field goes in 0.3.0.
     */
    readonly mesh?: HalfEdgeMesh;
    /** Where the model stands: a column-major 4 × 4 affine matrix. Where it is when left out. */
    readonly matrix?: ArrayLike<number>;
    /** Faces drawn; every face when omitted (and `ghostFaceIds` is too). Faces not listed are left out and hide nothing. */
    readonly faceIds?: readonly string[];
    /** Faces drawn muted (gray lines, a gray fill) that still hide what is behind them. */
    readonly ghostFaceIds?: readonly string[];
    /** Every face of this body drawn muted. */
    readonly ghost?: boolean;
    /** The body's color as `#rrggbb`: its lines' ink under a style that inks each body its own color (CAD). */
    readonly color?: string;
}

/**
 * The options of {@link viewDrawing}.
 * @internal
 */
export interface ViewDrawingOptions {
    /** The direction the camera looks (Z up), as the kernel MCP server's named views: `[-1, 1, -0.8]` is its `iso`. */
    readonly direction: Point3;
    /** One mesh's faces to draw (with a single mesh); see {@link ViewBody.faceIds}. */
    readonly faceIds?: readonly string[];
    /** One mesh's muted faces (with a single mesh); see {@link ViewBody.ghostFaceIds}. */
    readonly ghostFaceIds?: readonly string[];
    /** The page, millimeters; the drawing is fitted into it inside `margin` (default 10). Default A4 landscape. */
    readonly page?: {
        /** The page's width, in millimeters. */
        readonly width: number;
        /** The page's height, in millimeters. */
        readonly height: number;
        /** The unprinted border, in millimeters. Default 10. */
        readonly margin?: number;
    };
    /** Millimeters on the paper per model unit, in place of fitting; centered on the page. */
    readonly scale?: number;
    /** How it looks: a built-in style's name (default `'technical'`), or a style of your own (`ViewStyles.ts`). */
    readonly style?: ViewStyleName | ViewStyle;
    /** Hidden edges left out, or drawn dashed on the `hidden` layer; default the style's. */
    readonly hidden?: 'omit' | 'dashed';
    /** A face's own color as `#rrggbb`, or `null` for none (paper): what a style with `faces: 'authored'` fills it with. */
    readonly faceColors?: (faceId: string, body: number) => string | null;
    /** Largest chord deviation of curves and curved faces on the paper, millimeters. Default 0.05. */
    readonly deviation?: number;
}

/**
 * Where one face shows on the page.
 * @internal
 */
export interface ViewFace {
    /** The index of the body the face is on. */
    readonly body: number;
    /** The face's id. */
    readonly faceId: string;
    /** Whether the face is drawn muted. */
    readonly ghost: boolean;
    /** The point of its largest visible region farthest from that region's edge: where a label fits best. */
    readonly at: Point2;
    /** That distance, millimeters: how large a label fits there. */
    readonly clearance: number;
    /** Visible area, square millimeters. */
    readonly area: number;
}

/**
 * A view drawing: a page, plus where each face shows and the projection.
 * @internal
 */
export interface ViewDrawing extends PageDrawing {
    /** Where each face shows. */
    readonly faces: readonly ViewFace[];
    /** A model point `p` lands on the page at `origin + scale · (p · right, p · up)`; `forward` is the depth. */
    readonly view: {
        /** The unit model direction that is right on the page. */
        readonly right: Point3;
        /** The unit model direction that is up on the page. */
        readonly up: Point3;
        /** The unit direction the view looks along. */
        readonly forward: Point3;
        /** Millimeters on the page per model unit. */
        readonly scale: number;
        /** Where the model origin lands on the page, in millimeters. */
        readonly origin: Point2;
    };
}

const DEFAULT_PAGE = { width: 297, height: 210, margin: 10 };
const DEFAULT_DEVIATION_MM = 0.05;
/** Steps a paper face's light is drawn in. */
const PAPER_SHADES = 4;
/** Each fill stroked this wide in its own color (`PageDrawing.fillBleed`): under the 0.25 mm lines at a face's edge. */
const FILL_BLEED_MM = 0.1;
/** Toward the light, in camera axes (right, up, forward): up and left of the viewer, as the MCP server's pictures. */
const LIGHT: ViewVec = (() => {
    const l = hypot3(-0.35, 0.5, -1);
    return [-0.35 / l, 0.5 / l, -1 / l];
})();
/** How far a muted (ghost) face's fill is taken toward the paper. */
const GHOST_FADE = 0.6;

type Role = 'drawn' | 'ghost';

interface Seg {
    a: number;
    b: number;
    /** `edge`: a model edge; `contour`: a curved face turning away; `band`: a shade step; `bound`: a face's outline no edge covers. */
    kind: 'edge' | 'contour' | 'band' | 'bound';
    /** A model edge drawn as a line (not soft, not a closed band's seam). */
    drawable: boolean;
    /** The model edge (index into `edges`) or contour face (index into `faces`). */
    ref: number;
    role: Role;
}

interface FaceRec {
    body: number;
    face: Face;
    role: Role;
    color: string | null;
}

interface EdgeRec {
    body: number;
    id: string;
    role: Role;
    /** Canonical vertices along the edge, start to end. */
    vids: number[];
    /** Drawn as a line: not soft, and not a closed band's seam. */
    drawable: boolean;
}

/** A drawn piece of line: a fragment of the arrangement, its layer and the line it continues. */
interface Piece {
    frag: number;
    layer: PaperLayer;
    chain: string;
    seg: number;
}

const RANK: Partial<Record<PaperLayer, number>> = { visible: 4, silhouette: 3, ghost: 2, hidden: 1 };

/**
 * Draw `bodies` along `options.direction` (see the module comment).
 * @internal
 */
export function viewDrawing(scene: HalfEdgeMesh | readonly ViewBody[], options: ViewDrawingOptions): ViewDrawing {
    const bodies: readonly (ViewBody & Body)[] = Array.isArray(scene)
        ? (scene as readonly ViewBody[]).map((b) => ({ ...b, mesh: placedMesh(b as Body) }))
        : [{ mesh: scene as HalfEdgeMesh, faceIds: options.faceIds, ghostFaceIds: options.ghostFaceIds }];
    const { right, up, forward } = viewBasis(options.direction);
    const placements = bodies.map((b) => new Placement(b.matrix));
    const page = options.page ? { margin: DEFAULT_PAGE.margin, ...options.page } : DEFAULT_PAGE;
    const deviation = options.deviation && options.deviation > 0 ? options.deviation : DEFAULT_DEVIATION_MM;
    const style: ViewStyle = typeof options.style === 'object' && options.style ? options.style
        : VIEW_STYLES[(typeof options.style === 'string' && options.style in VIEW_STYLES ? options.style : 'technical') as ViewStyleName];
    const hiddenShown = (options.hidden ?? style.hidden) === 'dashed';
    const paperFaces = style.faces === 'paper';
    const shades = paperFaces ? PAPER_SHADES : 0;
    const fillsOn = style.faces !== 'none';

    // Which faces each body draws, and how.
    const roleOf = bodies.map((b) => {
        const drawn = b.faceIds ? new Set(b.faceIds) : null;
        const ghost = new Set(b.ghostFaceIds ?? []);
        const all = !b.faceIds && !b.ghostFaceIds;
        return (faceId: string): Role | null => {
            if (ghost.has(faceId)) return 'ghost';
            if (all || drawn?.has(faceId)) return b.ghost ? 'ghost' : 'drawn';
            return null;
        };
    });

    // A first look at the extents, at the tessellation's own deviation, to set the scale.
    const coarse = bodies.map((b) => kernelTessellation(b.mesh).frame({ curvature: false, faceDebug: false }));
    const box = extents(coarse, roleOf, placements, right, up);
    const emptyView = { right, up, forward, scale: options.scale ?? 1, origin: [page.width / 2, page.height / 2] as PagePoint };
    if (!box) return { ...emptyPage(page), faces: [], view: emptyView };
    const spanX = box.maxX - box.minX, spanY = box.maxY - box.minY;
    const scale = options.scale && options.scale > 0
        ? options.scale
        : Math.min((page.width - 2 * page.margin) / (spanX || 1), (page.height - 2 * page.margin) / (spanY || 1));
    const origin: PagePoint = [page.width / 2 - scale * (box.minX + spanX / 2), page.height / 2 - scale * (box.minY + spanY / 2)];
    // The frame never draws coarser than 1000 · linear: linear from the deviation wanted on the paper.
    const linear = deviation / scale / 1000;
    const frames = bodies.map((b) => kernelTessellation(b.mesh).frame({ curvature: false, faceDebug: false, linear }));

    // ── Canonical vertices: an edge's float64 points first, then the faces' float32 corners welded onto them.
    const vx: number[] = [], vy: number[] = [], vd: number[] = [];
    const p3: number[] = [];
    const vidOf = new Map<string, number>();
    const vertex = (body: number, x: number, y: number, z: number): number => {
        const key = `${body}:${Math.fround(x)},${Math.fround(y)},${Math.fround(z)}`;
        let id = vidOf.get(key);
        if (id === undefined) {
            id = vd.length;
            vidOf.set(key, id);
            const p = placements[body].point(x, y, z);
            vx.push(origin[0] + scale * viewDot(p, right));
            vy.push(origin[1] + scale * viewDot(p, up));
            vd.push(viewDot(p, forward));
            p3.push(p[0], p[1], p[2]);
        }
        return id;
    };

    /** A point on the page with no model vertex (a shade step's end). */
    const pagePoint = (x: number, y: number, d: number): number => {
        vx.push(x); vy.push(y); vd.push(d); p3.push(0, 0, 0);
        return vd.length - 1;
    };

    const faces: FaceRec[] = [];
    const edges: EdgeRec[] = [];
    frames.forEach((frame, body) => {
        const mesh = bodies[body].mesh;
        for (const e of frame.edges) {
            const he = mesh.halfEdges.get(e.id);
            if (!he) continue;
            const sides = [he.face, he.twin?.face ?? null];
            const roles = sides.map((f) => (f ? roleOf[body](f.id) : null));
            // A wire (no face on either side) is drawn with a body drawn whole.
            const wire = !sides[0] && !sides[1] && !bodies[body].faceIds && !bodies[body].ghostFaceIds;
            const role: Role | null = roles.includes('drawn') ? 'drawn' : roles.includes('ghost') ? 'ghost'
                : wire ? (bodies[body].ghost ? 'ghost' : 'drawn') : null;
            if (!role) continue;
            const vids: number[] = [];
            for (let k = 0; k + 2 < e.points.length; k += 3) {
                const v = vertex(body, e.points[k], e.points[k + 1], e.points[k + 2]);
                if (vids[vids.length - 1] !== v) vids.push(v);
            }
            const seam = !!sides[0] && sides[0] === sides[1] && (sides[0].surface?.kind ?? 'planar') !== 'planar';
            edges.push({ body, id: e.id, role, vids, drawable: !e.soft && !seam });
        }
    });

    // ── Triangles: corners, face, facing and shade step.
    const triV: number[] = [];
    const triFace: number[] = [];
    const triFacing: number[] = [];
    /** Light at each corner, 0..1 (three a triangle). */
    const triLight: number[] = [];
    frames.forEach((frame, body) => {
        const mesh = bodies[body].mesh;
        for (const f of frame.faces) {
            const role = roleOf[body](f.face.id);
            const face = mesh.faces.get(f.face.id);
            if (!role || !face) continue;
            const fi = faces.length;
            const own = !paperFaces && options.faceColors ? options.faceColors(f.face.id, body) : null;
            const color = channels(own ?? '') ? own! : channels(style.paper) ? style.paper : '#ffffff';
            faces.push({ body, face, role, color: fillsOn ? color : null });
            const p = f.positions, nrm = f.normals;
            for (let t = 0; t + 2 < f.triangleVertexCount; t += 3) {
                const ids = [0, 1, 2].map((k) => vertex(body, p[3 * (t + k)], p[3 * (t + k) + 1], p[3 * (t + k) + 2]));
                if (ids[0] === ids[1] || ids[1] === ids[2] || ids[0] === ids[2]) continue;
                // Facing from the flat triangle (so a contour is the tessellation's own outline), turned to
                // the side its vertex normals give.
                const g = triangleNormal(p3, ids);
                const corner = (k: number): ViewVec | null => (nrm && nrm.length >= 3 * (t + 3)
                    ? placements[body].normal([nrm[3 * (t + k)], nrm[3 * (t + k) + 1], nrm[3 * (t + k) + 2]]) : null);
                const avg = [0, 1, 2].map(corner).reduce<ViewVec>((s, c) => (c ? [s[0] + c[0], s[1] + c[1], s[2] + c[2]] : s), [0, 0, 0]);
                const flip = viewDot(g, avg) < 0 ? -1 : 1;
                const gl = hypot3(g[0], g[1], g[2]) || 1;
                const gz = (flip * viewDot(g, forward)) / gl;
                const facing = Math.abs(gz) <= ANGULAR_RESOLUTION ? 0 : gz < 0 ? 1 : -1;
                triV.push(ids[0], ids[1], ids[2]);
                triFace.push(fi);
                triFacing.push(facing);
                // Lambert's cosine law at each corner, on the side that faces the viewer.
                for (let k = 0; k < 3; k++) {
                    let n = corner(k) ?? [flip * g[0], flip * g[1], flip * g[2]];
                    const l = hypot3(n[0], n[1], n[2]) || 1;
                    n = [n[0] / l, n[1] / l, n[2] / l];
                    const toViewer = facing === -1 ? -1 : 1;
                    triLight.push(Math.max(0, toViewer * (viewDot(n, right) * LIGHT[0] + viewDot(n, up) * LIGHT[1] + viewDot(n, forward) * LIGHT[2])));
                }
            }
        }
    });
    const triCount = triFace.length;

    // ── Triangle sides, for contours and for a line's own faces.
    const sideKey = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const sideTris = new Map<string, number[]>();
    for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) {
            const key = sideKey(triV[3 * t + k], triV[3 * t + (k + 1) % 3]);
            const list = sideTris.get(key);
            if (list) list.push(t); else sideTris.set(key, [t]);
        }
    }
    // A contour: the surface turns from facing the viewer to facing away, or to edge-on (a strip seen
    // exactly side-on, both of whose sides are its outline).
    const isContour = (key: string): boolean => {
        const ts = sideTris.get(key);
        if (!ts || ts.length !== 2) return false;
        return triFacing[ts[0]] !== triFacing[ts[1]];
    };

    // ── The lines that go into the arrangement.
    const segs: Seg[] = [];
    const covered = new Set<string>();
    edges.forEach((e, ei) => {
        const drawable = e.drawable;
        for (let k = 0; k + 1 < e.vids.length; k++) {
            const key = sideKey(e.vids[k], e.vids[k + 1]);
            covered.add(key);
            segs.push({ a: e.vids[k], b: e.vids[k + 1], kind: 'edge', drawable, ref: ei, role: e.role });
        }
    });
    for (const [key, ts] of sideTris) {
        if (covered.has(key)) continue;
        const [a, b] = key.split('|').map(Number);
        const f0 = triFace[ts[0]];
        if (ts.length === 2 && triFace[ts[1]] === f0) {
            if (isContour(key)) segs.push({ a, b, kind: 'contour', drawable: false, ref: f0, role: faces[f0].role });
        } else {
            segs.push({ a, b, kind: 'bound', drawable: false, ref: f0, role: faces[f0].role });
        }
    }

    // Where a filled face's shade steps: the lines of equal light at each step (marching triangles
    // on the light interpolated across each triangle), so a band follows the surface, not its triangles.
    if (shades > 0) {
        for (let t = 0; t < triCount; t++) {
            const fi = triFace[t];
            if (faces[fi].color === null) continue;
            for (let j = 1; j < shades; j++) {
                const level = j / shades;
                const cross: number[] = [];
                for (let k = 0; k < 3; k++) {
                    // Each side read from its lower vertex id, so the two triangles on it cross at one point.
                    let i0 = k, i1 = (k + 1) % 3;
                    if (triV[3 * t + i0] > triV[3 * t + i1]) [i0, i1] = [i1, i0];
                    const l0 = triLight[3 * t + i0] - level, l1 = triLight[3 * t + i1] - level;
                    if ((l0 < 0) === (l1 < 0)) continue;
                    const u = l0 / (l0 - l1);
                    const v0 = triV[3 * t + i0], v1 = triV[3 * t + i1];
                    cross.push(pagePoint(vx[v0] + u * (vx[v1] - vx[v0]), vy[v0] + u * (vy[v1] - vy[v0]), vd[v0] + u * (vd[v1] - vd[v0])));
                }
                if (cross.length === 2) segs.push({ a: cross[0], b: cross[1], kind: 'band', drawable: false, ref: fi, role: faces[fi].role });
            }
        }
    }

    // ── The arrangement, on the page (millimeters).
    const arr = new Arrangement2D();
    const pageTiny = RESOLUTION_REL * hypot2(page.width, page.height);
    const segOf = new Map<number, number>();
    segs.forEach((s, i) => {
        if (hypot2(vx[s.b] - vx[s.a], vy[s.b] - vy[s.a]) <= pageTiny) return;
        segOf.set(arr.insertSegment({ x: vx[s.a], y: vy[s.a] }, { x: vx[s.b], y: vy[s.b] }), i);
    });
    const owners = new Map<number, number[]>();
    for (const [sid, si] of segOf) {
        for (const fr of arr.fragmentsOwnedBy(sid)) {
            const list = owners.get(fr.id);
            if (list) list.push(si); else owners.set(fr.id, [si]);
        }
    }
    const fragments = arr.allFragments();

    // ── Point location along the view.
    const xy = new Float64Array(6 * triCount), depth = new Float64Array(3 * triCount);
    for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) {
            const v = triV[3 * t + k];
            xy[6 * t + 2 * k] = vx[v]; xy[6 * t + 2 * k + 1] = vy[v]; depth[3 * t + k] = vd[v];
        }
    }
    const grid = new FrontGrid(xy, depth, triCount);
    const depthTol = APPROXIMATION_REL * box.diagonal;

    // ── Lines: each fragment's best visible owner.
    const pieces: Piece[] = [];
    for (const fr of fragments) {
        const pa = arr.vertexPosition(fr.a)!, pb = arr.vertexPosition(fr.b)!;
        const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2;
        let best: Piece | null = null;
        for (const si of owners.get(fr.id) ?? []) {
            const s = segs[si];
            const key = sideKey(s.a, s.b);
            const contour = s.kind === 'contour' || (s.kind === 'edge' && !s.drawable && isContour(key));
            if (!(s.kind === 'edge' && s.drawable) && !contour) continue;
            // Depth of this line at the fragment's midpoint, and of what is in front there (its own faces left out).
            const dx = vx[s.b] - vx[s.a], dy = vy[s.b] - vy[s.a];
            const u = Math.max(0, Math.min(1, ((mx - vx[s.a]) * dx + (my - vy[s.a]) * dy) / (dx * dx + dy * dy)));
            const d = vd[s.a] + u * (vd[s.b] - vd[s.a]);
            const own = sideTris.get(key) ?? [];
            const front = grid.front(mx, my, (t) => own.includes(t));
            const visible = !front || front.depth >= d - depthTol;
            let layer: PaperLayer | null;
            if (contour) layer = visible ? (s.role === 'drawn' ? 'silhouette' : 'ghost') : null;
            else if (s.role === 'ghost') layer = visible ? 'ghost' : null;
            else layer = visible ? 'visible' : hiddenShown ? 'hidden' : null;
            if (!layer) continue;
            const chain = contour ? `c${s.kind === 'contour' ? s.ref : segFace(s, sideTris, triFace)}` : `e${s.ref}`;
            if (!best || RANK[layer]! > RANK[best.layer]!) best = { frag: fr.id, layer, chain, seg: si };
        }
        if (best) pieces.push(best);
    }
    const lines = chainLines(arr, fragments, pieces);
    const rulings = new Map<number, ReturnType<typeof silhouetteRulings>>();
    const rulingsOf = (fi: number) => {
        if (!rulings.has(fi)) {
            const place = placements[faces[fi].body];
            const found = silhouetteRulings(bodies[faces[fi].body].mesh, faces[fi].face, place.local(forward));
            rulings.set(fi, found && found.map((r) => ({ a: place.point(...r.a), b: place.point(...r.b) })));
        }
        return rulings.get(fi)!;
    };
    const exactLines = lines.map((l) => exactCurve(l, segs, edges, bodies, placements, rulingsOf, { right, up, forward, scale, origin }, deviation));

    // ── The style: each body's ink, a hand-drawn line, a widened end.
    const bodyInk = bodies.map((b, i) => (style.inkPolicy === 'entity'
        ? (b.color && channels(b.color) ? b.color : style.entityColors.length ? style.entityColors[i % style.entityColors.length] : style.ink)
        : style.ink));
    const pen = (tier: 'hair' | 'object') => (style.pen ? style.pen[tier] : 0);
    const styledLines: PageLine[] = [];
    lines.forEach((chained, i) => {
        const line = exactLines[i];
        const isEdge = chained.chain.startsWith('e');
        const ref = Number(chained.chain.slice(1));
        const body = isEdge ? edges[ref].body : faces[ref].body;
        const ink = line.layer === 'ghost' ? null : bodyInk[body];
        const { curve: _curve, ...uncurved } = line;
        const drawn: PageLine = style.wobble ? { ...uncurved, points: wobbleLine(line.points, style.wobble, line.layer === 'silhouette') } : line;
        const out: PageLine = { ...drawn, ...(ink && ink !== style.ink ? { color: ink } : {}) };
        styledLines.push(out);
        // A visible edge widens where it truly ends (an occlusion's break is no end, a closed curve has none).
        if (style.vertexEmphasis && isEdge && line.layer === 'visible' && !style.wobble) {
            const vids = edges[ref].vids;
            const ends: PagePoint[] = vids[0] === vids[vids.length - 1] ? [] : [vids[0], vids[vids.length - 1]].map((v) => [vx[v], vy[v]] as PagePoint);
            const near = (p: PagePoint) => ends.some((q) => hypot2(p[0] - q[0], p[1] - q[1]) <= deviation / 10);
            const pts = line.points;
            for (const run of [pts, [...pts].reverse()]) {
                if (!near(run[0])) continue;
                const flare = endFlare(run, pen('object'));
                if (flare) styledLines.push({ layer: line.layer, points: flare, fill: true, ...(out.color ? { color: out.color } : {}) });
            }
        }
    });
    const pens: Partial<Record<PaperLayer, PagePen>> = {
        visible: { width: pen('object'), color: style.ink, dash: [] },
        silhouette: { width: pen('object'), color: style.ink, dash: [] },
        hidden: { width: pen('hair'), color: style.ink, dash: dashedPattern(pen('hair')) },
        ghost: { width: pen('hair'), color: style.muted, dash: [] },
    };

    // ── Regions: the front face (and shade) of each cell, dissolved.
    const lightAt = (hit: { tri: number; w: readonly [number, number, number] }) =>
        hit.w[0] * triLight[3 * hit.tri] + hit.w[1] * triLight[3 * hit.tri + 1] + hit.w[2] * triLight[3 * hit.tri + 2];
    const stepAt = (hit: { tri: number; w: readonly [number, number, number] }) => (shades > 0 ? Math.min(shades - 1, Math.floor(lightAt(hit) * shades)) : 0);
    const regionKey: KeyAt = (x, y) => {
        const hit = grid.front(x, y);
        return hit ? { key: `${triFace[hit.tri]}`, tri: hit.tri, step: 0 } : null;
    };
    const fillKey: KeyAt = (x, y) => {
        const hit = grid.front(x, y);
        if (!hit || faces[triFace[hit.tri]].color === null) return null;
        // Keyed by color, not face: faces of one color and shade meet with no seam, and the file stays small.
        const step = stepAt(hit);
        return { key: `${faces[triFace[hit.tri]].color}|${faces[triFace[hit.tri]].role}|${step}`, tri: hit.tri, step };
    };
    const structure = arr.structure();
    const regions = dissolve(arr, fragments, structure, regionKey);
    const fillCells = fillsOn ? dissolve(arr, fragments, structure, fillKey) : [];

    const fills = new Map<string, Writable<PageFill>>();
    for (const r of fillCells) {
        const t = r.tri;
        const face = faces[triFace[t]];
        const lit = shades > 0 ? litColor(face.color!, (r.step + 0.5) / shades) : face.color!;
        const color = face.role === 'ghost' ? fadeColor(lit, style.paper, GHOST_FADE) : lit;
        const fill = fills.get(color) ?? { faceId: face.face.id, rings: [], color };
        fill.rings.push(...r.rings);
        fills.set(color, fill);
    }

    const byFace = new Map<number, { rings: PagePoint[][]; area: number }[]>();
    for (const r of regions) {
        const fi = triFace[r.tri];
        const list = byFace.get(fi) ?? [];
        list.push(r);
        byFace.set(fi, list);
    }
    const viewFaces: ViewFace[] = [];
    const pageRegions: Writable<PageDrawing['regions']> = [];
    for (const [fi, list] of byFace) {
        const face = faces[fi];
        const area = list.reduce((s, r) => s + r.area, 0);
        const largest = list.reduce((m, r) => (r.area > m.area ? r : m));
        const pole = poleOfInaccessibility(largest.rings, Math.max(deviation, Math.sqrt(largest.area) / 100));
        viewFaces.push({ body: face.body, faceId: face.face.id, ghost: face.role === 'ghost', at: pole.at, clearance: pole.clearance, area });
        pageRegions.push({ faceId: face.face.id, part: face.body, rings: list.flatMap((r) => r.rings) });
    }
    viewFaces.sort((a, b) => a.body - b.body || (a.faceId < b.faceId ? -1 : a.faceId > b.faceId ? 1 : 0));

    return {
        index: 0,
        width: page.width,
        height: page.height,
        lines: styledLines,
        pens,
        texts: [],
        fills: [...fills.values()],
        ...(fills.size ? { fillBleed: FILL_BLEED_MM } : {}),
        regions: pageRegions,
        faces: viewFaces,
        view: { right, up, forward, scale, origin },
    };
}

function emptyPage(page: { width: number; height: number }): PageDrawing {
    return { index: 0, width: page.width, height: page.height, lines: [], texts: [], fills: [], regions: [] };
}

/** The projected box of the drawn geometry, and the 3D box's diagonal; `null` when there is none. */
function extents(
    frames: readonly TessellationFrame[], roleOf: readonly ((id: string) => Role | null)[], placements: readonly Placement[], right: ViewVec, up: ViewVec,
): { minX: number; maxX: number; minY: number; maxY: number; diagonal: number } | null {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let place = placements[0];
    const grow = (lx: number, ly: number, lz: number) => {
        const p = place.point(lx, ly, lz);
        const [x, y, z] = p;
        const px = viewDot(p, right), py = viewDot(p, up);
        minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
        lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], y); lo[2] = Math.min(lo[2], z);
        hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], y); hi[2] = Math.max(hi[2], z);
    };
    frames.forEach((frame, body) => {
        place = placements[body];
        for (const f of frame.faces) {
            if (!roleOf[body](f.face.id)) continue;
            for (let i = 0; i < f.triangleVertexCount; i++) grow(f.positions[3 * i], f.positions[3 * i + 1], f.positions[3 * i + 2]);
        }
        for (const e of frame.edges) for (let k = 0; k + 2 < e.points.length; k += 3) grow(e.points[k], e.points[k + 1], e.points[k + 2]);
    });
    if (!(minX <= maxX)) return null;
    return { minX, maxX, minY, maxY, diagonal: hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1 };
}

function triangleNormal(p3: readonly number[], ids: readonly number[]): ViewVec {
    const P = (i: number): ViewVec => [p3[3 * ids[i]], p3[3 * ids[i] + 1], p3[3 * ids[i] + 2]];
    const a = P(0), b = P(1), c = P(2);
    const u: ViewVec = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v: ViewVec = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}

/** The face a soft edge's or seam's contour belongs to (the first triangle on it). */
function segFace(s: Seg, sideTris: Map<string, number[]>, triFace: readonly number[]): number {
    const key = s.a < s.b ? `${s.a}|${s.b}` : `${s.b}|${s.a}`;
    return triFace[(sideTris.get(key) ?? [0])[0]];
}

/** `#rrggbb` → its channels. */
function channels(c: string): [number, number, number] | null {
    if (!/^#[0-9a-fA-F]{6}$/.test(c)) return null;
    const n = parseInt(c.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const hex = (c: readonly number[]) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;

/** A paper face's color at a shade step's light (`light` in 0..1): a floor, plus the key light's share. */
function litColor(color: string, light: number): string {
    const c = channels(color);
    if (!c) return color;
    const k = PAPER_FACE_FLOOR + (1 - PAPER_FACE_FLOOR) * light;
    return hex(c.map((v) => v * k));
}

/** `color` taken `t` of the way toward `paper`. */
function fadeColor(color: string, paper: string, t: number): string {
    const c = channels(color), p = channels(paper) ?? [255, 255, 255];
    return c ? hex(c.map((v, i) => v + (p[i] - v) * t)) : color;
}

/**
 * A run's corners that lie on the straight line through their neighbors
 * dropped (to the arrangement's welding resolution): a straight edge split
 * where other lines cross it is one line again.
 */
function dropCollinear(points: PagePoint[]): PagePoint[] {
    if (points.length < 3) return points;
    const out: PagePoint[] = [points[0]];
    for (let i = 1; i < points.length - 1; i++) {
        const a = out[out.length - 1], b = points[i], c = points[i + 1];
        const len = hypot2(c[0] - a[0], c[1] - a[1]);
        const off = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
        const along = (b[0] - a[0]) * (c[0] - a[0]) + (b[1] - a[1]) * (c[1] - a[1]);
        if (!(len > 0 && off <= RESOLUTION_REL * len * len && along > 0 && along < len * len)) out.push(b);
    }
    out.push(points[points.length - 1]);
    return out;
}

/** A line before its curve is read: the segment of its first piece and the edge or contour it continues. */
type ChainedLine = PageLine & { seg: number; chain: string };

/** The visible pieces joined end to end into lines, one per run of one layer of one edge or contour. */
function chainLines(
    arr: Arrangement2D, fragments: ReturnType<Arrangement2D['allFragments']>, pieces: readonly Piece[],
): ChainedLine[] {
    const fragById = new Map(fragments.map((f) => [f.id, f]));
    const groups = new Map<string, Piece[]>();
    for (const p of pieces) {
        const key = `${p.layer}|${p.chain}`;
        const g = groups.get(key);
        if (g) g.push(p); else groups.set(key, [p]);
    }
    const out: ChainedLine[] = [];
    for (const group of groups.values()) {
        const at = new Map<number, Piece[]>();
        for (const p of group) {
            const f = fragById.get(p.frag)!;
            for (const v of [f.a, f.b]) {
                const list = at.get(v);
                if (list) list.push(p); else at.set(v, [p]);
            }
        }
        const used = new Set<Piece>();
        const walk = (start: number, first: Piece) => {
            const verts = [start];
            let v = start, p: Piece | undefined = first;
            while (p && !used.has(p)) {
                used.add(p);
                const f = fragById.get(p.frag)!;
                v = f.a === v ? f.b : f.a;
                verts.push(v);
                const next: Piece[] = (at.get(v) ?? []).filter((q) => !used.has(q));
                p = (at.get(v)?.length === 2 && next.length === 1) ? next[0] : undefined;
            }
            const points = verts.map((id) => {
                const q = arr.vertexPosition(id)!;
                return [q.x, q.y] as PagePoint;
            });
            out.push({ layer: first.layer, points: dropCollinear(points), seg: first.seg, chain: first.chain });
        };
        // Open runs from their ends first, then the closed loops.
        for (const [v, ps] of at) if (ps.length !== 2) for (const p of ps) if (!used.has(p)) walk(v, p);
        for (const p of group) {
            if (used.has(p)) continue;
            walk(fragById.get(p.frag)!.a, p);
        }
    }
    return out;
}

/**
 * A line with its true curve where it is known: a stretch of a circle or
 * ellipse edge as an elliptic arc, a developable face's silhouette as its
 * exact ruling. Kept as the polyline when the curve does not pass within
 * the deviation of every point of it.
 */
function exactCurve(
    line: ChainedLine, segs: readonly Seg[], edges: readonly EdgeRec[], bodies: readonly (ViewBody & Body)[], placements: readonly Placement[],
    rulingsOf: (face: number) => ReturnType<typeof silhouetteRulings>,
    view: { right: ViewVec; up: ViewVec; forward: ViewVec; scale: number; origin: PagePoint }, deviation: number,
): PageLine {
    const plain: PageLine = { layer: line.layer, points: line.points };
    const toPage = (p: ViewVec): PagePoint => [view.origin[0] + view.scale * viewDot(p, view.right), view.origin[1] + view.scale * viewDot(p, view.up)];
    const fits = (curveAt: (i: number) => PagePoint) => line.points.every((p, i) => {
        const q = curveAt(i);
        return hypot2(p[0] - q[0], p[1] - q[1]) <= 2 * deviation;
    });
    if (line.chain.startsWith('c')) {
        const rulings = rulingsOf(Number(line.chain.slice(1)));
        if (!rulings?.length || line.points.length < 2) return plain;
        // The ruling this run lies along: project its ends onto it.
        for (const r of rulings) {
            const a = toPage(r.a), b = toPage(r.b);
            const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
            if (!(l2 > 0)) continue;
            const onto = (p: PagePoint): PagePoint => {
                const s = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2;
                return [a[0] + s * dx, a[1] + s * dy];
            };
            if (!line.points.every((p) => { const q = onto(p); return hypot2(p[0] - q[0], p[1] - q[1]) <= 2 * deviation; })) continue;
            const from = onto(line.points[0]), to = onto(line.points[line.points.length - 1]);
            return { layer: line.layer, points: [from, to], curve: { kind: 'line', from, to } };
        }
        return plain;
    }
    const edge = edges[segs[line.seg].ref];
    const he = bodies[edge.body].mesh.halfEdges.get(edge.id);
    const c = he?.curve;
    if (!c || (c.type !== 'arc' && c.type !== 'ellipse')) return plain;
    // The conic as center + cos θ·U + sin θ·V (an arc's U, V are its radius along refAxis and normal × refAxis).
    const place = placements[edge.body];
    const center = place.point(c.center.x, c.center.y, c.center.z);
    let U: ViewVec, V: ViewVec;
    if (c.type === 'arc') {
        const n = c.normal, r = c.refAxis;
        U = [c.radius * r.x, c.radius * r.y, c.radius * r.z];
        V = [c.radius * (n.y * r.z - n.z * r.y), c.radius * (n.z * r.x - n.x * r.z), c.radius * (n.x * r.y - n.y * r.x)];
    } else {
        U = [c.axisU.x, c.axisU.y, c.axisU.z];
        V = [c.axisV.x, c.axisV.y, c.axisV.z];
    }
    U = place.vector(U);
    V = place.vector(V);
    const uu = viewDot(U, U), uv = viewDot(U, V), vv = viewDot(V, V), det = uu * vv - uv * uv;
    if (!(det > 0)) return plain;
    // Each point's angle, read in the page (the projection is affine, so the page ellipse keeps θ).
    const cp = toPage(center);
    const pu: PagePoint = [view.scale * viewDot(U, view.right), view.scale * viewDot(U, view.up)];
    const pv: PagePoint = [view.scale * viewDot(V, view.right), view.scale * viewDot(V, view.up)];
    const pdet = pu[0] * pv[1] - pu[1] * pv[0];
    // Seen edge-on, the conic is a line: the polyline is exact.
    if (Math.abs(pdet) <= ANGULAR_RESOLUTION * (pu[0] * pu[0] + pu[1] * pu[1] + pv[0] * pv[0] + pv[1] * pv[1])) return plain;
    const theta = line.points.map((p) => {
        const x = p[0] - cp[0], y = p[1] - cp[1];
        const cs = (x * pv[1] - y * pv[0]) / pdet, sn = (pu[0] * y - pu[1] * x) / pdet;
        return Math.atan2(sn, cs);
    });
    // Unwrap along the run.
    for (let i = 1; i < theta.length; i++) {
        while (theta[i] - theta[i - 1] > Math.PI) theta[i] -= 2 * Math.PI;
        while (theta[i] - theta[i - 1] < -Math.PI) theta[i] += 2 * Math.PI;
    }
    const at = (th: number): PagePoint => [cp[0] + Math.cos(th) * pu[0] + Math.sin(th) * pv[0], cp[1] + Math.cos(th) * pu[1] + Math.sin(th) * pv[1]];
    if (!fits((i) => at(theta[i]))) return plain;
    const startAngle = theta[0];
    let sweepAngle = theta[theta.length - 1] - theta[0];
    const p0 = line.points[0], pn = line.points[line.points.length - 1];
    if (p0[0] === pn[0] && p0[1] === pn[1] && Math.abs(Math.abs(sweepAngle) - 2 * Math.PI) < Math.PI) sweepAngle = Math.sign(sweepAngle || 1) * 2 * Math.PI;
    const curve: PageCurve = pageEllipse(cp, pu, pv, startAngle, sweepAngle);
    return { layer: line.layer, points: line.points, curve };
}

/**
 * The regions of constant `key` (the key of each cell's front triangle):
 * the lines between cells of different keys go into a second
 * arrangement, whose cells are then the regions. Each comes back with its
 * rings (outer, then holes), area and a front triangle.
 */
/**
 * A point strictly inside a cell: the arrangement's own (the ear lemma),
 * else, where that finds none (a long run of nearly collinear corners),
 * the cell's pole of inaccessibility.
 */
function insidePoint(cell: Cell): { x: number; y: number } | null {
    const p = interiorPoint(cell);
    if (p) return p;
    const ring = (pts: readonly { x: number; y: number }[]) => pts.map((q) => [q.x, q.y] as PagePoint);
    const rings = [ring(cell.outer), ...cell.holes.map(ring)];
    const extent = Math.sqrt(Math.abs(cell.area));
    const pole = poleOfInaccessibility(rings, extent / 100);
    return pole.clearance > 0 ? { x: pole.at[0], y: pole.at[1] } : null;
}

/** The key of the surface in front at a page point (its face, or face and shade step), or `null` for none. */
type KeyAt = (x: number, y: number) => { key: string; tri: number; step: number } | null;

function dissolve(
    arr: Arrangement2D, fragments: ReturnType<Arrangement2D['allFragments']>, structure: ReturnType<Arrangement2D['structure']>, keyAt: KeyAt,
): { tri: number; step: number; rings: PagePoint[][]; area: number }[] {
    const cellKey = structure.cells.map((c) => {
        const p = insidePoint(c.cell);
        return p ? keyAt(p.x, p.y)?.key ?? null : null;
    });
    // Each dart's cell: the cell whose outer or hole cycle it runs in (none: the outside).
    const cellOfCycle = new Map<number, number>();
    structure.cells.forEach((c, i) => {
        cellOfCycle.set(c.outerCycle, i);
        for (const h of c.holeCycles) cellOfCycle.set(h, i);
    });
    const dartKey = new Map<string, string | null>();
    structure.cycles.forEach((cycle, ci) => {
        const cell = cellOfCycle.get(ci);
        for (const d of cycle) dartKey.set(`${d.frag}:${d.forward ? 1 : 0}`, cell === undefined ? null : cellKey[cell]);
    });
    const second = new Arrangement2D();
    for (const f of fragments) {
        if ((dartKey.get(`${f.id}:1`) ?? null) === (dartKey.get(`${f.id}:0`) ?? null)) continue;
        second.insertSegment(arr.vertexPosition(f.a)!, arr.vertexPosition(f.b)!);
    }
    const out: { tri: number; step: number; rings: PagePoint[][]; area: number }[] = [];
    const ring = (pts: readonly { x: number; y: number }[]) => pts.map((q) => [q.x, q.y] as PagePoint);
    for (const cell of second.cells()) {
        const p = insidePoint(cell);
        const hit = p ? keyAt(p.x, p.y) : null;
        if (!hit) continue;
        out.push({ tri: hit.tri, step: hit.step, rings: [ring(cell.outer), ...cell.holes.map(ring)], area: cell.area });
    }
    return out;
}
