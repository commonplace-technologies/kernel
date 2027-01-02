/**
 * Splitting an STL mesh into regions, each lying on one fitted surface.
 *
 * 1. **Flat groups.** Triangles are grown into flat groups by region
 *   growing from the largest triangle not yet in one: a neighbor joins when
 *   its corners lie within the tolerance of the group's plane, which is
 *   fitted again by principal component analysis as the group grows. A
 *   curved face's tessellation falls apart into groups of one or two
 *   triangles (a quad of a cylinder's strip); a flat face is one group.
 * 2. **Curved regions.** Each group that meets another across a gentle
 *   bend (a smooth edge: the normals within 30°) seeds a region for the
 *   sphere, the cylinder, the cone and the torus in turn: the surface is
 *   fitted to the seed (the group and its smooth neighbors), then grown
 *   over smooth neighbors, a group joining when all its corners lie on the
 *   surface within the tolerance and its triangles face the way the
 *   surface does there, fitted again when needed. The kind that claims
 *   the most triangles wins; one of fewer than three groups is not taken
 *   (two flat strips meeting at an angle fit a cylinder as well as a
 *   fillet does), and neither is a cylinder of three strips with a middle
 *   one of another width. A flat strip whose corners happen to lie on the
 *   surface is not part of it: no facet may stand off the surface by more
 *   than the others show, and bands of one torus are stepped evenly.
 * 3. Every group left over is a flat region. One of one or two triangles
 *   that meets another leftover group across a smooth edge is counted as a
 *   facet of a surface no kind fitted. Flat regions that touch and lie in
 *   one plane become one. One of slivers lying on a curved neighbor (an
 *   ear cut off a rim) goes to that neighbor, and so does any smaller
 *   region every triangle of which lies on a larger curved neighbor and
 *   faces its way (a coarse fan of chords where a rim meets a box's edge).
 *
 * A vertex standing on a chord between two others (a T-junction closed by
 * splitting the coarser face's triangle) counts as on a surface where the
 * chord's ends are: the fit reads a face, not how its neighbor was sampled,
 * so one solid tessellated two ways segments the same way.
 * @internal
 */
import { heNext, triCentroid, triNormal, vertexAt, type StlMesh } from './stlMesh';
import { add, cross, dist, dot, eigenVector3, fitCircle2, len, reject, scale, sub, type V3 } from './stlMath';
import { fitSurface, type FitSample } from './stlFit';
import { sameSurface, signedDistance, surfaceNormal, type FitSurface, type FitSurfaceType } from './stlSurface';
import { STL_CHORD_SAG_MAX, STL_ESTIMATE_REACH, STL_FACET_SAG_MAX, STL_TURNED_AXIS_REL, STL_NORMAL_AGREEMENT, STL_REFIT_REACH, STL_RESIDUAL_FLOOR, STL_RESIDUAL_RATIO, STL_SLIVER_WIDTH, STL_SMOOTH_COS, STL_STEP_SPREAD } from '@commonplace-technologies/kernel/internal';
import { libm } from '@commonplace-technologies/kernel/internal';
import { maxOf, pushAll } from '@commonplace-technologies/kernel/internal';

/**

 * One region: its triangles and the surface they lie on.

 * @internal

 */
export interface StlRegion {
    tris: number[];
    surface: FitSurface;
    /** +1 when the mesh's triangles face the way the surface's normal points, −1 when they face against it. */
    sense: 1 | -1;
    /** A flat region in a smooth patch no surface kind fitted. */
    facet: boolean;
}

/** @internal */
export interface StlSegmentation {
    regions: StlRegion[];
    /** Region of each triangle. */
    regionOf: Int32Array;
    /** The flat group of each triangle and each group's plane: what a curved region falls back to. */
    flat: { of: Int32Array; plane: FitSurface[] };
}

const CURVED_KINDS: Exclude<FitSurfaceType, 'plane'>[] = ['sphere', 'cylinder', 'cone', 'torus'];

/** How tightly a curved surface bends: a sphere's or cylinder's radius, a torus's tube; none for a cone. */
function radiusOf(s: FitSurface): number {
    return s.type === 'sphere' || s.type === 'cylinder' ? s.radius : s.type === 'torus' ? s.minor : 0;
}

/** The parameters of each kind of surface: a center, an axis, a point on it, sizes and an angle. */
const SURFACE_PARAMETERS: Record<Exclude<FitSurfaceType, 'plane'>, number> = { sphere: 4, cylinder: 5, cone: 6, torus: 7 };

/** The fewest flat groups a curved region is taken with. */
const MIN_CURVED_GROUPS = 3;

/**
 * The largest share of a curved region's area one flat group may hold. A
 * tessellated curved face is cut in steps of like size; a wide flat wall
 * with a sliver on each side lies on a circle too (any symmetric three do),
 * and is a plane beside two other faces.
 */
const MAX_GROUP_SHARE = 0.5;

/** The most runs of three groups tried from one seed, after its neighborhoods fail. */
const MAX_CHAIN_SEEDS = 6;

/** @internal */
export function segmentStl(m: StlMesh, tol: number, size: number): StlSegmentation {
    const steps = segmentStlSteps(m, tol, size);
    for (;;) {
        const next = steps.next();
        if (next.done) return next.value;
    }
}

/**
 * {@link segmentStl} a step at a time: it yields how many of its flat
 * groups it has tried as seeds of curved regions, of how many, so that a
 * reader can report where the fit stands and stop it between seeds.
 * @internal
 */
export function* segmentStlSteps(m: StlMesh, tol: number, size: number): Generator<{ done: number; total: number }, StlSegmentation, void> {
    const groups = flatGroups(m, tol);
    const nG = groups.list.length;
    const chordal = chordalVertices(m, tol);
    /**
     * Whether corner `v` lies on the surface to `within`, or stands on a chord
     * whose ends do (a T-junction's point, off the surface by the chord's sag).
     */
    const onSurface = (surf: FitSurface, v: number, within: number): boolean => {
        if (Math.abs(signedDistance(surf, vertexAt(m, v))) <= within) return true;
        const ends = chordal.get(v);
        return ends !== undefined && ends.every((e) => Math.abs(signedDistance(surf, vertexAt(m, e))) <= within);
    };
    // Group adjacency across smooth edges.
    const smooth: Set<number>[] = Array.from({ length: nG }, () => new Set<number>());
    for (let h = 0; h < 3 * m.nT; h++) {
        const tw = m.twin[h];
        if (tw < 0) continue;
        const a = groups.of[Math.floor(h / 3)], b = groups.of[Math.floor(tw / 3)];
        if (a === b) continue;
        if (dot(groups.normal[a], groups.normal[b]) >= STL_SMOOTH_COS) { smooth[a].add(b); smooth[b].add(a); }
    }
    // A sliver's normal says little where its width is no more than its long side's sag off the surface: the
    // plane through three corners nearly in a line can tilt anywhere about that side. Each triangle's width
    // (its least altitude) and its long side's midpoint, for the check against a surface.
    const width = new Float64Array(m.nT);
    const longMid: V3[] = new Array(m.nT);
    for (let t = 0; t < m.nT; t++) {
        let longest = 0, k0 = 0;
        for (let k = 0; k < 3; k++) {
            const d = dist(vertexAt(m, m.tri[3 * t + k]), vertexAt(m, m.tri[3 * t + (k + 1) % 3]));
            if (d > longest) { longest = d; k0 = k; }
        }
        width[t] = longest > 0 ? 2 * m.area[t] / longest : 0;
        longMid[t] = scale(add(vertexAt(m, m.tri[3 * t + k0]), vertexAt(m, m.tri[3 * t + (k0 + 1) % 3])), 0.5);
    }
    const sliver = (surf: FitSurface, t: number) => width[t] <= STL_SLIVER_WIDTH * (Math.abs(signedDistance(surf, longMid[t])) + tol);
    const claimed = new Int32Array(nG).fill(-1);
    const regions: StlRegion[] = [];
    const groupVertices = groups.list.map((tris) => uniqueVertices(m, tris));
    /**
     * The groups' corners, centroids, normals and areas, to fit a surface to.
     * Refitting `near` a surface, a corner that stands on a chord off it is
     * left out (it would pull the surface off the others).
     */
    const sampleOf = (gs: Iterable<number>, near?: FitSurface): FitSample => {
        const s: FitSample = { points: [], centroids: [], normals: [], areas: [] };
        const seen = new Set<number>();
        for (const g of gs) {
            for (const v of groupVertices[g]) {
                if (seen.has(v)) continue;
                seen.add(v);
                if (!near || !chordal.has(v) || Math.abs(signedDistance(near, vertexAt(m, v))) <= tol) s.points.push(vertexAt(m, v));
            }
            for (const t of groups.list[g]) { s.centroids.push(triCentroid(m, t)); s.normals.push(triNormal(m, t)); s.areas.push(m.area[t]); }
        }
        return s;
    };
    const facing = (surf: FitSurface, gs: Iterable<number>): 1 | -1 | 0 => {
        let sign = 0, slivers = 0;
        for (const g of gs) for (const t of groups.list[g]) {
            if (sliver(surf, t)) { slivers++; continue; }
            const c = dot(triNormal(m, t), surfaceNormal(surf, triCentroid(m, t)));
            if (Math.abs(c) < STL_NORMAL_AGREEMENT) return 0;
            const s = c > 0 ? 1 : -1;
            if (sign === 0) sign = s; else if (s !== sign) return 0;
        }
        if (sign === 0 && slivers) {
            // Slivers alone: the way most of their area faces.
            let w = 0;
            for (const g of gs) for (const t of groups.list[g]) w += m.area[t] * dot(triNormal(m, t), surfaceNormal(surf, triCentroid(m, t)));
            sign = w > 0 ? 1 : w < 0 ? -1 : 0;
        }
        return sign as 1 | -1 | 0;
    };
    const fits = (surf: FitSurface | null, gs: number[]): surf is FitSurface => {
        if (!surf) return false;
        for (const g of gs) for (const v of groupVertices[g]) if (!onSurface(surf, v, tol)) return false;
        return facing(surf, gs) !== 0 && !turnsTooFar(surf, gs);
    };

    for (let seed = 0; seed < nG; seed++) {
        yield { done: seed, total: nG };
        if (claimed[seed] >= 0 || smooth[seed].size === 0) continue;
        type Reading = { groups: number[]; surface: FitSurface; tris: number; sag: number; rms: number };
        let best: Reading | null = null;
        let cylinder: Reading | null = null;
        const free = [...smooth[seed]].filter((g) => claimed[g] < 0);
        if (!free.length) continue;
        for (const kind of CURVED_KINDS) {
            // The torus, the dearest kind to fit, comes last, and is not tried once another kind reads the seed's
            // whole neighborhood to the file's rounding: on a torus's tessellation one kind reads one ring at most,
            // and a neighborhood holds more than one ring.
            const settled = best;
            if (kind === 'torus' && settled && settled.rms <= STL_RESIDUAL_FLOOR * tol && free.every((g) => settled.groups.includes(g))) break;
            // Runs through the seed for the kinds a fillet at a miter takes; wider rings for a torus, whose
            // estimate wants more of its turn.
            const seeds = [[seed, ...free], ring(seed, 2), ...(kind === 'torus' ? [ring(seed, 3)] : []), ...(kind === 'cylinder' || kind === 'cone' ? chains(seed, free) : [])];
            for (const gs of seeds) {
                const sample = sampleOf(gs);
                const surf = fitSurface(kind, sample, size, undefined, Math.max(STL_REFIT_REACH * tol, STL_ESTIMATE_REACH * extent(sample.points)));
                if (!fits(surf, gs)) continue;
                const grown = grow(gs, surf);
                if (turnsTooFar(grown.surface, grown.groups)) continue;
                // Slivers alone (ears cut off a rim, every corner on the rim's curve) lie on many a surface through that
                // curve: no reading of them is evidence. They go to the face beside them after.
                if (grown.groups.every((g) => groups.list[g].every((t) => sliver(grown.surface, t)))) continue;
                // As many corners as the surface has parameters lie on it whatever they are: a reading is evidence
                // only past that count.
                if (sampleOf(grown.groups).points.length <= SURFACE_PARAMETERS[kind]) continue;
                // A bend wider than the whole model is facets a hair off one plane: where it meets them its edges
                // cross at a glancing angle and wander along them.
                if (radiusOf(grown.surface) > size) continue;
                const tris = grown.groups.reduce((n, g) => n + groups.list[g].length, 0);
                const sag = sagOf(grown.surface, grown.groups);
                const rms = Math.max(residual(grown.surface, grown.groups), STL_RESIDUAL_FLOOR * tol);
                if (!best || better({ tris, sag, rms }, best)) best = { ...grown, tris, sag, rms };
                if (kind === 'cylinder' && (!cylinder || better({ tris, sag, rms }, cylinder))) cylinder = { ...grown, tris, sag, rms };
                // A reading to the file's rounding, or one that takes in the seed's whole neighborhood, ends the
                // search for this kind; another may be a wrong surface through a mixed neighborhood, and the next
                // seed may hold one surface only.
                const taken = new Set(grown.groups);
                if (rms <= STL_RESIDUAL_FLOOR * tol || free.every((g) => taken.has(g))) break;
            }
        }
        // A cone turned a hair from a cylinder fits a cylinder's facets as well, by the one more parameter it has: it is
        // taken only where it reads clearly closer or more, else the same wall reads as one kind one time and the
        // other the next.
        if (best?.surface.type === 'cone' && cylinder && cylinder.tris >= best.tris && !(best.rms * STL_RESIDUAL_RATIO < cylinder.rms)) best = cylinder;
        if (!best || best.groups.length < MIN_CURVED_GROUPS || dominated(best.groups) || threeUnevenStrips(best.surface, best.groups)) continue;
        const sense = facing(best.surface, best.groups);
        if (!sense) continue;
        const r = regions.length;
        for (const g of best.groups) claimed[g] = r;
        regions.push({ tris: best.groups.flatMap((g) => groups.list[g]), surface: best.surface, sense, facet: false });
    }

    /**
     * Whether a cylinder is read from three flat strips, the outer two alike
     * and the middle one not: their four edges are the corners of an
     * isosceles trapezoid, which always lie on one circle, so the fit is no
     * evidence of a curve. A tessellated arc has even strips, or an odd one
     * at its end.
     */
    function threeUnevenStrips(surf: FitSurface, gs: number[]): boolean {
        if (surf.type !== 'cylinder') return false;
        const pts = sampleOf(gs).points.map((p) => reject(sub(p, surf.origin), surf.axis));
        const rows: V3[] = [];
        for (const p of pts) if (!rows.some((q) => dist(p, q) <= STL_REFIT_REACH * tol)) { rows.push(p); if (rows.length > 4) return false; }
        if (rows.length !== 4) return false;
        // Along the arc: from the end farthest from the others' middle, each next the nearest left.
        const far = rows.map((p) => Math.max(...rows.map((q) => dist(p, q))));
        const line = [rows.splice(far.indexOf(Math.max(...far)), 1)[0]];
        while (rows.length) { const last = line[line.length - 1]; rows.sort((p, q) => dist(p, last) - dist(q, last)); line.push(rows.shift()!); }
        const [a, b, c] = [0, 1, 2].map((k) => dist(line[k], line[k + 1]));
        return Math.abs(a - c) <= STL_REFIT_REACH * tol && Math.abs(b - (a + c) / 2) > STL_REFIT_REACH * tol;
    }

    /**
     * Three groups in a row through the seed: where faces meet at a miter
     * (a fillet turning a corner), the seed's neighbors lie on more than one
     * surface and only a run of them lies on one. A run turns one way: each
     * step's change of normal goes on in the direction of the last.
     */
    function chains(g: number, free: number[]): number[][] {
        const N = groups.normal;
        const turn = (a: number, b: number) => sub(N[b], N[a]);
        const out: number[][] = [];
        for (const n of free) {
            const d = turn(g, n);
            let next = -1, bestCos = 0;
            for (const n2 of smooth[n]) {
                if (n2 === g || claimed[n2] >= 0 || smooth[g].has(n2)) continue;
                const e = turn(n, n2), le = Math.sqrt(dot(e, e)), ld = Math.sqrt(dot(d, d));
                const c = le > 0 && ld > 0 ? dot(e, d) / (le * ld) : 0;
                if (c > bestCos) { bestCos = c; next = n2; }
            }
            if (next >= 0) out.push([g, n, next]);
        }
        for (let i = 0; i < free.length; i++) for (let j = i + 1; j < free.length; j++) {
            if (dot(turn(free[i], g), turn(g, free[j])) > 0) out.push([free[i], g, free[j]]);
        }
        return out.slice(0, MAX_CHAIN_SEEDS);
    }

    /**
     * Whether one reading of a seed beats another: the one whose corners lie
     * far closer to its surface (a true surface fits to the file's rounding,
     * a wrong one only to the tolerance: a torus through the flat ends of six
     * fillets round a hexagonal boss), else the one with more triangles, else
     * the one whose triangles' insides stand closer to it.
     */
    function better(a: { tris: number; sag: number; rms: number }, b: { tris: number; sag: number; rms: number }): boolean {
        if (a.rms * STL_RESIDUAL_RATIO < b.rms) return true;
        if (b.rms * STL_RESIDUAL_RATIO < a.rms) return false;
        return a.tris > b.tris || (a.tris === b.tris && a.sag < b.sag);
    }

    /** The root mean square distance of the groups' corners from the surface. */
    function residual(surf: FitSurface, gs: number[]): number {
        let sum = 0, n = 0;
        for (const g of gs) for (const v of groupVertices[g]) {
            const d = signedDistance(surf, vertexAt(m, v));
            if (Math.abs(d) <= tol || !chordal.has(v)) { sum += d ** 2; n++; }
        }
        return n ? Math.sqrt(sum / n) : 0;
    }

    function dominated(gs: number[]): boolean {
        const areas = gs.map((g) => groups.list[g].reduce((a, t) => a + m.area[t], 0));
        return maxOf(areas) > MAX_GROUP_SHARE * areas.reduce((a, b) => a + b, 0);
    }

    /** The unclaimed groups within `k` smooth steps of `g`. */
    function ring(g: number, k: number): number[] {
        const seen = new Set([g]);
        let front = [g];
        for (let i = 0; i < k; i++) {
            const next: number[] = [];
            for (const f of front) for (const n of smooth[f]) if (!seen.has(n) && claimed[n] < 0) { seen.add(n); next.push(n); }
            front = next;
        }
        return [...seen];
    }

    /**
     * How far the triangles' insides stand off the surface (area-weighted, at
     * edge midpoints and centroids): vertices alone cannot tell a cylinder's
     * one band of quads from the sphere through its two rims, but a ruling
     * the tessellation drew straight lies on the cylinder and not the sphere.
     */
    function sagOf(surf: FitSurface, gs: number[]): number {
        let sag = 0;
        for (const g of gs) for (const t of groups.list[g]) {
            const p = [0, 1, 2].map((k) => vertexAt(m, m.tri[3 * t + k]));
            const probes = [triCentroid(m, t), ...[0, 1, 2].map((k) => scale(add(p[k], p[(k + 1) % 3]), 0.5))];
            for (const q of probes) sag += m.area[t] * Math.abs(signedDistance(surf, q));
        }
        return sag;
    }

    /**
     * Whether a side of a triangle would cut across more of the surface than
     * a tessellation draws in one step: through its two ends a sphere or a
     * torus lies on many a band of straight quads, bulging far out between
     * its rims where the quads' own surface does not.
     */
    function turnsTooFar(surf: FitSurface, gs: number[]): boolean {
        for (const g of gs) for (const t of groups.list[g]) if (cutsAcross(surf, t)) return true;
        return false;
    }

    function cutsAcross(surf: FitSurface, t: number): boolean {
        for (let k = 0; k < 3; k++) {
            const a = vertexAt(m, m.tri[3 * t + k]), b = vertexAt(m, m.tri[3 * t + (k + 1) % 3]);
            if (Math.abs(signedDistance(surf, scale(add(a, b), 0.5))) > STL_FACET_SAG_MAX * dist(a, b) + tol) return true;
        }
        return false;
    }

    /**
     * Touching curved regions turned about one axis (a torus or sphere
     * drawn in rings is a run of cone bands: the straight quads between two
     * of its parallels lie on a cone exactly, which a seed's few groups fit
     * better than the torus) become one torus or sphere where their union
     * fits it. The estimate is the meridian's circle: about the axis, each
     * corner's distance from it and height along it lie on the circle the
     * torus turns.
     */
    function mergeTurnedBands(): void {
        const axisOf = (f: FitSurface): { o: V3; a: V3 } | null =>
            f.type === 'cylinder' ? { o: f.origin, a: f.axis } : f.type === 'cone' ? { o: f.apex, a: f.axis } : f.type === 'torus' ? { o: f.center, a: f.axis } : null;
        const sameAxis = (x: { o: V3; a: V3 }, y: { o: V3; a: V3 }) =>
            len(cross(x.a, y.a)) <= STL_TURNED_AXIS_REL && len(reject(sub(y.o, x.o), x.a)) <= STL_TURNED_AXIS_REL * size;
        const vertsOf = (tris: number[]) => uniqueVertices(m, tris);
        // Whether a triangle spans a wider step round the meridian circle than a curve's facets turn, among steps much
        // narrower: a flat wall between two chamfers or fillets. The rims of a wall and of two like chamfers beside it
        // are four rows on one circle whatever their sizes, so the fit is no evidence there. Even wide steps are a
        // coarsely drawn tube.
        const unevenSteps = (surf: FitSurface, ax: { o: V3; a: V3 }, tris: number[]): boolean => {
            const center = (surf as { center: V3 }).center, major = surf.type === 'torus' ? surf.major : 0;
            const angle = (v: number) => { const d = sub(vertexAt(m, v), center); return libm.atan2(dot(d, ax.a), len(reject(d, ax.a)) - major); };
            let widest = 0, narrowest = Infinity;
            for (const t of tris) {
                const w = [0, 1, 2].map((k) => angle(m.tri[3 * t + k]));
                const step = Math.max(...w.map((x, k) => { const d = Math.abs(x - w[(k + 1) % 3]); return Math.min(d, 2 * Math.PI - d); }));
                widest = Math.max(widest, step); narrowest = Math.min(narrowest, step);
            }
            return widest <= Math.PI && libm.cos(widest) < STL_SMOOTH_COS && widest > STL_STEP_SPREAD * narrowest;
        };
        const unionFit = (parts: StlRegion[], ax: { o: V3; a: V3 }): { surface: FitSurface; sense: 1 | -1 } | null => {
            const tris = parts.flatMap((r) => r.tris);
            const pts = vertsOf(tris).map((v) => vertexAt(m, v));
            const rho = pts.map((p) => len(reject(sub(p, ax.o), ax.a))), h = pts.map((p) => dot(sub(p, ax.o), ax.a));
            // The meridian's circle wants more than three of its points (rows of the rings) to be told from another:
            // through three, one band beside a straight wall's two rims, any circle passes.
            const rows: [number, number][] = [];
            for (let i = 0; i < pts.length && rows.length < 4; i++) if (!rows.some(([x, y]) => Math.abs(x - rho[i]) <= STL_REFIT_REACH * tol && Math.abs(y - h[i]) <= STL_REFIT_REACH * tol)) rows.push([rho[i], h[i]]);
            if (rows.length < 4) return null;
            const circle = fitCircle2(rho, h);
            if (!circle) return null;
            const center = add(ax.o, scale(ax.a, circle.cy));
            const sample: FitSample = { points: pts, centroids: tris.map((t) => triCentroid(m, t)), normals: tris.map((t) => triNormal(m, t)), areas: tris.map((t) => m.area[t]) };
            const starts: FitSurface[] = circle.cx > circle.r ? [{ type: 'torus', center, axis: ax.a, major: circle.cx, minor: circle.r }] : [];
            if (Math.abs(circle.cx) <= tol) starts.push({ type: 'sphere', center, radius: circle.r });
            for (const start of starts) {
                const surf = fitSurface(start.type, sample, size, start);
                if (!surf || pts.some((p) => Math.abs(signedDistance(surf, p)) > tol)) continue;
                // Still turned about that axis: a refinement free to tip it can bend a long cylinder into a wide torus.
                // And no wider than the model: a meridian circle wider than that is a straight wall's line.
                const kept = surf.type === 'torus' ? sameAxis(ax, { o: surf.center, a: surf.axis }) && surf.minor <= size
                    : surf.type === 'sphere' && len(reject(sub(surf.center, ax.o), ax.a)) <= STL_TURNED_AXIS_REL * size && surf.radius <= size;
                if (!kept) continue;
                let sign = 0, bad = false;
                for (const t of tris) {
                    if (sliver(surf, t)) continue;
                    const c = dot(triNormal(m, t), surfaceNormal(surf, triCentroid(m, t)));
                    const sg = c > 0 ? 1 : -1;
                    if (Math.abs(c) < STL_NORMAL_AGREEMENT || (sign && sg !== sign)) { bad = true; break; }
                    sign = sg;
                }
                if (bad || !sign) continue;
                const far = tris.some((t) => [0, 1, 2].some((k) => {
                    const a = vertexAt(m, m.tri[3 * t + k]), b = vertexAt(m, m.tri[3 * t + (k + 1) % 3]);
                    return Math.abs(signedDistance(surf, scale(add(a, b), 0.5))) > STL_CHORD_SAG_MAX * dist(a, b) + tol;
                }));
                if (!far && !unevenSteps(surf, ax, tris)) return { surface: surf, sense: sign as 1 | -1 };
            }
            return null;
        };
        const neighbors = (i: number): number[] => {
            const out = new Set<number>();
            for (const t of regions[i].tris) for (let k = 0; k < 3; k++) {
                const o = m.twin[3 * t + k];
                if (o >= 0 && owner[Math.floor(o / 3)] >= 0 && owner[Math.floor(o / 3)] !== i) out.add(owner[Math.floor(o / 3)]);
            }
            return [...out];
        };
        // The axis two regions are turned about together, or null. A sphere has no axis of its own: its
        // neighbor's, through its center.
        const commonAxis = (A: StlRegion, B: StlRegion): { o: V3; a: V3 } | null => {
            const xa = axisOf(A.surface), xb = axisOf(B.surface);
            if (xa && xb) return sameAxis(xa, xb) ? xa : null;
            if (xa && B.surface.type === 'sphere') return len(reject(sub(B.surface.center, xa.o), xa.a)) <= STL_TURNED_AXIS_REL * size ? xa : null;
            if (xb && A.surface.type === 'sphere') return len(reject(sub(A.surface.center, xb.o), xb.a)) <= STL_TURNED_AXIS_REL * size ? xb : null;
            return null;
        };
        const curved = (i: number) => regions[i].tris.length > 0 && regions[i].surface.type !== 'plane';
        for (let merged = true; merged;) {
            merged = false;
            for (let a = 0; a < regions.length && !merged; a++) {
                if (!curved(a)) continue;
                const A = regions[a];
                // A neighbor on the same axis, and where the two alone are three rows, a third beside either.
                const tries: number[][] = [];
                for (const b of neighbors(a)) {
                    if (!curved(b) || !commonAxis(A, regions[b])) continue;
                    tries.push([b]);
                    for (const c of new Set([...neighbors(a), ...neighbors(b)])) if (c !== a && c !== b && curved(c) && commonAxis(A, regions[c])) tries.push([b, c]);
                }
                for (const others of tries) {
                    const ax = commonAxis(A, regions[others[0]])!;
                    const fit = unionFit([A, ...others.map((o) => regions[o])], ax);
                    if (!fit) continue;
                    for (const o of others) { for (const t of regions[o].tris) owner[t] = a; pushAll(A.tris, regions[o].tris); regions[o].tris = []; }
                    A.surface = fit.surface; A.sense = fit.sense;
                    merged = true;
                    break;
                }
            }
        }
    }

    function nearSurface(surf: FitSurface, g: number): boolean {
        for (const v of groupVertices[g]) if (!onSurface(surf, v, STL_REFIT_REACH * tol)) return false;
        return true;
    }

    function grow(start: number[], first: FitSurface): { groups: number[]; surface: FitSurface } {
        const inRegion = new Set(start);
        const turnedAway = new Set<number>();
        let surf = first;
        let lastFit = inRegion.size;
        const queue = start.flatMap((g) => [...smooth[g]]);
        while (queue.length) {
            const h = queue.shift()!;
            if (inRegion.has(h) || claimed[h] >= 0) continue;
            let ok = fits(surf, [h]);
            // Fitted again only when the group is near: a fit grown from a few groups drifts by a hair, a neighbor on
            // another surface stands off by far more. A group a refit has already turned away is not tried again
            // until the surface changes.
            if (!ok && !turnedAway.has(h) && nearSurface(surf, h)) {
                const all = [...inRegion, h];
                const refit = fitSurface(surf.type, sampleOf(all, surf), size, surf);
                if (fits(refit, all)) { surf = refit; ok = true; turnedAway.clear(); } else turnedAway.add(h);
            }
            if (!ok) continue;
            inRegion.add(h);
            // Fitted again each time the region doubles, so the surface follows the region rather than its seed.
            if (inRegion.size >= 2 * lastFit) {
                lastFit = inRegion.size;
                const refit = fitSurface(surf.type, sampleOf(inRegion, surf), size, surf);
                if (fits(refit, [...inRegion])) { surf = refit; turnedAway.clear(); }
            }
            for (const n of smooth[h]) if (!inRegion.has(n) && claimed[n] < 0) queue.push(n);
        }
        const last = fitSurface(surf.type, sampleOf(inRegion, surf), size, surf);
        if (fits(last, [...inRegion])) surf = last;
        return { groups: [...inRegion], surface: surf };
    }

    // Curved regions on one surface (grown from two seeds) that touch become one; a face is one connected piece,
    // so two patches of one cylinder that do not touch stay two faces.
    const owner = new Int32Array(m.nT).fill(-1);
    regions.forEach((r, i) => { for (const t of r.tris) owner[t] = i; });
    const touches = (A: StlRegion, b: number) => A.tris.some((t) => [0, 1, 2].some((k) => { const o = m.twin[3 * t + k]; return o >= 0 && owner[Math.floor(o / 3)] === b; }));
    for (let merged = true; merged;) {
        merged = false;
        for (let a = 0; a < regions.length; a++) for (let b = a + 1; b < regions.length; b++) {
            const A = regions[a], B = regions[b];
            if (!A.tris.length || !B.tris.length || A.sense !== B.sense || !sameSurface(A.surface, B.surface, tol, size) || !touches(B, a)) continue;
            for (const t of B.tris) owner[t] = a;
            pushAll(A.tris, B.tris); B.tris = []; merged = true;
        }
    }
    mergeTurnedBands();
    const kept = regions.filter((r) => r.tris.length);
    const regionOf = new Int32Array(m.nT).fill(-1);
    kept.forEach((r, i) => { for (const t of r.tris) regionOf[t] = i; });
    // A flat group left over that straddles curved faces (two thin triangles either side of a fillet's tangent edge,
    // nearly in one plane) is shared out triangle by triangle, each to a curved neighbor whose surface holds its
    // corners and that it faces with; only when every triangle finds one, so a real flat face keeps its triangles.
    // A triangle whose side spans more of the surface than a facet does is a flat wall whose corners happen to lie on
    // it, unless it stands off it no farther than the region's own triangles do (a scrap of a fine tessellation).
    const middles = (t: number) => [0, 1, 2].map((k) => scale(add(vertexAt(m, m.tri[3 * t + k]), vertexAt(m, m.tri[3 * t + (k + 1) % 3])), 0.5));
    // Past its own corners: one standing on a neighbor's chord (`chordal`) is off the surface already.
    const standsOff = (surf: FitSurface, t: number) => Math.max(...middles(t).map((q) => Math.abs(signedDistance(surf, q))))
        - Math.max(...[0, 1, 2].map((k) => Math.abs(signedDistance(surf, vertexAt(m, m.tri[3 * t + k])))));
    const drawnSag = kept.map((r) => r.tris.reduce((s, t) => Math.max(s, standsOff(r.surface, t)), 0));
    const holds = (r: number, t: number) => {
        const R = kept[r];
        return [0, 1, 2].every((k) => onSurface(R.surface, m.tri[3 * t + k], tol)) && (!cutsAcross(R.surface, t) || standsOff(R.surface, t) <= drawnSag[r] + tol)
            && R.sense * dot(triNormal(m, t), surfaceNormal(R.surface, triCentroid(m, t))) > 0;
    };
    for (let g = 0; g < nG; g++) {
        const tris = groups.list[g];
        if (regionOf[tris[0]] >= 0 || ![...smooth[g]].some((n) => regionOf[groups.list[n][0]] >= 0)) continue;
        const to = new Map<number, number>();
        for (let grew = true; grew;) {
            grew = false;
            for (const t of tris) {
                if (to.has(t)) continue;
                for (let k = 0; k < 3 && !to.has(t); k++) {
                    const o = m.twin[3 * t + k];
                    if (o < 0) continue;
                    const n = Math.floor(o / 3), r = regionOf[n] >= 0 ? regionOf[n] : to.get(n);
                    if (r !== undefined && r >= 0 && holds(r, t)) { to.set(t, r); grew = true; }
                }
            }
        }
        if (to.size !== tris.length) continue;
        for (const [t, r] of to) { kept[r].tris.push(t); regionOf[t] = r; }
    }
    for (let g = 0; g < nG; g++) {
        if (regionOf[groups.list[g][0]] >= 0) continue;
        const facet = groups.list[g].length <= 2 && [...smooth[g]].some((n) => regionOf[groups.list[n][0]] < 0);
        const i = kept.length;
        kept.push({ tris: groups.list[g], surface: groups.plane[g], sense: 1, facet });
        for (const t of groups.list[g]) regionOf[t] = i;
    }
    // Flat regions that touch and lie in one plane to the tolerance are one face: growing a group from its largest
    // triangle, the plane it follows can tilt by a hair and leave the rest of a face (a cap tilted off the face
    // around it by less than the tolerance across its width) to a second group.
    const planeOf = (tris: number[]): FitSurface | null => {
        const sample: FitSample = { points: uniqueVertices(m, tris).map((v) => vertexAt(m, v)), centroids: [], normals: [], areas: [] };
        for (const t of tris) { sample.centroids.push(triCentroid(m, t)); sample.normals.push(triNormal(m, t)); sample.areas.push(m.area[t]); }
        return fitSurface('plane', sample, size);
    };
    let joined = false;
    for (let merged = true; merged;) {
        merged = false;
        for (let a = 0; a < kept.length && !merged; a++) {
            const A = kept[a];
            if (A.surface.type !== 'plane' || A.facet || !A.tris.length) continue;
            const next = new Set<number>();
            for (const t of A.tris) for (let k = 0; k < 3; k++) {
                const o = m.twin[3 * t + k], x = o < 0 ? -1 : regionOf[Math.floor(o / 3)];
                if (x > a && kept[x].surface.type === 'plane' && !kept[x].facet && kept[x].tris.length) next.add(x);
            }
            for (const b of next) {
                const B = kept[b];
                if (dot((A.surface as { normal: V3 }).normal, (B.surface as { normal: V3 }).normal) <= 0) continue;
                const both = [...A.tris, ...B.tris];
                const plane = planeOf(both);
                if (!plane || !uniqueVertices(m, both).every((v) => Math.abs(signedDistance(plane, vertexAt(m, v))) <= tol)) continue;
                A.tris = both; A.surface = plane; B.tris = [];
                for (const t of both) regionOf[t] = a;
                merged = joined = true;
                break;
            }
        }
    }
    // A region of needles alone (triangles no wider than the tolerance, their corners all but in a line: a
    // T-junction filled in) is no face: each goes to the region across its long side, whose edge it then is.
    const side = (t: number, k: number) => dist(vertexAt(m, m.tri[3 * t + k]), vertexAt(m, m.tri[3 * t + (k + 1) % 3]));
    const needles = kept.map((r) => r.surface.type === 'plane' && r.tris.every((t) => width[t] <= tol));
    let gone = joined;
    for (let moved = true; moved;) moved = kept.some((r, i) => {
        if (!needles[i] || !r.tris.length) return false;
        const to = r.tris.map((t) => {
            const sides = [0, 1, 2].sort((p, q) => side(t, q) - side(t, p));
            // Across its long side; where that is a needle too (two in a line, back to back), across a short one.
            for (const k of sides) {
                const o = m.twin[3 * t + k], x = o < 0 ? -1 : regionOf[Math.floor(o / 3)];
                if (x >= 0 && x !== i && !needles[x]) return x;
            }
            return -1;
        });
        if (to.some((x) => x < 0)) return false;
        r.tris.forEach((t, k) => { kept[to[k]].tris.push(t); regionOf[t] = to[k]; });
        r.tris = [];
        gone = true;
        return true;
    });
    // A region every triangle of which lies on a larger curved neighbor's surface, facing it as that neighbor's own
    // do, is a piece of that neighbor drawn coarser than the rest: a fan of long chords near where a rim meets a
    // box's edge, each triangle turned too far from the next for its group to join the neighbor across a smooth
    // edge, which a cone or a plane fits on its own the next time the same face is drawn otherwise.
    // Where a flat face's outline meets a curved one, the writer may set the outline's point on a chord of the
    // curved face's tessellation, off its surface by that chord's sag. Such a point, in the plane of a flat region
    // it bounds, counts as on the curved surface when it stands off it no farther than the chord points the file
    // shows elsewhere on that surface do.
    const chordSag = new Map<number, number>();
    const sagOn = (x: number): number => {
        let s = chordSag.get(x);
        if (s === undefined) {
            s = tol;
            for (const v of uniqueVertices(m, kept[x].tris)) if (chordal.has(v) && onSurface(kept[x].surface, v, tol)) s = Math.max(s, Math.abs(signedDistance(kept[x].surface, vertexAt(m, v))));
            chordSag.set(x, s);
        }
        return s;
    };
    // The triangles round each vertex: a point counted on the curved surface by its outline is one on the edge
    // between that surface and one flat face, with nothing else round it but scraps of a triangle or two; not a
    // corner where other faces meet them.
    const around = new Map<number, number[]>();
    for (let t = 0; t < m.nT; t++) for (let k = 0; k < 3; k++) { const v = m.tri[3 * t + k], l = around.get(v); if (l) l.push(t); else around.set(v, [t]); }
    const flatAt = new Map<number, number[]>();
    kept.forEach((r, i) => { if (r.surface.type === 'plane' && !r.facet) for (const v of uniqueVertices(m, r.tris)) { const l = flatAt.get(v); if (l) l.push(i); else flatAt.set(v, [i]); } });
    // How far the insides of a region's own triangles stand off its surface: the sag the file's tessellation of it
    // allows. A triangle standing off it farther is no piece of that tessellation (a flat cut on a shaft has its
    // corners on the shaft too), however its corners lie.
    const ownSag = new Map<number, number>();
    const probes = (t: number): V3[] => {
        const p = [0, 1, 2].map((k) => vertexAt(m, m.tri[3 * t + k]));
        return [triCentroid(m, t), ...[0, 1, 2].map((k) => scale(add(p[k], p[(k + 1) % 3]), 0.5))];
    };
    const sagOff = (x: number, t: number) => maxOf(probes(t).map((q) => Math.abs(signedDistance(kept[x].surface, q))));
    const tessellationSag = (x: number): number => {
        let s = ownSag.get(x);
        if (s === undefined) { s = 0; for (const t of kept[x].tris) s = Math.max(s, sagOff(x, t)); ownSag.set(x, s); }
        return s;
    };
    /**
     * Whether point `v` of region `R` counts as on curved region `x`'s surface: on it, or an outline point on a chord
     * of it, where round the point lie only `R`, `x`, the flat face it bounds and pieces joining `x` with `R`.
     */
    const onOutline = (x: number, v: number, R: number, joining: (r: number) => boolean) => onSurface(kept[x].surface, v, tol)
        || (Math.abs(signedDistance(kept[x].surface, vertexAt(m, v))) <= sagOn(x)
            && (flatAt.get(v) ?? []).some((f) => f !== R && kept[f].tris.length > 0 && Math.abs(signedDistance(kept[f].surface, vertexAt(m, v))) <= tol
                && (around.get(v) ?? []).every((t) => { const r = regionOf[t]; return r === R || r === x || r === f || joining(r); })));
    const joins = (R: number, x: number, joining: (r: number) => boolean) => {
        const X = kept[x];
        return kept[R].tris.every((t) => !cutsAcross(X.surface, t) && sagOff(x, t) <= tessellationSag(x) + tol
            && [0, 1, 2].every((j) => onOutline(x, m.tri[3 * t + j], R, joining))
            && (sliver(X.surface, t) || X.sense * dot(triNormal(m, t), surfaceNormal(X.surface, triCentroid(m, t))) >= STL_NORMAL_AGREEMENT));
    };
    for (let moved = true; moved;) {
        moved = false;
        // Each region's larger curved neighbor it would join, counting any piece round an outline point as joining;
        // then, until nothing changes, a region keeps its neighbor only where the pieces round its outline points
        // join that neighbor too.
        const to = new Map<number, number>();
        kept.forEach((R, i) => {
            if (!R.tris.length) return;
            const across = new Set<number>();
            for (const t of R.tris) for (let k = 0; k < 3; k++) {
                const o = m.twin[3 * t + k], x = o < 0 ? -1 : regionOf[Math.floor(o / 3)];
                if (x >= 0 && x !== i && kept[x].surface.type !== 'plane' && kept[x].tris.length > R.tris.length) across.add(x);
            }
            for (const x of across) if (joins(i, x, () => true)) { to.set(i, x); break; }
        });
        for (let dropped = true; dropped;) {
            dropped = false;
            for (const [i, x] of to) if (!joins(i, x, (r) => to.get(r) === x)) { to.delete(i); dropped = true; }
        }
        for (const [i, x] of to) {
            if (to.has(x)) continue;
            for (const t of kept[i].tris) { kept[x].tris.push(t); regionOf[t] = x; }
            kept[i].tris = [];
            gone = moved = true;
        }
    }
    // A flat region left over of slivers alone, each lying on a curved neighbor's surface across one of its sides
    // (an ear cut off a rim: three samples of the curve in a row, a triangle in no face's plane with every corner on
    // the faces either side), goes to that neighbor. Its normal says nothing, so it met nothing across a smooth edge.
    // After the needles, which may be what it borders on the curved side.
    for (let moved = true; moved;) {
        moved = false;
        kept.forEach((R, i) => {
            if (R.surface.type !== 'plane' || !R.tris.length) return;
            const to = R.tris.map((t) => {
                for (let k = 0; k < 3; k++) {
                    const o = m.twin[3 * t + k], x = o < 0 ? -1 : regionOf[Math.floor(o / 3)];
                    if (x < 0 || x === i || kept[x].surface.type === 'plane' || !sliver(kept[x].surface, t) || cutsAcross(kept[x].surface, t)) continue;
                    if ([0, 1, 2].every((j) => onSurface(kept[x].surface, m.tri[3 * t + j], tol))) return x;
                }
                return -1;
            });
            if (to.some((x) => x < 0)) return;
            R.tris.forEach((t, k) => { kept[to[k]].tris.push(t); regionOf[t] = to[k]; });
            R.tris = [];
            gone = moved = true;
        });
    }
    // Curved regions on one surface that the passes above brought to touch (two halves of a rod, each grown from
    // its own seeds and then given the triangles between them) are one face, as before those passes.
    const touchesKept = (A: StlRegion, b: number) => A.tris.some((t) => [0, 1, 2].some((k) => { const o = m.twin[3 * t + k]; return o >= 0 && regionOf[Math.floor(o / 3)] === b; }));
    for (let merged = true; merged;) {
        merged = false;
        for (let a = 0; a < kept.length; a++) for (let b = a + 1; b < kept.length; b++) {
            const A = kept[a], B = kept[b];
            if (!A.tris.length || !B.tris.length || A.surface.type === 'plane' || A.sense !== B.sense || !sameSurface(A.surface, B.surface, tol, size) || !touchesKept(B, a)) continue;
            for (const t of B.tris) regionOf[t] = a;
            pushAll(A.tris, B.tris); B.tris = []; gone = merged = true;
        }
    }
    if (gone) {
        const left = kept.filter((r) => r.tris.length);
        left.forEach((r, i) => { for (const t of r.tris) regionOf[t] = i; });
        return { regions: left, regionOf, flat: { of: groups.of, plane: groups.plane } };
    }
    return { regions: kept, regionOf, flat: { of: groups.of, plane: groups.plane } };
}

/**
 * Put a curved region back as the flat groups it was grown from (facets),
 * in place: the region keeps its index for its first group and the others
 * are added. Returns the indices of the facets.
 * @internal
 */
export function demoteRegion(seg: StlSegmentation, r: number): number[] {
    const byGroup = new Map<number, number[]>();
    for (const t of seg.regions[r].tris) {
        const g = seg.flat.of[t];
        const list = byGroup.get(g);
        if (list) list.push(t); else byGroup.set(g, [t]);
    }
    const out: number[] = [];
    for (const [g, tris] of byGroup) {
        const facet: StlRegion = { tris, surface: seg.flat.plane[g], sense: 1, facet: true };
        const i = out.length ? seg.regions.length : r;
        if (out.length) seg.regions.push(facet); else seg.regions[r] = facet;
        for (const t of tris) seg.regionOf[t] = i;
        out.push(i);
    }
    return out;
}

/** The diagonal of the points' box. */
function extent(points: readonly V3[]): number {
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (const p of points) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]); }
    return dist(lo, hi);
}

/**
 * The vertices that stand on a chord: two triangles across an edge from `v`
 * that are one triangle split at a point of its side (`v` on the segment
 * between their far corners, to the tolerance). Where one face samples a
 * curved edge more finely than the face across, the coarser face's triangle
 * is split at the finer face's sample to close the T-junction, and the
 * sample stands on the coarser face's chord, off that face's surface by the
 * chord's sag: its distance from a surface tells nothing about the face, and
 * it is read on the surface where the chord's ends are. Each such vertex
 * maps to the chord's ends (past any other points the chord is split at).
 */
function chordalVertices(m: StlMesh, tol: number): Map<number, [number, number]> {
    const out = new Map<number, [number, number]>();
    for (let h = 0; h < 3 * m.nT; h++) {
        const tw = m.twin[h];
        if (tw < h) continue;
        const ia = m.tri[heNext(heNext(h))], ib = m.tri[heNext(heNext(tw))];
        const a = vertexAt(m, ia), b = vertexAt(m, ib);
        const ab = sub(b, a), l2 = dot(ab, ab);
        if (!(l2 > 0)) continue;
        for (const v of [m.tri[h], m.tri[heNext(h)]]) {
            const p = vertexAt(m, v), s = dot(sub(p, a), ab) / l2;
            if (s > 0 && s < 1 && !out.has(v) && dist(p, add(a, scale(ab, s))) <= tol) out.set(v, [ia, ib]);
        }
    }
    // A chord split at more than one point: each point's ends are the chord's, past the other points on it.
    const far = (v: number, e: number): number => {
        for (let guard = 0; guard < 64; guard++) {
            const next = out.get(e)?.reduce((x, y) => (dist(vertexAt(m, y), vertexAt(m, v)) > dist(vertexAt(m, x), vertexAt(m, v)) ? y : x));
            if (next === undefined || dist(vertexAt(m, next), vertexAt(m, v)) <= dist(vertexAt(m, e), vertexAt(m, v))) break;
            e = next;
        }
        return e;
    };
    const ends = new Map<number, [number, number]>();
    for (const [v, [a, b]] of out) ends.set(v, [far(v, a), far(v, b)]);
    return ends;
}

/** Whether triangle `t` is no wider than `tol`: its least altitude, twice its area over its longest side. */
function needle(m: StlMesh, t: number, tol: number): boolean {
    let longest = 0;
    for (let k = 0; k < 3; k++) longest = Math.max(longest, dist(vertexAt(m, m.tri[3 * t + k]), vertexAt(m, m.tri[3 * t + (k + 1) % 3])));
    return 2 * m.area[t] <= tol * longest;
}

function uniqueVertices(m: StlMesh, tris: number[]): number[] {
    const s = new Set<number>();
    for (const t of tris) for (let k = 0; k < 3; k++) s.add(m.tri[3 * t + k]);
    return [...s];
}

/** Flat groups by region growing, largest triangle first; each group's plane faces its triangles' way. */
function flatGroups(m: StlMesh, tol: number): { list: number[][]; of: Int32Array; normal: V3[]; plane: FitSurface[] } {
    const of = new Int32Array(m.nT).fill(-1);
    const order = Array.from({ length: m.nT }, (_, i) => i).sort((a, b) => m.area[b] - m.area[a] || a - b);
    const list: number[][] = [], normal: V3[] = [], plane: FitSurface[] = [];
    for (const seed of order) {
        if (of[seed] >= 0) continue;
        const g = list.length;
        const tris = [seed];
        of[seed] = g;
        // Running sums for the plane by principal component analysis.
        const verts = new Set<number>();
        let sum: V3 = [0, 0, 0];
        const sq = new Float64Array(9);
        const addVertex = (v: number) => {
            if (verts.has(v)) return;
            verts.add(v);
            const p = vertexAt(m, v);
            sum = add(sum, p);
            for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) sq[r * 3 + c] += p[r] * p[c];
        };
        for (let k = 0; k < 3; k++) addVertex(m.tri[3 * seed + k]);
        let n = triNormal(m, seed);
        let o = vertexAt(m, m.tri[3 * seed]);
        const refit = () => {
            const c = scale(sum, 1 / verts.size);
            const cov = new Float64Array(9);
            for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) cov[r * 3 + k] = sq[r * 3 + k] / verts.size - c[r] * c[k];
            let e = eigenVector3(cov, 'min').vector;
            if (dot(e, n) < 0) e = scale(e, -1);
            n = e; o = c;
        };
        /** Whether across a side of needle `u` other than half-edge `from`'s lies an unclaimed triangle in the plane, facing its way. */
        const bridges = (u: number, from: number): boolean => {
            for (let j = 0; j < 3; j++) {
                const h = 3 * u + j, x = m.twin[h];
                if (h === from || x < 0) continue;
                const w = Math.floor(x / 3);
                if (of[w] >= 0 || dot(triNormal(m, w), n) <= 0) continue;
                if (Math.abs(dot(sub(vertexAt(m, m.tri[3 * w + ((x % 3) + 2) % 3]), o), n)) <= tol) return true;
            }
            return false;
        };
        const stack = [seed];
        let lastFit = verts.size;
        while (stack.length) {
            const t = stack.pop()!;
            for (let k = 0; k < 3; k++) {
                const tw = m.twin[3 * t + k];
                if (tw < 0) continue;
                const u = Math.floor(tw / 3);
                // A needle (no wider than the tolerance) faces anywhere, so it joins only as a bridge: where across its
                // other sides lies a triangle of the group's plane, facing its way (a needle at a crease, its corners on
                // both faces, joins neither).
                if (of[u] >= 0 || (dot(triNormal(m, u), n) <= 0 && !(needle(m, u, tol) && bridges(u, tw)))) continue;
                const far = m.tri[3 * u + ((tw % 3) + 2) % 3];
                if (Math.abs(dot(sub(vertexAt(m, far), o), n)) > tol) continue;
                of[u] = g; tris.push(u); stack.push(u);
                addVertex(far);
                if (verts.size >= 2 * lastFit && verts.size >= 4) { refit(); lastFit = verts.size; }
            }
        }
        if (verts.size >= 4) refit();
        list.push(tris); normal.push(n); plane.push({ type: 'plane', origin: o, normal: n });
    }
    return { list, of, normal, plane };
}
