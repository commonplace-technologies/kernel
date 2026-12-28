import type { Camera } from 'three';
const PARAM_RESOLUTION = 1e-9;
export const CAMERA_SETTLE_EPSILON = PARAM_RESOLUTION;
const SNAPSHOT_LENGTH = 34;
export type CameraSettleDecision = 'layout' | 'hold' | 'keep';
export interface CameraSettleState {
    snapshot: Float64Array | null;
    lastChangeMs: number;
    pending: boolean;
}
export function createCameraSettleState(): CameraSettleState {
    return { snapshot: null, lastChangeMs: 0, pending: false };
}
function fill(out: Float64Array, camera: Camera, width: number, height: number): void {
    const m = camera.matrixWorld.elements;
    const p = camera.projectionMatrix.elements;
    for (let i = 0; i < 16; i++) {
        out[i] = m[i];
        out[16 + i] = p[i];
    }
    out[32] = width;
    out[33] = height;
}
function differs(a: Float64Array, b: Float64Array): boolean {
    for (let i = 0; i < SNAPSHOT_LENGTH; i++) {
        const x = a[i];
        const y = b[i];
        if (x === y)
            continue;
        if (!(Math.abs(x - y) <= CAMERA_SETTLE_EPSILON * Math.max(1, Math.abs(x), Math.abs(y))))
            return true;
    }
    return false;
}
const _scratch = new Float64Array(SNAPSHOT_LENGTH);
export function cameraSettleStep(state: CameraSettleState, camera: Camera, width: number, height: number, hasLayout: boolean, nowMs: number, settleMs: number): CameraSettleDecision {
    fill(_scratch, camera, width, height);
    if (!state.snapshot) {
        state.snapshot = new Float64Array(SNAPSHOT_LENGTH);
        state.snapshot.set(_scratch);
        state.lastChangeMs = nowMs;
        state.pending = true;
    }
    else if (differs(state.snapshot, _scratch)) {
        state.snapshot.set(_scratch);
        state.lastChangeMs = nowMs;
        state.pending = true;
    }
    if (!hasLayout) {
        state.pending = false;
        state.lastChangeMs = -Infinity;
        return 'layout';
    }
    if (nowMs - state.lastChangeMs < settleMs)
        return 'hold';
    if (state.pending) {
        state.pending = false;
        return 'layout';
    }
    return 'keep';
}
