/**
 * ADR-123 D10 (slice C2): Fold Curved Crease, a core verb. A flat
 * sheet of two panels joined by one curved crease folds by reflection
 * (`folding/CurvedFold.ts`): an arc crease to two cones, a cubic crease
 * drawn across the sheet to two mirrored cylinders. The panels become
 * ruled faces between exact rails (the faces the Developable Brush
 * makes), split along the rulings where the cylinder's fit has pieces.
 * One undo step; refuses with the model unchanged.
 *
 * The sheets taken (v1, plan 123 §4):
 *
 * - **Arc crease:** each panel an annular sector about the arc's center:
 *   the crease, a radial line at each end, and a concentric arc.
 * - **Cubic crease:** each panel a rectangle cut by the crease: a straight
 *   side at each end of the crease, both along one direction (the
 *   rulings), and a straight edge across them.
 *
 * Other outlines (a side oblique to the rulings, a hole, a second crease)
 * are refused with a reason; they wait for slice C4 and later.
 * @internal
 */
import { z } from 'zod';
import { Matrix4, Vector3 } from '../math/linear';
import { invertMatrix4 } from '../math/PinnedThreeMath';
import type { BezierCurve, ArcCurve, EdgeCurve } from '../half-edge/EdgeCurve';
import { LINE_CURVE, edgeCurveFromJSON, edgeCurveToJSON } from '../half-edge/EdgeCurve';
import { carryCurve } from '../math/CarryCurve';
import type { CurvedFoldRecord } from '../half-edge/CurvedFoldRecord';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import type { IGeometryKernel } from '../IGeometryKernel';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { collectVertexRing } from '../half-edge/VertexRingWalk';
import { pointOnArc } from '../math/ArcMath';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL, RESOLUTION_REL } from '../math/tolerances/basis';
import { CURVED_FOLD_PATTERN_REL } from '../math/tolerances/folding';
import {
    planArcCreaseFold, planGraphCreaseFold,
    type ArcCreaseFold, type CurvedFoldRefusal, type GraphCreaseFold, type Vec2,
} from '../folding/CurvedFold';
import { reindexMovedVertices } from '../half-edge/ReindexMovedVertices';
import { stateChangeStep } from './stateChangeStep';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { FOLD_CURVED_CREASE_CODES } from './verbCodes';

/**
 * The operands of {@link foldCurvedCrease}.
 * @internal
 */
export const foldCurvedCreaseParams = z.object({
    creaseEdgeId: z.string().min(1).describe("The curved crease (an arc or a cubic Bezier edge, either half) of the edited Context's mesh; the faces on its two sides are the sheet."),
    degrees: z.number().min(-180).max(180).describe('The fold: positive a mountain, negative a valley. An arc crease folds this much all along; a cubic crease this much at its middle, more where it is steeper against the rulings.'),
    groundFaceId: z.string().min(1).optional().describe('The panel held still at the crease. Default: the larger.'),
});

/**
 * {@link foldCurvedCreaseParams} as a plain type.
 * @internal
 */
export interface FoldCurvedCreaseParams {
    /** The curved crease (an arc or a cubic Bézier edge, either half); the faces on its two sides are the sheet. */ readonly creaseEdgeId: string;
    /** The fold: positive a mountain, negative a valley; for a cubic crease, the angle at its middle. */ readonly degrees: number;
    /** The panel held still at the crease. Default: the larger. */ readonly groundFaceId?: string | undefined;
}

/**
 * What {@link foldCurvedCrease} did.
 * @internal
 */
export interface FoldCurvedCreaseValue {
    /** `cones` for an arc crease, `cylinders` for a cubic one. */
    readonly family: 'cones' | 'cylinders';
    /** The fold along the crease, degrees, least and most. */
    readonly foldRange: readonly [number, number];
    /** How far the folded crease, unfolded, lies from the drawn one (0 for an arc). */
    readonly deviation: number;
    /** The sheet's faces after the fold. */
    readonly faceIds: readonly string[];
    /** The crease's edges after the fold (several where the fit has pieces). */
    readonly creaseEdgeIds: readonly string[];
}

/**
 * Why a sheet cannot fold along its curved crease.
 * @internal
 */
export type CurvedFoldSheetRefusal =
    | 'unknown-crease' | 'crease-not-curved' | 'not-two-panels' | 'not-flat' | 'panel-shape' | 'sheet-edited' | CurvedFoldRefusal;

const MESSAGES: Record<CurvedFoldSheetRefusal, string> = {
    'unknown-crease': 'That edge is not in this model.',
    'crease-not-curved': 'Fold Curved Crease folds along an arc or a cubic curve with a face on each side.',
    'not-two-panels': 'The curved crease must join two faces with no holes, and the crease must be their only edge in common.',
    'not-flat': 'The two faces must be flat and lie in one plane.',
    'sheet-edited': 'The sheet has changed since it was folded, so its flat state no longer fits it.',
    'panel-shape': 'For now each side must be a band across the crease: straight sides along one direction and a straight edge across them, or for an arc a ring sector about its center.',
    'fold-out-of-range': 'The fold must be more than 0° and less than 180°.',
    'degenerate': 'The crease or the sheet has no extent.',
    'crease-not-graph': 'A line along the sheet\'s sides meets the crease twice: the crease must run across the sheet.',
    'crease-corner': 'The crease has a corner.',
    'too-steep': 'The crease is too steep against the sheet\'s sides to fold this far.',
    'arc-wraps': 'The arc would go round more than once folded this far.',
    'no-fit': 'The fold could not be made within the model\'s tolerance.',
};

class Refused extends Error {
    readonly reason: CurvedFoldSheetRefusal;
    constructor(reason: CurvedFoldSheetRefusal, detail?: string) {
        super(detail ? `${MESSAGES[reason]} (${detail})` : MESSAGES[reason]);
        this.reason = reason;
    }
}

// ─── The sheet's plane ─────────────────────────────────────────────

interface Frame { o: Vector3; u: Vector3; v: Vector3; n: Vector3 }

const to2 = (f: Frame, p: Vector3): Vec2 => {
    const d = p.clone().sub(f.o);
    return [d.dot(f.u), d.dot(f.v)];
};
const to3 = (f: Frame, p: Vector3): Vector3 =>
    f.o.clone().addScaledVector(f.u, p.x).addScaledVector(f.v, p.y).addScaledVector(f.n, p.z);
const dir3 = (f: Frame, d: Vector3): Vector3 =>
    new Vector3().addScaledVector(f.u, d.x).addScaledVector(f.v, d.y).addScaledVector(f.n, d.z);

/** @internal */
export function loopOf(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    return mesh.getFaceHalfEdges(face, 'outer');
}

function newell(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n;
}

/** The face's boundary sampled (curved edges at a few points), for its normal and area. */
function boundaryPoints(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    const pts: Vector3[] = [];
    for (const h of loopOf(mesh, face)) {
        const a = h.twin!.vertex.position;
        pts.push(a.clone());
        const c = h.curve;
        if (c.type === 'line') continue;
        for (let i = 1; i < 8; i++) {
            const p = curvePoint(c, i / 8);
            if (!p) continue;
            // Walk the curve the way this half runs.
            const forward = curvePoint(c, 0)!.distanceTo(a) <= curvePoint(c, 1)!.distanceTo(a);
            pts.push(forward ? p : curvePoint(c, 1 - i / 8)!);
        }
    }
    return pts;
}

function curvePoint(c: EdgeCurve, t: number): Vector3 | null {
    if (c.type === 'arc') return pointOnArc(c, t);
    if (c.type === 'bezier-cubic') {
        const s = 1 - t, [p0, p1, p2, p3] = c.controls;
        return p0.clone().multiplyScalar(s * s * s).addScaledVector(p1, 3 * s * s * t).addScaledVector(p2, 3 * s * t * t).addScaledVector(p3, t * t * t);
    }
    return null;
}

// ─── Reading the sheet ─────────────────────────────────────────────

interface Sheet {
    crease: HalfEdge;            // the ground face's half
    ground: Face;
    other: Face;
    frame: Frame;
    scale: number;
}

function readSheet(mesh: HalfEdgeMesh, params: FoldCurvedCreaseParams): Sheet {
    const h0 = mesh.halfEdges.get(params.creaseEdgeId);
    if (!h0?.twin) throw new Refused('unknown-crease');
    if (h0.curve.type !== 'arc' && h0.curve.type !== 'bezier-cubic') throw new Refused('crease-not-curved');
    const f1 = h0.face, f2 = h0.twin.face;
    if (!f1 || !f2 || f1 === f2) throw new Refused('crease-not-curved');
    for (const f of [f1, f2]) {
        // A flat quad with two curved sides reads as `ruled`; flatness is checked below.
        if ((f.surface.kind !== 'planar' && f.surface.kind !== 'ruled') || f.innerLoops.length > 0) throw new Refused('not-two-panels');
    }
    const shared = loopOf(mesh, f1).filter((h) => h.twin?.face === f2);
    if (shared.length !== 1) throw new Refused('not-two-panels');

    const p1 = boundaryPoints(mesh, f1), p2 = boundaryPoints(mesh, f2);
    const n1 = newell(p1), n2 = newell(p2);
    const area = (n: Vector3) => n.length() / 2;
    let ground = area(n1) >= area(n2) ? f1 : f2;
    if (params.groundFaceId !== undefined) {
        if (params.groundFaceId !== f1.id && params.groundFaceId !== f2.id) throw new Refused('not-two-panels', 'the ground is not beside the crease');
        ground = params.groundFaceId === f1.id ? f1 : f2;
    }
    const other = ground === f1 ? f2 : f1;
    const n = (ground === f1 ? n1 : n2).clone().normalize();
    let scale = 0;
    const all = [...p1, ...p2];
    for (const p of all) scale = Math.max(scale, p.distanceTo(all[0]));
    if (!(scale > 0)) throw new Refused('degenerate');
    const flatTol = RESOLUTION_REL * scale;
    for (const p of all) if (Math.abs(p.clone().sub(all[0]).dot(n)) > flatTol) throw new Refused('not-flat');
    if (newell(ground === f1 ? p2 : p1).normalize().dot(n) < 1 - ANGULAR_RESOLUTION) throw new Refused('not-flat');

    const crease = h0.face === ground ? h0 : h0.twin;
    const o = crease.twin!.vertex.position.clone();
    const u = crease.vertex.position.clone().sub(o);
    u.addScaledVector(n, -u.dot(n));
    if (!(u.length() > 0)) throw new Refused('degenerate');
    u.normalize();
    return { crease, ground, other, frame: { o, u, v: new Vector3().crossVectors(n, u), n }, scale };
}

/** A panel's loop from the crease half `start`: `[crease, next, next, next]`, refused unless four edges. */
function quadFrom(mesh: HalfEdgeMesh, face: Face, start: HalfEdge): HalfEdge[] {
    const loop = loopOf(mesh, face);
    const i = loop.indexOf(start);
    if (loop.length !== 4 || i < 0) throw new Refused('panel-shape', `a side has ${loop.length} edges`);
    return [0, 1, 2, 3].map((k) => loop[(i + k) % 4]);
}

const lineDir2 = (f: Frame, h: HalfEdge): Vec2 => {
    const a = to2(f, h.twin!.vertex.position), b = to2(f, h.vertex.position);
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
};
const parallel = (a: Vec2, b: Vec2) => Math.abs(a[0] * b[1] - a[1] * b[0]) <= ANGULAR_RESOLUTION;

// ─── Cubic crease → cylinders ──────────────────────────────────────

interface Built { faces: Face[]; creaseEdges: HalfEdge[] }

interface CubicRead { plan: GraphCreaseFold; g: HalfEdge[]; o: HalfEdge[]; d: Vec2; cubic: [Vec2, Vec2, Vec2, Vec2]; yGround: number; yOther: number }

/** Check a cubic crease's sheet and plan its fold; nothing is changed. */
type CubicShape = Omit<CubicRead, 'plan'>;

/** Check a cubic crease's sheet: the panels' sides, the ruling direction and the crease; nothing is changed. */
function readCubicShape(mesh: HalfEdgeMesh, s: Sheet): CubicShape {
    const { frame } = s;
    const g = quadFrom(mesh, s.ground, s.crease);
    const o = quadFrom(mesh, s.other, s.crease.twin!);
    for (const h of [...g.slice(1), ...o.slice(1)]) if (h.curve.type !== 'line') throw new Refused('panel-shape', 'a curved side');
    // Ground: crease A→B, side at B (into the ground), the edge across, side back to A.
    const d2 = lineDir2(frame, g[1]);
    const d: Vec2 = [-d2[0], -d2[1]]; // from the ground into the side that folds
    for (const h of [g[1], g[3], o[1], o[3]]) if (!parallel(lineDir2(frame, h), d)) throw new Refused('panel-shape', 'the sides are not parallel');
    const across: Vec2 = [d[1], -d[0]];
    for (const h of [g[2], o[2]]) if (!parallel(lineDir2(frame, h), across)) throw new Refused('panel-shape', 'an edge across is not square to the sides');

    // The crease in the sheet's plane, P0 → P3 as stored.
    const curve = s.crease.curve as BezierCurve;
    const cubic = curve.controls.map((p) => to2(frame, p)) as unknown as [Vec2, Vec2, Vec2, Vec2];
    const dot = (p: Vec2, q: Vec2) => p[0] * q[0] + p[1] * q[1];
    const yGround = dot(to2(frame, g[2].vertex.position), d);
    const yOther = dot(to2(frame, o[2].vertex.position), d);
    return { g, o, d, cubic, yGround, yOther };
}

function readCubic(mesh: HalfEdgeMesh, s: Sheet, degrees: number): CubicRead {
    const shape = readCubicShape(mesh, s);
    const plan = planGraphCreaseFold({ crease: [shape.cubic], foldDegrees: degrees, rulingDirection: shape.d, tolerance: APPROXIMATION_REL * s.scale });
    if (!plan.ok) throw new Refused(plan.reason, plan.detail);
    return { plan, ...shape };
}

function foldCubic(mesh: HalfEdgeMesh, s: Sheet, degrees: number): { plan: GraphCreaseFold; built: Built } {
    const { frame } = s;
    const { plan, g, o, d, cubic, yGround, yOther } = readCubic(mesh, s, degrees);
    const curve = s.crease.curve as BezierCurve;
    const dot = (p: Vec2, q: Vec2) => p[0] * q[0] + p[1] * q[1];
    const e = plan.e;
    const xOf = (p: Vector3) => dot(to2(frame, p), e);

    // The drawn crease's point at x (x(t) is monotone: bisection).
    const creaseAt = (x: number): Vector3 => {
        const xs = cubic.map((p) => dot(p, e));
        const inc = xs[3] > xs[0];
        let lo = 0, hi = 1;
        for (let i = 0; i < 60; i++) {
            const m = (lo + hi) / 2, s1 = 1 - m;
            const xm = s1 * s1 * s1 * xs[0] + 3 * s1 * s1 * m * xs[1] + 3 * s1 * m * m * xs[2] + m * m * m * xs[3];
            if ((xm < x) === inc) lo = m; else hi = m;
        }
        return curvePoint(curve, (lo + hi) / 2)!;
    };
    const planePoint = (x: number, y: number) => to3(frame, new Vector3(x * e[0] + y * d[0], x * e[1] + y * d[1], 0));

    // Cut an edge at the given x values; returns the vertices in increasing x, ends included.
    const cutAt = (h: HalfEdge, xs: readonly number[], point: (x: number) => Vector3): Vertex[] => {
        let a = h.twin!.vertex, b = h.vertex;
        if (xOf(a.position) > xOf(b.position)) [a, b] = [b, a];
        const out = [a];
        let cur = mesh.findHalfEdge(a, b)!;
        for (const x of xs) {
            const v = mesh.splitEdge(cur, point(x));
            out.push(v);
            cur = mesh.findHalfEdge(v, b)!;
        }
        out.push(b);
        return out;
    };
    const inner = plan.knots.slice(1, -1);
    // Cut as lines: every curve is written afresh below.
    s.crease.curve = LINE_CURVE;
    s.crease.twin!.curve = LINE_CURVE;
    const creaseVs = cutAt(s.crease, inner, creaseAt);
    const groundVs = cutAt(g[2], inner, (x) => planePoint(x, yGround));
    const otherVs = cutAt(o[2], inner, (x) => planePoint(x, yOther));
    // Rulings across each panel at the knots.
    for (let j = 1; j < creaseVs.length - 1; j++) {
        for (const ends of [groundVs, otherVs]) splitBetween(mesh, ends[j], creaseVs[j]);
    }

    // Move every vertex and write every curve from the plan.
    const W = (p: Vector3) => to3(frame, p);
    const m = plan.knots.length - 1;
    const endOf = (c: { controls: readonly Vector3[] }, last: boolean) => W(c.controls[last ? 3 : 0]);
    const place = (vs: Vertex[], piece: (k: number) => { controls: readonly Vector3[] }) => {
        vs.forEach((v, j) => setPosition(mesh, v, endOf(piece(Math.min(j, m - 1)), j === m)));
    };
    place(creaseVs, (k) => plan.creasePiece(k));
    place(groundVs, (k) => plan.crossRail(k, yGround, 1));
    place(otherVs, (k) => plan.crossRail(k, yOther, 2));
    const creaseEdges: HalfEdge[] = [];
    const bez = (c: { controls: readonly Vector3[] }): BezierCurve => ({ type: 'bezier-cubic', controls: c.controls.map(W) as [Vector3, Vector3, Vector3, Vector3] });
    for (let k = 0; k < m; k++) {
        creaseEdges.push(writeCurve(mesh, creaseVs[k], creaseVs[k + 1], bez(plan.creasePiece(k))));
        writeCurve(mesh, groundVs[k], groundVs[k + 1], bez(plan.crossRail(k, yGround, 1)));
        writeCurve(mesh, otherVs[k], otherVs[k + 1], bez(plan.crossRail(k, yOther, 2)));
    }
    const faces = new Set<Face>();
    for (const h of creaseEdges) for (const f of [h.face, h.twin?.face]) if (f) faces.add(f);
    return { plan, built: { faces: [...faces], creaseEdges } };
}

/** Draw a straight edge between two vertices of one face, splitting it. */
function splitBetween(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): void {
    for (const h of collectVertexRing(a, mesh.halfEdges.size + 1, 'curvedFoldVerb')) {
        const f = h.face;
        if (f && loopOf(mesh, f).some((x) => x.vertex === b)) {
            mesh.splitFace(f, a, b);
            return;
        }
    }
    throw new Refused('panel-shape', 'a ruling leaves its panel');
}

function setPosition(mesh: HalfEdgeMesh, v: Vertex, p: Vector3): void {
    v.position.copy(p);
    mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
}

/** Give the edge between `a` and `b` its curve, running `a → b` (both halves share it). */
function writeCurve(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, curve: EdgeCurve): HalfEdge {
    const h = mesh.findHalfEdge(a, b);
    if (!h?.twin) throw new Error(`curvedFoldVerb: no edge ${a.id} → ${b.id}`);
    h.curve = curve;
    h.twin.curve = curve;
    return h;
}

// ─── Arc crease → cones ────────────────────────────────────────────

interface ArcRead { plan: ArcCreaseFold; g: HalfEdge[]; o: HalfEdge[]; c2: Vec2; r: number; startAngle: number; sweep: number }

/** Check an arc crease's sheet and plan its fold; nothing is changed. */
type ArcShape = Omit<ArcRead, 'plan'> & { ground: 'inside' | 'outside'; groundRadius: number; otherRadius: number };

/** Check an arc crease's sheet: ring sectors about its center; nothing is changed. */
function readArcShape(mesh: HalfEdgeMesh, s: Sheet): ArcShape {
    const { frame } = s;
    const arc = s.crease.curve as ArcCurve;
    const c2 = to2(frame, arc.center);
    const r = arc.radius;
    const g = quadFrom(mesh, s.ground, s.crease);
    const o = quadFrom(mesh, s.other, s.crease.twin!);
    const radial = (h: HalfEdge) => {
        if (h.curve.type !== 'line') return false;
        const a = to2(frame, h.twin!.vertex.position), b = to2(frame, h.vertex.position);
        return parallel(lineDir2(frame, h), norm2([a[0] - c2[0], a[1] - c2[1]])) && parallel(lineDir2(frame, h), norm2([b[0] - c2[0], b[1] - c2[1]]));
    };
    const concentric = (h: HalfEdge) => h.curve.type === 'arc' && h.curve.center.distanceTo(arc.center) <= RESOLUTION_REL * s.scale
        && Math.abs(Math.abs(h.curve.normal.dot(arc.normal)) - 1) <= ANGULAR_RESOLUTION;
    for (const q of [g, o]) if (!radial(q[1]) || !radial(q[3]) || !concentric(q[2])) throw new Refused('panel-shape');
    const gr = (g[2].curve as ArcCurve).radius;
    const ground = gr < r ? 'inside' : 'outside';

    // The arc in the sheet's plane: start at the curve's t = 0 point.
    const start = to2(frame, pointOnArc(arc, 0));
    const startAngle = Math.atan2(start[1] - c2[1], start[0] - c2[0]);
    const sweep = arc.sweepAngle * Math.sign(arc.normal.dot(frame.n));
    return { g, o, c2, r, startAngle, sweep, ground, groundRadius: gr, otherRadius: (o[2].curve as ArcCurve).radius };
}

function readArc(mesh: HalfEdgeMesh, s: Sheet, degrees: number): ArcRead {
    const { ground, groundRadius: _g, otherRadius: _o, ...shape } = readArcShape(mesh, s);
    const plan = planArcCreaseFold({ center: shape.c2, radius: shape.r, startAngle: shape.startAngle, sweepAngle: shape.sweep, ground, foldDegrees: degrees });
    if (!plan.ok) throw new Refused(plan.reason, plan.detail);
    return { plan, ...shape };
}

function foldArc(mesh: HalfEdgeMesh, s: Sheet, degrees: number): { plan: ArcCreaseFold; built: Built } {
    const { frame } = s;
    const { plan, g, o, c2, r, startAngle, sweep } = readArc(mesh, s, degrees);

    // Fractions of the sweep and flat radii, read before anything moves.
    const fracOf = (p: Vector3) => {
        const q = to2(frame, p);
        let a = Math.atan2(q[1] - c2[1], q[0] - c2[0]) - startAngle;
        a = Math.atan2(Math.sin(a), Math.cos(a));
        const f = a / sweep;
        return Math.abs(f) < 0.5 ? Math.max(0, f) : Math.min(1, f < 0 ? f + (2 * Math.PI) / Math.abs(sweep) : f);
    };
    const edges = [...new Set([...g, ...o])];
    const vertices = new Set<Vertex>();
    for (const h of edges) vertices.add(h.vertex).add(h.twin!.vertex);
    const flat = new Map<Vertex, Vec2>();
    for (const v of vertices) flat.set(v, to2(frame, v.position));
    const arcs = edges.filter((h) => h.curve.type === 'arc').map((h) => ({
        a: h.twin!.vertex, b: h.vertex, radius: (h.curve as ArcCurve).radius,
        fa: fracOf(h.twin!.vertex.position), fb: fracOf(h.vertex.position),
    }));

    const W = (p: Vector3) => to3(frame, p);
    for (const v of vertices) setPosition(mesh, v, W(plan.map(flat.get(v)!)!));
    let creaseEdge: HalfEdge | null = null;
    for (const a of arcs) {
        const ring = plan.ring(a.radius, a.fa, a.fb);
        const h = writeCurve(mesh, a.a, a.b, { ...ring, center: W(ring.center), normal: dir3(frame, ring.normal), refAxis: dir3(frame, ring.refAxis) });
        if (a.radius === r) creaseEdge = h;
    }
    return { plan, built: { faces: [s.ground, s.other], creaseEdges: creaseEdge ? [creaseEdge] : [] } };
}

const norm2 = (p: Vec2): Vec2 => { const l = Math.hypot(p[0], p[1]); return [p[0] / l, p[1] / l]; }; // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split

// ─── The preview ───────────────────────────────────────────────────

/** Points each edge of a preview is drawn through, curved edges included. */
const PREVIEW_SAMPLES = 24;

/**
 * What {@link previewCurvedFold} shows: the sheet's outline folded, or why
 * the fold would be refused.
 * @internal
 */
export type CurvedFoldPreview =
    | { ok: true; family: 'cones' | 'cylinders'; foldRange: [number, number]; segments: Vector3[] }
    | { ok: false; code: CurvedFoldSheetRefusal; message: string };

/**
 * The fold {@link applyCurvedFold} would make, as segment pairs (in the
 * mesh's frame) along both panels' outlines, through the same planner;
 * the mesh is not changed. The Fold tool's preview (slice C3).
 * @internal
 */
export function previewCurvedFold(kernel: IGeometryKernel, params: FoldCurvedCreaseParams): CurvedFoldPreview {
    return curvedFoldPreviewer(kernel, params)(params.degrees);
}

/**
 * {@link previewCurvedFold} for one sheet at any angle, read once: a
 * folded sheet (one keeping its flat state, C4b) is laid flat in a copy
 * here, not at every angle a drag asks for.
 * @internal
 */
export function curvedFoldPreviewer(kernel: IGeometryKernel, params: Omit<FoldCurvedCreaseParams, 'degrees'>): (degrees: number) => CurvedFoldPreview {
    const refused = (code: CurvedFoldSheetRefusal) => () => ({ ok: false as const, code, message: MESSAGES[code] });
    if (!(kernel instanceof HalfEdgeMesh)) return refused('unknown-crease');
    let mesh = kernel;
    let at: Omit<FoldCurvedCreaseParams, 'degrees'> = params;
    try {
        const h0 = mesh.halfEdges.get(params.creaseEdgeId);
        if (h0?.curvedFold) {
            const copy = new HalfEdgeMesh();
            copy.fromJSON(mesh.toJSON());
            const ground = refoldGround(copy, copy.halfEdges.get(h0.id)!, params.groundFaceId);
            const flat = applyCurvedFold(copy, { creaseEdgeId: h0.id, degrees: 0 });
            mesh = copy;
            at = { creaseEdgeId: flat.creaseEdgeIds[0], groundFaceId: ground(copy.halfEdges.get(flat.creaseEdgeIds[0])!) };
        }
    } catch (e) {
        if (e instanceof VerbOperandError) return refused(e.code as CurvedFoldSheetRefusal);
        throw e;
    }
    return (degrees) => {
        try {
            const sheet = readSheet(mesh, { ...at, degrees });
            const { frame } = sheet;
            const family = sheet.crease.curve.type === 'arc' ? 'cones' as const : 'cylinders' as const;
            // At 0 (a folded sheet laid flat) the outline is the flat sheet's own.
            const { plan, g, o } = degrees === 0
                ? { plan: { family, foldRange: [0, 0] as const, map: (p: Vec2) => new Vector3(p[0], p[1], 0) }, g: loopOf(mesh, sheet.ground), o: loopOf(mesh, sheet.other) }
                : sheet.crease.curve.type === 'arc' ? readArc(mesh, sheet, degrees) : readCubic(mesh, sheet, degrees);
            const segments: Vector3[] = [];
            for (const h of new Set([...g, ...o])) {
                const a = h.twin!.vertex.position, b = h.vertex.position;
                const c = h.curve;
                const forward = c.type === 'line' || curvePoint(c, 0)!.distanceTo(a) <= curvePoint(c, 0)!.distanceTo(b);
                let prev: Vector3 | null = null;
                for (let i = 0; i <= PREVIEW_SAMPLES; i++) {
                    const t = i / PREVIEW_SAMPLES;
                    const flat = c.type === 'line' ? a.clone().lerp(b, t) : curvePoint(c, forward ? t : 1 - t)!;
                    const folded = plan.map(to2(frame, flat));
                    const p = folded ? to3(frame, folded) : null;
                    if (p && prev) segments.push(prev, p);
                    prev = p;
                }
            }
            return { ok: true, family: plan.family, foldRange: [plan.foldRange[0], plan.foldRange[1]], segments };
        } catch (e) {
            if (e instanceof Refused) return { ok: false, code: e.reason, message: e.message };
            throw e;
        }
    };
}

/**
 * A two-panel sheet the Fold tool may fold along its curved crease, held
 * at one face: the crease (that face's half), the faces on each side
 * (one each while flat; a folded sheet's strips, C4b), the crease's
 * ends, the held face's front (unit), all in the mesh's frame, and the
 * fold it has now (degrees from flat, positive a mountain).
 * @internal
 */
export interface CurvedSheetGrip {
    creaseEdgeId: string;
    otherFaceId: string;
    heldFaceIds: string[];
    otherFaceIds: string[];
    start: Vector3;
    end: Vector3;
    front: Vector3;
    degrees: number;
}

/**
 * The curved crease joining face `faceId` to another face, or null when
 * the face has none, or more than one. A strip of a folded curved sheet
 * (one keeping its flat state) gives that sheet, folded as it is.
 * @internal
 */
export function curvedSheetAt(kernel: IGeometryKernel, faceId: string): CurvedSheetGrip | null {
    if (!(kernel instanceof HalfEdgeMesh)) return null;
    const face = kernel.faces.get(faceId);
    if (!face) return null;
    const loop = loopOf(kernel, face);
    const front = newell(boundaryPoints(kernel, face));
    if (!(front.lengthSq() > 0)) return null;
    const piece = loop.find((h) => h.curvedFold && h.twin?.face);
    if (piece) {
        const chain = creaseChain(kernel, piece);
        const onGround = piece.curvedFold!.ground;
        const first = chain[0], last = chain[chain.length - 1];
        return {
            creaseEdgeId: piece.id, otherFaceId: piece.twin!.face!.id,
            heldFaceIds: [...sideOf(kernel, piece)].map((f) => f.id), otherFaceIds: [...sideOf(kernel, piece.twin!)].map((f) => f.id),
            start: (onGround ? first.twin!.vertex : last.vertex).position.clone(),
            end: (onGround ? last.vertex : first.twin!.vertex).position.clone(),
            front: front.normalize(), degrees: piece.curvedFold!.degrees,
        };
    }
    const curved = loop.filter((h) => (h.curve.type === 'arc' || h.curve.type === 'bezier-cubic') && h.twin?.face && h.twin.face !== face);
    if (curved.length !== 1) return null;
    const h = curved[0];
    return {
        creaseEdgeId: h.id, otherFaceId: h.twin!.face!.id, heldFaceIds: [faceId], otherFaceIds: [h.twin!.face!.id],
        start: h.twin!.vertex.position.clone(), end: h.vertex.position.clone(), front: front.normalize(), degrees: 0,
    };
}

/**
 * The faces of a folded curved sheet on `half`'s side of its crease: reached from its face without crossing a piece.
 * @internal
 */
export function sideOf(mesh: HalfEdgeMesh, half: HalfEdge): Set<Face> {
    const side = new Set<Face>([half.face!]);
    for (const queue = [half.face!]; queue.length > 0;) {
        for (const h of loopOf(mesh, queue.pop()!)) {
            const f = h.twin?.face;
            if (!f || h.curvedFold || side.has(f)) continue;
            side.add(f);
            queue.push(f);
        }
    }
    return side;
}

/**
 * The message for a refusal code of {@link foldCurvedCrease}.
 * @internal
 */
export function curvedFoldMessage(code: CurvedFoldSheetRefusal): string {
    return MESSAGES[code];
}

// ─── The pattern as straight edges (slice C4) ─────────────────────

/** The most pieces a curved crease is written in. */
const PATTERN_MAX_PIECES = 256;

/**
 * A piece of a folded curved crease (one keeping its flat state) on the
 * boundary of one of the faces `faceIds`, or null.
 * @internal
 */
export function foldedCreaseAmong(kernel: IGeometryKernel, faceIds: readonly string[]): HalfEdge | null {
    if (!(kernel instanceof HalfEdgeMesh)) return null;
    for (const id of faceIds) {
        const face = kernel.faces.get(id);
        const h = face ? loopOf(kernel, face).find((x) => x.curvedFold) : undefined;
        if (h) return h;
    }
    return null;
}

/**
 * The flat two-panel sheet of a curved crease, drawn with straight edges
 * in a new mesh (in the sheet's plane, z = 0): the crease (and the arc
 * sides of a ring sector) as polylines within
 * {@link CURVED_FOLD_PATTERN_REL} of the sheet's size, and a ruling from
 * each polyline corner across each panel, so every strip is a face. The
 * crease's pieces keep its mark; the rulings are unmarked. For FOLD
 * export, which has no curves. `faceIds` must be the two faces.
 * @internal
 */
export function curvedSheetPattern(kernel: IGeometryKernel, faceIds: readonly string[]):
    | { ok: true; mesh: HalfEdgeMesh; pieces: number }
    | { ok: false; code: CurvedFoldSheetRefusal; message: string } {
    const refuse = (code: CurvedFoldSheetRefusal) => ({ ok: false as const, code, message: MESSAGES[code] });
    if (!(kernel instanceof HalfEdgeMesh)) return refuse('not-two-panels');
    // A folded curved sheet (slice C4b): its pattern is that of a copy laid flat from its record.
    const folded = foldedCreaseAmong(kernel, faceIds);
    if (folded) {
        const copy = new HalfEdgeMesh();
        copy.fromJSON(kernel.toJSON());
        try {
            const flat = applyCurvedFold(copy, { creaseEdgeId: folded.id, degrees: 0 });
            return curvedSheetPattern(copy, flat.faceIds);
        } catch (e) {
            if (e instanceof VerbOperandError) return refuse(e.code as CurvedFoldSheetRefusal);
            throw e;
        }
    }
    if (faceIds.length !== 2) return refuse('not-two-panels');
    const grip = curvedSheetAt(kernel, faceIds[0]);
    if (!grip || grip.otherFaceId !== faceIds[1]) return refuse('not-two-panels');
    try {
        const sheet = readSheet(kernel, { creaseEdgeId: grip.creaseEdgeId, degrees: 0 });
        const { frame, crease } = sheet;
        const tol = CURVED_FOLD_PATTERN_REL * sheet.scale;
        // Three rows of points: the crease, and the edge across each panel.
        let at: (t: number) => { crease: Vector3; ground: Vector3; other: Vector3 };
        if (crease.curve.type === 'arc') {
            const a = readArcShape(kernel, sheet);
            const ring = (rho: number, phi: number) => new Vector3(a.c2[0] + rho * Math.cos(phi), a.c2[1] + rho * Math.sin(phi), 0);
            at = (t) => {
                const phi = a.startAngle + a.sweep * t;
                return { crease: ring(a.r, phi), ground: ring(a.groundRadius, phi), other: ring(a.otherRadius, phi) };
            };
        } else {
            const c = readCubicShape(kernel, sheet);
            const curve = crease.curve as BezierCurve;
            const across = (p: Vec2, y: number) => {
                const k = y - (p[0] * c.d[0] + p[1] * c.d[1]);
                return new Vector3(p[0] + k * c.d[0], p[1] + k * c.d[1], 0);
            };
            at = (t) => {
                const p = to2(frame, curvePoint(curve, t)!);
                return { crease: new Vector3(p[0], p[1], 0), ground: across(p, c.yGround), other: across(p, c.yOther) };
            };
        }
        // Halve the pieces until every chord of every row is within tolerance.
        let n = 4;
        for (;; n *= 2) {
            const ok = [...Array(n).keys()].every((i) => {
                const p = at(i / n), q = at((i + 1) / n), m = at((i + 0.5) / n);
                return (['crease', 'ground', 'other'] as const).every((k) => m[k].distanceTo(p[k].clone().lerp(q[k], 0.5)) <= tol);
            });
            if (ok || n >= PATTERN_MAX_PIECES) break;
        }
        const samples = [...Array(n + 1).keys()].map((i) => at(i / n));
        const rows = { crease: samples.map((s) => s.crease), ground: samples.map((s) => s.ground), other: samples.map((s) => s.other) };

        const out = new HalfEdgeMesh();
        const vs = {
            crease: rows.crease.map((p) => out.addVertex(p)),
            ground: rows.ground.map((p) => out.addVertex(p)),
            other: rows.other.map((p) => out.addVertex(p)),
        };
        // The outline: along the ground's edge, up its far side, back along the other's edge, down its near side.
        const outline = [...vs.ground, vs.crease[n], ...[...vs.other].reverse(), vs.crease[0]];
        outline.forEach((v, k) => out.makeFaceEdge(v, outline[(k + 1) % outline.length]));
        const mark = crease.crease;
        for (let i = 0; i < n; i++) {
            const h = out.makeFaceEdge(vs.crease[i], vs.crease[i + 1]);
            if (mark && h.twin) { h.crease = { ...mark }; h.twin.crease = { ...mark }; }
        }
        for (let i = 1; i < n; i++) {
            out.makeFaceEdge(vs.crease[i], vs.ground[i]);
            out.makeFaceEdge(vs.crease[i], vs.other[i]);
        }
        return { ok: true, mesh: out, pieces: n };
    } catch (e) {
        if (e instanceof Refused) return refuse(e.reason);
        throw e;
    }
}

// ─── The edit ──────────────────────────────────────────────────────

// ─── The flat state, kept (slice C4b) ──────────────────────────────

/** The frame's map to the mesh: `(x, y, z)` in the frame to the point it names. */
const frameMatrix = (f: Frame) => new Matrix4().makeBasis(f.u, f.v, f.n).setPosition(f.o);

/** The record of `sheet` as it lies flat now, to keep on the crease the fold makes. */
function recordOf(mesh: HalfEdgeMesh, s: Sheet, degrees: number): Omit<CurvedFoldRecord, 'ground'> {
    const { frame, crease } = s;
    const toFrame = invertMatrix4(frameMatrix(frame));
    const g = quadFrom(mesh, s.ground, crease);
    const o = quadFrom(mesh, s.other, crease.twin!);
    const at = (v: Vertex): [number, number] => { const q = to2(frame, v.position); return [q[0], q[1]]; };
    const local = (c: EdgeCurve) => {
        const carried = carryCurve(c, toFrame);
        if (!carried) throw new Refused('degenerate', 'a curve would not carry into the sheet\'s frame');
        return edgeCurveToJSON(carried);
    };
    let plan: CurvedFoldRecord['plan'];
    if (crease.curve.type === 'arc') {
        const a = readArcShape(mesh, s);
        plan = { kind: 'arc', center: [a.c2[0], a.c2[1]], radius: a.r, startAngle: a.startAngle, sweepAngle: a.sweep, ground: a.ground };
    } else {
        const c = readCubicShape(mesh, s);
        plan = { kind: 'cubic', crease: c.cubic.map((p): [number, number] => [p[0], p[1]]) as [[number, number], [number, number], [number, number], [number, number]], rulingDirection: [c.d[0], c.d[1]], tolerance: APPROXIMATION_REL * s.scale };
    }
    const kind = (f: Face): 'planar' | 'ruled' => (f.surface.kind === 'ruled' ? 'ruled' : 'planar');
    return {
        degrees,
        plan,
        // Crease start and end; the held panel's far corners at the end and the start; the other's.
        corners: [at(crease.twin!.vertex), at(crease.vertex), at(g[1].vertex), at(g[2].vertex), at(o[2].vertex), at(o[1].vertex)],
        curves: {
            crease: local(crease.curve),
            ...(g[2].curve.type !== 'line' ? { groundEdge: local(g[2].curve) } : {}),
            ...(o[2].curve.type !== 'line' ? { otherEdge: local(o[2].curve) } : {}),
        },
        surfaces: { ground: kind(s.ground), other: kind(s.other) },
    };
}

/**
 * Write `record` on every piece of the folded crease, each half saying
 * whether it lies on the held side: the faces reached from the held
 * corners without crossing the crease.
 */
function keepRecord(mesh: HalfEdgeMesh, built: Built, groundCorners: ReadonlySet<Vertex>, record: Omit<CurvedFoldRecord, 'ground'>): void {
    const creaseHalves = new Set(built.creaseEdges.flatMap((h) => [h, h.twin!]));
    const ground = new Set(built.faces.filter((f) => mesh.getFaceVertices(f).some((v) => groundCorners.has(v))));
    for (const queue = [...ground]; queue.length > 0;) {
        for (const h of loopOf(mesh, queue.pop()!)) {
            const f = h.twin?.face;
            if (!f || creaseHalves.has(h) || ground.has(f) || !built.faces.includes(f)) continue;
            ground.add(f);
            queue.push(f);
        }
    }
    for (const half of creaseHalves) {
        half.curvedFold = { ...cloneRecordBody(record), ground: !!half.face && ground.has(half.face) };
    }
}

const cloneRecordBody = (r: Omit<CurvedFoldRecord, 'ground'>) => JSON.parse(JSON.stringify(r)) as Omit<CurvedFoldRecord, 'ground'>;

/** The plan `record` was folded by. */
function replan(record: CurvedFoldRecord): GraphCreaseFold | ArcCreaseFold {
    const p = record.plan;
    const plan = p.kind === 'cubic'
        ? planGraphCreaseFold({ crease: [p.crease], foldDegrees: record.degrees, rulingDirection: p.rulingDirection, tolerance: p.tolerance })
        : planArcCreaseFold({ center: p.center, radius: p.radius, startAngle: p.startAngle, sweepAngle: p.sweepAngle, ground: p.ground, foldDegrees: record.degrees });
    if (!plan.ok) throw new Refused('sheet-edited', 'its stored fold no longer plans');
    return plan;
}

/**
 * Where the fold put each of the record's corners, in the frame: the same
 * points the fold wrote (the fit's piece ends for a cubic crease, the
 * planner's map for an arc), so the placement found from them is exact.
 */
function foldedCorners(record: CurvedFoldRecord, plan: GraphCreaseFold | ArcCreaseFold): Vector3[] {
    if (plan.family === 'cones') return record.corners.map((c) => plan.map(c)!);
    const p = record.plan as Extract<CurvedFoldRecord['plan'], { kind: 'cubic' }>;
    const d = p.rulingDirection;
    const e = plan.e;
    const m = plan.knots.length - 1;
    const x = (c: Vec2) => c[0] * e[0] + c[1] * e[1];
    const y = (c: Vec2) => c[0] * d[0] + c[1] * d[1];
    const atEnd = (c: Vec2) => Math.abs(x(c) - plan.knots[m]) < Math.abs(x(c) - plan.knots[0]);
    const end = (piece: (k: number) => { controls: readonly Vector3[] }, c: Vec2) => (atEnd(c) ? piece(m - 1).controls[3] : piece(0).controls[0]).clone();
    const [cs, ce, gEnd, gStart, oEnd, oStart] = record.corners;
    return [
        end((k) => plan.creasePiece(k), cs), end((k) => plan.creasePiece(k), ce),
        end((k) => plan.crossRail(k, y(gEnd), 1), gEnd), end((k) => plan.crossRail(k, y(gStart), 1), gStart),
        end((k) => plan.crossRail(k, y(oEnd), 2), oEnd), end((k) => plan.crossRail(k, y(oStart), 2), oStart),
    ];
}

/** The rigid map taking points `from[0..2]` onto `to[0..2]` (the first three, not in a line). */
function rigidFrom(from: readonly Vector3[], to: readonly Vector3[]): Matrix4 | null {
    const basis = (p: readonly Vector3[]) => {
        const a = p[1].clone().sub(p[0]).normalize();
        const b = p[2].clone().sub(p[0]);
        b.addScaledVector(a, -b.dot(a));
        if (!(b.lengthSq() > 0)) return null;
        b.normalize();
        return new Matrix4().makeBasis(a, b, new Vector3().crossVectors(a, b)).setPosition(p[0]);
    };
    const f = basis(from), t = basis(to);
    return f && t ? t.multiply(invertMatrix4(f)) : null;
}

/** The pieces of the folded crease through `h0`, on its held side, in order from the crease's start. */
function creaseChain(mesh: HalfEdgeMesh, h0: HalfEdge): HalfEdge[] {
    const held = h0.curvedFold!.ground ? h0 : h0.twin!;
    const piece = (h: HalfEdge) => !!h.curvedFold?.ground;
    const out = (v: Vertex) => collectVertexRing(v, mesh.halfEdges.size + 1, 'curvedFoldVerb');
    const chain = [held];
    for (let h = held; ;) {
        const next = out(h.vertex).find((x) => x !== h.twin && piece(x));
        if (!next || chain.includes(next)) break;
        chain.push(next);
        h = next;
    }
    for (let h = held; ;) {
        const origin = h.twin!.vertex;
        const prev = out(origin).map((x) => x.twin!).find((x) => x !== h && piece(x));
        if (!prev || chain.includes(prev)) break;
        chain.unshift(prev);
        h = prev;
    }
    return chain;
}

/**
 * Lay a folded curved sheet back flat from the record on its crease
 * `h0`: the rulings the fold drew are taken out, the crease and the edges
 * across are one edge each again, every corner goes back where the record
 * puts it (placed where the sheet is now), and each edge and face is the
 * one it was drawn. Calls `changing` before its first change. Returns
 * the held half of the flat crease.
 */
function unfold(mesh: HalfEdgeMesh, h0: HalfEdge, changing: () => void): HalfEdge {
    const record = h0.curvedFold!;
    const chain = creaseChain(mesh, h0);
    const first = chain[0], last = chain[chain.length - 1];
    const cs = first.twin!.vertex, ce = last.vertex;
    // Each panel's loop, read along its face (a half-edge's start is its twin's end).
    const startOf = (h: HalfEdge) => h.twin!.vertex;
    const gStart = startOf(first.prev!), gEnd = last.next!.vertex;
    const after = (h: HalfEdge) => { const loop = loopOf(mesh, h.face!); return loop[(loop.indexOf(h) + 1) % loop.length]; };
    const oStart = after(first.twin!).vertex, oEnd = startOf(last.twin!.prev!);
    const corners = [cs, ce, gEnd, gStart, oEnd, oStart];
    if (new Set(corners).size !== 6) throw new Refused('sheet-edited', 'its corners are not where the fold left them');

    // Where the sheet is now: the rigid placement of the folded corners.
    const plan = replan(record);
    const folded = foldedCorners(record, plan);
    const place = rigidFrom(folded, corners.map((v) => v.position));
    const scale = Math.max(...record.corners.map((c) => Math.hypot(c[0] - record.corners[0][0], c[1] - record.corners[0][1]))); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
    if (!place || folded.some((p, i) => p.clone().applyMatrix4(place).distanceTo(corners[i].position) > APPROXIMATION_REL * scale)) {
        throw new Refused('sheet-edited', 'the sheet has been changed since it was folded');
    }
    changing();

    // The rulings, then the corners the fold added.
    const inner = new Set(chain.slice(1).map((h) => h.twin!.vertex));
    const added = new Set<Vertex>(inner);
    for (const v of inner) {
        for (const h of collectVertexRing(v, mesh.halfEdges.size + 1, 'curvedFoldVerb')) {
            if (h.curvedFold) continue;
            added.add(h.vertex);
            if (!mesh.killEdge(h)) throw new Refused('sheet-edited', 'a ruling would not come out');
        }
    }
    for (const v of added) if (!mesh.killVertex(v)) throw new Refused('sheet-edited', 'a corner the fold added would not come out');

    // Every corner, edge and face as drawn.
    record.corners.forEach((c, i) => setPosition(mesh, corners[i], new Vector3(c[0], c[1], 0).applyMatrix4(place)));
    const curve = (json: CurvedFoldRecord['curves']['crease']) => carryCurve(edgeCurveFromJSON(json), place) ?? LINE_CURVE;
    const crease = writeCurve(mesh, cs, ce, curve(record.curves.crease));
    crease.curvedFold = undefined;
    crease.twin!.curvedFold = undefined;
    writeCurve(mesh, gEnd, gStart, record.curves.groundEdge ? curve(record.curves.groundEdge) : LINE_CURVE);
    writeCurve(mesh, oStart, oEnd, record.curves.otherEdge ? curve(record.curves.otherEdge) : LINE_CURVE);
    for (const [a, b] of [[ce, gEnd], [gStart, cs], [cs, oStart], [oEnd, ce]] as const) writeCurve(mesh, a, b, LINE_CURVE);
    const surface = (f: Face, kind: 'planar' | 'ruled') => { f.surface = kind === 'ruled' ? makeQuadRuledSurface(loopOf(mesh, f)) : { kind: 'planar' }; };
    surface(crease.face!, record.surfaces.ground);
    surface(crease.twin!.face!, record.surfaces.other);
    reindexMovedVertices(mesh, new Set(corners.map((v) => v.id)));
    mesh.reindexFace(crease.face!);
    mesh.reindexFace(crease.twin!.face!);
    return crease;
}

/**
 * Which face of the flat sheet a refold of folded crease `h0` holds, given
 * the held half of the flat crease: the side `groundFaceId` lies on (any
 * of its strips), else the side the fold was held by. Read before the
 * sheet is laid flat.
 */
function refoldGround(mesh: HalfEdgeMesh, h0: HalfEdge, groundFaceId: string | undefined): (flat: HalfEdge) => string {
    const face = groundFaceId === undefined ? undefined : mesh.faces.get(groundFaceId);
    const onOther = !!face && [h0, h0.twin!].some((h) => !h.curvedFold!.ground && sideOf(mesh, h).has(face));
    return (flat) => (onOther ? flat.twin!.face!.id : flat.face!.id);
}

/**
 * Fold `mesh`'s sheet along its curved crease, in place. A crease already
 * folded (one that keeps its flat state) is laid flat first, so `degrees`
 * is the fold from flat, and 0 lays it flat. Throws
 * {@link VerbOperandError} (the mesh untouched) when it cannot.
 * @internal
 */
export function applyCurvedFold(mesh: HalfEdgeMesh, params: FoldCurvedCreaseParams): FoldCurvedCreaseValue {
    const h0 = mesh.halfEdges.get(params.creaseEdgeId);
    const before = mesh.toJSON();
    // A refusal before anything is changed leaves the mesh's objects as they are.
    let changed = false;
    try {
        let creaseEdgeId = params.creaseEdgeId;
        let groundFaceId = params.groundFaceId;
        if (h0?.curvedFold) {
            const family = h0.curvedFold.plan.kind === 'arc' ? 'cones' as const : 'cylinders' as const;
            const ground = refoldGround(mesh, h0, params.groundFaceId);
            const flat = unfold(mesh, h0, () => { changed = true; });
            if (params.degrees === 0) {
                return { family, foldRange: [0, 0], deviation: 0, faceIds: [flat.face!.id, flat.twin!.face!.id], creaseEdgeIds: [flat.id] };
            }
            // Folded again from flat, held on the side asked for (the side it was held by, unless told).
            creaseEdgeId = flat.id;
            groundFaceId = ground(flat);
        }
        const sheet = readSheet(mesh, { ...params, creaseEdgeId, groundFaceId });
        const record = recordOf(mesh, sheet, params.degrees);
        const groundCorners = new Set(mesh.getFaceVertices(sheet.ground).filter((v) => v !== sheet.crease.vertex && v !== sheet.crease.twin!.vertex));
        changed = true;
        const { plan, built } = sheet.crease.curve.type === 'arc'
            ? foldArc(mesh, sheet, params.degrees)
            : foldCubic(mesh, sheet, params.degrees);
        const moved = new Set<string>();
        for (const f of built.faces) {
            const hes = loopOf(mesh, f);
            if (hes.length === 4) f.surface = makeQuadRuledSurface(hes);
            for (const h of hes) moved.add(h.vertex.id);
        }
        keepRecord(mesh, built, groundCorners, record);
        reindexMovedVertices(mesh, moved);
        for (const f of built.faces) mesh.reindexFace(f);
        return {
            family: plan.family,
            foldRange: [plan.foldRange[0], plan.foldRange[1]],
            deviation: plan.family === 'cylinders' ? plan.deviation : 0,
            faceIds: built.faces.map((f) => f.id),
            creaseEdgeIds: built.creaseEdges.map((h) => h.id),
        };
    } catch (e) {
        if (changed) mesh.fromJSON(before);
        if (e instanceof Refused) throw new VerbOperandError(e.message, e.reason);
        throw e;
    }
}

/**
 * Fold a two-panel sheet along its curved crease, as one undo step named
 * `Fold Curved Crease`. Refuses with {@link CurvedFoldSheetRefusal}'s codes.
 * @internal
 */
export function foldCurvedCrease(ctx: MeshVerbContext, params: FoldCurvedCreaseParams, run?: VerbRunOptions): VerbOutcome<FoldCurvedCreaseValue, typeof FOLD_CURVED_CREASE_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: 'Fold Curved Crease', codes: FOLD_CURVED_CREASE_CODES, mesh,
        check: () => { // the preview's planner, model unchanged: `canRun` refuses what the commit would
            const m = activeMesh(ctx);
            const flat = params.degrees === 0 && !m.halfEdges.get(params.creaseEdgeId)?.curvedFold;
            const seen = flat ? { ok: false as const, code: 'fold-out-of-range' as const, message: MESSAGES['fold-out-of-range'] } : previewCurvedFold(m, params);
            if (!seen.ok) throw new VerbOperandError(seen.message, seen.code);
            return m;
        },
        // A refusal puts the mesh back and is no undo step.
        body: (_notify, m) => stateChangeStep(ctx.commandManager, m, 'Fold Curved Crease', () => applyCurvedFold(m, params)),
    }, run);
}
