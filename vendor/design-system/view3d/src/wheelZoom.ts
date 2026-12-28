export const ZOOM_FRACTION_PER_NOTCH = 1 - 1 / 1.1;
export const PASS_THROUGH_NOTCHES = 0.9;
const MAX_NOTCHES_PER_EVENT = 3;
const PARKED_SLACK = 1.5;
const MAX_PASS_LAYERS = 8;
export interface WheelZoomInput {
    readonly notches: number;
    readonly mode: 'zoom' | 'dolly';
    readonly passThrough: 'catch' | 'free';
    readonly near: number;
    readonly sceneDiagonal: number | null;
    readonly firstHitBeyond: (from: number) => number | null;
    readonly fallbackDistance: number | null;
    readonly parkedCredit: number;
}
export interface WheelZoomResult {
    readonly move: number;
    readonly outcome: 'step' | 'caught' | 'parked' | 'passed' | 'none';
    readonly parkedCredit: number;
}
export function zoomStandoff(near: number, sceneDiagonal: number | null): number {
    return Math.max(3 * near, 0.005 * (sceneDiagonal ?? 0));
}
export function zoomStepFloor(near: number, sceneDiagonal: number | null): number {
    return Math.max(2 * near, 0.002 * (sceneDiagonal ?? 0));
}
export function zoomNotches(e: {
    deltaY: number;
    deltaMode: number;
}): number {
    const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 800 : 1);
    const n = -px / 100;
    return Math.max(-MAX_NOTCHES_PER_EVENT, Math.min(MAX_NOTCHES_PER_EVENT, n));
}
export function computeWheelZoom(input: WheelZoomInput): WheelZoomResult {
    const { notches: n, near, sceneDiagonal } = input;
    if (n === 0 || !Number.isFinite(n))
        return { move: 0, outcome: 'none', parkedCredit: input.parkedCredit };
    const floor = zoomStepFloor(near, sceneDiagonal);
    const standoff = zoomStandoff(near, sceneDiagonal);
    if (input.mode === 'dolly') {
        const unit = sceneDiagonal
            ? Math.max(0.02 * sceneDiagonal, floor)
            : Math.max(0.1 * (input.fallbackDistance ?? 10), floor);
        return { move: unit * n, outcome: 'step', parkedCredit: 0 };
    }
    const hit = input.firstHitBeyond(near);
    const target = hit ?? input.fallbackDistance ?? 10 * floor;
    if (n < 0) {
        const grow = Math.pow(1 - ZOOM_FRACTION_PER_NOTCH, n) - 1;
        return { move: -Math.max(grow * target, floor * -n), outcome: 'step', parkedCredit: 0 };
    }
    const step = Math.max((1 - Math.pow(1 - ZOOM_FRACTION_PER_NOTCH, n)) * target, floor * n);
    if (hit === null)
        return { move: step, outcome: 'step', parkedCredit: 0 };
    if (input.passThrough === 'catch' && hit <= standoff * PARKED_SLACK) {
        const credit = input.parkedCredit + n;
        if (credit < PASS_THROUGH_NOTCHES)
            return { move: 0, outcome: 'parked', parkedCredit: credit };
        return { move: passThroughLanding(hit, standoff, input.firstHitBeyond), outcome: 'passed', parkedCredit: 0 };
    }
    if (hit - step >= standoff)
        return { move: step, outcome: 'step', parkedCredit: 0 };
    if (input.passThrough === 'catch') {
        return { move: Math.max(0, hit - standoff), outcome: 'caught', parkedCredit: 0 };
    }
    return { move: passThroughLanding(hit, standoff, input.firstHitBeyond), outcome: 'passed', parkedCredit: 0 };
}
function passThroughLanding(hit: number, standoff: number, firstHitBeyond: (from: number) => number | null): number {
    let passed = hit;
    for (let i = 0; i < MAX_PASS_LAYERS; i++) {
        const next = firstHitBeyond(passed + 1e-9 * (1 + passed));
        if (next === null || next >= passed + 2 * standoff)
            break;
        passed = next;
    }
    return passed + standoff;
}
