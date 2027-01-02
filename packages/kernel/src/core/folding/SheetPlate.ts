/**
 * ADR-135 D2 and D3 — the plate a thick sheet folds into, read from the
 * folded zero-thickness sheet and a material. The sheet stays what the
 * ADR-123 solver folds; this reads where the plate is, never stores it.
 *
 * - A **bend** crease: each panel's flat region is its face shrunk by half
 *   the bend allowance across the crease, and the panel past the crease is
 *   moved by `c(θ)` ({@link bendOffset}); the bend itself is a cylinder
 *   sector between the two flat regions ({@link PlateBand}). Translations
 *   are composed from the first panel along the panel tree, so a bend may
 *   not touch an interior vertex (`bend-at-vertex`) or lie on the loop
 *   round a hole in the sheet (`bend-round-hole`): round a loop they would
 *   not close.
 * - A **hinge** crease: the hinge axis is the crease, the plates follow
 *   the panels with no translation, and where the axis is off the inside
 *   skin each plate is cut by the plane through the crease that bisects
 *   the two panels at `maxFold` (Tachi's volume trimming).
 *
 * Positions are the sheet's folded positions (the solver's, 3 per
 * vertex). A panel with a curved side is refused (`curved-panel`): its
 * outline here is its corners. Layer order is not read: v1
 * plates stack as their creases put them, and thick flat-folding round an
 * interior vertex is phase L1.
 *
 * @module
 */
import { say } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import type { FoldSheet } from './FoldSheet';
import { MOUNTAIN_SIGN } from './FoldSheet';
import { bendAllowance, bendOffset, dinKFactor, isBendTable, tableKFactor, type BendTableRow, type SheetSide } from './BendAllowance';
import { FOLD_FLAT_ANGLE } from '../math/tolerances/folding';
import { hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * How a crease joins its two plates (ADR-135 D1).
 * @internal
 */
export type PlateJoint = 'bend' | 'hinge';

/**
 * A crease's own joint, overriding the sheet's (ADR-135 D1).
 * @internal
 */
export interface CreaseJoint {
    joint?: PlateJoint;
    radius?: number;
    kFactor?: number;
}

/**
 * The smallest inside radius a material folds to without cracking, about
 * an axis along its grain and across it: the shape of
 * `SheetStock.minFoldRadius`. For a material with no grain the two are
 * equal. A fold is a bend past the material's elastic limit: it takes a
 * set, unlike a bend that springs back (`SheetStock.minBendRadius`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MinFoldRadius {
    /** With the bend axis along the grain. */
    readonly axisAlongGrain: number;
    /** With the bend axis across the grain. */
    readonly axisAcrossGrain: number;
}

/**
 * A sheet's material (ADR-135 D1).
 * @internal
 */
export interface SheetMaterial {
    thickness: number;
    side: SheetSide;
    /** Default `bend`. */
    joint?: PlateJoint;
    /** Inside bend radius; default 0. */
    radius?: number;
    /** DIN 6935 from `radius` and `thickness` when absent. */
    kFactor?: number;
    /** Largest fold, degrees, the hinged plates are trimmed for; default 150. */
    maxFold?: number;
    /** The smallest radius the material bends to, about an axis along its grain and across it. */
    minFoldRadius?: MinFoldRadius;
    /** The shop's measured bends: a bend of a radius in it takes its allowance (`tableKFactor`). */
    bendTable?: readonly BendTableRow[];
    /** Per-crease joints, by edge id. */
    creases?: ReadonlyMap<string, CreaseJoint>;
}

/**
 * A `SheetMaterial` as plain values (a verb's operand, a saved
 * authoring rule): its per-crease joints as a list.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PlainSheetMaterial {
    /** The plate's thickness. */
    readonly thickness: number;
    /** Where the faces sit in the plate: in front of it, centered in it, or behind it. */
    readonly side: SheetSide;
    /** How each crease joins its two plates: a `bend`, or a `hinge`. Default `bend`. */
    readonly joint?: PlateJoint | undefined;
    /** The inside bend radius. Default 0. */
    readonly radius?: number | undefined;
    /** The depth of the neutral layer over `thickness`. Default: DIN 6935 from `radius` and `thickness`. */
    readonly kFactor?: number | undefined;
    /** The largest fold, in degrees, the hinged plates are trimmed for. Default 150. */
    readonly maxFold?: number | undefined;
    /**
     * The smallest inside radius the material folds to without cracking,
     * about an axis along its grain and across it (a sheet stock's
     * `minFoldRadius`). A fold tighter than that is reported
     * (`tightFolds`), not refused. Absent: no limit.
     */
    readonly minFoldRadius?: MinFoldRadius | undefined;
    /**
     * The shop's bend table: measured allowances by angle and radius. A
     * bend whose radius is in the table takes its allowance from it (by
     * straight-line interpolation in angle, the nearest row's past either
     * end), unless its crease gives its own `kFactor`; any other bend reads
     * `kFactor`, then DIN 6935.
     */
    readonly bendTable?: readonly BendTableRow[] | undefined;
    /** Creases that join their plates differently from the sheet. */
    readonly creases?: readonly {
        /** The crease's edge (either half's id). */
        readonly edgeId: string;
        /** How this crease joins its plates. Default: the sheet's. */
    readonly joint?: PlateJoint | undefined;
        /** This crease's inside bend radius. Default: the sheet's. */
    readonly radius?: number | undefined;
        /** This crease's neutral-layer depth over `thickness`. Default: the sheet's. */
    readonly kFactor?: number | undefined;
    }[] | undefined;
}

/**
 * `plain` as a `SheetMaterial`, each crease keyed by `edgeIdOf` its
 * edge id (the canonical half, so either half may be named).
 * @internal
 */
export function sheetMaterialFrom(plain: PlainSheetMaterial, edgeIdOf: (id: string) => string | null = (id) => id): SheetMaterial {
    const { creases, ...rest } = plain;
    const material: SheetMaterial = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as unknown as SheetMaterial;
    if (!creases?.length) return material;
    const map = new Map<string, CreaseJoint>();
    for (const { edgeId, ...own } of creases) {
        const id = edgeIdOf(edgeId);
        if (id !== null) map.set(id, Object.fromEntries(Object.entries(own).filter(([, v]) => v !== undefined)));
    }
    return { ...material, creases: map };
}

/**
 * How crease `crease` of `sheet` joins its plates under `material`: its
 * own override, else the sheet's. Given the bend's angle `theta`
 * (radians), the K-factor the material's bend table states for it comes
 * before the sheet's. A bending panel's diagonal (ADR-123 phase 3) is a
 * hinge: the panel bends as paper does.
 * @internal
 */
export function creaseJoint(sheet: FoldSheet, material: SheetMaterial, crease: number, theta?: number): { joint: PlateJoint; radius: number; kFactor: number } {
    const c = sheet.creases[crease];
    const own = material.creases?.get(c.edgeId);
    const joint: PlateJoint = c.virtual ? 'hinge' : own?.joint ?? material.joint ?? 'bend';
    const radius = own?.radius ?? material.radius ?? 0;
    const table = theta === undefined ? undefined : tableKFactor(material.bendTable, theta, radius, material.thickness);
    const kFactor = own?.kFactor ?? table ?? material.kFactor ?? dinKFactor(radius, material.thickness);
    return { joint, radius, kFactor };
}

/** ADR-135 D1's `maxFold` default, degrees. A material default, not a tolerance. */
const DEFAULT_MAX_FOLD = 150;

type Vec3 = [number, number, number];

/**
 * A cut of a plate by a plane: the plate keeps the points `p` with
 * `(p − point)·normal ≤ 0`.
 * @internal
 */
export interface PlateTrim {
    crease: number;
    point: Vec3;
    normal: Vec3;
}

/**
 * One panel's plate: its flat region on the sheet's plane, moved to where
 * the plate is, thickened from `lo` to `hi` along `normal`, less its trims.
 * @internal
 */
export interface PlatePanel {
    panel: number;
    /** The region's corners, 3 numbers each, counter-clockwise about `normal`. */
    outline: Float64Array;
    /**
     * Where `outline` has more corners than the panel's loop (it steps in
     * to a bend's edge where a side runs straight on past the crease's
     * end): the index in `outline` of each of the loop's vertices, in
     * order. Absent when the two are the same.
     */
    corners?: number[];
    holes: Float64Array[];
    normal: Vec3;
    lo: number;
    hi: number;
    trims: PlateTrim[];
}

/**
 * A bend: the cylinder sector between two flat regions. A point of it is
 * `axisPoint + s·axis + ρ·(−cos φ·inside + sin φ·across)` for `s` in
 * `[0, length]`, `ρ` in `[inner, outer]`, `φ` in `[0, angle]`.
 * @internal
 */
export interface PlateBand {
    crease: number;
    axisPoint: Vec3;
    /** Unit, along the crease, start to end. */
    axis: Vec3;
    /** Unit, the inside normal of the panel the band leaves. */
    inside: Vec3;
    /** Unit, across the crease towards the panel the band reaches, in the plane of the one it leaves. */
    across: Vec3;
    angle: number;
    inner: number;
    outer: number;
    length: number;
}

/**
 * Why a sheet has no plate for this material.
 * @internal
 */
export type SheetPlateRefusal = 'bend-at-vertex' | 'bend-round-hole' | 'curved-panel' | 'bad-material';

/**
 * {@link sheetPlate}'s answer. A refusal names the crease (edge id) or
 * panel (face id) it is about.
 * @internal
 */
export type SheetPlateResult =
    | { ok: true; panels: PlatePanel[]; bands: PlateBand[] }
    | { ok: false; code: SheetPlateRefusal; id: string; message: string };

const MESSAGES: Record<SheetPlateRefusal, string> = {
    'bend-at-vertex': sentencesAtLoad(say('bend-at-vertex')),
    'bend-round-hole': sentencesAtLoad(say('bend-round-hole')),
    'curved-panel': sentencesAtLoad(say('curved-panel')),
    'bad-material': sentencesAtLoad(say('bad-material')),
};

const refuse = (code: SheetPlateRefusal, id: string): SheetPlateResult => ({ ok: false, code, id, message: MESSAGES[code] });

/** A bend radius that is finite and 0 or more, and a K-factor between 0 and ½, where given. */
const goodJoint = (j: CreaseJoint): boolean =>
    (j.radius === undefined || (j.radius >= 0 && Number.isFinite(j.radius)))
    && (j.kFactor === undefined || (j.kFactor >= 0 && j.kFactor <= 0.5));

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => scale(a, 1 / hypot3(a[0], a[1], a[2]));

function at(positions: Float64Array, i: number): Vec3 {
    return [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
}

/**
 * A panel's unit normal from its outline (Newell's method), counter-clockwise loops pointing out of the front.
 * @internal
 */
export function newell(positions: Float64Array, loop: readonly number[]): Vec3 {
    const n: Vec3 = [0, 0, 0];
    for (let i = 0; i < loop.length; i++) {
        const p = at(positions, loop[i]);
        const q = at(positions, loop[(i + 1) % loop.length]);
        n[0] += (p[1] - q[1]) * (p[2] + q[2]);
        n[1] += (p[2] - q[2]) * (p[0] + q[0]);
        n[2] += (p[0] - q[0]) * (p[1] + q[1]);
    }
    return unit(n);
}

/**
 * The plate's extent `[lo, hi]` along a panel's normal ({@link newell}), from the faces.
 * @internal
 */
export function plateExtent(side: SheetSide, t: number): [number, number] {
    if (side === 'front') return [-t, 0];
    if (side === 'back') return [0, t];
    return [-t / 2, t / 2];
}

/**
 * Where the line through `a` along `u` meets the line through `b` along
 * `v` (both unit), in their common plane; `null` when they are parallel
 * (a panel's side that runs on straight past the crease's end: the tab
 * of a flange, whose outline is straight through the crease's ends).
 */
function meet(a: Vec3, u: Vec3, b: Vec3, v: Vec3): Vec3 | null {
    // a + s·u = b + w·v: solve by projecting on the plane's normal u × v.
    const n = cross(u, v);
    const nn = dot(n, n);
    if (!(nn > FOLD_FLAT_ANGLE * FOLD_FLAT_ANGLE)) return null;
    const s = dot(cross(sub(b, a), v), n) / nn;
    return add(a, scale(u, s));
}

/** Panel `k`'s crease geometry at one crease: the crease line and the in-plane direction into the panel. */
interface Side {
    start: Vec3;
    axis: Vec3;
    length: number;
    /** Unit, in the panel's plane, perpendicular to the crease, pointing into the panel. */
    into: Vec3;
}

function sideOf(positions: Float64Array, sheet: FoldSheet, crease: number, panel: number, normal: Vec3): Side {
    const c = sheet.creases[crease];
    const start = at(positions, c.start);
    const d = sub(at(positions, c.end), start);
    const length = hypot3(d[0], d[1], d[2]);
    const axis = scale(d, 1 / length);
    // The `out` panel holds the edge start to end, counter-clockwise about
    // its normal, so it lies on the edge's left: normal × axis.
    const left = cross(normal, axis);
    return { start, axis, length, into: panel === c.out ? left : scale(left, -1) };
}

/**
 * The plate of `sheet` folded to `positions`, for `material` (ADR-135 D2,
 * D3). The first panel is where the plate is placed from.
 * @internal
 */
export function sheetPlate(sheet: FoldSheet, positions: Float64Array, material: SheetMaterial): SheetPlateResult {
    const t = material.thickness;
    if (!goodJoint(material) || !(t > 0 && Number.isFinite(t)) || (material.bendTable && !isBendTable(material.bendTable))
        || (material.maxFold !== undefined && !(material.maxFold >= 0 && material.maxFold <= 180))) {
        return refuse('bad-material', sheet.panelIds[0] ?? '');
    }
    for (const [edgeId, own] of material.creases ?? []) {
        if (!goodJoint(own)) return refuse('bad-material', edgeId);
    }
    for (const [k, curved] of sheet.panelCurvedEdges.entries()) {
        if (curved.length > 0) return refuse('curved-panel', sheet.panelIds[k]);
    }
    const jointOf = (crease: number) => creaseJoint(sheet, material, crease);

    // Bends cannot close round a loop of panels.
    const interior = new Set(sheet.interior);
    for (const [k, c] of sheet.creases.entries()) {
        if (jointOf(k).joint !== 'bend') continue;
        if (interior.has(c.start) || interior.has(c.end)) return refuse('bend-at-vertex', c.edgeId);
    }
    for (const loop of sheet.holeLoops) {
        const bend = loop.entries.find((e) => jointOf(e.crease).joint === 'bend');
        if (bend) return refuse('bend-round-hole', sheet.creases[bend.crease].edgeId);
    }

    const n = sheet.panelIds.length;
    const normals = sheet.panelVertices.map((loop) => newell(positions, loop));
    const [lo, hi] = plateExtent(material.side, t);
    const maxFold = ((material.maxFold ?? DEFAULT_MAX_FOLD) * Math.PI) / 180;

    // Each panel's crease geometry, and what each crease does.
    const shrinkBy = new Map<string, number>(); // `${panel}:${crease}` → distance
    const trims: PlateTrim[][] = sheet.panelIds.map(() => []);
    const bands: PlateBand[] = [];
    const offsets = new Map<number, Vec3>(); // crease → translation from `out` to `in`

    for (const [k, c] of sheet.creases.entries()) {
        const a = sideOf(positions, sheet, k, c.out, normals[c.out]);
        const b = sideOf(positions, sheet, k, c.in, normals[c.in]);
        // The fold: `b.into` is `−a.into` flat, turned by θ towards the inside.
        const across = scale(a.into, -1);
        const cos = Math.min(1, Math.max(-1, dot(b.into, across)));
        const lift = sub(b.into, scale(across, cos));
        const theta = libm.acos(cos);
        const folded = theta > FOLD_FLAT_ANGLE;
        // Folded flat, the panels lie face on face and `lift` is rounding
        // noise: it tells neither side from the other.
        const shut = Math.PI - theta <= FOLD_FLAT_ANGLE;
        const { joint, radius, kFactor } = creaseJoint(sheet, material, k, theta);
        // d: from the faces to the inside skin, on the inside normal's side.
        const depthOf = (inside: Vec3, normal: Vec3) => (dot(inside, normal) > 0 ? hi : -lo);
        // The inside normal of `out`: towards where `in` turned. Flat or
        // folded flat, the mark's side (a valley closes the fronts); with
        // no mark, flat, either side; folded flat, the side with the less
        // plate on it (two plates face on face can only lie on the outside:
        // a front or back plate's free side, either side of a middle one).
        const markSign = c.mark ? (c.mark.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN) : 0;
        const both = [normals[c.out], scale(normals[c.out], -1)];
        const least = Math.min(...both.map((s) => depthOf(s, normals[c.out])));
        const insides: Vec3[] = folded && !shut
            ? [unit(lift)]
            : markSign !== 0
                ? [scale(normals[c.out], markSign === MOUNTAIN_SIGN ? -1 : 1)]
                : shut
                    ? both.filter((s) => depthOf(s, normals[c.out]) === least)
                    : both;

        if (joint === 'bend') {
            if (!folded) continue;
            const inside = insides[0];
            const d = depthOf(inside, normals[c.out]);
            const ba = bendAllowance(theta, radius, t, kFactor);
            shrinkBy.set(`${c.out}:${k}`, ba / 2);
            shrinkBy.set(`${c.in}:${k}`, ba / 2);
            const [cx, cz] = bendOffset(theta, radius, t, kFactor, d);
            offsets.set(k, add(scale(across, cx), scale(inside, cz)));
            // The axis at (−BA/2, r) above the inside skin, which is at (·, d) above the faces.
            const axisPoint = add(a.start, add(scale(across, -ba / 2), scale(inside, radius + d)));
            bands.push({
                crease: k, axisPoint, axis: a.axis, inside, across,
                angle: theta, inner: radius, outer: radius + t, length: a.length,
            });
            continue;
        }
        // A hinge: trim each plate where its inside skin is off the axis.
        const half = maxFold / 2;
        for (const inside of insides) {
            if (depthOf(inside, normals[c.out]) <= 0) continue;
            for (const s of [a, b]) {
                const panel = s === a ? c.out : c.in;
                // Each plate is cut in its own frame: `in`'s inside normal
                // is `out`'s turned with it by θ.
                const own = s === a ? inside : add(scale(across, -libm.sin(theta)), scale(inside, libm.cos(theta)));
                const normal = add(scale(s.into, -libm.cos(half)), scale(own, libm.sin(half)));
                trims[panel].push({ crease: k, point: s.start, normal });
            }
        }
    }

    // Place the panels from the first, across the panel tree.
    const shift: (Vec3 | null)[] = new Array(n).fill(null);
    shift[0] = [0, 0, 0];
    const queue = [0];
    const creasesOf: number[][] = sheet.panelIds.map(() => []);
    for (const [k, c] of sheet.creases.entries()) { creasesOf[c.out].push(k); creasesOf[c.in].push(k); }
    while (queue.length > 0) {
        const p = queue.shift()!;
        for (const k of creasesOf[p]) {
            const c = sheet.creases[k];
            const q = c.out === p ? c.in : c.out;
            if (shift[q]) continue;
            const o = offsets.get(k) ?? [0, 0, 0];
            // `o` places `in`'s plate from `out`'s.
            shift[q] = c.out === p ? add(shift[p]!, o) : sub(shift[p]!, o);
            queue.push(q);
        }
    }

    const creaseAt = new Map<string, number>();
    for (const [k, c] of sheet.creases.entries()) {
        creaseAt.set(`${c.start}:${c.end}`, k);
        creaseAt.set(`${c.end}:${c.start}`, k);
    }
    const panels: PlatePanel[] = sheet.panelVertices.map((loop, p) => {
        const ring = loop.map((i) => at(positions, i));
        // Corners added after ring[e]: where a side runs on straight past
        // a drawn-in crease's end, the plate steps in to the crease's
        // edge there (a notch) rather than sliding the corner along it.
        const stepIn: Vec3[][] = loop.map(() => []);
        for (let e = 0; e < loop.length; e++) {
            const a = loop[e];
            const b = loop[(e + 1) % loop.length];
            const k = creaseAt.get(`${a}:${b}`);
            const by = k === undefined ? undefined : shrinkBy.get(`${p}:${k}`);
            if (!by) continue;
            const P = ring[e];
            const Q = ring[(e + 1) % loop.length];
            const dir = unit(sub(Q, P));
            const into = cross(normals[p], dir);
            const base = add(P, scale(into, by));
            const prev = ring[(e + loop.length - 1) % loop.length];
            const next = ring[(e + 2) % loop.length];
            const start = meet(base, dir, prev, unit(sub(P, prev)));
            const end = meet(base, dir, Q, unit(sub(next, Q)));
            if (start) ring[e] = start;
            else stepIn[e].push(base);
            if (end) ring[(e + 1) % loop.length] = end;
            else stepIn[e].push(add(Q, scale(into, by)));
        }
        const outline: Vec3[] = [];
        const corners: number[] = [];
        ring.forEach((v, e) => { corners.push(outline.length); outline.push(v, ...stepIn[e]); });
        const s = shift[p] ?? [0, 0, 0];
        const flat = (pts: Vec3[]) => Float64Array.from(pts.flatMap((v) => add(v, s)));
        return {
            panel: p,
            outline: flat(outline),
            ...(outline.length > ring.length ? { corners } : {}),
            holes: sheet.panelHoles[p].map((h) => flat(h.map((i) => at(positions, i)))),
            normal: normals[p],
            lo,
            hi,
            trims: trims[p].map((tr) => ({ ...tr, point: add(tr.point, s) })),
        };
    });
    // A band sits where its leaving panel's plate is.
    for (const band of bands) {
        const s = shift[sheet.creases[band.crease].out] ?? [0, 0, 0];
        band.axisPoint = add(band.axisPoint, s);
    }
    return { ok: true, panels, bands };
}
