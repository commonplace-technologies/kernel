/**
 * A marched face × face curve that is one ruling of a rail-pair face: its
 * inside nodes hold that face's rail parameter fixed (`u` on the first
 * face, `s` on the second), so the curve is the straight line
 * `A(u) → B(u)`. Two twisted walls of a loft whose corners pair the wrong
 * way round cross along such a line (`SelfCrossing.ts`); read as marched,
 * it had no exact edge to imprint. The trace's last node can slide along
 * the face's rail where it stops (a loft's wall, 3.6e-2 in `u`), so the
 * ends are put on the ruling at the end nodes' `v`.
 * @internal
 */
import type { FaceFaceCurve } from '../math/FaceIntersection';
import type { Vector3 } from '../math/linear';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { TOLERANCES } from '../math/KernelTolerances';
import { LINE_CURVE } from './EdgeCurve';
import { activeWeldTolerance } from './Cutter';
import { hasRails } from './FaceSurface';
import { railPairOfFace } from './RailPairOfFace';
import type { Face } from './HalfEdgeMesh';
import type { ImprintCurve } from './Imprint';
import { straightRailsFlat } from './StraightRails';

/**
 * `fc` as a straight segment along one ruling of `a` or `b`, or `null`
 * when it is not one.
 * @internal
 */
export function rulingSegment(fc: FaceFaceCurve, a: Face, b: Face, faces: ReadonlyMap<string, Face>): ImprintCurve | null {
    const form = fc.form;
    // Two inside nodes at least: a trace of three (a corner's sliver, its
    // middle node one of its ends again) holds nothing fixed.
    if (form.kind !== 'marched' || fc.closed || form.nodes.length < 4) return null;
    for (const [face, k, other, j] of [[a, 0, b, 2], [b, 2, a, 0]] as const) {
        if (!hasRails(face.surface)) continue;
        const inside = form.nodes.slice(1, -1);
        const u = inside.reduce((x, n) => x + n[k], 0) / inside.length;
        if (inside.some((n) => Math.abs(n[k] - u) > TOLERANCES.retagFullCircleSweep)) continue;
        const m = cachedFaceModel(face, { faces }, faceModel);
        if (typeof m === 'string' || !m.surf) continue;
        const first = form.nodes[0], last = form.nodes[form.nodes.length - 1];
        const start = m.surf.point(u, first[k + 1]), end = m.surf.point(u, last[k + 1]);
        const d = end.clone().sub(start);
        if (!(d.length() > activeWeldTolerance())) continue;
        const off = (p: typeof start): number => {
            const t = Math.max(0, Math.min(1, p.clone().sub(start).dot(d) / d.lengthSq()));
            return p.distanceTo(start.clone().addScaledVector(d, t));
        };
        // The other face meets that ruling at every inside node. (Not the
        // trace between its nodes: its first step, from where the march
        // was seeded at a corner the faces share, need not follow it.)
        const o = cachedFaceModel(other, { faces }, faceModel);
        const onOther = typeof o !== 'string' && o.surf
            ? inside.map((n) => o.surf!.point(n[j], n[j + 1]))
            : [0.25, 0.5, 0.75].map((x) => fc.point(x));
        if (onOther.some((p) => off(p) > activeWeldTolerance())) continue;
        return { curve: LINE_CURVE, start, end };
    }
    return null;
}

/**
 * `fc` as the straight segment between its ends when it is a ruling of
 * BOTH faces (each holds its rail parameter fixed at every inside node)
 * and runs along the chord between its ends: two cones sharing an apex
 * meet along lines through it (two ball sectors turned 60° apart),
 * which marched as curves with no exact chart, the rails collapsing at
 * the apex. The ends are the trace's own, so both operands cut the same
 * line. `null` otherwise.
 * @internal
 */
export function sharedRulingSegment(fc: FaceFaceCurve, a: Face, b: Face): ImprintCurve | null {
    const form = fc.form;
    if (form.kind !== 'marched' || fc.closed || form.nodes.length < 4) return null;
    if (!railPairOfFace(a) || !railPairOfFace(b)) return null;
    const inside = form.nodes.slice(1, -1);
    for (const k of [0, 2]) {
        const u = inside.reduce((x, n) => x + n[k], 0) / inside.length;
        if (inside.some((n) => Math.abs(n[k] - u) > TOLERANCES.retagFullCircleSweep)) return null;
    }
    const start = fc.point(0), end = fc.point(1);
    const d = end.clone().sub(start);
    if (!(d.length() > activeWeldTolerance())) return null;
    for (const t of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) {
        const p = fc.point(t);
        const q = start.clone().addScaledVector(d, Math.max(0, Math.min(1, p.clone().sub(start).dot(d) / d.lengthSq())));
        if (p.distanceTo(q) > activeWeldTolerance()) return null;
    }
    return { curve: LINE_CURVE, start, end };
}

/**
 * `fc` as a straight segment: a shared ruling, or a plane section that is
 * a segment or a ruling; `null` when it is neither. A marched trace along
 * one ruling of one face ({@link rulingSegment}) is read only where a
 * solid crosses itself (`SelfCrossing.ts`; a ruling of both faces is
 * {@link sharedRulingSegment}): the exact Boolean partners each operand's
 * curves with the other's, and a marched curve read as a line on one side
 * only is left unpartnered (ABC 00066878, `imprint:unpartnered`).
 * @internal
 */
export function straightSegment(fc: FaceFaceCurve): ImprintCurve | null {
    const form = fc.form;
    const straight = form.kind === 'ruling'
        || (form.kind === 'plane-section' && (form.record.kind === 'segment' || form.record.kind === 'ruling'));
    return straight && !fc.closed ? { curve: LINE_CURVE, start: fc.point(0), end: fc.point(1) } : null;
}

/** Whether `face` is flat: a plane, or two straight rails on one plane. */
function isFlat(face: Face): boolean {
    if (face.surface.kind === 'planar') return true;
    return hasRails(face.surface) && straightRailsFlat(face.surface.railA, face.surface.railB);
}

/**
 * `fc` as the straight segment between its ends when both faces are flat
 * and it runs along the chord between them: two flat faces meet along a
 * line. A flat face stored as two straight rails (a net's panel, a
 * cylinder's flat side) is marched against another like a curved one, and
 * where the curve runs along the rails, not across them, no ruling reads it
 * straight: the cut came out as a `surface-intersection` edge, and the
 * panel lost its certificate (a cylinder's side 3.5e-6 off a net's fold).
 * The ends are the trace's own, so both operands cut the same line.
 * @internal
 */
export function flatPairSegment(fc: FaceFaceCurve, a: Face, b: Face, faces: ReadonlyMap<string, Face>): ImprintCurve | null {
    const form = fc.form;
    if (form.kind !== 'marched' || fc.closed || !isFlat(a) || !isFlat(b)) return null;
    const start = fc.point(0), end = fc.point(1);
    const d = end.clone().sub(start);
    if (!(d.length() > activeWeldTolerance())) return null;
    const off = (p: Vector3): number => p.distanceTo(start.clone().addScaledVector(d, Math.max(0, Math.min(1, p.clone().sub(start).dot(d) / d.lengthSq()))));
    // Every node the march solved, on both surfaces, and the trace between them within the weld of the chord: a
    // face flat only to its planarity band (a bilinear face's corners a hair off one plane) can meet another along
    // a slightly bent curve, and such a curve is kept.
    for (const [face, k] of [[a, 0], [b, 2]] as const) {
        const m = cachedFaceModel(face, { faces }, faceModel);
        if (typeof m === 'string' || !m.surf) return null;
        for (const n of form.nodes) if (off(m.surf.point(n[k], n[k + 1])) > activeWeldTolerance()) return null;
    }
    for (let i = 1; i < FLAT_PAIR_PROBES; i++) if (off(fc.point(i / FLAT_PAIR_PROBES)) > activeWeldTolerance()) return null;
    return { curve: LINE_CURVE, start, end };
}

/** Steps along a marched curve at which {@link flatPairSegment} reads it against its chord. */
const FLAT_PAIR_PROBES = 64;
