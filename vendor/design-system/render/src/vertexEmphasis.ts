export const EMPHASIS_MAX_MULTIPLIER = 1.35;
export const EMPHASIS_RAMP_PEN_WIDTHS = 6;
export const EMPHASIS_MAX_RAMP_FRACTION = 0.3;
export const EMPHASIS_NOMINAL_MARK_PX = 96;
export const EMPHASIS_RAMP_SUBDIVISIONS = 4;
export function paperRampLength(penWidth: number, markLength: number): number {
    if (!(penWidth > 0) || !(markLength > 0))
        return 0;
    return Math.min(EMPHASIS_RAMP_PEN_WIDTHS * penWidth, EMPHASIS_MAX_RAMP_FRACTION * markLength);
}
export function nominalPitchRampLength(penWidthPx: number, markLength: number): number {
    if (!(penWidthPx > 0) || !(markLength > 0))
        return 0;
    const fraction = Math.min(EMPHASIS_MAX_RAMP_FRACTION, (EMPHASIS_RAMP_PEN_WIDTHS * penWidthPx) / EMPHASIS_NOMINAL_MARK_PX);
    return fraction * markLength;
}
export function emphasisMultiplierAt(d: number, markLength: number, rampLength: number): number {
    if (!(markLength > 0) || !(rampLength > 0))
        return 1;
    const ramp = Math.min(rampLength, EMPHASIS_MAX_RAMP_FRACTION * markLength);
    const dNear = Math.max(0, Math.min(d, markLength - d));
    if (dNear >= ramp)
        return 1;
    const t = dNear / ramp;
    const s = t * t * (3 - 2 * t);
    return EMPHASIS_MAX_MULTIPLIER - (EMPHASIS_MAX_MULTIPLIER - 1) * s;
}
export type Point = readonly number[];
export interface EmphasizedPolyline {
    points: number[][];
    widths: number[];
}
function distance(a: Point, b: Point): number {
    let sum = 0;
    for (let i = 0; i < a.length; i++)
        sum += (a[i] - b[i]) ** 2;
    return Math.sqrt(sum);
}
export function emphasizePolyline(points: readonly Point[], rampLength: number): EmphasizedPolyline {
    const copy = () => ({ points: points.map((p) => [...p]), widths: points.map(() => 1) });
    if (points.length < 2)
        return copy();
    const cum: number[] = [0];
    for (let i = 1; i < points.length; i++)
        cum.push(cum[i - 1] + distance(points[i], points[i - 1]));
    const markLength = cum[cum.length - 1];
    const ramp = Math.min(rampLength, EMPHASIS_MAX_RAMP_FRACTION * markLength);
    if (!(markLength > 0) || !(ramp > 0))
        return copy();
    const at = new Set<number>(cum);
    for (let k = 1; k <= EMPHASIS_RAMP_SUBDIVISIONS; k++) {
        at.add((ramp * k) / EMPHASIS_RAMP_SUBDIVISIONS);
        at.add(markLength - (ramp * k) / EMPHASIS_RAMP_SUBDIVISIONS);
    }
    const eps = markLength * 1e-9;
    const sorted = [...at].filter((d) => d > -eps && d < markLength + eps).sort((a, b) => a - b);
    const out: EmphasizedPolyline = { points: [], widths: [] };
    let seg = 0;
    let prev = Number.NEGATIVE_INFINITY;
    for (const d of sorted) {
        if (d - prev < eps)
            continue;
        prev = d;
        while (seg < points.length - 2 && d > cum[seg + 1])
            seg++;
        const len = cum[seg + 1] - cum[seg];
        const t = len > 0 ? Math.max(0, Math.min(1, (d - cum[seg]) / len)) : 0;
        const a = points[seg];
        const b = points[seg + 1];
        out.points.push(a.map((v, i) => v + (b[i] - v) * t));
        out.widths.push(emphasisMultiplierAt(d, markLength, ramp));
    }
    return out;
}
