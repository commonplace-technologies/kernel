import { Matrix4, Vector3 } from 'three';
const PLAN_VIEW_TILT = 1e-3;
export type ViewPresetName = 'plan' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'iso';
export const VIEW_PRESET_NAMES: readonly ViewPresetName[] = [
    'plan',
    'front',
    'back',
    'left',
    'right',
    'iso',
];
export const VIEW_PRESET_LABELS: Record<ViewPresetName, string> = {
    plan: 'Plan',
    bottom: 'Bottom',
    front: 'Front',
    back: 'Back',
    left: 'Left',
    right: 'Right',
    iso: 'Iso',
};
export const VIEW_PRESET_TILT = PLAN_VIEW_TILT;
export const VIEW_PRESET_ORBIT_DOT = 0.9999;
const WORLD_UP = new Vector3(0, 0, 1);
const LOCAL_VIEW_DIR: Record<ViewPresetName, [
    number,
    number,
    number
]> = {
    plan: [0, 0, 1],
    bottom: [0, 0, -1],
    front: [0, -1, 0],
    back: [0, 1, 0],
    left: [-1, 0, 0],
    right: [1, 0, 0],
    iso: [1, -1, 1],
};
const LOCAL_UP_HINT: Record<ViewPresetName, [
    number,
    number,
    number
]> = {
    plan: [0, 1, 0],
    bottom: [0, -1, 0],
    front: [0, 0, 1],
    back: [0, 0, 1],
    left: [0, 0, 1],
    right: [0, 0, 1],
    iso: [0, 0, 1],
};
export interface ViewPresetFrameVectors {
    viewDir: Vector3;
    upHint: Vector3;
}
export function computeViewPresetFrameVectors(preset: ViewPresetName, ccsToWcs: Matrix4): ViewPresetFrameVectors {
    return {
        viewDir: new Vector3(...LOCAL_VIEW_DIR[preset])
            .normalize()
            .transformDirection(ccsToWcs),
        upHint: new Vector3(...LOCAL_UP_HINT[preset])
            .normalize()
            .transformDirection(ccsToWcs),
    };
}
export function computeViewPresetViewDir(preset: ViewPresetName, ccsToWcs: Matrix4): Vector3 {
    const { viewDir: dir, upHint } = computeViewPresetFrameVectors(preset, ccsToWcs);
    const cosTilt = Math.cos(VIEW_PRESET_TILT);
    const upDot = dir.dot(WORLD_UP);
    if (Math.abs(upDot) >= cosTilt) {
        dir.addScaledVector(upHint, -Math.sign(upDot) * VIEW_PRESET_TILT).normalize();
    }
    return dir;
}
