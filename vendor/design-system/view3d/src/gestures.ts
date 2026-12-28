import { DEFAULT_NAVIGATION_PRESET, DEFAULT_WHEEL_DIRECTION, resolveDragAction, type CameraAction, type NavigationModifierKeys, type NavigationPreset, type WheelDirection, } from '../../navigation/src/navigationPresets';
import { isSecondaryPress, rightPressKeys } from '../../navigation/src/rightPressArbiter';
import { PINCH_GAIN, resolveWheelAction, wheelPixelDelta, wheelZoomDelta, type WheelLike, type WheelSource, } from '../../navigation/src/wheelSource';
import { ZOOM_STEP, add, basis, dot, length, orbitBy, panBy, pointOnTargetPlane, rayThrough, scale, scrollBy, sub, type Ndc, type OrbitCamera, type Ray, type Vec3, type Viewport, } from './orbitCamera';
import { computeWheelZoom, zoomNotches } from './wheelZoom';
export const MAX_NOTCHES_PER_EVENT = 3;
export const DOLLY_PX_PER_NOTCH = 20;
export const CLICK_SLOP_PX = 4;
export interface GestureOptions {
    readonly preset?: NavigationPreset;
    readonly flatView?: boolean;
    readonly leftOrbits?: boolean;
    readonly mac?: boolean;
    readonly wheelDirection?: WheelDirection;
}
export function dragAction(button: number, keys: NavigationModifierKeys, opts: GestureOptions = {}): CameraAction | null {
    const preset = opts.preset ?? DEFAULT_NAVIGATION_PRESET;
    const flatView = opts.flatView ?? false;
    if (isSecondaryPress(button, keys.ctrlKey, opts.mac ?? false)) {
        return resolveDragAction(preset, 'right', rightPressKeys(button, keys), { flatView });
    }
    if (button === 1)
        return resolveDragAction(preset, 'middle', keys, { flatView });
    if (button === 0 && (opts.leftOrbits ?? true))
        return flatView ? 'pan' : 'orbit';
    return null;
}
export function dollyBy(cam: OrbitCamera, notches: number): OrbitCamera {
    if (!notches)
        return cam;
    const o = sub(cam.eye, cam.target);
    if (length(o) === 0)
        return cam;
    return { ...cam, eye: add(cam.target, scale(o, ZOOM_STEP ** notches)) };
}
export function applyDrag(cam: OrbitCamera, action: CameraAction, dx: number, dy: number, viewport: Viewport): OrbitCamera {
    if (action === 'orbit')
        return orbitBy(cam, dx, dy, viewport.height);
    if (action === 'pan')
        return panBy(cam, dx, dy, viewport.height);
    return dollyBy(cam, -dy / DOLLY_PX_PER_NOTCH);
}
export function wheelNotches(source: WheelSource, e: WheelLike, direction: WheelDirection = DEFAULT_WHEEL_DIRECTION): number {
    const n = zoomNotches({ deltaY: wheelZoomDelta(source, e, direction), deltaMode: e.deltaMode });
    return n * (source === 'pinch' ? PINCH_GAIN : 1);
}
export const PARALLEL_ZOOM_STEP = 1.1;
export interface WheelScene {
    near: number;
    bounds: {
        readonly center: Vec3;
        readonly radius: number;
    } | null;
    hit?: (ray: Ray) => number | null;
    parkedCredit: number;
}
export function zoomToward(cam: OrbitCamera, ndc: Ndc, notches: number, mode: 'zoom' | 'dolly', aspect: number, scene?: WheelScene): OrbitCamera {
    if (!notches || !Number.isFinite(notches))
        return cam;
    if (cam.projection === 'parallel') {
        const focus = pointOnTargetPlane(cam, ndc, aspect);
        const s = PARALLEL_ZOOM_STEP ** -notches;
        const about = (p: Vec3) => add(focus, scale(sub(p, focus), s));
        return { ...cam, eye: about(cam.eye), target: about(cam.target) };
    }
    const ray = rayThrough(cam, ndc, aspect);
    const near = scene?.near ?? length(sub(cam.target, cam.eye)) / 100;
    const bounds = scene?.bounds ?? null;
    const hit = scene?.hit;
    const result = computeWheelZoom({
        notches,
        mode,
        passThrough: 'catch',
        near,
        sceneDiagonal: bounds ? 2 * bounds.radius : null,
        firstHitBeyond: (from) => {
            if (!hit)
                return null;
            const d = hit({ origin: add(ray.origin, scale(ray.direction, from)), direction: ray.direction });
            return d === null ? null : from + d;
        },
        fallbackDistance: extentsPlaneDistance(cam, ray, bounds?.center ?? null),
        parkedCredit: scene?.parkedCredit ?? 0,
    });
    if (scene)
        scene.parkedCredit = result.parkedCredit;
    if (result.move === 0)
        return cam;
    const move = scale(ray.direction, result.move);
    return { ...cam, eye: add(cam.eye, move), target: add(cam.target, move) };
}
export function extentsPlaneDistance(cam: OrbitCamera, ray: Ray, center: Vec3 | null): number | null {
    const { forward } = basis(cam);
    const inFront = (p: Vec3) => dot(sub(p, cam.eye), forward) > 0;
    const anchor = center && inFront(center) ? center : inFront(cam.target) ? cam.target : null;
    if (!anchor)
        return null;
    const denom = dot(ray.direction, forward);
    if (Math.abs(denom) < 1e-12)
        return null;
    const t = dot(sub(anchor, ray.origin), forward) / denom;
    return t > 0 ? t : null;
}
export function applyWheel(cam: OrbitCamera, source: WheelSource, e: WheelLike, ndc: Ndc, viewport: Viewport, opts: GestureOptions = {}, scene?: WheelScene): OrbitCamera {
    const action = resolveWheelAction(source, e, { flatView: opts.flatView ?? false });
    if (action === 'orbit')
        return orbitBy(cam, -e.deltaX, -e.deltaY, viewport.height);
    if (action === 'pan') {
        const { dx, dy } = wheelPixelDelta(e);
        return scrollBy(cam, dx, dy, viewport.height);
    }
    const notches = wheelNotches(source, e, opts.wheelDirection);
    return zoomToward(cam, ndc, notches, action === 'dolly' ? 'dolly' : 'zoom', viewport.width / Math.max(viewport.height, 1), scene);
}
export function retarget(cam: OrbitCamera, point: Vec3): OrbitCamera {
    const move = sub(point, cam.target);
    return { ...cam, target: point, eye: add(cam.eye, move) };
}
