import { EDGE_KINDS, type DisplayHit, type DisplayList } from './displayList';
import { project, rayThrough, toNdc, type OrbitCamera, type Ray, type Vec3, type Viewport } from './orbitCamera';
export const NEAR_EDGE_PX = 6;
const SOFT = EDGE_KINDS.indexOf('soft');
export interface PickOptions {
    readonly showSoft?: boolean;
    readonly nearPx?: number;
}
export function pickFace(list: DisplayList, ray: Ray): DisplayHit | null {
    const [ox, oy, oz] = ray.origin;
    const [dx, dy, dz] = ray.direction;
    let best: DisplayHit | null = null;
    for (const body of list) {
        const f = body.faces;
        if (!f)
            continue;
        const p = f.positions;
        const idx = f.indices;
        for (let t = 0; t + 2 < idx.length; t += 3) {
            const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
            const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
            const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
            const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
            const det = e1x * hx + e1y * hy + e1z * hz;
            if (Math.abs(det) < 1e-14)
                continue;
            const inv = 1 / det;
            const sx = ox - p[a], sy = oy - p[a + 1], sz = oz - p[a + 2];
            const u = (sx * hx + sy * hy + sz * hz) * inv;
            if (u < 0 || u > 1)
                continue;
            const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
            const v = (dx * qx + dy * qy + dz * qz) * inv;
            if (v < 0 || u + v > 1)
                continue;
            const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
            if (d <= 0 || (best && d >= best.distance))
                continue;
            const entity = f.entity?.[t / 3];
            const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
            const nl = Math.hypot(nx, ny, nz) || 1;
            best = {
                body: body.id, kind: 'face', id: entity === undefined ? undefined : f.faceIds?.[entity],
                point: [ox + dx * d, oy + dy * d, oz + dz * d], distance: d,
                normal: [nx / nl, ny / nl, nz / nl],
            };
        }
    }
    return best;
}
export function pickEdge(list: DisplayList, cam: OrbitCamera, viewport: Viewport, x: number, y: number, opts: PickOptions = {}): DisplayHit | null {
    const near = opts.nearPx ?? NEAR_EDGE_PX;
    const ray = rayThrough(cam, toNdc(x, y, viewport), viewport.width / Math.max(viewport.height, 1));
    let best: DisplayHit | null = null;
    let bestPx = near;
    for (const body of list) {
        const e = body.edges;
        if (!e)
            continue;
        const p = e.positions;
        for (let s = 0; s < e.kinds.length; s++) {
            if (e.kinds[s] === SOFT && !opts.showSoft)
                continue;
            const A: Vec3 = [p[s * 6], p[s * 6 + 1], p[s * 6 + 2]];
            const B: Vec3 = [p[s * 6 + 3], p[s * 6 + 4], p[s * 6 + 5]];
            const a = project(cam, A, viewport);
            const b = project(cam, B, viewport);
            if (a.depth <= 0 || b.depth <= 0)
                continue;
            const abx = b.x - a.x, aby = b.y - a.y;
            const len2 = abx * abx + aby * aby;
            const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((x - a.x) * abx + (y - a.y) * aby) / len2)) : 0;
            const px = Math.hypot(a.x + abx * t - x, a.y + aby * t - y);
            if (px >= bestPx)
                continue;
            bestPx = px;
            const point: Vec3 = [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t];
            const entity = e.entity?.[s];
            best = {
                body: body.id, kind: 'edge', id: entity === undefined ? undefined : e.edgeIds?.[entity], point,
                distance: (point[0] - ray.origin[0]) * ray.direction[0] + (point[1] - ray.origin[1]) * ray.direction[1]
                    + (point[2] - ray.origin[2]) * ray.direction[2],
            };
        }
    }
    return best;
}
export function pickAt(list: DisplayList, cam: OrbitCamera, viewport: Viewport, x: number, y: number, opts: PickOptions = {}): DisplayHit | null {
    const ray = rayThrough(cam, toNdc(x, y, viewport), viewport.width / Math.max(viewport.height, 1));
    const face = pickFace(list, ray);
    const edge = pickEdge(list, cam, viewport, x, y, opts);
    if (!edge)
        return face;
    if (!face)
        return edge;
    return edge.distance <= face.distance * (1 + 1e-3) + 1e-9 ? edge : face;
}
