import { zoomToward, type WheelScene } from './gestures';
import { orbitBy, panBy, toNdc, type OrbitCamera, type Vec3, type Viewport } from './orbitCamera';
import { orbitAbout, reseatTarget } from './pivotOrbit';
import { createTouchCameraGesture, pinchNotches, type TouchCameraGesture, type TouchPoint } from './touchGesture';
export type TouchCameraModel = 'trackball' | 'simultaneous' | 'classified';
export const TOUCH_CAMERA_MODELS: readonly TouchCameraModel[] = ['trackball', 'simultaneous', 'classified'];
export const DEFAULT_TOUCH_CAMERA: TouchCameraModel = 'trackball';
export const TOUCH_CAMERA_KEY = 'commonplace.touchCamera';
export { CLASSIFY_PX } from './touchGesture';
export function getTouchCameraModel(storage?: Pick<Storage, 'getItem'> | null): TouchCameraModel {
    try {
        const s = storage === undefined ? (typeof localStorage === 'undefined' ? null : localStorage) : storage;
        const v = s?.getItem(TOUCH_CAMERA_KEY);
        return (TOUCH_CAMERA_MODELS as readonly string[]).includes(v ?? '') ? (v as TouchCameraModel) : DEFAULT_TOUCH_CAMERA;
    }
    catch {
        return DEFAULT_TOUCH_CAMERA;
    }
}
export interface Finger {
    readonly x: number;
    readonly y: number;
    readonly id?: number;
}
export interface TouchCameraOptions {
    readonly model?: TouchCameraModel;
    readonly flatView?: boolean;
    readonly scene?: WheelScene;
    readonly orbitPivot?: (x: number, y: number) => Vec3 | null;
}
export class TouchCamera {
    private gesture: TouchCameraGesture | null = null;
    private model: TouchCameraModel | null = null;
    private flat = false;
    private height = 1;
    private pivot: Vec3 | null = null;
    private orbiting = false;
    reset(): void {
        this.gesture = null;
        this.model = null;
        this.pivot = null;
        this.orbiting = false;
    }
    get orbitPivot(): Vec3 | null {
        return this.pivot;
    }
    move(cam: OrbitCamera, fingers: readonly Finger[], viewport: Viewport, opts: TouchCameraOptions = {}): OrbitCamera {
        if (fingers.length < 2) {
            this.reset();
            return cam;
        }
        const model = opts.model ?? DEFAULT_TOUCH_CAMERA;
        if (!this.gesture || this.model !== model) {
            this.gesture = createTouchCameraGesture(model, () => this.flat, () => this.height);
            this.model = model;
        }
        this.flat = opts.flatView ?? false;
        this.height = viewport.height;
        const points = new Map<number, TouchPoint>(fingers.map((f, i) => [f.id ?? i, { x: f.x, y: f.y }]));
        const step = this.gesture.update(points);
        if (!step)
            return cam;
        const h = viewport.height;
        let c = cam;
        if (step.pan)
            c = panBy(c, step.pan.dx, step.pan.dy, h);
        if (step.orbit) {
            if (!this.orbiting) {
                this.orbiting = true;
                this.pivot = opts.orbitPivot?.(step.at.x, step.at.y) ?? null;
                if (this.pivot)
                    c = reseatTarget(c, this.pivot);
            }
            c = this.pivot ? orbitAbout(c, this.pivot, step.orbit.dx, step.orbit.dy, h) : orbitBy(c, step.orbit.dx, step.orbit.dy, h);
        }
        const notches = step.zoom === undefined ? 0 : pinchNotches(step.zoom);
        if (notches !== 0) {
            c = zoomToward(c, toNdc(step.at.x, step.at.y, viewport), notches, 'zoom', viewport.width / Math.max(h, 1), opts.scene);
        }
        return c;
    }
}
