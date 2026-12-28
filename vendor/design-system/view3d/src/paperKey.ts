import type { Vec3 } from './orbitCamera';
export interface PaperKeyOffset {
    readonly azimuth: number;
    readonly elevation: number;
}
export const DEFAULT_PAPER_KEY: PaperKeyOffset = Object.freeze({ azimuth: 30, elevation: 45 });
export const HEADLIGHT_PAPER_KEY: PaperKeyOffset = Object.freeze({ azimuth: 0, elevation: 0 });
const RAD = Math.PI / 180;
function sub(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a: Vec3, b: Vec3): Vec3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a: Vec3): Vec3 { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
export function paperKeyDirection(eye: Vec3, target: Vec3, poleUp: Vec3, offset: PaperKeyOffset = DEFAULT_PAPER_KEY): Vec3 {
    const toEye = norm(sub(eye, target));
    const forward: Vec3 = [-toEye[0], -toEye[1], -toEye[2]];
    let right = cross(forward, [0, 0, 1]);
    if (Math.hypot(right[0], right[1], right[2]) < 1e-6)
        right = cross(forward, poleUp);
    right = norm(right);
    const up = cross(right, forward);
    const az = offset.azimuth * RAD;
    const el = offset.elevation * RAD;
    const ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(el), se = Math.sin(el);
    return norm([
        ce * (ca * toEye[0] - sa * right[0]) + se * up[0],
        ce * (ca * toEye[1] - sa * right[1]) + se * up[1],
        ce * (ca * toEye[2] - sa * right[2]) + se * up[2],
    ]);
}
