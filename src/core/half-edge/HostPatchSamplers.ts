/**
 * The face samplers of the tessellation core that triangulate on a holed
 * rail host's trimmed-strip frame (plan 2026-11-24, slice T2′): the holed
 * strip itself, a `host-patch` pane, decal or Offset cap lying on it, and
 * an Offset bump's side wall. Moved from `bsp/TessellationGateway.ts`;
 * they sample exactly as they did there. See {@link ./FaceSamplers.ts}.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { crossingAtU, signedArea, type UvPoint, type UvTriangle } from '../math/RuledStripTrim';
import { snapPointToCells, snapPointToGrid, splitAtCellLines, triangulateTrimmedStrip } from '../math/RuledStripColumnTrim';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { BooleanTessellationRejection } from './TessellationRejection';
import { OWN_PLANES, SampledFaceBuilder, type SampledFace } from './SampledFace';
import type { RimSampler } from './RimSampler';
import { addUnlessSliver, frameRing, hasStripRails, meetsMoreThanItsRim, isClosedBand, liftFrame, routesToStrip, type Orientation, type TrimFrame } from './RimSamplerFrames';
import { seamBittenDomain, seamBites } from '../math/SeamBite';


/**
 * Evaluate `(u', v)` triangles through `frame` and emit them.
 *
 * `earcut` does not guarantee a uniform winding across its output, so
 * each triangle's own `(u, v)` signed area supplies the second factor of
 * its orientation — the product is the orientation the untrimmed strip
 * would have emitted for a triangle sitting in the same place. A
 * `host-patch` lies on the same side of the same surface as its host, so
 * it is emitted through this same rule.
 *
 * **On a tapered frame (a cone) the `(u, v)` sign is NOT used.** A
 * column's flat facet is then a trapezoid, on which a triangle that is
 * counter-clockwise in `(u, v)` can be clockwise in space; emitted by its
 * `(u, v)` sign it faces into the solid, the soup still closes, and the
 * BSP tree built from it is unsound. {@link frameTriangles} hands a
 * tapered frame triangles that are already front-facing as the facets
 * see them, and they are emitted as given.
 */
function sampleFrameTriangles(
    frame: TrimFrame,
    uvTris: readonly UvTriangle[],
    dropSlivers: boolean,
): SampledFace {
    const out = new SampledFaceBuilder();
    const at = (uv: UvPoint) => out.at(uv, frame.surfaceAt);
    for (const t of uvTris) {
        // Slivers are dropped ({@link addUnlessSliver}): a triangle whose
        // HEIGHT is under the assembler's weld tolerance, so its apex
        // welds onto its base. (Before ADR-026 4c-4 this compared the
        // SQUARED cross length with the LINEAR `zeroVectorLength`, i.e.
        // dropped every triangle under ~5e-7 AREA whatever its shape —
        // which also dropped small but well-shaped column-clipped pieces
        // beside a hole rim, and opened the rim. Measured on a frustum
        // decal: two rim triangles of area ~1e-7 and height ~8e-5
        // dropped, 4 open edges.)
        const uvSign = frame.taper !== null || signedArea([t.a, t.b, t.c]) >= 0 ? 1 : -1;
        addUnlessSliver(out, at(t.a), at(t.b), at(t.c), (frame.orientation * uvSign) as Orientation, dropSlivers);
    }
    return out.build(OWN_PLANES);
}

/**
 * `frame`'s domain (or `outerRing`) minus `holes`, per `u`-column (per
 * cell, the columns split at `frame.vGrid`, on a host that twists): the
 * plain `(u, v)` triangulation on a frame whose columns do not taper,
 * the front-facing one on a frame whose columns do. Pairs with
 * {@link sampleFrameTriangles}, which reads the same `frame.taper`.
 */
function frameTriangles(
    frame: TrimFrame,
    holes: readonly UvPoint[][],
    outerRing?: readonly UvPoint[],
): UvTriangle[] {
    return triangulateTrimmedStrip(holes, frame.uGrid, outerRing, frame.taper, frame.vGrid);
}

/**
 * Tessellate a ruled / developable-bezier strip that carries inner
 * loops, excluding every hole interior (the structural
 * close of the silent-hole-fill the policy rejection covered).
 *
 * **Shape.** All the topology happens in the face's `(u, v)` parameter
 * space, where the strip is the unit square and each inner loop is a
 * hole ring: `triangulateTrimmedByColumn` splits the square into the
 * frame's `u`-grid columns (`u_i = i / (N − 1)` — the abscissae of the
 * untrimmed emitter's rail samples) and earcuts each column minus its
 * share of the rings, so the emitted triangles obey the SAME chord-error
 * budget as the untrimmed strip, and a column clear of every ring is
 * exactly the untrimmed strip's two triangles (earcutting
 * the whole square first and clipping afterwards fanned the ring out to
 * the corners and cost ~30× the plain wall). See
 * `../math/RuledStripTrim.ts` for why bounding the `u`-extent suffices
 * (the surface is exactly linear in `v`).
 *
 * **Hole rings in `(u, v)`** come from {@link frameRing}: a
 * `developed-arc` ring straight from its descriptor (ADR-026 4c-4), any
 * other rim through the rail-pair inverse (`projectPointToRuledUV` — the
 * same inverse `pointInFaceTrimmed`'s ruled branch and the ADR-026
 * sub-region bump path use, so the `(u, v)` convention is single-sourced).
 *
 * **Rail-sample identity.** Grid-abscissa evaluations are served from a
 * cache pre-seeded with the strip's rail samples, so a triangle vertex
 * sitting on a grid line is bitwise-identical to the untrimmed emitter's
 * sample there — the trimmed and untrimmed paths agree on the shared
 * rail boundary.
 *
 * **Winding / normals** — see {@link sampleFrameTriangles}.
 * @internal
 */
export function sampleTrimmedRuledStripFace(
    mesh: HalfEdgeMesh,
    face: Face,
    frame: TrimFrame,
    sampler: RimSampler,
): SampledFace {
    const rings: UvPoint[][] = [];
    for (let li = 0; li < face.innerLoops.length; li++) {
        rings.push(frameRing(mesh, face, li, frame, sampler));
    }
    // A seam run through one opening (no ruling misses them
    // all): the domain is the square with that opening's two halves
    // bitten out of its left and right edges.
    const through = isClosedBand(face) ? sampler.seamRingsOf(face) : [];
    if (through.length > 0) {
        const outer = seamBittenDomain(through.map((li) => rings[li]));
        if (!outer) throw new BooleanTessellationRejection(face, 'closed-band-wall');
        const holes = rings.filter((_, i) => !through.includes(i));
        return sampleFrameTriangles(frame, frameTriangles(frame, holes, outer), sampler.rule.dropSlivers);
    }
    return sampleFrameTriangles(frame, frameTriangles(frame, rings), sampler.rule.dropSlivers);
}

// ─── host-patch (ADR-026 4c-4) ──────────────────────────────────────

/**
 * Tessellate a `host-patch` face — a pane or decal lying ON its rail
 * host's surface (ADR-026 §4c.7) — on the host's own `(u, v)` frame.
 *
 * The patch is the region of the host surface inside its outer loop and
 * outside its inner loops, so it is the host's trimmed triangulation with
 * the roles swapped: its boundary ring is the `outerRing` handed to
 * `triangulateTrimmedByColumn` and its nested loops are the holes, on
 * the host's `u`-grid, in the host's seam-rotated frame, through the
 * host's one evaluator ({@link RimSampler.trimFrameOf}).
 *
 * **Rim coherence on both sides.** The host's hole ring and this patch's
 * boundary ring are the SAME `(u, v)` numbers (the per-edge memo serves
 * the twin the reverse), so:
 *  - ring vertices evaluate to the identical points on both sides;
 *  - every column crossing on the rim is computed ONCE per ring edge by
 *    the triangulator's `crossingAtU`, from the edge's own endpoints in
 *    canonical order, so the host's hole ring and the patch's boundary
 *    ring are split at bitwise-identical crossings, evaluated through the
 *    same grid-seeded rail samples. (Both sides must use the same
 *    triangulator for this: the render path's clip-based
 *    `triangulateTrimmedUnitSquare` chains its crossings differently.)
 * The two sides therefore share every rim sample, with no T-junction.
 *
 * **Fallbacks and refusals.** A patch on an EFFECTIVELY PLANAR host (a
 * flat ruled quad) is flat itself and takes the planar ear-clip, exactly
 * like its host. A patch lifted off the wall (`offset ≠ 0`: the Offset
 * bump cap, 4c-7) or one whose host is missing / railless raises
 * `host-patch-unsupported` — emitting either flat would be the sag the
 * kind exists to remove.
 * @internal
 */
export function sampleHostPatchFace(
    mesh: HalfEdgeMesh,
    face: Face,
    route: Extract<HostPatchRoute, { kind: 'on-rail-host' }>,
    sampler: RimSampler,
): SampledFace {
    // ADR-026 4c-7 — an Offset cap lies on `S + offset·N`: the host's
    // frame, every point lifted along the host's front normal.
    const frame = liftFrame(face, sampler.trimFrameOf(route.host), route.offset);
    const outer = frameRing(mesh, face, 'outer', frame, sampler);
    // The outer ring goes to `earcut` as given, so drop a closing repeat
    // (a self-loop ring's last sample is its first).
    const first = outer[0];
    const last = outer[outer.length - 1];
    if (outer.length > 3
        && Math.abs(first[0] - last[0]) <= PATCH_RING_SAME_POINT
        && Math.abs(first[1] - last[1]) <= PATCH_RING_SAME_POINT) {
        outer.pop();
    }
    const holes: UvPoint[][] = [];
    for (let li = 0; li < face.innerLoops.length; li++) {
        holes.push(frameRing(mesh, face, li, frame, sampler));
    }
    // The host's seam runs through the opening this patch
    // fills: the patch is the two pieces either side of the seam.
    for (const through of isClosedBand(route.host) ? sampler.seamRingsOf(route.host) : []) {
        const seamRim = new Set(mesh.getFaceEdges(route.host, through));
        if (mesh.getFaceEdges(face, 'outer').some((he) => he.twin && seamRim.has(he.twin))) {
            const pieces = holes.length === 0 ? seamBites(outer) : null;
            if (!pieces) throw new BooleanTessellationRejection(route.host, 'closed-band-wall');
            return sampleFrameTriangles(frame, pieces.flatMap((piece) => frameTriangles(frame, [], piece)), sampler.rule.dropSlivers);
        }
    }
    return sampleFrameTriangles(frame, frameTriangles(frame, holes, outer), sampler.rule.dropSlivers);
}

/**
 * Where a `host-patch` face is triangulated ({@link hostPatchRoute}):
 *
 * - `on-trimmed-rail`: ADR-026 §G slice 3 — a pane or decal (or, slice 4,
 *   a raised or recessed cap) on a `trimmed-rail` face: the region of that
 *   face's surface inside the patch's loops, on the host's frame (the
 *   host's rim pass split the shared ring);
 * - `flat`: lying on a flat rail host, so flat itself;
 * - `on-rail-host`: on a curved rail host's trimmed-strip frame, lifted
 *   by `offset` (ADR-026 4c-7, the Offset cap);
 * - `none`: not a `host-patch` face.
 * @internal
 */
export type HostPatchRoute =
    | { readonly kind: 'on-trimmed-rail'; readonly host: Face; readonly offset: number }
    | { readonly kind: 'on-rail-host'; readonly host: Face; readonly offset: number }
    | { readonly kind: 'flat' }
    | { readonly kind: 'none' };

/**
 * The {@link HostPatchRoute} of `face`.
 *
 * @throws {BooleanTessellationRejection} `host-patch-unsupported` when its
 *         host is missing or has no rail pair (validator rules 18 / 7d
 *         report that state), or it is lifted (`offset ≠ 0`) and not every
 *         boundary edge is a trim on this host lifted by the same offset
 *         (rule 18): it would not meet the faces across its rim.
 * @internal
 */
export function hostPatchRoute(mesh: HalfEdgeMesh, face: Face): HostPatchRoute {
    const s = face.surface;
    if (s.kind !== 'host-patch') return { kind: 'none' };
    const host = mesh.faces.get(s.hostFaceId);
    if (host && host !== face && host.surface.kind === 'trimmed-rail') {
        if (s.offset !== 0 && !liftedBoundaryConsistent(mesh, face, host.id, s.offset)) {
            throw new BooleanTessellationRejection(face, 'host-patch-unsupported');
        }
        return { kind: 'on-trimmed-rail', host, offset: s.offset };
    }
    if (!host || host === face || !hasStripRails(host)) {
        throw new BooleanTessellationRejection(face, 'host-patch-unsupported');
    }
    if (s.offset === 0 && !routesToStrip(mesh, host)) return { kind: 'flat' };
    if (s.offset !== 0 && !liftedBoundaryConsistent(mesh, face, host.id, s.offset)) {
        throw new BooleanTessellationRejection(face, 'host-patch-unsupported');
    }
    return { kind: 'on-rail-host', host, offset: s.offset };
}

/** Every boundary edge of `face` is a trim on `hostId` at `offset`. */
function liftedBoundaryConsistent(mesh: HalfEdgeMesh, face: Face, hostId: string, offset: number): boolean {
    const loops: Array<'outer' | number> = ['outer', ...face.innerLoops.map((_, i) => i)];
    for (const loop of loops) {
        for (const he of mesh.getFaceEdges(face, loop)) {
            const c = he.curve;
            if (c.type !== 'surface-trim' || c.hostFaceId !== hostId || (c.offset ?? 0) !== offset) return false;
        }
    }
    return true;
}

/**
 * ADR-026 4c-7 — the side wall of an Offset bump: a `ruled` face whose
 * rails are two rims of one developed circle at offsets `o_A` and `o_B`
 * (validator rule 7d). Emitted as a strip on the host's trimmed-strip
 * frame, one cell per rim interval:
 *
 *  - Its rim list is the SAME `(u, v)` list the host's hole ring and the
 *    cap's boundary triangulate (`rimUVOf`, read in rail A's walk), split
 *    at every `u`-column it crosses with the triangulator's own
 *    `crossingAtU`, once per rim edge from its own endpoints — exactly
 *    the points where `triangulateTrimmedByColumn` splits that ring for
 *    the host and for the cap. So the wall's bottom lands
 *    on the host's rim points and its top on the cap's.
 *  - Rail A's points are `frame.surfaceAt` lifted by `o_A`, rail B's the
 *    same `(u, v)` lifted by `o_B`: every rung is a normal segment.
 *  - Winding follows the face loop (rail A → ruling → rail B → ruling),
 *    which faces out of the solid for a boss and into the air of a recess.
 *
 * @throws {BooleanTessellationRejection} (`host-patch-unsupported`) when
 *         the wall's host cannot be framed and lifted.
 * @internal
 */
export function sampleBumpWallFace(
    mesh: HalfEdgeMesh,
    face: Face,
    sampler: RimSampler,
): SampledFace | null {
    if (!hasStripRails(face)) return null;
    const { railA, railB } = face.surface;
    const trimA = railA.curve;
    const trimB = railB.curve;
    if (trimA.type !== 'surface-trim' || trimB.type !== 'surface-trim') return null;
    const host = mesh.faces.get(trimA.hostFaceId);
    if (host && host !== face && host.surface.kind === 'trimmed-rail') {
        // ADR-026 §G slice 4 — on a `trimmed-rail` host the two rims were
        // published by the host's rim pass (`publishBumpStack`): the same
        // points, rail B's lifted and walked the other way.
        const a = sampler.polylineOf(railA);
        const b = sampler.polylineOf(railB).slice().reverse();
        if (a.length < 2 || a.length !== b.length) {
            throw new BooleanTessellationRejection(face, 'host-patch-unsupported');
        }
        return stripBetween(a, b);
    }
    if (!host || host === face || !hasStripRails(host) || host.innerLoops.length === 0) {
        throw new BooleanTessellationRejection(face, 'host-patch-unsupported');
    }
    const frame = sampler.trimFrameOf(host);
    const rim = sampler.rimUVOf(railA, host);
    if (rim.failed || rim.uv.length < 2) {
        throw new BooleanTessellationRejection(face, 'host-patch-unsupported');
    }
    // The same numbers the host's hole ring and the cap's boundary ring
    // are triangulated from, including the per-column triangulator's
    // snap onto a grid line, so the wall's column crossings
    // are bitwise the ones both of them make.
    const vGrid = frame.vGrid;
    // Its corners where another edge meets them (a ruling it was cut
    // along, `BumpWallCut.ts`) are where the faces across put them
    // ({@link frameRing}).
    const uv = rim.uv.map(([u, v]): UvPoint => [frame.toDomain(u), v]);
    const ends = [[0, railA.twin?.vertex], [uv.length - 1, railA.vertex]] as const;
    for (const [i, c] of ends) if (c && meetsMoreThanItsRim(c)) uv[i] = frame.pinCorner(c, uv[i]);
    const clamp = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
    const snap = (p: UvPoint): UvPoint => (vGrid ? snapPointToCells([clamp(p[0]), clamp(p[1])], frame.uGrid, vGrid) : snapPointToGrid(p, frame.uGrid));
    const ring = uv.map(snap);
    for (const [i, c] of ends) if (c && meetsMoreThanItsRim(c)) frame.pin(ring[i]);
    const dense: UvPoint[] = [ring[0]];
    const last = frame.uGrid.length - 1;
    for (let i = 0; i + 1 < ring.length; i++) {
        if (vGrid) {
            // A host that twists is cut in cells: its rim, and the cap's,
            // are split at the rows too (ADR-108 D7 walls).
            dense.push(...splitAtCellLines(ring[i], ring[i + 1], frame.uGrid, vGrid), ring[i + 1]);
            continue;
        }
        const p = ring[i];
        const q = ring[i + 1];
        const ks: number[] = [];
        for (let k = 1; k < last; k++) {
            const uk = frame.uGrid[k];
            if (uk > Math.min(p[0], q[0]) && uk < Math.max(p[0], q[0])) ks.push(k);
        }
        if (q[0] < p[0]) ks.reverse();
        for (const k of ks) dense.push(crossingAtU(p, q, frame.uGrid[k]));
        dense.push(q);
    }
    const bottom = liftFrame(face, frame, trimA.offset ?? 0);
    const top = liftFrame(face, frame, trimB.offset ?? 0);
    const a = dense.map((uv) => bottom.surfaceAt(uv));
    const b = dense.map((uv) => top.surfaceAt(uv));
    // The top rim's corners likewise, where the cap puts them.
    const tops = [[0, railB.vertex], [dense.length - 1, railB.twin?.vertex]] as const;
    for (const [i, c] of tops) {
        if (!c || !meetsMoreThanItsRim(c)) continue;
        const at = snap(frame.pinCorner(c, uv[i === 0 ? 0 : uv.length - 1]));
        frame.pin(at);
        b[i] = top.surfaceAt(at);
    }
    return stripBetween(a, b);
}

/** One cell per interval of `a` and `b`, `(a_i, a_{i+1}, b_{i+1})` and `(a_i, b_{i+1}, b_i)`. */
function stripBetween(a: readonly Vector3[], b: readonly Vector3[]): SampledFace {
    const out = new SampledFaceBuilder();
    for (let i = 0; i + 1 < a.length; i++) {
        out.triangle(out.point(a[i]), out.point(a[i + 1]), out.point(b[i + 1]));
        out.triangle(out.point(a[i]), out.point(b[i + 1]), out.point(b[i]));
    }
    return out.build(OWN_PLANES);
}

/** `(u, v)` distance under which a patch ring's closing sample repeats
 * its first — the same slack `RuledStripTrim` de-duplicates hole rings
 * with. */
const PATCH_RING_SAME_POINT = UNIT_ZERO;
