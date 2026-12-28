/**
 * ADR-026 §G slice 4 — what an Offset of a `trimmed-rail` face needs when
 * its outline cannot keep its shape: the plan of a **Boolean sweep**.
 *
 * Slice 2's op moves the face to its offset surface and slides each
 * boundary vertex in the flat faces beside it. That holds only while the
 * same vertices and edges can carry the outline (`boundary-would-change`
 * past that). Past it the outline is re-derived by a Boolean with the
 * swept shell, which this module PLANS and `packages/kernel/src/core/bsp/TrimmedRailSweep.ts`
 * runs (the BSP is not reachable from here: `bsp/` imports `half-edge/`).
 *
 * **The shell.** The solid between two offsets of the face's surface,
 * `S + t·N` for `t` in `[−m, d]` (a push out, material added by a union)
 * or `[d, +m]` (a push in, material removed by a difference). `m` puts
 * one skin a little past the face so nothing of the shell is coincident
 * with it. The shell runs all the way round the surface's axis and past
 * the face's own extent along its rulings.
 *
 * **What the shell must not touch.** The flat faces beside the wall keep
 * their planes: a notch stays a notch as the wall grows, a boss stays
 * attached as the wall shrinks. So before the Boolean the shell is cut by
 * each **protected region**:
 *
 *  - a push OUT protects the VOIDS that meet the wall — the flat faces
 *    across an edge where the solid is convex, with every flat face joined
 *    to them through an edge where the solid is reflex (a notch's two
 *    jambs, floor and back; a cap alone). A cap the whole wall lies
 *    behind is its own half-space: a block standing on it is solid, so
 *    its sides are not grouped with it;
 *  - a push IN protects the BOSSES — the flat faces across a reflex edge,
 *    joined through convex edges.
 *
 * A region is the intersection of its faces' half-spaces (the void side
 * for a void, the solid side for a boss), so it must be CONVEX: every
 * face of the group lies in the closed half-space of every other. A group
 * that is not, at one pair of its planes only (an L-shaped cutter's void),
 * is two convex pieces, each leaving out one plane of that pair; a group
 * not convex at more pairs is not planned. A group that
 * opens into a curved neighbor's inside (a slot whose floor is a bore)
 * is joined through it to the far side's faces, and its region is the
 * union of two convex pieces: the group cut off at the plane of its edges
 * on the curved face, and that face's inside.
 *
 * Planned only for a surface of revolution (both rails arcs about one
 * axis) — the only `trimmed-rail` surfaces whose offset is a rail pair —
 * whose every boundary edge is its own seam or has a flat face across it.
 * @internal
 */
import { faceHasSharedEdge } from './RadialRingCore';
import { collectVertexRing } from './VertexRing';
export { sweepableHosted, decalsLetSweep } from './SweptDecals';
import { railPairOfFace } from './RailPairOfFace';
import { railPairAsCircles } from './RailPairCircles';
import { beyondTrim } from './TrimmedRailSweepStays';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isEffectivelyPlanar } from './RuledSurface';
import { isFlatRuledFace } from './FlatRailPair';
import { tessellateHalfEdge } from './EdgeTessellation';
import {
    type RailPairValue,
    offsetRailPair,
    projectToRailPair,
    railPairNormal,
    railPairScale,
    railPoint,
} from '../math/RailPairSurface';
import { railPairPoint, type RailCurveValue } from '../math/RailPairEval';
import { TOLERANCES } from '../math/KernelTolerances';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';
import { deviationOf } from './RenderDeviation';

/** A plane: a point on it and its unit normal.
 * @internal */
export interface Plane { normal: Vector3; point: Vector3 }

/** The plane of a flat face (from its dense boundary), or `null` when the
 * face is not flat. A `ruled` face is flat when its rails are straight and
 * its corners in a plane, or when its curved rails lie in one plane (a
 * revolve's cap: a ruled face between two arcs of its profile's ends).
 * @internal */
export function flatPlane(mesh: HalfEdgeMesh, f: Face): Plane | null {
    const k = f.surface.kind;
    if (k !== 'planar' && !(k === 'ruled' && (isEffectivelyPlanar(mesh, f) || isFlatRuledFace(mesh, f)))) return null;
    const ring: Vector3[] = [];
    for (const h of mesh.getFaceHalfEdges(f, 'outer')) {
        const s = tessellateHalfEdge(h, deviationOf(h), mesh);
        for (let i = 0; i + 1 < s.length; i++) ring.push(s[i]);
    }
    if (ring.length < 3) return null;
    const n = new Vector3(), c = new Vector3();
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
        c.add(a);
    }
    if (n.lengthSq() === 0) return null;
    return { normal: n.normalize(), point: c.divideScalar(ring.length) };
}

/** Why a sweep is not planned.
 * @internal */
export type SweepRefusal =
    | 'not-a-surface-of-revolution'
    | 'curved-neighbor'
    | 'non-convex-neighbors'
    | 'past-focal';

/**
 * One protected region: the half-spaces whose intersection the shell is
 * cut by. Each plane's `normal` points INTO the region.
 * @internal
 */
export interface SweepRegion {
    planes: Plane[];
    /** ADR-106 Phase 5 — the inside of a curved neighbor whose rails are
     * two circles in parallel planes (a bore's void, a pin's solid; right
     * or oblique), cut by `planes` too. */
    revolve?: SweepRevolve;
}

/**
 * A cylinder or cone whose sections square to `axis` are circles: radius
 * `r0` at axial position `z0`, `r1` at `z1` (linear between and beyond),
 * each centered on the line through `origin` along `axis`, or, for an
 * oblique one, along `axis + lean`.
 * @internal
 */
export interface SweepRevolve {
    origin: Vector3;
    axis: Vector3;
    z0: number;
    r0: number;
    z1: number;
    r1: number;
    /** How far the centers move square to `axis` per unit along it (an
     * oblique cylinder or cone); absent for a right one. */
    lean?: Vector3;
    /** An elliptic section: its conjugate semi-axes at `z0`, divided by
     * `r0` (each section is this one scaled by its radius); absent for a
     * circle. */
    section?: { u: Vector3; v: Vector3 };
}

/** The center of `r`'s section at axial position `z`.
 * @internal */
export function revolveCenterAt(r: SweepRevolve, z: number): Vector3 {
    const c = r.origin.clone().addScaledVector(r.axis, z);
    return r.lean ? c.addScaledVector(r.lean, z) : c;
}

/** The radius of `r`'s section at axial position `z` (for an ellipse,
 * the scale of its `section`).
 * @internal */
export function revolveRadiusAt(r: SweepRevolve, z: number): number {
    return r.r0 + (r.r1 - r.r0) * (z - r.z0) / (r.z1 - r.z0);
}

/**
 * Where `p` lies against `r`'s section through it: `1` on the surface,
 * less inside, more outside (the section's own norm, the distance from
 * the center line for a circle), and the section's smallest semi-axis
 * there, to read a band against.
 */
function sectionNorm(r: SweepRevolve, p: Vector3): { norm: number; least: number } {
    const z = new Vector3().subVectors(p, r.origin).dot(r.axis);
    const q = new Vector3().subVectors(p, revolveCenterAt(r, z));
    q.addScaledVector(r.axis, -q.dot(r.axis));
    const radius = revolveRadiusAt(r, z);
    if (!r.section) return { norm: q.length() / radius, least: radius };
    // q = radius·(x·u + y·v): solve in the plane of u and v.
    const { u, v } = r.section;
    const uu = u.dot(u), uv = u.dot(v), vv = v.dot(v);
    const qu = q.dot(u), qv = q.dot(v);
    const det = uu * vv - uv * uv;
    const x = (qu * vv - qv * uv) / det, y = (qv * uu - qu * uv) / det;
    return { norm: hypot2(x, y) / radius, least: radius * Math.sqrt(Math.min(uu, vv)) };
}

/**
 * The surface of revolution a sweep's shell is built about.
 * @internal
 */
export interface SweepAxis {
    origin: Vector3;
    /** Unit axis, from rail A's plane toward rail B's. */
    axis: Vector3;
    /** A unit direction perpendicular to the axis (the shell's seam side). */
    ref: Vector3;
}

/** @internal */
export interface SweepPlan {
    distance: number;
    /** The face's surface at the push. */
    rails: RailPairValue;
    scale: number;
    /** The two skins' offsets, `lo < hi`; one of them is `distance`. */
    tLo: number;
    tHi: number;
    frame: SweepAxis;
    /** Radius (from the axis) and axial position of each skin at `v = 0, 1`. */
    skin(t: number): { z0: number; r0: number; z1: number; r1: number } | null;
    /** Axial reach of the face's own boundary. */
    zMin: number;
    zMax: number;
    regions: SweepRegion[];
}

/** How far past the face the near skin stands, as a fraction of the
 * smaller rail radius: well clear of the chord sag of the face's facets
 * (≈ 1e-3 of the radius), well short of any real wall thickness. */
const NEAR_SKIN_REL = TOLERANCES.sweepNearSkinRel;

/** Two unit directions within this of parallel (or of perpendicular) are
 * read as exactly so: the flat-neighbor band the re-fit uses. */
const SAME_PLANE = TOLERANCES.refitNeighborPlaneRel;

function loopsOf(mesh: HalfEdgeMesh, face: Face): HalfEdge[][] {
    const out = [mesh.getFaceHalfEdges(face, 'outer')];
    for (let i = 0; i < face.innerLoops.length; i++) out.push(mesh.getFaceHalfEdges(face, i));
    return out;
}

/** Every half-edge of a face, all loops. */
function edgesOf(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    return loopsOf(mesh, face).flat();
}

/**
 * A point in the middle of half-edge `h` and its unit direction there,
 * read off the edge's own samples (a whole-turn arc has no chord).
 */
function midOf(mesh: HalfEdgeMesh, h: HalfEdge): { at: Vector3; along: Vector3 } | null {
    const s = tessellateHalfEdge(h, deviationOf(h), mesh);
    if (s.length < 2) return null;
    const i = Math.min(Math.floor((s.length - 1) / 2), s.length - 2);
    const along = new Vector3().subVectors(s[i + 1], s[i]);
    if (along.lengthSq() === 0) return null;
    return { at: new Vector3().addVectors(s[i], s[i + 1]).multiplyScalar(0.5), along: along.normalize() };
}

/** The outward normal of the curved face of `h` at `h`'s middle. */
function curvedNormalAt(mesh: HalfEdgeMesh, h: HalfEdge): Vector3 | null {
    const pair = h.face ? railPairOfFace(h.face)?.rails : null;
    const m = pair ? midOf(mesh, h) : null;
    if (!pair || !m) return null;
    const q = projectToRailPair(pair, m.at);
    const n = railPairNormal(pair, q.u, q.v);
    return n.lengthSq() === 0 ? null : n;
}

/**
 * The cylinder or cone `f` lies on (rails two circles in parallel planes:
 * a surface of revolution, or an oblique one), when the region of a
 * protected group (`into`: `+1` the side its outward normal points to,
 * `−1` the other) is its INSIDE, the side of its center line. `null` for
 * any other face, or when the region is outside it (not convex).
 */
function revolutionInside(mesh: HalfEdgeMesh, f: Face, into: number, scale: number): SweepRevolve | null {
    const pair = railPairOfFace(f)?.rails;
    if (!pair) return null;
    const a = conicOf(pair.railA), b = conicOf(pair.railB);
    if (!a || !b) return null;
    const axis = a.normal;
    if (Math.abs(Math.abs(axis.dot(b.normal)) - 1) > SAME_PLANE) return null;
    const between = new Vector3().subVectors(b.center, a.center);
    const tol = TOLERANCES.railSurfaceIncidenceRel * scale;
    const z1 = between.dot(axis);
    if (Math.abs(z1) <= tol) return null;
    if (a.ellipse !== b.ellipse) return null;
    // The far rail the near one scaled about its center (two ellipses: a
    // cylinder or cone over an ellipse), checked below.
    const k = Math.sqrt(sectionArea(b) / sectionArea(a));
    // Centers off the common normal: an oblique cylinder or cone, whose
    // sections in the rails' planes are still circles (or ellipses).
    const off = between.clone().addScaledVector(axis, -z1);
    const r0 = a.u.length();
    const rev: SweepRevolve = { origin: a.center.clone(), axis, z0: 0, r0, z1, r1: r0 * k };
    if (off.length() > 10 * tol) rev.lean = off.divideScalar(z1);
    if (a.ellipse) rev.section = { u: a.u.clone().divideScalar(r0), v: a.v.clone().divideScalar(r0) };
    for (const p of [b.u, b.v, b.u.clone().negate(), b.v.clone().negate()]) {
        const { norm, least } = sectionNorm(rev, p.clone().add(b.center));
        if (Math.abs(norm - 1) * least > 10 * tol) return null;
    }
    // The region's side at a point of the face: toward the center line?
    const h = mesh.getFaceHalfEdges(f, 'outer')[0];
    const n = h ? curvedNormalAt(mesh, h) : null;
    const m = h ? midOf(mesh, h) : null;
    if (!n || !m) return null;
    const p = new Vector3().subVectors(m.at, rev.origin);
    const radial = new Vector3().subVectors(m.at, revolveCenterAt(rev, p.dot(axis)));
    radial.addScaledVector(axis, -radial.dot(axis));
    if (radial.lengthSq() === 0) return null;
    return n.multiplyScalar(into).dot(radial) < 0 ? rev : null;
}

/** Is `p` inside (or within `band` of) `r`'s surface? */
function insideRevolve(r: SweepRevolve, p: Vector3, band: number): boolean {
    const { norm, least } = sectionNorm(r, p);
    return norm <= 1 + band / least;
}

/** Is `p` inside the revolve, between its two ends? */
function withinRevolve(r: SweepRevolve, p: Vector3, band: number): boolean {
    const z = new Vector3().subVectors(p, r.origin).dot(r.axis);
    return z >= Math.min(r.z0, r.z1) - band && z <= Math.max(r.z0, r.z1) + band && insideRevolve(r, p, band);
}

/** A circle or whole ellipse rail: its center, unit normal and two
 * conjugate semi-axes (any two square radii of a circle). */
function conicOf(c: RailCurveValue): { center: Vector3; normal: Vector3; u: Vector3; v: Vector3; ellipse: boolean } | null {
    if (c.type === 'arc') {
        const normal = c.normal.clone().normalize();
        const seed = Math.abs(normal.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
        const u = new Vector3().crossVectors(seed, normal).normalize().multiplyScalar(c.radius);
        return { center: c.center, normal, u, v: new Vector3().crossVectors(normal, u), ellipse: false };
    }
    if (c.type === 'ellipse') {
        const normal = new Vector3().crossVectors(c.axisU, c.axisV);
        if (normal.lengthSq() === 0) return null;
        return { center: c.center, normal: normal.normalize(), u: c.axisU, v: c.axisV, ellipse: true };
    }
    return null;
}

/** The area of a conic's section over π (`|u × v|`). */
function sectionArea(c: { u: Vector3; v: Vector3 }): number {
    return new Vector3().crossVectors(c.u, c.v).length();
}

/**
 * Which way the solid turns at `h` toward a CURVED neighbor (`h.twin`'s
 * face): `+1` reflex (the neighbor rises in front of `normal`, the wall's
 * outward normal there), `−1` convex, `null` when the neighbor's surface
 * cannot be read there or it continues the wall tangentially.
 */
function curvedTurn(mesh: HalfEdgeMesh, h: HalfEdge, normal: Vector3): number | null {
    const g = h.twin?.face;
    const pair = g ? railPairOfFace(g)?.rails : null;
    const m = pair && h.twin ? midOf(mesh, h.twin) : null;
    if (!pair || !m) return null;
    const q = projectToRailPair(pair, m.at);
    const ng = railPairNormal(pair, q.u, q.v);
    if (ng.lengthSq() === 0) return null;
    // Into `g`, along its tangent plane: to the left of its own half-edge.
    const s = new Vector3().crossVectors(ng, m.along).dot(normal);
    return Math.abs(s) <= SAME_PLANE ? null : Math.sign(s);
}

/**
 * Does the surface of `face` (two circles' rail pair) run on into another
 * face across a ruling of its outline (a cylinder drawn as two arcs)? Its outline then changes at
 * any distance, and only the sweep carries it.
 * @internal
 */
export function wallRunsOnPastOutline(mesh: HalfEdgeMesh, face: Face): boolean {
    const pair = railPairOfFace(face)?.rails;
    if (!pair || pair.railA.type !== 'arc' || pair.railB.type !== 'arc') return false;
    // Across a ruling: an island the surface surrounds slides instead.
    return edgesOf(mesh, face).some((h) => {
        const g = h.twin?.face;
        return (h.curve.type === 'line' || (h.curve.type === 'surface-trim' && g?.surface.kind === 'trimmed-rail')) && !!g && g !== face && !flatPlane(mesh, g) && onSurface(mesh, g, pair);
    });
}

/**
 * Does a curve between two flat faces end at a corner of `face`? The
 * direct op moves the corner but re-reads only the face's own curves
 * and the curves it shares with curved neighbors: an arc in the flat
 * face around it (a hole's entry cut by a second circle) would keep
 * its place while its end moved. The sweep re-derives that outline.
 *
 * @internal
 */
export function curveEndsAtOutline(mesh: HalfEdgeMesh, face: Face): boolean {
    const bound = mesh.loopWalkBound();
    const corners = new Set(edgesOf(mesh, face).map((h) => h.vertex));
    for (const v of corners) {
        for (const m of collectVertexRing(v, bound, 'curveEndsAtOutline')) {
            const a = m.face, b = m.twin?.face;
            if (a === face || b === face || m.curve.type === 'line' || !a || !b) continue;
            if (flatPlane(mesh, a) && flatPlane(mesh, b)) return true;
        }
    }
    return false;
}

/**
 * Does face `g` lie on the surface of the rail pair `rails`?
 * Two surfaces of revolution (circles square to one axis) are one when
 * each of `g`'s circles, read whole, is a section of this one; any other
 * pair is read at `g`'s outline.
 */
function onSurface(mesh: HalfEdgeMesh, g: Face, rails: RailPairValue): boolean {
    const other = railPairOfFace(g)?.rails;
    if (!other) return false;
    // To the band a re-fit holds a neighbor to: two faces of one drawn
    // cylinder, each fitted on its own, agree to it, not to the last bit.
    const tol = TOLERANCES.refitNeighborPlaneRel * railPairScale(rails);
    const mine = revolutionOf(railPairAsCircles(rails, tol) ?? rails, tol);
    const theirs = revolutionOf(railPairAsCircles(other, tol) ?? other, tol);
    if (mine && theirs) {
        if (Math.abs(Math.abs(mine.axis.dot(theirs.axis)) - 1) > SAME_PLANE) return false;
        // Each of the other's circles is a section of this surface.
        return theirs.circles.every(({ center, radius }) => {
            const q = new Vector3().subVectors(center, mine.origin);
            const z = q.dot(mine.axis);
            return q.addScaledVector(mine.axis, -z).length() <= tol && Math.abs(mine.radiusAt(z) - radius) <= tol;
        });
    }
    return edgesOf(mesh, g).flatMap((h) => tessellateHalfEdge(h, deviationOf(h), mesh)).every((p) => {
        const q = projectToRailPair(rails, p);
        return railPairPoint(rails, q.u, q.v).distanceTo(p) <= tol;
    });
}

/** A rail pair of two circles square to one axis through their centers: its axis, and its radius along it. */
function revolutionOf(rails: RailPairValue, tol: number): {
    origin: Vector3; axis: Vector3; radiusAt: (z: number) => number; circles: { center: Vector3; radius: number }[];
} | null {
    const a = rails.railA, b = rails.railB;
    if (a.type !== 'arc' || b.type !== 'arc') return null;
    const axis = a.normal.clone().normalize();
    if (Math.abs(Math.abs(axis.dot(b.normal.clone().normalize())) - 1) > SAME_PLANE) return null;
    const q = new Vector3().subVectors(b.center, a.center);
    const z1 = q.dot(axis);
    if (q.addScaledVector(axis, -z1).length() > tol || Math.abs(z1) <= tol) return null;
    return {
        origin: a.center.clone(), axis,
        radiusAt: (z) => a.radius + ((b.radius - a.radius) * z) / z1,
        circles: [{ center: a.center, radius: a.radius }, { center: b.center, radius: b.radius }],
    };
}

/** The angles about `frame`'s axis that `face`'s outline covers: from `from`, counterclockwise through `span`. */
function angularRange(mesh: HalfEdgeMesh, face: Face, frame: SweepAxis): { from: number; span: number } {
    const side = new Vector3().crossVectors(frame.axis, frame.ref);
    const angles = edgesOf(mesh, face).flatMap((h) => tessellateHalfEdge(h, deviationOf(h), mesh))
        .map((p) => angleAbout(frame, side, p)).sort((x, y) => x - y);
    // The range is the turn less the widest gap between its angles.
    let from = angles[0], gap = angles[0] + 2 * Math.PI - angles[angles.length - 1];
    for (let i = 1; i < angles.length; i++) {
        if (angles[i] - angles[i - 1] > gap) { gap = angles[i] - angles[i - 1]; from = angles[i]; }
    }
    return { from, span: 2 * Math.PI - gap };
}

function angleAbout(frame: SweepAxis, side: Vector3, p: Vector3): number {
    const q = new Vector3().subVectors(p, frame.origin);
    const t = libm.atan2(q.dot(side), q.dot(frame.ref));
    return t < 0 ? t + 2 * Math.PI : t;
}

/**
 * What stays beside the wall where its own surface runs on into another
 * face across edge `h` (a line along the axis): the wedge about the axis
 * from that edge away from the wall, through half the turn the wall leaves
 * open, as convex pieces (each less than a half turn) bounded by planes
 * through the axis. The push steps there, as beside a flat neighbor in the
 * wall's own plane.
 */
function wedgesBeyond(mesh: HalfEdgeMesh, face: Face, h: HalfEdge, frame: SweepAxis): SweepRegion[] {
    const side = new Vector3().crossVectors(frame.axis, frame.ref);
    const at = (t: number): Vector3 => frame.ref.clone().multiplyScalar(libm.cos(t)).addScaledVector(side, libm.sin(t));
    const own = angularRange(mesh, face, frame);
    const open = 2 * Math.PI - own.span;
    const mid = midOf(mesh, h);
    if (!mid || open <= 0) return [];
    // Which end of the wall's range the edge is at: the far one, or the near one.
    const t = angleAbout(frame, side, mid.at);
    const past = (t - own.from + 2 * Math.PI) % (2 * Math.PI);
    const start = Math.abs(past - own.span) < Math.abs(past) && Math.abs(past - own.span) < Math.abs(past - 2 * Math.PI)
        ? own.from + own.span : own.from - open / 2;
    const n = Math.max(1, Math.ceil(open / 2 / (0.9 * Math.PI)));
    const out: SweepRegion[] = [];
    for (let k = 0; k < n; k++) {
        const a = start + (open / 2) * k / n, b = start + (open / 2) * (k + 1) / n;
        out.push({ planes: [
            { normal: at(a + Math.PI / 2), point: frame.origin.clone() },
            { normal: at(b + Math.PI / 2).negate(), point: frame.origin.clone() },
        ] });
    }
    return out;
}

/** Do `a` and `b` describe one surface (within `band`)? */
function sameRevolve(a: SweepRevolve, b: SweepRevolve, band: number): boolean {
    if (Math.abs(Math.abs(a.axis.dot(b.axis)) - 1) > SAME_PLANE) return false;
    // Four points of each of `b`'s rail sections lie on `a`.
    const u = b.section?.u ?? new Vector3().crossVectors(Math.abs(b.axis.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0), b.axis).normalize();
    const v = b.section?.v ?? new Vector3().crossVectors(b.axis, u);
    for (const z of [b.z0, b.z1]) {
        const c = revolveCenterAt(b, z), radius = revolveRadiusAt(b, z);
        for (const [x, y] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
            const p = c.clone().addScaledVector(u, x * radius).addScaledVector(v, y * radius);
            const { norm, least } = sectionNorm(a, p);
            if (Math.abs(norm - 1) * least > band) return false;
        }
    }
    return true;
}

/**
 * The faces of `g`'s surface `r` that meet it, through
 * each other, across edges (a bore a cut split in two), `g` first then
 * by id, so the list names the surface the same way from any of them.
 */
function surfaceFaces(mesh: HalfEdgeMesh, g: Face, r: SweepRevolve, into: number, scale: number, band: number): Face[] {
    const seen = new Set<Face>([g]);
    const queue = [g];
    while (queue.length > 0) {
        const f = queue.pop()!;
        for (const h of edgesOf(mesh, f)) {
            const k = h.twin?.face;
            if (!k || seen.has(k) || k.surface.kind === 'planar') continue;
            const rk = revolutionInside(mesh, k, into, scale);
            if (rk && sameRevolve(r, rk, band)) {
                seen.add(k);
                queue.push(k);
            }
        }
    }
    return [...seen].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * A flat group of a protected region that a curved face bounds too (a
 * slot whose floor is a bore): the plane its `edges` on that face lie in,
 * facing into the group, and the curved face's inside. The region is then
 * the union of the group cut off at that plane and the inside: the part
 * of the group past the plane lies in the inside, since the inside is
 * convex and the plane meets it along the edges. `null` when the face is
 * no cylinder or cone whose inside is the region's side, or the
 * edges do not lie in one plane.
 */
function curvedPiece(
    mesh: HalfEdgeMesh,
    g: Face,
    edges: HalfEdge[],
    group: Face[],
    into: number,
    scale: number,
    band: number,
): { cap: Plane; revolve: SweepRevolve } | null {
    const revolve = revolutionInside(mesh, g, into, scale);
    if (!revolve) return null;
    const pts = edges.flatMap((h) => tessellateHalfEdge(h, deviationOf(h), mesh));
    if (pts.length < 3) return null;
    const point = pts.reduce((c, p) => c.add(p), new Vector3()).divideScalar(pts.length);
    // The plane's normal: the widest cross product of spreads from `point`.
    let normal = new Vector3();
    for (const p of pts) {
        for (const q of pts) {
            const n = new Vector3().crossVectors(new Vector3().subVectors(p, point), new Vector3().subVectors(q, point));
            if (n.lengthSq() > normal.lengthSq()) normal = n;
        }
    }
    if (normal.lengthSq() === 0) return null;
    normal.normalize();
    if (pts.some((p) => Math.abs(normal.dot(new Vector3().subVectors(p, point))) > band)) return null;
    // Into the group: every vertex of it off the plane is on one side.
    let side = 0;
    for (const f of group) {
        for (const v of mesh.getFaceVertices(f, 'outer')) {
            const d = normal.dot(new Vector3().subVectors(v.position, point));
            if (Math.abs(d) <= band) continue;
            if (side !== 0 && Math.sign(d) !== side) return null;
            side = Math.sign(d);
        }
    }
    if (side === 0) return null;
    if (side < 0) normal.negate();
    // The cap's middle lies in the inside (the inside is convex there).
    if (!insideRevolve(revolve, point, band)) return null;
    return { cap: { normal, point }, revolve };
}

/**
 * Plan a sweep of `face` by `distance`, or say why there is none. Reads
 * the mesh; changes nothing.
 * @internal
 */
export function planTrimmedRailSweep(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    nearScale = 1,
): { ok: true; plan: SweepPlan } | { ok: false; reason: SweepRefusal } {
    if (face.surface.kind !== 'trimmed-rail') return { ok: false, reason: 'not-a-surface-of-revolution' };
    // ADR-110 phase 3 — an outline edge another face stands on: the face
    // across it is not one neighbor. Guarded until the sweep carries a
    // second use.
    if (faceHasSharedEdge(face)) return { ok: false, reason: 'curved-neighbor' };
    const scale = railPairScale(face.surface.rails);
    const tol = TOLERANCES.railSurfaceIncidenceRel * scale;
    // A cylinder cut aslant at one end is read between two circles.
    const rails = railPairAsCircles(face.surface.rails, tol) ?? face.surface.rails;
    const a = rails.railA, b = rails.railB;
    if (a.type !== 'arc' || b.type !== 'arc') return { ok: false, reason: 'not-a-surface-of-revolution' };
    // One axis: parallel rail planes, centers on the common normal.
    const axis = a.normal.clone().normalize();
    const between = new Vector3().subVectors(b.center, a.center);
    if (Math.abs(Math.abs(axis.dot(b.normal.clone().normalize())) - 1) > SAME_PLANE) {
        return { ok: false, reason: 'not-a-surface-of-revolution' };
    }
    if (between.clone().addScaledVector(axis, -between.dot(axis)).length() > 10 * tol) {
        return { ok: false, reason: 'not-a-surface-of-revolution' };
    }
    if (between.dot(axis) < 0) axis.negate();
    const ref = railPoint(a, 0).sub(a.center).normalize();
    const frame: SweepAxis = { origin: a.center.clone(), axis, ref };

    const near = nearScale * NEAR_SKIN_REL * Math.min(a.radius, b.radius);
    const tLo = distance > 0 ? -near : distance;
    const tHi = distance > 0 ? distance : near;
    const skin = (t: number): { z0: number; r0: number; z1: number; r1: number } | null => {
        const s = offsetRailPair(rails, t, tol);
        if (!s || s.railA.type !== 'arc' || s.railB.type !== 'arc') return null;
        return {
            z0: new Vector3().subVectors(s.railA.center, frame.origin).dot(axis), r0: s.railA.radius,
            z1: new Vector3().subVectors(s.railB.center, frame.origin).dot(axis), r1: s.railB.radius,
        };
    };
    if (!skin(tLo) || !skin(tHi)) return { ok: false, reason: 'past-focal' };

    // ── The faces beside the wall ────────────────────────────────────
    const planeOf = new Map<Face, Plane | null>();
    const flat = (f: Face): Plane | null => {
        if (!planeOf.has(f)) planeOf.set(f, flatPlane(mesh, f));
        return planeOf.get(f) ?? null;
    };
    /** +1: the solid is reflex at the edge (the neighbor rises in front of
     * `normal`); −1: convex; 0: the neighbor lies in the plane. */
    const turn = (h: HalfEdge, normal: Vector3): number => {
        const g = h.twin?.face;
        const p = g ? flat(g) : null;
        const m = p && h.twin ? midOf(mesh, h.twin) : null;
        if (!p || !m) return 0;
        // Into `g`, in its plane: to the left of its own half-edge.
        const s = new Vector3().crossVectors(p.normal, m.along).dot(normal);
        return Math.abs(s) <= SAME_PLANE ? 0 : Math.sign(s);
    };
    let zMin = Infinity, zMax = -Infinity;
    // A push out adds material, so the VOIDS beside the wall are protected:
    // the neighbors across a convex edge. A push in protects the bosses.
    const wanted = distance > 0 ? -1 : 1;
    /** Each seed, with a point of the wall beside it and the normal there. */
    const seeds = new Map<Face, { at: Vector3; normal: Vector3 }>();
    /** Every flat face across the wall's boundary (a floor candidate). */
    const across = new Set<Face>();
    /** What stays where the wall's own surface runs on into another face. */
    const stays: SweepRegion[] = [], jambs: SweepRegion[] = [];
    for (const h of edgesOf(mesh, face)) {
        const z = new Vector3().subVectors(h.vertex.position, frame.origin).dot(axis);
        zMin = Math.min(zMin, z);
        zMax = Math.max(zMax, z);
        const g = h.twin?.face;
        if (g === face) continue; // its own seam
        if (g?.surface.kind === 'host-patch' && g.surface.hostFaceId === face.id) continue; // a decal or window, carried (`sweepableHosted`)
        if (!g || !h.twin) return { ok: false, reason: 'curved-neighbor' };
        const mid = midOf(mesh, h)?.at;
        if (!mid) return { ok: false, reason: 'curved-neighbor' };
        const uv = projectToRailPair(rails, mid);
        const n = railPairNormal(rails, uv.u, uv.v);
        if (!flat(g)) {
            // The wall's own surface, carried on by another face (a cylinder
            // drawn as two arcs): that face stays, and the push steps away
            // from it, as from a flat neighbor in the face's own plane.
            // (Across a drawn trim, a pane on it: what lies past the trim's plane.)
            if ((h.curve.type === 'line' || h.curve.type === 'surface-trim') && onSurface(mesh, g, rails)) {
                const r = h.curve.type === 'line' ? wedgesBeyond(mesh, face, h, frame) : [beyondTrim(mesh, face, h, TOLERANCES.refitNeighborPlaneRel * scale)];
                if (r.some((x) => !x)) return { ok: false, reason: 'curved-neighbor' };
                stays.push(...r as SweepRegion[]);
                continue;
            }
            // ADR-106 Phase 5 — a curved neighbor across the curve the two
            // share. One the push need not protect (a bore through a wall
            // pushed in, a boss on it pushed out) is simply cut by the
            // shell, and the re-fit puts the cut back on its surface. One
            // it must protect has no region here.
            const t = curvedTurn(mesh, h, n);
            if (t === null) return { ok: false, reason: 'curved-neighbor' };
            if (t === wanted && !seeds.has(g)) seeds.set(g, { at: mid, normal: n });
            continue;
        }
        // A flat neighbor tangent to the wall along a ruling (the side of a
        // rounded corner): pushed in, the smaller round never reaches its
        // plane, and the push steps there, as beside the wall's own surface.
        if (distance < 0 && h.curve.type === 'line' && Math.abs(flat(g)!.normal.dot(n)) > 1 - SAME_PLANE) {
            stays.push(...wedgesBeyond(mesh, face, h, frame));
        }
        if (turn(h, n) === wanted && !seeds.has(g)) seeds.set(g, { at: mid, normal: n });
        // Pushed in, a piece of the surface (a pane drawn on it) leaves what lies past a convex side alone.
        if (distance < 0 && h.curve.type === 'line' && turn(h, n) === -wanted) jambs.push(...wedgesBeyond(mesh, face, h, frame).map((w) => ({ planes: [...w.planes, { normal: flat(g)!.normal.clone(), point: flat(g)!.point.clone() }] })));
        across.add(g);
    }
    if (stays.length > 0) stays.push(...jambs);

    // ── Protected regions ────────────────────────────────────────────
    const band = TOLERANCES.refitNeighborPlaneRel * scale;
    // The wall's boundary, densely: what a cap must lie beyond.
    const wallRing = edgesOf(mesh, face).flatMap((h) => tessellateHalfEdge(h, deviationOf(h), mesh));
    const regions: SweepRegion[] = [...stays];
    const grouped = new Set<Face>();
    // A FLOOR: a neighbor the whole wall stands in front of (a boss's
    // plate, a blind hole's floor). The wall's offset stays in front of
    // it, and behind it is the solid it stands on or, past that solid's
    // own outline, void beside it: neither is the push's to change (a
    // boss grown over its plate's side overhangs it). Its back half-space
    // is the region.
    for (const g of across) {
        const p = flat(g)!;
        const side = wallRing.map((q) => p.normal.dot(new Vector3().subVectors(q, p.point)));
        if (side.every((d) => d >= -band) && side.some((d) => d > band)) {
            grouped.add(g);
            regions.push({ planes: [{ normal: p.normal.clone().negate(), point: p.point.clone() }] });
        }
    }
    // Bores first: a flat seed may be a piece of a bore's floor (below).
    const order = [...seeds].sort(([a], [b]) => Number(!!flat(a)) - Number(!!flat(b)));
    for (const [seed, beside] of order) {
        if (grouped.has(seed)) continue;
        // A push out past a CAP: a convex neighbor the whole wall lies
        // behind. Nothing is added past its plane, so its half-space is
        // the region. Faces standing on it (a boss rising from the cap)
        // bound solid on that side, which a union leaves as it is, so
        // they are not grouped with it (their outsides and the cap's
        // would not make one convex region).
        const p = flat(seed);
        if (distance > 0 && p) {
            if (wallRing.every((q) => p.normal.dot(new Vector3().subVectors(q, p.point)) <= band)) {
                grouped.add(seed);
                regions.push({ planes: [{ normal: p.normal.clone(), point: p.point.clone() }] });
                continue;
            }
        }
        // ADR-106 Phase 5 — a curved seed (a bore, a pin) is a surface of
        // revolution whose inside is the region, with the flat faces
        // joined to it (a blind hole's floor).
        const curvedSeed = flat(seed) ? null : seed;
        const into = distance > 0 ? 1 : -1;
        let revolve: SweepRevolve | undefined;
        if (curvedSeed) {
            const r = revolutionInside(mesh, curvedSeed, into, scale);
            if (!r) return { ok: false, reason: 'curved-neighbor' };
            // Already a piece of a flat group's region (the slot's bore).
            if (regions.some((q) => q.revolve && sameRevolve(q.revolve, r, band))) {
                grouped.add(seed);
                continue;
            }
            revolve = r;
        }
        /** The seed's group; with `join`, flat faces are joined through a
         * curved face whose inside they open into too (see below), and
         * each such face's edges on the group are listed. */
        const collect = (join: boolean): { group: Face[]; taken: Set<Face>; floorOf: Map<Face, HalfEdge[]> } | null => {
            const taken = new Set(grouped).add(seed);
            const group: Face[] = [];
            const floorOf = new Map<Face, HalfEdge[]>();
            const queue = [seed];
            while (queue.length > 0) {
                const f = queue.pop()!;
                group.push(f);
                const pf = flat(f);
                for (const h of edgesOf(mesh, f)) {
                    const g = h.twin?.face;
                    if (!g || g === face) continue;
                    // A curved face another group took (a bore that is its
                    // own seed) may still join a flat group through it.
                    const took = taken.has(g);
                    if (took && (flat(g) || curvedSeed || !join)) continue;
                    const nf = pf?.normal ?? curvedNormalAt(mesh, h);
                    if (!nf) continue;
                    if (!flat(g)) {
                        const t = curvedTurn(mesh, h, nf);
                        if (t === null && revolve && surfaceFaces(mesh, curvedSeed!, revolve, into, scale, band).includes(g)) {
                            // The curved seed's surface, carried on by
                            // another face (a bore a cut split in two): one
                            // more face of the same inside.
                            taken.add(g);
                            queue.push(g);
                            continue;
                        }
                        // A curved face that would bound this region too:
                        // the region is not one convex piece.
                        if (!took && (t === null || t === -wanted)) return null;
                        if (t !== wanted) continue;
                        // A flat group that opens into a curved face's
                        // inside (a slot whose floor is a bore): joined
                        // through it to the other flat faces that open into
                        // it (the slot's far jamb).
                        const inside = join && !curvedSeed ? revolutionInside(mesh, g, into, scale) : null;
                        if (inside) {
                            const faces = surfaceFaces(mesh, g, inside, into, scale, band);
                            for (const e of faces.flatMap((c) => edgesOf(mesh, c))) {
                                const k = e.twin?.face;
                                const pk = k ? flat(k) : null;
                                if (!k || !pk || k === face || taken.has(k)) continue;
                                if (curvedTurn(mesh, e.twin!, pk.normal) !== wanted) continue;
                                taken.add(k);
                                queue.push(k);
                            }
                            const list = floorOf.get(faces[0]) ?? [];
                            list.push(h);
                            floorOf.set(faces[0], list);
                        }
                        continue;
                    }
                    // Joined through an edge of the OTHER turn (a void's
                    // faces meet where the solid is reflex), or lying in
                    // one plane.
                    const t = turn(h, nf);
                    if (t === -wanted || (t === 0 && pf && Math.abs(pf.normal.dot(flat(g)!.normal)) > 1 - SAME_PLANE)) {
                        taken.add(g);
                        queue.push(g);
                    }
                }
            }
            return { group, taken, floorOf };
        };
        // Joined through a curved face only where that joins more faces (a
        // notch's jambs are already joined by its floor): then the region
        // is the union of the group, cut off at the plane of its edges on
        // the curved face, and the curved face's inside (below).
        const plain = collect(false);
        const joined = plain && !curvedSeed ? collect(true) : null;
        if (!plain || (!curvedSeed && !joined)) return { ok: false, reason: 'curved-neighbor' };
        // Into the region: the void side of a void's face is its outward
        // normal; the solid side of a boss's face is the other way.
        const planesOf = (faces: Face[]): Plane[] => {
            const out: Plane[] = [];
            for (const f of faces) {
                const p = flat(f);
                if (!p) continue; // the curved seed's own faces
                const normal = p.normal.clone().multiplyScalar(into);
                if (out.some((q) => q.normal.dot(normal) > 1 - SAME_PLANE
                    && Math.abs(q.normal.dot(new Vector3().subVectors(p.point, q.point))) < band)) continue;
                out.push({ normal, point: p.point.clone() });
            }
            return out;
        };
        // The joined group only where it bounds the region by more planes
        // (a slot's far jamb; a notch's far half is in the planes of its
        // near half, the void the same).
        const plainPlanes = planesOf(plain.group);
        const joinedPlanes = joined ? planesOf(joined.group) : plainPlanes;
        const pick = joined && joinedPlanes.length > plainPlanes.length ? joined : plain;
        for (const f of pick.taken) grouped.add(f);
        const group = pick.group;
        const floorOf = pick === plain ? new Map<Face, HalfEdge[]>() : pick.floorOf;
        const planes = pick === plain ? plainPlanes : joinedPlanes;
        // Convex: every vertex of every face of the group is in (or on) every plane's region,
        // and inside the curved seed's surface. A flat group that is not
        // (an L-shaped notch) is a union of convex pieces, split at the
        // edges where the solid is convex between two of its faces.
        const inside = (v: Vector3, of: Plane[]): boolean =>
            of.every((q) => q.normal.dot(new Vector3().subVectors(v, q.point)) >= -band);
        const vertices = group.flatMap((f) => mesh.getFaceVertices(f, 'outer').map((v) => v.position));
        // A flat group lying wholly in a bore whose inside is already a
        // region (the floor of a blind cross-bore, cut in pieces by the
        // wall, so not joined to it): it bounds that region.
        const holder = curvedSeed ? undefined : regions.find((r) => r.revolve && vertices.every((v) => withinRevolve(r.revolve!, v, band)));
        if (holder) {
            for (const q of planes) {
                if (!holder.planes.some((o) => o.normal.dot(q.normal) > 1 - SAME_PLANE && Math.abs(o.normal.dot(new Vector3().subVectors(q.point, o.point))) < band)) holder.planes.push(q);
            }
            continue;
        }
        let split: Plane[][] | null = null;
        if (!vertices.every((v) => inside(v, planes))) {
            split = revolve || floorOf.size > 0 ? null : convexPieces(mesh, group, planes, flat, turn, wanted, into, band);
            if (!split || !vertices.every((v) => split!.some((piece) => inside(v, piece)))) {
                return { ok: false, reason: 'non-convex-neighbors' };
            }
        }
        if (revolve && !vertices.every((v) => insideRevolve(revolve, v, band))) return { ok: false, reason: 'non-convex-neighbors' };
        // A union of convex pieces: the flat group, capped where it meets
        // each curved face, and each curved face's inside.
        const pieces: SweepRegion[] = [];
        for (const [g, edges] of floorOf) {
            const piece = curvedPiece(mesh, g, edges, group, into, scale, band);
            if (!piece) return { ok: false, reason: 'curved-neighbor' };
            planes.push(piece.cap);
            if (!regions.some((r) => r.revolve && sameRevolve(r.revolve, piece.revolve, band))
                && !pieces.some((r) => sameRevolve(r.revolve!, piece.revolve, band))) {
                pieces.push({ planes: [], revolve: piece.revolve });
            }
        }
        if (distance < 0) {
            // A boss's region runs on through the solid; stop it just past
            // the shell, so it does not shield the wall's far side, or past
            // the boss's own deepest corner (a boss over the rim has faces
            // the shell, run on past the rim, would cut).
            // The shell's inner skin under each corner counts too (on a
            // tilted wall it falls away beneath the boss), and the region's
            // own corners (a boss with a face inside the solid is bounded).
            const under = vertices.map((v) => {
                const uv = projectToRailPair(rails, v);
                return railPairPoint(rails, uv.u, uv.v).addScaledVector(railPairNormal(rails, uv.u, uv.v), distance);
            });
            const corners = (split ?? [planes]).flatMap((piece) => cornersOf(piece, band));
            const deepest = Math.min(0, ...[...vertices, ...under, ...corners].map((v) => beside.normal.dot(new Vector3().subVectors(v, beside.at))));
            planes.push({
                normal: beside.normal.clone(),
                point: beside.at.clone().addScaledVector(beside.normal, Math.min(deepest, distance) - near),
            });
        }
        if (split) {
            // The boss's stop (above) is the last plane.
            const stop = distance < 0 ? planes.slice(-1) : [];
            for (const piece of split) regions.push({ planes: [...piece, ...stop] });
            continue;
        }
        regions.push(revolve ? { planes, revolve } : { planes });
        regions.push(...pieces);
    }
    return { ok: true, plan: { distance, rails, scale, tLo, tHi, frame, skin, zMin, zMax, regions } };
}

/**
 * A flat group that is not convex (an L-shaped or stepped notch) as convex
 * pieces: at the edges where the solid is convex between two of its faces
 * (each inner corner of the steps), a piece leaves out one of the two
 * planes there, and there is a piece for every choice at every corner. A
 * stepped profile is the union of those pieces when no plane meets at two
 * corners; a plane that does (a T or a U) is `null`, as are more than
 * {@link MAX_INNER_CORNERS} corners.
 */
function convexPieces(
    mesh: HalfEdgeMesh,
    group: Face[],
    planes: Plane[],
    flat: (f: Face) => Plane | null,
    turn: (h: HalfEdge, normal: Vector3) => number,
    wanted: number,
    into: number,
    band: number,
): Plane[][] | null {
    const indexOf = (f: Face): number => {
        const p = flat(f);
        if (!p) return -1;
        const normal = p.normal.clone().multiplyScalar(into);
        return planes.findIndex((q) => q.normal.dot(normal) > 1 - SAME_PLANE
            && Math.abs(q.normal.dot(new Vector3().subVectors(p.point, q.point))) < band);
    };
    const pairs: Array<[number, number]> = [];
    for (const f of group) {
        const p = flat(f);
        if (!p) return null;
        for (const h of edgesOf(mesh, f)) {
            const g = h.twin?.face;
            if (!g || !group.includes(g) || turn(h, p.normal) !== wanted) continue;
            const a = indexOf(f), b = indexOf(g);
            if (a < 0 || b < 0 || a === b) return null;
            const key: [number, number] = a < b ? [a, b] : [b, a];
            if (pairs.some((q) => q[0] === key[0] && q[1] === key[1])) continue;
            // A plane at two inner corners: the choices would reach past the group.
            if (pairs.some((q) => q.includes(key[0]) || q.includes(key[1]))) return null;
            pairs.push(key);
        }
    }
    if (pairs.length === 0 || pairs.length > MAX_INNER_CORNERS) return null;
    const pieces: Plane[][] = [];
    for (let choice = 0; choice < 1 << pairs.length; choice++) {
        const drops = new Set(pairs.map((q, i) => q[(choice >> i) & 1]));
        pieces.push(planes.filter((_, i) => !drops.has(i)));
    }
    return pieces;
}

/** At most this many inner corners split a group: `2^n` pieces. */
const MAX_INNER_CORNERS = 3;

/** The corners of a region of planes: each point where three of them meet
 * that lies in every one's half-space. */
function cornersOf(planes: Plane[], band: number): Vector3[] {
    const out: Vector3[] = [];
    for (let i = 0; i < planes.length; i++) {
        for (let j = i + 1; j < planes.length; j++) {
            for (let k = j + 1; k < planes.length; k++) {
                const [a, b, c] = [planes[i], planes[j], planes[k]];
                const bc = new Vector3().crossVectors(b.normal, c.normal);
                const det = a.normal.dot(bc);
                if (Math.abs(det) < SAME_PLANE) continue;
                // Cramer's rule: p = (dA (b×c) + dB (c×a) + dC (a×b)) / det.
                const p = bc.multiplyScalar(a.normal.dot(a.point))
                    .addScaledVector(new Vector3().crossVectors(c.normal, a.normal), b.normal.dot(b.point))
                    .addScaledVector(new Vector3().crossVectors(a.normal, b.normal), c.normal.dot(c.point))
                    .divideScalar(det);
                if (planes.every((q) => q.normal.dot(new Vector3().subVectors(p, q.point)) >= -band)) out.push(p);
            }
        }
    }
    return out;
}