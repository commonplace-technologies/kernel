/**
 * ADR-108 Layer 4 (plan §7, "Arc on a curved wall") — an arc whose three
 * defining points are all on one curved wall is drawn ON the wall: a
 * `developed-arc` surface trim (ADR-026 §4c.3) through the three points,
 * instead of the straight-through 3D circle that would float off the wall.
 *
 * The wall is unrolled (its isometric development, `RuledDevelopment`),
 * the three points are carried into the development, and the arc is the
 * circle through them there: the arc a person would draw on the unrolled
 * sheet, wrapped back onto the wall. Every point of it is on the wall
 * (`S(u, v)`), and its radius is a length measured on the wall. The Circle
 * tool's curved-wall circle (ADR-026 4c-6) is the closed case.
 *
 * On a wall that does not unroll (a twisted quad, a hyperbolic
 * paraboloid, a band between tilted circles; ADR-108 D7) the arc is a
 * `geodesic-circle` trim instead: the circle in the geodesic sense through
 * the three points, its center at the same geodesic distance from all
 * three (`GeodesicCircleTrim.geodesicArcThrough`). Where it crosses a
 * geodesic arc already drawn on the wall (a wire), both are split there
 * and joined (K1: the crossing solved on the log map).
 *
 * What it does not do (each falls back to the 3D arc, with the reason
 * shown; plan §8):
 *
 * - a wall that is neither developable nor read by the geodesic
 *   evaluator (a doubly curved face, a degenerate wall);
 * - an arc whose end is on the wall's edge, or which leaves the wall: a
 *   developed sub-arc must lie strictly inside its host (validator rule
 *   15(f)), so an arc cannot yet cut a curved wall;
 * - an end that is a corner of a face (it would split that face along a
 *   curve the face's own kind does not hold), or an arc that would close
 *   a loop of edges on the wall;
 * - a geodesic arc crossing an edge of a face on the wall (a circle's
 *   ring, a window's edge), which would split that face.
 *
 * Lazy: rides with the developed-arc evaluator; the Arc tools load it
 * when they activate, and the Arc verbs before they run
 * (`loadArcCurvedHost`, `arcCurvedHostLoader.ts`). It lives in the core
 * so the verbs draw on a curved wall as the tools do.
 * @internal
 */
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { Vector3 } from 'three';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import {
    bindSurfaceTrimHost, isGeodesicCircleTrim, type DevelopedArc, type GeodesicCircle, type GeodesicCircleTrim, type SurfaceTrim,
} from '../half-edge/EdgeCurve';
import { crossGeodesicTrims, geodesicArcThrough, geodesicSurfaceOf } from '../half-edge/GeodesicCircleTrim';
import { RAIL_ACCESS } from '../half-edge/DevelopedArcTrim';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { collectWholeVertexRing } from '../half-edge/VertexRing';
import { hasRails } from '../half-edge/FaceSurface';
import { railHostOf } from '../half-edge/RailHostView';
import { projectPointToRuledUV } from '../half-edge/PointLocation';
import { developSurfaceTrimHost, developedArcTrimPointsAt, developedArcUV } from '../half-edge/DevelopedArcTrim';
import {
    canonicalU, developPoint, developedPartials, undevelopPoint, type AnyDevelopment, type DevelopedPoint,
} from '../math/RuledDevelopment';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { withoutPlanarFaceDetection } from '../half-edge/FaceDetection';

/**
 * Why an arc on a curved wall was drawn as a 3D arc instead.
 * @internal
 */
export type CurvedArcFallback = 'not-developable' | 'leaves-wall' | 'meets-face-edge' | 'closes-loop' | 'crosses-edge' | 'degenerate';

/**

 * A sentence per fallback (plan §8).

 * @internal

 */
export const CURVED_ARC_FALLBACK_MESSAGES: Readonly<Record<CurvedArcFallback, string>> = {
    'not-developable': 'This wall cannot be unrolled, so the arc was drawn straight through it. Draw it with lines on the wall instead.',
    'leaves-wall': 'An arc on a curved wall has to stay inside the wall, clear of its edges, for now; this one was drawn straight through it. Keep its ends off the wall\'s edges.',
    'meets-face-edge': 'An arc on a curved wall cannot end on a corner of a face yet; this one was drawn straight through it. End it on the wall itself.',
    'closes-loop': 'An arc on a curved wall cannot close a shape yet; this one was drawn straight through it. Draw the shape with lines, or as a circle.',
    'crosses-edge': 'An arc on a curved wall cannot cross the edge of a shape on the wall yet; this one was drawn straight through it. Keep it clear of the circles and windows on the wall.',
    'degenerate': 'The three points do not make an arc on the wall.',
};

/**
 * The plan for an arc on a curved wall.
 * @internal
 */
export type CurvedArcPlan =
    | {
        ok: true;
        wall: Face;
        trim: SurfaceTrim & { uvCurve: DevelopedArc | GeodesicCircle };
        start: Vector3;
        end: Vector3;
        /** ADR-108 D7 — geodesic arcs on the wall this one crosses, where (its parameter `t`), ascending. */
        crossings?: Array<{ edge: HalfEdge; point: Vector3; t: number }>;
      }
    | { ok: false; reason: CurvedArcFallback; message: string };

/** On-surface band for a gesture point, as a fraction of the wall's scale. */
const ON_WALL_REL = TOLERANCES.railSurfaceIncidenceRel;

function fallback(reason: CurvedArcFallback): CurvedArcPlan {
    return { ok: false, reason, message: CURVED_ARC_FALLBACK_MESSAGES[reason] };
}

/** The rail host a candidate face reads its surface from (itself, or a trimmed-rail face's rail view). */
function curvedHostOf(face: Face): Face | null {
    if (face.surface.kind !== 'trimmed-rail' && !hasRails(face.surface)) return null;
    return railHostOf(face);
}

/** A rail face's `(u, v)` of `p` when `p` lies on its surface. */
function uvOn(host: Face, p: Vector3, tol: number): [number, number] | null {
    const uv = projectPointToRuledUV(p, host);
    if (!uv || !(uv.distSq <= tol * tol)) return null;
    return [uv.u, uv.v];
}

function sub(a: DevelopedPoint, b: DevelopedPoint): DevelopedPoint {
    return { x: a.x - b.x, y: a.y - b.y };
}

/** The circle through three developed points: center and radius, or `null` when they are collinear. */
function circleThrough(a: DevelopedPoint, b: DevelopedPoint, c: DevelopedPoint): { c: DevelopedPoint; r: number } | null {
    const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y;
    const d = 2 * (bx * cy - by * cx);
    const scale = Math.max(Math.hypot(bx, by), Math.hypot(cx, cy));
    if (!(Math.abs(d) > TOLERANCES.railSurfaceIncidenceRel * scale * scale)) return null;
    const b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    const ux = (cy * b2 - by * c2) / d, uy = (bx * c2 - cx * b2) / d;
    return { c: { x: a.x + ux, y: a.y + uy }, r: Math.hypot(ux, uy) };
}

const wrap2pi = (a: number): number => {
    const t = a % (2 * Math.PI);
    return t < 0 ? t + 2 * Math.PI : t;
};

/** Is every face of the mesh near the three points a candidate, nearest first? */
function candidateWalls(mesh: HalfEdgeMesh): Face[] {
    return [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail' || (hasRails(f.surface) && !isFlatRails(mesh, f)));
}

/** A ruled face whose rails are straight and which is flat is not a curved
 * wall for this path (its arcs are 3D arcs in its plane). A twisted quad
 * (straight rails, not flat) is: it takes a geodesic arc (ADR-108 D7). */
function isFlatRails(mesh: HalfEdgeMesh, f: Face): boolean {
    const s = f.surface;
    return hasRails(s) && s.railA.curve.type === 'line' && s.railB.curve.type === 'line' && isEffectivelyPlanar(mesh, f);
}

/**
 * The arc through `start`, `through`, `end` (local frame) drawn on the
 * curved wall they all lie on: `null` when they are not all on one curved
 * wall (the ordinary 3D arc is right), a plan, or a fallback with its
 * reason.
 * @internal
 */
export function planArcOnCurvedWall(
    mesh: HalfEdgeMesh, start: Vector3, through: Vector3, end: Vector3,
): CurvedArcPlan | null {
    for (const wall of candidateWalls(mesh)) {
        const host = curvedHostOf(wall);
        if (!host) continue;
        const hd = developSurfaceTrimHost(host);
        // ADR-108 D7 — a wall that does not unroll takes a geodesic arc.
        const geo = !hd.ok && hd.reason === 'non-developable-host' ? geodesicSurfaceOf(host, RAIL_ACCESS) : null;
        const scale = hd.ok ? hd.development.scale : geo ? geo.surface.scale : Math.max(1, start.distanceTo(end));
        const tol = Math.max(activeWeldTolerance(), ON_WALL_REL * scale) * 64;
        const uvs = [start, through, end].map((p) => uvOn(host, p, tol));
        if (uvs.some((x) => !x)) continue;
        // All three on this wall's surface. Off the trimmed region is
        // "leaves the wall"; within it, this wall is the host.
        if (!hd.ok) {
            return geo
                ? planGeodesicOnHost(mesh, wall, host, geo.surface.closed, scale, uvs as Array<[number, number]>, [start, through, end])
                : fallback('not-developable');
        }
        return planOnHost(mesh, wall, host, hd.development, uvs as Array<[number, number]>, [start, through, end]);
    }
    return null;
}

function planOnHost(
    mesh: HalfEdgeMesh,
    wall: Face,
    host: Face,
    dev: AnyDevelopment,
    uvs: Array<[number, number]>,
    pts: Vector3[],
): CurvedArcPlan {
    // Unwrap `u` about the start round a closed band.
    const u0 = uvs[0][0];
    const unwrapped = uvs.map(([u, v]) => [dev.closed ? u + Math.round(u0 - u) : u, v] as [number, number]);
    const D = unwrapped.map(([u, v]) => developPoint(dev, u, v));
    const circle = circleThrough(D[0], D[1], D[2]);
    if (!circle) return fallback('degenerate');
    const inv = undevelopPoint(dev, circle.c, u0);
    if (!inv.ok) return fallback('leaves-wall');
    const uc = inv.u, vc = inv.v;
    const { du } = developedPartials(dev, uc, vc);
    const len = Math.hypot(du.x, du.y);
    if (!(len > 0)) return fallback('degenerate');
    const e1 = { x: du.x / len, y: du.y / len };
    const e2 = { x: -e1.y, y: e1.x };
    const angle = (p: DevelopedPoint): number => {
        const d = sub(p, circle.c);
        return Math.atan2(d.x * e2.x + d.y * e2.y, d.x * e1.x + d.y * e1.y);
    };
    const a0 = angle(D[0]), a1 = angle(D[1]), a2 = angle(D[2]);
    const d02 = wrap2pi(a2 - a0), d01 = wrap2pi(a1 - a0);
    const sweep = d01 < d02 ? d02 : d02 - 2 * Math.PI;
    // The center's `u` canonical on a closed band (validator rule 15(f));
    // the development is periodic there, so the arc is the same.
    const center: [number, number] = [canonicalU(dev, uc), vc];
    const uvCurve: DevelopedArc = { type: 'developed-arc', center: center, radius: circle.r, startAngle: a0, sweepAngle: sweep };
    const trim: SurfaceTrim & { uvCurve: DevelopedArc } = { type: 'surface-trim', hostFaceId: wall.id, uvCurve };

    // Strictly inside the wall's domain (rule 15(f)), and inside the
    // trimmed face itself.
    // A clearance of the on-wall band, so an end clicked on the wall's
    // edge is not taken for a point inside it by rounding.
    const m = 64 * ON_WALL_REL;
    const N = 33;
    for (let i = 0; i < N; i++) {
        const uv = developedArcUV(dev, uvCurve, i / (N - 1));
        if (!uv || !(uv.v > m && uv.v < 1 - m) || (!dev.closed && !(uv.u > m && uv.u < 1 - m))) return fallback('leaves-wall');
    }
    const ends = developedArcTrimPointsAt(trim, host, [0, 0.5, 1]);
    const scale = Math.max(dev.scale, 1);
    if (!(ends[0].distanceTo(pts[0]) <= 64 * ON_WALL_REL * scale) || !(ends[2].distanceTo(pts[2]) <= 64 * ON_WALL_REL * scale)) {
        return fallback('degenerate');
    }
    for (const t of [0.25, 0.5, 0.75]) {
        const [p] = developedArcTrimPointsAt(trim, host, [t]);
        if (mesh.pointInFaceTrimmed(p, wall) === false) return fallback('leaves-wall');
    }
    // Ends: a new vertex, or an existing one that is not on a face's loop.
    const tol = activeWeldTolerance();
    const at = (p: Vector3): Vertex | null => mesh.findVertexAt(p, tol);
    const v0 = at(ends[0]), v1 = at(ends[2]);
    for (const v of [v0, v1]) if (v && onAFace(mesh, v)) return fallback('meets-face-edge');
    if (v0 && v1) return fallback('closes-loop');
    return { ok: true, wall, trim, start: ends[0], end: ends[2] };
}

/**
 * ADR-108 D7 — the arc on a wall that does not unroll: the geodesic circle
 * through the three points (`geodesicArcThrough`), the same refusals as
 * the developed arc's, and the geodesic arcs already on the wall that it
 * crosses (each crossing solved on the log map; a crossing with an edge
 * that bounds a face, or two crossings that would close a loop, refuse).
 */
function planGeodesicOnHost(
    mesh: HalfEdgeMesh,
    wall: Face,
    host: Face,
    closed: boolean,
    scale: number,
    uvs: Array<[number, number]>,
    pts: Vector3[],
): CurvedArcPlan {
    const u0 = uvs[0][0];
    const unwrapped = uvs.map(([u, v]) => [closed ? u + Math.round(u0 - u) : u, v] as [number, number]);
    // The center's first guess: the three points' circumcenter, carried
    // onto the wall (the surface's own circle is near it for an arc a
    // person draws); the points' mean in `(u, v)` when it does not land.
    const guess = circumcenterUV(host, pts, closed, u0)
        ?? [(unwrapped[0][0] + unwrapped[1][0] + unwrapped[2][0]) / 3, (unwrapped[0][1] + unwrapped[1][1] + unwrapped[2][1]) / 3] as [number, number];
    const m = 64 * ON_WALL_REL;
    const arc = geodesicArcThrough(host, [unwrapped[0], unwrapped[1], unwrapped[2]], guess, RAIL_ACCESS, m);
    if (!arc.ok) {
        return fallback(arc.reason === 'exits-host-face' ? 'leaves-wall' : arc.reason === 'host-kind-unsupported' ? 'not-developable' : 'degenerate');
    }
    const trim: GeodesicCircleTrim = { type: 'surface-trim', hostFaceId: wall.id, uvCurve: arc.uvCurve };
    const ends = developedArcTrimPointsAt(trim, host, [0, 0.5, 1]);
    const near = 64 * ON_WALL_REL * Math.max(scale, 1);
    if (!(ends[0].distanceTo(pts[0]) <= near) || !(ends[2].distanceTo(pts[2]) <= near)) return fallback('degenerate');
    const tol = activeWeldTolerance();
    // K1 — the geodesic arcs (and rings) on this wall it crosses. Read
    // first: an arc into a circle on the wall crosses its ring before it
    // is in the circle's hole.
    bindSurfaceTrimHost(trim, wall);
    const crossings: Array<{ edge: HalfEdge; point: Vector3; t: number }> = [];
    const seen = new Set<HalfEdge>();
    const inset = TOLERANCES.curveSplitParamInset;
    for (const h of mesh.halfEdges.values()) {
        if (seen.has(h) || !h.twin) continue;
        seen.add(h);
        seen.add(h.twin);
        const c = h.curve;
        if (!isGeodesicCircleTrim(c) || c.hostFaceId !== wall.id) continue;
        const hits = crossGeodesicTrims(trim, c, host, RAIL_ACCESS, tol) ?? [];
        const inside = hits.filter((x) => x.tA > inset && x.tA < 1 - inset);
        if (inside.length === 0) continue;
        // A crossing with an edge that bounds a face (a disc's ring, a
        // cap's rim) would split that face: refused.
        if (h.face || h.twin.face) return fallback('crosses-edge');
        for (const x of inside) crossings.push({ edge: h, point: x.point, t: x.tA });
    }
    for (const t of [0.25, 0.5, 0.75]) {
        const [p] = developedArcTrimPointsAt(trim, host, [t]);
        if (mesh.pointInFaceTrimmed(p, wall) === false) return fallback('leaves-wall');
    }
    const v0 = mesh.findVertexAt(ends[0], tol), v1 = mesh.findVertexAt(ends[2], tol);
    for (const v of [v0, v1]) if (v && onAFace(mesh, v)) return fallback('meets-face-edge');
    if (v0 && v1) return fallback('closes-loop');
    if (crossings.length > 0) {
        // Two joins into one wire tree (or into a tree an end is on)
        // would close a loop.
        const trees = crossings.map((x) => wireTreeOf(x.edge.vertex));
        const ends0 = [v0, v1].filter((v): v is Vertex => !!v).map((v) => wireTreeOf(v));
        const all = [...trees, ...ends0];
        for (let i = 0; i < all.length; i++) {
            for (let j = i + 1; j < all.length; j++) if (all[i] === all[j]) return fallback('closes-loop');
        }
        crossings.sort((a, b) => a.t - b.t);
    }
    return { ok: true, wall, trim, start: ends[0], end: ends[2], crossings };
}

/** The 3D circumcenter of three points, carried onto `host`, as a `(u, v)` near `u0`; `null` when it does not land. */
function circumcenterUV(host: Face, pts: Vector3[], closed: boolean, u0: number): [number, number] | null {
    const [a, b, c] = pts;
    const ab = b.clone().sub(a), ac = c.clone().sub(a);
    const n = ab.clone().cross(ac);
    const n2 = n.lengthSq();
    if (!(n2 > 0)) return null;
    const cc = a.clone().add(
        ac.clone().cross(n).multiplyScalar(ab.lengthSq()).add(n.clone().cross(ab).multiplyScalar(ac.lengthSq())).divideScalar(2 * n2),
    );
    const uv = projectPointToRuledUV(cc, host);
    if (!uv) return null;
    return [closed ? uv.u + Math.round(u0 - uv.u) : uv.u, uv.v];
}

/** A canonical key for the wire tree (connected wires) a vertex is on. */
function wireTreeOf(v: Vertex): string {
    let best = v.id;
    const seen = new Set<Vertex>([v]);
    const queue: Vertex[] = [v];
    while (queue.length > 0) {
        const x = queue.pop()!;
        if (x.id < best) best = x.id;
        for (const h of collectWholeVertexRing(x, 'ArcCurvedHost.wireTreeOf')) {
            const y = h.vertex;
            if (h.twin && !h.face && !h.twin.face && !seen.has(y)) { seen.add(y); queue.push(y); }
        }
    }
    return best;
}

function onAFace(mesh: HalfEdgeMesh, v: Vertex): boolean {
    for (const h of mesh.halfEdges.values()) {
        if (h.vertex === v && (h.face || h.twin?.face)) return true;
    }
    return false;
}

/**
 * Put a planned arc on its wall: the two ends (an existing free vertex,
 * or a new one at the trim's own end point) and the trim edge between
 * them. Returns the edge's half-edge from start to end.
 * @internal
 */
export function commitArcOnCurvedWall(mesh: HalfEdgeMesh, plan: Extract<CurvedArcPlan, { ok: true }>): HalfEdge[] {
    const tol = activeWeldTolerance();
    const v0 = mesh.findVertexAt(plan.start, tol) ?? mesh.addVertex(plan.start.clone());
    const v1 = mesh.findVertexAt(plan.end, tol) ?? mesh.addVertex(plan.end.clone());
    if (plan.crossings && plan.crossings.length > 0 && isGeodesicCircleTrim(plan.trim)) {
        return commitCrossingGeodesicArc(mesh, plan.wall, plan.trim, v0, v1, plan.crossings);
    }
    const he = withoutPlanarFaceDetection(() => mesh.makeFaceEdge(v0, v1));
    setEdgeCurve(he, plan.trim);
    // Every kernel op that makes a trim binds its host (a load rebuilds it).
    bindSurfaceTrimHost(plan.trim, plan.wall);
    return [he];
}

/**
 * ADR-108 D7, K1 — a geodesic arc that crosses geodesic arcs already on
 * the wall: each of those is split where it is crossed (a sweep span; the
 * new vertex on it), and the new arc is laid as pieces of the same circle
 * from crossing to crossing.
 */
function commitCrossingGeodesicArc(
    mesh: HalfEdgeMesh,
    wall: Face,
    trim: GeodesicCircleTrim,
    v0: Vertex,
    v1: Vertex,
    crossings: ReadonlyArray<{ edge: HalfEdge; point: Vector3; t: number }>,
): HalfEdge[] {
    const joints: Array<{ t: number; v: Vertex }> = [];
    for (const c of crossings) joints.push({ t: c.t, v: mesh.splitEdge(c.edge, c.point) });
    const ts = [0, ...joints.map((j) => j.t), 1];
    const vs = [v0, ...joints.map((j) => j.v), v1];
    const { startAngle, sweepAngle } = trim.uvCurve;
    const out: HalfEdge[] = [];
    for (let i = 0; i + 1 < vs.length; i++) {
        const piece: GeodesicCircleTrim = {
            type: 'surface-trim',
            hostFaceId: trim.hostFaceId,
            uvCurve: {
                ...trim.uvCurve,
                center: [trim.uvCurve.center[0], trim.uvCurve.center[1]],
                startAngle: startAngle + sweepAngle * ts[i],
                sweepAngle: sweepAngle * (ts[i + 1] - ts[i]),
            },
        };
        const he = withoutPlanarFaceDetection(() => mesh.makeFaceEdge(vs[i], vs[i + 1]));
        setEdgeCurve(he, piece);
        bindSurfaceTrimHost(piece, wall);
        out.push(he);
    }
    return out;
}
