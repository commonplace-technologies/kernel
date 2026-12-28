import { extentsPlaneDistance } from './gestures';
import { add, basis, cross, dot, length, normalize, orbitBy, rayThrough, scale, sub, type Ndc, type OrbitCamera, type Ray, type Vec3, } from './orbitCamera';
export interface OrbitPivotSources {
    readonly selectionCenter?: Vec3 | null;
    readonly ignoreSelection?: boolean;
    readonly hit?: (ray: Ray) => number | null;
    readonly extentsCenter: Vec3 | null;
}
export function resolveOrbitPivot(cam: OrbitCamera, ndc: Ndc, aspect: number, sources: OrbitPivotSources): Vec3 {
    const { forward } = basis(cam);
    const inFront = (p: Vec3) => dot(sub(p, cam.eye), forward) > 0;
    const sel = sources.ignoreSelection ? null : sources.selectionCenter ?? null;
    if (sel && inFront(sel))
        return sel;
    const ray = rayThrough(cam, ndc, aspect);
    const d = sources.hit?.(ray) ?? null;
    if (d !== null)
        return add(ray.origin, scale(ray.direction, d));
    const t = extentsPlaneDistance(cam, ray, sources.extentsCenter);
    return t === null ? cam.target : add(ray.origin, scale(ray.direction, t));
}
export function reseatTarget(cam: OrbitCamera, pivot: Vec3): OrbitCamera {
    const { forward } = basis(cam);
    if (cam.projection === 'parallel') {
        const shift = scale(forward, dot(sub(pivot, cam.target), forward));
        return { ...cam, eye: add(cam.eye, shift), target: add(cam.target, shift) };
    }
    const depth = dot(sub(pivot, cam.eye), forward);
    return depth > 0 ? { ...cam, target: add(cam.eye, scale(forward, depth)) } : cam;
}
function rotate(v: Vec3, axis: Vec3, angle: number): Vec3 {
    const c = Math.cos(angle), s = Math.sin(angle);
    return add(add(scale(v, c), scale(cross(axis, v), s)), scale(axis, dot(axis, v) * (1 - c)));
}
export function orbitAbout(cam: OrbitCamera, pivot: Vec3, dx: number, dy: number, viewportHeight: number): OrbitCamera {
    const next = orbitBy(cam, dx, dy, viewportHeight);
    if (next === cam)
        return cam;
    const o0 = sub(cam.eye, cam.target);
    const o1 = sub(next.eye, cam.target);
    const r = length(o0);
    if (r === 0)
        return cam;
    const polar = (o: Vec3) => Math.acos(Math.max(-1, Math.min(1, o[2] / r)));
    const pitch = polar(o1) - polar(o0);
    const { right } = basis(cam);
    const pitched = rotate(o0, normalize(right), pitch);
    const h0: Vec3 = [pitched[0], pitched[1], 0];
    const h1: Vec3 = [o1[0], o1[1], 0];
    const yaw = length(h0) > 1e-12 * r && length(h1) > 1e-12 * r
        ? Math.atan2(cross(h0, h1)[2], dot(h0, h1))
        : 0;
    const turn = (v: Vec3): Vec3 => rotate(rotate(v, normalize(right), pitch), [0, 0, 1], yaw);
    return {
        ...cam,
        eye: add(pivot, turn(sub(cam.eye, pivot))),
        target: add(pivot, turn(sub(cam.target, pivot))),
    };
}
