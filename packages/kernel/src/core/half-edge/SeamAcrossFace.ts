/**
 * A seam edge of one operand of the exact Boolean that lies across a face
 * of the other, which has no edge under it: the two faces lie on one
 * surface over part of each (a pushed wall on a plate's side wall over the
 * plate's thickness, ABC 00064638), an overlap the face × face solve does
 * not find where neither face lies wholly on the other. The edge is
 * imprinted on that face as it stands, so the seam has its partner. Read
 * only for seams left unpartnered, so nothing that pairs today changes.
 * A face carried by rails is left alone: a cut across its rulings leaves
 * pieces no rail pair carries, which are not paper (verb fuzzer, Bake
 * Union seed 2: the Boolean's other routes unite those operands). A
 * straight seam along one of its rulings is imprinted: each piece keeps
 * its own stretch of the rails. So is a straight seam across a
 * cylinder's rulings that is a chord of one of its circles within the band
 * (a box's edge across a strip the box's side cuts off the wall, 7e-7 deep:
 * fuzz hunt 4293349a53, run 57): the wall takes that circle's arc, parallel
 * to its rails, which the chord pairs with. A chord slanting across the
 * rulings (the box turned, its bottom 3e-7 above the wall's lowest line:
 * fuzz hunt 2af00a2824, run 66) takes the ellipse its other face's plane
 * cuts from the wall through its ends: the section that face's own cut
 * leaves off there. So is any seam lying on the face
 * from one of its corners to another: the cut closes off a piece between
 * edges the face already has (a half-cylinder's end arc 1e-3 long on a
 * tube's wall, where the two walls are tangent at the half-cylinder's
 * corner: fuzz hunt fb9ff3ce53, run 66).
 *
 * @module
 */
import { tubeOf } from './ImprintTubes';
import { loopTolerance } from './TouchBand';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { imprint, loopCurve } from './Imprint';
import { edgeOnSurfaceOf, loopEdges } from './TangentContact';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { type RailPairValue, projectToRailPair } from '../math/RailPairEval';
import type { Vector3 } from '../math/linear';
import { ON_ONE_RULING_PARAM } from '../math/tolerances/halfEdge';
import { Vector3 as V3 } from '../math/linear';
import type { ArcCurve, EllipseCurve } from './EdgeCurve';
import type { ImprintCurve } from './Imprint';
import * as libm from '../math/fdlibm';

const RAIL_KINDS: ReadonlySet<string> = new Set(['ruled', 'developable-bezier', 'host-patch', 'trimmed-rail']);

/**
 * Is the face carried by rails, and not flat, with `h` not along one of
 * its rulings? A cut along a ruling leaves each piece its own stretch of
 * the rails (a box face's edge on a cylinder's wall, where the box was cut
 * from that cylinder: fuzz hunt fb9ff3ce53).
 */
function curvedRails(f: Face, faces: ReadonlyMap<string, Face>, h: HalfEdge): boolean {
    if (!RAIL_KINDS.has(f.surface.kind)) return false;
    const m = cachedFaceModel(f, { faces }, faceModel);
    if (typeof m === 'string') return true;
    if (m.plane) return false;
    return !(h.curve.type === 'line' && m.railValue && alongRuling(m.railValue, h.twin?.vertex.position ?? h.vertex.position, h.vertex.position));
}

/** Both ends of a straight edge project to one ruling of the rail pair (to the parameter resolution). */
function alongRuling(s: RailPairValue, p: Vector3, q: Vector3): boolean {
    const a = projectToRailPair(s, p);
    const b = projectToRailPair(s, q, a);
    const du = Math.abs(b.u - a.u);
    return Math.min(du, Math.abs(1 - du)) <= ON_ONE_RULING_PARAM && Math.abs(b.v - a.v) > ON_ONE_RULING_PARAM;
}

/**
 * Imprint each of `lonely` (edges of `other`) on the face of `mesh` whose
 * surface holds it, where the imprint cuts that face. Returns how many
 * were imprinted.
 * @internal
 */
export function imprintSeamsAcrossFaces(
    mesh: HalfEdgeMesh, other: HalfEdgeMesh, lonely: readonly HalfEdge[], faces: ReadonlyMap<string, Face>, tol: number,
): number {
    let n = 0;
    for (const h of lonely) {
        const from = h.face ?? h.twin?.face;
        if (!from) continue;
        const loop = loopEdges({ mesh: other, face: from }), edge = loop.find((e) => e === h || e === h.twin);
        if (!edge || loop.some((e) => e.curve.type === 'surface-trim')) continue;
        const ic = loopCurve(other, edge);
        // ADR-309 D2: the seam finder held `h` on the other solid within the band plus its tube;
        // a face is its host within that plus the face's own tolerance (the sum), as a tolerant
        // face's corners the imprint moved onto `h`'s ends tilt its plane by up to that
        // (https://github.com/commonplace-technologies/kernel/issues/703).
        const band = tol + tubeOf(h);
        const onSurface = [...mesh.faces.values()].filter((f) => edgeOnSurfaceOf(other, h, { mesh, face: f }, faces, band + loopTolerance(mesh.getFaceHalfEdges(f, 'all'))));
        const hosts = onSurface.filter((f) => !curvedRails(f, faces, h));
        // The faces it lies on without their own tolerance first: beside a tolerant edge the face across it
        // is that near too, and the seam cut into both (ABC 0007 00072680: 2.3e-8 off one, 8.4e-7 off the other).
        const nearer = hosts.filter((f) => edgeOnSurfaceOf(other, h, { mesh, face: f }, faces, band));
        const cutInto = (fs: Face[]): boolean => fs.length > 0 && imprint(mesh, [ic], fs).faces.some((r) => r.edges.length > 0);
        if (hosts.length > 0) { if (cutInto(nearer) || cutInto(hosts.filter((f) => !nearer.includes(f)))) n++; continue; }
        // A straight seam across a cylinder's rulings, within the band of
        // its wall (a chord of a section whose sag the band hides): the
        // wall's own circle through its ends, parallel to its rails.
        let done = false;
        for (const f of onSurface) {
            const arc = coaxialArcUnder(f, faces, ic, band) ?? sectionUnder(f, faces, h, ic, band);
            if (arc && imprint(mesh, [arc], [f]).faces.some((r) => r.edges.length > 0)) { n++; done = true; break; }
        }
        if (done) continue;
        // A seam from one corner of a rail face to another, or to the loose
        // end of a wire on it, lying on it: the cut closes off a piece
        // between edges the face already has, or carries the wire on.
        for (const f of onSurface) {
            if (!endsOnCorners(mesh, f, ic, band)) continue;
            if (imprint(mesh, [ic], [f]).faces.some((r) => r.edges.length > 0)) { n++; break; }
        }
    }
    return n;
}

/**
 * Both ends of `ic` on vertices of `f`'s outer loop, or on ends of wires
 * (a section curve that stopped where it hugs the other solid's rim within
 * the band, fuzz hunt fb9ff3ce53), to `band`.
 */
function endsOnCorners(mesh: HalfEdgeMesh, f: Face, ic: ImprintCurve, band: number): boolean {
    const corners = mesh.getFaceHalfEdges(f, 'outer').map((h) => h.vertex.position);
    for (const h of mesh.halfEdges.values()) if (!h.face && !h.twin?.face) corners.push(h.vertex.position);
    return [ic.start, ic.end].every((p) => corners.some((v) => v.distanceTo(p) <= band));
}

/**
 * The arc of a cylinder face's circle through a straight seam's ends, the
 * short way: where the face's rails are coaxial arcs of one radius and
 * both ends lie on one section of it (to `band`). Null otherwise.
 */
function coaxialArcUnder(f: Face, faces: ReadonlyMap<string, Face>, ic: ImprintCurve, band: number): ImprintCurve | null {
    if (ic.curve.type !== 'line') return null;
    const m = cachedFaceModel(f, { faces }, faceModel);
    if (typeof m === 'string' || m.plane || !m.railValue) return null;
    const { railA: a, railB: b } = m.railValue;
    if (a.type !== 'arc' || b.type !== 'arc' || Math.abs(a.radius - b.radius) > band) return null;
    const n = a.normal.clone().normalize();
    const along = b.center.clone().sub(a.center);
    if (along.clone().addScaledVector(n, -along.dot(n)).length() > band) return null;
    const hs = ic.start.clone().sub(a.center).dot(n), he = ic.end.clone().sub(a.center).dot(n);
    if (Math.abs(hs - he) > band) return null;
    const center = a.center.clone().addScaledVector(n, (hs + he) / 2);
    const rs = ic.start.clone().sub(center).addScaledVector(n, -(hs - he) / 2), re = ic.end.clone().sub(center).addScaledVector(n, (hs - he) / 2);
    if (Math.abs(rs.length() - a.radius) > band || Math.abs(re.length() - a.radius) > band) return null;
    const ref = rs.clone().normalize();
    const sweep = libm.atan2(new V3().crossVectors(rs, re).dot(n), rs.dot(re));
    const curve: ArcCurve = { type: 'arc', center, normal: n, radius: a.radius, startAngle: 0, sweepAngle: sweep, refAxis: ref };
    return { curve, start: ic.start.clone(), end: ic.end.clone() };
}

/**
 * The cylinder a face's rails lie on: coaxial arcs of one radius (to
 * `band`). Null otherwise.
 */
function cylinderUnder(f: Face, faces: ReadonlyMap<string, Face>, band: number): { a: ArcCurve; n: Vector3 } | null {
    const m = cachedFaceModel(f, { faces }, faceModel);
    if (typeof m === 'string' || m.plane || !m.railValue) return null;
    const { railA: a, railB: b } = m.railValue;
    if (a.type !== 'arc' || b.type !== 'arc' || Math.abs(a.radius - b.radius) > band) return null;
    const n = a.normal.clone().normalize();
    const along = b.center.clone().sub(a.center);
    if (along.clone().addScaledVector(n, -along.dot(n)).length() > band) return null;
    return { a, n };
}

/**
 * The ellipse a flat face holding the straight seam `h` cuts from a
 * cylinder face through the seam's ends, the short way: the face of the
 * two beside `h` whose plane is the more oblique to the axis, where both
 * ends and the seam's middle lie on the cylinder to `band` (a chord whose
 * sag the band hides). Null otherwise, and where that plane is square to
 * the axis (`coaxialArcUnder`'s circle) or along it.
 */
function sectionUnder(f: Face, faces: ReadonlyMap<string, Face>, h: HalfEdge, ic: ImprintCurve, band: number): ImprintCurve | null {
    if (ic.curve.type !== 'line') return null;
    const cyl = cylinderUnder(f, faces, band);
    if (!cyl) return null;
    const { a, n } = cyl;
    let plane: { n: Vector3; d: number } | null = null;
    for (const g of [h.face, h.twin?.face]) {
        const gm = g ? cachedFaceModel(g, { faces }, faceModel) : null;
        if (gm && typeof gm !== 'string' && gm.plane && (!plane || Math.abs(gm.plane.n.dot(n)) > Math.abs(plane.n.dot(n)))) plane = gm.plane;
    }
    if (!plane) return null;
    const mn = plane.n.dot(n);
    const k = plane.n.clone().addScaledVector(n, -mn);
    const kl = k.length();
    if (!(kl > 0) || Math.abs(mn) <= band / a.radius) return null;
    // Square to the axis is the circle's; along it, no ellipse.
    const e1 = k.multiplyScalar(1 / kl), e2 = new V3().crossVectors(n, e1);
    const center = a.center.clone().addScaledVector(n, (plane.d - plane.n.dot(a.center)) / mn);
    const axisU = e1.clone().addScaledVector(n, -kl / mn).multiplyScalar(a.radius), axisV = e2.clone().multiplyScalar(a.radius);
    const angle = (p: Vector3) => { const q = p.clone().sub(center); return libm.atan2(q.dot(e2), q.dot(e1)); };
    const t0 = angle(ic.start);
    let sweep = angle(ic.end) - t0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const curve: EllipseCurve = { type: 'ellipse', center, axisU, axisV, startAngle: t0, sweepAngle: sweep };
    const at = (t: number) => { const th = t0 + t * sweep; return center.clone().addScaledVector(axisU, libm.cos(th)).addScaledVector(axisV, libm.sin(th)); };
    // The ends on the ellipse, and the chord within the band of it.
    if (at(0).distanceTo(ic.start) > band || at(1).distanceTo(ic.end) > band) return null;
    if (at(0.5).distanceTo(ic.start.clone().add(ic.end).multiplyScalar(0.5)) > band) return null;
    return { curve, start: ic.start.clone(), end: ic.end.clone() };
}
