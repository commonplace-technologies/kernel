/**
 * ADR-026 Phase 4c, slice 4c-0 — `imprintMonogon`: imprint a closed
 * one-edge curve onto a face, as a hole in the face plus a disc face
 * filling it.
 *
 * Topology (ADR-026 Amendment §4c.7, "Euler"):
 *
 *   - one new vertex on the curve's `t = 0` point;
 *   - one self-loop half-edge pair sharing the curve;
 *   - the DISC face, whose outer loop is one half of the pair;
 *   - the other half attached to the host face as an inner loop (`punchHole`).
 *
 *   ΔV = +1, ΔE = +1, ΔF = +1, ΔH = +1  ⇒  Δ(V − E + F − H) = 0, C and G
 *   unchanged.
 *
 * The signature is the design's shared op, `imprintMonogon(face, vertexPos,
 * curve, discSurface)`, so the curved-host case (a `developed-arc`
 * `SurfaceTrim` rim with a `host-patch` disc, slices 4c-2 / 4c-7) can reuse
 * it. This slice implements the PLANAR case only: an `ArcCurve` full circle
 * on a geometrically planar host (any descriptor — a cuboid top carries a
 * degenerate-planar `ruled` one), with a `planar` disc. Every other
 * combination is refused with a typed {@link ImprintMonogonRejection}
 * before the mesh is touched.
 *
 * Orientation. The stored arc is canonicalized so its `normal` is the
 * host's outward normal and its sweep is `+2π` (same circle, same `t = 0`
 * point). Together with `selfLoopArcForward`'s inner-loop rule this winds the
 * disc CCW about the host normal — the disc faces the same way as the host —
 * and the hole CW, which is ADR-006's inner-opposite-outer. Validator rule
 * 8c checks it on the densified ring.
 */

import { storeSelfLoopSense } from './SelfLoopSense';
import { newFace, newHalfEdge } from './KernelJournal';
import { writeRingFromThreading } from './VertexRing';
import { newEntityId } from './EntityId';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh, HalfEdge, Face, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve, ArcCurve, EllipseCurve } from './EdgeCurve';
import { pointOnEllipse } from '../math/EllipseMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { isArc, normalizeArcBasis } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import { pointOnArc, tessellateArcAdaptive } from '../math/ArcMath';
import { scaleFor, planarityBand, relativeCoincidenceTolerance } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { densifyLoop, newellNormal } from './ShortCurvedLoop';
import { arcRaycastDeviation } from './PlanarFaceRaycast';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { pieceCutFrom } from './FaceLineage';
import { containment } from './FaceContainment';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';

/**
 * Why an imprint was refused. The mesh is untouched in every case.
 *
 * - `face-not-in-mesh` — the host is not a live face of this mesh.
 * - `curve-unsupported` — the rim is not a full-circle `ArcCurve` (the
 *   `developed-arc` trim rim lands in 4c-2).
 * - `disc-surface-unsupported` — the disc descriptor is not `planar`
 *   (`host-patch` lands in 4c-7).
 * - `host-not-planar` — the host face has no single plane (a curved host
 *   takes the developed-circle path, 4c-2+).
 * - `curve-off-host-plane` — the circle is not in the host's plane.
 * - `vertex-off-curve` — `vertexPos` is not the curve's `t = 0` point.
 * - `ring-exits-face` — part of the circle lies outside the host's trimmed
 *   region (outside its outer loop, or inside an existing hole).
 * - `ring-meets-boundary` — an existing boundary of the host (outer loop or
 *   a hole) touches, crosses, or lies inside the circle. Crossings are
 *   refused in v1 (ADR-026 §4c.6); a hole inside the disc would belong to
 *   the disc, not the host.
 *
 * @internal
 */
export type ImprintMonogonRejectionReason =
    | 'face-not-in-mesh'
    | 'curve-unsupported'
    | 'disc-surface-unsupported'
    | 'host-not-planar'
    | 'curve-off-host-plane'
    | 'vertex-off-curve'
    | 'ring-exits-face'
    | 'ring-meets-boundary';

/**
 * Typed refusal from {@link imprintMonogon}. The mesh is not modified.
 *
 * @internal
 */
export class ImprintMonogonRejection extends Error {
    readonly reason: ImprintMonogonRejectionReason;
    constructor(reason: ImprintMonogonRejectionReason, detail: string) {
        super(`imprintMonogon: ${reason} — ${detail}`);
        this.name = 'ImprintMonogonRejection';
        this.reason = reason;
    }
}

/**
 * What {@link imprintMonogon} built.
 *
 * @internal
 */
export interface ImprintMonogonResult {
    /** The rim's single vertex. */
    vertex: Vertex;
    /** The new disc face. */
    disc: Face;
    /** The disc's outer-loop half-edge (walks the rim forward). */
    discEdge: HalfEdge;
    /** The host's new inner-loop half-edge (walks the rim in reverse). */
    holeEdge: HalfEdge;
    /** Index of the new hole in `host.innerLoops`. */
    innerLoopIndex: number;
}

/**
 * Imprint a closed one-edge curve onto `face`. See the module header.
 *
 * @param mesh - The mesh that owns `face`.
 * @param face - The host face.
 * @param vertexPos - The rim vertex; must be the curve's `t = 0` point.
 * @param curve - The closed rim curve (v1: a full-circle `ArcCurve`).
 * @param discSurface - The disc's surface descriptor (v1: `planar`).
 * @throws {ImprintMonogonRejection} when the imprint is refused.
 * @internal
 */
export function imprintMonogon(
    mesh: HalfEdgeMesh,
    face: Face,
    vertexPos: Vector3,
    curve: EdgeCurve,
    discSurface: FaceSurface,
): ImprintMonogonResult {
    if (mesh.faces.get(face.id) !== face || !face.outerLoop) {
        throw new ImprintMonogonRejection('face-not-in-mesh', `face ${face.id}`);
    }
    const fullTurn = 2 * Math.PI;
    if (
        !isArc(curve)
        || Math.abs(Math.abs(curve.sweepAngle) - fullTurn) > relativeCoincidenceTolerance(fullTurn)
        || !(curve.radius > 0)
    ) {
        throw new ImprintMonogonRejection(
            'curve-unsupported',
            /* internal */ 'the planar imprint takes a full-circle ArcCurve (|sweep| = 2π, radius > 0)',
        );
    }
    if (discSurface.kind !== 'planar') {
        throw new ImprintMonogonRejection(
            'disc-surface-unsupported',
            /* internal */ `disc surface '${discSurface.kind}' (the planar imprint takes 'planar')`,
        );
    }

    // ── Host plane ──────────────────────────────────────────────────
    const outerEdges = mesh.getFaceHalfEdges(face, 'outer');
    const outerRing = densifyLoop(outerEdges);
    const scale = Math.max(scaleFor(outerRing), 2 * curve.radius);
    const band = planarityBand(scale, getPlanarityRel());
    const weld = relativeCoincidenceTolerance(scale);
    if (!mesh.isFaceOuterLoopPlanar(face, band)) {
        throw new ImprintMonogonRejection('host-not-planar', /* internal */ `face ${face.id} has no single plane`);
    }
    // The normal of the densified boundary, never of the corners alone:
    // an arc in the outline can bulge the region the other way, so the
    // corner polygon may wind against the real face (found by the tool fuzzer,
    // `circle-in-ground-hole-winding`), and the disc would then be wound
    // like the outline.
    const hostN = newellNormal(outerRing).normalize();
    if (hostN.lengthSq() < 0.5) {
        throw new ImprintMonogonRejection('host-not-planar', /* internal */ `face ${face.id} has a degenerate boundary`);
    }
    const hostPoint = outerRing[0];

    // ── Canonicalize the arc: normal = host normal, sweep = +2π ─────
    const unit = normalizeArcBasis(curve);
    const cos = unit.normal.dot(hostN);
    // Flipping the normal mirrors the angle (θ → −θ) about `refAxis`, so
    // the start angle is negated to keep the same `t = 0` point.
    //
    // The sweep is set to +2π whatever the input's sign: a full circle is
    // the same point set either way, and the positive sweep about the
    // host normal is what makes the disc wind CCW (face the host's way).
    const s = cos > 0 ? 1 : -1;
    const arc: ArcCurve = normalizeArcBasis({
        type: 'arc',
        center: unit.center.clone(),
        normal: unit.normal.clone().multiplyScalar(s),
        radius: unit.radius,
        refAxis: unit.refAxis.clone(),
        startAngle: s * unit.startAngle,
        sweepAngle: 2 * Math.PI,
    });

    const start = pointOnArc(arc, 0);
    if (start.distanceTo(vertexPos) > weld) {
        throw new ImprintMonogonRejection(
            'vertex-off-curve',
            /* internal */ `vertexPos is ${start.distanceTo(vertexPos).toExponential(2)} from the curve's t = 0 point`,
        );
    }

    // ── Admissibility (v1: strictly inside, touching nothing) ───────
    const ring = tessellateArcAdaptive(arc, arcRaycastDeviation(arc.radius));
    // The circle lies in the host's plane: every ring sample within the
    // kernel's planarity band (the same authority that called the host
    // planar), so a tilted circle is refused at its rim, not its center.
    for (const p of ring) {
        const off = p.clone().sub(hostPoint).dot(hostN);
        if (Math.abs(off) > band) {
            throw new ImprintMonogonRejection(
                'curve-off-host-plane',
                /* internal */ `the circle leaves the plane of face ${face.id} by ${Math.abs(off).toExponential(2)}`,
            );
        }
    }
    for (const p of ring) {
        if (pointInFaceTrimmedTriState(mesh, p, face) !== 'inside') {
            throw new ImprintMonogonRejection(
                'ring-exits-face',
                /* internal */ `circle leaves face ${face.id} near (${p.x.toFixed(4)}, ${p.y.toFixed(4)}, ${p.z.toFixed(4)})`,
            );
        }
    }
    const touch = arc.radius + weld;
    const boundaries: Vector3[][] = [outerRing];
    for (let li = 0; li < face.innerLoops.length; li++) {
        boundaries.push(densifyLoop(mesh.getFaceHalfEdges(face, li)));
    }
    for (const loop of boundaries) {
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i];
            const b = loop[(i + 1) % loop.length];
            if (distanceToSegment(arc.center, a, b) < touch) {
                throw new ImprintMonogonRejection(
                    'ring-meets-boundary',
                    /* internal */ `an edge of face ${face.id} touches, crosses or lies inside the circle`,
                );
            }
        }
    }

    // ── Build ───────────────────────────────────────────────────────
    // Index by the true center, not a vertex average (which would land on
    // the rim for a monogon) — the `makeCircleEdge` convention.
    return attachMonogon(mesh, face, vertexPos, arc, discSurface, arc.center);
}

/**
 * The topology half of {@link imprintMonogon}, shared with the curved-host
 * imprint (ADR-026 4c-3b, `DevelopedCircleImprint.imprintDevelopedCircle`):
 * one vertex, one self-loop half-edge pair sharing `curve`, a disc face on
 * one half, and the other half punched into `face` as an inner loop.
 * `ΔV = ΔE = ΔF = ΔH = +1`. Performs NO validation — each caller refuses
 * inadmissible input before calling (their admissibility tests differ: a
 * plane on one side, a development on the other).
 *
 * @param indexAt - The disc's spatial-index position (its true center).
 * @internal
 */
export function attachMonogon(
    mesh: HalfEdgeMesh,
    face: Face,
    vertexPos: Vector3,
    curve: EdgeCurve,
    discSurface: FaceSurface,
    indexAt: Vector3,
): ImprintMonogonResult {
    const vertex = mesh.addVertex(vertexPos.clone());
    const discEdge: HalfEdge = newHalfEdge({
        id: newEntityId(), vertex, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve,
    });
    const holeEdge: HalfEdge = newHalfEdge({
        id: newEntityId(), vertex, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve,
    });
    discEdge.twin = holeEdge;
    holeEdge.twin = discEdge;
    // ADR-026 4c-0: the disc walks its curve forward, the hole back (curve-sense C1).
    if (curve.type === 'arc' || curve.type === 'ellipse') storeSelfLoopSense(discEdge, holeEdge);
    discEdge.next = discEdge;
    discEdge.prev = discEdge;
    holeEdge.next = holeEdge;
    holeEdge.prev = holeEdge;
    writeRingFromThreading([discEdge]); // ADR-109 phase 1: ring discEdge → holeEdge → discEdge
    mesh.halfEdges.set(discEdge.id, discEdge);
    mesh.halfEdges.set(holeEdge.id, holeEdge);
    vertex.halfEdge = discEdge;

    const disc: Face = newFace({ id: newEntityId(), outerLoop: discEdge, innerLoops: [], surface: discSurface });
    discEdge.face = disc;
    mesh.faces.set(disc.id, disc);
    pieceCutFrom(disc, face);
    mesh.spatialIndex.insert({ id: disc.id, position: indexAt.clone(), type: 'face' });

    const innerLoopIndex = mesh.punchHole(face, holeEdge);
    // Indexed once the disc and the hole are in place: the index reads the
    // circle's shape through each half's sense, which the hole fixes
    // (curve-sense C1; before it, the hole half read as walking forward).
    for (const h of [discEdge, holeEdge]) {
        mesh.spatialIndex.insert({
            id: h.id, position: vertex.position, type: 'edge', start: vertex.position, end: vertex.position,
        });
    }
    return { vertex, disc, discEdge, holeEdge, innerLoopIndex };
}

function distanceToSegment(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = b.clone().sub(a);
    const len2 = ab.lengthSq();
    if (len2 === 0) return p.distanceTo(a);
    const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / len2));
    return p.distanceTo(a.clone().addScaledVector(ab, t));
}

/**
 * A whole ellipse `e` (a plane's section of an elliptic wall, ADR-107) as
 * a one-edge island of flat `face`, as {@link imprintMonogon} makes a
 * circle's and `EllipseDraw` a drawn ellipse's: swept `+2π`
 * counter-clockwise about the face's normal (its disc faces the face's
 * way), its one vertex at `start`. `null`, the mesh untouched, when `e` is
 * not whole or does not start at `start` (within `tol`): the caller then
 * imprints it in two halves. The caller has found it inside `face`, clear
 * of its loops, and gives the disc the holes inside it ({@link adoptHolesInside}).
 * @internal
 */
export function imprintEllipseMonogon(mesh: HalfEdgeMesh, face: Face, start: Vector3, e: EllipseCurve, tol: number): ImprintMonogonResult | null {
    if (Math.abs(Math.abs(e.sweepAngle) - 2 * Math.PI) > TOLERANCES.ellipseFullSweep) return null;
    const hostN = newellNormal(densifyLoop(mesh.getFaceHalfEdges(face, 'outer')));
    if (!(new Vector3().crossVectors(e.axisU, e.axisV).lengthSq() > 0) || !(hostN.lengthSq() > 0)) return null;
    // Sweep positive about U × V; then V (and the start) mirrored when U × V faces against the face.
    const pos: EllipseCurve = e.sweepAngle > 0 ? { ...e, sweepAngle: 2 * Math.PI } : { ...e, axisV: e.axisV.clone().negate(), startAngle: -e.startAngle, sweepAngle: 2 * Math.PI };
    const flip = new Vector3().crossVectors(pos.axisU, pos.axisV).dot(hostN) < 0;
    const curve: EllipseCurve = {
        type: 'ellipse', center: pos.center.clone(), axisU: pos.axisU.clone(),
        axisV: flip ? pos.axisV.clone().negate() : pos.axisV.clone(), startAngle: flip ? -pos.startAngle : pos.startAngle, sweepAngle: 2 * Math.PI,
    };
    if (pointOnEllipse(curve, 0).distanceTo(start) > tol) return null;
    return attachMonogon(mesh, face, start, curve, { kind: 'planar' }, curve.center.clone());
}

/**
 * `build()`, or null where it turns the circle down
 * ({@link ImprintMonogonRejection}): the caller then cuts the circle as
 * two halves. Anything else thrown is thrown on.
 * @internal
 */
export function monogonOrNull(build: () => ImprintMonogonResult): ImprintMonogonResult | null {
    try {
        return build();
    } catch (e) {
        if (e instanceof ImprintMonogonRejection) return null;
        throw e;
    }
}

/**
 * The holes of `host` that a new island (`attachRing`, `closeWireRing`,
 * {@link imprintEllipseMonogon}) closes around go with it (NIST FTC 06: a
 * section imprinted around a bore the cut made first holds the bore). Holes
 * clear of it, and its own hole in `host`, stay. Called once the island has its surface: a curved piece
 * read as its corners' plane holds nothing off it (a sphere's cap circle
 * stayed with the host inside a box's cut around the dome).
 * @internal
 */
export function adoptHolesInside(mesh: HalfEdgeMesh, host: Face, island: Face): void {
    if (host.innerLoops.length < 2) return;
    const keep: HalfEdge[] = [];
    let moved = false;
    for (const root of host.innerLoops) {
        if (root.twin?.face === island || containment(mesh, root.vertex.position, island) !== 'inside') { keep.push(root); continue; }
        island.innerLoops.push(root);
        let e: HalfEdge | null = root;
        for (let k = 0; e && k <= mesh.loopWalkBound(); k++) { e.face = island; e = e.next; if (e === root) break; }
        moved = true;
    }
    if (!moved) return;
    host.innerLoops = keep;
    for (const f of [host, island]) invalidateFaceSimpleCache(mesh, f);
}
