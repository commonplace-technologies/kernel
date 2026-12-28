import { applyWheelDirection, type WheelDirection } from './navigationPresets';
export type WheelSource = 'mouse' | 'trackpad' | 'pinch';
export type WheelAction = 'zoom' | 'dolly' | 'orbit' | 'pan';
export type PointingDevice = 'auto' | 'mouse' | 'trackpad';
export const STREAM_GAP_MS = 150;
export const PINCH_GAIN = 4;
export const WHEEL_LINE_PX = 16;
export const WHEEL_PAGE_PX = 400;
const MAC_WHEEL_NOTCH = 4.000244140625;
const LARGE_NOTCH_PX = 50;
export interface WheelLike {
    readonly deltaX: number;
    readonly deltaY: number;
    readonly deltaMode: number;
    readonly ctrlKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey?: boolean;
    readonly metaKey?: boolean;
}
export interface WheelStream {
    lastTime: number;
    source: 'mouse' | 'trackpad' | null;
}
export function createWheelStream(): WheelStream {
    return { lastTime: -Infinity, source: null };
}
function isMacWheelNotch(d: number): boolean {
    const a = Math.abs(d);
    if (a < MAC_WHEEL_NOTCH * 0.99)
        return false;
    const r = a / MAC_WHEEL_NOTCH;
    return Math.abs(r - Math.round(r)) < 1e-6;
}
function isShiftedNotch(e: WheelLike): boolean {
    return e.shiftKey && e.deltaY === 0;
}
function looksLikeMouse(e: WheelLike): boolean {
    if (e.deltaMode !== 0)
        return true;
    const shifted = isShiftedNotch(e);
    const d = shifted ? e.deltaX : e.deltaY;
    if (e.deltaX !== 0 && !shifted)
        return false;
    return isMacWheelNotch(d) || Math.abs(d) >= LARGE_NOTCH_PX;
}
export function classifyWheel(e: WheelLike, now: number, stream: WheelStream, pointingDevice: PointingDevice = 'auto'): WheelSource {
    const newStream = now - stream.lastTime > STREAM_GAP_MS;
    stream.lastTime = now;
    if (e.ctrlKey)
        return 'pinch';
    if (pointingDevice !== 'auto') {
        stream.source = pointingDevice;
        return pointingDevice;
    }
    if (newStream || stream.source === null) {
        stream.source = looksLikeMouse(e) ? 'mouse' : 'trackpad';
    }
    else if (stream.source === 'mouse' && e.deltaX !== 0 && !isShiftedNotch(e) && e.deltaMode === 0) {
        stream.source = 'trackpad';
    }
    return stream.source;
}
export function resolveWheelAction(source: WheelSource, e: WheelLike, opts: {
    readonly flatView: boolean;
}): WheelAction {
    if (source === 'pinch')
        return 'zoom';
    if (e.altKey)
        return 'dolly';
    if (source === 'mouse')
        return 'zoom';
    if (opts.flatView || e.shiftKey || e.metaKey)
        return 'pan';
    return 'orbit';
}
export function wheelZoomDelta(source: WheelSource, e: WheelLike, direction: WheelDirection): number {
    const delta = e.deltaY !== 0 ? e.deltaY : e.shiftKey ? e.deltaX : 0;
    return source === 'mouse' ? applyWheelDirection(delta, direction) : delta;
}
export function wheelPixelDelta(e: WheelLike): {
    readonly dx: number;
    readonly dy: number;
} {
    const unit = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
    return { dx: e.deltaX * unit, dy: e.deltaY * unit };
}
