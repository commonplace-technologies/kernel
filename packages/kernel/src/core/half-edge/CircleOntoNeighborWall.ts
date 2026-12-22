/**
 * ADR-026 4c-X — a circle drawn on a curved wall that runs on, over a
 * straight edge the wall shares with the wall next to it, onto that wall.
 *
 * Both walls unroll (a cylinder or cone, closed form, or a torsal wall:
 * an oblique cylinder or cone, a wall over a Bezier outline), so laid
 * flat side by side along the shared edge they are one piece of the
 * plane, as paper folded along a line is. A circle of the first wall is a
 * circle there; its part on the second wall is the circle of the same
 * radius about the same point, read in the second wall's development.
 * Unrolling is rigid, and both walls lay the shared edge out at its own
 * length, so the rigid motion taking the edge in the first development to
 * the edge in the second carries the center across (`glue`). Whether the
 * walls meet smoothly or at a crease does not matter: a crease is a fold
 * of the paper.
 *
 * A flat face across the edge (the side of a solid over a rounded
 * outline) is its own development: there the part of the circle is a
 * plain arc in the face's plane (`arcOntoFlatFace`).
 *
 * The center usually lies off the second wall. A closed-form development
 * is defined everywhere; a torsal one is continued past its end ruling
 * as the plane beyond it (`TorsalDevelopment.undevelopTorsalBeyond`).
 *
 * The result is checked where it matters: the points where the circle
 * crosses the shared edge, read through the first wall and through the
 * second, are the same points.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { bindSurfaceTrimHost, type ArcCurve, type DevelopedArc, type DevelopedArcTrim } from './EdgeCurve';
import { arcFromThreePoints, pointOnArc } from '../math/ArcMath';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { imprint } from './Imprint';
import { developSurfaceTrimHost as developHost } from './DevelopedArcTrim';
import { hasRails } from './FaceSurface';
import type { HostDevelopment } from './DevelopedArcTrim';
import { developedArcUV } from './DevelopedArcTrim';
import { developedFrame, polishOntoHost } from './DevelopedArcSplit';
import { developPoint, undevelopPoint, type AnyDevelopment } from '../math/RuledDevelopment';
import { undevelopTorsalBeyond } from '../math/TorsalDevelopment';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

type Dev = Extract<HostDevelopment, { ok: true }>;
type P2 = { x: number; y: number };

/** The `(u, v)` of a 3D point on a wall, and its developed point. */
function onWall(hd: Dev, host: Face, p: Vector3, tol: number): { u: number; v: number; d: P2 } | null {
    const uv = polishOntoHost(hd.surfaceAt, host, p);
    if (!uv || !(uv.gap <= tol)) return null;
    return { u: uv.u, v: uv.v, d: developPoint(hd.development, uv.u, uv.v) };
}

/** A developed point read back on a wall, past its end ruling too. */
function undevelopAnywhere(dev: AnyDevelopment, p: P2, nearU: number): { u: number; v: number } | null {
    const inv = undevelopPoint(dev, p, nearU);
    if (inv.ok) return { u: inv.u, v: inv.v };
    return dev.class === 'torsal' ? undevelopTorsalBeyond(dev, p) : null;
}

/**
 * The circle `a` of the wall `from` (rail host `fromHost`) restated on the
 * wall `host` across the straight edge `edge` the two share; `null` when
 * the edge is not a ruling of both, the circle does not cross it, or the
 * two readings of a crossing disagree beyond `tol`.
 * @internal
 */
export function circleAcrossRuling(
    from: Dev, fromHost: Face, a: DevelopedArc, edge: HalfEdge, host: Face, hd: Dev, tol: number,
): DevelopedArcTrim | null {
    if (edge.curve.type !== 'line' || !edge.twin) return null;
    const P = edge.twin.vertex.position, Q = edge.vertex.position;
    const aP = onWall(from, fromHost, P, tol), aQ = onWall(from, fromHost, Q, tol);
    const bP = onWall(hd, host, P, tol), bQ = onWall(hd, host, Q, tol);
    if (!aP || !aQ || !bP || !bQ) return null;
    // The edge's two ends, laid out at the same distance on both walls.
    const la = hypot2(aQ.d.x - aP.d.x, aQ.d.y - aP.d.y);
    const lb = hypot2(bQ.d.x - bP.d.x, bQ.d.y - bP.d.y);
    if (!(la > tol) || !(Math.abs(la - lb) <= tol)) return null;
    // The rigid motion: turn by `turn` about `aP`, then move `aP` to `bP`.
    const turn = libm.atan2(bQ.d.y - bP.d.y, bQ.d.x - bP.d.x) - libm.atan2(aQ.d.y - aP.d.y, aQ.d.x - aP.d.x);
    const c = libm.cos(turn), s = libm.sin(turn);
    const glue = (p: P2): P2 => {
        const x = p.x - aP.d.x, y = p.y - aP.d.y;
        return { x: bP.d.x + c * x - s * y, y: bP.d.y + s * x + c * y };
    };
    // The two walls on opposite sides of the edge once glued (one paper,
    // not one wall folded back over the other).
    const side = (o: P2, e: P2, p: P2) => Math.sign((e.x - o.x) * (p.y - o.y) - (e.y - o.y) * (p.x - o.x));
    const inA = glue(developPoint(from.development, 0.5, 0.5));
    const inB = developPoint(hd.development, 0.5, 0.5);
    if (side(bP.d, bQ.d, inA) * side(bP.d, bQ.d, inB) >= 0) return null;

    const fa = developedFrame(from.development, a.center[0], a.center[1]);
    if (!fa) return null;
    const cB = glue({ x: fa.cx, y: fa.cy });
    const cUV = undevelopAnywhere(hd.development, cB, (bP.u + bQ.u) / 2);
    if (!cUV) return null;
    const fb = developedFrame(hd.development, cUV.u, cUV.v);
    if (!fb) return null;
    const ring: DevelopedArcTrim = {
        type: 'surface-trim',
        hostFaceId: host.id,
        uvCurve: {
            type: 'developed-arc', center: [cUV.u, cUV.v], radius: a.radius,
            startAngle: a.startAngle + fa.frame + turn - fb.frame, sweepAngle: a.sweepAngle,
        },
    };
    bindSurfaceTrimHost(ring, host);

    // Where the circle crosses the edge: the same points from either wall.
    const ex = aQ.d.x - aP.d.x, ey = aQ.d.y - aP.d.y;
    const fx = aP.d.x - fa.cx, fy = aP.d.y - fa.cy;
    const A = ex * ex + ey * ey, B = 2 * (fx * ex + fy * ey), C = fx * fx + fy * fy - a.radius * a.radius;
    const disc = B * B - 4 * A * C;
    if (!(disc > 0)) return null;
    let crossed = 0;
    for (const sg of [-1, 1]) {
        const k = (-B + sg * Math.sqrt(disc)) / (2 * A);
        if (k < 0 || k > 1) continue;
        const px = aP.d.x + k * ex - fa.cx, py = aP.d.y + k * ey - fa.cy;
        const t = libm.atan2(py, px) - fa.frame - a.startAngle;
        const tt = ((t / a.sweepAngle) % 1 + 1) % 1;
        const ua = developedArcUV(from.development, a, tt);
        const ub = developedArcUV(hd.development, ring.uvCurve, tt);
        if (!ua || !ub) return null;
        if (!(from.surfaceAt(ua.u, ua.v).distanceTo(hd.surfaceAt(ub.u, ub.v)) <= tol)) return null;
        crossed++;
    }
    return crossed > 0 ? ring : null;
}

/** The crossings of the circle `a` (developed center `fa`) with the developed segment `aP → aQ`, as circle parameters. */
function edgeCrossings(a: DevelopedArc, fa: { cx: number; cy: number; frame: number }, aP: P2, aQ: P2): number[] {
    const ex = aQ.x - aP.x, ey = aQ.y - aP.y;
    const fx = aP.x - fa.cx, fy = aP.y - fa.cy;
    const A = ex * ex + ey * ey, B = 2 * (fx * ex + fy * ey), C = fx * fx + fy * fy - a.radius * a.radius;
    const disc = B * B - 4 * A * C;
    if (!(disc > 0)) return [];
    const out: number[] = [];
    for (const sg of [-1, 1]) {
        const k = (-B + sg * Math.sqrt(disc)) / (2 * A);
        if (k < 0 || k > 1) continue;
        const t = libm.atan2(aP.y + k * ey - fa.cy, aP.x + k * ex - fa.cx) - fa.frame - a.startAngle;
        out.push(((t / a.sweepAngle) % 1 + 1) % 1);
    }
    return out;
}

/** Samples an arc on a flat face is checked inside the face at. */
const FLAT_ARC_SAMPLES = 16;

/**
 * The part of the circle `a` of the wall `from` that lies on the flat face
 * `face` across the straight edge `edge`: the arc, in the face's plane,
 * of the same circle unrolled across the edge, from one crossing to the
 * other. `null` when the circle does not cross the edge twice, the face is
 * not on the far side once unrolled, or the arc does not lie in the face
 * (it would run off it again).
 * @internal
 */
function arcOntoFlatFace(
    mesh: HalfEdgeMesh, from: Dev, fromHost: Face, a: DevelopedArc, edge: HalfEdge, face: Face, tol: number,
): { curve: ArcCurve; start: Vector3; end: Vector3 } | null {
    if (edge.curve.type !== 'line' || !edge.twin) return null;
    const P = edge.twin.vertex.position, Q = edge.vertex.position;
    const aP = onWall(from, fromHost, P, tol), aQ = onWall(from, fromHost, Q, tol);
    if (!aP || !aQ) return null;
    const verts = mesh.getFaceVertices(face);
    const n = mesh.computePathNormal(verts);
    if (!(n.lengthSq() > 0)) return null;
    n.normalize();
    // The face's plane as its own development: x along the edge, y = n × x.
    const L = P.distanceTo(Q);
    const la = hypot2(aQ.d.x - aP.d.x, aQ.d.y - aP.d.y);
    if (!(L > tol) || !(Math.abs(la - L) <= tol)) return null;
    const xh = Q.clone().sub(P).divideScalar(L);
    const yh = new Vector3().crossVectors(n, xh);
    const fa = developedFrame(from.development, a.center[0], a.center[1]);
    if (!fa) return null;
    const ts = edgeCrossings(a, fa, aP.d, aQ.d);
    if (ts.length !== 2) return null;
    // The glue takes the edge to the x axis.
    const turn = -libm.atan2(aQ.d.y - aP.d.y, aQ.d.x - aP.d.x);
    const c = libm.cos(turn), s = libm.sin(turn);
    const glue = (p: P2): P2 => {
        const x = p.x - aP.d.x, y = p.y - aP.d.y;
        return { x: c * x - s * y, y: s * x + c * y };
    };
    const centroid = verts.reduce((m, v) => m.add(v.position), new Vector3()).divideScalar(verts.length).sub(P);
    const sideB = Math.sign(centroid.dot(yh));
    const sideA = Math.sign(glue(developPoint(from.development, 0.5, 0.5)).y);
    if (sideA === 0 || sideA === sideB) return null;
    const cB = glue({ x: fa.cx, y: fa.cy });
    const at = (x: number, y: number) => P.clone().addScaledVector(xh, x).addScaledVector(yh, y);
    // The crossings, read through the wall (the points its own stretch ends on).
    const ends = ts.map((t) => {
        const uv = developedArcUV(from.development, a, t);
        return uv ? from.surfaceAt(uv.u, uv.v) : null;
    });
    if (!ends[0] || !ends[1]) return null;
    for (const e of ends) {
        const g = e!.clone().sub(P);
        if (!(Math.abs(hypot2(g.dot(xh) - cB.x, g.dot(yh) - cB.y) - a.radius) <= tol) || !(Math.abs(g.dot(n)) <= tol)) return null;
    }
    const mid = at(cB.x, cB.y + sideB * a.radius);
    const curve = arcFromThreePoints(ends[0]!, mid, ends[1]!);
    // The whole arc in the face (not off it over another edge).
    for (let i = 1; i < FLAT_ARC_SAMPLES; i++) {
        if (pointInFaceTrimmedTriState(mesh, pointOnArc(curve, i / FLAT_ARC_SAMPLES), face) !== 'inside') return null;
    }
    return { curve, start: ends[0]!.clone(), end: ends[1]!.clone() };
}

/**
 * A wall the circle is drawn on, as {@link flatFaceArcs} reads it.
 * @internal
 */
export interface CircleWall { wall: Face; railHost: Face; hd: Dev; arc: DevelopedArc }

/**
 * An arc to draw on a flat face, and which way round its inside lies.
 * @internal
 */
export interface FlatFaceArc { face: Face; ic: { curve: ArcCurve; start: Vector3; end: Vector3 }; ccw: boolean }

/**
 * The parts of the walls' circles that run over a straight edge on to a
 * flat face next to them ({@link arcOntoFlatFace}). Read before anything
 * is drawn: a wall's own stretch splits the edge it ends on.
 * @internal
 */
export function flatFaceArcs(mesh: HalfEdgeMesh, walls: readonly CircleWall[], tol: number): FlatFaceArc[] {
    const out: FlatFaceArc[] = [];
    const done = new Set<Face>();
    for (const w of walls) {
        for (const h of mesh.getFaceHalfEdges(w.wall, 'outer')) {
            const n = h.twin?.face;
            if (!n || done.has(n) || n === w.wall) continue;
            const flat = n.surface.kind === 'planar' || (hasRails(n.surface) && (() => {
                const hd = developHost(n);
                return !hd.ok && hd.reason === 'development-deferred';
            })());
            if (!flat) continue;
            const ic = arcOntoFlatFace(mesh, w.hd, w.railHost, w.arc, h, n, tol);
            if (!ic) continue;
            done.add(n);
            // The circle runs counter-clockwise about the face, as it did
            // about its wall (unrolling keeps the sense): that half has the
            // inside on its left.
            const nFace = mesh.computePathNormal(mesh.getFaceVertices(n));
            out.push({ face: n, ic, ccw: ic.curve.normal.dot(nFace) * ic.curve.sweepAngle > 0 });
        }
    }
    return out;
}

/**
 * Draw {@link flatFaceArcs}' arcs, after the walls' own stretches (so each
 * ends on their vertices). Returns the halves that walk the circle on
 * (its inside on their left) and the faces inside.
 * @internal
 */
export function imprintFlatFaceArcs(mesh: HalfEdgeMesh, arcs: readonly FlatFaceArc[]): { edges: HalfEdge[]; inside: Face[] } {
    const edges: HalfEdge[] = [];
    const inside: Face[] = [];
    for (const { face, ic, ccw } of arcs) {
        if (!mesh.faces.has(face.id)) continue;
        const res = imprint(mesh, [ic], [face]);
        for (const e of res.edges) {
            if (e.curve.type !== 'arc' || !e.twin) continue;
            const startsAtStart = e.twin.vertex.position.distanceToSquared(ic.start) <= e.vertex.position.distanceToSquared(ic.start);
            const fwd = startsAtStart === ccw ? e : e.twin;
            edges.push(fwd);
            if (fwd.face && !inside.includes(fwd.face)) inside.push(fwd.face);
        }
    }
    return { edges, inside };
}
