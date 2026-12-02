/**
 * ADR-026 Phase 4c, slice 4c-8 — the Offset THROUGH-CUT of a
 * developed-circle disc ("heal then carve", ADR §4c.8).
 *
 * Pushing a circle drawn on a curved wall on through the wall drills a
 * round hole. The tunnel is straight along `a = −N(c)`, the host's inward
 * normal at the disc center (decision: what a drill makes):
 *
 *  1. **Ring.** `Pᵢ = S(uvᵢ)`, the base ring (offset 0) sampled at the
 *     composer's chord budget (the host's render deviation: the carve runs
 *     through `halfEdgeToMeshGL`, which tessellates the wall at that
 *     budget).
 *  2. **Graph condition.** `N(Pᵢ)·N(c) ≥ cos 80°` for every `i`, so the
 *     wall is a graph over the plane ⟂ `a` across the disc and the
 *     projected ring is a simple polygon. Otherwise the cut is refused with
 *     `decal-too-wide-for-straight-cut` (on a cylinder: a developed
 *     half-width over ≈ 1.4 R).
 *  3. **Heal.** The disc — and, for a recessed disc, its whole bump stack
 *     (walls, intermediate rims, cap) — is removed and the host's hole is
 *     filled: the exact inverse of the imprint (`ΔV = ΔE = ΔF = ΔH = −1`
 *     for a flat disc, `Δχ = 0`). The operand the Boolean sees is then an
 *     UNHOLED wall, which sidesteps the open `u`-overlap residual.
 *     A recess lies inside the drilled prism (its rulings lean toward the
 *     axis), so healing it first loses nothing.
 *  4. **Cutter.** Corners `Qᵢ` = the `Pᵢ` projected along `a` onto a plane
 *     ⟂ `a` just outside the wall; `addPolygonPrismShell` sweeps them along
 *     `a`. The prism's lateral edges pass through the `Pᵢ` exactly.
 *  5. **Depth.** The prism is swept THROUGH THE WALL IT ENTERS and no
 *     further: every lateral line (and the center line) is cast against
 *     the healed mesh's composer soup — the very triangles the Boolean
 *     will see — and the bottom is placed past the farthest exit, short of
 *     the nearest re-entry. On a solid cylinder that is the far side; on a
 *     tube it is the bore. The drag distance only decides THAT the push is
 *     a through-cut (it reached the far wall, or the focal distance, past
 *     which no recess exists); it does not decide how deep the drill goes.
 *  6. **Carve** through the injected `carve` (the eager
 *     `carveSubRegionThroughHost`, which owns the composer — this chunk
 *     never imports the polyhedral composer, whose module-eval warms the WASM
 *     bridge), then validate. Any failure restores the pre-op document.
 *
 * The cutter's walls are smooth (`DiscCutterOutline`: the projected ring
 * as cubic segments within 1e-6 of the radius), so through the kernel's
 * Boolean the tunnel comes back as a curved wall, re-fitted (since
 * 2026-11-28; before, the cutter was the ring's polygon and the tunnel
 * its flat facets). On the manifold composer (live display only) the
 * tunnel is faceted and the Phase 6.1 re-tag bails: it certifies only
 * rectangular mouths.
 *
 * A geodesic disc (a circle on a wall that does not unroll, ADR-108 D7)
 * is drilled the same way: its ring is the geodesic circle's samples, its
 * center and normal the wall's own (`HostSurfaceView`).
 *
 * @see ADR-026 §4c.8
 * @internal
 */
import { Vector3 } from 'three';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurveJSON, IntrinsicCircleTrim } from './EdgeCurve';
import { smoothClosedOutline } from './DiscCutterOutline';
import { bindSurfaceTrimHost, isIntrinsicCircleTrim } from './EdgeCurve';
import {
    DevelopedTrimRejection,
    developedArcImplOrNull,
    type DevelopedArcImpl,
} from './DevelopedArcCore';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { TOLERANCES } from '../math/KernelTolerances';
import { developedDiscOf, type DevelopedDisc } from './DevelopedDisc';
import { GRAPH_CONDITION_COS, drillBottom, graphConditionTurnDegrees, soupCrossings } from './StraightDrill';
import { deviationOfSurface, renderDeviationFor, surfaceTrimSize } from './RenderDeviation';

function impl(): DevelopedArcImpl {
    const i = developedArcImplOrNull();
    if (!i) throw new Error('DevelopedDiscThroughCut: the developed-arc evaluator is not registered');
    return i;
}


// ─── The ring and its frame ─────────────────────────────────────

/**
 * The drill frame of a disc: the base ring on the host, its `(u, v)`
 * pre-images, the host's unit front normal at the center and the
 * center point on the host.
 * @internal
 */
export interface DiscDrillFrame {
    disc: DevelopedDisc;
    /** The ring's offset-0 trim (the rim the host's hole carries): a
     * developed arc, or a geodesic circle on a wall that does not unroll
     * (ADR-108 D7). */
    baseTrim: IntrinsicCircleTrim;
    /** `Pᵢ`, open (no repeated closing point), in ring order. */
    ring: Vector3[];
    /** `uvᵢ` of `ring[i]`. */
    uvs: Array<[number, number]>;
    /** Unit front normal at the center, `N(c)`; the drill runs along `−front`. */
    front: Vector3;
    /** `S(c)`. */
    center: Vector3;
}

function surfaceAt(disc: DevelopedDisc, u: number, v: number): Vector3 | null {
    return impl().hostSurface(disc.host)?.surfaceAt(u, v) ?? null;
}

function normalAtUV(disc: DevelopedDisc, u: number, v: number): Vector3 | null {
    const n = impl().hostSurface(disc.host)?.frontNormal(u, v);
    return n && n.lengthSq() > 0 ? n : null;
}

/** The same ring (of the same kind), on the host (offset 0). */
function baseTrimOf(disc: DevelopedDisc): IntrinsicCircleTrim {
    const t = disc.trim;
    const base = {
        type: 'surface-trim',
        hostFaceId: t.hostFaceId,
        uvCurve: { ...t.uvCurve, center: [t.uvCurve.center[0], t.uvCurve.center[1]] },
    } as IntrinsicCircleTrim;
    bindSurfaceTrimHost(base, disc.host);
    return base;
}

/**
 * The {@link DiscDrillFrame} of `face`, or `null` when it is not a
 * developed disc on a host that develops.
 * @internal
 */
export function discDrillFrame(mesh: HalfEdgeMesh, face: Face): DiscDrillFrame | null {
    const disc = developedDiscOf(face, mesh);
    if (!disc) return null;
    const baseTrim = baseTrimOf(disc);
    const [cu, cv] = baseTrim.uvCurve.center;
    const front = normalAtUV(disc, cu, cv);
    const centre = surfaceAt(disc, cu, cv);
    if (!front || !centre) return null;
    const i = impl();
    const ringDeviation = renderDeviationFor(surfaceTrimSize(baseTrim));
    const ring = i.developedArcPolyline(baseTrim, disc.host, ringDeviation);
    const uvs = i.developedArcUVSamples(baseTrim, disc.host, ringDeviation);
    if (ring.length !== uvs.length || ring.length < 4) return null;
    // The polyline closes on its first point; the prism wants it open.
    if (ring[0].distanceTo(ring[ring.length - 1]) <= TOLERANCES.zeroVectorLength * Math.max(1, ring[0].length())) {
        ring.pop();
        uvs.pop();
    }
    return { disc, baseTrim, ring, uvs, front, center: centre };
}

/**
 * The graph condition (ADR §4c.8): `N(Pᵢ)·N(c) ≥ cos 80°` at every ring
 * sample. Returns the refusal, or `null` when the ring passes. The worst
 * dot is reported for the message.
 * @internal
 */
export function discGraphConditionRefusal(frame: DiscDrillFrame): DevelopedTrimRejection | null {
    let worst = 1;
    for (const [u, v] of frame.uvs) {
        const n = normalAtUV(frame.disc, u, v);
        if (!n) continue;
        worst = Math.min(worst, n.dot(frame.front));
    }
    if (worst >= GRAPH_CONDITION_COS) return null;
    const deg = graphConditionTurnDegrees(worst);
    return new DevelopedTrimRejection(
        'decal-too-wide-for-straight-cut',
        `That circle wraps too far round the wall to drill straight through (the wall turns ${deg.toFixed(0)}° across it; ` +
        'at most 80°). Draw a smaller circle.',
    );
}

// ─── Heal ───────────────────────────────────────────────────────

/**
 * The faces of `disc`'s bump stack — the disc itself, and when it is the
 * cap of a bump, every wall and cap between it and the host — found by
 * crossing rims until the host is reached.
 */
function stackFaces(disc: DevelopedDisc): Face[] {
    const seen = new Set<Face>([disc.face]);
    const queue: Face[] = [disc.face];
    while (queue.length > 0) {
        const f = queue.pop()!;
        let h: HalfEdge | null = f.outerLoop;
        for (let i = 0; h && i < 8; i++) {
            const t = h.twin?.face;
            if (t && t !== disc.meshHost && !seen.has(t)) {
                seen.add(t);
                queue.push(t);
            }
            h = h.next;
            if (h === f.outerLoop) break;
        }
    }
    return [...seen];
}

/**
 * Heal a developed-circle disc: remove it (and, for the cap of a bump,
 * its whole stack) and fill the host's hole. For a flat disc this is the
 * exact inverse of `imprintDevelopedCircle` (`ΔV = ΔE = ΔF = ΔH = −1`,
 * `Δχ = 0`): the document returns to its pre-imprint state.
 *
 * @throws {DevelopedTrimRejection} `through-cut-unsupported` when the
 *   stack is not the shape the bump builds (the mesh is untouched).
 * @internal
 */
export function healDevelopedDisc(mesh: HalfEdgeMesh, face: Face): void {
    const disc = developedDiscOf(face, mesh);
    if (!disc) {
        throw new DevelopedTrimRejection('through-cut-unsupported', 'That face is not a circle drawn on a curved wall.');
    }
    const faces = stackFaces(disc);
    const halfEdges = new Set<HalfEdge>();
    for (const f of faces) {
        let h: HalfEdge | null = f.outerLoop;
        for (let i = 0; h && i < 8; i++) {
            halfEdges.add(h);
            if (h.twin) halfEdges.add(h.twin);
            h = h.next;
            if (h === f.outerLoop) break;
        }
        if (f.innerLoops.length > 0) {
            throw new DevelopedTrimRejection('through-cut-unsupported', 'A circle carrying another circle cannot be drilled yet.');
        }
    }
    // Exactly one of the collected half-edges bounds the host: its hole.
    const hole = [...halfEdges].filter((h) => h.face === disc.meshHost);
    const holeIndex = hole.length === 1 ? disc.meshHost.innerLoops.indexOf(hole[0]) : -1;
    if (holeIndex < 0 || !isIntrinsicCircleTrim(hole[0].curve) || hole[0].next !== hole[0]) {
        throw new DevelopedTrimRejection('through-cut-unsupported', 'That circle is not a simple hole in its wall.');
    }
    for (const h of halfEdges) {
        if (h.face && h.face !== disc.meshHost && !faces.includes(h.face)) {
            throw new DevelopedTrimRejection('through-cut-unsupported', 'That circle is joined to other geometry.');
        }
    }
    const vertices = new Set<Vertex>();
    for (const h of halfEdges) vertices.add(h.vertex);

    mesh.fillHole(disc.meshHost, holeIndex);
    for (const f of faces) {
        mesh.faces.delete(f.id);
        mesh.spatialIndex.remove(f.id);
    }
    for (const h of halfEdges) {
        mesh.halfEdges.delete(h.id);
        mesh.spatialIndex.remove(h.id);
    }
    for (const v of vertices) {
        mesh.vertices.delete(v.id);
        mesh.spatialIndex.remove(v.id);
    }
}

// ─── Depth: through the wall it enters ──────────────────────────

/**
 * Where the drill enters, leaves, and would next meet material, along each
 * lateral line: the prism's bottom goes past every exit and short of every
 * re-entry.
 * @internal
 */
export interface DrillDepth {
    /** Depth (from the corner plane, along `a`) of the prism's bottom. */
    depth: number;
    /** The farthest exit over the lines. */
    exitMax: number;
    /** The nearest re-entry over the lines (`Infinity` when none). */
    reentryMin: number;
}

/**
 * Measure {@link DrillDepth} on the (healed) `mesh` for lines through
 * `starts` along `a`. `expectedEntry[i]` is where line `i` should meet
 * the wall (its ring sample); a line that meets something else first, or
 * does not come out, refuses.
 *
 * @throws {DevelopedTrimRejection} `through-cut-unsupported`.
 * @internal
 */
export function measureDrillDepth(
    mesh: HalfEdgeMesh,
    starts: readonly Vector3[],
    expectedEntry: readonly number[],
    a: Vector3,
    scale: number,
    margin: number,
    wallDeviation: number = renderDeviationFor(scale),
): DrillDepth {
    const soup = halfEdgeToMeshGL(mesh, 0);
    // Composer positions are float32: crossings closer than this are one.
    const merge = TOLERANCES.rayParity * scale;
    // A ring sample is on the analytic wall; the soup's wall is a chord of
    // it, up to the wall's render deviation off, seen along a direction up
    // to 80° from the normal (the graph condition): 1/cos 80° ≈ 5.8.
    const entrySlack = 8 * wallDeviation + TOLERANCES.booleanTessellationChord * scale;
    let exitMax = -Infinity;
    let reentryMin = Infinity;
    for (let i = 0; i < starts.length; i++) {
        const ts = soupCrossings(soup.vertProperties, soup.triVerts, starts[i], a, merge);
        if (ts.length < 2 || Math.abs(ts[0] - expectedEntry[i]) > entrySlack) {
            throw new DevelopedTrimRejection(
                'through-cut-unsupported',
                ts.length < 2
                    ? 'That push does not come out the other side of the wall.'
                    : 'Something is in the way of drilling that circle straight through.',
            );
        }
        exitMax = Math.max(exitMax, ts[1]);
        if (ts.length > 2) reentryMin = Math.min(reentryMin, ts[2]);
    }
    const depth = drillBottom(exitMax, reentryMin, margin);
    if (depth === null) {
        throw new DevelopedTrimRejection(
            'through-cut-unsupported',
            'The wall behind that circle is too close to drill through cleanly.',
        );
    }
    return { depth, exitMax, reentryMin };
}

// ─── The through-cut ────────────────────────────────────────────

/**
 * The composer carve the through-cut runs: `carveSubRegionThroughHost`'s
 * contract (corners, signed depth along their Newell normal; `false` when
 * the WASM bridge is not ready, mesh untouched; throws on a composer
 * rejection). With `curves`, `curves[i]` runs from `corners[i]` to the
 * next corner and the prism's walls are smooth (`DiscCutterOutline`).
 * @internal
 */
export type PrismCarve = (
    mesh: HalfEdgeMesh,
    corners: ReadonlyArray<Vector3>,
    depth: number,
    curves?: ReadonlyArray<EdgeCurveJSON>,
) => boolean;

/**
 * What {@link throughCutDevelopedDisc} did.
 * @internal
 */
export interface DiscThroughCutResult {
    /** `false` only when the composer's WASM bridge was not ready (the
     * document is untouched; retry). */
    carved: boolean;
    /** The drill direction `a`, unit. */
    axis: Vector3;
    /** The ring samples `Pᵢ` the cutter's lateral edges pass through. */
    ring: Vector3[];
    /** The cutter's corners `Qᵢ`: the ends of `curves` when the outline is
     * smooth, else the ring samples projected along `a`. */
    corners: Vector3[];
    /** The cutter's smooth outline (`DiscCutterOutline`), `curves[i]` from
     * `corners[i]` to the next; absent when the cutter is the ring's polygon. */
    curves?: EdgeCurveJSON[];
    /** The prism's depth from the corner plane. */
    depth: number;
}

/**
 * Drill `face` (a developed disc, or a recessed disc's cap) straight
 * through the wall it lies on. See the module header.
 *
 * @throws {DevelopedTrimRejection} `decal-too-wide-for-straight-cut`,
 *   `through-cut-unsupported` (not a flat or recessed disc, nothing to
 *   come out of, something in the way, the composer refused, or the
 *   result did not validate). The document is untouched.
 * @internal
 */
export function throughCutDevelopedDisc(mesh: HalfEdgeMesh, face: Face, carve: PrismCarve): DiscThroughCutResult {
    const frame = discDrillFrame(mesh, face);
    if (!frame) {
        throw new DevelopedTrimRejection('through-cut-unsupported', 'That face is not a circle drawn on a curved wall.');
    }
    if (frame.disc.offset > 0) {
        throw new DevelopedTrimRejection(
            'through-cut-unsupported',
            'A raised circle cannot be pushed through its wall. Push it back down first.',
        );
    }
    const refusal = discGraphConditionRefusal(frame);
    if (refusal) throw refusal;

    const { ring, front, center: centre, baseTrim } = frame;
    const axis = front.clone().negate();
    const r = baseTrim.uvCurve.radius;
    let scale = centre.length();
    for (const p of ring) scale = Math.max(scale, p.length());
    scale = Math.max(scale, r);

    // The corner plane: just outside the wall over the whole disc. The
    // wall's highest point along `front` may be inside the ring (a
    // cylinder's dome), so the disc is sampled on concentric rings too.
    let top = centre.dot(front);
    for (const p of ring) top = Math.max(top, p.dot(front));
    const i = impl();
    const ts = Array.from({ length: 24 }, (_, k) => k / 24);
    for (const f of [0.25, 0.5, 0.75]) {
        const inner = { ...baseTrim, uvCurve: { ...baseTrim.uvCurve, radius: r * f } } as IntrinsicCircleTrim;
        bindSurfaceTrimHost(inner, frame.disc.host);
        for (const p of i.developedArcPoints(inner, frame.disc.host, ts)) top = Math.max(top, p.dot(front));
    }
    // The wall's soup is chorded at the host's own deviation.
    const wallDeviation = deviationOfSurface(frame.disc.host);
    const margin = Math.max(0.05 * r, 4 * wallDeviation);
    const plane = top + margin;
    const corners = ring.map((p) => p.clone().addScaledVector(front, plane - p.dot(front)));
    const expectedEntry = ring.map((p) => plane - p.dot(front));
    const centreStart = centre.clone().addScaledVector(front, plane - centre.dot(front));

    const before = mesh.toJSON();
    const restore = () => mesh.fromJSON(before);
    const counts = computeEulerPoincareCounts(mesh);
    const wasClean = validateMesh(mesh, '+1', { expectClosed: true }).length === 0;
    try {
        healDevelopedDisc(mesh, face);
        const drill = measureDrillDepth(
            mesh,
            [...corners, centreStart],
            [...expectedEntry, plane - centre.dot(front)],
            axis,
            scale,
            margin,
            wallDeviation,
        );
        // The cutter's outline: the projected ring as smooth curves, so the
        // tunnel comes back as a curved wall; the ring's samples when no
        // smooth outline is close enough.
        const outline = smoothClosedOutline(
            (ts) => i.developedArcPoints(baseTrim, frame.disc.host, ts.map((t) => t - Math.floor(t)))
                .map((p) => p.addScaledVector(front, plane - p.dot(front))),
            r,
        );
        const cutCorners = outline?.corners ?? corners;
        // Sweep along `a`: against the corners' Newell normal when it
        // points along `front` (the ring winds counter-clockwise about it).
        const newell = new Vector3();
        for (let k = 0; k < cutCorners.length; k++) {
            const p = cutCorners[k], q = cutCorners[(k + 1) % cutCorners.length];
            newell.x += (p.y - q.y) * (p.z + q.z);
            newell.y += (p.z - q.z) * (p.x + q.x);
            newell.z += (p.x - q.x) * (p.y + q.y);
        }
        const signedDepth = newell.dot(front) > 0 ? -drill.depth : drill.depth;
        let carved: boolean;
        try {
            carved = carve(mesh, cutCorners, signedDepth, outline?.curves);
        } catch (err) {
            throw new DevelopedTrimRejection(
                'through-cut-unsupported',
                'That circle could not be drilled through the wall. ' + (err instanceof Error ? err.message : String(err)),
            );
        }
        if (!carved) {
            restore();
            return { carved: false, axis, ring, corners: cutCorners, curves: outline?.curves, depth: drill.depth };
        }
        // Postcondition: the drill either added one tunnel through the
        // same solid (`G + 1`), or opened an internal cavity to the outside
        // (the two shells become one: `C − 1`). Anything else — the cutter
        // missed, or split the solid — is not a through-cut.
        const after = computeEulerPoincareCounts(mesh);
        const errors = wasClean ? validateMesh(mesh, '+1', { expectClosed: true }) : [];
        const tunnel = after.C === counts.C && after.G === counts.G + 1;
        const cavity = after.C === counts.C - 1 && after.G === counts.G;
        if (errors.length > 0 || !(tunnel || cavity)) {
            throw new DevelopedTrimRejection(
                'through-cut-unsupported',
                `That circle could not be drilled cleanly (${errors[0] ?? `C ${counts.C} → ${after.C}, G ${counts.G} → ${after.G}`}).`,
            );
        }
        return { carved: true, axis, ring, corners: cutCorners, curves: outline?.curves, depth: drill.depth };
    } catch (err) {
        restore();
        throw err;
    }
}

/**
 * The through-cut implementation registered with `DevelopedArcCore`
 * (through `DISC_BUMP_IMPL`).
 * @internal
 */
export interface DiscThroughCutImpl {
    throughCut: typeof throughCutDevelopedDisc;
    heal: typeof healDevelopedDisc;
    drillFrame: typeof discDrillFrame;
    graphRefusal: typeof discGraphConditionRefusal;
}

/** @internal */
export const DISC_THROUGH_CUT_IMPL: DiscThroughCutImpl = {
    throughCut: throughCutDevelopedDisc,
    heal: healDevelopedDisc,
    drillFrame: discDrillFrame,
    graphRefusal: discGraphConditionRefusal,
};
