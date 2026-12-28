import { Matrix4, Quaternion, Spherical, Vector3 } from 'three';
import { VIEW_PRESET_ORBIT_DOT, computeViewPresetViewDir, type ViewPresetName, } from './viewPresets';
const ORBIT_POLAR_MARGIN = 1e-3;
export const ORIENTATION_GIZMO_SIZE_PX = 96;
export const ORIENTATION_GIZMO_TOP_PX = 40;
export const ORIENTATION_GIZMO_RIGHT_PX = 8;
export const ORIENTATION_GIZMO_AXIS_PX = 34;
export const ORIENTATION_GIZMO_BALL_PX = 9;
export const ORIENTATION_GIZMO_NEG_BALL_PX = 7.5;
export const ORIENTATION_GIZMO_BACKDROP_PX = ORIENTATION_GIZMO_SIZE_PX / 2 - 1;
export const ORIENTATION_GIZMO_ORBIT_RAD_PER_PX = Math.PI / ORIENTATION_GIZMO_SIZE_PX;
export const ORIENTATION_GIZMO_CLICK_SLOP_PX = 3;
export const ORIENTATION_GIZMO_ALIGNED_DOT = 0.9999;
export const ORIENTATION_GIZMO_CENTER_PX = 5;
export const ORIENTATION_GIZMO_BUTTON_PX = 24;
export const ORIENTATION_GIZMO_IDLE_OPACITY = 0.5;
const POLAR_EPS = ORBIT_POLAR_MARGIN;
export type GizmoAxis = 'x' | 'y' | 'z';
export interface GizmoAxisId {
    axis: GizmoAxis;
    sign: 1 | -1;
}
export function gizmoAxisKey(id: GizmoAxisId): string {
    return `${id.sign > 0 ? '+' : '-'}${id.axis}`;
}
export const GIZMO_AXES: readonly GizmoAxisId[] = [
    { axis: 'x', sign: 1 },
    { axis: 'y', sign: 1 },
    { axis: 'z', sign: 1 },
    { axis: 'x', sign: -1 },
    { axis: 'y', sign: -1 },
    { axis: 'z', sign: -1 },
];
const AXIS_INDEX: Record<GizmoAxis, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };
export interface GizmoBallLayout extends GizmoAxisId {
    x: number;
    y: number;
    depth: number;
}
const _dir = new Vector3();
const _invView = new Quaternion();
export function layoutOrientationGizmo(cameraQuaternion: Quaternion, ccsToWcs: Matrix4): GizmoBallLayout[] {
    _invView.copy(cameraQuaternion).invert();
    const balls: GizmoBallLayout[] = GIZMO_AXES.map((id) => {
        _dir.set(0, 0, 0).setComponent(AXIS_INDEX[id.axis], id.sign);
        _dir.transformDirection(ccsToWcs).applyQuaternion(_invView);
        return {
            ...id,
            x: _dir.x * ORIENTATION_GIZMO_AXIS_PX,
            y: -_dir.y * ORIENTATION_GIZMO_AXIS_PX,
            depth: _dir.z,
        };
    });
    return balls.sort((a, b) => a.depth - b.depth || a.sign - b.sign);
}
export function pickOrientationGizmoBall(balls: readonly GizmoBallLayout[], px: number, py: number): GizmoBallLayout | null {
    for (let i = balls.length - 1; i >= 0; i--) {
        const b = balls[i];
        const r = b.sign > 0 ? ORIENTATION_GIZMO_BALL_PX : ORIENTATION_GIZMO_NEG_BALL_PX;
        const dx = px - b.x;
        const dy = py - b.y;
        if (dx * dx + dy * dy <= r * r)
            return b;
    }
    return null;
}
export function hitsOrientationGizmoCenter(px: number, py: number): boolean {
    return px * px + py * py <= ORIENTATION_GIZMO_CENTER_PX ** 2;
}
export function presetForGizmoAxis(id: GizmoAxisId): ViewPresetName {
    switch (id.axis) {
        case 'x': return id.sign > 0 ? 'right' : 'left';
        case 'y': return id.sign > 0 ? 'back' : 'front';
        case 'z': return id.sign > 0 ? 'plan' : 'bottom';
    }
}
export function presetForGizmoClick(id: GizmoAxisId, viewDir: Vector3, ccsToWcs: Matrix4): ViewPresetName {
    _dir.set(0, 0, 0).setComponent(AXIS_INDEX[id.axis], id.sign).transformDirection(ccsToWcs);
    const aligned = _dir.dot(viewDir) > ORIENTATION_GIZMO_ALIGNED_DOT;
    return presetForGizmoAxis(aligned ? { axis: id.axis, sign: id.sign > 0 ? -1 : 1 } : id);
}
const _offset = new Vector3();
const _spherical = new Spherical();
const _toYUp = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(0, 1, 0));
const _fromYUp = _toYUp.clone().invert();
export function orbitCameraPosition(position: Vector3, target: Vector3, dxPx: number, dyPx: number): Vector3 {
    _offset.subVectors(position, target).applyQuaternion(_toYUp);
    _spherical.setFromVector3(_offset);
    _spherical.theta -= dxPx * ORIENTATION_GIZMO_ORBIT_RAD_PER_PX;
    _spherical.phi -= dyPx * ORIENTATION_GIZMO_ORBIT_RAD_PER_PX;
    _spherical.phi = Math.min(Math.PI - POLAR_EPS, Math.max(POLAR_EPS, _spherical.phi));
    _spherical.makeSafe();
    return new Vector3().setFromSpherical(_spherical).applyQuaternion(_fromYUp).add(target);
}
const _turnOffset = new Vector3();
const WORLD_Z = new Vector3(0, 0, 1);
export function turnViewQuarter(position: Vector3, target: Vector3, sense: 1 | -1): Vector3 {
    _turnOffset.subVectors(position, target);
    const lookingUp = _turnOffset.z < -0.5 * _turnOffset.length();
    const angle = (Math.PI / 2) * sense * (lookingUp ? -1 : 1);
    return _turnOffset.applyAxisAngle(WORLD_Z, angle).add(target).clone();
}
const PRESETS_BY_MATCH_ORDER: readonly ViewPresetName[] = [
    'plan', 'bottom', 'front', 'back', 'left', 'right', 'iso',
];
export function presetMatchingViewDir(viewDir: Vector3, ccsToWcs: Matrix4): ViewPresetName | null {
    for (const name of PRESETS_BY_MATCH_ORDER) {
        if (computeViewPresetViewDir(name, ccsToWcs).dot(viewDir) >= VIEW_PRESET_ORBIT_DOT)
            return name;
    }
    return null;
}
