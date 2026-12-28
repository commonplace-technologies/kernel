import { project, type OrbitCamera, type Vec3, type ViewInsets, type Viewport } from './orbitCamera';
export const ORIGIN_CATCH_MARGIN_PX = 20;
export interface OriginCatch {
    readonly x: number;
    readonly y: number;
    readonly inView: boolean;
    readonly angle: number;
}
const NO_INSETS: ViewInsets = { top: 0, right: 0, bottom: 0, left: 0 };
export function originCatch(cam: OrbitCamera, viewport: Viewport, insets: ViewInsets = NO_INSETS, margin = ORIGIN_CATCH_MARGIN_PX, origin: Vec3 = [0, 0, 0]): OriginCatch {
    const left = insets.left + margin;
    const top = insets.top + margin;
    const right = viewport.width - insets.right - margin;
    const bottom = viewport.height - insets.bottom - margin;
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const p = project(cam, origin, viewport);
    let dx = p.x - cx;
    let dy = p.y - cy;
    if (cam.projection === 'perspective' && p.depth <= 0) {
        dx = -dx;
        dy = -dy;
    }
    const inside = p.depth > 0 || cam.projection === 'parallel';
    if (inside && p.x >= left && p.x <= right && p.y >= top && p.y <= bottom) {
        return { x: p.x, y: p.y, inView: true, angle: Math.atan2(dy, dx) };
    }
    if (dx === 0 && dy === 0)
        dy = 1;
    const hw = Math.max((right - left) / 2, 0);
    const hh = Math.max((bottom - top) / 2, 0);
    const t = Math.min(dx !== 0 ? hw / Math.abs(dx) : Infinity, dy !== 0 ? hh / Math.abs(dy) : Infinity);
    return { x: cx + dx * t, y: cy + dy * t, inView: false, angle: Math.atan2(dy, dx) };
}
