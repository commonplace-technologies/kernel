import type { OrbitCamera } from './orbitCamera';
export interface GroundFloor {
    maxTiltDeg?: number;
    heightAt?: (x: number, y: number) => number | null;
    clearance?: number;
}
export function tiltDeg(cam: OrbitCamera): number {
    const o = [cam.eye[0] - cam.target[0], cam.eye[1] - cam.target[1], cam.eye[2] - cam.target[2]];
    const r = Math.hypot(o[0], o[1], o[2]);
    return r === 0 ? 0 : (Math.acos(Math.max(-1, Math.min(1, o[2] / r))) * 180) / Math.PI;
}
export function keepsFloor(cam: OrbitCamera, floor: GroundFloor): boolean {
    if (tiltDeg(cam) > (floor.maxTiltDeg ?? 85) + 1e-9)
        return false;
    if (cam.projection !== 'perspective' || !floor.heightAt)
        return true;
    const h = floor.heightAt(cam.eye[0], cam.eye[1]);
    return h === null || cam.eye[2] >= h + (floor.clearance ?? 2) - 1e-9;
}
const mix = (a: readonly number[], b: readonly number[], t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t] as const;
export function constrainToFloor(prev: OrbitCamera, next: OrbitCamera, floor: GroundFloor, fallbacks: readonly OrbitCamera[] = []): OrbitCamera {
    if (keepsFloor(next, floor) || !keepsFloor(prev, floor))
        return next;
    for (const f of fallbacks)
        if (keepsFloor(f, floor))
            return f;
    let lo = 0, hi = 1;
    for (let i = 0; i < 12; i++) {
        const t = (lo + hi) / 2;
        if (keepsFloor({ ...next, eye: mix(prev.eye, next.eye, t), target: mix(prev.target, next.target, t) }, floor))
            lo = t;
        else
            hi = t;
    }
    return lo === 0 ? prev : { ...next, eye: mix(prev.eye, next.eye, lo), target: mix(prev.target, next.target, lo) };
}
