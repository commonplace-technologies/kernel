/**
 * ADR-117 D6 "Nudge toward a buildable frame" (Phase 4 slice 2): a frame
 * that is close to a more buildable row than the one it fills as is
 * offered the edit that makes it exact.
 *
 * - **Ruled.** Two opposite sides nearly straight (each within
 *   {@link PATCH_NUDGE_REL} of its chord, at least one of them curved):
 *   they become straight edges on the same ends, and the frame fills as
 *   the ruled face between the other two (one bent sheet, or strips).
 * - **Translation.** Corners on a parallelogram and each pair of opposite
 *   sides nearly translates of each other (within {@link PATCH_NUDGE_REL}
 *   of the frame's size): the far side of each pair becomes the exact
 *   translate of the near one (the frame's first and fourth sides are
 *   kept), and the frame fills as a translation surface (flat quad
 *   panels).
 *
 * No vertex moves: the corners stay, only edge curves change. A nudge is
 * offered only when every other face on a changed edge takes the new
 * curve as it is: a planar face whose plane holds it, or a recorded fill
 * (which is refitted, D4). The ruled row is offered before the
 * translation row, as D6 orders them.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { LINE_CURVE, type EdgeCurve } from './EdgeCurve';
import { facesAroundEdge, setEdgeCurve } from './RadialRingCore';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { fillFrameWithPatch, frameLoopFrom, frameSurface, type PatchFillClass, type PatchFillResult, type PatchFillRefusal } from './PatchFill';
import { sideAsRationalCubic } from '../math/CoonsPatch';
import { pointOnRationalBezier } from '../math/RationalBezierMath';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import type { FaceSurface } from './FaceSurface';

/**
 * How close a frame must be to a row for the tool to offer the nudge: a
 * side within 2 % of its chord's length of straight, or within 2 % of the
 * frame's size of the other side's translate. A gesture threshold, like
 * snapping's parallel and perpendicular apertures, not a tolerance: the
 * nudge makes the row exact.
 * @internal
 */
export const PATCH_NUDGE_REL = 0.02;

/** Samples along a side when its distance from a chord or a translate is measured. */
const NUDGE_SAMPLES = 32;

/**
 * The row a nudge makes exact.
 * @internal
 */
export type PatchNudgeRow = Extract<PatchFillClass, 'ruled' | 'translation'>;

/**
 * A nudge, planned: the row, the edges it changes (with their new
 * curves), how far the farthest changed point moves, and the fill the
 * frame then takes.
 * @internal
 */
export interface PatchNudgePlan {
    row: PatchNudgeRow;
    edits: Array<{ edge: HalfEdge; curve: EdgeCurve }>;
    /** The largest distance a point of a changed side moves. */
    moves: number;
    fill: PatchFillClass;
    surface: FaceSurface;
}

const RANK: Record<PatchFillClass, number> = { planar: 0, ruled: 1, translation: 2, 'doubly-curved': 3 };

const from = (h: HalfEdge) => h.twin!.vertex.position;
const to = (h: HalfEdge) => h.vertex.position;

/** The largest distance of the side's points from its chord. */
function offChord(h: HalfEdge): number {
    if (h.curve.type === 'line') return 0;
    const a = from(h), b = to(h);
    const d = b.clone().sub(a);
    const len2 = d.lengthSq();
    let worst = 0;
    for (const p of sampleHalfEdgeUniform(h, NUDGE_SAMPLES)) {
        const w = p.clone().sub(a);
        worst = Math.max(worst, w.addScaledVector(d, -w.dot(d) / len2).length());
    }
    return worst;
}

/** `curve` moved by `by`, or `null` for a kind that does not move whole. */
function translated(curve: EdgeCurve, by: Vector3): EdgeCurve | null {
    switch (curve.type) {
        case 'line':
            return LINE_CURVE;
        case 'arc':
            return { ...curve, center: curve.center.clone().add(by), normal: curve.normal.clone(), refAxis: curve.refAxis.clone() };
        case 'bezier-cubic': {
            const [p0, p1, p2, p3] = curve.controls.map((p) => p.clone().add(by));
            return { ...curve, controls: [p0, p1, p2, p3] };
        }
        case 'rational-bezier-cubic': {
            const [p0, p1, p2, p3] = curve.controls.map((p) => p.clone().add(by));
            return { ...curve, controls: [p0, p1, p2, p3] };
        }
        default:
            return null;
    }
}

/** Points along `curve` from `a` to `b` (the fill's reading of a side). */
function sideSamples(curve: EdgeCurve, a: Vector3, b: Vector3): Vector3[] | null {
    const c = sideAsRationalCubic(curve, a, b);
    if (typeof c === 'string') return null;
    const out: Vector3[] = [];
    for (let k = 0; k <= NUDGE_SAMPLES; k++) out.push(pointOnRationalBezier(c, k / NUDGE_SAMPLES));
    return out;
}

/** The largest distance from a point of `p` to the polyline `q`. */
function farthest(p: readonly Vector3[], q: readonly Vector3[]): number {
    let worst = 0;
    for (const x of p) {
        let best = Infinity;
        for (let i = 0; i + 1 < q.length; i++) {
            const a = q[i], d = q[i + 1].clone().sub(a);
            const t = Math.max(0, Math.min(1, x.clone().sub(a).dot(d) / Math.max(d.lengthSq(), Number.MIN_VALUE)));
            best = Math.min(best, x.distanceTo(a.clone().addScaledVector(d, t)));
        }
        worst = Math.max(worst, best);
    }
    return worst;
}

/** Whether every other face on `h`'s edge takes `curve` as it is. */
function neighborsTake(mesh: HalfEdgeMesh, h: HalfEdge, curve: EdgeCurve, size: number): boolean {
    const samples = sideSamples(curve, from(h), to(h));
    if (!samples) return false;
    for (const f of facesAroundEdge(h) as Face[]) {
        if (mesh.records.patchFills.has(f.id)) continue;
        if ((f.surface?.kind ?? 'planar') !== 'planar') return false;
        const vs = mesh.getFaceVertices(f).map((v) => v.position);
        // Newell's normal of the face's corners, through their centroid.
        const n = new Vector3();
        const o = new Vector3();
        vs.forEach((p, i) => {
            const q = vs[(i + 1) % vs.length];
            n.x += (p.y - q.y) * (p.z + q.z);
            n.y += (p.z - q.z) * (p.x + q.x);
            n.z += (p.x - q.x) * (p.y + q.y);
            o.add(p);
        });
        if (n.lengthSq() === 0) return false;
        n.normalize();
        o.divideScalar(vs.length);
        if (samples.some((p) => Math.abs(p.clone().sub(o).dot(n)) > RESOLUTION_REL * size)) return false;
    }
    return true;
}

/** What `loop` fills as with `edits` applied; the curves are put back before it returns. */
function fillWith(loop: HalfEdge[], edits: PatchNudgePlan['edits']): ReturnType<typeof frameSurface> {
    const saved = edits.map((e) => [e.edge, e.edge.curve, e.edge.twin!.curve] as const);
    try {
        for (const e of edits) {
            e.edge.curve = e.curve;
            e.edge.twin!.curve = e.curve;
        }
        return frameSurface(loop);
    } finally {
        for (const [h, c, t] of saved) {
            h.curve = c;
            h.twin!.curve = t;
        }
    }
}

/**
 * The nudge offered for the frame through `start`, or `null` when it is
 * already as buildable as a nudge would make it, or near no better row.
 * @internal
 */
export function planFrameNudge(mesh: HalfEdgeMesh, start: HalfEdge): PatchNudgePlan | null {
    const loop = frameLoopFrom(start);
    if (!loop) return null;
    const now = frameSurface(loop);
    const rankNow = typeof now === 'string' ? Infinity : RANK[now.fill];
    const [c00, c10, c11, c01] = [from(loop[0]), to(loop[0]), to(loop[1]), to(loop[2])];
    const size = Math.max(c00.distanceTo(c11), c10.distanceTo(c01));
    if (!(size > 0)) return null;

    const plans: PatchNudgePlan[] = [];
    const offer = (row: PatchNudgeRow, edits: PatchNudgePlan['edits'], moves: number) => {
        if (edits.length === 0 || RANK[row] >= rankNow) return;
        if (!edits.every((e) => neighborsTake(mesh, e.edge, e.curve, size))) return;
        const r = fillWith(loop, edits);
        if (typeof r === 'string' || RANK[r.fill] > RANK[row]) return;
        plans.push({ row, edits, moves, fill: r.fill, surface: r.surface });
    };

    // Ruled: a pair of opposite sides nearly straight.
    for (const [i, j] of [[0, 2], [1, 3]] as const) {
        const di = offChord(loop[i]), dj = offChord(loop[j]);
        const near = (h: HalfEdge, d: number) => d <= PATCH_NUDGE_REL * from(h).distanceTo(to(h));
        if (!near(loop[i], di) || !near(loop[j], dj)) continue;
        const edits = [loop[i], loop[j]].filter((h) => h.curve.type !== 'line').map((edge) => ({ edge, curve: LINE_CURVE as EdgeCurve }));
        offer('ruled', edits, Math.max(di, dj));
    }

    // Translation: corners on a parallelogram, opposite sides nearly translates.
    if (c10.clone().sub(c00).sub(c11.clone().sub(c01)).length() <= RESOLUTION_REL * size) {
        const edits: PatchNudgePlan['edits'] = [];
        let moves = 0;
        let near = true;
        // The far side of each pair (loop[2] runs c11 → c01, loop[1] c10 → c11)
        // becomes the near side (loop[0] c00 → c10, loop[3] c01 → c00) moved.
        for (const [keep, far, by, a, b] of [
            [loop[0], loop[2], c01.clone().sub(c00), c01, c11],
            [loop[3], loop[1], c10.clone().sub(c00), c10, c11],
        ] as const) {
            const curve = translated(keep.curve, by);
            const want = curve && sideSamples(curve, a, b);
            const have = sideSamples(far.curve, a, b);
            if (!curve || !want || !have) {
                near = false;
                break;
            }
            const d = Math.max(farthest(want, have), farthest(have, want));
            if (d > PATCH_NUDGE_REL * size) {
                near = false;
                break;
            }
            if (d > RESOLUTION_REL * size) {
                edits.push({ edge: far, curve });
                moves = Math.max(moves, d);
            }
        }
        if (near) offer('translation', edits, moves);
    }
    plans.sort((p, q) => RANK[p.row] - RANK[q.row] || p.moves - q.moves);
    return plans[0] ?? null;
}

/**
 * Apply the nudge {@link planFrameNudge} offers and fill the frame. `null`
 * when no nudge is offered (the mesh is untouched); otherwise the fill, or
 * its refusal (the caller's command puts the mesh back).
 * @internal
 */
export function nudgeFrameAndFill(mesh: HalfEdgeMesh, start: HalfEdge): (PatchFillResult & { nudge: PatchNudgePlan }) | PatchFillRefusal | null {
    const plan = planFrameNudge(mesh, start);
    if (!plan) return null;
    for (const e of plan.edits) setEdgeCurve(e.edge, e.curve);
    const r = fillFrameWithPatch(mesh, start);
    return typeof r === 'string' ? r : { ...r, nudge: plan };
}
