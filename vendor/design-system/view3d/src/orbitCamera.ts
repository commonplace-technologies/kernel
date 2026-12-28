export type Vec3 = readonly [
    number,
    number,
    number
];
export type Projection = 'perspective' | 'parallel';
export interface OrbitCamera {
    readonly eye: Vec3;
    readonly target: Vec3;
    readonly fov: number;
    readonly projection: Projection;
    readonly poleUp: Vec3;
}
export interface Viewport {
    readonly width: number;
    readonly height: number;
}
export type Ndc = readonly [
    number,
    number
];
export const WORLD_UP: Vec3 = [0, 0, 1];
export const DEFAULT_FOV = 45;
export const ZOOM_STEP = 1 / 1.1;
export const POLE_MARGIN = 1e-3;
export const FIT_MARGIN = 1.15;
export const EMPTY_DISTANCE_M = 17.3;
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export function normalize(a: Vec3): Vec3 {
    const l = length(a);
    return l > 0 ? scale(a, 1 / l) : [0, 0, 0];
}
const lerpAbout = (p: Vec3, focus: Vec3, s: number): Vec3 => add(focus, scale(sub(p, focus), s));
export function distance(cam: OrbitCamera): number {
    return length(sub(cam.target, cam.eye));
}
export interface CameraBasis {
    readonly forward: Vec3;
    readonly right: Vec3;
    readonly up: Vec3;
}
export function basis(cam: OrbitCamera): CameraBasis {
    const forward = normalize(sub(cam.target, cam.eye));
    let right = cross(forward, WORLD_UP);
    if (length(right) < 1e-9)
        right = cross(forward, cam.poleUp);
    if (length(right) < 1e-9)
        right = cross(forward, [0, 1, 0]);
    right = normalize(right);
    return { forward, right, up: cross(right, forward) };
}
export function halfHeightAtTarget(cam: OrbitCamera): number {
    return Math.max(distance(cam) * Math.tan((cam.fov * Math.PI) / 360), 1e-9);
}
export function worldPerPixel(cam: OrbitCamera, viewportHeight: number): number {
    return viewportHeight > 0 ? (2 * halfHeightAtTarget(cam)) / viewportHeight : 0;
}
export function parallelHalfExtents(cam: OrbitCamera, aspect: number): {
    halfWidth: number;
    halfHeight: number;
} {
    const halfHeight = halfHeightAtTarget(cam);
    return { halfWidth: halfHeight * aspect, halfHeight };
}
export function toNdc(x: number, y: number, viewport: Viewport): Ndc {
    return [(x / viewport.width) * 2 - 1, -(y / viewport.height) * 2 + 1];
}
export function pointOnTargetPlane(cam: OrbitCamera, ndc: Ndc, aspect: number): Vec3 {
    const { right, up } = basis(cam);
    const h = halfHeightAtTarget(cam);
    return add(add(cam.target, scale(right, ndc[0] * h * aspect)), scale(up, ndc[1] * h));
}
export interface Ray {
    readonly origin: Vec3;
    readonly direction: Vec3;
}
export function rayThrough(cam: OrbitCamera, ndc: Ndc, aspect: number): Ray {
    const onPlane = pointOnTargetPlane(cam, ndc, aspect);
    if (cam.projection === 'parallel') {
        const { forward } = basis(cam);
        return { origin: sub(onPlane, scale(forward, distance(cam))), direction: forward };
    }
    return { origin: cam.eye, direction: normalize(sub(onPlane, cam.eye)) };
}
export function project(cam: OrbitCamera, p: Vec3, viewport: Viewport): {
    x: number;
    y: number;
    depth: number;
} {
    const { forward, right, up } = basis(cam);
    const rel = sub(p, cam.eye);
    const depth = dot(rel, forward);
    const h = halfHeightAtTarget(cam);
    const aspect = viewport.width / viewport.height;
    const half = cam.projection === 'parallel' ? h : h * (depth / distance(cam));
    const nx = dot(rel, right) / (half * aspect);
    const ny = dot(rel, up) / half;
    return { x: ((nx + 1) / 2) * viewport.width, y: ((1 - ny) / 2) * viewport.height, depth };
}
export function clipPlanes(radius: number): {
    near: number;
    far: number;
} {
    const r = Math.max(radius, 1e-6);
    return { near: r / 100, far: r * 100 };
}
export function orbitBy(cam: OrbitCamera, dx: number, dy: number, viewportHeight: number): OrbitCamera {
    if (viewportHeight <= 0)
        return cam;
    const o = sub(cam.eye, cam.target);
    const r = length(o);
    if (r === 0)
        return cam;
    const horizontal = Math.hypot(o[0], o[1]);
    const azimuth = horizontal > 1e-9 * r ? Math.atan2(o[1], o[0]) : Math.atan2(-cam.poleUp[1] * Math.sign(o[2] || 1), -cam.poleUp[0] * Math.sign(o[2] || 1));
    const polar = Math.acos(Math.max(-1, Math.min(1, o[2] / r)));
    const turn = (2 * Math.PI) / viewportHeight;
    const a = azimuth - turn * dx;
    const p = Math.max(POLE_MARGIN, Math.min(Math.PI - POLE_MARGIN, polar - turn * dy));
    const offset: Vec3 = [r * Math.sin(p) * Math.cos(a), r * Math.sin(p) * Math.sin(a), r * Math.cos(p)];
    return { ...cam, eye: add(cam.target, offset) };
}
export function panBy(cam: OrbitCamera, dx: number, dy: number, viewportHeight: number): OrbitCamera {
    const wpp = worldPerPixel(cam, viewportHeight);
    const { right, up } = basis(cam);
    const move = add(scale(right, -dx * wpp), scale(up, dy * wpp));
    return { ...cam, eye: add(cam.eye, move), target: add(cam.target, move) };
}
export function scrollBy(cam: OrbitCamera, dx: number, dy: number, viewportHeight: number): OrbitCamera {
    return panBy(cam, -dx, -dy, viewportHeight);
}
export function zoomAt(cam: OrbitCamera, ndc: Ndc, notches: number, aspect: number): OrbitCamera {
    if (!notches)
        return cam;
    const focus = pointOnTargetPlane(cam, ndc, aspect);
    const s = ZOOM_STEP ** notches;
    return { ...cam, eye: lerpAbout(cam.eye, focus, s), target: lerpAbout(cam.target, focus, s) };
}
export function withProjection(cam: OrbitCamera, projection: Projection): OrbitCamera {
    return projection === cam.projection ? cam : { ...cam, projection };
}
export type ViewPresetName = 'plan' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'iso';
export const VIEW_PRESET_NAMES: readonly ViewPresetName[] = ['plan', 'front', 'back', 'left', 'right', 'iso'];
export const VIEW_PRESETS: Readonly<Record<ViewPresetName, {
    readonly from: Vec3;
    readonly up: Vec3;
}>> = {
    plan: { from: [0, 0, 1], up: [0, 1, 0] },
    bottom: { from: [0, 0, -1], up: [0, -1, 0] },
    front: { from: [0, -1, 0], up: [0, 0, 1] },
    back: { from: [0, 1, 0], up: [0, 0, 1] },
    left: { from: [-1, 0, 0], up: [0, 0, 1] },
    right: { from: [1, 0, 0], up: [0, 0, 1] },
    iso: { from: normalize([1, -1, 1]), up: [0, 0, 1] },
};
export function fitDistance(radius: number, fov: number, aspect: number, margin = FIT_MARGIN): number {
    const halfV = (fov * Math.PI) / 360;
    const halfH = Math.atan(Math.tan(halfV) * aspect);
    return (margin * Math.max(radius, 1e-6)) / Math.sin(Math.min(halfV, halfH));
}
function fitDirection(cam: OrbitCamera, from?: Vec3): Vec3 {
    const along = normalize(from ?? sub(cam.eye, cam.target));
    return length(along) === 0 ? VIEW_PRESETS.iso.from : along;
}
export function parallelFitDistance(radius: number, fov: number, aspect: number, margin = FIT_MARGIN): number {
    const halfHeight = margin * Math.max(radius, 1e-6) * Math.max(1, 1 / Math.max(aspect, 1e-9));
    return halfHeight / Math.tan((fov * Math.PI) / 360);
}
export function fitSphere(cam: OrbitCamera, center: Vec3, radius: number, aspect: number, from?: Vec3): OrbitCamera {
    const along = fitDirection(cam, from);
    const d = cam.projection === 'parallel' ? parallelFitDistance(radius, cam.fov, aspect) : fitDistance(radius, cam.fov, aspect);
    return { ...cam, target: center, eye: add(center, scale(along, d)) };
}
export interface ViewInsets {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
}
export function clearRegionOf(viewport: Viewport, insets?: ViewInsets | null): {
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
} {
    const w = viewport.width > 0 ? viewport.width : 1;
    const h = viewport.height > 0 ? viewport.height : 1;
    const ok = (n: number) => Number.isFinite(n) && n >= 0;
    if (!insets || ![insets.top, insets.right, insets.bottom, insets.left].every(ok))
        return { width: w, height: h, offsetX: 0, offsetY: 0 };
    const cw = w - insets.left - insets.right;
    const ch = h - insets.top - insets.bottom;
    if (cw < 1 || ch < 1)
        return { width: w, height: h, offsetX: 0, offsetY: 0 };
    return { width: cw, height: ch, offsetX: (insets.left - insets.right) / 2, offsetY: (insets.top - insets.bottom) / 2 };
}
export function fitInClearRegion(cam: OrbitCamera, center: Vec3, radius: number | null, viewport: Viewport, insets?: ViewInsets | null, opts: {
    from?: Vec3;
    emptyDistance?: number;
} = {}): OrbitCamera {
    const region = clearRegionOf(viewport, insets);
    const h = viewport.height > 0 ? viewport.height : 1;
    const along = fitDirection(cam, opts.from);
    const tanHalf = Math.tan((cam.fov * Math.PI) / 360);
    let d: number;
    if (radius === null)
        d = opts.emptyDistance ?? EMPTY_DISTANCE_M;
    else if (cam.projection === 'parallel') {
        d = (FIT_MARGIN * Math.max(radius, 1e-6) * h) / Math.min(region.width, region.height) / tanHalf;
    }
    else {
        const clearFov = (2 * Math.atan(tanHalf * (region.height / h)) * 180) / Math.PI;
        d = fitDistance(radius, clearFov, region.width / region.height);
    }
    const framed: OrbitCamera = { ...cam, target: center, eye: add(center, scale(along, d)) };
    return region.offsetX || region.offsetY ? panBy(framed, region.offsetX, region.offsetY, h) : framed;
}
export function viewPreset(cam: OrbitCamera, name: ViewPresetName, center: Vec3, radius: number, aspect: number): OrbitCamera {
    const preset = VIEW_PRESETS[name];
    const turned = withProjection({ ...cam, poleUp: preset.up }, name === 'iso' ? cam.projection : 'parallel');
    return fitSphere(turned, center, radius, aspect, preset.from);
}
export function initialCamera(center: Vec3, radius: number, aspect: number, fov = DEFAULT_FOV, projection: Projection = 'parallel'): OrbitCamera {
    const base: OrbitCamera = { eye: [0, 0, 0], target: center, fov, projection, poleUp: [0, 1, 0] };
    return fitSphere(base, center, radius, aspect, VIEW_PRESETS.iso.from);
}
