export type NavigationPreset = 'middle-orbits' | 'middle-pans' | 'right-orbits';
export type WheelDirection = 'forward-in' | 'forward-out';
export type CameraAction = 'orbit' | 'pan' | 'dolly';
export type NavigationButton = 'middle' | 'right';
export type ModifierClass = 'none' | 'shift' | 'ctrl';
export interface NavigationModifierKeys {
    readonly shiftKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
}
export type GestureRightClick = 'cancel' | 'finish';
export interface NavigationPresetSpec {
    readonly id: NavigationPreset;
    readonly name: string;
    readonly subtitle: string;
    readonly drag: Readonly<Record<NavigationButton, Readonly<Record<ModifierClass, CameraAction>>>>;
    readonly rightClickDuringGesture: GestureRightClick;
}
export const NAVIGATION_PRESETS: readonly NavigationPresetSpec[] = [
    {
        id: 'middle-orbits',
        name: 'Middle orbits',
        subtitle: 'Like Blender, SolidWorks',
        drag: {
            middle: { none: 'orbit', shift: 'pan', ctrl: 'pan' },
            right: { none: 'pan', shift: 'pan', ctrl: 'pan' },
        },
        rightClickDuringGesture: 'cancel',
    },
    {
        id: 'middle-pans',
        name: 'Middle pans',
        subtitle: 'Like AutoCAD, Revit, Archicad',
        drag: {
            middle: { none: 'pan', shift: 'orbit', ctrl: 'orbit' },
            right: { none: 'pan', shift: 'pan', ctrl: 'pan' },
        },
        rightClickDuringGesture: 'cancel',
    },
    {
        id: 'right-orbits',
        name: 'Right orbits',
        subtitle: 'Like Rhino, Onshape',
        drag: {
            middle: { none: 'pan', shift: 'pan', ctrl: 'pan' },
            right: { none: 'orbit', shift: 'pan', ctrl: 'dolly' },
        },
        rightClickDuringGesture: 'finish',
    },
];
export const DEFAULT_NAVIGATION_PRESET: NavigationPreset = 'middle-orbits';
export const DEFAULT_WHEEL_DIRECTION: WheelDirection = 'forward-in';
export function navigationPresetSpec(id: NavigationPreset): NavigationPresetSpec {
    const spec = NAVIGATION_PRESETS.find((p) => p.id === id);
    if (!spec)
        throw new Error(`unknown navigation preset: ${id}`);
    return spec;
}
export function modifierClass(keys: NavigationModifierKeys): ModifierClass {
    if (keys.shiftKey)
        return 'shift';
    if (keys.ctrlKey || keys.metaKey)
        return 'ctrl';
    return 'none';
}
export function resolveDragAction(preset: NavigationPreset, button: NavigationButton, keys: NavigationModifierKeys, opts: {
    readonly flatView: boolean;
}): CameraAction {
    const action = navigationPresetSpec(preset).drag[button][modifierClass(keys)];
    return opts.flatView && action === 'orbit' ? 'pan' : action;
}
export function rightClickDuringGesture(preset: NavigationPreset): GestureRightClick {
    return navigationPresetSpec(preset).rightClickDuringGesture;
}
export function applyWheelDirection(deltaY: number, direction: WheelDirection): number {
    return direction === 'forward-out' ? -deltaY : deltaY;
}
export interface NavigationGestureLine {
    readonly gesture: string;
    readonly action: string;
}
const ACTION_WORD: Record<CameraAction, string> = { orbit: 'Orbit', pan: 'Pan', dolly: 'Zoom' };
const BUTTON_WORD: Record<NavigationButton, string> = { middle: 'Middle-drag', right: 'Right-drag' };
const MOD_PREFIX: Record<ModifierClass, string> = { none: '', shift: 'Shift + ', ctrl: 'Ctrl + ' };
export function describeNavigationPreset(preset: NavigationPreset, wheel: WheelDirection = DEFAULT_WHEEL_DIRECTION, opts: {
    readonly flatView?: boolean;
} = {}): NavigationGestureLine[] {
    const spec = navigationPresetSpec(preset);
    const flat = (a: CameraAction): CameraAction => (opts.flatView && a === 'orbit' ? 'pan' : a);
    const lines: NavigationGestureLine[] = [];
    for (const button of ['middle', 'right'] as const) {
        const row = spec.drag[button];
        const plain = flat(row.none);
        lines.push({ gesture: BUTTON_WORD[button], action: ACTION_WORD[plain] });
        for (const mod of ['shift', 'ctrl'] as const) {
            const action = flat(row[mod]);
            if (action !== plain) {
                lines.push({ gesture: `${MOD_PREFIX[mod]}${BUTTON_WORD[button].toLowerCase()}`, action: ACTION_WORD[action] });
            }
        }
    }
    lines.push({
        gesture: 'Scroll',
        action: wheel === 'forward-in' ? 'Zoom (forward zooms in)' : 'Zoom (forward zooms out)',
    });
    lines.push({ gesture: 'Double-click middle, or Shift+Z', action: 'Zoom to extents' });
    lines.push({
        gesture: 'Right-click during a gesture',
        action: spec.rightClickDuringGesture === 'finish' ? 'Finish it' : 'Cancel it',
    });
    return lines;
}
export const NAVIGATION_STORAGE_KEY = 'commonplace.navigation';
export const WHEEL_STORAGE_KEY = 'commonplace.wheel';
export const POINTING_DEVICE_STORAGE_KEY = 'commonplace.pointingDevice';
const PRESET_IDS: readonly string[] = NAVIGATION_PRESETS.map((p) => p.id);
function readKey(key: string): string | null {
    try {
        return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    }
    catch {
        return null;
    }
}
function writeKey(key: string, value: string): void {
    try {
        if (typeof localStorage !== 'undefined')
            localStorage.setItem(key, value);
    }
    catch {
    }
}
let cachedPreset: NavigationPreset | null = null;
let cachedWheel: WheelDirection | null = null;
let cachedDevice: 'auto' | 'mouse' | 'trackpad' | null = null;
let chosenThisSession = false;
const listeners = new Set<() => void>();
function publish(): void {
    for (const cb of listeners)
        cb();
}
export function getNavigationPreset(): NavigationPreset {
    if (cachedPreset === null) {
        const v = readKey(NAVIGATION_STORAGE_KEY);
        cachedPreset = v !== null && PRESET_IDS.includes(v) ? (v as NavigationPreset) : DEFAULT_NAVIGATION_PRESET;
    }
    return cachedPreset;
}
export function setNavigationPreset(next: NavigationPreset): void {
    navigationPresetSpec(next);
    const changed = getNavigationPreset() !== next;
    chosenThisSession = true;
    writeKey(NAVIGATION_STORAGE_KEY, next);
    if (!changed)
        return;
    cachedPreset = next;
    publish();
}
export function getWheelDirection(): WheelDirection {
    if (cachedWheel === null) {
        cachedWheel = readKey(WHEEL_STORAGE_KEY) === 'forward-out' ? 'forward-out' : DEFAULT_WHEEL_DIRECTION;
    }
    return cachedWheel;
}
export function setWheelDirection(next: WheelDirection): void {
    const changed = getWheelDirection() !== next;
    writeKey(WHEEL_STORAGE_KEY, next);
    if (!changed)
        return;
    cachedWheel = next;
    publish();
}
export function getPointingDevice(): 'auto' | 'mouse' | 'trackpad' {
    if (cachedDevice === null) {
        const v = readKey(POINTING_DEVICE_STORAGE_KEY);
        cachedDevice = v === 'mouse' || v === 'trackpad' ? v : 'auto';
    }
    return cachedDevice;
}
export function setPointingDevice(next: 'auto' | 'mouse' | 'trackpad'): void {
    const changed = getPointingDevice() !== next;
    writeKey(POINTING_DEVICE_STORAGE_KEY, next);
    if (!changed)
        return;
    cachedDevice = next;
    publish();
}
export function hasChosenNavigation(): boolean {
    if (chosenThisSession)
        return true;
    const v = readKey(NAVIGATION_STORAGE_KEY);
    return v !== null && PRESET_IDS.includes(v);
}
export function subscribeNavigation(cb: () => void): () => void {
    listeners.add(cb);
    return () => {
        listeners.delete(cb);
    };
}
export function resetNavigationPresetsForTest(): void {
    cachedPreset = null;
    cachedWheel = null;
    cachedDevice = null;
    chosenThisSession = false;
    listeners.clear();
}
export const NAVIGATION_SETTINGS = {
    presets: NAVIGATION_PRESETS,
    getPreset: getNavigationPreset,
    setPreset: setNavigationPreset,
    getWheel: getWheelDirection,
    setWheel: setWheelDirection,
    subscribe: subscribeNavigation,
} as const;
