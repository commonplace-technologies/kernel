/**
 * ADR-026 §G slice 3 — builds the rail view of a `trimmed-rail` face (see
 * `RailHostView.ts` for what the view is and who reads it).
 *
 * Lazy: it rides in the developed-arc chunk, registered on the
 * `trimmed-rail` implementation (`TrimmedRailImpl.railView`), so the view
 * builder and the by-value rail math stay off first paint. Until the chunk
 * loads a `trimmed-rail` face has no view (`railHostOf` → `null`), which
 * every hosting consumer already treats as "no rail host".
 * @internal
 */
import { newFace, newHalfEdge, newVertex } from './KernelJournal';
import { writeRingFromThreading } from './VertexRing';
import { storeSelfLoopSense } from './SelfLoopSense';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve, type EdgeCurve, type EllipseCurve } from './EdgeCurve';
import { ellipseNormal } from '../math/EllipseMath';
import type { FaceSurface, TrimmedRailFaceSurface } from './FaceSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { projectPointToRuledUV } from './PointLocation';
import {
    type RailCurveValue,
    railPairPoint,
    railPairSignature,
    railPairScale,
    railPoint,
} from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { isLangRoschelDevelopable } from '../math/BezierMath';

interface ViewMemo {
    sig: string;
    view: Face | null;
}
const memo = new WeakMap<Face, ViewMemo>();

/**
 * The rail view of a `trimmed-rail` face, or `null` when one cannot be
 * made to agree with the kernel's rail readers. Memoized per face by the
 * rails' values.
 * @internal
 */
export function railViewOf(face: Face): Face | null {
    const s = face.surface;
    if (s.kind !== 'trimmed-rail') return null;
    const sig = railPairSignature(s.rails);
    const hit = memo.get(face);
    if (hit && hit.sig === sig) return hit.view;
    const view = buildView(face.id, s);
    memo.set(face, { sig, view });
    return view;
}

/** Is `face` a rail view (not a face of any mesh)?
 * @internal */
export function isRailViewFace(face: Face): boolean {
    return views.has(face);
}
const views = new WeakSet<Face>();

/** An arc with its normal turned to agree with `toward`; the same points
 * at the same parameters. */
function arcFacing(c: ArcCurve, toward: Vector3): ArcCurve {
    if (c.normal.dot(toward) >= 0) return c;
    return {
        type: 'arc',
        center: c.center,
        normal: c.normal.clone().negate(),
        refAxis: c.refAxis,
        radius: c.radius,
        startAngle: -c.startAngle,
        sweepAngle: -c.sweepAngle,
    };
}

/** {@link arcFacing} for an ellipse (ADR-107): `V → −V` turns its derived
 * normal `U × V` over, and negating the angles keeps every point. */
function ellipseFacing(c: EllipseCurve, toward: Vector3): EllipseCurve {
    const n = ellipseNormal(c);
    if (!n || n.dot(toward) >= 0) return c;
    return {
        type: 'ellipse',
        center: c.center,
        axisU: c.axisU,
        axisV: c.axisV.clone().negate(),
        startAngle: -c.startAngle,
        sweepAngle: -c.sweepAngle,
    };
}

/** The edge a view's rail is: a trim rim (ADR-108 K4) is a row edge
 * by value, so an offset face hosts trims as its base does. */
function edgeCurveOf(c: RailCurveValue, toward: Vector3): EdgeCurve | null {
    if (c.type === 'segment') return LINE_CURVE;
    if (c.type === 'ellipse') return ellipseFacing(c, toward);
    if (c.type === 'trim-rim') return { ...c };
    return c.type === 'arc' ? arcFacing(c, toward) : c;
}

function buildView(id: string, s: TrimmedRailFaceSurface): Face | null {
    const rails = s.rails;
    const scale = railPairScale(rails);
    const tol = TOLERANCES.railSurfaceIncidenceRel * scale;
    let n = 0;
    const vertex = (p: Vector3): Vertex => newVertex({ id: `${id}:rail-view:v${n++}`, position: p, halfEdge: null });
    const a0 = railPoint(rails.railA, 0), a1 = railPoint(rails.railA, 1);
    const b0 = railPoint(rails.railB, 0), b1 = railPoint(rails.railB, 1);
    const closedA = a0.distanceTo(a1) <= tol, closedB = b0.distanceTo(b1) <= tol;
    if (closedA !== closedB) return null;
    const vA0 = vertex(a0), vA1 = closedA ? vA0 : vertex(a1);
    const vB0 = vertex(b0), vB1 = closedB ? vB0 : vertex(b1);
    // From rail A's plane toward rail B's: what the self-loop reading keys on.
    const toward = new Vector3().addVectors(b0, railPoint(rails.railB, 0.5))
        .sub(a0).sub(railPoint(rails.railA, 0.5));
    let h = 0;
    const half = (to: Vertex, curve: EdgeCurve): HalfEdge => newHalfEdge({
        id: `${id}:rail-view:h${h++}`,
        vertex: to,
        twin: null,
        next: null,
        prev: null,
        rotationNext: null,
        radialNext: null,
        face: null,
        curve,
    });
    const pair = (from: Vertex, to: Vertex, curve: EdgeCurve): [HalfEdge, HalfEdge] => {
        const x = half(to, curve), y = half(from, curve);
        x.twin = y; y.twin = x;
        return [x, y];
    };
    const view: Face = newFace({
        id,
        outerLoop: null,
        innerLoops: [],
        surface: { kind: 'planar' },
    });
    // Rail A walks `u = 0 → 1`; rail B walks `u = 1 → 0`.
    const curveA = edgeCurveOf(rails.railA, toward), curveB = edgeCurveOf(rails.railB, toward);
    if (!curveA || !curveB) return null;
    const [railA, railATwin] = pair(vA0, vA1, curveA);
    const [railB, railBTwin] = pair(vB1, vB0, curveB);
    let up: HalfEdge, down: HalfEdge;
    if (closedA) {
        // Curve sense: the wall walks rail A along u and rail B against it.
        storeSelfLoopSense(railA, railATwin);
        storeSelfLoopSense(railBTwin, railB);
        // One pillar, both halves in the wall (a monogon band).
        [up, down] = pair(vA1, vB1, LINE_CURVE);
    } else {
        up = pair(vA1, vB1, LINE_CURVE)[0];
        down = pair(vB0, vA0, LINE_CURVE)[0];
    }
    const loop = [railA, up, railB, down];
    for (let k = 0; k < 4; k++) {
        loop[k].next = loop[(k + 1) % 4];
        loop[(k + 1) % 4].prev = loop[k];
        loop[k].face = view;
    }
    view.outerLoop = railA;
    // A cap beyond each rail, so a self-loop rail has a face on both sides.
    for (const t of [railATwin, railBTwin]) {
        const cap: Face = newFace({ id: `${id}:rail-view:cap`, outerLoop: t, innerLoops: [], surface: { kind: 'planar' } });
        t.next = t; t.prev = t; t.face = cap;
    }
    writeRingFromThreading(loop); // ADR-109 phase 1: the wall's loop and both caps
    // The source kind is a claim carried from the face this one came
    // from; the view takes it only where the rails bear it out.
    const surface: FaceSurface = s.sourceKind === 'developable-bezier'
        && railA.curve.type === 'bezier-cubic' && railB.curve.type === 'bezier-cubic'
        && isLangRoschelDevelopable(railA, railB).ok
        ? { kind: 'developable-bezier', railA, railB }
        : { kind: 'ruled', railA, railB };
    view.surface = surface;

    // The kernel's own readers must see the surface the face carries.
    const check = 100 * tol;
    for (const [u, v] of [[0.13, 0.31], [0.5, 0.5], [0.87, 0.73]] as const) {
        const [pa] = sampleHalfEdgeAtParameters(railA, [u]);
        const [pb] = sampleHalfEdgeAtParameters(railB, [1 - u]);
        if (pa.distanceTo(railPoint(rails.railA, u)) > check) return null;
        if (pb.distanceTo(railPoint(rails.railB, u)) > check) return null;
        const p = railPairPoint(rails, u, v);
        const inv = projectPointToRuledUV(p, view);
        if (!inv || Math.sqrt(inv.distSq) > check) return null;
        const same = TOLERANCES.refitSeamClearance;
        if (Math.abs(inv.v - v) > same || Math.abs(inv.u - u) > same) return null;
    }
    views.add(view);
    return view;
}
