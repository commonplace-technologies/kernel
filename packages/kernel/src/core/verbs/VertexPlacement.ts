/**
 * Where a transform puts the vertices it moves, and what a bend's answer
 * makes on the mesh before they move (ADR-100, ADR-124): the rotation and
 * scale matrices, the target positions of a Rotate, a Scale and a Mirror,
 * the commit that puts the vertices there and carries their curves, and
 * the creases and ruled faces a bend makes. Mesh-only: the app's
 * transform core runs these inside its commands and re-exports them.
 */
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { arcRuleOffers, consistentArcs, reconcileArcs, type ArcRule } from '../commands/CurveReconciler';
import type { BendSplit, BendWeld } from '../half-edge/BendResolve';
import { applyBendEdits } from '../half-edge/BendEdits';
import { applyHeldCurves, type HeldCurve } from '../half-edge/CylinderHold';
import { applyFold, type FoldChord } from '../half-edge/FoldBend';
import { applyRuledChains, type RuledChainPlan } from '../half-edge/RuledChain';
import { carryGeometryWithVertices } from '../half-edge/CarryTransform';
import type { MergeController } from '../controller/MergeController';
import { arrangementMergeKill } from '../arrangement/ArrangementMerge';
import { collectVertexFans } from '../half-edge/RadialRingCore';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { HostedWallOutcome } from '../half-edge/HostedWallCopy';
import { reindexMovedVertices } from '../half-edge/ReindexMovedVertices';
import { divideTurnedNotches } from '../half-edge/TurnedNotch';

/**
 * The rotation by `angle` (radians, right hand) about the line through
 * `origin` along `axis`.
 * @internal
 */
export function rotationAbout(origin: Vector3, axis: Vector3, angle: number): Matrix4 {
    const r = new Matrix4().makeRotationAxis(axis.clone().normalize(), angle);
    return new Matrix4().makeTranslation(origin.x, origin.y, origin.z)
        .multiply(r)
        .multiply(new Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z));
}

/**
 * The scale by `factor` about `origin`: uniform, or along the unit
 * `axis` only.
 * @internal
 */
export function scaleAbout(origin: Vector3, axis: Vector3, factor: number, uniform: boolean): Matrix4 {
    const o = origin;
    const a = axis;
    const k = factor - 1;
    const scale = uniform
        ? new Matrix4().makeScale(factor, factor, factor)
        : new Matrix4().set(
            1 + k * a.x * a.x, k * a.x * a.y, k * a.x * a.z, 0,
            k * a.y * a.x, 1 + k * a.y * a.y, k * a.y * a.z, 0,
            k * a.z * a.x, k * a.z * a.y, 1 + k * a.z * a.z, 0,
            0, 0, 0, 1,
        );
    return new Matrix4().makeTranslation(o.x, o.y, o.z)
        .multiply(scale)
        .multiply(new Matrix4().makeTranslation(-o.x, -o.y, -o.z));
}

/**
 * How {@link displaceVertices} places decals and windows and reports arcs.
 * @internal
 */
export interface DisplaceOptions {
    /** Tell the curve reconciler's handler about arcs it re-fitted. */
    notify?: boolean;
    /**
     * Put the gesture's decals and windows on their wall by the move's
     * translation (decision 2026-10-15); returns what it did.
     */
    placeHosted?: (translation: Matrix4) => HostedWallOutcome | null;
    /** How an arc with one end moved re-fits (ADR-124 Q3; default `angle`). */
    arcRule?: ArcRule;
    /** Told, before the arcs re-fit, which other rules could re-fit them (ADR-124 Q4). */
    readArcOffers?: (offers: { radius: boolean; tangent: boolean } | null) => void;
    /** A held cylinder's re-cut rims (the bend re-solve's), written after the arcs re-fit. */
    heldCurves?: readonly HeldCurve[];
}

/**
 * Translate `vertices` by `localDelta`, or, when the bend re-solve moved
 * them (`solved`), put every re-solved vertex where it says. The curves
 * the moved vertices wholly own go with them, decals and windows slide on
 * their wall, and an arc with one end moved keeps its angle on its new
 * chord (ADR-091). Returns the vertices displaced (a decal rebuilt on its
 * wall replaces its sources).
 * @internal
 */
export function displaceVertices(
    mesh: HalfEdgeMesh,
    vertices: ReadonlySet<string>,
    localDelta: Vector3,
    solved: ReadonlyMap<string, Vector3> | null,
    options: DisplaceOptions = {},
): Set<string> {
    const notify = options.notify ?? false;
    const arcs = consistentArcs(mesh);
    if (solved) {
        // A circle has one vertex, and goes where that vertex goes.
        const circles = new Set<string>();
        for (const he of mesh.halfEdges.values()) {
            if (he.curve.type !== 'line' && he.twin?.vertex === he.vertex && solved.has(he.vertex.id)) {
                circles.add(he.vertex.id);
            }
        }
        for (const [id, p] of solved) {
            const v = mesh.vertices.get(id);
            if (!v) continue;
            const d = p.clone().sub(v.position);
            v.position.copy(p);
            if (circles.has(id)) {
                carryGeometryWithVertices(mesh, new Set([id]), new Matrix4().makeTranslation(d.x, d.y, d.z));
            }
        }
        options.readArcOffers?.(arcRuleOffers(mesh, arcs));
        reconcileArcs(mesh, arcs, { notify, arcRule: options.arcRule });
        applyHeldCurves(mesh, options.heldCurves);
        divideTurnedNotches(mesh, solved.keys());
        return new Set(solved.keys());
    }
    for (const vId of vertices) mesh.vertices.get(vId)?.position.add(localDelta);
    // An edge whose every endpoint moved is moved: its arc center (or
    // control points) goes with it.
    const translation = new Matrix4().makeTranslation(localDelta.x, localDelta.y, localDelta.z);
    carryGeometryWithVertices(mesh, vertices, translation);
    // A decal or window slides along its wall (decision 2026-10-15).
    const placed = options.placeHosted?.(translation) ?? null;
    // An arc with ONE end moved keeps its angle on its new chord (ADR-091),
    // or the rule `Tab` chose (ADR-124 Q3).
    options.readArcOffers?.(arcRuleOffers(mesh, arcs));
    reconcileArcs(mesh, arcs, { notify, arcRule: options.arcRule });
    const displaced = new Set(vertices);
    for (const id of placed?.removedVertices ?? []) displaced.delete(id);
    // A notch a line closed off, swung through the line, is face again.
    divideTurnedNotches(mesh, displaced);
    return displaced;
}

/**
 * The extras of {@link placeVertices}.
 * @internal
 */
export interface PlaceOptions {
    placeHosted?: (matrix: Matrix4) => unknown;
    /** ADR-124 Q1: a held cylinder's rim. */
    heldCurves?: readonly HeldCurve[];
    /** ADR-124 Q3: how an arc with one end moved re-fits (default `angle`). */
    arcRule?: ArcRule;
}

/**
 * Put `vertices` at `positions` and carry their curves by `matrix` (a
 * Rotate's, a Scale's or a Mirror's commit), placing a copy's decals and
 * windows on their wall when `placeHosted` is given; then reconcile (by
 * `arcRule`, ADR-124 Q3), write a held cylinder's rim (`heldCurves`,
 * ADR-124 Q1) and re-index.
 * @internal
 */
export function placeVertices(
    mesh: HalfEdgeMesh,
    vertices: ReadonlySet<string>,
    positions: ReadonlyMap<string, Vector3>,
    matrix: Matrix4,
    options: PlaceOptions = {},
): void {
    const { placeHosted, heldCurves, arcRule } = options;
    const arcs = consistentArcs(mesh);
    for (const [id, p] of positions) {
        const v = mesh.vertices.get(id);
        if (!v) continue;
        v.position.copy(p);
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    }
    carryGeometryWithVertices(mesh, vertices, matrix);
    placeHosted?.(matrix);
    reconcileArcs(mesh, arcs, { arcRule });
    // ADR-124 Q1: a held cylinder's rim, written over what the carry made.
    applyHeldCurves(mesh, heldCurves);
    const moved = new Set([...vertices, ...positions.keys()]);
    divideTurnedNotches(mesh, moved);
    reindexMovedVertices(mesh, moved);
}

/**
 * Where a Rotate by `angle` about `axis` through `pivot` (all in the
 * mesh's frame) takes each of `vertices`.
 * @internal
 */
export function rotationTargets(
    mesh: HalfEdgeMesh,
    vertices: ReadonlySet<string>,
    pivot: Vector3,
    axis: Vector3,
    angle: number,
): Map<string, Vector3> {
    const q = new Quaternion().setFromAxisAngle(axis, angle);
    const out = new Map<string, Vector3>();
    for (const id of vertices) {
        const v = mesh.vertices.get(id);
        if (v) out.set(id, v.position.clone().sub(pivot).applyQuaternion(q).add(pivot));
    }
    return out;
}

/**
 * Where a Scale by `factor` from `origin` (mesh frame) takes each of
 * `vertices`: uniform, or along the unit `axis` only.
 * @internal
 */
export function scaleTargets(
    mesh: HalfEdgeMesh,
    vertices: ReadonlySet<string>,
    origin: Vector3,
    axis: Vector3,
    factor: number,
    uniform: boolean,
): Map<string, Vector3> {
    const out = new Map<string, Vector3>();
    for (const id of vertices) {
        const v = mesh.vertices.get(id);
        if (!v) continue;
        if (uniform) {
            out.set(id, v.position.clone().sub(origin).multiplyScalar(factor).add(origin));
        } else {
            const rel = v.position.clone().sub(origin);
            const along = axis.clone().multiplyScalar(rel.dot(axis));
            const perp = rel.sub(along);
            out.set(id, origin.clone().add(along.multiplyScalar(factor)).add(perp));
        }
    }
    return out;
}

/**
 * Where an affine `matrix` takes each of `vertices` (a Mirror's targets).
 * @internal
 */
export function matrixTargets(mesh: HalfEdgeMesh, vertices: ReadonlySet<string>, matrix: Matrix4): Map<string, Vector3> {
    const out = new Map<string, Vector3>();
    for (const id of vertices) {
        const v = mesh.vertices.get(id);
        if (v) out.set(id, v.position.clone().applyMatrix4(matrix));
    }
    return out;
}

/**
 * What a bend's answer changes on the mesh at the gesture's start, before
 * any vertex moves: a fold's creases (`chords`), the faces of more than
 * four corners a twist makes `ruled-chain` (`chains`), and a re-solve's
 * split corners and welded edges (`splits`, `welds`: ADR-100 Phase 3).
 * @internal
 */
export interface BendTopology {
    chords?: readonly FoldChord[];
    chains?: readonly RuledChainPlan[];
    splits?: readonly BendSplit[];
    welds?: readonly BendWeld[];
    /** `ruled-chain` faces made `planar`: the gesture flattens them. */
    flattened?: readonly string[];
    /** A fold's count of crease choices (`BendResolve` `variants`); read by the HUD, made nothing. */
    foldVariants?: number;
    /**
     * ADR-124 Q1: a held cylinder's rim, written after the vertices move
     * ({@link placeVertices}); not topology, so not made on the start state.
     */
    heldCurves?: readonly HeldCurve[];
    /** ADR-124 Q4: a cylinder could be held (`Tab` offers it, or offers moving it). Read by the HUD. */
    holds?: true;
    /** ADR-124 Q4: flat faces bend, so twist, keep flat and fold are readings to offer. Read by the HUD. */
    bends?: boolean;
}

/** Does the answer change the start state at all?
 * @internal */
export function hasBendTopology(t: BendTopology): boolean {
    return (t.chords?.length ?? 0) > 0 || (t.chains?.length ?? 0) > 0 || (t.flattened?.length ?? 0) > 0
        || (t.splits?.length ?? 0) > 0 || (t.welds?.length ?? 0) > 0;
}

/** Make a bend's creases and ruled faces on `mesh` (at the gesture's start).
 * @internal */
export function applyBendTopology(mesh: HalfEdgeMesh, t: BendTopology): void {
    if (t.chords) applyFold(mesh, t.chords);
    if (t.chains) applyRuledChains(mesh, t.chains);
    if (t.splits || t.welds) applyBendEdits(mesh, t);
    for (const id of t.flattened ?? []) {
        const face = mesh.faces.get(id);
        if (face?.surface.kind === 'ruled-chain') face.surface = { kind: 'planar' };
    }
}

/**
 * After a Move (not a copy): merge the collinear edges at the displaced
 * vertices and the coplanar faces around them, keeping intentional
 * coplanar subdivisions. `label` names the caller in the
 * fan walk's diagnostics.
 * @internal
 */
export function mergeAfterMove(
    mesh: HalfEdgeMesh,
    displaced: Set<string>,
    merge: MergeController,
    label: string,
): void {
    const affectedEdges = new Set<string>();
    for (const vId of displaced) {
        const v = mesh.vertices.get(vId);
        if (v && v.halfEdge) {
            // ADR-110 phase 2: every fan at `v`.
            for (const fan of collectVertexFans(v, mesh.loopWalkBound(), label)) {
                for (const h of fan) affectedEdges.add(h.id);
            }
        }
    }
    merge.mergeCollinearEdges(displaced);
    // User-transform paths preserve INTENTIONAL coplanar
    // subdivisions (e.g. drawn pentagrams where pentagon vertices are
    // degree-4 intersection points). The discriminator: skip kills where
    // both endpoints stay at degree ≥ 3 post-kill.
    merge.mergeCoplanarFaces(affectedEdges, undefined, { preserveIntentionalSubdivisions: true, killEdge: arrangementMergeKill(mesh) });
}

/**
 * ADR-100 Phase 3 (decision 2026-10-17, Q4: "saying so at the
 * cursor") — the footer's sentence for a re-solve that splits a corner or
 * welds an edge, or `null` when it does neither.
 * @internal
 */
export function bendEditNote(t: BendTopology): string | null {
    const split = (t.splits?.length ?? 0) > 0;
    const weld = (t.welds?.length ?? 0) > 0;
    if (split && weld) return 'A new edge keeps a corner flat, and an edge that closes up joins its ends';
    if (split) return t.splits!.length > 1 ? 'New edges keep the corners flat' : 'A new edge keeps the corner flat';
    if (weld) return t.welds!.length > 1 ? 'Edges that close up join their ends' : 'The edge closes up: its ends join';
    return null;
}
