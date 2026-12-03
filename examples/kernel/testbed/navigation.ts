/**
 * The view's camera, by the house navigation law: which button moves the
 * camera comes from the design system's preset table
 * (`vendor/design-system/navigation`), and how the camera moves is this
 * view's own. The default preset, Middle orbits:
 *
 * | Input                      | Does                                     |
 * |----------------------------|------------------------------------------|
 * | Left click                 | picks (the work's)                       |
 * | Left drag                  | orbits (a view-only surface may add it)  |
 * | Middle drag                | orbits                                   |
 * | Shift + middle drag        | pans                                     |
 * | Right drag                 | pans                                     |
 * | Wheel                      | zooms about the cursor                   |
 * | Trackpad swipe / pinch     | orbits (Shift: pans) / zooms             |
 * | Middle double-click, Shift+Z | zooms to the whole model               |
 * | Two fingers / pinch        | orbit and zoom; one finger never moves it |
 *
 * A right press that drags never opens the browser's menu; a right click
 * that does not drag does. On macOS, Ctrl + click is the right click.
 */
import { MOUSE, Plane, Raycaster, Spherical, TOUCH, Vector2, Vector3, type OrthographicCamera, type PerspectiveCamera } from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
    DEFAULT_NAVIGATION_PRESET, DEFAULT_WHEEL_DIRECTION, resolveDragAction, rightClickDuringGesture,
    type CameraAction, type NavigationModifierKeys,
} from '../../../vendor/design-system/navigation/navigationPresets';
import { RightPressArbiter, isSecondaryPress, rightPressKeys } from '../../../vendor/design-system/navigation/rightPressArbiter';
import {
    PINCH_GAIN, WHEEL_LINE_PX, WHEEL_PAGE_PX, classifyWheel, createWheelStream, resolveWheelAction, wheelPixelDelta, wheelZoomDelta,
    type WheelSource,
} from '../../../vendor/design-system/navigation/wheelSource';

type AnyCamera = PerspectiveCamera | OrthographicCamera;

export const MAC = /mac|iphone|ipad|ipod/i.test(`${navigator.platform} ${navigator.userAgent}`);

/** Distance scale per mouse-wheel notch: about 10% a notch. */
const ZOOM_STEP = 0.95 ** 2;
const MAX_NOTCHES_PER_EVENT = 3;
/** A middle double-click: two presses this close in time and space. */
const DOUBLE_MS = 400;
const DOUBLE_PX = 6;

export interface NavigationHost {
    readonly canvas: HTMLCanvasElement;
    readonly controls: OrbitControls;
    camera(): AnyCamera;
    /** The camera moved outside the controls (wheel, swipe): redraw and reframe. */
    changed(): void;
    /** Zoom to the whole model. */
    fit(): void;
}

/** The mapping OrbitControls needs for `action`, given that it swaps rotate and pan under Shift, Ctrl or Cmd. */
function mouseMappingFor(action: CameraAction, keys: NavigationModifierKeys): MOUSE {
    const swapped = keys.shiftKey || keys.ctrlKey || keys.metaKey;
    if (action === 'orbit') return swapped ? MOUSE.PAN : MOUSE.ROTATE;
    if (action === 'pan') return swapped ? MOUSE.ROTATE : MOUSE.PAN;
    return MOUSE.DOLLY;
}

const keysOf = (e: MouseEvent): NavigationModifierKeys => ({ shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey });

/** Zoom by `notches` about the point under `ndc` on the plane through the target facing the camera. */
function zoomAboutCursor(camera: AnyCamera, target: Vector3, ndc: Vector2, notches: number): void {
    if (!notches) return;
    camera.updateMatrixWorld();
    const plane = new Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new Vector3()), target);
    const ray = new Raycaster();
    ray.setFromCamera(ndc, camera);
    const focus = new Vector3();
    if (!ray.ray.intersectPlane(plane, focus)) return;
    const s = ZOOM_STEP ** notches;
    camera.position.sub(focus).multiplyScalar(s).add(focus);
    target.sub(focus).multiplyScalar(s).add(focus);
}

/** Orbit about the target as a drag of (`dx`, `dy`) px would: a full turn per view height. Z is up. */
function orbitBy(camera: AnyCamera, target: Vector3, dx: number, dy: number, height: number): void {
    // Spherical is Y-up; the kernel is Z-up, so swap Y and Z on the way in and out.
    const o = camera.position.clone().sub(target);
    const s = new Spherical().setFromCartesianCoords(o.x, o.z, o.y);
    s.theta -= (2 * Math.PI * dx) / height;
    s.phi = Math.max(1e-3, Math.min(Math.PI - 1e-3, s.phi - (2 * Math.PI * dy) / height));
    const v = new Vector3().setFromSpherical(s);
    camera.position.set(target.x + v.x, target.y + v.z, target.z + v.y);
    camera.lookAt(target);
}

/** World units per screen pixel at the target. */
export function worldPerPixel(camera: AnyCamera, target: Vector3, height: number): number {
    if (height <= 0) return 0;
    if ('isOrthographicCamera' in camera && camera.isOrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / height;
    const p = camera as PerspectiveCamera;
    const depth = Math.max(target.clone().sub(p.position).dot(p.getWorldDirection(new Vector3())), 1e-9);
    return (2 * Math.tan((p.fov * Math.PI) / 360) * depth) / height;
}

/** Pan as a scroll of (`dx`, `dy`) px would move a page. */
function scrollView(camera: AnyCamera, target: Vector3, dx: number, dy: number, height: number): void {
    const wpp = worldPerPixel(camera, target, height);
    const right = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const up = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const move = right.multiplyScalar(dx * wpp).addScaledVector(up, -dy * wpp);
    camera.position.add(move);
    target.add(move);
}

function zoomNotches(source: WheelSource, e: WheelEvent): number {
    const d = wheelZoomDelta(source, e, DEFAULT_WHEEL_DIRECTION);
    if (source === 'mouse') return d < 0 ? 1 : d > 0 ? -1 : 0;
    const unit = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
    const n = ((-d * unit) / 100) * (source === 'pinch' ? PINCH_GAIN : 1);
    return Math.max(-MAX_NOTCHES_PER_EVENT, Math.min(MAX_NOTCHES_PER_EVENT, n));
}

/** Put the house mapping on `host.controls`; returns whether a press is a secondary (right) press, for picking. */
export function attachNavigation(host: NavigationHost): { isSecondary(e: MouseEvent): boolean } {
    const { canvas, controls } = host;
    const preset = DEFAULT_NAVIGATION_PRESET;
    const gestureRightClick = rightClickDuringGesture(preset);
    // The wheel is ours (below, ahead of the controls' own listener); zoom stays on for a pinch and a drag-zoom press.
    controls.enableZoom = true;
    controls.touches = { ONE: null as unknown as TOUCH, TWO: TOUCH.DOLLY_ROTATE };
    controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.ROTATE, RIGHT: MOUSE.PAN };

    // Which button does what is decided at the press, before the controls read it.
    const down = new Set<number>();
    window.addEventListener('pointerdown', (e) => {
        if (!canvas.contains(e.target as Node) || e.pointerType === 'touch') return;
        const first = down.size === 0;
        down.add(e.pointerId);
        if (!first) return;
        const keys = keysOf(e);
        const middle = resolveDragAction(preset, 'middle', keys, { flatView: false });
        const right = resolveDragAction(preset, 'right', rightPressKeys(2, keys), { flatView: false });
        controls.mouseButtons.MIDDLE = mouseMappingFor(middle, keys);
        controls.mouseButtons.RIGHT = mouseMappingFor(right, keys);
        // macOS Ctrl + primary is a right press: it does what a right drag does.
        const secondaryLeft = MAC && e.button === 0 && e.ctrlKey;
        const leftAction = secondaryLeft ? resolveDragAction(preset, 'right', rightPressKeys(0, keys), { flatView: false }) : 'orbit';
        controls.mouseButtons.LEFT = mouseMappingFor(leftAction, keys);
    }, { capture: true });
    const release = (e: PointerEvent): void => { down.delete(e.pointerId); };
    window.addEventListener('pointerup', release, { capture: true });
    window.addEventListener('pointercancel', release, { capture: true });

    // No autoscroll on a middle press; a middle double-click zooms to the model.
    let lastMiddle: { at: number; x: number; y: number } | null = null;
    canvas.addEventListener('mousedown', (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        const prev = lastMiddle;
        lastMiddle = { at: e.timeStamp, x: e.clientX, y: e.clientY };
        if (prev && e.timeStamp - prev.at < DOUBLE_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < DOUBLE_PX) {
            lastMiddle = null;
            host.fit();
        }
    });

    // A right press that drags never opens a menu; a plain right click keeps the browser's.
    const arbiter = new RightPressArbiter({ idleClick: 'browser' });
    canvas.addEventListener('pointerdown', (e) => {
        if (isSecondaryPress(e.button, e.ctrlKey, MAC)) {
            arbiter.onPress({ button: e.button, ctrlKey: e.ctrlKey, x: e.clientX, y: e.clientY, now: e.timeStamp, live: false, mac: MAC, gestureRightClick });
        }
    });
    window.addEventListener('pointermove', (e) => { if (arbiter.pending) arbiter.onMove(e.clientX, e.clientY); });
    window.addEventListener('pointerup', (e) => { if (arbiter.pending) arbiter.onRelease({ button: e.button, now: e.timeStamp, live: false }); });
    window.addEventListener('pointercancel', () => arbiter.abort());
    window.addEventListener('contextmenu', (e) => {
        const verdict = canvas.contains(e.target as Node)
            ? arbiter.onContextMenu({ now: e.timeStamp, live: false, gestureRightClick })
            : arbiter.onStrayContextMenu(e.timeStamp);
        if (verdict !== 'browser') e.preventDefault();
        // The browser's own menu: keep the event from the controls, which would cancel it.
        else if (canvas.contains(e.target as Node)) e.stopImmediatePropagation();
    }, { capture: true });

    // The wheel: a mouse zooms about the cursor; a trackpad swipe orbits (Shift: pans); a pinch zooms.
    const stream = createWheelStream();
    canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        // Captured at the canvas, this runs before the controls' own wheel zoom, which it replaces.
        e.stopImmediatePropagation();
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const camera = host.camera();
        const source = classifyWheel(e, e.timeStamp || performance.now(), stream);
        const action = resolveWheelAction(source, e, { flatView: false });
        if (action === 'orbit') orbitBy(camera, controls.target, -e.deltaX, -e.deltaY, rect.height);
        else if (action === 'pan') {
            const { dx, dy } = wheelPixelDelta(e);
            scrollView(camera, controls.target, dx, dy, rect.height);
        } else {
            const ndc = new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
            zoomAboutCursor(camera, controls.target, ndc, zoomNotches(source, e));
        }
        controls.update();
        host.changed();
    }, { passive: false, capture: true });

    return { isSecondary: (e) => isSecondaryPress(e.button, e.ctrlKey, MAC) };
}
