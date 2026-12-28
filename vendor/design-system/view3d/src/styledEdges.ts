import type { DisplayStyle, WobbleParams } from '../../render/src/displayStyles';
import { emphasizePolyline, nominalPitchRampLength } from '../../render/src/vertexEmphasis';
import { sketchStroke } from '../../render/src/wobble3d';
import { EDGE_KINDS, type EdgeKind } from './displayList';
type Vec3 = readonly [
    number,
    number,
    number
];
export function dashSegment(a: Vec3, b: Vec3, pattern: readonly number[], out: number[]): void {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (len === 0 || pattern.length === 0)
        return;
    let t = 0;
    let k = 0;
    while (t < len) {
        const step = Math.min(pattern[k], len - t);
        if (k % 2 === 0) {
            const s = t / len, e = (t + step) / len;
            out.push(a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s, a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e);
        }
        t += step;
        k = (k + 1) % pattern.length;
    }
}
const VALLEY = [1, 0.7];
const MOUNTAIN = [1.6, 0.6, 0.2, 0.6];
function crease(kind: EdgeKind, a: Vec3, b: Vec3, dash: number, out: number[]): boolean {
    if (kind === 'valley')
        dashSegment(a, b, VALLEY.map((f) => f * dash), out);
    else if (kind === 'mountain')
        dashSegment(a, b, MOUNTAIN.map((f) => f * dash), out);
    else
        return false;
    return true;
}
export function edgeStrokes(positions: Float32Array, kinds: Uint8Array, dash: number): {
    ink: number[];
    soft: number[];
} {
    const ink: number[] = [];
    const soft: number[] = [];
    for (let s = 0; s < kinds.length; s++) {
        const a: Vec3 = [positions[s * 6], positions[s * 6 + 1], positions[s * 6 + 2]];
        const b: Vec3 = [positions[s * 6 + 3], positions[s * 6 + 4], positions[s * 6 + 5]];
        const kind = EDGE_KINDS[kinds[s]] ?? 'hard';
        if (kind === 'soft')
            soft.push(...a, ...b);
        else if (!crease(kind, a, b, dash, ink))
            ink.push(...a, ...b);
    }
    return { ink, soft };
}
export interface EdgeMark {
    readonly kind: EdgeKind;
    readonly points: Vec3[];
}
export function edgeMarks(positions: Float32Array, kinds: Uint8Array, entity?: Uint32Array): EdgeMark[] {
    const marks: EdgeMark[] = [];
    let open: {
        kind: EdgeKind;
        points: Vec3[];
        entity: number;
    } | null = null;
    for (let s = 0; s < kinds.length; s++) {
        const a: Vec3 = [positions[s * 6], positions[s * 6 + 1], positions[s * 6 + 2]];
        const b: Vec3 = [positions[s * 6 + 3], positions[s * 6 + 4], positions[s * 6 + 5]];
        const kind = EDGE_KINDS[kinds[s]] ?? 'hard';
        const e = entity ? entity[s] : -1;
        const last = open?.points[open.points.length - 1];
        if (open && e >= 0 && open.entity === e && open.kind === kind && last
            && last[0] === a[0] && last[1] === a[1] && last[2] === a[2]) {
            open.points.push(b);
            continue;
        }
        if (open)
            marks.push({ kind: open.kind, points: open.points });
        open = { kind, points: [a, b], entity: e };
    }
    if (open)
        marks.push({ kind: open.kind, points: open.points });
    return marks;
}
export function wobbleInUnits(w: WobbleParams, metersPerUnit: number): WobbleParams {
    const m = metersPerUnit > 0 ? metersPerUnit : 1;
    return { roughness: w.roughness / m, resolution: w.resolution * m, overshoot: w.overshoot, bow: w.bow };
}
export interface StyledStrokes {
    readonly ink: number[];
    readonly inkWidths: number[] | null;
    readonly soft: number[];
}
function pushPolyline(points: readonly (readonly number[])[], out: number[], widths?: readonly number[], outWidths?: number[]): void {
    for (let i = 1; i < points.length; i++) {
        const p = points[i - 1], q = points[i];
        out.push(p[0], p[1], p[2], q[0], q[1], q[2]);
        if (outWidths)
            outWidths.push(widths ? widths[i - 1] : 1, widths ? widths[i] : 1);
    }
}
export function styledStrokes(positions: Float32Array, kinds: Uint8Array, entity: Uint32Array | undefined, style: Pick<DisplayStyle, 'wobble' | 'vertexEmphasis'>, opts: {
    dash: number;
    objectPenPx: number;
    metersPerUnit?: number;
}): StyledStrokes {
    const ink: number[] = [];
    const soft: number[] = [];
    const emphasis = style.vertexEmphasis;
    const inkWidths: number[] | null = emphasis ? [] : null;
    const wobble = style.wobble ? wobbleInUnits(style.wobble, opts.metersPerUnit ?? 1) : null;
    for (const mark of edgeMarks(positions, kinds, entity)) {
        if (mark.kind === 'valley' || mark.kind === 'mountain') {
            const before = ink.length;
            for (let i = 1; i < mark.points.length; i++)
                crease(mark.kind, mark.points[i - 1], mark.points[i], opts.dash, ink);
            if (inkWidths)
                for (let k = before; k < ink.length; k += 3)
                    inkWidths.push(1);
            continue;
        }
        const points = wobble ? sketchStroke(mark.points, wobble) : mark.points;
        if (mark.kind === 'soft')
            pushPolyline(points, soft);
        else if (inkWidths) {
            const e = emphasizePolyline(points, nominalPitchRampLength(opts.objectPenPx, length(points)));
            pushPolyline(e.points, ink, e.widths, inkWidths);
        }
        else
            pushPolyline(points, ink);
    }
    return { ink, inkWidths, soft };
}
function length(points: readonly (readonly number[])[]): number {
    let sum = 0;
    for (let i = 1; i < points.length; i++) {
        sum += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1], points[i][2] - points[i - 1][2]);
    }
    return sum;
}
