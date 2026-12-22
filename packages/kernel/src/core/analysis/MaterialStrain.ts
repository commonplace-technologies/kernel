/**
 * Strain in the material's own axes (K4 of the pattern-cutting design).
 *
 * A flat piece laid on the surface is stretched, squeezed and sheared.
 * The flat patterns measure that as one number, the worst change in
 * length between sample points. A material does not fail by one number:
 * plywood takes less across its grain than along it, a woven cloth takes
 * almost nothing along its yarns and a great deal of shear between them.
 * This module splits each piece's strain into its parts along the
 * material's main direction, across it, and in shear, and reports each
 * as a fraction of the limit the material sets for it (`Material.ts`),
 * so `1` is the limit and over `1` is over it, whatever the material.
 *
 * **The measure.** A piece is a set of flat triangles, each with its
 * place on the surface. Each triangle's map from flat to surface is
 * linear, `F`; with `d` the unit main direction in the flat piece and
 * `n` across it:
 * - along: `|F d| − 1`, across: `|F n| − 1` (engineering strain, positive
 *   in tension: the flat material is pulled longer to fit);
 * - shear: the change in the right angle between `d` and `n`,
 *   `asin(F d · F n / |F d| |F n|)`, radians.
 *
 * **The fractions.** Along and across, strain over the material's
 * tension or compression limit in that direction. Shear, over the bias
 * limit when the material has one (a fabric). Without one (a sheet, a
 * membrane), shear is limited only through stretch: its fraction is the
 * largest, over every direction, of the stretch there over the limit at
 * that direction's angle (a small pure shear `γ` reads as `±γ/2` on the
 * diagonals). With limits that differ along and across, that direction
 * need not be a principal one.
 * A limit of `0` (a membrane takes no compression) makes any strain past
 * the resolution infinitely over.
 *
 * Pure: nothing here edits the model, and every symbol is internal.
 */
import { Vector2, Vector3 } from '../math/linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { strainLimitAtRadians, type MaterialSpec, type StrainLimit } from './Material';
import { patchSurfaceMap, stripSurfaceMap, type GoreSplit, type StretchFlat, type StripSplit } from './StripSplit';
import { APPROXIMATION_REL, RESOLUTION_REL } from '../math/tolerances/basis';
import { flattenArap } from './Arap';
import { hypot2, hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * One triangle's strain in the material's axes: `along` and `across` the
 * main direction (engineering strain, positive in tension) and `shear`
 * (radians, the change in the right angle between them).
 * @internal
 */
export interface AxisStrain {
    along: number;
    across: number;
    shear: number;
}

/**
 * How much of the material's limits a strain uses: each part as a
 * fraction of its limit (`1` = at the limit), the worst of the three,
 * and which part that is.
 * @internal
 */
export interface MaterialStrainUse {
    along: number;
    across: number;
    shear: number;
    worst: number;
    governing: 'along' | 'across' | 'shear';
}

/**
 * One piece's strain in the material's axes: the worst use over its
 * triangles (each part's worst, wherever it occurs), the largest strain
 * of each part (signed `along` and `across` with the larger magnitude;
 * `shear` by magnitude), and each triangle's worst use, for the heatmap.
 * @internal
 */
export interface PieceMaterialStrain {
    use: MaterialStrainUse;
    extreme: AxisStrain;
    /** The piece's main direction in its flat frame, radians from +x. */
    grainAngle: number;
    /**
     * Each triangle's worst use. A triangle whose strain cannot be read
     * (laid flat as a sliver over a triangle with area, so no deformation
     * maps one onto the other) reads `Infinity`: unmeasured is never
     * read as unstrained. A triangle degenerate both flat and on the
     * surface (an apex) reads 0.
     */
    triangleUse: Float32Array;
    /** The triangles read as `Infinity` because their strain cannot be measured. */
    unmeasured: number;
}

/**
 * Where the material's main direction runs in each piece: along the
 * piece's `length` (a strip's rulings, a gore's long sides), across its
 * `width`, or at a fixed angle in radians from the piece's length.
 * @internal
 */
export type GrainPlacement = 'length' | 'width' | { angle: number };

/** A strain smaller than this reads as none against a limit of 0: the flattenings' own resolution. */
const STRAIN_RESOLUTION = APPROXIMATION_REL;

/**
 * The strain of the flat triangle `flat` laid on `space`, in the axes of
 * a material whose main direction lies at `grainAngle` radians from +x in
 * the flat frame. `null` for a degenerate flat triangle.
 * @internal
 */
export function triangleAxisStrain(
    flat: readonly [Vector2, Vector2, Vector2],
    space: readonly [Vector3, Vector3, Vector3],
    grainAngle: number,
): AxisStrain | null {
    const e1 = flat[1].clone().sub(flat[0]), e2 = flat[2].clone().sub(flat[0]);
    const det = e1.x * e2.y - e1.y * e2.x;
    if (!(Math.abs(det) > 0)) return null;
    const E1 = space[1].clone().sub(space[0]), E2 = space[2].clone().sub(space[0]);
    // F x = [E1 E2] M⁻¹ x, with M = [e1 e2].
    const image = (x: number, y: number) => {
        const w0 = (e2.y * x - e2.x * y) / det;
        const w1 = (-e1.y * x + e1.x * y) / det;
        return E1.clone().multiplyScalar(w0).addScaledVector(E2, w1);
    };
    const c = libm.cos(grainAngle), s = libm.sin(grainAngle);
    const Fd = image(c, s), Fn = image(-s, c);
    const ld = Fd.length(), ln = Fn.length();
    if (!(ld > 0 && ln > 0)) return null;
    const sinShear = Math.max(-1, Math.min(1, Fd.dot(Fn) / (ld * ln)));
    return { along: ld - 1, across: ln - 1, shear: libm.asin(sinShear) };
}

/** `e` over the limit for its sign; a limit of 0 takes only strain within the resolution. */
function fraction(e: number, limit: StrainLimit): number {
    const allowed = e >= 0 ? limit.tension : limit.compression;
    const size = Math.abs(e);
    if (allowed > 0) return size / allowed;
    return size <= STRAIN_RESOLUTION ? 0 : Infinity;
}

/**
 * How much of `material`'s limits the strain `s` uses (see the module
 * comment for each part's limit).
 * @internal
 */
export function axisStrainUse(s: AxisStrain, material: MaterialSpec): MaterialStrainUse {
    const along = fraction(s.along, strainLimitAtRadians(material, 0));
    const across = fraction(s.across, strainLimitAtRadians(material, Math.PI / 2));
    let shear: number;
    if (material.bias) {
        const size = Math.abs(s.shear);
        const lock = material.bias.maxShearDegrees / 180 * Math.PI;
        shear = lock > 0 ? size / lock : (size <= STRAIN_RESOLUTION ? 0 : Infinity);
    } else {
        // Shear shows as stretch off the axes: the principal strains, each
        // against the limit at its own angle (with the strains along and
        // across, so a pre-tensioned membrane's shear is not read as
        // compression of a diagonal).
        shear = 0;
        for (const p of principalStrains(s)) shear = Math.max(shear, fraction(p.e, strainLimitAtRadians(material, p.angle)));
        // With limits that differ along and across, the direction that
        // uses most of its limit need not be a principal one (the strain
        // is largest there, the limit perhaps too): search every direction.
        if (material.direction !== 'none') shear = Math.max(shear, offAxisUse(s, material));
    }
    const worst = Math.max(along, across, shear);
    return { along, across, shear, worst, governing: governingPart(along, across, shear) };
}

/** Directions sampled before refining: every 2°. */
const OFF_AXIS_SAMPLES = 90;
/** Golden-section steps refining each candidate direction (the bracket shrinks to below 1e-6 of a degree). */
const OFF_AXIS_REFINE = 40;

/**
 * The largest use of its limit the strain `s` makes in any direction of
 * the sheet: the stretch along a direction at `θ` from the main one,
 * `√(c₁₁cos²θ + 2c₁₂ sinθ cosθ + c₂₂sin²θ) − 1`, over the limit
 * `strainLimitAtRadians(material, θ)` for its sign. Both are smooth in `θ` of
 * period π with at most a few turns, so a 2° sweep finds each peak's
 * neighborhood and a golden-section search refines the two best.
 */
function offAxisUse(s: AxisStrain, material: MaterialSpec): number {
    const la = 1 + s.along, ln = 1 + s.across;
    const c11 = la * la, c22 = ln * ln, c12 = la * ln * libm.sin(s.shear);
    const fractionAt = (t: number): number => {
        const c = libm.cos(t), sn = libm.sin(t);
        const e = Math.sqrt(Math.max(0, c11 * c * c + 2 * c12 * sn * c + c22 * sn * sn)) - 1;
        return fraction(e, strainLimitAtRadians(material, t));
    };
    const h = Math.PI / OFF_AXIS_SAMPLES;
    const samples: number[] = [];
    for (let k = 0; k < OFF_AXIS_SAMPLES; k++) samples.push(fractionAt(k * h));
    let best = Math.max(...samples);
    if (best === Infinity) return best;
    const peaks = samples
        .map((u, k) => ({ u, k }))
        .filter(({ u, k }) => u >= samples[(k + OFF_AXIS_SAMPLES - 1) % OFF_AXIS_SAMPLES] && u >= samples[(k + 1) % OFF_AXIS_SAMPLES])
        .sort((p, q) => q.u - p.u)
        .slice(0, 2);
    const g = (Math.sqrt(5) - 1) / 2;
    for (const { k } of peaks) {
        let a = (k - 1) * h, b = (k + 1) * h;
        let x1 = b - g * (b - a), x2 = a + g * (b - a);
        let f1 = fractionAt(x1), f2 = fractionAt(x2);
        for (let i = 0; i < OFF_AXIS_REFINE; i++) {
            if (f1 < f2) { a = x1; x1 = x2; f1 = f2; x2 = a + g * (b - a); f2 = fractionAt(x2); }
            else { b = x2; x2 = x1; f2 = f1; x1 = b - g * (b - a); f1 = fractionAt(x1); }
        }
        best = Math.max(best, f1, f2);
    }
    return best;
}

/** The part at the worst use; the off-axis (principal) reading only when it is worse than both axes by more than rounding. */
function governingPart(along: number, across: number, shear: number): MaterialStrainUse['governing'] {
    const axes = Math.max(along, across);
    if (shear > axes * (1 + RESOLUTION_REL)) return 'shear';
    return along >= across ? 'along' : 'across';
}

/**
 * The principal strains of `s` (engineering, largest first) and their
 * angles from the main direction, radians.
 * @internal
 */
function principalStrains(s: AxisStrain): [{ e: number; angle: number }, { e: number; angle: number }] {
    const la = 1 + s.along, ln = 1 + s.across;
    const c11 = la * la, c22 = ln * ln, c12 = la * ln * libm.sin(s.shear);
    const mean = 0.5 * (c11 + c22);
    const r = hypot2(0.5 * (c11 - c22), c12);
    const theta = 0.5 * libm.atan2(2 * c12, c11 - c22);
    return [
        { e: Math.sqrt(mean + r) - 1, angle: theta },
        { e: Math.sqrt(Math.max(0, mean - r)) - 1, angle: theta + Math.PI / 2 },
    ];
}

/**
 * The strain of a flat piece — `flat` points, their places on the
 * surface `space`, and `triangles` over them — in the axes of `material`
 * laid with its main direction at `grainAngle` radians from +x.
 * A triangle degenerate both flat and on the surface is skipped (its use
 * reads 0); one collapsed flat only reads `Infinity` (see
 * {@link PieceMaterialStrain.triangleUse}).
 * @internal
 */
export function pieceMaterialStrain(
    flat: readonly Vector2[],
    space: readonly Vector3[],
    triangles: ReadonlyArray<readonly [number, number, number]>,
    material: MaterialSpec,
    grainAngle: number,
): PieceMaterialStrain {
    const use: MaterialStrainUse = { along: 0, across: 0, shear: 0, worst: 0, governing: 'along' };
    const extreme: AxisStrain = { along: 0, across: 0, shear: 0 };
    const triangleUse = new Float32Array(triangles.length);
    let unmeasured = 0;
    triangles.forEach(([a, b, c], t) => {
        const s = triangleAxisStrain([flat[a], flat[b], flat[c]], [space[a], space[b], space[c]], grainAngle);
        if (!s) {
            // Degenerate on both sides (an apex): nothing to measure.
            // Collapsed on one side only: the strain is unbounded, not 0.
            if (spaceDegenerate(space[a], space[b], space[c])) return;
            unmeasured++;
            triangleUse[t] = Infinity;
            use.along = use.across = use.shear = Infinity;
            return;
        }
        const u = axisStrainUse(s, material);
        triangleUse[t] = u.worst;
        use.along = Math.max(use.along, u.along);
        use.across = Math.max(use.across, u.across);
        use.shear = Math.max(use.shear, u.shear);
        if (Math.abs(s.along) > Math.abs(extreme.along)) extreme.along = s.along;
        if (Math.abs(s.across) > Math.abs(extreme.across)) extreme.across = s.across;
        if (Math.abs(s.shear) > Math.abs(extreme.shear)) extreme.shear = s.shear;
    });
    use.worst = Math.max(use.along, use.across, use.shear);
    use.governing = governingPart(use.along, use.across, use.shear);
    return { use, extreme, grainAngle, triangleUse, unmeasured };
}

/** Whether the space triangle `a b c` has no area (its sides' cross product is zero). */
function spaceDegenerate(a: Vector3, b: Vector3, c: Vector3): boolean {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    return !(hypot3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) > 0);
}

/** Columns across a band at least: a cell of the layout is split into sub-cells until there are this many. */
const BAND_COLUMNS = 8;
/** Rows along a band: enough for near-square cells, within these bounds. */
const BAND_MIN_ROWS = 4;
const BAND_MAX_ROWS = 64;

/**
 * A band laid on the surface: `p[j]` and `q[j]` are the flat places of
 * `T(j / m, 0)` and `T(j / m, 1)`. The band is meshed on the surface, a
 * grid of near-square cells, seeded flat by filling each quad of the
 * layout bilinearly, then relaxed as-rigidly-as-possible (`Arap.ts`):
 * the material settles to its least strain once laid, and the seed's
 * own correspondence (each ruling's points evenly spaced on both sides)
 * would read a narrow twisted strip's width as strained many times over.
 * Returns the relaxed mesh and the band's `length` and `width`
 * directions in it (along `t`, along `s`), and its grid: vertex `(i, j)` at
 * `j (cols + 1) + i`, `i` across (`s = i / cols`), `j` along (`t = j / rows`).
 *
 * With `slit`, the band is cut along the grid line `i = slit.column`
 * (`0 < column < cols`) for `slit.rows` rows from its `'start'` (`t = 0`)
 * or `'end'` (`t = 1`) edge: the cells right of the cut take their own
 * copies of the cut line's vertices, appended after the grid
 * (`slitCopy[k]` is the copy of the cut line's `k`-th vertex from the
 * edge), so the two lips relax apart, or across each other, as the
 * material wants. The tip, `slit.rows` from the edge, stays shared.
 * @internal
 */
export function relaxedBand(
    T: (s: number, t: number) => Vector3,
    p: readonly Vector2[],
    q: readonly Vector2[],
    slit?: { readonly column: number; readonly rows: number; readonly from: 'start' | 'end' },
) {
    const m = p.length - 1;
    const per = Math.max(1, Math.floor(BAND_COLUMNS / m));
    const cols = m * per;
    const across = p[m].distanceTo(p[0]) + q[m].distanceTo(q[0]);
    const along = q[0].distanceTo(p[0]) + q[m].distanceTo(p[m]);
    const rows = Math.min(BAND_MAX_ROWS, Math.max(BAND_MIN_ROWS, Math.round((cols * along) / Math.max(across, Number.MIN_VALUE))));
    const seed: Vector2[] = [], space: Vector3[] = [];
    for (let j = 0; j <= rows; j++) {
        const t = j / rows;
        for (let i = 0; i <= cols; i++) {
            const cell = Math.min(m - 1, Math.floor(i / per));
            const f = i / per - cell;
            const bottom = p[cell].clone().lerp(p[cell + 1], f);
            const top = q[cell].clone().lerp(q[cell + 1], f);
            seed.push(bottom.lerp(top, t));
            space.push(T(i / cols, t));
        }
    }
    const idx = (i: number, j: number) => j * (cols + 1) + i;
    // The cut line's rows, from the edge (the tip, `slit.rows` from it, stays shared).
    const cutRows: number[] = [];
    if (slit && slit.column > 0 && slit.column < cols) {
        const n = Math.min(rows, Math.max(0, Math.round(slit.rows)));
        for (let k = 0; k < n; k++) cutRows.push(slit.from === 'start' ? k : rows - k);
    }
    const slitCopy: number[] = [];
    const copyOf = new Map<number, number>();
    for (const j of cutRows) {
        const v = idx(slit!.column, j);
        copyOf.set(v, seed.length);
        slitCopy.push(seed.length);
        seed.push(seed[v].clone());
        space.push(space[v].clone());
    }
    const triangles: Array<[number, number, number]> = [];
    // Counter-clockwise as the seed is, when p runs left to right below q.
    const ccw = (p[m].x - p[0].x) * (q[0].y - p[0].y) - (p[m].y - p[0].y) * (q[0].x - p[0].x) > 0;
    for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
            // A cell right of the cut takes the copies of the cut line's vertices.
            const right = copyOf.size > 0 && i === slit!.column;
            const at = (v: number) => (right ? copyOf.get(v) ?? v : v);
            const a = at(idx(i, j)), b = idx(i + 1, j), c = idx(i + 1, j + 1), d = at(idx(i, j + 1));
            if (ccw) triangles.push([a, b, c], [a, c, d]);
            else triangles.push([a, c, b], [a, d, c]);
        }
    }
    const flat = flattenArap({ positions: space, triangles, seed }).flat;
    const length = flat[idx(0, rows)].clone().sub(flat[idx(0, 0)]).add(flat[idx(cols, rows)]).sub(flat[idx(cols, 0)]);
    const width = flat[idx(cols, 0)].clone().sub(flat[idx(0, 0)]).add(flat[idx(cols, rows)]).sub(flat[idx(0, rows)]);
    return { flat, space, triangles, length, width, cols, rows, slitCopy };
}

/** The angle, in the piece's flat frame, of its main direction placed by `grain` against the piece's `length` direction. */
function placeGrain(length: Vector2, grain: GrainPlacement): number {
    const base = libm.atan2(length.y, length.x);
    if (grain === 'length') return base;
    if (grain === 'width') return base + Math.PI / 2;
    return base + grain.angle;
}

/**
 * Each strip of `split` (from {@link splitToTolerance} on `face`) in the
 * axes of `material`, laid with its main direction per `grain` (a strip's
 * length runs along its rulings). `null` when the face has no surface map
 * for the split's ruling family.
 * @internal
 */
export function stripSplitMaterialStrain(face: Face, split: StripSplit, material: MaterialSpec, grain: GrainPlacement = 'length'): PieceMaterialStrain[] | null {
    const S = stripSurfaceMap(face, split.ruling);
    if (!S) return null;
    return split.stripOutlines.map((outline, k) => {
        const m = outline.length / 2 - 1;
        const p = outline.slice(0, m + 1);
        const q = outline.slice(m + 1).reverse();
        const a0 = split.edges[k], a1 = split.edges[k + 1];
        const band = relaxedBand((s, t) => S(a0 + s * (a1 - a0), t), p, q);
        // A strip's length runs along its rulings (t).
        return pieceMaterialStrain(band.flat, band.space, band.triangles, material, placeGrain(band.length, grain));
    });
}

/**
 * Each gore of `gores` (from {@link goreSplit} on `face`) in the axes of
 * `material`, laid with its main direction per `grain` (a gore's length
 * runs along its long sides). `null` when `face` is not a patch.
 * @internal
 */
export function goreMaterialStrain(face: Face, gores: GoreSplit, material: MaterialSpec, grain: GrainPlacement = 'length'): PieceMaterialStrain[] | null {
    const P = patchSurfaceMap(face);
    if (!P) return null;
    const S = gores.ruling === 'u' ? P : (a: number, b: number) => P(b, a);
    const n = gores.gores.length;
    return gores.gores.map((g, k) => {
        const { a0: p, a1: q } = g.sides;
        // flattenGore's chart: T(s, t) = S(a0 + t (a1 − a0), s), s along the gore.
        const band = relaxedBand((s, t) => S((k + t) / n, s), p, q);
        // A gore's length runs along its sides (s).
        return pieceMaterialStrain(band.flat, band.space, band.triangles, material, placeGrain(band.width, grain));
    });
}

/**
 * The one-piece stretch layout (`stretchFlatten`) in the axes of
 * `material`, its main direction at `grainAngle` radians from +x in the
 * layout's frame.
 * @internal
 */
export function stretchMaterialStrain(stretch: StretchFlat, material: MaterialSpec, grainAngle = 0): PieceMaterialStrain {
    const flat: Vector2[] = [], space: Vector3[] = [];
    const triangles: Array<[number, number, number]> = [];
    const pos = stretch.field.positions;
    stretch.triangles.forEach((tri, t) => {
        const base = flat.length;
        for (let k = 0; k < 3; k++) {
            flat.push(tri[k]);
            space.push(new Vector3(pos[t * 9 + k * 3], pos[t * 9 + k * 3 + 1], pos[t * 9 + k * 3 + 2]));
        }
        triangles.push([base, base + 1, base + 2]);
    });
    return pieceMaterialStrain(flat, space, triangles, material, grainAngle);
}
