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
 * that is not (an L-shaped cutter's void) is not planned.
 *
 * Planned only for a surface of revolution (both rails arcs about one
 * axis) — the only `trimmed-rail` surfaces whose offset is a rail pair —
 * whose every boundary edge is its own seam or has a flat face across it.
 * @internal
 */
import { faceHasSharedEdge } from './RadialRingCore';
import { railPairOfFace } from './RailPairOfFace';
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
import { TOLERANCES } from '../math/KernelTolerances';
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
    /** ADR-106 Phase 5 — the inside of a curved neighbor's surface of
     * revolution (a bore's void, a pin's solid), cut by `planes` too. */
    revolve?: SweepRevolve;
}

/**
 * A right cylinder or cone about `axis` through `origin`: radius `r0` at
 * axial position `z0`, `r1` at `z1` (linear between and beyond).
 * @internal
 */
export interface SweepRevolve {
    origin: Vector3;
    axis: Vector3;
    z0: number;
    r0: number;
    z1: number;
    r1: number;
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
 * The surface of revolution `f` lies on, when the region of a protected
 * group (`into`: `+1` the side its outward normal points to, `−1` the
 * other) is its INSIDE, the side of its axis. `null` for any other face,
 * or when the region is outside it (not convex).
 */
function revolutionInside(mesh: HalfEdgeMesh, f: Face, into: number, scale: number): SweepRevolve | null {
    const pair = railPairOfFace(f)?.rails;
    if (!pair) return null;
    const a = pair.railA, b = pair.railB;
    if (a.type !== 'arc' || b.type !== 'arc') return null;
    const axis = a.normal.clone().normalize();
    if (Math.abs(Math.abs(axis.dot(b.normal.clone().normalize())) - 1) > SAME_PLANE) return null;
    const between = new Vector3().subVectors(b.center, a.center);
    const tol = TOLERANCES.railSurfaceIncidenceRel * scale;
    if (between.clone().addScaledVector(axis, -between.dot(axis)).length() > 10 * tol) return null;
    const rev: SweepRevolve = { origin: a.center.clone(), axis, z0: 0, r0: a.radius, z1: between.dot(axis), r1: b.radius };
    if (Math.abs(rev.z1) <= tol) return null;
    // The region's side at a point of the face: toward the axis?
    const h = mesh.getFaceHalfEdges(f, 'outer')[0];
    const n = h ? curvedNormalAt(mesh, h) : null;
    const m = h ? midOf(mesh, h) : null;
    if (!n || !m) return null;
    const p = new Vector3().subVectors(m.at, rev.origin);
    const radial = p.addScaledVector(axis, -p.dot(axis));
    if (radial.lengthSq() === 0) return null;
    return n.multiplyScalar(into).dot(radial) < 0 ? rev : null;
}

/** Is `p` inside (or within `band` of) `r`'s surface? */
function insideRevolve(r: SweepRevolve, p: Vector3, band: number): boolean {
    const q = new Vector3().subVectors(p, r.origin);
    const z = q.dot(r.axis);
    const radius = r.r0 + (r.r1 - r.r0) * (z - r.z0) / (r.z1 - r.z0);
    return q.addScaledVector(r.axis, -z).length() <= radius + band;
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
    const rails = face.surface.rails;
    const a = rails.railA, b = rails.railB;
    if (a.type !== 'arc' || b.type !== 'arc') return { ok: false, reason: 'not-a-surface-of-revolution' };
    const scale = railPairScale(rails);
    const tol = TOLERANCES.railSurfaceIncidenceRel * scale;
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
    for (const h of edgesOf(mesh, face)) {
        const z = new Vector3().subVectors(h.vertex.position, frame.origin).dot(axis);
        zMin = Math.min(zMin, z);
        zMax = Math.max(zMax, z);
        const g = h.twin?.face;
        if (g === face) continue; // its own seam
        if (!g || !h.twin) return { ok: false, reason: 'curved-neighbor' };
        const mid = midOf(mesh, h)?.at;
        if (!mid) return { ok: false, reason: 'curved-neighbor' };
        const uv = projectToRailPair(rails, mid);
        const n = railPairNormal(rails, uv.u, uv.v);
        if (!flat(g)) {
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
        if (turn(h, n) === wanted && !seeds.has(g)) seeds.set(g, { at: mid, normal: n });
        across.add(g);
    }

    // ── Protected regions ────────────────────────────────────────────
    const band = TOLERANCES.refitNeighborPlaneRel * scale;
    // The wall's boundary, densely: what a cap must lie beyond.
    const wallRing = edgesOf(mesh, face).flatMap((h) => tessellateHalfEdge(h, deviationOf(h), mesh));
    const regions: SweepRegion[] = [];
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
    for (const [seed, beside] of seeds) {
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
        const group: Face[] = [];
        const queue = [seed];
        grouped.add(seed);
        // ADR-106 Phase 5 — a curved seed (a bore, a pin) is a surface of
        // revolution whose inside is the region, with the flat faces
        // joined to it (a blind hole's floor).
        const curvedSeed = flat(seed) ? null : seed;
        const into = distance > 0 ? 1 : -1;
        let revolve: SweepRevolve | undefined;
        if (curvedSeed) {
            const r = revolutionInside(mesh, curvedSeed, into, scale);
            if (!r) return { ok: false, reason: 'curved-neighbor' };
            revolve = r;
        }
        while (queue.length > 0) {
            const f = queue.pop()!;
            group.push(f);
            const pf = flat(f);
            for (const h of edgesOf(mesh, f)) {
                const g = h.twin?.face;
                if (!g || g === face || grouped.has(g)) continue;
                const nf = pf?.normal ?? curvedNormalAt(mesh, h);
                if (!nf) continue;
                if (!flat(g)) {
                    // A curved face that would bound this region too (a
                    // slot whose floor is a bore): the region is not one
                    // convex piece.
                    const t = curvedTurn(mesh, h, nf);
                    if (t === null || t === -wanted) return { ok: false, reason: 'curved-neighbor' };
                    continue;
                }
                // Joined through an edge of the OTHER turn (a void's faces
                // meet where the solid is reflex), or lying in one plane.
                const t = turn(h, nf);
                if (t === -wanted || (t === 0 && pf && Math.abs(pf.normal.dot(flat(g)!.normal)) > 1 - SAME_PLANE)) {
                    grouped.add(g);
                    queue.push(g);
                }
            }
        }
        // Into the region: the void side of a void's face is its outward
        // normal; the solid side of a boss's face is the other way.
        const planes: Plane[] = [];
        for (const f of group) {
            if (f === curvedSeed) continue;
            const p = flat(f)!;
            const normal = p.normal.clone().multiplyScalar(into);
            if (planes.some((q) => q.normal.dot(normal) > 1 - SAME_PLANE
                && Math.abs(q.normal.dot(new Vector3().subVectors(p.point, q.point))) < TOLERANCES.refitNeighborPlaneRel * scale)) continue;
            planes.push({ normal, point: p.point.clone() });
        }
        // Convex: every vertex of every face of the group is in (or on) every plane's region,
        // and inside the curved seed's surface.
        for (const f of group) {
            for (const v of mesh.getFaceVertices(f, 'outer')) {
                for (const q of planes) {
                    if (q.normal.dot(new Vector3().subVectors(v.position, q.point)) < -band) {
                        return { ok: false, reason: 'non-convex-neighbors' };
                    }
                }
                if (revolve && !insideRevolve(revolve, v.position, band)) return { ok: false, reason: 'non-convex-neighbors' };
            }
        }
        if (distance < 0) {
            // A boss's region runs on through the solid; stop it just past
            // the shell, so it does not shield the wall's far side.
            planes.push({
                normal: beside.normal.clone(),
                point: beside.at.clone().addScaledVector(beside.normal, distance - near),
            });
        }
        regions.push(revolve ? { planes, revolve } : { planes });
    }
    return { ok: true, plan: { distance, rails, scale, tLo, tHi, frame, skin, zMin, zMax, regions } };
}
