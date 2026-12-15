/**
 * Course fitting, slice 2 (plan 113 §2.2–2.3): the
 * developable that touches the skin along a course's edge, as a chain of
 * exact cone and cylinder pieces.
 *
 * ## Rulings
 *
 * The developable tangent to a surface along a curve on it (the envelope
 * of the surface's tangent planes there) has its rulings in the direction
 * CONJUGATE to the curve: with the edge's tangent `T = a·S_u + b·S_v` and
 * the second fundamental form `L, M, N`, the ruling is
 *
 *     r = x·S_u + y·S_v,   (x, y) ∝ (−(a·M + b·N),  a·L + b·M),
 *
 * so `II(T, r) = 0`. The second form is read from central differences of
 * the partials (`CENTRAL_DIFFERENCE_STEP`, as `CurvatureField` does), so
 * any skin with partials has it. Where the skin is flat the ruling is any
 * direction; the one across the edge in the tangent plane is taken.
 *
 * ## Exact pieces
 *
 * The true developable is a general torsal surface. It is stored as a
 * chain of cones and cylinders (the decomposition in Shelden, Ch VI.B): between
 * two nodes of the edge, the piece is the cone from the point where the
 * two nodes' rulings meet (or the cylinder along them, when parallel)
 * through the edge's Bézier piece. For neighboring rulings to meet, each
 * node's ideal ruling is projected into the plane of the previous ruling
 * and the node: the change is the skew of two neighboring ideal rulings,
 * second order in the node spacing, and it does not accumulate (each node
 * starts again from its own ideal ruling).
 *
 * A cone piece's far rail is the edge piece's image under the homothety
 * about the apex (`makeConicPartner`), a cylinder piece's its translate
 * (`makeCylindricalPartner`); each strip satisfies the Lang–Röschel ladder
 * identically, so it is a `developable-bezier` face, `constructed`, with
 * no new face kind. Neighboring pieces share their ruling exactly, which
 * fixes each piece's scale from the last: the course's width along its
 * rulings is set by one number, its width at the first node.
 *
 * The chain is handed to `buildDevelopableChain`
 * (`half-edge/DevelopableChainBuild.ts`), the Developable Brush's builder.
 *
 * Pure geometry: nothing is added to the mesh here.
 * @internal
 */
import { Vector3 } from '../../math/linear';
import type { BezierCurve } from '../../half-edge/EdgeCurve';
import { makeConicPartner, makeCylindricalPartner, pointOnBezier, splitBezierAtParameter } from '../../math/BezierMath';
import type { ChainDecomposition, ChainStrip } from '../../math/DevelopableChain';
import { ANGULAR_RESOLUTION, CENTRAL_DIFFERENCE_STEP } from '../../math/tolerances/basis';
import {
    COURSE_CONJUGATE_FULL, COURSE_CONJUGATE_NONE, COURSE_FLAT_CURVATURE_REL, COURSE_MAX_NODES, COURSE_PANEL_SWING, COURSE_PARALLEL_SIN, COURSE_PLANAR_REL, COURSE_RULING_TURN, COURSE_TWIST_TURN,
} from '../../math/tolerances/courses';
import { projectToSkin, skinNormal, type CourseEdge, type Skin, type SkinPoint } from './CourseSection';

// ─── The skin's second order ────────────────────────────────────────

/**
 * The skin's local frame and second fundamental form at a point: the
 * partials, the unit front normal, the first form `E, F, G` and the second
 * `L, M, N` against that normal.
 * @internal
 */
export interface SkinFrame {
    su: Vector3;
    sv: Vector3;
    n: Vector3;
    E: number; F: number; G: number;
    L: number; M: number; N: number;
}

function differenceBounds(t: number, h: number, t0: number, t1: number): { a: number; b: number } {
    const a = Math.max(t0, t - h);
    const b = Math.min(t1, t + h);
    return b > a ? { a, b } : { a: t - h, b: t + h };
}

/**
 * The frame at `sp`, or `null` where the parametrization is singular.
 * @internal
 */
export function skinFrame(sp: SkinPoint): SkinFrame | null {
    const surf = sp.face.surf;
    const { su, sv } = surf.partials(sp.u, sp.v);
    const n = skinNormal(sp);
    const lu = su.length(), lv = sv.length();
    if (!(Math.min(lu, lv) > ANGULAR_RESOLUTION * Math.max(lu, lv))) return null;
    if (!(su.clone().cross(sv).length() > ANGULAR_RESOLUTION * lu * lv)) return null;
    const du = differenceBounds(sp.u, CENTRAL_DIFFERENCE_STEP * (surf.u1 - surf.u0), surf.u0, surf.u1);
    const dv = differenceBounds(sp.v, CENTRAL_DIFFERENCE_STEP * (surf.v1 - surf.v0), surf.v0, surf.v1);
    const pu0 = surf.partials(du.a, sp.v), pu1 = surf.partials(du.b, sp.v);
    const pv0 = surf.partials(sp.u, dv.a), pv1 = surf.partials(sp.u, dv.b);
    const suu = pu1.su.clone().sub(pu0.su).divideScalar(du.b - du.a);
    const suv = pu1.sv.clone().sub(pu0.sv).divideScalar(du.b - du.a)
        .add(pv1.su.clone().sub(pv0.su).divideScalar(dv.b - dv.a)).multiplyScalar(0.5);
    const svv = pv1.sv.clone().sub(pv0.sv).divideScalar(dv.b - dv.a);
    return {
        su, sv, n,
        E: su.dot(su), F: su.dot(sv), G: sv.dot(sv),
        L: suu.dot(n), M: suv.dot(n), N: svv.dot(n),
    };
}

/** `X` (tangent to the skin) in the frame's `(S_u, S_v)` coordinates. */
function uvOf(fr: SkinFrame, X: Vector3): [number, number] {
    const p = X.dot(fr.su), q = X.dot(fr.sv);
    const det = fr.E * fr.G - fr.F * fr.F;
    return [(fr.G * p - fr.F * q) / det, (fr.E * q - fr.F * p) / det];
}

/**
 * The normal curvature of the skin in the tangent direction `X`, signed
 * against the front normal (positive where the skin curves toward its
 * front, so a course along `X` stands off toward the back).
 * @internal
 */
export function normalCurvature(fr: SkinFrame, X: Vector3): number {
    const [a, b] = uvOf(fr, X);
    const I = fr.E * a * a + 2 * fr.F * a * b + fr.G * b * b;
    const II = fr.L * a * a + 2 * fr.M * a * b + fr.N * b * b;
    return I > 0 ? II / I : 0;
}

/** The larger principal curvature's size at the frame. */
function largestCurvature(fr: SkinFrame): number {
    const det = fr.E * fr.G - fr.F * fr.F;
    const K = (fr.L * fr.N - fr.M * fr.M) / det;
    const H = (fr.E * fr.N - 2 * fr.F * fr.M + fr.G * fr.L) / (2 * det);
    return Math.abs(H) + Math.sqrt(Math.max(H * H - K, 0));
}

/**
 * One node of a course's edge: the skin point, the edge's tangent there,
 * the ideal ruling (unit, conjugate to the tangent, on the course's side)
 * and the skin's normal curvature along it.
 * @internal
 */
export interface CourseNode {
    at: SkinPoint;
    tangent: Vector3;
    ruling: Vector3;
    /** Normal curvature along `ruling`, signed against the front normal. */
    kappa: number;
    /** `ruling` is the conjugate direction (false where it was turned off a near-asymptotic edge). */
    conjugate: boolean;
}

/**
 * Why a course cannot be built, and where.
 * @internal
 */
export interface CourseRefusal {
    ok: false;
    code: 'course-fit.edge-of-regression' | 'course-fit.along-section' | 'course-fit.singular' | 'course-fit.too-many-pieces';
    reason: string;
    at: Vector3;
}

/**
 * The ideal ruling at `sp` for the edge tangent `T`, pointing to the
 * `side` of the section plane (`side · up > 0`).
 * @internal
 */
export function conjugateRuling(skin: Skin, sp: SkinPoint, T: Vector3, side: Vector3): CourseNode | CourseRefusal {
    const fr = skinFrame(sp);
    if (!fr) return { ok: false, code: 'course-fit.singular', reason: 'The skin’s parametrization is singular here.', at: sp.p.clone() };
    const Tt = T.clone().addScaledVector(fr.n, -T.dot(fr.n)).normalize();
    let r: Vector3;
    if (largestCurvature(fr) * skin.scale <= COURSE_FLAT_CURVATURE_REL) {
        r = fr.n.clone().cross(Tt);
    } else {
        const [a, b] = uvOf(fr, Tt);
        const x = -(a * fr.M + b * fr.N), y = a * fr.L + b * fr.M;
        r = fr.su.clone().multiplyScalar(x).addScaledVector(fr.sv, y);
        if (!(r.length() > 0)) r = fr.n.clone().cross(Tt);
    }
    r.normalize();
    // Where the section runs near an asymptotic direction of the skin (a
    // saddle's straight-ish row, a pillow's flat border), the conjugate
    // ruling turns toward the edge and the developable degenerates; where
    // it passes through the edge's direction it flips. There the ruling is
    // blended toward the edge's normal in the tangent plane: fully
    // conjugate while it makes COURSE_CONJUGATE_FULL or more with the edge,
    // fully across at COURSE_CONJUGATE_NONE or less, so neighboring
    // rulings stay close. A blended course no longer touches the skin to
    // second order, and the measured deviation narrows it.
    const across = fr.n.clone().cross(Tt).normalize();
    if (across.dot(side) < 0) across.negate();
    if (r.dot(across) < 0) r.negate();
    const off = Math.min(r.angleTo(Tt), Math.PI - r.angleTo(Tt));
    const beta = Math.min(1, Math.max(0, (COURSE_CONJUGATE_FULL - off) / (COURSE_CONJUGATE_FULL - COURSE_CONJUGATE_NONE)));
    const conjugate = beta === 0;
    if (!conjugate) r = r.multiplyScalar(1 - beta).addScaledVector(across, beta).normalize();
    if (!(r.dot(side) > COURSE_PARALLEL_SIN)) {
        return { ok: false, code: 'course-fit.along-section', reason: 'The skin’s rulings here lie in the section plane.', at: sp.p.clone() };
    }
    return { at: sp, tangent: Tt, ruling: r, kappa: normalCurvature(fr, r), conjugate };
}

/** The Bézier's unit tangent at `t`. */
function tangentAt(c: BezierCurve, t: number): Vector3 {
    const [P0, P1, P2, P3] = c.controls;
    const s = 1 - t;
    const d = new Vector3()
        .addScaledVector(new Vector3().subVectors(P1, P0), 3 * s * s)
        .addScaledVector(new Vector3().subVectors(P2, P1), 6 * s * t)
        .addScaledVector(new Vector3().subVectors(P3, P2), 3 * t * t);
    if (d.lengthSq() === 0) return new Vector3().subVectors(P3, P0).normalize();
    return d.normalize();
}

/**
 * A course's edge with its nodes' rulings: the edge's pieces split (by de
 * Casteljau, so the curve is unchanged) until neighboring ideal rulings
 * turn by at most `COURSE_RULING_TURN`.
 * @internal
 */
export interface RuledEdge {
    pieces: BezierCurve[];
    nodes: CourseNode[];
}

/**
 * Where an open course ends on the skin's outline: the outline's direction
 * there (tangent to the skin), and how far from the end the course's
 * rulings turn toward it.
 * @internal
 */
export interface CourseEnds {
    start: Vector3 | null;
    end: Vector3 | null;
    blend: number;
}

/** `r` turned toward the outline direction `b` (oriented like `r`) by `beta`, in the tangent plane. */
function blendToward(node: CourseNode, b: Vector3, beta: number): CourseNode {
    const nrm = node.tangent.clone().cross(node.ruling).normalize();
    const bt = b.clone().addScaledVector(nrm, -b.dot(nrm));
    if (bt.dot(node.ruling) < 0) bt.negate();
    const r = node.ruling.clone().multiplyScalar(1 - beta).addScaledVector(bt.normalize(), beta).normalize();
    return { ...node, ruling: r, conjugate: false };
}

/**
 * Read the rulings of `edge`, refining it where they turn fast. With
 * `ends`, an open edge's rulings turn toward the skin's outline over
 * `ends.blend` from each end, reaching its direction at the end, so the
 * course ends along the outline instead of overhanging it.
 * @internal
 */
export function ruleEdge(skin: Skin, edge: CourseEdge, side: Vector3, ends?: CourseEnds): RuledEdge | CourseRefusal {
    const p0 = edge.nodes[0].p, p1 = edge.nodes[edge.nodes.length - 1].p;
    const nodeAt = (sp: SkinPoint, c: BezierCurve, t: number): CourseNode | CourseRefusal => {
        const node = conjugateRuling(skin, sp, tangentAt(c, t), side);
        if ('ok' in node || !ends || edge.closed || !(ends.blend > 0)) return node;
        let out = node;
        for (const [b, at] of [[ends.start, p0], [ends.end, p1]] as const) {
            if (!b) continue;
            const beta = 1 - sp.p.distanceTo(at) / ends.blend;
            if (beta > 0) out = blendToward(out, b, Math.min(1, beta));
        }
        return out;
    };
    const pieces: BezierCurve[] = [];
    const nodes: CourseNode[] = [];
    const first = nodeAt(edge.nodes[0], edge.pieces[0], 0);
    if ('ok' in first) return first;
    nodes.push(first);
    for (let i = 0; i < edge.pieces.length; i++) {
        const end = nodeAt(edge.nodes[i + 1], edge.pieces[i], 1);
        if ('ok' in end) return end;
        // Split this piece until each part's end rulings are close.
        const stack: Array<{ c: BezierCurve; b: CourseNode }> = [{ c: edge.pieces[i], b: end }];
        while (stack.length > 0) {
            const { c, b } = stack[stack.length - 1];
            const a = nodes[nodes.length - 1];
            // Where the skin twists (a blended ruling), also split until one
            // piece's twist is small: a panel's drift grows by it each piece.
            const twisted = !a.conjugate || !b.conjugate;
            if (a.ruling.angleTo(b.ruling) <= COURSE_RULING_TURN && (!twisted || twistAngle(a.at.p, a.ruling, b.at.p, b.ruling) <= COURSE_TWIST_TURN)) {
                stack.pop();
                pieces.push(c);
                nodes.push(b);
                if (nodes.length > COURSE_MAX_NODES) {
                    return { ok: false, code: 'course-fit.too-many-pieces', reason: 'The skin turns too fast here for a course of pieces.', at: b.at.p.clone() };
                }
                continue;
            }
            const [left, right] = splitBezierAtParameter(c, 0.5);
            const midP = left.controls[3];
            const seed = a.at;
            const proj = projectToSkin(skin, midP, seed);
            const mid = nodeAt({ p: midP.clone(), face: proj.face, u: proj.u, v: proj.v }, right, 0);
            if ('ok' in mid) return mid;
            if (a.at.p.distanceTo(midP) <= ANGULAR_RESOLUTION * skin.scale) {
                return { ok: false, code: 'course-fit.too-many-pieces', reason: 'The skin’s rulings turn abruptly here (a crease in the skin).', at: midP.clone() };
            }
            stack.pop();
            stack.push({ c: right, b }, { c: left, b: mid });
        }
    }
    return { pieces, nodes };
}

// ─── The chain ──────────────────────────────────────────────────────

/**
 * One built piece: the strip handed to the builder, and its geometry.
 * @internal
 */
export interface CoursePiece {
    strip: ChainStrip;
    /** The cone's apex, or `null` for a cylinder. */
    apex: Vector3 | null;
    /** The ruling direction (a cylinder's), or the start ruling's (a cone's). */
    direction: Vector3;
    /** Width along the rulings at the piece's start and end. */
    w0: number;
    w1: number;
    /** The panel the piece belongs to (pieces of one panel share their rulings). */
    panel: number;
}

/**
 * A course's chain, ready to build: one chain per panel. A course is one
 * panel where the skin's rulings are conjugate; where the skin twists
 * (its conjugate ruling was blended off a near-asymptotic edge), the
 * course is cut into panels whose joints restart at the skin's ruling.
 * @internal
 */
export interface CourseChain {
    ok: true;
    chains: ChainDecomposition[];
    pieces: CoursePiece[];
    /** Width along the actual ruling at each node (a joint node: the ending panel's). */
    widths: number[];
    /** The actual ruling at each node (a joint node: the ending panel's). */
    rulings: Vector3[];
    /** Node indices where a new panel starts (not counting node 0). */
    joints: number[];
}

/**
 * The next actual ruling: the ideal ruling `r` at node `c1`, projected
 * into the plane of the previous actual ruling `d0` at `c0` and `c1`, so
 * the two meet (or are parallel). A refusal when the ruling runs along
 * the chord.
 */
function nextRuling(c0: Vector3, d0: Vector3, c1: Vector3, r: Vector3): Vector3 | CourseRefusal {
    const chord = c1.clone().sub(c0);
    const m = d0.clone().cross(chord);
    if (!(m.length() > COURSE_PARALLEL_SIN * chord.length())) {
        return { ok: false, code: 'course-fit.along-section', reason: 'The course’s ruling runs along its edge.', at: c0.clone() };
    }
    m.normalize();
    const next = r.clone().addScaledVector(m, -r.dot(m));
    if (!(next.length() > COURSE_PARALLEL_SIN)) {
        return { ok: false, code: 'course-fit.singular', reason: 'Neighboring rulings here are at right angles to a common plane.', at: c1.clone() };
    }
    return next.normalize();
}

/**
 * How far the ideal ruling `r1` at `c1` turns out of the plane of `d0` at
 * `c0` and `c1`, radians: the twist one piece's projection removes.
 */
function twistAngle(c0: Vector3, d0: Vector3, c1: Vector3, r1: Vector3): number {
    const d1 = nextRuling(c0, d0, c1, r1);
    return d1 instanceof Vector3 ? d1.angleTo(r1) : Math.PI;
}

/** Where `p0 + s·d0` meets `p1 + t·d1` (coplanar lines), as `s`, or `null` when parallel. */
function meet(p0: Vector3, d0: Vector3, p1: Vector3, d1: Vector3): number | null {
    const cr = d0.clone().cross(d1);
    const den = cr.lengthSq();
    if (!(Math.sqrt(den) > COURSE_PARALLEL_SIN)) return null;
    return p1.clone().sub(p0).cross(d1).dot(cr) / den;
}

/** The eight controls of a strip lie in one plane (to `COURSE_PLANAR_REL` of its size). */
function stripIsPlanar(a: BezierCurve, b: BezierCurve): boolean {
    const pts = [...a.controls, ...b.controls];
    const o = pts[0];
    let size = 0;
    for (const p of pts) size = Math.max(size, p.distanceTo(o));
    let n = new Vector3();
    for (let i = 1; i < pts.length && n.lengthSq() === 0; i++) {
        for (let j = i + 1; j < pts.length; j++) {
            const c = pts[i].clone().sub(o).cross(pts[j].clone().sub(o));
            if (c.length() > COURSE_PLANAR_REL * size * size) { n = c.normalize(); break; }
        }
    }
    if (n.lengthSq() === 0) return true;
    return pts.every((p) => Math.abs(p.clone().sub(o).dot(n)) <= COURSE_PLANAR_REL * size);
}

/**
 * The course's chain at start width `w0` (along the first ruling).
 *
 * Each node's actual ruling is its ideal ruling projected so it meets the
 * last (see the module notes). Where the ideal rulings are conjugate the
 * projection moves them by a second-order amount; where the skin twists
 * (an ideal ruling blended off a near-asymptotic edge) the projection
 * removes the twist and the actual ruling drifts from the ideal. When the
 * drift, times the width there, passes `driftLength`, a new panel starts
 * at that node from the ideal ruling: the course is cut there by a joint.
 *
 * A refusal when the rulings meet inside the course (an apex between its
 * edges: the developable's edge of regression).
 * @internal
 */
export function courseChain(edge: RuledEdge, w0: number, driftLength = Infinity): CourseChain | CourseRefusal {
    return coneChain(edge.pieces, edge.nodes.map((n) => n.ruling), w0, driftLength);
}

/**
 * {@link courseChain} with no skin: an edge as a chain of cubic Béziers
 * (`pieces[i]` ends where `pieces[i + 1]` starts), the ideal unit ruling at
 * each of its `pieces.length + 1` nodes, and the width along the first.
 * Each next ruling is the ideal projected to meet the last; the pieces are
 * exact cones and cylinders (`developable-bezier` strips) for
 * `buildDevelopableChain`, one chain per panel. Shared with the
 * Developable Brush's no-chain fallback.
 * @internal
 */
export function coneChain(edgePieces: readonly BezierCurve[], idealRulings: readonly Vector3[], w0: number, driftLength = Infinity): CourseChain | CourseRefusal {
    const edge = { pieces: edgePieces, nodes: idealRulings.map((ruling, i) => ({ ruling, at: { p: i < edgePieces.length ? edgePieces[i].controls[0] : edgePieces[i - 1].controls[3] } })) };
    const n = edge.pieces.length;
    if (idealRulings.length !== n + 1) throw new Error('coneChain: one ruling per node');
    const pieces: CoursePiece[] = [];
    const widths: number[] = [w0];
    const rulings: Vector3[] = [edge.nodes[0].ruling.clone()];
    const joints: number[] = [];
    let panel = 0;
    let d0 = rulings[0];
    let top = edge.nodes[0].at.p.clone().addScaledVector(d0, w0);
    for (let i = 0; i < n; i++) {
        const railA = edge.pieces[i];
        const c0 = railA.controls[0], c1 = railA.controls[3];
        const ideal = edge.nodes[i + 1].ruling;
        let d1 = nextRuling(c0, d0, c1, ideal);
        if (!(d1 instanceof Vector3)) return d1;
        let wStart = top.clone().sub(c0).dot(d0);
        // A joint before this piece when it would drift too far. The new
        // panel starts at this node from the skin's own ruling turned back
        // past it by most of the drift the last panel gathered: the twist
        // is steady along a row, so the new panel's drift swings from one
        // side of the skin's ruling to the other, and runs twice as far.
        const prev = pieces[pieces.length - 1];
        if (prev && prev.panel === panel && d1.angleTo(ideal) * wStart > driftLength) {
            panel++;
            joints.push(i);
            const own = edge.nodes[i].ruling;
            const gathered = d0.clone().sub(own);
            d0 = own.clone().addScaledVector(gathered, -COURSE_PANEL_SWING).normalize();
            top = c0.clone().addScaledVector(d0, wStart);
            d1 = nextRuling(c0, d0, c1, ideal);
            if (!(d1 instanceof Vector3)) return d1;
            wStart = top.clone().sub(c0).dot(d0);
        }
        const s = meet(c0, d0, c1, d1);
        let railB: BezierCurve;
        let apex: Vector3 | null = null;
        let nextTop: Vector3;
        if (s === null || !Number.isFinite(s)) {
            railB = makeCylindricalPartner(railA, d0.clone().multiplyScalar(wStart));
            nextTop = c1.clone().addScaledVector(d0, wStart);
        } else {
            apex = c0.clone().addScaledVector(d0, s);
            // `top = apex + k·(c0 − apex)`; the apex lies between the edges
            // when `k ≤ 0` (the ruling passes through it on its way up).
            const k = 1 - wStart / s;
            if (!(k > 0)) {
                return { ok: false, code: 'course-fit.edge-of-regression', reason: 'The course’s rulings meet within its width: the skin twists too fast across it for this width.', at: apex.clone() };
            }
            railB = makeConicPartner(railA, apex, k);
            nextTop = railB.controls[3].clone();
        }
        const wEnd = nextTop.clone().sub(c1).dot(d1);
        if (!(wEnd > 0)) {
            return { ok: false, code: 'course-fit.edge-of-regression', reason: 'The course’s width closes to nothing here.', at: c1.clone() };
        }
        const planar = stripIsPlanar(railA, railB);
        const strip: ChainStrip = {
            type: 'strip',
            u0: i / n, u1: (i + 1) / n, w0: i / n, w1: (i + 1) / n,
            railA: cloneCurve(railA), railB,
            pieceClass: planar ? 'plane' : apex ? 'cone' : 'cylinder',
            kind: planar ? 'planar' : 'developable-bezier',
        };
        // Rail B junctions within a panel are one point (both pieces computed it).
        if (prev && prev.panel === panel) {
            const [, c1, c2, c3] = railB.controls;
            strip.railB = { ...railB, controls: [prev.strip.railB.controls[3].clone(), c1, c2, c3] };
        }
        pieces.push({ strip, apex, direction: d0.clone(), w0: wStart, w1: wEnd, panel });
        widths.push(wEnd);
        rulings.push(d1);
        d0 = d1;
        top = nextTop;
    }
    const chains: ChainDecomposition[] = [];
    for (let k = 0; k <= panel; k++) {
        const strips = pieces.filter((p) => p.panel === k).map((p) => p.strip);
        chains.push({ ok: true, pieces: strips, whole: strips.length === 1, worstResidual: 0 });
    }
    return { ok: true, chains, pieces, widths, rulings, joints };
}

function cloneCurve(c: BezierCurve): BezierCurve {
    return { type: 'bezier-cubic', controls: [c.controls[0].clone(), c.controls[1].clone(), c.controls[2].clone(), c.controls[3].clone()] };
}

/**
 * A point of piece `p` at edge parameter `t` and ruling fraction `v` (0 on the edge, 1 on the far rail).
 * @internal
 */
export function piecePoint(p: CoursePiece, t: number, v: number): Vector3 {
    const a = pointOnBezier(p.strip.railA, t), b = pointOnBezier(p.strip.railB, t);
    return a.lerp(b, v);
}
