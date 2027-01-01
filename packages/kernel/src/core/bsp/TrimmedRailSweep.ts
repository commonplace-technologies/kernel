/**
 * ADR-026 §G slice 4 — Offset of a `trimmed-rail` face past the distance
 * at which its outline can keep its shape: the **Boolean sweep**.
 *
 * `TrimmedRailSweepPlan` says what to build; this module builds it and
 * runs the Booleans (it lives under `bsp/` because `half-edge/` cannot
 * import the BSP):
 *
 *  1. {@link buildSweepShell} — the shell between two offsets of the
 *     face's surface, as an ANALYTIC solid: two `ruled` walls whose rails
 *     are the skins' own circles, and two flat annuli. Built by hand, not
 *     by a Boolean of two cylinders: the re-fit must be able to read the
 *     far skin's rails off the shell, and a Boolean-made pipe comes back
 *     with its inner wall faceted.
 *  2. {@link buildRegionSolid} — each protected region (a notch's void, a
 *     boss) as a convex polyhedron: the intersection of one large box per
 *     plane. The shell is cut by each.
 *  3. The result is `solid ∪ shell` (a push out) or `solid ∖ shell` (a
 *     push in), the exact Boolean first and, where it refuses, the BSP
 *     Boolean with the curved re-fit on, so the new wall is ONE face on
 *     the offset surface and every flat neighbor keeps its plane.
 *
 * Validate-or-refuse: the caller gets a new mesh only if it is a clean
 * closed solid with the source's component count. The source mesh is
 * never touched.
 * @internal
 */
import { asTrimmedRail } from '../half-edge/DevelopableSheetOffset';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import type { ArcCurve, EllipseCurve } from '../half-edge/EdgeCurve';
import { makeEllipseMonogon } from '../half-edge/EllipseDraw';
import { selfLoopArcForward } from '../half-edge/EdgeTessellation';
import { hasRails } from '../half-edge/FaceSurface';
import { validateMesh, computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { railPairOfFace } from '../half-edge/RailPairOfFace';
import { offsetRailPair, projectToRailPair, railPairScale } from '../math/RailPairSurface';
import { railPairPoint } from '../math/RailPairEval';
import { sweepableHosted, withoutPatches } from '../half-edge/SweptDecals';
import { findDisjointFaceShells } from '../half-edge/DisjointShells';
import { drawWindow } from '../half-edge/HostedWallCopy';
import {
    planTrimmedRailSweep,
    type SweepPlan,
    type SweepRefusal,
    type SweepRegion,
    type SweepRevolve,
    revolveCenterAt,
    revolveRadiusAt,
} from '../half-edge/TrimmedRailSweepPlan';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { newEntityId } from '../half-edge/EntityId';
import { meshDifference, meshIntersection, meshUnion, type BooleanResult } from './MeshBoolean';
import { TOLERANCES } from '../math/KernelTolerances';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';
import { newFace } from '../half-edge/KernelJournal';
import { setHalfEdgeFace, threadLoops } from '../half-edge/LinkSplice';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { emptyRefitReport } from './RefitReportStart';

/** Why a sweep produced nothing.
 * @internal */
export type TrimmedRailSweepFailure =
    | SweepRefusal
    /** The shell or a protected region could not be built as a solid. */
    | 'tool-not-built'
    /** A Boolean refused, or its result was not a clean solid. */
    | 'boolean-failed'
    /** The result has no face on the offset surface (the push removed the wall). */
    | 'wall-gone'
    /** A decal or window on the wall could not be drawn again on the moved wall. */
    | 'hosted-lost';

/** @internal */
export type TrimmedRailSweepResult =
    | { ok: true; mesh: HalfEdgeMesh; wallFaceIds: string[] }
    | { ok: false; reason: TrimmedRailSweepFailure; detail: string };

/** How far past the face's own reach along the axis the shell runs, in
 * pushes: a boundary sliding in a tilted plane travels along the rulings
 * as the wall moves. */
const AXIAL_OVERSHOOT_PUSHES = 4;

/** Radius of a skin at axial position `z` (a cone's radius is linear in `z`). */
function radiusAt(s: { z0: number; r0: number; z1: number; r1: number }, z: number): number {
    const dz = s.z1 - s.z0;
    return dz === 0 ? s.r0 : s.r0 + (s.r1 - s.r0) * (z - s.z0) / dz;
}

/**
 * The shell of a sweep: the solid of revolution between the plan's two
 * skins, from `zA` to `zB` along the axis. `null` when it cannot be built
 * (a skin runs to its apex inside the range) or does not validate.
 * @internal
 */
export function buildSweepShell(plan: SweepPlan): HalfEdgeMesh | null {
    const lo = plan.skin(plan.tLo), hi = plan.skin(plan.tHi);
    if (!lo || !hi) return null;
    const reach = AXIAL_OVERSHOOT_PUSHES * Math.abs(plan.distance) + TOLERANCES.sweepNearSkinRel * plan.scale;
    let zA = plan.zMin - reach, zB = plan.zMax + reach;
    // Keep both skins clear of their apex.
    const floor = TOLERANCES.sweepNearSkinRel * Math.min(lo.r0, lo.r1, hi.r0, hi.r1);
    const clear = (z: number): boolean => radiusAt(lo, z) > floor && radiusAt(hi, z) > floor;
    for (let i = 0; i < 40 && !clear(zA); i++) zA = (zA + plan.zMin) / 2;
    for (let i = 0; i < 40 && !clear(zB); i++) zB = (zB + plan.zMax) / 2;
    if (!clear(zA) || !clear(zB) || !(zB > zA)) return null;
    const outer = radiusAt(hi, zA) >= radiusAt(lo, zA) ? hi : lo;
    const inner = outer === hi ? lo : hi;
    const rO0 = radiusAt(outer, zA), rO1 = radiusAt(outer, zB);
    const rI0 = radiusAt(inner, zA), rI1 = radiusAt(inner, zB);
    if (!(rO0 > rI0) || !(rO1 > rI1)) return null;
    const { origin, axis, ref } = plan.frame;
    const at = (z: number): Vector3 => origin.clone().addScaledVector(axis, z);

    try {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(at(zA), rO0, axis, ref);
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, zB - zA, undefined, rO1 / rO0);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        // The two caps: the flat faces at each end.
        const capAt = (z: number): Face | undefined => [...mesh.faces.values()].find((f) =>
            f.surface.kind === 'planar'
            && Math.abs(new Vector3().subVectors(f.outerLoop!.vertex.position, origin).dot(axis) - z)
                < TOLERANCES.railSurfaceIncidenceRel * plan.scale);
        const ring = (z: number, radius: number, normal: Vector3): HalfEdge | null => {
            const cap = capAt(z);
            if (!cap) return null;
            const curve: ArcCurve = {
                type: 'arc', center: at(z), normal: normal.clone(), refAxis: ref.clone(),
                radius, startAngle: 0, sweepAngle: 2 * Math.PI,
            };
            const res = mesh.imprintMonogon(cap, at(z).addScaledVector(ref, radius), curve, { kind: 'planar' });
            // The disc goes: the tunnel's wall takes its half of the ring.
            const forward = selfLoopArcForward(res.discEdge);
            mesh.spatialIndex.remove(res.disc.id);
            mesh.faces.delete(res.disc.id);
            setHalfEdgeFace([res.discEdge], null);
            return forward === undefined ? null : res.discEdge;
        };
        const top = ring(zB, rI1, axis);
        const bottom = ring(zA, rI0, axis.clone().negate());
        if (!top || !bottom) return null;
        const wasForward = [selfLoopArcForward(top), selfLoopArcForward(bottom)];
        const { h1: down, h2: up } = mesh.createHalfEdgePair(top.vertex, bottom.vertex);
        const wall: Face = newFace({
            id: newEntityId(),
            outerLoop: top,
            innerLoops: [],
            surface: { kind: 'ruled', railA: top, railB: bottom },
        });
        threadLoops([[top, down, bottom, up]], wall); // ADR-109 phase 1
        mesh.faces.set(wall.id, wall);
        mesh.indexFace(wall);
        // Each ring keeps walking its circle the way it did under its disc.
        [top, bottom].forEach((h, k) => {
            if (h.curve.type === 'arc' && selfLoopArcForward(h) !== wasForward[k]) {
                setEdgeCurve(h, { ...h.curve, sweepAngle: -h.curve.sweepAngle });
            }
        });
        return validateMesh(mesh, '+1', { expectClosed: true }).length === 0 ? mesh : null;
    } catch {
        return null;
    }
}

/**
 * A protected region as a solid: the intersection of one box per plane,
 * each standing on its plane on the region's side. `size` is the boxes'
 * half-width and depth; it must be well past everything the shell reaches.
 * @internal
 */
export function buildRegionSolid(region: SweepRegion, size: number): HalfEdgeMesh | null {
    let solid: HalfEdgeMesh | null = region.revolve ? buildRevolveSolid(region.revolve, size) : null;
    if (region.revolve && !solid) return null;
    for (const plane of region.planes) {
        const z = plane.normal.clone().normalize();
        const seed = Math.abs(z.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
        const x = new Vector3().crossVectors(seed, z).normalize();
        const y = new Vector3().crossVectors(z, x);
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(-size, -size, 0), max: new Vector3(size, size, size) });
        bakeRigidTransform(box, new Matrix4().makeBasis(x, y, z).setPosition(plane.point));
        if (!solid) {
            solid = box;
            continue;
        }
        const cut: BooleanResult = meshIntersection(solid, box, { exactFirst: true });
        if (!cut.ok) return null;
        solid = cut.mesh;
    }
    return solid;
}

/**
 * ADR-106 Phase 5 — the inside of a curved neighbor whose rails are two
 * circles or ellipses in parallel planes as a solid: a cylinder or cone
 * frustum over a circle or an ellipse, right or oblique, running `size` either way past its origin (a cone
 * stopped short of its apex). `null` when it cannot be built.
 * @internal
 */
export function buildRevolveSolid(r: SweepRevolve, size: number): HalfEdgeMesh | null {
    const radius = (z: number): number => revolveRadiusAt(r, z);
    let zA = -size, zB = size;
    // A cone: stop where its radius falls to a tenth of the smaller rail's.
    const floor = APEX_CLEARANCE * Math.min(r.r0, r.r1);
    for (let i = 0; i < 60 && radius(zA) < floor; i++) zA = (zA + Math.min(r.z0, r.z1)) / 2;
    for (let i = 0; i < 60 && radius(zB) < floor; i++) zB = (zB + Math.max(r.z0, r.z1)) / 2;
    if (!(radius(zA) >= floor && radius(zB) >= floor && zB > zA)) return null;
    try {
        const mesh = new HalfEdgeMesh();
        const center = revolveCenterAt(r, zA);
        let disk: Face;
        if (r.section) {
            // An ellipse, its disc facing along the axis.
            const u = r.section.u.clone().multiplyScalar(radius(zA));
            const v = r.section.v.clone().multiplyScalar(radius(zA));
            if (new Vector3().crossVectors(u, v).dot(r.axis) < 0) v.negate();
            disk = makeEllipseMonogon(mesh, { type: 'ellipse', center, axisU: u, axisV: v, startAngle: 0, sweepAngle: 2 * Math.PI }).face;
        } else {
            disk = mesh.makeCircleEdge(center, radius(zA), r.axis).face;
        }
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, zB - zA, undefined, radius(zB) / radius(zA));
        // An oblique one: the far circle slides in its plane.
        if (r.lean) leanFarRail(mesh, r.lean.clone().multiplyScalar(zB - zA), revolveCenterAt(r, zA));
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        return validateMesh(mesh, '+1', { expectClosed: true }).length === 0 ? mesh : null;
    } catch {
        return null;
    }
}

/** Slide the wall's rail circle or ellipse farther from `base` (the far one) by `shift`. */
function leanFarRail(mesh: HalfEdgeMesh, shift: Vector3, base: Vector3): void {
    for (const f of mesh.faces.values()) {
        if (!hasRails(f.surface)) continue;
        const rails = [f.surface.railA, f.surface.railB];
        const centers = rails.map((h) => (h.curve?.type === 'arc' || h.curve?.type === 'ellipse' ? h.curve.center : null));
        if (!centers[0] || !centers[1]) continue;
        const far = centers[0].distanceTo(base) > centers[1].distanceTo(base) ? rails[0] : rails[1];
        const c = far.curve as ArcCurve | EllipseCurve;
        setEdgeCurve(far, { ...c, center: c.center.clone().add(shift) });
        far.vertex.position.add(shift);
        return;
    }
    throw new Error('leanFarRail: no wall');
}

/** How close to its apex a cone's protected inside runs, as a fraction of its smaller rail's radius. */
const APEX_CLEARANCE = 0.1;

/** Extent of a mesh's vertices about a point. */
function reachOf(mesh: HalfEdgeMesh, about: Vector3): number {
    let r = 0;
    for (const v of mesh.vertices.values()) r = Math.max(r, v.position.distanceTo(about));
    return r;
}

/**
 * Offset `face` by `distance` by a Boolean with its swept shell. Returns
 * the result as a NEW mesh (the source is untouched) and the faces of it
 * that lie on the offset surface.
 * @internal
 */
export function sweepTrimmedRailFace(mesh: HalfEdgeMesh, face: Face, distance: number): TrimmedRailSweepResult {
    // A round wall with an opening, held by its rims, is swept as the `trimmed-rail` face it is.
    if (face.surface.kind === 'ruled') {
        return asTrimmedRail(mesh, face, () => sweepTrimmedRailFace(mesh, face, distance)) ?? { ok: false, reason: 'tool-not-built', detail: /* internal */ 'the wall could not be read' };
    }
    // Decals and windows ride: the wall is swept without them, and each is
    // drawn again on the offset surface (`sweepableHosted`).
    const hosted = sweepableHosted(mesh, face);
    if (!hosted || hosted.decals.length + hosted.windows.length === 0 || face.surface.kind !== 'trimmed-rail') return sweepBare(mesh, face, distance);
    const rails = face.surface.rails;
    const tol = TOLERANCES.railSurfaceIncidenceRel * railPairScale(rails);
    const lifted = offsetRailPair(rails, distance, tol);
    const lost = (detail: string): TrimmedRailSweepResult => ({ ok: false, reason: 'hosted-lost', detail });
    if (!lifted) return lost(/* internal */ 'the offset surface could not be read');
    const bare = withoutPatches(mesh, [...hosted.decals.map((d) => d.disc), ...hosted.windows.map((w) => w.pane)]);
    const swept = sweepBare(bare, bare.faces.get(face.id)!, distance);
    if (!swept.ok) return swept;
    // The point at `(u, v)` of the offset surface, on the wall of the result
    // it lands on (a sweep may leave the wall in pieces, each ruled or
    // trimmed-rail), read in that wall's `(u, v)`.
    const landing = (u: number, v: number, only?: Face) => {
        const at = railPairPoint(lifted, u, v);
        let best: { face: Face; u: number; v: number; dist: number } | null = null;
        for (const id of swept.wallFaceIds) {
            const w = swept.mesh.faces.get(id);
            const on = w && (!only || w === only) ? railPairOfFace(w)?.rails : null;
            if (!w || !on) continue;
            const q = projectToRailPair(on, at);
            if (!best || q.dist < best.dist) best = { face: w, u: q.u, v: q.v, dist: q.dist };
        }
        return best && best.dist <= 100 * tol ? { ...best, point: railPairPoint(railPairOfFace(best.face)!.rails, best.u, best.v) } : null;
    };
    const discs = new Map<Face, Face>();
    for (const { disc, circle, on } of hosted.decals) {
        const at = landing(circle.center[0], circle.center[1]);
        if (!at) return lost(/* internal */ 'a decal\'s center left the wall');
        try {
            discs.set(disc, imprintDevelopedCircle(swept.mesh, discs.get(on) ?? at.face, [at.u, at.v], circle.radius, { startAngle: circle.startAngle }).disc);
        } catch (err) {
            return lost(/* internal */ `a decal could not be drawn again: ${String((err as { reason?: string }).reason ?? err)}`);
        }
    }
    for (const { corners } of hosted.windows) {
        const uvs = corners.map((c) => projectToRailPair(rails, c.position));
        const mid = landing(uvs.reduce((s, q) => s + q.u, 0) / uvs.length, uvs.reduce((s, q) => s + q.v, 0) / uvs.length);
        const points = mid ? uvs.map((q) => landing(q.u, q.v, mid.face)?.point) : [];
        if (!mid || points.some((p) => !p)) return lost(/* internal */ 'a window\'s corner left the wall');
        const drawn = drawWindow(swept.mesh, mid.face, points as Vector3[]);
        if (typeof drawn === 'string') return lost(/* internal */ `a window could not be drawn again: ${drawn}`);
    }
    return swept;
}

function sweepBare(mesh: HalfEdgeMesh, face: Face, distance: number): TrimmedRailSweepResult {
    // The near skin's offset is arbitrary (it only has to clear the face's
    // facets), and the Booleans are sensitive to near-coincidences it can
    // create with the solid's own edges. A failed attempt is tried again
    // with the skin somewhere else.
    let last: TrimmedRailSweepResult = { ok: false, reason: 'tool-not-built', detail: /* internal */ 'not attempted' };
    for (const nearScale of NEAR_SKIN_TRIES) {
        last = sweepOnce(mesh, face, distance, nearScale);
        if (last.ok) return last;
        // A refusal of the plan itself does not depend on the skin.
        if (last.reason !== 'boolean-failed' && last.reason !== 'wall-gone' && last.reason !== 'tool-not-built') return last;
        // Nor does a curved region that will not close (its new wall lies on its old one's surface wherever the skin is).
        if (last.detail.startsWith(CURVED_CUT)) return last;
    }
    return last;
}

/** Near-skin offsets tried in turn, as multiples of the planned one. */
const NEAR_SKIN_TRIES = [1, 1.7, 0.6, 2.9] as const;

/** How a curved region's failed cut starts its detail. */
const CURVED_CUT = 'the curved region cut again';

function sweepOnce(mesh: HalfEdgeMesh, face: Face, distance: number, nearScale: number): TrimmedRailSweepResult {
    const planned = planTrimmedRailSweep(mesh, face, distance, nearScale);
    if (!planned.ok) return { ok: false, reason: planned.reason, detail: /* internal */ 'no sweep is planned for this face' };
    const plan = planned.plan;
    let tool = buildSweepShell(plan);
    if (!tool) return { ok: false, reason: 'tool-not-built', detail: /* internal */ 'the shell could not be built' };
    const size = 4 * Math.max(reachOf(mesh, plan.frame.origin), reachOf(tool, plan.frame.origin));
    // One-plane regions first (a cap's plane cuts both skins cleanly and
    // leaves the many-plane cuts a simpler shell).
    const regions = [...plan.regions].filter((r) => !r.revolve).sort((p, q) => p.planes.length - q.planes.length);
    // ADR-106 Phase 5 — a curved region (a bore beside a wall pushed out)
    // is not cut from the shell: the shell's hole would lie on the bore's
    // own surface, which the BSP cannot join. The shell fills it, and it
    // is cut again from the result, the exact Boolean first.
    const curved = plan.regions.filter((r) => r.revolve);
    for (const region of regions) {
        const solid = buildRegionSolid(region, size);
        if (!solid) return { ok: false, reason: 'tool-not-built', detail: /* internal */ 'a protected region could not be built' };
        const cut = meshDifference(tool, solid, { refitCurvedFaces: true, exactFirst: true });
        if (!cut.ok) {
            return { ok: false, reason: 'boolean-failed', detail: /* internal */ `shell minus a protected region: ${cut.detail}` };
        }
        tool = cut.mesh;
    }
    const report: TrimmedRailRefitReport = emptyRefitReport();
    const before = computeEulerPoincareCounts(mesh);
    const result = distance > 0
        ? meshUnion(mesh, tool, { refitCurvedFaces: true, refitReport: report, exactFirst: true })
        : meshDifference(mesh, tool, { refitCurvedFaces: true, refitReport: report, exactFirst: true });
    if (!result.ok) return { ok: false, reason: 'boolean-failed', detail: result.detail };
    let swept: HalfEdgeMesh | null = result.mesh;
    let failed = '';
    for (const region of curved) {
        const solid = buildRegionSolid(region, size);
        if (!solid) return { ok: false, reason: 'tool-not-built', detail: /* internal */ 'a protected region could not be built' };
        const cut = meshDifference(swept, solid, { refitCurvedFaces: true, refitReport: report, exactFirst: true });
        if (!cut.ok) { failed = cut.detail; swept = null; break; }
        swept = cut.mesh;
    }
    if (!swept) {
        // Cut again it would not close (a bore that runs out of the wall's
        // outline, through a cap or a notch): the curved region comes out
        // of the shell instead, and the shell joins the solid, both with
        // the exact Boolean (its pieces stay as it splits them).
        let shell = buildSweepShell(plan)!;
        for (const region of [...regions, ...curved]) {
            const cut = meshDifference(shell, buildRegionSolid(region, size)!, { refitCurvedFaces: true, exactFirst: true });
            if (!cut.ok) return { ok: false, reason: 'boolean-failed', detail: /* internal */ `${CURVED_CUT}: ${failed}; from the shell: ${cut.detail}` };
            shell = cut.mesh;
        }
        const joined = distance > 0
            ? meshUnion(mesh, shell, { refitCurvedFaces: true, refitReport: report, exactFirst: true })
            : meshDifference(mesh, shell, { refitCurvedFaces: true, refitReport: report, exactFirst: true });
        if (!joined.ok) return { ok: false, reason: 'boolean-failed', detail: /* internal */ `${CURVED_CUT}: ${failed}; joined exactly: ${joined.detail}` };
        swept = joined.mesh;
    }
    if (validateMesh(swept, '+1', { expectClosed: true }).length > 0
        || (distance > 0 && computeEulerPoincareCounts(swept).C !== before.C)) {
        return { ok: false, reason: 'boolean-failed', detail: /* internal */ 'the result is not one clean solid' };
    }
    // The faces on the pushed surface: curved, every boundary vertex on the skin.
    const skin = plan.skin(distance);
    const band = TOLERANCES.railSurfaceIncidenceRel * plan.scale;
    const wallFaceIds: string[] = [];
    if (skin) {
        for (const f of swept.faces.values()) {
            if (f.surface.kind !== 'trimmed-rail' && f.surface.kind !== 'ruled') continue;
            if (!f.outerLoop) continue;
            let on = true;
            let h = f.outerLoop;
            for (let i = 0; i <= swept.halfEdges.size; i++) {
                const p = new Vector3().subVectors(h.vertex.position, plan.frame.origin);
                const z = p.dot(plan.frame.axis);
                const r = p.addScaledVector(plan.frame.axis, -z).length();
                if (Math.abs(r - radiusAt(skin, z)) > band) { on = false; break; }
                h = h.next!;
                if (h === f.outerLoop) break;
            }
            // A flat `ruled` quad whose corners all sit on the skin is not a
            // wall: the wall's rails are arcs.
            if (on && (f.surface.kind === 'trimmed-rail' || f.surface.railA.curve.type === 'arc')) {
                wallFaceIds.push(f.id);
            }
        }
    }
    if (wallFaceIds.length === 0) {
        return { ok: false, reason: 'wall-gone', detail: /* internal */ 'nothing of the result lies on the offset surface' };
    }
    // Pushed in past a hole through it, a rod comes apart. A piece with nothing of the pushed wall on it is a scrap.
    const walls = new Set(wallFaceIds);
    if (distance < 0 && findDisjointFaceShells(swept).filter((s) => ![...s].some((id) => walls.has(id))).length !== before.C - 1) {
        return { ok: false, reason: 'boolean-failed', detail: /* internal */ 'the result has a loose piece' };
    }
    return { ok: true, mesh: swept, wallFaceIds };
}
