/**
 * The face samplers of the tessellation core (plan 2026-11-24, slice
 * T2′): per face kind, the face as an indexed triangle mesh over the
 * shared rim samples ({@link ./RimSampler.ts}), a {@link SampledFace}.
 * They were the BSP gateway's emitters (`bsp/TessellationGateway.ts`) and
 * sample exactly as they did there; the gateway now reads them, and the
 * MeshGL emitter is next (T3).
 *
 * {@link faceRoute} is the per-kind dispatch, {@link sampleFace} the
 * sampling. Here: flat faces (earcut over the dense boundary, holes
 * included, straight runs fanned back), ruled strips (one row per column,
 * or cells where the strip twists), `trimmed-rail` regions and the grid
 * kinds on their own cells. The holed strip, `host-patch` faces and bump
 * walls are in {@link ./HostPatchSamplers.ts}.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isDevelopableBezier, isRuledSurface } from './FaceSurface';
import { isEffectivelyPlanar } from './RuledSurface';
import { isTrimRailWall } from './HostPatchCore';
import type { UvPoint } from '../math/RuledStripTrim';
import { placeLoops, triangulateOnFrame, type RailFrame } from './TrimmedRail';
import { gridPointAtUnit, gridSurfaceOfFace, placeGridLoops } from './TrimmedPatch';
import type { GridSurfaceValue } from '../math/GridSurface';
import { railPairNormal } from '../math/RailPairSurface';
import { triangulateRings } from './CollinearRuns';
import { isFlatTrimmedRail } from './FlatRailPair';
import { chooseDominantAxisProjector } from './PlanarProjection';
import { gridTrianglesWithoutRimChords, trianglesWithoutRimChords } from './RimChordFlip';
import { booleanChord, planarLoopNormal } from './BooleanScale';
import { BooleanTessellationRejection } from './TessellationRejection';
import { lengthParams, railParams, zipRails } from './StripRailZip';
import { sampleRuledChainFace } from './RuledChainSampling';
import { OWN_PLANES, SampledFaceBuilder, type SampledFace, type SampledPlanes } from './SampledFace';
import type { RimSampler } from './RimSampler';
import { addUnlessSliver, pointOnRuling, resolveRuledStripOrientation, routesToStrip, type Orientation } from './RimSamplerFrames';
import { hostPatchRoute, sampleBumpWallFace, sampleHostPatchFace, sampleTrimmedRuledStripFace, type HostPatchRoute } from './HostPatchSamplers';

/**
 * Which sampler a face goes to ({@link faceRoute}):
 *
 * - `planar`: earcut over the dense boundary ({@link samplePlanarFace}),
 *   for a flat face of any kind;
 * - `strip`: a curved `ruled` / `developable-bezier` face
 *   ({@link sampleRuledStripFace}, holed or not);
 * - `chain`: a twisted `ruled-chain` face, on the columns and rows its
 *   sampler published ({@link sampleRuledChainFace});
 * - `bump-wall`: the side wall of an Offset bump, on its host's frame;
 * - `trimmed-rail`: a curved `trimmed-rail` region on its rail pair's grid;
 * - `grid-rail`: a grid kind that is a rail pair (a tangent developable
 *   over a cubic Bézier), the same way, on `frame`;
 * - `grid`: a grid kind (or `trimmed-patch`) on its own cells;
 * - `host-patch`: a pane, decal or Offset cap on its host ({@link HostPatchRoute}).
 * @internal
 */
export type FaceRoute =
    | { readonly kind: 'planar' | 'strip' | 'chain' | 'bump-wall' | 'trimmed-rail' }
    | { readonly kind: 'grid-rail'; readonly grid: GridSurfaceValue; readonly frame: RailFrame }
    | { readonly kind: 'grid'; readonly grid: GridSurfaceValue }
    | { readonly kind: 'host-patch'; readonly host: HostPatchRoute };

/**
 * The sampler `face` goes to. ADR-003: all quads are ruled, planar is the
 * degenerate case, so a ruled face that is flat (corners, or rails:
 * `isFlatRuledFace`) goes the flat way, as a cuboid's sides do; dense
 * strips there would multiply the input of a Boolean about 8×.
 *
 * @throws {BooleanTessellationRejection} `ruled-chain-unsupported` for a
 *         twisted n-sided ruled face a pass does not draw as a chain; a `host-patch` face's refusals
 *         ({@link hostPatchRoute}).
 * @internal
 */
export function faceRoute(mesh: HalfEdgeMesh, face: Face, sampler: RimSampler): FaceRoute {
    switch (face.surface.kind) {
        case 'planar':
            return PLANAR;
        case 'ruled':
        case 'developable-bezier':
            // ADR-026 4c-7 — the side wall of an Offset bump, on its
            // host's trimmed-strip frame. A holed strip is trimmed
            // in `(u, v)`, refusing only what it cannot represent.
            if (isTrimRailWall(face)) return { kind: 'bump-wall' };
            return routesToStrip(mesh, face) ? { kind: 'strip' } : PLANAR;
        case 'tangent-developable':
        case 'rational-bezier-bicubic-patch':
        case 'nurbs-surface-bicubic':
        case 'trimmed-patch': {
            // ADR-108 K4 — a tangent developable over a cubic Bézier IS a
            // rail pair: it goes the trimmed-rail way, unified with the
            // strips beside it. The others are triangulated on their own
            // cells, rims shared with the faces across them.
            const grid = gridSurfaceOfFace(face)!;
            const frame = sampler.railFrameOf(face);
            return frame ? { kind: 'grid-rail', grid, frame } : { kind: 'grid', grid };
        }
        case 'ruled-chain':
            // ADR-100 amendment — an n-sided ruled face. Flat, it is a
            // plane; twisted, it is drawn on its sampler's columns where
            // the pass draws chains (a mesh's), and refused where it does
            // not (the Boolean's: its chains have no by-value form the
            // re-fit could put the result back on).
            if (isEffectivelyPlanar(mesh, face)) return PLANAR;
            if (sampler.chainRowsOf(face)) return { kind: 'chain' };
            throw new BooleanTessellationRejection(face, 'ruled-chain-unsupported');
        case 'host-patch':
            // ADR-026 4c-4 — triangulated on its host's own `(u, v)` frame,
            // sharing every rim sample with the host's hole.
            return { kind: 'host-patch', host: hostPatchRoute(mesh, face) };
        case 'trimmed-rail':
            // ADR-026 §G — a region of a rail-pair surface carried by
            // value, on that surface's own `(u, v)` grid; flat, a plane.
            return isFlatTrimmedRail(face) ? PLANAR : { kind: 'trimmed-rail' };
        default: {
            // Exhaustiveness check: a new FaceSurface kind fails to compile here.
            const exhaustive: never = face.surface;
            void exhaustive;
            throw new Error(`faceRoute: unsupported face surface kind on face '${face.id}'.`);
        }
    }
}

const PLANAR: FaceRoute = { kind: 'planar' };

/** A frame with no rows: one cell across the whole `v` range. */
const ANY_ROW: readonly number[] = [-Infinity, Infinity];

/**
 * `face` sampled the way `route` says ({@link faceRoute}), or `null` when
 * the sampler finds nothing honest to emit (a collapsed strip, a flat
 * boundary of fewer than three points).
 *
 * @throws {BooleanTessellationRejection} for a face the sampler cannot
 *         represent: a holed curved face's residual sub-cases.
 * @internal
 */
export function sampleFace(mesh: HalfEdgeMesh, face: Face, route: FaceRoute, sampler: RimSampler): SampledFace | null {
    switch (route.kind) {
        case 'planar':
            return samplePlanarFace(mesh, face, sampler);
        case 'strip':
            return sampleRuledStripFace(mesh, face, sampler);
        case 'chain':
            return sampleRuledChainFace(mesh, face, (he) => sampler.polylineOf(he), sampler.chainRowsOf(face) ?? [0, 1]);
        case 'bump-wall':
            return sampleBumpWallFace(mesh, face, sampler);
        case 'trimmed-rail':
        case 'grid-rail':
            return sampleTrimmedRailFace(mesh, face, sampler);
        case 'grid':
            return sampleGridPatchFace(mesh, face, sampler);
        case 'host-patch': {
            const host = route.host;
            if (host.kind === 'none') return null;
            if (host.kind === 'flat') return samplePlanarFace(mesh, face, sampler);
            if (host.kind === 'on-trimmed-rail') return sampleTrimmedRailFace(mesh, face, sampler, host.host, host.offset);
            return sampleHostPatchFace(mesh, face, host, sampler);
        }
    }
}

/**
 * Walk one face loop and return its DENSE boundary polygon, in the
 * same order (and with the same "one point per half-edge destination"
 * convention) `getFaceVertices` produces for a straight-edged loop.
 *
 * Each half-edge contributes its densified polyline minus the leading
 * sample — that sample is the previous half-edge's destination, already
 * pushed. Dropping it for the FIRST half-edge too closes the loop
 * implicitly at the last half-edge's destination, exactly as
 * `getFaceVertices` does.
 *
 * Consequences worth naming:
 *  - a straight-edged loop reproduces `getFaceVertices` exactly (a
 *    `line` half-edge densifies to its two endpoints, so only the
 *    destination survives the skip);
 *  - a **digon** loop (two 180° arcs — a cylinder cap) yields
 *    `2·(N−1)` points instead of 2, so it is no longer dropped by the
 *    `< 3` guard;
 *  - a **monogon** loop (one full-circle self-loop half-edge — a disk
 *    cap) yields `N−1` points instead of 1, likewise.
 *
 * `loop` uses the slit-filtering accessor (`getFaceEdges`, ADR-058
 * Path Y) so a threaded inner-loop slit does not enter the outer
 * boundary — the parallel of `getFaceVertices(face, 'outer')`, which
 * this replaces.
 */
function denseLoopPolygon(
    mesh: HalfEdgeMesh,
    face: Face,
    loop: 'outer' | number,
    sampler: RimSampler,
): Vector3[] {
    const halfEdges = mesh.getFaceEdges(face, loop);
    const points: Vector3[] = [];
    for (const he of halfEdges) {
        const samples = sampler.polylineOf(he);
        for (let j = 1; j < samples.length; j++) points.push(samples[j]);
        if (samples.length === 1) points.push(samples[0]);
    }
    return points;
}

// ─── Planar fan / ear-clip ──────────────────────────────────────────

/**
 * Triangulate a planar face via ear-clipping (with hole support).
 *
 * Projects the **densified** outer-loop boundary (and every densified
 * inner-loop boundary) onto a dominant-axis 2D plane, then runs
 * `earcut` over the flat coords with hole-start indices. Each emitted
 * triangle is translated back to 3D and pushed onto `out` as a
 * {@link BspPolygon} with the face's normal and `sourceFace` tag.
 *
 * **Arc-bounded boundaries.** The boundary comes from
 * {@link denseLoopPolygon}, i.e. every half-edge densified at the
 * shared per-edge density {@link RimSampler} owns — the same
 * abscissae the ruled strip beside it samples on the shared rail. This
 * is what lets a curved-walled solid be Boolean'd at all: before it,
 * this function read `getFaceVertices(face, 'outer')` and an
 * arc-bounded cap either chorded its boundary or (for a 2-vertex digon
 * cap) emitted nothing, so the soup opened along every arc. For a
 * straight-edged face the dense walk reproduces the corner-vertex list
 * exactly, so polyhedral operands are byte-for-byte unaffected.
 *
 * The face's single analytic plane normal is still shared across every
 * triangle (that is the {@link emitTriangle} contract, and it is what
 * keeps co-planar triangles bitwise co-planar for coplanar-resolve) —
 * densification changes only WHERE the boundary points are, never that
 * a planar face has one plane. The one exception is a face whose dense
 * boundary has been pulled OFF its plane by a curved neighbor (a pane
 * across a window's rim): there the triangles carry their own planes —
 * see {@link denseBoundaryLeavesPlane}.
 *
 * **Dominant-axis projection** matches `MeshGLConverter`'s G1 inner-
 * loop earcut path — drop the coordinate whose Newell-normal
 * component is largest, preserving 2D area on the projected plane.
 *
 * **Straight runs.** A straight edge shared with a curved face carries
 * that face's samples, all on one line (the flat side of a box with a
 * twisted top). `earcut` sees each ring's corners only, and the points of
 * each straight run are fanned back in afterwards by index
 * (`CollinearRuns.ts`): fed to `earcut`, three of them made a triangle of
 * no area whenever rounding turned them the right way. A ring with no
 * straight run reaches `earcut` as it is.
 *
 * **Winding.** `earcut` emits every triangle in one 2D orientation, and
 * the fan keeps it, so the face's winding against its outward normal is
 * decided once, by an area-weighted vote, and applied to every triangle.
 * Read per triangle, the sign of a thin triangle is rounding noise.
 * @internal
 */
export function samplePlanarFace(
    mesh: HalfEdgeMesh,
    face: Face,
    sampler: RimSampler,
): SampledFace | null {
    return planarFromLoops(mesh, face, (loop) => denseLoopPolygon(mesh, face, loop, sampler), sampler);
}

/**
 * {@link samplePlanarFace} of a flat face whose every edge is straight and
 * sampled at its two ends (no face across it splits it): its corners, read
 * off the mesh with no sampler.
 * @internal
 */
export function samplePlanarCorners(mesh: HalfEdgeMesh, face: Face): SampledFace | null {
    return planarFromLoops(mesh, face, (loop) => mesh.getFaceEdges(face, loop).map((he) => he.vertex.position), null);
}

function planarFromLoops(
    mesh: HalfEdgeMesh,
    face: Face,
    loopPoints: (loop: 'outer' | number) => Vector3[],
    sampler: RimSampler | null,
): SampledFace | null {
    const outerPoints = loopPoints('outer');
    if (outerPoints.length < 3) return null;

    // Compute face normal via Newell's method on the dense outer loop.
    // (Dense, not corner-only: a digon / monogon corner list has no
    // normal at all, and a chorded arc boundary understates the area.)
    // We pass this on each emitted polygon and also use it to choose
    // the dominant-axis projection.
    const normal = planarLoopNormal(outerPoints);
    if (!normal) return null;

    const projector = chooseDominantAxisProjector(normal);

    // Every boundary point, outer loop first, then each hole.
    const indexToPosition: Vector3[] = [...outerPoints];
    const rings: number[][] = [outerPoints.map((_, i) => i)];
    for (let li = 0; li < face.innerLoops.length; li++) {
        const innerPoints = loopPoints(li);
        if (innerPoints.length < 3) continue;
        const ring: number[] = [];
        for (const p3 of innerPoints) {
            ring.push(indexToPosition.length);
            indexToPosition.push(p3);
        }
        rings.push(ring);
    }

    // One triangulation for every flat region (see ./CollinearRuns.ts).
    const planar = triangulateRings(rings, indexToPosition, (i) => projector(indexToPosition[i]));
    if (!planar) return null;
    let indices = planar;
    // A flat strip whose boundary crosses itself where no run can go back
    // in is zipped along its rails instead (see {@link zipFlatStripRails}).
    let positions = indexToPosition;
    if (sampler && mayZip(face) && !usesEveryRingPoint(indices, rings, indexToPosition)) {
        const zipped = zipFlatStripRails(mesh, face, sampler);
        if (zipped) ({ positions, triangles: indices } = zipped);
    }

    // A "planar" face whose DENSE boundary has left its plane.
    // The shared per-edge densification ({@link RimSampler}) can put
    // a planar face's boundary points on a curved neighbor: tier 3 pulls
    // a window's `LineCurve` rim onto the wall it is cut in, and the pane
    // across the rim reads exactly those points, so its top and bottom
    // edges bow a full sagitta off the pane plane. Stamping the one
    // analytic normal on those triangles violates the BSP contract —
    // `buildBspTree` splits space by `splitter.normal` anchored at
    // `splitter.vertices[0]`, so each pane triangle became a plane `y = c`
    // through one of its rim points, which its own other vertices are not
    // on. Every operand polygon beyond such a plane was routed to the
    // exterior: the whole residual in `HoledCurvedRecombination`, and why
    // it keyed on θ-overlap with the window (the band of `y` those planes
    // cover), never on z. The dense boundary IS the soup's geometry, so
    // the emitted triangles must carry their own planes.
    const planes: SampledPlanes = denseBoundaryLeavesPlane(indexToPosition, normal)
        ? { kind: 'off-plane', reference: normal }
        : { kind: 'face', normal };
    // `earcut` winds every triangle one way in the projection, and the fan
    // keeps it, so the winding is settled ONCE, by an area-weighted vote: a
    // per-triangle test reads the sign of a thin triangle off rounding (and
    // a triangle joining three points of one bowed rim is nearly edge-on
    // to the projection).
    let vote = 0;
    const ab = new Vector3();
    const ac = new Vector3();
    for (let i = 0; i < indices.length; i += 3) {
        const a = positions[indices[i]];
        ab.subVectors(positions[indices[i + 1]], a);
        ac.subVectors(positions[indices[i + 2]], a);
        vote += ab.cross(ac).dot(normal);
    }
    const triangles: number[] = [];
    for (let i = 0; i < indices.length; i += 3) {
        if (vote < 0) triangles.push(indices[i], indices[i + 2], indices[i + 1]);
        else triangles.push(indices[i], indices[i + 1], indices[i + 2]);
    }
    return { positions, uv: positions.map(() => null), triangles, planes };
}

/** Whether `tris` use every point of `rings` (a point two rings share counts once). */
function usesEveryRingPoint(tris: readonly number[], rings: readonly (readonly number[])[], positions: readonly Vector3[]): boolean {
    const at = (i: number) => `${positions[i].x}|${positions[i].y}|${positions[i].z}`;
    const used = new Set(tris.map(at));
    return rings.every((ring) => ring.every((i) => used.has(at(i))));
}

/** A face {@link zipFlatStripRails} may zip: an unholed `ruled`, `developable-bezier` or `planar` face. */
function mayZip(face: Face): boolean {
    return face.innerLoops.length === 0
        && (isRuledSurface(face.surface) || isDevelopableBezier(face.surface) || face.surface.kind === 'planar');
}

/**
 * The two rails of a flat strip `face` whose loop is `loop`: a `ruled` or
 * `developable-bezier` face's own, or, for a `planar` face, the two
 * opposite edges of a four-edge loop whose other two are single chords
 * (`polylineOf` gives them two points), when the rails are not. A ruled
 * sliver a later edit re-reads as `planar` keeps the shape of one: a
 * pushed wall's old rim and new rim, joined by two short rulings
 * (fuzz-hunt bucket 6c970ea399, fifth cause). `null` for any other face.
 */
function stripRails(face: Face, loop: readonly HalfEdge[], sampler: RimSampler): [HalfEdge, HalfEdge] | null {
    if (loop.length !== 4) return null;
    if (isRuledSurface(face.surface) || isDevelopableBezier(face.surface)) {
        const { railA, railB } = face.surface;
        if (railA.face !== face || railB.face !== face) return null;
        return loop.includes(railA) && loop.includes(railB) ? [railA, railB] : null;
    }
    if (face.surface.kind !== 'planar') return null;
    const chord = (he: HalfEdge) => sampler.polylineOf(he).length === 2;
    for (const k of [0, 1]) {
        const [a, r1, b, r2] = [loop[k], loop[k + 1], loop[k + 2], loop[(k + 3) % 4]];
        if (chord(r1) && chord(r2) && !chord(a) && !chord(b)) return [a, b];
    }
    return null;
}

/**
 * A flat unholed strip (a `ruled` or `developable-bezier` face lying in a
 * plane, or a `planar` face of that shape ({@link stripRails}), its two
 * rails joined by straight rulings) triangulated by zipping
 * its rails by arc length, every rim point kept: `null` for any other face.
 *
 * The planar ear-clip ({@link samplePlanarFace}) needs a boundary that
 * does not cross itself. Two rails of a sliver a millionth wide, each
 * sampled at its own face's abscissae (a pulled wall's rim on that wall's
 * grid, the old rim on the wall below), interleave: each rail's chords
 * dip a sagitta (`r·Δθ²/8`, here 7e-6) below the other rail's samples, so
 * the boundary crosses itself at every sample. `earcut` then left a whole
 * rail out and filled the segment between the other rail and its chord, a
 * flap of the circular segment's area on a face of almost none (fuzz-hunt
 * bucket 6c970ea399, third cause). Zipped, each triangle joins
 * neighboring points of the two rails, so the flap is gone and the
 * triangles' signed areas sum to the strip's area.
 */
function zipFlatStripRails(mesh: HalfEdgeMesh, face: Face, sampler: RimSampler): { positions: Vector3[]; triangles: number[] } | null {
    if (!mayZip(face)) return null;
    // The boundary must be the two rails and two rulings of two points
    // each, or the zip would leave a rim point out.
    const loop = mesh.getFaceEdges(face);
    const rails = stripRails(face, loop, sampler);
    if (!rails) return null;
    const [railA, railB] = rails;
    if (loop.some((he) => he !== railA && he !== railB && sampler.polylineOf(he).length !== 2)) return null;
    const a = sampler.polylineOf(railA);
    const b = sampler.polylineOf(railB).slice().reverse();
    const ua = lengthParams(a), ub = lengthParams(b);
    if (!ua || !ub) return null;
    const out = new SampledFaceBuilder();
    zipRails(out, a, ua, b, ub, 1);
    const built = out.build(OWN_PLANES);
    return { positions: [...built.positions], triangles: [...built.triangles] };
}

/**
 * `true` iff some densified boundary point of a planar face lies off the
 * face's plane by more than the BSP's own on-plane band
 * ({@link TOLERANCES.booleanTessellationChord}, the tolerance
 * `classifyVertexAgainstPlane` uses). The plane passes through the
 * points' centroid with the Newell normal, so a genuinely planar face —
 * every polyhedral operand, every arc-bounded cap — measures fp noise and
 * keeps the one-analytic-normal emission byte-for-byte.
 *
 * The test is the one the BSP will make: a triangle is only a sound
 * splitter if its vertices sit within that band of the plane it is
 * stamped with.
 */
function denseBoundaryLeavesPlane(
    points: readonly Vector3[],
    unitNormal: Vector3,
): boolean {
    if (points.length === 0) return false;
    let cx = 0, cy = 0, cz = 0;
    for (const p of points) {
        cx += p.x;
        cy += p.y;
        cz += p.z;
    }
    const k = 1 / points.length;
    const c = new Vector3(cx * k, cy * k, cz * k);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of points) {
        const d =
            (p.x - c.x) * unitNormal.x +
            (p.y - c.y) * unitNormal.y +
            (p.z - c.z) * unitNormal.z;
        if (d < lo) lo = d;
        if (d > hi) hi = d;
    }
    // Spread, not max |d|: the centroid of a planar point set can sit off
    // the plane only by rounding, and the spread is what a triangle
    // anchored at ANY of the points would see.
    return hi - lo > booleanChord();
}

// ─── Ruled / developable-bezier strip ──────────────────────────────

/**
 * Tessellate a ruled face (or developable-bezier face — same topology
 * with curved rails) into a strip of triangles. Both rails are
 * sampled at the same N via `sampleHalfEdgeUniform`. Each quad cell
 * `(a_i, a_{i+1}, b_{i+1}, b_i)` becomes two triangles.
 *
 * **N derivation.** We start from each rail's adaptive sample count
 * (driven by the renderer's chord deviation, but capped at the
 * Boolean chord budget via `Math.min`) and take the maximum so the
 * coarser rail is up-sampled to match the finer.
 *
 * **Boundary walk convention** matches `tessellateRuledFace`: walking
 * the CCW boundary loop, `railA` goes `u = 0 → 1` and `railB` goes
 * `u = 1 → 0`. We reverse `bSamples` so corresponding samples sit on
 * the same `u` parameter.
 *
 * **Inner loops.** With no inner loops the emitter walks
 * the `N`-column strip directly (the code path below, unchanged). With
 * inner loops it hands off to {@link pushTrimmedRuledStripFace}, which
 * triangulates the same domain minus the holes in `(u, v)` at the same
 * `u`-density. Sub-cases that cannot be represented honestly raise a
 * typed {@link BooleanTessellationRejection} rather than silently
 * dropping or filling the hole — including the bail-outs this function
 * takes for a degenerate strip, which are harmless when the face is
 * unholed (nothing to lose) but would be a silent geometry error on a
 * holed face.
 *
 * **Normals + winding.** Each emitted triangle carries its own
 * geometric plane normal ({@link emitCurvedTriangle}); the parametric
 * winding is fixed once per face by
 * {@link resolveRuledStripOrientation}. A CLOSED band (monogon /
 * full-circle wall) therefore tessellates: it used to be dropped
 * because its corner loop has only two distinct vertices, so the
 * corner-loop Newell normal that used to arbitrate winding vanished.
 *
 * **Closed bands with holes.** Such a band's `u` domain WRAPS, so the
 * unit-square trimmer cannot take a ring that straddles the seam. The
 * seam is moved rather than the hole: {@link ../math/ClosedBandSeam.ts} picks
 * a ruling that misses every ring, quantized to whole grid columns so
 * the rotation is a cyclic permutation of the rail's own sample array
 * and the band still lands on the neighboring cap's points bitwise.
 * @internal
 */
function sampleRuledStripFace(
    mesh: HalfEdgeMesh,
    face: Face,
    sampler: RimSampler,
): SampledFace | null {
    if (!isRuledSurface(face.surface) && !isDevelopableBezier(face.surface)) {
        return null;
    }

    // A HOLED strip is framed once (density, seam rotation, orientation,
    // evaluator) by {@link RimSampler.trimFrameOf} — the frame every
    // `host-patch` on this host shares — and trimmed in `(u, v)`. Framing
    // raises the typed rejections a holed face needs: dropping a holed
    // curved face would be the same silent-wrong-geometry class the
    // guard exists for. A closed band (monogon / full-circle wall)
    // has a WRAPPING `u` domain; its seam is moved rather than the hole
    // ({@link ../math/ClosedBandSeam.ts}), and only when the rings leave
    // no usable gap does `closed-band-wall` survive.
    if (face.innerLoops.length > 0) {
        return sampleTrimmedRuledStripFace(mesh, face, sampler.trimFrameOf(face), sampler);
    }
    return sampleFilledStripFace(face, sampler);
}

/**
 * A `ruled` / `developable-bezier` strip sampled whole, its holes (if
 * any) left out: the unholed strip, and the MeshGL emitter's last resort
 * for a holed one whose holes will not trim (`MeshGLEmit`).
 * @internal
 */
export function sampleFilledStripFace(
    face: Face,
    sampler: RimSampler,
): SampledFace | null {
    if (!isRuledSurface(face.surface) && !isDevelopableBezier(face.surface)) {
        return null;
    }
    const { railA, railB } = face.surface;
    // Unholed: a degenerate strip is skipped silently (nothing to lose).
    if (railA.face !== face || railB.face !== face) return null;

    // The strip density is the unified count the sampler already
    // recorded on BOTH rails: `clamp(max(adaptiveA, adaptiveB), MIN + 1,
    // MAX + 1)` under the Boolean chord budget. A tight chord produces
    // many samples; a loose chord produces few, and the upper cap
    // protects against the pathological case where `chord = 1e-6`
    // against a 1m-radius arc would produce ~5000 samples the BSP build
    // can't process in reasonable time. Adaptive sub-resolution will
    // land in Phase 7. Reading the count off the EDGE (rather than
    // re-deriving it here) is what lets an adjacent arc-bounded cap
    // densify its shared boundary at the same abscissae — see
    // {@link RimSampler}.
    const N = sampler.stripDensityOf(face);
    if (N < 2) return null;
    const aSamples = sampler.polylineOf(railA);
    const bSamples = sampler.polylineOf(railB).slice().reverse();
    if (aSamples.length !== N || bSamples.length !== N) return sampleSplitRailStrip(face, sampler, N);

    // The strip's parametric winding, the face loop's (see
    // {@link resolveRuledStripOrientation}). Every emitted triangle then
    // carries its own geometric plane normal (see {@link emitCurvedTriangle}).
    // `null`: a fully collapsed patch — nothing honest to emit.
    const orientation = resolveRuledStripOrientation(aSamples, bSamples, N);
    if (orientation === null) return null;

    // A face that does not unroll is cut into rows as well (see
    // {@link RimSampler.rowsOf}); every other face keeps one row per
    // column, emitted exactly as before.
    const rows = sampler.rowsOf(face);
    if (rows) {
        return sampleTwistedStripCells(face, aSamples, bSamples, rows, orientation, sampler);
    }

    const out = new SampledFaceBuilder();
    const a = (i: number) => out.point(aSamples[i], [i / (N - 1), 0]);
    const b = (i: number) => out.point(bSamples[i], [i / (N - 1), 1]);
    for (let i = 0; i < N - 1; i++) {
        // Cell `(a_i, a_{i+1}, b_{i+1}, b_i)`: `(a0, a1, b1)` and `(a0, b1, b0)`.
        out.triangle(a(i), a(i + 1), b(i + 1), orientation);
        out.triangle(a(i), b(i + 1), b(i), orientation);
    }
    return out.build(OWN_PLANES);
}

/**
 * An unholed strip whose rail the face across has split between its
 * samples ({@link ./StripRailZip.ts}): zipped along its rails by `u`.
 * `null` as before when the rails' own samples do not hold `N` points or
 * the strip collapses.
 */
function sampleSplitRailStrip(face: Face, sampler: RimSampler, N: number): SampledFace | null {
    if (!isRuledSurface(face.surface) && !isDevelopableBezier(face.surface)) return null;
    const { railA, railB } = face.surface;
    const aRaw = sampler.polylineOfRaw(railA);
    const bRaw = sampler.polylineOfRaw(railB).slice().reverse();
    if (aRaw.length !== N || bRaw.length !== N) return null;
    const orientation = resolveRuledStripOrientation(aRaw, bRaw, N);
    if (orientation === null) return null;
    const a = sampler.polylineOf(railA);
    const b = sampler.polylineOf(railB).slice().reverse();
    const ua = railParams(a, aRaw), ub = railParams(b, bRaw);
    if (!ua || !ub) return null;
    const out = new SampledFaceBuilder();
    zipRails(out, a, ua, b, ub, orientation);
    return out.build(OWN_PLANES);
}

/**
 * Emit an unholed strip that twists in cells: `N − 1` columns, each split
 * at `rows`. Interior columns are the rows' points on their ruling. The
 * two side columns are the points of the edges there (what the faces
 * across them read; normally the rows themselves, published by
 * {@link RimSampler.publishTwistRows}), and each column pair is
 * zipped up in `v`: two chains with the same `v` values give the grid's
 * own two triangles per cell, `(a₀, a₁, b₁)` and `(a₀, b₁, b₀)`, in the
 * one-row strip's handedness, so the face's resolved `orientation`
 * applies unchanged.
 */
function sampleTwistedStripCells(
    face: Face,
    aSamples: readonly Vector3[],
    bSamples: readonly Vector3[],
    rows: readonly number[],
    orientation: Orientation,
    sampler: RimSampler,
): SampledFace {
    const N = aSamples.length;
    const out = new SampledFaceBuilder();
    const column = (i: number): Array<{ v: number; p: Vector3 }> => {
        if (i === 0 || i === N - 1) {
            const side = sampler.sideChainOf(face, i === 0 ? 0 : 1, aSamples[i], bSamples[i]);
            if (side) return side;
        }
        return rows.map((v) => ({
            v,
            p: v === 0 ? aSamples[i] : v === 1 ? bSamples[i] : pointOnRuling(aSamples[i], bSamples[i], v),
        }));
    };
    // Each column's points, indexed, `(u, v)` with `u = i/(N−1)`.
    const indexed = (i: number) => column(i).map(({ v, p }) => ({ v, k: out.point(p, [i / (N - 1), v]) }));
    let left = indexed(0);
    for (let i = 0; i < N - 1; i++) {
        const right = indexed(i + 1);
        let p = 0;
        let q = 0;
        while (p < left.length - 1 || q < right.length - 1) {
            const lv = p < left.length - 1 ? left[p + 1].v : Infinity;
            const rv = q < right.length - 1 ? right[q + 1].v : Infinity;
            if (lv === rv) {
                out.triangle(left[p].k, right[q].k, right[q + 1].k, orientation);
                out.triangle(left[p].k, right[q + 1].k, left[p + 1].k, orientation);
                p++;
                q++;
            } else if (rv < lv) {
                out.triangle(left[p].k, right[q].k, right[q + 1].k, orientation);
                q++;
            } else {
                out.triangle(left[p].k, right[q].k, left[p + 1].k, orientation);
                p++;
            }
        }
        left = right;
    }
    return out.build(OWN_PLANES);
}

// ─── Ruled strip with inner loops ─────────────────────

/**
 * ADR-026 §G — emit a `trimmed-rail` face: the region of its by-value
 * rail-pair surface inside its outer loop and outside its inner loops,
 * triangulated per `u`-column of that surface (so the chord budget holds
 * for the reason it holds on a strip: the surface is linear in `v`), and
 * per cell where the surface does not unroll (the frame's rows,
 * {@link RimSampler.railFrameOf}).
 *
 * Every rim point is the sample its edge carries in this pass (column
 * crossings included — {@link RimSampler.splitTrimmedRailRims}), so
 * the faces across the rim land on the same points. The face's front is
 * `S_u × S_v`, and a `(u, v)`-counter-clockwise triangle faces it.
 * @internal
 */
function sampleTrimmedRailFace(
    mesh: HalfEdgeMesh,
    face: Face,
    sampler: RimSampler,
    host: Face = face,
    offset = 0,
): SampledFace | null {
    const frame = sampler.railFrameOf(host);
    if (!frame) return null;
    const loops: HalfEdge[][] = [mesh.getFaceEdges(face, 'outer')];
    for (let li = 0; li < face.innerLoops.length; li++) loops.push(mesh.getFaceEdges(face, li));
    const placed = placeLoops<Vector3>(frame, loops, (he) => sampler.polylineOf(he), (p) => p);
    if (!placed) throw new BooleanTessellationRejection(face, 'inner-loop-uv-inverse-failed');
    const [outer, ...holes] = placed.rings;
    // A cap lifted off its wall (slice 4): the rim samples are already
    // lifted (they place by their foot on the surface); an interior point
    // is the frame's, moved along the front normal.
    const lifted = (uv: UvPoint): Vector3 => {
        const p = frame.at(uv[0], uv[1]);
        return offset === 0 ? p : p.addScaledVector(railPairNormal(frame.rails, uv[0], uv[1]), offset);
    };
    const pointAt = (uv: UvPoint): Vector3 =>
        placed.sampleAt.get(`${uv[0]}|${uv[1]}`) ?? lifted(uv);
    // Front-facing as the column's flat facet sees it, NOT by `(u, v)` area:
    // on a cone a thin triangle that is counter-clockwise in `(u, v)` can be
    // clockwise in space, and a facet facing into the solid is an unsound
    // BSP splitter (ADR-026 §G slice 4). In cells where the frame has rows.
    // An ear of three samples of one rim lies along that rim in space,
    // in the plane of a flat face across it: there it folds back over
    // that face (a zero-volume fin, and a corner a reader of the soup
    // rightly drops). Flipped to fan the rim from a point off it, as a
    // grid face's are, where the flip keeps both triangles facing as
    // the two they replace.
    const normal = ([a, b, c]: readonly UvPoint[]): Vector3 => {
        const pa = pointAt(a);
        return new Vector3().subVectors(pointAt(b), pa).cross(new Vector3().subVectors(pointAt(c), pa));
    };
    const facing = (was: readonly (readonly UvPoint[])[], next: readonly (readonly UvPoint[])[]): boolean => {
        const n = normal(was[0]).add(normal(was[1]));
        return next.every((t) => normal(t).dot(n) > 0);
    };
    const tris = triangulateOnFrame(frame, holes, outer).map((t): [UvPoint, UvPoint, UvPoint] => [t.a, t.b, t.c]);
    const out = new SampledFaceBuilder();
    for (const [a, b, c] of trianglesWithoutRimChords(tris, placed.sampleAt, loops, (he) => sampler.polylineOf(he), frame.uGrid, frame.vGrid ?? ANY_ROW, facing)) {
        addUnlessSliver(out, out.at(a, pointAt), out.at(b, pointAt), out.at(c, pointAt), 1, sampler.rule.dropSlivers);
    }
    return out.build(OWN_PLANES);
}


/**
 * ADR-108 K4 — a grid-kind (or `trimmed-patch`) face on its own cells:
 * its loops placed in the unit domain from the samples its edges carry
 * (split at the cells by {@link RimSampler.splitGridRims}, so the
 * faces across read the same points), the region triangulated cell by
 * cell, each triangle wound as the face is.
 * @internal
 */
function sampleGridPatchFace(
    mesh: HalfEdgeMesh,
    face: Face,
    sampler: RimSampler,
): SampledFace | null {
    const frame = sampler.gridFrameOf(face);
    if (!frame) return null;
    const loops = [mesh.getFaceEdges(face, 'outer'), ...face.innerLoops.map((_, li) => mesh.getFaceEdges(face, li))];
    const minted = sampler.mintedUVByFace.get(face.id);
    const placed = placeGridLoops<Vector3>(frame.g, loops, (he) => sampler.polylineOf(he), (p) => p, frame.uGrid, frame.vGrid, (p) => minted?.get(p), true);
    if (!placed) throw new BooleanTessellationRejection(face, 'inner-loop-uv-inverse-failed');
    const pointAt = (uv: UvPoint): Vector3 =>
        placed.sampleAt.get(`${uv[0]}|${uv[1]}`) ?? gridPointAtUnit(frame.g, uv[0], uv[1]);
    const out = new SampledFaceBuilder();
    for (const [ua, ub, uc] of gridTrianglesWithoutRimChords(placed, loops, (he) => sampler.polylineOf(he), frame.uGrid, frame.vGrid)) {
        addUnlessSliver(out, out.at(ua, pointAt), out.at(ub, pointAt), out.at(uc, pointAt), 1, sampler.rule.dropSlivers);
    }
    return out.build(OWN_PLANES);
}

