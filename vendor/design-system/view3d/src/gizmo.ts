import { add, basis, length, sub, type OrbitCamera, type Vec3, type ViewPresetName } from './orbitCamera';
export const GIZMO_SIZE_PX = 96;
export const GIZMO_TOP_PX = 8;
export const GIZMO_RIGHT_PX = 8;
export type GizmoCorner = 'top-right' | 'top-left';
export const GIZMO_AXIS_PX = 34;
export const GIZMO_BALL_PX = 9;
export const GIZMO_NEG_BALL_PX = 7.5;
export const GIZMO_CENTER_PX = 5;
export const GIZMO_BUTTON_PX = 24;
export const GIZMO_IDLE_OPACITY = 0.5;
export const GIZMO_CLICK_SLOP_PX = 3;
export const GIZMO_ORBIT_PX_PER_TURN = 2 * GIZMO_SIZE_PX;
export interface GizmoAxis {
    readonly axis: 0 | 1 | 2;
    readonly sign: 1 | -1;
}
export const GIZMO_AXES: readonly GizmoAxis[] = [
    { axis: 0, sign: 1 }, { axis: 1, sign: 1 }, { axis: 2, sign: 1 },
    { axis: 0, sign: -1 }, { axis: 1, sign: -1 }, { axis: 2, sign: -1 },
];
const NAMES = ['X', 'Y', 'Z'];
export const gizmoLabel = (a: GizmoAxis): string => `${a.sign > 0 ? '' : '−'}${NAMES[a.axis]}`;
export interface GizmoBall extends GizmoAxis {
    readonly x: number;
    readonly y: number;
    readonly depth: number;
}
export function gizmoLayout(cam: OrbitCamera): GizmoBall[] {
    const { right, up, forward } = basis(cam);
    return GIZMO_AXES.map((a) => {
        const d: Vec3 = [a.axis === 0 ? a.sign : 0, a.axis === 1 ? a.sign : 0, a.axis === 2 ? a.sign : 0];
        const dot = (v: Vec3): number => v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
        return { ...a, x: dot(right) * GIZMO_AXIS_PX, y: -dot(up) * GIZMO_AXIS_PX, depth: -dot(forward) };
    }).sort((p, q) => p.depth - q.depth);
}
export function gizmoBallAt(balls: readonly GizmoBall[], x: number, y: number): GizmoBall | null {
    for (let i = balls.length - 1; i >= 0; i--) {
        const b = balls[i];
        const r = b.sign > 0 ? GIZMO_BALL_PX : GIZMO_NEG_BALL_PX;
        if (Math.hypot(x - b.x, y - b.y) <= r + 1)
            return b;
    }
    return null;
}
const PRESET: Record<string, ViewPresetName> = { '2:1': 'plan', '2:-1': 'bottom', '1:-1': 'front', '1:1': 'back', '0:1': 'right', '0:-1': 'left' };
export function gizmoPreset(a: GizmoAxis): ViewPresetName {
    return PRESET[`${a.axis}:${a.sign}`];
}
export function gizmoClickPreset(cam: OrbitCamera, a: GizmoAxis): ViewPresetName {
    const { forward } = basis(cam);
    const facing = -forward[a.axis] * a.sign > 0.9999;
    return gizmoPreset(facing ? { axis: a.axis, sign: (-a.sign) as 1 | -1 } : a);
}
const turnZ = (v: Vec3, angle: number): Vec3 => {
    const c = Math.cos(angle), s = Math.sin(angle);
    return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
};
export function turnQuarter(cam: OrbitCamera, sense: 1 | -1): OrbitCamera {
    const o = sub(cam.eye, cam.target);
    const lookingUp = o[2] < -0.5 * length(o);
    const angle = (Math.PI / 2) * sense * (lookingUp ? -1 : 1);
    return { ...cam, eye: add(cam.target, turnZ(o, angle)), poleUp: turnZ(cam.poleUp, angle) };
}
