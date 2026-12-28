export const GROUND_GRID_MIN_SPACING_PX = 20;
export const GROUND_GRID_FADE_SPAN = 2;
export const GROUND_LADDER_MAX_RUNGS = 24;
const METERS_PER_INCH = 0.0254;
export type GroundUnits = 'metric' | 'imperial';
export const METRIC_GROUND_RUNGS_M: readonly number[] = Object.freeze(Array.from({ length: 16 }, (_, i) => 10 ** (i - 9)));
export const IMPERIAL_GROUND_RUNGS_IN: readonly number[] = Object.freeze([
    1 / 4096, 1 / 1024, 1 / 256, 1 / 64, 1 / 16, 1 / 4, 1, 12, 120, 1200, 12000, 120000, 1200000, 12000000,
]);
const IMPERIAL_GROUND_RUNGS_M: readonly number[] = Object.freeze(IMPERIAL_GROUND_RUNGS_IN.map((inches) => inches * METERS_PER_INCH));
export function groundLadder(units: GroundUnits): readonly number[] {
    return units === 'imperial' ? IMPERIAL_GROUND_RUNGS_M : METRIC_GROUND_RUNGS_M;
}
function smooth01(u: number): number {
    const c = Math.min(1, Math.max(0, u));
    return c * c * (3 - 2 * c);
}
export interface GroundLevel {
    readonly index: number;
    readonly cell: number;
    readonly major: number;
    readonly fade: number;
}
export function levelFor(pxPerMeter: number, units: GroundUnits, minPx = GROUND_GRID_MIN_SPACING_PX): GroundLevel {
    const rungs = groundLadder(units);
    const n = rungs.length;
    let i = 0;
    while (i < n && rungs[i] * pxPerMeter < minPx)
        i++;
    if (i === n)
        return { index: n - 1, cell: rungs[n - 1], major: rungs[n - 1], fade: 0 };
    const ratio = i > 0 ? rungs[i] / rungs[i - 1] : rungs[1] / rungs[0];
    const spacing = rungs[i] * pxPerMeter;
    const band = Math.min(ratio, GROUND_GRID_FADE_SPAN);
    const fade = smooth01(Math.log(spacing / minPx) / Math.log(band));
    return { index: i, cell: rungs[i], major: rungs[Math.min(i + 1, n - 1)], fade };
}
export interface GroundRungWeight {
    readonly rung: number;
    readonly alpha: number;
    readonly emphasis: number;
}
export function groundGridWeights(pxPerMeter: number, units: GroundUnits, minPx = GROUND_GRID_MIN_SPACING_PX): GroundRungWeight[] {
    const rungs = groundLadder(units);
    const level = levelFor(pxPerMeter, units, minPx);
    const t = 1 - level.fade;
    const out: GroundRungWeight[] = [];
    const i = level.index;
    if (level.fade > 0)
        out.push({ rung: rungs[i], alpha: level.fade, emphasis: 0 });
    if (i + 1 < rungs.length)
        out.push({ rung: rungs[i + 1], alpha: 1, emphasis: 1 - t });
    if (i + 2 < rungs.length && t > 0)
        out.push({ rung: rungs[i + 2], alpha: t, emphasis: 1 });
    return out;
}
