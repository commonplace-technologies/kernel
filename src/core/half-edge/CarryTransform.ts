/**
 * Carry the analytic geometry a set of vertices owns through the
 * transform those vertices took.
 *
 * ## The defect this closes
 *
 * Move, Rotate and Scale displace VERTICES. An arc's `center` / `normal`
 * / `refAxis` / `radius` (and a Bézier's control points, a `trimmed-rail`
 * face's rails, a patch's control net) are positions of their own, and
 * nothing moved them. A cylinder raised from a circle has one vertex on
 * its top rim: rotating or moving the top cap turned that one vertex and
 * left the circle where it was, so the rim vertex sat off its own arc and
 * every reader of the arc disagreed (the fill, the rim, the wall's rail).
 *
 * ## The rule
 *
 * An edge has no position of its own beyond its endpoints and its curve.
 * When EVERY endpoint of an edge takes the transform `M`, the edge takes
 * `M`: its curve is the image of the old curve. The same holds for a face
 * that carries surface data by value, when every vertex on its loops
 * takes `M`. An edge with only one endpoint moved is a direct edit of
 * that curve and is not this module's (ADR-091: it is re-fitted through
 * its ends; see `CurveReconciler`).
 *
 * `(u, v)` trims (`surface-trim`) and `host-patch` faces are intrinsic to
 * their host and carry nothing. The curve two surfaces share (ADR-106)
 * carries both of its rail pairs; its chart is intrinsic and unchanged.
 * A rail object (or a whole rail pair) may be shared by an edge and the
 * face beside it, and is moved once: every holder gets the same image.
 *
 * ## An arc the map stretches becomes an ellipse (ADR-107)
 *
 * The image of a circle is a circle only when `M` is a similarity in the
 * circle's plane. Otherwise it is an ellipse, and since ADR-107 the kernel
 * has an edge that is one: the arc is written as an `ellipse` with
 * `U = L·r·refAxis`, `V = L·r·(normal × refAxis)` and the arc's own angles
 * (D3). An ellipse takes any affine map the same way (`C′ = M·C`,
 * `U′ = L·U`, `V′ = L·V`), and one that comes out round is written back
 * as the arc it is (D5, ruling N1). A map that flattens the curve's plane
 * is refused (`stretched`).
 *
 * ## Rails (ADR-107 slice 2)
 *
 * A ruled face reads its surface off two rail curves, `S = (1 − v)·A + v·B`,
 * and an affine map keeps an affine combination (D4): a wall whose rails
 * are carried is the image of the wall. So an arc that is a RAIL is
 * carried like any other arc, an ellipse when the map stretches it (a
 * cylinder scaled unevenly across its axis is an elliptic cylinder, still
 * two discs and one wall), and so is a `trimmed-rail` face's by-value pair.
 *
 * ## Circles drawn on a wall (ADR-107 Q3, decision 2026-10-15)
 *
 * What lies on a wall by its METRIC (a developed circle: a decal, the rims
 * of an Offset bump) is not the image of anything: the image of a decal
 * under a stretch is not a decal of the image. When the carry changes a
 * wall that hosts such circles, each keeps its center in `(u, v)` and its
 * on-surface radius on the new wall (under a similarity of the whole wall,
 * the image: radius and offsets times its factor). The lazy half
 * (`HostedCircleCarry`) re-places each ring's vertex and re-admits the
 * circle; it is tried on a copy first, and a wall whose circles would no
 * longer fit (or that the lazy half cannot read yet) is left exactly as it
 * was before: its rails are not stretched, and its circles are counted in
 * {@link CarryReport.stretched} with the reason in
 * {@link CarryReport.refusal}. A caller that moves vertices asks first
 * ({@link carryProbe}) and refuses the transform: the gizmo's Scale does.
 * A map that flattens a curve's plane is refused the same way.
 *
 * **Contract.** The caller moves the vertices in `moved` BEFORE calling
 * {@link carryGeometryWithVertices}: re-placing a ring's vertex reads the
 * carried wall, and a vertex moved afterwards would be moved twice.
 */
import { setEdgeCurve } from './RadialRingCore';
import { copyCurveRecord } from './EdgeCurveCopy';
import { Matrix3, Matrix4, Vector3, isVector3 } from '../math/linear';

import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isIntrinsicCircleTrim, type ArcCurve, type EdgeCurve, type EllipseCurve, type PatchIntersectionCurve, type PatchIntersectionSurface } from './EdgeCurve';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { hasRails } from './FaceSurface';
import { transformRecognized } from './RecognizedSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import type { RailCurveValue, RailPairValue } from '../math/RailPairSurface';
import { forgetSurfaceIntersection } from './SurfaceIntersectionCore';
import { gridControlPoints } from './TrimmedPatchCore';
import { scaleTolerances } from './EntityTolerance';
import { editLane } from './EditLane';
import type { Writable } from '../math/Writable';

// The one-conic image lives in `ConicCarry.ts` (the reconciler's eager half).

/**
 * What {@link carryGeometryWithVertices} did.
 * @internal
 */
export interface CarryReport {
    /** Edge curves that took the transform. */
    curves: number;
    /** Face surfaces (control nets, by-value rails) that took the transform. */
    surfaces: number;
    /**
     * What the transform could not carry, left as it was: any conic the map
     * flattens, and each circle drawn on a wall that would not fit on the
     * changed wall (ADR-107 Q3), with that wall's stretched rails.
     */
    stretched: number;
    /** Why a circle drawn on a wall could not be carried (the first such wall), else absent. */
    refusal?: string;
}

/** Is `matrix` a similarity in this conic's plane (its image the same shape)? */
function keepsShape(c: ArcCurve | EllipseCurve, matrix: Matrix4): boolean {
    if (c.type === 'arc') return editLane().carryArc(editLane().cloneArc(c), matrix);
    // An orthonormal basis of the ellipse's plane must go to an orthogonal
    // pair of equal lengths, as `carryArc` asks of an arc's.
    const n = new Vector3().crossVectors(c.axisU, c.axisV);
    const e1 = c.axisU.clone().normalize();
    const e2 = n.cross(e1).normalize();
    const linear = new Matrix3().setFromMatrix4(matrix);
    const a = e1.applyMatrix3(linear);
    const b = e2.applyMatrix3(linear);
    const la = a.length(), lb = b.length();
    const scale = Math.max(la, lb);
    return scale > 0 && Math.abs(la - lb) <= TOLERANCES.carrySimilarityRel * scale
        && Math.abs(a.dot(b)) <= TOLERANCES.carrySimilarityRel * la * lb;
}

/**
 * Ids of the faces that host a developed circle (a `developed-arc` or
 * `geodesic-circle` trim names them as its host): a decal, a bump's rims.
 */
function facesHostingDevelopedCircles(mesh: HalfEdgeMesh): Set<string> {
    const out = new Set<string>();
    for (const he of mesh.halfEdges.values()) {
        if (isIntrinsicCircleTrim(he.curve)) out.add(he.curve.hostFaceId);
    }
    return out;
}

/**
 * The rail curves the map may not stretch: the conic rails of each face in
 * `walls` (walls whose circles cannot be carried), when the map would make
 * one of them an ellipse. All of that face's moved conic rails are held
 * (half a wall stretched is a surface nobody drew). Keyed by curve object
 * (twins share one).
 */
function heldRails(mesh: HalfEdgeMesh, walls: ReadonlySet<string>, moved: ReadonlySet<string>, matrix: Matrix4): Set<EdgeCurve> {
    const out = new Set<EdgeCurve>();
    for (const id of walls) {
        const face = mesh.faces.get(id);
        const s = face?.surface;
        if (!s || !hasRails(s)) continue;
        const rails = [s.railA, s.railB].filter((r) => (r.curve.type === 'arc' || r.curve.type === 'ellipse')
            && moved.has(r.vertex.id) && !!r.twin && moved.has(r.twin.vertex.id));
        if (rails.every((r) => keepsShape(r.curve as ArcCurve | EllipseCurve, matrix))) continue;
        for (const r of rails) out.add(r.curve);
    }
    return out;
}

function controlsOf(x: unknown): Vector3[] | undefined {
    if (x && typeof x === 'object' && 'controls' in x) {
        const c = (x as { controls: unknown }).controls;
        if (Array.isArray(c)) return c as Vector3[];
    }
    return undefined;
}

/**
 * Give every edge curve and by-value face surface that the vertices in
 * `moved` wholly own the transform `matrix`, in place. The vertices
 * themselves are the caller's to move (before or after; this reads only
 * which vertices they are).
 *
 * @param moved - Ids of the vertices that take `matrix`.
 * @param matrix - The transform, in the mesh's own coordinates.
 * @internal
 */
export function carryGeometryWithVertices(
    mesh: HalfEdgeMesh,
    moved: ReadonlySet<string>,
    matrix: Matrix4,
    options: CarryOptions = {},
): CarryReport {
    return carry(mesh, moved, matrix, false, options.edges);
}

/**
 * Narrowing a carry.
 * @internal
 */
export interface CarryOptions {
    /**
     * Only these edges (either half's id) take the map, and no face
     * surface does: when the vertices that move are shared with edges that
     * do not (a folded panel's curved side, its corners shared with the
     * panel across the crease).
     */
    readonly edges?: ReadonlySet<string>;
}

/**
 * How many curves {@link carryGeometryWithVertices} would have to leave
 * behind (see {@link CarryReport.stretched}). Changes nothing. Zero means
 * the transform carries every curve the vertices in `moved` wholly own,
 * and every circle drawn on a wall it changes.
 *
 * @internal
 */
export function carryWouldStretch(
    mesh: HalfEdgeMesh,
    moved: ReadonlySet<string>,
    matrix: Matrix4,
): number {
    return carry(mesh, moved, matrix, true).stretched;
}

/**
 * {@link carryWouldStretch} with the whole report, so a caller can say why
 * ({@link CarryReport.refusal}). Changes nothing.
 * @internal
 */
export function carryProbe(
    mesh: HalfEdgeMesh,
    moved: ReadonlySet<string>,
    matrix: Matrix4,
): CarryReport {
    return carry(mesh, moved, matrix, true);
}

/**
 * The carry, with the circles drawn on the walls it changes (ADR-107 Q3).
 * The orchestration (which walls change, the copy it is tried on first)
 * is the lazy half's (`HostedCircleCarry.carryWithHostedCircles`); until
 * it loads, a wall with circles keeps its rails under a stretch, as before
 * Q3, and the stretch is counted.
 */
function carry(
    mesh: HalfEdgeMesh,
    moved: ReadonlySet<string>,
    matrix: Matrix4,
    probe: boolean,
    edges?: ReadonlySet<string>,
): CarryReport {
    if (moved.size === 0) return { curves: 0, surfaces: 0, stretched: 0 };
    if (edges) return carryCurves(mesh, moved, matrix, probe, new Set(), new Set(), edges);
    const hosting = facesHostingDevelopedCircles(mesh);
    if (hosting.size === 0) return carryCurves(mesh, moved, matrix, probe, hosting, hosting);
    const impl = developedArcImplOrNull();
    if (!impl) return carryCurves(mesh, moved, matrix, probe, hosting, hosting);
    return impl.hostedCircles.carry(mesh, moved, matrix, probe, carryCurves);
}

/**
 * {@link carryCurves}'s signature, for the lazy half.
 * @internal
 */
export type CarryCurves = typeof carryCurves;

/**
 * The curves and by-value surfaces alone. `probe`: count what would happen
 * and change nothing. `holdWalls`: walls whose circles cannot be carried,
 * whose rails a stretch leaves as they were; `holdPairs`: `trimmed-rail`
 * faces among them, whose by-value rails a stretch leaves.
 */
function carryCurves(
    mesh: HalfEdgeMesh,
    moved: ReadonlySet<string>,
    matrix: Matrix4,
    probe: boolean,
    holdWalls: ReadonlySet<string>,
    holdPairs: ReadonlySet<string>,
    only?: ReadonlySet<string>,
): CarryReport {
    const report: CarryReport = { curves: 0, surfaces: 0, stretched: 0 };
    if (moved.size === 0) return report;

    // A half-edge and its twin share one curve object; move each once.
    const seen = new Set<unknown>();
    // By-value rails already carried, to their images (an image maps to
    // itself): a rail shared by several holders is moved once.
    const carriedRails = new Map<RailCurveValue, RailCurveValue>();
    const held = holdWalls.size > 0 ? heldRails(mesh, holdWalls, moved, matrix) : new Set<EdgeCurve>();
    const carryPoints = (pts: readonly Vector3[] | undefined): boolean => {
        if (!pts || seen.has(pts)) return false;
        seen.add(pts);
        if (!probe) for (const p of pts) p.applyMatrix4(matrix);
        return true;
    };
    /** Put `next` on `he` and its twin (they share one curve object). */
    const replace = (he: HalfEdge, next: EdgeCurve): void => {
        // The twin is visited too: it must find the image already done.
        seen.add(next);
        setEdgeCurve(he, next);
    };
    const carryCurve = (he: HalfEdge): void => {
        const curve = he.curve;
        if (!curve || curve.type === 'line' || curve.type === 'surface-trim') return;
        if (seen.has(curve)) return;
        seen.add(curve);
        if (held.has(curve)) {
            report.stretched++;
            return;
        }
        // A curve record is never written in place (`EdgeCurveCopy.ts`):
        // a carry moves a copy and puts it on the edge.
        if (curve.type === 'arc') {
            // A similarity in the arc's plane keeps it an arc, bit for bit
            // as before.
            const copy = editLane().cloneArc(curve);
            if (editLane().carryArc(copy, matrix)) {
                if (!probe) replace(he, copy);
                report.curves++;
                return;
            }
            // Stretched: an ellipse (ADR-107), a rail as much as a wire
            // (slice 2), unless the map flattens it.
            const image = editLane().conicImage(curve, matrix);
            if (!image) {
                report.stretched++;
                return;
            }
            if (!probe) replace(he, image);
            report.curves++;
        } else if (curve.type === 'ellipse') {
            const image = editLane().conicImage(curve, matrix);
            if (!image) {
                report.stretched++;
                return;
            }
            if (!probe) replace(he, image);
            report.curves++;
        } else if (curve.type === 'surface-intersection') {
            // ADR-106 — both surfaces take the map or neither does.
            const copy = probe ? curve : copyCurveRecord(curve);
            if (carryRailPairs(copy.surfaces, matrix, probe, false, carriedRails)) {
                if (!probe) {
                    forgetSurfaceIntersection(curve);
                    replace(he, copy);
                }
                report.curves++;
            } else {
                report.stretched++;
            }
        } else if (curve.type === 'trim-rim') {
            // A row edge: its host takes the map, as a row
            // rail's does (a similarity only; `RailValueTransform`).
            const image = carriedRails.get(curve) ?? editLane().trimRimImageOrNull(curve, matrix, (r: RailCurveValue) => hostRailImage(r, matrix));
            if (!image || image.type !== 'trim-rim') {
                report.stretched++;
                return;
            }
            if (!probe) {
                carriedRails.set(curve, image);
                replace(he, image);
            }
            report.curves++;
        } else if (curve.type === 'patch-intersection') {
            // ADR-108 K4 — both surfaces and the chart's points take the
            // map, or none does. A grid surface maps by its controls.
            const copy = probe ? curve : copyCurveRecord(curve);
            const rails = copy.surfaces.flatMap((s) => ('rails' in s ? [s.rails] : []));
            if (rails.length === 0 || carryRailPairs(rails, matrix, probe, false, carriedRails)) {
                for (const s of copy.surfaces) if ('grid' in s) carryPoints(gridControlPoints(s.grid, !probe));
                carryPoints(copy.points);
                if (!probe) replace(he, copy);
                report.curves++;
            } else {
                report.stretched++;
            }
        } else {
            const copy = probe ? curve : copyCurveRecord(curve);
            if (carryPoints(controlsOf(copy))) {
                if (!probe) replace(he, copy);
                report.curves++;
            }
        }
    };

    // One pass over the half-edges: the gizmo restores the whole mesh from
    // a snapshot before every preview frame, so this is not the cost.
    // Collected first: a carry can replace a half-edge's curve object.
    const owned: HalfEdge[] = [];
    for (const he of mesh.halfEdges.values()) {
        if (he.curve.type === 'line' || !he.twin) continue;
        if (!moved.has(he.vertex.id) || !moved.has(he.twin.vertex.id)) continue;
        if (only && !only.has(he.id) && !only.has(he.twin.id)) continue;
        owned.push(he);
    }
    // A `trimmed-rail` face's `patch-intersection` rail can hold the very
    // control points of an edge's copy of the same curve, which the edge
    // moves in place: its image is taken first, from the points as they
    // were (#354: a ball-and-cone sector's cone rails were moved twice).
    for (const face of mesh.faces.values()) {
        const s = face.surface;
        if (s.kind !== 'trimmed-rail' || holdPairs.has(face.id) || !mesh.getFaceHalfEdges(face, 'all').every((he) => moved.has(he.vertex.id))) continue;
        for (const rail of [s.rails.railA, s.rails.railB]) {
            const image = rail.type === 'patch-intersection' && !carriedRails.has(rail) ? patchIntersectionImage(rail, matrix) : null;
            if (image) { carriedRails.set(rail, image); carriedRails.set(image, image); }
        }
    }
    for (const he of owned) carryCurve(he);
    if (only) return report;
    // ADR-126 D7: an imported tolerance scales with the entities it is on.
    if (!probe) scaleTolerances(mesh, matrix, moved);

    for (const face of mesh.faces.values()) {
        // ADR-134 D5: a cached cylinder or cone goes with its face under a similarity; any other map, or half the face, clears it.
        if (!probe && face.recognized && mesh.getFaceHalfEdges(face, 'all').some((he) => moved.has(he.vertex.id))) {
            const whole = mesh.getFaceHalfEdges(face, 'all').every((he) => moved.has(he.vertex.id));
            face.recognized = (whole ? transformRecognized(face.recognized, matrix) : null) ?? undefined;
        }
        const s = face.surface as unknown as Record<string, unknown> | undefined;
        if (!s) continue;
        const kind = s.kind;
        if (
            kind !== 'rational-bezier-bicubic-patch'
            && kind !== 'nurbs-surface-bicubic'
            && kind !== 'tangent-developable'
            && kind !== 'trimmed-rail'
            && kind !== 'trimmed-patch'
        ) continue;
        if (!mesh.getFaceHalfEdges(face, 'all').every((he) => moved.has(he.vertex.id))) continue;
        if (kind !== 'trimmed-rail') {
            // A grid surface (the face's own, or a `trimmed-patch` face's
            // by-value copy, ADR-108 K4) maps by its control points.
            // On a copy, assigned after (a surface is never written in place).
            const next = probe ? s : copyCurveRecord(s);
            if (carryPoints(gridControlPoints(kind === 'trimmed-patch' ? next.patch as object : next, !probe))) report.surfaces++;
            if (!probe) face.surface = next as unknown as typeof face.surface;
        } else {
            // ADR-026 §G — the rail pair is carried by value. Both rails
            // take the map or neither does: half a carried pair is a
            // surface nobody drew.
            // A new pair object (the face's may be held by a curve record too).
            const was = s.rails as RailPairValue;
            const rails: RailPairValue = { railA: was.railA, railB: was.railB };
            if (carryRailPairs([rails], matrix, probe, holdPairs.has(face.id), carriedRails)) {
                if (!probe) face.surface = { ...(face.surface as object), rails } as typeof face.surface;
                report.surfaces++;
            } else {
                report.stretched++;
            }
        }
    }
    return report;
}

/**
 * A trim rim's host rail under a similarity `matrix`: its own copy, the
 * same kind (an arc keeps its shape under a similarity). `null` when it
 * cannot be carried.
 */
function hostRailImage(r: RailCurveValue, matrix: Matrix4): RailCurveValue | null {
    if (r.type === 'arc') {
        const arc = editLane().cloneArc(r);
        return editLane().carryArc(arc, matrix) ? arc : null;
    }
    if (r.type === 'ellipse') return editLane().conicImage(r, matrix);
    if (r.type === 'segment') return { type: 'segment', a: r.a.clone().applyMatrix4(matrix), b: r.b.clone().applyMatrix4(matrix) };
    if (r.type === 'trim-rim') return editLane().trimRimImageOrNull(r, matrix, (q) => hostRailImage(q, matrix));
    if (r.type === 'patch-intersection') return patchIntersectionImage(r, matrix);
    return bezierImage(r, matrix);
}

/**
 * A `patch-intersection` rail's image (the wall a freeform face's shift
 * sweeps from one): its own copy, each surface and the chart's points
 * moved; `null` when a rail-pair surface of it cannot be carried.
 */
function patchIntersectionImage(r: PatchIntersectionCurve, matrix: Matrix4): PatchIntersectionCurve | null {
    const surfaces: PatchIntersectionSurface[] = [];
    for (const s of r.surfaces) {
        if ('grid' in s) {
            const grid = copyValue(s.grid);
            for (const p of gridControlPoints(grid, true)) p.applyMatrix4(matrix);
            surfaces.push({ grid });
        } else {
            const railA = hostRailImage(s.rails.railA, matrix), railB = hostRailImage(s.rails.railB, matrix);
            if (!railA || !railB) return null;
            surfaces.push({ rails: { railA, railB } });
        }
    }
    return {
        type: 'patch-intersection',
        surfaces: [surfaces[0], surfaces[1]],
        nodes: r.nodes.map((n) => [n[0], n[1], n[2], n[3]]),
        points: r.points.map((p) => p.clone().applyMatrix4(matrix)),
    };
}

/** Plain data and `Vector3`s copied all the way down; a grid's patch cache is left to be rebuilt. */
function copyValue<T>(x: T): T {
    if (isVector3(x)) return x.clone() as T;
    if (Array.isArray(x)) return x.map(copyValue) as T;
    if (x && typeof x === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(x)) if (k !== 'cachedPatches') out[k] = copyValue(v);
        return out as T;
    }
    return x;
}

/** A Bézier-kind rail's image: its own copy, controls moved, weights kept
 * (a rational Bézier is affine-invariant). */
function bezierImage<T extends { controls: readonly Vector3[] }>(r: T, matrix: Matrix4): T {
    const out = { ...r, controls: r.controls.map((p) => p.clone().applyMatrix4(matrix)) };
    if ('weights' in r) (out as { weights?: unknown }).weights = [...(r as unknown as { weights: number[] }).weights];
    return out;
}

/**
 * Carry by-value rail pairs (ADR-026 §G; the two surfaces of an ADR-106
 * curve) in place. Every rail takes the map or none does: half a carried
 * pair is a surface nobody drew. A conic rail the map stretches becomes an
 * ellipse (ADR-107 slice 2), the same angles, so the pair still pairs
 * point for point; refused when the map flattens one, or stretches the
 * rails of a face that hosts a developed circle (`hostsDevelopedCircle`).
 * A rail in `carried` was moved with another holder: it takes the image
 * already made (an image maps to itself), so it is never moved twice.
 */
function carryRailPairs(
    pairs: readonly Writable<RailPairValue>[],
    matrix: Matrix4,
    probe: boolean,
    hostsDevelopedCircle: boolean,
    carried: Map<RailCurveValue, RailCurveValue>,
): boolean {
    // Every image on copies first, so a refusal leaves every rail alone.
    const images: RailCurveValue[] = [];
    for (const rail of pairs.flatMap((p) => [p.railA, p.railB])) {
        const done = carried.get(rail);
        if (done) {
            images.push(done);
        } else if (rail.type === 'arc') {
            const arc = editLane().cloneArc(rail);
            if (editLane().carryArc(arc, matrix)) { images.push(arc); continue; }
            if (hostsDevelopedCircle) return false;
            const image = editLane().conicImage(rail, matrix);
            if (!image) return false;
            images.push(image);
        } else if (rail.type === 'ellipse') {
            if (hostsDevelopedCircle && !keepsShape(rail, matrix)) return false;
            const image = editLane().conicImage(rail, matrix);
            if (!image) return false;
            images.push(image);
        } else if (rail.type === 'segment') {
            images.push({ type: 'segment', a: rail.a.clone().applyMatrix4(matrix), b: rail.b.clone().applyMatrix4(matrix) });
        } else if (rail.type === 'patch-intersection') {
            const image = patchIntersectionImage(rail, matrix);
            if (!image) return false;
            images.push(image);
        } else if (rail.type === 'trim-rim') {
            // ADR-108 K4 — a curve on another surface carried by value (an
            // Offset bump's side): only a similarity keeps it the offset
            // of its host's image (`RailValueTransform`).
            const image = editLane().trimRimImageOrNull(rail, matrix, (r) => hostRailImage(r, matrix));
            if (!image) return false;
            images.push(image);
        } else {
            images.push(bezierImage(rail, matrix));
        }
    }
    if (probe) return true;
    // An arc rail that stays an arc is carried as `carryArc` carries it (it
    // keeps its bits under a rigid motion), on a copy: a rail may be held
    // by a curve record too, which is never written in place
    // (`EdgeCurveCopy.ts`).
    const write = (rail: RailCurveValue, image: RailCurveValue): RailCurveValue => {
        const done = carried.get(rail);
        if (done) return done;
        let out = image;
        if (rail.type === 'arc' && image.type === 'arc') {
            const copy = editLane().cloneArc(rail);
            editLane().carryArc(copy, matrix);
            out = copy;
        }
        carried.set(rail, out);
        carried.set(out, out);
        return out;
    };
    pairs.forEach((rails, i) => {
        rails.railA = write(rails.railA, images[2 * i]);
        rails.railB = write(rails.railB, images[2 * i + 1]);
    });
    return true;
}
