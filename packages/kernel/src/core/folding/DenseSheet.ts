/**
 * A sheet whose panels have curved sides, as one whose sides are all
 * straight: each curved side's samples at rest (`FoldSheet.panelRings`)
 * become vertices of their panel, carried by the panel's rigid motion.
 * The plate (`SheetPlate.ts`) reads a panel's outline as its corners;
 * read on this sheet, its corners follow the curves.
 *
 * A panel's motion is read from three of its own vertices that are not
 * on one line: where its vertices are all on one line (a disk bounded by
 * one closed curve), there is no such sheet.
 *
 * @module
 */
import type { FoldSheet } from './FoldSheet';
import { FOLD_FLAT_ANGLE } from '../math/tolerances/folding';
import { hypot3 } from '../math/hypot';

/**
 * {@link denseSheet}'s answer: the sheet with straight sides, and the
 * positions of its vertices from the given sheet's.
 * @internal
 */
export interface DenseSheet {
    readonly sheet: FoldSheet;
    /** The dense sheet's positions from the given sheet's (3 per vertex, its vertices first). */
    expand(positions: Float64Array): Float64Array;
}

type Vec3 = [number, number, number];

const at = (p: Float64Array, i: number): Vec3 => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => hypot3(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a); return [a[0] / l, a[1] / l, a[2] / l]; };

/** An orthonormal frame at `a`: `b − a`, then towards `c` in the plane of the three. */
function frame(p: Float64Array, [a, b, c]: readonly [number, number, number]): { o: Vec3; axes: [Vec3, Vec3, Vec3] } {
    const o = at(p, a);
    const e1 = unit(sub(at(p, b), o));
    const e3 = unit(cross(e1, sub(at(p, c), o)));
    return { o, axes: [e1, cross(e3, e1), e3] };
}

/** Three of `verts` spanning the widest triangle found by two sweeps, or null when they are on one line. */
function spanning(p: Float64Array, verts: readonly number[]): [number, number, number] | null {
    const a = verts[0];
    let b = a;
    for (const v of verts) if (len(sub(at(p, v), at(p, a))) > len(sub(at(p, b), at(p, a)))) b = v;
    const ab = sub(at(p, b), at(p, a));
    let c = a;
    let most = 0;
    for (const v of verts) {
        const area = len(cross(ab, sub(at(p, v), at(p, a))));
        if (area > most) { most = area; c = v; }
    }
    // Not on one line: the triangle's height over its base is more than the flat angle.
    return most > FOLD_FLAT_ANGLE * dot(ab, ab) ? [a, b, c] : null;
}

/**
 * `sheet` with every curved side made straight-sided by its samples; the
 * sheet itself when it has none; null when a panel with a curved side
 * has no three vertices off one line.
 * @internal
 */
export function denseSheet(sheet: FoldSheet): DenseSheet | null {
    const rings = sheet.panelRings;
    if (!rings || rings.every((r) => r === null)) return { sheet, expand: (positions) => positions };
    const n = sheet.vertexIds.length;
    const vertexIds = [...sheet.vertexIds];
    const rest: number[] = [];
    // Per curved panel: its frame vertices, and its samples (dense index, rest point).
    const carried: { panel: number; triple: [number, number, number]; samples: { index: number; point: Vec3 }[] }[] = [];
    const panelVertices = sheet.panelVertices.map((v) => [...v]);
    const panelHoles = sheet.panelHoles.map((h) => h.map((r) => [...r]));
    for (const [p, panelRings] of rings.entries()) {
        if (!panelRings) continue;
        const own = panelRings.flatMap((r) => [...r.vertex].filter((v) => v >= 0));
        const triple = spanning(sheet.positions, own);
        if (!triple) return null;
        const samples: { index: number; point: Vec3 }[] = [];
        const loops = panelRings.map((r) => Array.from(r.vertex, (v, k) => {
            if (v >= 0) return v;
            const index = n + rest.length / 3;
            const point = at(r.points, k);
            rest.push(...point);
            vertexIds.push(`${sheet.panelIds[p]}#${index - n}`);
            samples.push({ index, point });
            return index;
        }));
        panelVertices[p] = loops[0];
        panelHoles[p] = loops.slice(1);
        carried.push({ panel: p, triple, samples });
    }
    const total = n + rest.length / 3;
    const expand = (positions: Float64Array): Float64Array => {
        const out = new Float64Array(total * 3);
        out.set(positions.subarray(0, n * 3));
        for (const { triple, samples } of carried) {
            const from = frame(sheet.positions, triple);
            const to = frame(positions, triple);
            for (const { index, point } of samples) {
                const d = sub(point, from.o);
                const local = from.axes.map((e) => dot(d, e));
                for (let j = 0; j < 3; j++) {
                    out[3 * index + j] = to.o[j] + local[0] * to.axes[0][j] + local[1] * to.axes[1][j] + local[2] * to.axes[2][j];
                }
            }
        }
        return out;
    };
    const dense: FoldSheet = {
        ...sheet,
        vertexIds,
        positions: expand(sheet.positions),
        panelVertices,
        panelHoles,
        panelCurvedEdges: sheet.panelIds.map(() => []),
        panelRings: undefined,
    };
    return { sheet: dense, expand };
}
