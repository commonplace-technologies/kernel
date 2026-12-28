import type { GestureRightClick } from './navigationPresets';
export const SUPPRESS_WINDOW_MS = 500;
export const CLICK_DRAG_THRESHOLD_PX = 4;
export type IdleRightClick = 'appMenu' | 'browser' | 'nothing';
export interface RightPressOptions {
    readonly idleClick?: IdleRightClick;
}
export interface PressFacts {
    readonly button: number;
    readonly ctrlKey: boolean;
    readonly x: number;
    readonly y: number;
    readonly now: number;
    readonly live: boolean;
    readonly mac: boolean;
    readonly gestureRightClick?: GestureRightClick;
}
export interface ReleaseFacts {
    readonly button: number;
    readonly now: number;
    readonly live?: boolean;
}
export interface MenuFacts {
    readonly now: number;
    readonly live: boolean;
    readonly gestureRightClick?: GestureRightClick;
}
export type PressVerdict = 'pass' | 'cancel' | 'drag' | 'suppress';
export type ReleaseVerdict = 'pass' | 'none' | 'finish' | 'openMenu';
export type MenuVerdict = 'suppress' | 'browser' | 'openMenu' | 'cancel' | 'finish';
export function isSecondaryPress(button: number, ctrlKey: boolean, mac: boolean): boolean {
    return button === 2 || (mac && button === 0 && ctrlKey);
}
export function rightPressKeys<K extends {
    readonly ctrlKey: boolean;
}>(button: number, keys: K): K {
    return button === 2 ? keys : { ...keys, ctrlKey: false };
}
interface PendingPress {
    readonly button: number;
    readonly x: number;
    readonly y: number;
    dragged: boolean;
    readonly live: boolean;
    menuSeen: boolean;
}
interface Mark {
    at: number;
    readonly button: number;
    readonly menu: 'suppress' | 'browser';
}
export class RightPressArbiter {
    private readonly idleClick: IdleRightClick;
    private pendingPress: PendingPress | null = null;
    private mark: Mark | null = null;
    private claimed: number | null = null;
    private menuEndedAt: number | null = null;
    constructor(options: RightPressOptions = {}) {
        this.idleClick = options.idleClick ?? 'appMenu';
    }
    get pending(): boolean {
        return this.pendingPress !== null;
    }
    get dragging(): boolean {
        return this.pendingPress?.dragged ?? false;
    }
    onPress(f: PressFacts): PressVerdict {
        this.pendingPress = null;
        this.claimed = null;
        if (!isSecondaryPress(f.button, f.ctrlKey, f.mac)) {
            this.mark = null;
            this.menuEndedAt = null;
            return 'pass';
        }
        if (fresh(this.menuEndedAt, f.now)) {
            this.menuEndedAt = null;
            this.mark = null;
            this.claimed = f.button;
            return 'suppress';
        }
        this.menuEndedAt = null;
        if (f.live) {
            this.mark = { at: f.now, button: f.button, menu: 'suppress' };
            if (f.gestureRightClick === 'finish') {
                this.pendingPress = pending(f, true);
                return 'drag';
            }
            this.claimed = f.button;
            return 'cancel';
        }
        this.mark = null;
        this.pendingPress = pending(f, false);
        return 'drag';
    }
    onMove(x: number, y: number): boolean {
        const p = this.pendingPress;
        if (p === null)
            return false;
        if (!p.dragged) {
            const dx = x - p.x;
            const dy = y - p.y;
            if (dx * dx + dy * dy > CLICK_DRAG_THRESHOLD_PX * CLICK_DRAG_THRESHOLD_PX)
                p.dragged = true;
        }
        return p.dragged;
    }
    onRelease(f: ReleaseFacts): ReleaseVerdict {
        const p = this.pendingPress;
        if (p !== null && f.button === p.button) {
            this.pendingPress = null;
            const click = !p.dragged;
            if (p.live) {
                if (!p.menuSeen)
                    this.mark = { at: f.now, button: p.button, menu: 'suppress' };
                else
                    this.mark = null;
                return click && f.live !== false ? 'finish' : 'none';
            }
            this.mark = p.menuSeen
                ? null
                : { at: f.now, button: p.button, menu: click && this.idleClick === 'browser' ? 'browser' : 'suppress' };
            return click && this.idleClick === 'appMenu' ? 'openMenu' : 'none';
        }
        if (this.claimed !== null && f.button === this.claimed) {
            this.claimed = null;
            if (this.mark !== null && this.mark.button === f.button)
                this.mark.at = f.now;
            return 'none';
        }
        return f.button === 2 ? 'none' : 'pass';
    }
    onContextMenu(f: MenuFacts): MenuVerdict {
        const p = this.pendingPress;
        if (p !== null) {
            p.menuSeen = true;
            return 'suppress';
        }
        const m = this.mark;
        if (m !== null) {
            this.mark = null;
            if (fresh(m.at, f.now))
                return m.menu;
        }
        if (f.live) {
            this.menuEndedAt = f.now;
            return f.gestureRightClick === 'finish' ? 'finish' : 'cancel';
        }
        return this.idleOutcome();
    }
    onStrayContextMenu(now: number): 'suppress' | 'browser' {
        if (this.pendingPress !== null)
            return 'suppress';
        const m = this.mark;
        if (m === null)
            return 'browser';
        this.mark = null;
        return fresh(m.at, now) ? m.menu : 'browser';
    }
    markKeyboardMenu(now: number): void {
        this.mark = { at: now, button: -1, menu: 'suppress' };
    }
    abort(): void {
        this.pendingPress = null;
        this.claimed = null;
    }
    private idleOutcome(): MenuVerdict {
        if (this.idleClick === 'appMenu')
            return 'openMenu';
        return this.idleClick === 'browser' ? 'browser' : 'suppress';
    }
}
function pending(f: PressFacts, live: boolean): PendingPress {
    return { button: f.button, x: f.x, y: f.y, dragged: false, live, menuSeen: false };
}
function fresh(at: number | null, now: number): boolean {
    return at !== null && now - at <= SUPPRESS_WINDOW_MS;
}
