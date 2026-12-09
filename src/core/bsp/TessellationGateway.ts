/**
 * ADR-036 Phase 2 — Tessellation gateway for BSP-tree Booleans.
 *
 * Converts a `HalfEdgeMesh`'s faces into a flat list of triangles
 * suitable for {@link buildBspTree}. Each face is dispatched to a
 * face-kind-specific tessellator:
 *
 *   - `planar` — outer loop ear-clipped via `earcut` (per ADR-006);
 *     inner-loop holes are passed to `earcut`'s `holes` argument so the
 *     hole interior is excluded from the triangulation. Every boundary
 *     half-edge is densified first (see {@link BspEdgeSampler}), so an
 *     arc-bounded cap tracks its arc instead of chording it.
 *   - `ruled` / `developable-bezier` — strip tessellation via the
 *     bilinear rail sampler. Both rails are sampled at the same N so
 *     each strip cell yields two triangles.
 *   - `tangent-developable` — the math substrate's grid tessellator
 *     converts the `(t, s)` parameter rectangle to a `(densityT + 1)
 *     × (densityS + 1)` sample grid; each quad becomes two triangles.
 *   - `rational-bezier-bicubic-patch` — same pattern via
 *     `tessellateRationalBezierBicubic`.
 *   - `nurbs-surface-bicubic` — decompose the surface into rational
 *     bicubic Bezier patches lazily, tessellate each.
 *
 * **Inner loops on curved faces.** A curved tessellator
 * that samples the face's full parameter domain and never reads
 * `face.innerLoops` would let a holed curved wall enter the Boolean as
 * a solid, the hole silently filled in before the operation starts.
 * Two treatments, by face kind:
 *
 *   - `ruled` / `developable-bezier` strips **tessellate the hole
 *     honestly**: the strip is triangulated in `(u, v)` with each inner
 *     loop as an `earcut` hole ring, then re-densified against the
 *     untrimmed strip's `u`-grid so the chord budget is unchanged
 *     ({@link ../math/RuledStripTrim.ts}). Inner-loop vertices reach `(u, v)`
 *     via the rail-pair inverse (`projectPointToRuledUV`).
 *   - Every OTHER curved kind (tangent-developable, bicubic patch,
 *     NURBS) still **policy-rejects** with a typed
 *     {@link BooleanTessellationRejection} (tag `bsp-holed-curved-face`)
 *     — their grid tessellators live in the math substrate and have no
 *     trim contract yet. A hole on a CLOSED band (monogon / full-circle
 *     wall) is handled by ROTATING the `u` seam onto a ruling that
 *     misses every hole ring ({@link ../math/ClosedBandSeam.ts}); it rejects
 *     only when the openings leave no such ruling. The strip also
 *     rejects an inner loop whose `(u, v)` pre-image cannot be
 *     recovered. See {@link BooleanTessellationRejectionReason}.
 *
 * Planar faces — including degenerate-planar ruled quads — have always
 * handled inner loops correctly via `earcut` hole rings.
 *
 * **Polygon normals: analytic for planar faces, geometric for curved
 * ones.** A planar face has one plane, so every triangle it emits
 * shares the face's Newell normal — that keeps co-planar triangles
 * exactly co-planar for the coplanar-resolve grouping. A CURVED face
 * does not have one plane: on a 180° cylinder band the true surface
 * normal sweeps 180°, so stamping one reference normal on all its
 * triangles describes a plane that contains almost none of them.
 * `buildBspTree` takes `splitter.normal` (anchored at `vertices[0]`)
 * as its splitting plane, so such a polygon partitioned space with a
 * plane it does not lie in — classification against it is unsound —
 * and the same wrong normal reached the Phase 6 face re-tag as
 * metadata. Every curved tessellator therefore emits through
 * `emitCurvedTriangle`, which derives each triangle's normal from its
 * own winding, with the winding itself fixed ONCE per face
 * (`resolveRuledStripOrientation`; a grid-kind face's cells are wound
 * as its own loops run in `(u, v)`, ADR-108 K4) so the face stays
 * outward-consistent end to end.
 *
 * **One densification per EDGE, not per face** ({@link BspEdgeSampler}).
 * Two faces meeting on a curved edge must emit the same points along it
 * or the soup opens there. The planar ear-clip used to read the face's
 * CORNER VERTICES only, so an arc-bounded cap chorded its boundary —
 * or, for a 2-vertex digon cap, emitted nothing whatsoever — next to a
 * wall at full strip density. Together with the per-triangle curved
 * plane normals above (they are independent defects; either one alone
 * leaves the recombination leaking), this is what makes a closed solid
 * with a curved wall Boolean-able at all.
 *
 * **Chord tolerance.** Every curved-face tessellator uses
 * `TOLERANCES.booleanTessellationChord` as its chord-error budget. The
 * planar fan does not consume the tolerance (it produces exact-on-
 * plane triangles), but the API accepts a `chord` argument for
 * symmetry — curved tessellators derive their per-direction density
 * by inverting the chord budget.
 *
 * **Source-face back-pointers.** Every emitted polygon's
 * `sourceFace.faceId` carries the kernel face's `face.id`. Phase 6 will
 * walk the post-Boolean triangle list and re-tag faces whose triangles
 * trace back to the same `faceId`. The `meshId` distinguishes the two
 * Boolean inputs ('A' and 'B' in the binary convention).
 *
 * **Density-from-chord heuristic.** The math substrate's
 * tessellators (`tessellateRationalBezierBicubic`,
 * `tessellateTangentDevelopable`) accept a uniform-density argument
 * rather than a chord-tolerance directly. We pick density from the
 * boundary diameter inverted by chord, then clamp into a sane
 * working range:
 *
 *   `density ≈ clamp(ceil(sqrt(diameter / chord)), MIN, MAX)`
 *
 * The square-root rather than linear inversion reflects the
 * quadratic-in-arc-length chord-error of a curved patch. A patch of
 * peak curvature `κ` at sample spacing `s` has chord-error roughly
 * `s² · κ / 8` — so density needs to grow as `√(L · κ / chord)`
 * where `L` is patch extent. We approximate `L · κ ≈ diameter` (the
 * conservative bound for moderate-curvature patches) and clamp the
 * result to a workable range. Phase 7 may adopt adaptive
 * subdivision; the uniform-square-root-by-diameter heuristic is the
 * v1 baseline.
 *
 * The clamp matters: the default `booleanTessellationChord` is 1e-6,
 * which on a 1-unit-diameter face would produce density = 1000 under
 * linear inversion (1 million sample points). Square-root inversion
 * caps that at density = 1000 → density = √1000 ≈ 32 cells per
 * direction — well within memory budget while still tight enough to
 * resolve the patch's curvature at the chord budget for typical
 * architectural-scale inputs.
 *
 * **Where the sampling lives (plan 2026-11-24, slice T2′).** The
 * per-kind samplers are the face tessellation core in `half-edge/`:
 * `FaceSamplers.ts` (the dispatch, flat faces, strips, `trimmed-rail`
 * and grid regions), `HostPatchSamplers.ts` (the holed strip, `host-patch`
 * faces, bump walls) and the shared rim sampler `RimSampler.ts` with its
 * frames. Each returns the face as an indexed triangle mesh over the
 * shared rim samples (`SampledFace`); this module is its BSP emitter:
 * it tags each face for the §G re-fit and turns each triangle into a
 * `BspPolygon` with the plane its `SampledFace.planes` names. The
 * samplers sample exactly as they did here.
 *
 * @see ./BspTree.ts
 * @see ../math/KernelTolerances.ts
 */

import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh, Face } from '../half-edge/HalfEdgeMesh';
import type { BspPolygon, SourceFaceTag } from './BspTree';
import { TOLERANCES } from '../math/KernelTolerances';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { fitRailToSamples } from '../math/RailPairSurface';
import { RimSampler } from '../half-edge/RimSampler';
import { booleanRule } from '../half-edge/SamplingRule';
import { degenerateCrossLengthSq, estimateFaceDiameter, hasStripRails } from '../half-edge/RimSamplerFrames';
import { faceRoute, sampleFace, type FaceRoute } from '../half-edge/FaceSamplers';
import type { SampledFace } from '../half-edge/SampledFace';
import { booleanChord } from './BooleanScale';

export {
    BSP_HOLED_CURVED_FACE_TAG,
    BooleanTessellationRejection,
    type BooleanTessellationRejectionReason,
} from '../half-edge/TessellationRejection';


/**
 * Tessellate every face in `mesh` into a flat triangle list suitable
 * for BSP-tree Boolean operations.
 *
 * @param mesh The input half-edge mesh. Read-only; the gateway does not
 *        mutate `mesh` in any way (Phase 2 contract).
 * @param meshId A short identifier ('A' or 'B' by convention) that the
 *        gateway records on every output polygon's
 *        `sourceFace.meshId` so Phase 6 can distinguish the two
 *        Boolean inputs. Passed through verbatim — the gateway does
 *        not interpret it.
 * @param chord Tolerance for curved-face tessellation. Defaults to
 *        {@link TOLERANCES.booleanTessellationChord}. Higher values
 *        produce coarser tessellations.
 * @returns A flat list of triangulated polygons. Every polygon has
 *          exactly 3 vertices in CCW winding, an outward normal,
 *          and a `sourceFace` back-pointer.
 * @internal
 */
export function tessellateMeshForBsp(
    mesh: HalfEdgeMesh,
    meshId: string,
    chord: number = booleanChord(),
    density = 1,
): BspPolygon[] {
    const out: BspPolygon[] = [];
    // One shared per-edge densification for the whole pass, so any two
    // faces meeting on a curved edge emit the identical points along it
    // (see {@link RimSampler}). `density` raises its caps (a retry).
    const sampler = new RimSampler(mesh, density === 1 ? chord : booleanRule(chord, density));
    for (const face of mesh.faces.values()) {
        const tag: SourceFaceTag = {
            meshId,
            faceId: face.id,
            sourceKind: face.surface.kind,
        };
        const route = faceRoute(mesh, face, sampler);
        tagFace(face, route, tag, sampler);
        const sampled = sampleFace(mesh, face, route, sampler);
        if (sampled) emitSampledFace(sampled, tag, out);
    }
    return out;
}

/**
 * What the §G re-fit needs to know about `face` beyond its id, on its
 * source tag: whether it is curved, and the surface it lies on BY VALUE
 * (its rail pair, or its grid patch), so a trimmed result can be put back
 * on that surface after the source mesh is gone. A pane or decal on a
 * wall names the wall as its `host` (ADR-026 §G slice 3), which the
 * re-fit groups by, so a re-fitted Boolean gives the wall back whole.
 */
function tagFace(face: Face, route: FaceRoute, tag: SourceFaceTag, sampler: RimSampler): void {
    switch (route.kind) {
        case 'planar':
            return;
        case 'bump-wall':
            // ADR-108 K4: its two rims go along by value.
            tag.curved = true;
            captureTrimRimRails(face, tag);
            return;
        case 'strip':
            tag.curved = true;
            captureSourceRails(face, tag, sampler);
            return;
        case 'grid':
        case 'grid-rail':
            // ADR-108 K4 — a grid kind, or a region of one, carried by value.
            tag.curved = true;
            tag.patch = route.grid;
            if (face.surface.kind === 'trimmed-patch' && route.grid.kind !== 'nurbs-surface') tag.sourceKind = route.grid.kind;
            if (route.kind === 'grid-rail') tag.rails = route.frame.rails;
            return;
        case 'trimmed-rail':
            if (face.surface.kind !== 'trimmed-rail') return;
            tag.curved = true;
            tag.rails = face.surface.rails;
            // Its facets are facets of the surface it was cut from.
            tag.sourceKind = face.surface.sourceKind;
            return;
        case 'host-patch': {
            tag.curved = true;
            const on = route.host;
            if (on.kind === 'on-trimmed-rail') {
                if (on.offset !== 0) captureTrimRimRails(face, tag);
                else if (on.host.surface.kind === 'trimmed-rail') {
                    tag.host = {
                        meshId: tag.meshId,
                        faceId: on.host.id,
                        sourceKind: on.host.surface.sourceKind,
                        curved: true,
                        rails: on.host.surface.rails,
                    };
                }
            } else if (on.kind === 'on-rail-host') {
                if (on.offset !== 0) {
                    // ADR-108 K4 — a lifted cap is its host's offset surface: by value.
                    captureTrimRimRails(face, tag);
                } else {
                    // The patch's own tag is unchanged (the faceted result
                    // keeps its lineage); `host` names the wall.
                    const hostTag: SourceFaceTag = {
                        meshId: tag.meshId,
                        faceId: on.host.id,
                        sourceKind: on.host.surface.kind,
                        curved: true,
                    };
                    captureSourceRails(on.host, hostTag, sampler);
                    tag.host = hostTag;
                }
            }
            return;
        }
    }
}

/**
 * Emit a sampled face's triangles, each a {@link BspPolygon} with `tag`
 * and the plane its {@link SampledFace.planes} names. Every vertex is a
 * copy: the BSP owns its polygons, and the rim samples are shared.
 *
 * - `face`: the face's one plane on every triangle, which keeps co-planar
 *   triangles bitwise co-planar for the coplanar-resolve grouping.
 * - `off-plane` and `own`: each triangle carries the plane of its own
 *   three vertices. `buildBspTree` splits space by `splitter.normal`
 *   anchored at `vertices[0]`, so a curved triangle stamped with one
 *   reference normal (on a 180° band the true normal sweeps 180°) would
 *   partition space with a plane it does not lie in. See
 *   {@link emitOffPlaneTriangles} and {@link emitCurvedTriangle}.
 */
function emitSampledFace(face: SampledFace, tag: SourceFaceTag, out: BspPolygon[]): void {
    const { positions: p, triangles: t, planes } = face;
    switch (planes.kind) {
        case 'face':
            for (let i = 0; i < t.length; i += 3) {
                out.push({
                    vertices: [p[t[i]].clone(), p[t[i + 1]].clone(), p[t[i + 2]].clone()],
                    normal: planes.normal.clone(),
                    sourceFace: tag,
                });
            }
            return;
        case 'off-plane':
            emitOffPlaneTriangles(t, p, planes.reference, tag, out);
            return;
        case 'own':
            for (let i = 0; i < t.length; i += 3) {
                emitCurvedTriangle(p[t[i]].clone(), p[t[i + 1]].clone(), p[t[i + 2]].clone(), tag, out);
            }
    }
}


/**
 * Emit a flat face's triangles when its dense boundary has left the face
 * plane (`SampledPlanes` `off-plane`): each triangle carries the
 * plane of its OWN three vertices, as {@link emitCurvedTriangle} does.
 * The sampler settled the winding once for the face, by an area-weighted
 * vote against its Newell normal (per triangle, the sign of a triangle
 * joining three points of one bowed rim is rounding noise).
 */
function emitOffPlaneTriangles(
    indices: readonly number[],
    positions: readonly Vector3[],
    referenceNormal: Vector3,
    tag: SourceFaceTag,
    out: BspPolygon[],
): void {
    for (let i = 0; i < indices.length; i += 3) {
        const a = positions[indices[i]].clone();
        const b = positions[indices[i + 1]].clone();
        const c = positions[indices[i + 2]].clone();
        const n = new Vector3()
            .subVectors(b, a)
            .cross(new Vector3().subVectors(c, a));
        if (n.lengthSq() < TOLERANCES.zeroVectorLength * TOLERANCES.zeroVectorLength) {
            // A zero-area triangle has no plane of its own, but it still
            // becomes a splitter, so the plane it is stamped with must
            // CONTAIN its (collinear) points: the reference normal with
            // its component along the line removed.
            n.copy(referenceNormal);
            const d = new Vector3().subVectors(b, a);
            if (d.lengthSq() < new Vector3().subVectors(c, a).lengthSq()) d.subVectors(c, a);
            if (d.lengthSq() > 0) {
                d.normalize();
                n.addScaledVector(d, -n.dot(d));
                if (n.lengthSq() === 0) n.copy(referenceNormal);
            }
        }
        n.normalize();
        out.push({ vertices: [a, b, c], normal: n, sourceFace: tag });
    }
}

/**
 * Emit one triangle of a CURVED face, as wound, carrying its OWN
 * geometric plane normal.
 *
 * A planar face genuinely has one plane, so sharing the face's analytic
 * normal across its triangles is both correct and desirable (it keeps
 * co-planar triangles exactly co-planar for the coplanar-resolve
 * grouping). A curved face does not: on a 180° cylinder band the true
 * surface normal sweeps 180°, so a single stored normal describes a
 * plane that CONTAINS almost none of the triangles it is stamped on.
 * `buildBspTree` takes `splitter.normal` as its splitting-plane normal
 * with `vertices[0]` as the anchor, so a curved-operand splitter used to
 * partition space with a plane its own polygon does not lie in, and the
 * stored normal was wrong metadata for the Phase 6 face re-tag as well.
 *
 * The normal is derived FROM the winding (which the sampler resolved
 * once per face), so the `normal ⟂ vertices` and CCW-relative-to-normal
 * invariants hold by construction. A triangle whose area has collapsed
 * is dropped: it has no plane to carry, contributes no surface area, and
 * as a BSP splitter would hand the build a garbage plane. The floor is
 * `BspTree.isDegenerateTriangle`'s, term for term.
 */
function emitCurvedTriangle(
    a: Vector3,
    b: Vector3,
    c: Vector3,
    tag: SourceFaceTag,
    out: BspPolygon[],
): void {
    const cross = new Vector3()
        .subVectors(b, a)
        .cross(new Vector3().subVectors(c, a));
    if (cross.lengthSq() < degenerateCrossLengthSq()) return;
    out.push({
        vertices: [a, b, c],
        normal: cross.normalize(),
        sourceFace: tag,
    });
}

/**
 * ADR-026 §G — capture a curved strip's rail pair BY VALUE on its source
 * tag, so the re-fit can put the trimmed result back on the surface after
 * the source mesh is gone.
 *
 * The pair is fitted to the very samples the strip is tessellated from
 * (`A_k ↔ B_k`, the rails paired the way this gateway pairs them), so it
 * is the surface the Boolean actually saw — no second reading of a
 * self-loop rail's direction. A rail kind the by-value form does not
 * carry (a rational or general Bezier, a `surface-trim`), or a fit that
 * does not reproduce every sample, leaves the tag without rails and the
 * face keeps today's faceted output.
 */
function captureSourceRails(face: Face, tag: SourceFaceTag, sampler: RimSampler): void {
    if (!hasStripRails(face)) return;
    const { railA, railB } = face.surface;
    if (railA.face !== face || railB.face !== face) return;
    const N = sampler.stripDensityOf(face);
    if (N < 2) return;
    const aSamples = sampler.polylineOfRaw(railA);
    const bSamples = sampler.polylineOfRaw(railB).slice().reverse();
    if (aSamples.length !== N || bSamples.length !== N) return;
    const tol = Math.max(estimateFaceDiameter(face), 1) * 0.1 * TOLERANCES.railSurfaceIncidenceRel;
    const a = fitRailToSamples(railA.curve, aSamples, tol);
    const b = fitRailToSamples(railB.curve, bSamples, tol);
    if (a && b) tag.rails = { railA: a, railB: b };
}

/**
 * ADR-108 K4 — an Offset bump's side wall (rails that are `surface-trim`
 * rims) or its lifted cap: the surface by value (`TrimRimRail`), so the
 * re-fit can put the trimmed result back on it. Nothing is captured when
 * the developed-arc chunk is not loaded, or the value does not reproduce
 * the mesh's own reading of the rims; the face then stays faceted.
 */
function captureTrimRimRails(face: Face, tag: SourceFaceTag): void {
    const rails = developedArcImplOrNull()?.trimRim.railsOfFace(face) ?? null;
    if (rails) tag.rails = rails;
}
