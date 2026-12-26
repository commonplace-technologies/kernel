/**
 * FaceArea — the true surface area of a face, and the outward flux of the
 * position field through it (a closed shell's volume is ⅓ of the sum), for
 * readouts (the Inspector's Selection card, the Analyze tool).
 *
 * The readouts used to take the Newell area of the face's CORNER
 * vertices. That is exact for a straight-edged planar polygon without
 * holes and wrong for everything else: a monogon cylinder wall (its
 * corners are one point per rail, so the Newell vector is zero), a
 * `host-patch` decal (one corner), a circular cap (one corner), an arc
 * bounded face (the corners chord the arcs), and any holed face (the
 * holes were not subtracted).
 *
 * Three routes, by face kind:
 *
 * - **Planar** (a `planar` face, or a face on a rail pair whose rails
 *   lie in one plane, straight or not, a `trimmed-rail` region of one
 *   included: {@link isFlatFace}): the exact boundary integral
 *   `A = |½ ∮ p × dp|` over the outer loop, less the same for each inner
 *   loop. Straight edges contribute `½ p₀ × p₁` exactly; a curved edge is
 *   integrated with Gauss–Legendre over its own parameter (the rail
 *   sampler `sampleHalfEdgeAtParameters`, which already resolves walk
 *   direction and self-loops), which is exact to rounding on an arc. An
 *   intersection curve's panels break at its chart's nodes, where its
 *   speed jumps.
 * - **Rail pair** (`ruled` / `developable-bezier`, curved or twisted):
 *   `A = ∬_D |S_u × S_v| du dv` over the face's `(u, v)` domain `D` —
 *   the unit square, less each inner loop's pre-image. `S(u, v) =
 *   (1 − v)·A(u) + v·B̃(u)` in the rail-pairing convention `normalAt` and
 *   `projectPointToRuledUV` share (`resolveRailBFlip`). `S_v` is the
 *   ruling and `S_u` is linear in `v`, so at each `u` the integrand is
 *   `|X(u) + v·Y(u)|`; the `v` integral runs over the slice of `D` at
 *   that `u`, and the `u` integral is composite Gauss–Legendre with panel
 *   breaks at every boundary vertex. A hole's pre-image is its boundary
 *   sampled on the host and inverted by `projectPointToRuledUV` (the
 *   inverse the picker and the BSP gateway use), unwrapped across a closed
 *   band's seam; a pre-image with curved sides is traced at two densities
 *   and Richardson-extrapolated.
 * - **`host-patch`**: the same integral on the patch's rail host, over
 *   the patch's own outer loop less its inner loops; a patch at
 *   `offset ≠ 0` (an Offset cap) integrates the offset surface
 *   `S + d·N`: on a developable host `N` is constant along the rulings;
 *   on a wall that does not unroll (a geodesic disc's cap, ADR-108 D7) the
 *   area element is `|1 − 2dH + d²K|·|S_u × S_v|`.
 *
 * A `developed-arc` full circle at offset 0 is a disc of on-surface
 * radius `r` in the host's isometric development, so its area is `πr²`
 * exactly; it is used as such rather than sampled.
 *
 * - **Trimmed and grid** (`trimmed-rail`; `trimmed-patch` and the grid
 *   kinds: tangent-developable, rational bicubic, NURBS): `∬ |S_u × S_v|`
 *   on the surface over the face's `(u, v)` tiling (`TrimmedRail`,
 *   `TrimmedPatch`). A trimmed region's boundary is chorded in `(u, v)`;
 *   two chord densities are Richardson-extrapolated.
 *
 * Anything else, or a face the routes above cannot resolve (a lazy
 * evaluator not yet loaded), falls back to the area of the viewport's own
 * triangles (`faceFillTriangles`).
 *
 * {@link computeFaceMoments} takes the same routes for the face's share of
 * its shell's mass properties (`SurfaceMoments.ts`, `MassProperties.ts`):
 * the rail, trimmed and grid routes hand their quadrature samples to it;
 * a flat face, whose boundary integral above measures only its area, is
 * integrated by Green's theorem with the inner integral by Gauss in the
 * plane (exact for the polynomial integrands the moments need, on
 * straight and curved edges alike).
 * @internal
 */
import { patchRailHost } from './RailHostView';
import { isFlatFace } from './FlatFace';
import { Vector3 } from '../math/linear';
import { conicEdgeDerivatives } from './ConicEdgeDerivative';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import { sampleHalfEdgeAtParameters, sampleHalfEdgeUniform } from './EdgeTessellation';
import { normalAt, resolveRailBFlip } from './RuledSurface';
import { projectPointToRuledUV } from './PointLocation';
import { faceFillTriangles, fillMeasure } from './FaceFillTriangles';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { gridPatchImplOrNull, type RegionMeasure } from './TrimmedPatchCore';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { cachedFaceMoments } from './FaceMomentCache';
import { EDGE_PANEL_CLOSURE_REL, RAIL_DIFF_STEP } from '../math/tolerances/halfEdge';
import { addInnerBreaks, chartBreaks } from './PatchIntersectionCarry';
import {
    M_AREA, M_Q, M_VEC, addMomentSample, addMomentVectors, axpyMoments, flipMoments, newMoments, richardsonMoments,
    type SurfaceMoments,
} from './SurfaceMoments';
import { isIntersection } from './CurveCarrier';
import { hypot3 } from '../math/hypot';
import { sharedRimAlong } from './SharedRimPoint';

// ─── Quadrature ──────────────────────────────────────────────────────

/** 8-point Gauss–Legendre on [0, 1]: nodes and weights. */
const GL_X: readonly number[] = [
    -0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
    0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363,
].map((x) => (x + 1) / 2);
const GL_W: readonly number[] = [
    0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620,
    0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763,
].map((w) => w / 2);

/** 3-point Gauss–Legendre on [0, 1]: nodes and weights. */
const GL3_X: readonly number[] = [0.5 - Math.sqrt(15) / 10, 0.5, 0.5 + Math.sqrt(15) / 10];
const GL3_W: readonly number[] = [5 / 18, 8 / 18, 5 / 18];

/** Panels across the full `u` range; every gap between boundary breaks is
 * split so no panel is wider than `1 / U_PANELS`. */
const U_PANELS = 64;
/** A `u` panel narrower than this takes three Gauss points, not eight. */
const NARROW_PANEL = 1 / (8 * U_PANELS);
/** Gauss panels per curved edge in the planar boundary integral. */
const EDGE_PANELS = 16;
/** How often a curved edge's panel may be halved where it misses the curve (`edgeGaussSamples`). */
const EDGE_PANEL_SPLITS = 20;
/** Nor below this many difference steps (`FD_H`) wide: the derivative there is read across the panel, not in it. */
const EDGE_PANEL_MIN_STEPS = 16;
/** Finite-difference step in a rail's own parameter (≈ 7.6e-6; a power of
 * two, so `t ± h` is exact). */
const FD_H = RAIL_DIFF_STEP;
/** Segments per curved edge of a loop whose `(u, v)` pre-image is traced
 * (the coarse pass; the fine pass doubles it). */
const LOOP_SAMPLES_CURVED = 128;
/** Segments per straight (chord) edge of a traced loop on a curved host. */
const LOOP_SAMPLES_CHORD = 16;

/** A grid surface kind (`GridSurface.isGridSurface`, not imported: that
 * module is off the first-paint path). */
const isGridSurface = (s: Face['surface']): boolean =>
    s.kind === 'tangent-developable' || s.kind === 'rational-bezier-bicubic-patch' || s.kind === 'nurbs-surface-bicubic';

// ─── Public entry ────────────────────────────────────────────────────

/**
 * The surface area of `face` in world units squared — outer region less
 * holes, measured on the face's own surface. Never throws; `0` only for a
 * face with no area to measure.
 * @internal
 */
export function computeFaceSurfaceArea(mesh: HalfEdgeMesh, face: Face): number {
    try {
        const s = face.surface;
        const patch = patchRailHost(mesh, face);
        if (patch) {
            const a = railRegionArea(mesh, patch.host, face, patch.offset);
            if (a !== null) return a;
        } else if (isFlatFace(mesh, face)) {
            const a = planarArea(mesh, face);
            if (a !== null) return a;
        } else if (s.kind === 'trimmed-rail') {
            // ADR-026 §G — `∬ |S_u × S_v|` over the face's `(u, v)` region.
            const a = trimmedRailImplOrNull()?.area(mesh, face);
            if (a != null) return a;
        } else if (s.kind === 'trimmed-patch' || isGridSurface(s)) {
            // ADR-108 K4 — the same over a grid surface's region (a whole
            // patch's region is its unit square).
            const a = gridPatchImplOrNull()?.area(mesh, face);
            if (a != null) return a;
        } else if (hasRails(s)) {
            const a = railRegionArea(mesh, face, null, 0);
            if (a !== null) return a;
        }
    } catch {
        // Fall through to the triangle sum (e.g. a trim whose lazy
        // evaluator has not loaded yet).
    }
    return triangleSumArea(mesh, face);
}

/**
 * The outward flux of the position field through `face`,
 * `∬ (p − origin) · N̂ dA`, with `N̂` the face's FRONT normal (its
 * loop-winding side) — so a closed, consistently-wound shell's volume is
 * `⅓ Σ` of it over the shell's faces (the divergence theorem, `∇·p = 3`).
 * Same routes as {@link computeFaceSurfaceArea}: exact on planar faces
 * (`(p₀ − o) · A⃗`, `A⃗` the loops' vector area), `(u, v)` quadrature on
 * rail-pair walls and `host-patch` faces (the integrand is linear in `v`
 * there, so its `v` integral is exact), the same tiling as the area on
 * trimmed and grid faces (turned to the face's front by `orientedFlux`),
 * the viewport's triangles otherwise. `origin` only conditions the arithmetic: pick a point near the
 * shell. Never throws.
 * @internal
 */
export function computeFaceFlux(mesh: HalfEdgeMesh, face: Face, origin: Vector3): number {
    try {
        const s = face.surface;
        const patch = patchRailHost(mesh, face);
        if (patch) {
            const f = railRegionMeasure(mesh, patch.host, face, patch.offset, 'flux', origin);
            if (f !== null) return f;
        } else if (isFlatFace(mesh, face)) {
            const f = planarFlux(mesh, face, origin);
            if (f !== null) return f;
        } else if (s.kind === 'trimmed-rail') {
            const f = orientedFlux(mesh, face, trimmedRailImplOrNull()?.flux(mesh, face, origin) ?? null, origin);
            if (f !== null) return f;
        } else if (s.kind === 'trimmed-patch' || isGridSurface(s)) {
            const f = orientedFlux(mesh, face, gridPatchImplOrNull()?.flux(mesh, face, origin) ?? null, origin);
            if (f !== null) return f;
        } else if (hasRails(s)) {
            const f = railRegionMeasure(mesh, face, null, 0, 'flux', origin);
            if (f !== null) return f;
        }
    } catch {
        // Fall through to the triangle sum.
    }
    return triangleSumFlux(mesh, face, origin);
}

/**
 * The face's share of its shell's mass properties about `origin`
 * (`SurfaceMoments.ts`), on the face's front side, measured once per
 * face content (`FaceMomentCache.ts`); the same routes as
 * {@link computeFaceFlux}, so a closed shell's `⅓ Σ q` is its volume to
 * the same accuracy. `origin` only conditions the arithmetic, but every
 * face of a shell must use the same one. Never throws; the viewport's
 * triangles stand in for a face no route resolves.
 * @internal
 */
export function computeFaceMoments(mesh: HalfEdgeMesh, face: Face, origin: Vector3): SurfaceMoments {
    return cachedFaceMoments(mesh, face, origin, measureFaceMoments, 'exact');
}

/** {@link computeFaceMoments}, measured (no cache). */
function measureFaceMoments(mesh: HalfEdgeMesh, face: Face, origin: Vector3): SurfaceMoments {
    try {
        const s = face.surface;
        let m: SurfaceMoments | null = null;
        const patch = patchRailHost(mesh, face);
        if (patch) {
            m = railRegionMoments(mesh, patch.host, face, patch.offset, origin);
        } else if (isFlatFace(mesh, face)) {
            m = planarMoments(mesh, face, origin);
        } else if (s.kind === 'trimmed-rail') {
            m = orientedMoments(mesh, face, trimmedRailImplOrNull()?.moments(mesh, face, origin) ?? null, origin);
        } else if (s.kind === 'trimmed-patch' || isGridSurface(s)) {
            m = orientedMoments(mesh, face, gridPatchImplOrNull()?.moments(mesh, face, origin) ?? null, origin);
        } else if (hasRails(s)) {
            m = railRegionMoments(mesh, face, null, 0, origin);
        }
        if (m) return m;
    } catch {
        // Fall through to the triangles.
    }
    return triangleMoments(mesh, face, origin);
}

/** Moments on the surface's `S_u × S_v` side turned to the face's front. */
function orientedMoments(mesh: HalfEdgeMesh, face: Face, m: SurfaceMoments | null, origin: Vector3): SurfaceMoments | null {
    if (!m) return null;
    const measure: RegionMeasure = { area: m[M_AREA], flux: m[M_Q], vectorArea: new Vector3(m[M_VEC], m[M_VEC + 1], m[M_VEC + 2]) };
    const sign = frontSign(mesh, face, measure, origin);
    if (sign === null) return null;
    return sign > 0 ? m : flipMoments(m);
}

/**
 * A region's flux (signed by its surface's `S_u × S_v`) turned to the
 * face's front. The front is the viewport fill's winding, so the sign is
 * the one that agrees with the fill: its flux and vector area are the
 * same integrals on triangles, close enough to tell `+` from `−` (a closed
 * band's vector area is zero; its flux about a nearby origin is not).
 * `null` when there is no measure, or no fill to orient it by.
 */
function orientedFlux(mesh: HalfEdgeMesh, face: Face, m: RegionMeasure | null, origin: Vector3): number | null {
    if (!m) return null;
    const sign = frontSign(mesh, face, m, origin);
    return sign === null ? null : sign * m.flux;
}

/** `+1` when a region measured on its surface's `S_u × S_v` side faces the
 * face's front, `−1` when it faces its back (see {@link orientedFlux}). */
function frontSign(mesh: HalfEdgeMesh, face: Face, m: RegionMeasure, origin: Vector3): 1 | -1 | null {
    const byLoops = loopSign(mesh, face, m, true);
    if (byLoops !== null) return byLoops;
    let tris: number[] | null = null;
    try {
        tris = faceFillTriangles(mesh, face);
    } catch {
        return null;
    }
    if (!tris || tris.length < 9) return loopSign(mesh, face, m);
    const { vec, flux } = fillMeasure(tris, origin);
    const L = Math.sqrt(Math.max(m.area, 0));
    const miss = (sign: number) =>
        Math.abs(sign * m.flux - flux) + L * vec.clone().addScaledVector(m.vectorArea, -sign).length();
    return miss(1) <= miss(-1) ? 1 : -1;
}

/**
 * {@link frontSign} for a face with no fill (a sliver narrower than the
 * fill's grid, as a plane grazing a cylinder cuts from its wall): the
 * region's vector area against its loops' own, `½ ∮ p × dp` in their walk
 * direction, which is the front-facing vector area of any surface they
 * bound. `agree`: only where the two are one vector or its opposite to a
 * tenth (Stokes' theorem says they are), so no fill need be made: a thread
 * flank's was two thirds of its measure (ABC 00069097). Else `null` when either is too small a share of the area to tell the
 * sides apart (a closed band's is zero).
 */
function loopSign(mesh: HalfEdgeMesh, face: Face, m: RegionMeasure, agree = false): 1 | -1 | null {
    const area = agree ? loopChordVectorArea : loopVectorArea;
    const loops = area(mesh.getFaceEdges(face, 'outer'));
    for (let i = 0; i < face.innerLoops.length; i++) loops.add(area(innerLoopEdges(mesh, face, i, 'FaceArea.loopSign')));
    const dot = loops.dot(m.vectorArea);
    if (agree) {
        const sign = dot > 0 ? 1 : -1, len = loops.length();
        return len > 0.05 * m.area && loops.addScaledVector(m.vectorArea, -sign).length() < 0.1 * len ? sign : null;
    }
    // Both at least half the area, and pointing within 60° of each other or of their opposites.
    const half = 0.5 * m.area;
    if (!(m.area > 0) || loops.length() < half || m.vectorArea.length() < half) return null;
    if (Math.abs(dot) < 0.5 * loops.length() * m.vectorArea.length()) return null;
    return dot > 0 ? 1 : -1;
}

/** What a region integral measures: `|S_u × S_v|` (area) or
 * `(S − o) · (S_u × S_v)` (outward flux of the position field). */
type Measure = 'area' | 'flux';

// ─── Planar ──────────────────────────────────────────────────────────

/** `½ ∫ (p − o) × dp` along one half-edge, in its walk direction. */
function edgeVectorArea(he: HalfEdge, o: Vector3, out: Vector3): void {
    const q0 = he.twin?.vertex.position;
    if (!q0) return;
    const p0 = q0.clone().sub(o);
    const p1 = he.vertex.position.clone().sub(o);
    if (he.curve.type === 'line') {
        out.x += (p0.y * p1.z - p0.z * p1.y) / 2;
        out.y += (p0.z * p1.x - p0.x * p1.z) / 2;
        out.z += (p0.x * p1.y - p0.y * p1.x) / 2;
        return;
    }
    const { p, d, weights } = edgeGaussSamples(he);
    const c = new Vector3();
    for (let i = 0; i < p.length; i++) {
        c.crossVectors(p[i].sub(o), d[i]);
        out.addScaledVector(c, weights[i] / 2);
    }
}

/**
 * A curved edge's points and derivatives at the composite Gauss–Legendre
 * nodes of {@link edgeGaussNodes}, with their weights. A panel whose
 * weighted derivatives do not sum to its chord (`EDGE_PANEL_CLOSURE_REL`
 * of its length) steps over a stretch of the curve its nodes do not see,
 * and is halved until they do: a chart span holding a corner rounded far
 * inside it (a section turning a right angle within 3e-4 of a half-unit
 * span) was read as its two legs, and each face beside it gained its own
 * share of the missed corner (a fuzz hunt find, December 2026: 0.18%).
 */
function edgeGaussSamples(he: HalfEdge): { p: Vector3[]; d: Vector3[]; weights: number[] } {
    const { params } = edgeGaussNodes(he);
    const n = GL_X.length;
    const out = { p: [] as Vector3[], d: [] as Vector3[], weights: [] as number[] };
    const panel = (t0: number, t1: number, splits: number, s: { p: Vector3[]; d: Vector3[] } | null, ends: [Vector3, Vector3]): void => {
        const w = t1 - t0;
        const own = s ?? sampleWithDerivative(he, GL_X.map((x) => t0 + x * w), false);
        const sum = new Vector3(), chord = ends[1].clone().sub(ends[0]);
        let length = 0;
        for (let g = 0; g < n; g++) { sum.addScaledVector(own.d[g], GL_W[g] * w); length += own.d[g].length() * GL_W[g] * w; }
        if (splits < EDGE_PANEL_SPLITS && w > EDGE_PANEL_MIN_STEPS * FD_H && sum.distanceTo(chord) > EDGE_PANEL_CLOSURE_REL * Math.max(length, chord.length())) {
            const tm = (t0 + t1) / 2;
            const [mid] = sampleHalfEdgeAtParameters(he, [tm]);
            panel(t0, tm, splits + 1, null, [ends[0], mid]);
            panel(tm, t1, splits + 1, null, [mid, ends[1]]);
            return;
        }
        for (let g = 0; g < n; g++) { out.p.push(own.p[g]); out.d.push(own.d[g]); out.weights.push(GL_W[g] * w); }
    };
    const all = sampleWithDerivative(he, params, false);
    const panels = params.length / n;
    const breaks = sampleHalfEdgeAtParameters(he, Array.from({ length: panels + 1 }, (_, k) => k / panels));
    for (let k = 0; k < panels; k++) {
        const s = { p: all.p.slice(k * n, (k + 1) * n), d: all.d.slice(k * n, (k + 1) * n) };
        panel(k / panels, (k + 1) / panels, 0, s, [breaks[k], breaks[k + 1]]);
    }
    return out;
}

/** Composite Gauss nodes and weights on a curved edge's own parameter. */
function edgeGaussNodes(he: HalfEdge): { params: number[]; weights: number[] } {
    // An intersection curve is solved span by span between its chart's
    // nodes, evenly spaced in `t`: its speed jumps at each node, so the
    // panels break there.
    const spans = isIntersection(he.curve)
        ? Math.max(1, he.curve.nodes.length - 1)
        : 1;
    const panels = spans * Math.ceil(EDGE_PANELS / spans);
    const params: number[] = [];
    const weights: number[] = [];
    for (let k = 0; k < panels; k++) {
        for (let g = 0; g < GL_X.length; g++) {
            params.push((k + GL_X[g]) / panels);
            weights.push(GL_W[g] / panels);
        }
    }
    return { params, weights };
}

/** A closed loop's vector area (independent of `o`, which only keeps the
 * arithmetic near the loop). */
function loopVectorArea(edges: readonly HalfEdge[], o?: Vector3): Vector3 {
    const out = new Vector3();
    const origin = o ?? edges[0]?.vertex.position ?? new Vector3();
    for (const he of edges) edgeVectorArea(he, origin, out);
    return out;
}

/**
 * A closed loop's vector area read off the polygon through points on its
 * edges: each curved edge at `EDGE_PANELS` points, or at its chart's
 * nodes where it has more spans. Enough for {@link loopSign}'s test of
 * agreement to a tenth, and without the derivative samples of
 * {@link loopVectorArea}: on an intersection curve each of those is a
 * Newton–Raphson solve, and NIST CTC 04's check of its faces' sides took
 * 4 minutes in them.
 */
function loopChordVectorArea(edges: readonly HalfEdge[]): Vector3 {
    const out = new Vector3();
    const o = edges[0]?.vertex.position ?? new Vector3();
    const a = new Vector3(), b = new Vector3();
    const add = (p: Vector3, q: Vector3) => {
        a.copy(p).sub(o); b.copy(q).sub(o);
        out.x += (a.y * b.z - a.z * b.y) / 2;
        out.y += (a.z * b.x - a.x * b.z) / 2;
        out.z += (a.x * b.y - a.y * b.x) / 2;
    };
    for (const he of edges) {
        const start = he.twin?.vertex.position;
        if (!start) continue;
        if (he.curve.type === 'line') { add(start, he.vertex.position); continue; }
        const n = Math.max(EDGE_PANELS, isIntersection(he.curve) ? he.curve.nodes.length - 1 : 0);
        const pts = sampleHalfEdgeAtParameters(he, Array.from({ length: n - 1 }, (_, k) => (k + 1) / n));
        let prev = start;
        for (const p of pts) { add(prev, p); prev = p; }
        add(prev, he.vertex.position);
    }
    return out;
}

const innerLoopEdges = (mesh: HalfEdgeMesh, face: Face, i: number, site: string): HalfEdge[] =>
    mesh.walkFaceLoop(face, { loop: i, site });

function planarArea(mesh: HalfEdgeMesh, face: Face): number | null {
    const outer = loopVectorArea(mesh.getFaceEdges(face, 'outer'));
    const len = outer.length();
    if (!(len > 0)) return null;
    const n = outer.clone().divideScalar(len);
    let area = len;
    for (let i = 0; i < face.innerLoops.length; i++) {
        area -= Math.abs(loopVectorArea(innerLoopEdges(mesh, face, i, 'FaceArea.planarArea')).dot(n));
    }
    return Math.max(0, area);
}

/** A flat face: `(p₀ − o) · A⃗`, with `A⃗` its front-facing vector area
 * (outer loop less holes, each hole taken against the outer's sense). */
function planarFlux(mesh: HalfEdgeMesh, face: Face, o: Vector3): number | null {
    const outerEdges = mesh.getFaceEdges(face, 'outer');
    const outer = loopVectorArea(outerEdges);
    const len = outer.length();
    if (!(len > 0)) return null;
    const n = outer.clone().divideScalar(len);
    const area = planarArea(mesh, face);
    if (area === null) return null;
    return outerEdges[0].vertex.position.clone().sub(o).dot(n) * area;
}

/**
 * A flat face's moments by Green's theorem in its plane: with `(s, t)`
 * the plane's coordinates from a corner `b` (counter-clockwise about the
 * front normal `n̂`), `∬ g dA = ∮ G dt` for `G(s, t) = s ∫₀¹ g(λs, t) dλ`.
 * The `λ` integral is Gauss, so every sample is a point of the plane with
 * a signed weight and the moments' integrands (cubics) are integrated
 * exactly: a straight edge by one Gauss panel, a curved one on its own
 * parameter as {@link edgeVectorArea} takes it. Each hole is taken
 * against the outer loop's sense, whichever way it is wound.
 */
function planarMoments(mesh: HalfEdgeMesh, face: Face, origin: Vector3): SurfaceMoments | null {
    const outerEdges = mesh.getFaceEdges(face, 'outer');
    const outer = loopVectorArea(outerEdges);
    const len = outer.length();
    if (!(len > 0)) return null;
    const n = outer.clone().divideScalar(len);
    const e1 = new Vector3().crossVectors(n, Math.abs(n.x) < Math.abs(n.y) ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).normalize();
    const e2 = new Vector3().crossVectors(n, e1);
    const b = outerEdges[0].vertex.position;
    const bo = b.clone().sub(origin);
    const m = newMoments();
    const rel = new Vector3();
    const loop = (edges: readonly HalfEdge[], sign: number) => {
        for (const he of edges) {
            const q0 = he.twin?.vertex.position;
            if (!q0) continue;
            let p: Vector3[], d: Vector3[], weights: readonly number[];
            const shared = he.curve.type === 'line' && he.twin?.face?.surface.kind === 'trimmed-rail' ? sharedRimAlong(he, GL_X, RAIL_DIFF_STEP) : null;
            if (shared) {
                // The curve the curved face across reads this chord as (`SharedRimPoint.ts`).
                ({ p, d } = shared);
                weights = GL_W;
            } else if (he.curve.type === 'line') {
                const chord = he.vertex.position.clone().sub(q0);
                p = GL_X.map((x) => q0.clone().addScaledVector(chord, x));
                d = GL_X.map(() => chord);
                weights = GL_W;
            } else {
                ({ p, d, weights } = edgeGaussSamples(he));
            }
            for (let i = 0; i < p.length; i++) {
                rel.copy(p[i]).sub(b);
                const sv = rel.dot(e1), tv = rel.dot(e2);
                const dt = d[i].dot(e2) * weights[i] * sign * sv;
                if (dt === 0) continue;
                for (let k = 0; k < GL_X.length; k++) {
                    const w = dt * GL_W[k];
                    const ls = GL_X[k] * sv;
                    addMomentSample(
                        m,
                        bo.x + ls * e1.x + tv * e2.x, bo.y + ls * e1.y + tv * e2.y, bo.z + ls * e1.z + tv * e2.z,
                        n.x * w, n.y * w, n.z * w, w,
                    );
                }
            }
        }
    };
    loop(outerEdges, 1);
    for (let i = 0; i < face.innerLoops.length; i++) {
        const edges = innerLoopEdges(mesh, face, i, 'FaceArea.planarMoments');
        loop(edges, loopVectorArea(edges).dot(n) > 0 ? -1 : 1);
    }
    return m;
}

// ─── Rail pair ───────────────────────────────────────────────────────

const isSelfLoop = (he: HalfEdge): boolean => he.twin?.vertex === he.vertex;

/**
 * Points and first derivatives (w.r.t. the edge's own parameter) at
 * `params`. A self-loop is periodic, so `t` wraps and differences across
 * `t = 0`; an open edge is clamped and differenced one-sided at its ends.
 * Inside, the derivative is the fourth-order central difference
 * `(8(f₊₁ − f₋₁) − (f₊₂ − f₋₂)) / 12h`: the second-order one's `h²f‴/6`
 * was ~4e-10 of a circle's speed, and every area and moment carried it.
 * @internal
 */
export function sampleWithDerivative(he: HalfEdge, params: readonly number[], periodic: boolean): { p: Vector3[]; d: Vector3[] } {
    const h = FD_H;
    const q: number[] = [];
    const wrap = (t: number) => t - Math.floor(t);
    const clamp = (t: number) => (periodic ? wrap(t) : Math.min(1, Math.max(0, t)));
    const inside = (t: number) => periodic || (t - 2 * h >= 0 && t + 2 * h <= 1);
    for (const t0 of params) {
        const t = clamp(t0);
        if (inside(t)) {
            q.push(t, clamp(t - h), clamp(t + h), clamp(t - 2 * h), clamp(t + 2 * h));
        } else if (t - h < 0) {
            q.push(t, t + h, t + 2 * h);
        } else {
            q.push(t, t - h, t - 2 * h);
        }
    }
    const s = sampleHalfEdgeAtParameters(he, q);
    const p: Vector3[] = [];
    const d: Vector3[] = [];
    let at = 0;
    for (let i = 0; i < params.length; i++) {
        const t = clamp(params[i]);
        const f0 = s[at];
        p.push(f0);
        if (inside(t)) {
            const [m1, p1, m2, p2] = [s[at + 1], s[at + 2], s[at + 3], s[at + 4]];
            d.push(p1.clone().sub(m1).multiplyScalar(8).sub(p2.clone().sub(m2)).divideScalar(12 * h));
            at += 5;
        } else {
            // Second-order one-sided: (−3f₀ + 4f₁ − f₂) / 2h, toward the interior.
            const [f1, f2] = [s[at + 1], s[at + 2]];
            const sign = t - h < 0 ? 1 : -1;
            d.push(f1.clone().multiplyScalar(4).sub(f0.clone().multiplyScalar(3)).sub(f2).multiplyScalar(sign / (2 * h)));
            at += 3;
        }
    }
    // A conic's derivative in closed form: the difference above is mostly
    // rounding on a conic of tiny sweep (`ConicEdgeDerivative.ts`).
    return { p, d: conicEdgeDerivatives(he, params.map(clamp)) ?? d };
}

/**
 * The integrand's `v`-structure at each `u`. With `C = B̃(u) − A(u)` (the
 * ruling), `S_u × S_v = X + v·Y` and `S − o = P + v·C`, so the area
 * element is `|X + v·Y|` and the flux element is `P · (X + v·Y)` (`C` is
 * perpendicular to both `X` and `Y`).
 */
/**
 * One `u` of a rail-pair region: `S_u × S_v = X + v·Y` and `P = S(u, 0) − o`
 * (`S_v`-linear surfaces). `at`, when present, replaces that linear form:
 * the area and flux elements at `v` of a surface that is not linear in `v`
 * (an Offset cap lifted off a wall that does not unroll, ADR-108 D7).
 * @internal
 */
export interface Column {
    X: Vector3;
    Y: Vector3;
    P: Vector3;
    /** The ruling `S_v`: `S(u, v) − o = P + v·C`. */
    C: Vector3;
    /** `point` (from the origin) and `dA` (the vector element) are given
     * for the moments, and may be scratch: read them before the next call. */
    at?: (v: number) => { area: number; flux: number; point?: Vector3; dA?: Vector3 };
}

/** @internal */
export interface RailHost {
    columns(us: readonly number[], origin: Vector3): Column[];
    /** Both rails are self-loops: `u` wraps. */
    closed: boolean;
    breaks?: readonly number[]; // where a rail's derivative may jump (a chart rail's nodes): the `u` quadrature breaks there
}

function railHost(mesh: HalfEdgeMesh, host: Face, offset: number): RailHost | null {
    if (!hasRails(host.surface)) return null;
    const { railA, railB } = host.surface;
    const flipB = resolveRailBFlip(railA, railB);
    const periodicA = isSelfLoop(railA);
    const periodicB = isSelfLoop(railB);
    const closed = periodicA && periodicB;
    // ADR-108 D7 — an Offset cap lifted off a wall that does not unroll: its
    // normal turns along the rulings, so the offset surface is not ruled.
    if (offset !== 0 && developedArcImplOrNull()?.hostSurface(host)?.developable === false) {
        // The lift runs along the wall's FRONT normal `S_u × S_v`, which is
        // this chart's own only when rail B is read reversed (the trim chart).
        // The lifted measure rides in the lazy chunk (`LiftedRailArea.ts`).
        return flipB ? developedArcImplOrNull()?.liftedRailHost(railA, railB, periodicA, periodicB, offset) ?? null : null;
    }
    return {
        closed,
        breaks: [...chartBreaks(railA.curve), ...chartBreaks(railB.curve)],
        columns(us, origin) {
            const ua = us.map((u) => (closed ? u - Math.floor(u) : Math.min(1, Math.max(0, u))));
            const ub = ua.map((u) => (flipB ? 1 - u : u));
            const a = sampleWithDerivative(railA, ua, periodicA);
            const b = sampleWithDerivative(railB, ub, periodicB);
            // An Offset cap lifts along the host's front normal, which on a
            // developable host is constant along each ruling: `N(u)` is read
            // at `v = 0` and differenced in `u`.
            let dn: Vector3[] | null = null;
            let lift: Vector3[] | null = null;
            if (offset !== 0) {
                const h = FD_H;
                const at = (u: number) => normalAt(mesh, host, closed ? u - Math.floor(u) : Math.min(1, Math.max(0, u)), 0);
                lift = ua.map((u) => at(u).multiplyScalar(offset));
                dn = ua.map((u) => {
                    const lo = closed || u - h >= 0 ? u - h : u;
                    const hi = closed || u + h <= 1 ? u + h : u;
                    return at(hi).sub(at(lo)).divideScalar(hi - lo).multiplyScalar(offset);
                });
            }
            return ua.map((_, i) => {
                const C = b.p[i].clone().sub(a.p[i]);
                const dB = flipB ? b.d[i].clone().negate() : b.d[i];
                const dA = dn ? a.d[i].clone().add(dn[i]) : a.d[i];
                const P = a.p[i].clone().sub(origin);
                if (lift) P.add(lift[i]);
                return {
                    X: new Vector3().crossVectors(dA, C),
                    Y: new Vector3().crossVectors(dB.clone().sub(a.d[i]), C),
                    P,
                    C,
                };
            });
        },
    };
}

/** `∫_{v0}^{v1}` of the column's area or flux element. The flux element is
 * linear in `v`, so its integral is exact. */
function integrateV(c: Column, v0: number, v1: number, measure: Measure): number {
    const span = v1 - v0;
    if (!(span > 0)) return 0;
    if (c.at) {
        let g = 0;
        for (let k = 0; k < GL_X.length; k++) {
            const el = c.at(v0 + span * GL_X[k]);
            g += GL_W[k] * (measure === 'area' ? el.area : el.flux);
        }
        return g * span;
    }
    if (measure === 'flux') return c.P.dot(c.X) * span + (c.P.dot(c.Y) * (v1 * v1 - v0 * v0)) / 2;
    let s = 0;
    const t = new Vector3();
    for (let g = 0; g < GL_X.length; g++) {
        t.copy(c.X).addScaledVector(c.Y, v0 + span * GL_X[g]);
        s += GL_W[g] * t.length();
    }
    return s * span;
}

type UV = [number, number];

/**
 * The measure over a region of the host's `(u, v)` domain: the unit square
 * when `poly` is `null`, else the inside of the closed polygon `poly`
 * (even-odd, `v` clamped to [0, 1]).
 */
function integrateRegion(host: RailHost, poly: readonly UV[] | null, measure: Measure, origin: Vector3): number {
    let total = 0;
    forEachSpan(host, poly, origin, (c, v0, v1, w) => { total += w * integrateV(c, v0, v1, measure); });
    return total;
}

/** The column samples of a region's moments: `w × ∫_{v0}^{v1}` by Gauss in
 * `v` (exact on an `S_v`-linear host: the integrands are polynomials in `v`
 * of degree 4 at most). */
function addColumnMoments(m: SurfaceMoments, c: Column, v0: number, v1: number, w: number): void {
    const span = v1 - v0;
    if (!(span > 0)) return;
    const n = new Vector3();
    const p = new Vector3();
    for (let g = 0; g < GL_X.length; g++) {
        const v = v0 + span * GL_X[g];
        const k = w * span * GL_W[g];
        if (c.at) {
            const el = c.at(v);
            if (el.point && el.dA) addMomentSample(m, el.point.x, el.point.y, el.point.z, el.dA.x * k, el.dA.y * k, el.dA.z * k, el.area * k);
            continue;
        }
        n.copy(c.X).addScaledVector(c.Y, v);
        p.copy(c.P).addScaledVector(c.C, v);
        addMomentVectors(m, p, n.multiplyScalar(k), n.length());
    }
}

/** A region's moments on a rail host (`poly` as in {@link integrateRegion}). */
function regionMoments(host: RailHost, poly: readonly UV[] | null, origin: Vector3): SurfaceMoments {
    const m = newMoments();
    forEachSpan(host, poly, origin, (c, v0, v1, w) => addColumnMoments(m, c, v0, v1, w));
    return m;
}

/**
 * Walk a region of the host's `(u, v)` domain (as {@link integrateRegion}
 * takes it) column by column: `visit(column, v0, v1, w)` for each span of
 * `v` inside the region at each Gauss node in `u`, `w` its `u` weight.
 */
function forEachSpan(
    host: RailHost, poly: readonly UV[] | null, origin: Vector3,
    visit: (c: Column, v0: number, v1: number, w: number) => void,
): void {
    const breaks = new Set<number>(poly ? poly.map(([u]) => u) : [0, 1]);
    addInnerBreaks(breaks, host.breaks);
    const sorted = [...breaks].sort((x, y) => x - y);
    if (sorted.length < 2) return;

    const us: number[] = [];
    const ws: number[] = [];
    const panelOf: number[] = [];
    const panels: [number, number][] = [];
    for (let i = 0; i + 1 < sorted.length; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        const n = Math.max(1, Math.ceil((b - a) * U_PANELS));
        for (let k = 0; k < n; k++) {
            const p0 = a + ((b - a) * k) / n;
            const p1 = a + ((b - a) * (k + 1)) / n;
            panels.push([p0, p1]);
            // A traced pre-image breaks the `u` range at every one of its
            // vertices, hundreds of panels each far narrower than
            // `1 / U_PANELS`: three Gauss points (exact to degree five)
            // integrate the smooth columns across such a sliver.
            const [gx, gw] = p1 - p0 < NARROW_PANEL ? [GL3_X, GL3_W] : [GL_X, GL_W];
            for (let g = 0; g < gx.length; g++) {
                us.push(p0 + (p1 - p0) * gx[g]);
                ws.push((p1 - p0) * gw[g]);
                panelOf.push(panels.length - 1);
            }
        }
    }
    const cols = host.columns(us, origin);

    // Edges spanning each panel (fixed within it: breaks are at every vertex).
    const edges: [UV, UV][] = [];
    if (poly) for (let i = 0; i < poly.length; i++) edges.push([poly[i], poly[(i + 1) % poly.length]]);
    // Each edge is filed under the panels whose middles it spans (the
    // middles ascend): a traced pre-image has hundreds of edges and as
    // many panels, too many to test every pair.
    const mids = panels.map(([p0, p1]) => (p0 + p1) / 2);
    const firstAbove = (x: number): number => {
        let lo = 0, hi = mids.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (mids[m] <= x) lo = m + 1; else hi = m; }
        return lo;
    };
    const active: [UV, UV][][] = panels.map(() => []);
    for (const e of edges) {
        const lo = Math.min(e[0][0], e[1][0]), hi = Math.max(e[0][0], e[1][0]);
        for (let k = firstAbove(lo); k < mids.length && mids[k] < hi; k++) active[k].push(e);
    }

    const vs: number[] = [];
    for (let i = 0; i < us.length; i++) {
        const u = us[i];
        if (!poly) {
            visit(cols[i], 0, 1, ws[i]);
        } else {
            vs.length = 0;
            for (const [a, b] of active[panelOf[i]]) {
                const t = (u - a[0]) / (b[0] - a[0]);
                vs.push(Math.min(1, Math.max(0, a[1] + t * (b[1] - a[1]))));
            }
            vs.sort((x, y) => x - y);
            for (let k = 0; k + 1 < vs.length; k += 2) visit(cols[i], vs[k], vs[k + 1], ws[i]);
        }
    }
}

/** The `developed-arc` radius when `edges` is one full developed circle at
 * `offset` (a self-loop, so a full sweep — validator rule 15(e)), else `null`. */
function developedDiscRadius(edges: readonly HalfEdge[], offset: number): number | null {
    if (edges.length !== 1 || !isSelfLoop(edges[0])) return null;
    const c = edges[0].curve;
    if (c.type !== 'surface-trim' || c.uvCurve.type !== 'developed-arc') return null;
    if ((c.offset ?? 0) !== offset) return null;
    return c.uvCurve.radius;
}

/** A loop's `(u, v)` pre-image on `host`: its boundary sampled on the model
 * (`density` × the base count per edge) and inverted, continuous across a
 * closed band's seam. `curved` reports whether any edge was sampled as a
 * curve in `(u, v)` (so the polygon only approximates the pre-image). */
function loopUV(
    mesh: HalfEdgeMesh, hostFace: Face, host: RailHost, edges: readonly HalfEdge[],
): { poly: UV[]; coarse: UV[]; curved: boolean } | null {
    // Traced at two densities, `2N` and `N` segments per edge: the coarse
    // samples are every other fine one (uniform in the edge's parameter),
    // so each point is projected once.
    const pts: Vector3[] = [];
    const inCoarse: boolean[] = [];
    let curved = false;
    for (const he of edges) {
        const trim = he.curve.type === 'surface-trim' ? he.curve : null;
        const straightInUV = trim?.hostFaceId === hostFace.id && trim.uvCurve.type === 'uv-line';
        if (!straightInUV) curved = true;
        const n = straightInUV ? 2 : 1 + 2 * (he.curve.type === 'line' ? LOOP_SAMPLES_CHORD : LOOP_SAMPLES_CURVED);
        const s = sampleHalfEdgeUniform(he, n, mesh);
        for (let k = 0; k + 1 < s.length; k++) { pts.push(s[k]); inCoarse.push(straightInUV || k % 2 === 0); }
    }
    if (pts.length < 3) return null;
    // Each point by the full search. (A step from the neighboring point
    // would be cheaper, but a host whose pairing covers the same points
    // twice, `S(u, v) = S(1 − u, v)`, would then trace the other sheet
    // from where the search picks this one: OCCT ZC6.)
    const raw: UV[] = [];
    for (const p of pts) {
        const r = projectPointToRuledUV(p, hostFace);
        if (!r) return null;
        raw.push([r.u, r.v]);
    }
    const unwrap = (uv: readonly UV[]): UV[] => {
        const out: UV[] = [];
        for (const [u0, v] of uv) {
            let u = u0;
            if (host.closed && out.length > 0) u += Math.round(out[out.length - 1][0] - u);
            out.push([u, v]);
        }
        return out;
    };
    const coarse = raw.filter((_, i) => inCoarse[i]);
    return { poly: unwrap(raw), coarse: coarse.length >= 3 ? unwrap(coarse) : [], curved };
}

/**
 * The measure inside one loop's pre-image. A pre-image with curved
 * sides is traced uniformly, so the polygon's error is `c/N² + O(1/N⁴)` in
 * the per-edge sample count `N`; one Richardson step between `N` and `2N`
 * cancels the leading term.
 */
function loopRegionMeasure(
    mesh: HalfEdgeMesh, hostFace: Face, host: RailHost, edges: readonly HalfEdge[], measure: Measure, origin: Vector3,
): number | null {
    const fine = loopUV(mesh, hostFace, host, edges);
    if (!fine) return null;
    const aFine = integrateRegion(host, fine.poly, measure, origin);
    if (!fine.curved || fine.coarse.length === 0) return aFine;
    return (4 * aFine - integrateRegion(host, fine.coarse, measure, origin)) / 3;
}

/**
 * A measure over a region on a rail host: the whole host less its holes
 * when `patch` is `null` (the host itself), else the patch's outer loop
 * less its inner loops, lifted by `offset`. Flux is taken on the host's
 * front side (`S_u × S_v`), which a patch shares with its host.
 */
function railRegionMeasure(
    mesh: HalfEdgeMesh, hostFace: Face, patch: Face | null, offset: number, measure: Measure, origin: Vector3,
): number | null {
    const host = railHost(mesh, hostFace, offset);
    if (!host) return null;
    const regionOf = (edges: readonly HalfEdge[]): number | null => {
        const r = developedDiscRadius(edges, offset);
        if (measure === 'area' && r !== null && offset === 0) return Math.PI * r * r;
        return loopRegionMeasure(mesh, hostFace, host, edges, measure, origin);
    };
    let area: number;
    const owner = patch ?? hostFace;
    if (patch) {
        const outer = regionOf(mesh.getFaceEdges(patch, 'outer'));
        if (outer === null) return null;
        area = outer;
    } else {
        area = integrateRegion(host, null, measure, origin);
    }
    for (let i = 0; i < owner.innerLoops.length; i++) {
        const hole = regionOf(innerLoopEdges(mesh, owner, i, 'FaceArea.railRegionMeasure'));
        if (hole === null) return null;
        area -= hole;
    }
    return measure === 'area' ? Math.max(0, area) : area;
}

function railRegionArea(mesh: HalfEdgeMesh, hostFace: Face, patch: Face | null, offset: number): number | null {
    const origin = hostFace.outerLoop?.vertex.position ?? new Vector3();
    return railRegionMeasure(mesh, hostFace, patch, offset, 'area', origin);
}

/** {@link loopRegionMeasure} for the moments: the same traced pre-images
 * and Richardson step. */
function loopRegionMoments(
    mesh: HalfEdgeMesh, hostFace: Face, host: RailHost, edges: readonly HalfEdge[], origin: Vector3,
): SurfaceMoments | null {
    const fine = loopUV(mesh, hostFace, host, edges);
    if (!fine) return null;
    const mFine = regionMoments(host, fine.poly, origin);
    if (!fine.curved || fine.coarse.length === 0) return mFine;
    return richardsonMoments(mFine, regionMoments(host, fine.coarse, origin));
}

/** {@link railRegionMeasure} for the moments, on the host's front side. */
function railRegionMoments(
    mesh: HalfEdgeMesh, hostFace: Face, patch: Face | null, offset: number, origin: Vector3,
): SurfaceMoments | null {
    const host = railHost(mesh, hostFace, offset);
    if (!host) return null;
    const owner = patch ?? hostFace;
    const m = patch ? loopRegionMoments(mesh, hostFace, host, mesh.getFaceEdges(patch, 'outer'), origin) : regionMoments(host, null, origin);
    if (!m) return null;
    for (let i = 0; i < owner.innerLoops.length; i++) {
        const hole = loopRegionMoments(mesh, hostFace, host, innerLoopEdges(mesh, owner, i, 'FaceArea.railRegionMoments'), origin);
        if (!hole) return null;
        axpyMoments(m, -1, hole);
    }
    return m;
}

// ─── Fallback ────────────────────────────────────────────────────────

/** `Σ (a − o) · (b − a) × (c − a) / 2` over the viewport's triangles. */
function triangleSumFlux(mesh: HalfEdgeMesh, face: Face, o: Vector3): number {
    let tris: number[] | null = null;
    try {
        tris = faceFillTriangles(mesh, face);
    } catch {
        return 0;
    }
    if (!tris) return 0;
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    let f = 0;
    for (let i = 0; i + 8 < tris.length; i += 9) {
        a.fromArray(tris, i).sub(o);
        b.fromArray(tris, i + 3).sub(o).sub(a);
        c.fromArray(tris, i + 6).sub(o).sub(a);
        f += a.dot(b.cross(c)) / 2;
    }
    return f;
}

/** Degree-4 symmetric quadrature on a triangle (6 points): barycentric
 * `(λ₁, λ₂)` and weight (the weights sum to 1). */
const TRI_QUAD: ReadonlyArray<readonly [number, number, number]> = (() => {
    const a1 = 0.445948490915965, w1 = 0.223381589678011;
    const a2 = 0.091576213509771, w2 = 0.109951743655322;
    return [
        [a1, a1, w1], [a1, 1 - 2 * a1, w1], [1 - 2 * a1, a1, w1],
        [a2, a2, w2], [a2, 1 - 2 * a2, w2], [1 - 2 * a2, a2, w2],
    ] as const;
})();

/** The moments of the viewport's triangles (exact on each flat triangle). */
function triangleMoments(mesh: HalfEdgeMesh, face: Face, o: Vector3): SurfaceMoments {
    const m = newMoments();
    let tris: number[] | null = null;
    try {
        tris = faceFillTriangles(mesh, face);
    } catch {
        return m;
    }
    if (!tris) return m;
    const a = new Vector3(), e1 = new Vector3(), e2 = new Vector3(), n = new Vector3(), p = new Vector3();
    for (let i = 0; i + 8 < tris.length; i += 9) {
        a.fromArray(tris, i).sub(o);
        e1.fromArray(tris, i + 3).sub(o).sub(a);
        e2.fromArray(tris, i + 6).sub(o).sub(a);
        n.crossVectors(e1, e2).multiplyScalar(0.5);
        const area = n.length();
        for (const [l1, l2, w] of TRI_QUAD) {
            p.copy(a).addScaledVector(e1, l1).addScaledVector(e2, l2);
            addMomentSample(m, p.x, p.y, p.z, n.x * w, n.y * w, n.z * w, area * w);
        }
    }
    return m;
}

function triangleSumArea(mesh: HalfEdgeMesh, face: Face): number {
    let tris: number[] | null = null;
    try {
        tris = faceFillTriangles(mesh, face);
    } catch {
        return 0;
    }
    if (!tris) return 0;
    let a = 0;
    for (let i = 0; i + 8 < tris.length; i += 9) {
        const ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2];
        const vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
        a += hypot3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    }
    return a;
}
