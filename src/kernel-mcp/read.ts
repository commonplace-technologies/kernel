/**
 * Reading a body for an agent: each face's kind, normal, area and center,
 * a body's bounds, and its summary.
 */
import { computeMassProperties, kernelQuery, kernelTessellation, type HalfEdgeMesh } from '@commonplace-technologies/kernel';
import type { Model } from './model';
import type { Vec3 } from './render';

export const round = (x: number | null | undefined): number | null => (x === null || x === undefined ? null : Number.isFinite(x) ? Math.round(x * 1e6) / 1e6 : x);
export const roundV = (v: ArrayLike<number> | null | undefined): number[] | null => (v ? Array.from(v, (x) => round(x) ?? 0) : null);


export interface FaceInfo {
    id: string;
    surface: string;
    flat: boolean;
    normal: number[] | null;
    area: number;
    center: number[];
    edges: number;
    holes: number;
}

/** Each face's center and area from its triangles: they hold for curved faces too. */
function faceGeometry(mesh: HalfEdgeMesh): Map<string, { center: Vec3; area: number; normal: Vec3 }> {
    const out = new Map<string, { center: Vec3; area: number; normal: Vec3 }>();
    const frame = kernelTessellation(mesh).frame({ curvature: false, faceDebug: false });
    for (const f of frame.faces) {
        const p = f.positions;
        let a = 0, x = 0, y = 0, zz = 0, nx = 0, ny = 0, nz = 0;
        for (let t = 0; t + 2 < f.triangleVertexCount; t += 3) {
            const i = 3 * t;
            const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
            const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
            const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
            const ta = Math.hypot(cx, cy, cz) / 2;
            nx += cx; ny += cy; nz += cz;
            a += ta;
            x += ta * (p[i] + p[i + 3] + p[i + 6]) / 3;
            y += ta * (p[i + 1] + p[i + 4] + p[i + 7]) / 3;
            zz += ta * (p[i + 2] + p[i + 5] + p[i + 8]) / 3;
        }
        const fid = (f.face as { id: string }).id;
        const prev = out.get(fid);
        const total = (prev?.area ?? 0) + a;
        const sx = (prev ? prev.center[0] * prev.area : 0) + x;
        const sy = (prev ? prev.center[1] * prev.area : 0) + y;
        const sz = (prev ? prev.center[2] * prev.area : 0) + zz;
        const n: Vec3 = [(prev?.normal[0] ?? 0) + nx, (prev?.normal[1] ?? 0) + ny, (prev?.normal[2] ?? 0) + nz];
        out.set(fid, { area: total, center: total > 0 ? [sx / total, sy / total, sz / total] : [0, 0, 0], normal: n });
    }
    // The triangles' summed normal, made unit: the face's outward normal where the face is flat.
    for (const g of out.values()) {
        const l = Math.hypot(...g.normal);
        g.normal = l > 0 ? [g.normal[0] / l, g.normal[1] / l, g.normal[2] / l] : [0, 0, 0];
    }
    return out;
}

export function facesOf(mesh: HalfEdgeMesh, ids?: readonly string[]): FaceInfo[] {
    const q = kernelQuery(mesh)!;
    const geo = faceGeometry(mesh);
    const out: FaceInfo[] = [];
    for (const fid of ids ?? q.faceIds()) {
        const f = q.face(fid);
        if (!f) continue;
        const g = geo.get(fid);
        out.push({
            id: fid,
            surface: q.faceSurface(fid)?.kind ?? f.surface,
            flat: f.flat,
            // A face bounded by one closed curve (a disc) has no outline polygon to read: its triangles give both.
            normal: f.normal ? roundV(f.normal) : f.flat && g ? roundV(g.normal) : null,
            // The record's area reads the outline's corners, so a face with a curved side reads its triangles instead.
            area: round(f.edgeIds.every((e) => q.edge(e)?.curve === 'line') && f.area ? f.area : g?.area ?? f.area ?? 0) ?? 0,
            center: roundV(g?.center) ?? [],
            edges: f.edgeIds.length,
            holes: f.holes.length,
        });
    }
    return out;
}

export function boundsOf(mesh: HalfEdgeMesh): { min: number[]; max: number[] } | null {
    const q = kernelQuery(mesh)!;
    const ids = q.vertexIds();
    if (ids.length === 0) return null;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const v of ids) {
        const p = q.position(v);
        if (!p) continue;
        for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
    }
    // Curved edges bulge past their ends: take their drawn points too.
    for (const e of q.edgeIds()) {
        for (const p of q.edgePolyline(e) ?? []) {
            for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
        }
    }
    return { min: roundV(min)!, max: roundV(max)! };
}

export function bodySummary(model: Model, name: string): Record<string, unknown> {
    const body = model.get(name)!;
    const q = kernelQuery(body.mesh)!;
    const counts = q.counts();
    const mass = counts.faces > 0 ? computeMassProperties(body.mesh) : null;
    return {
        name,
        ...counts,
        closed: mass?.closed ?? false,
        volume: mass?.closed ? round(mass.volume) : null,
        area: mass ? round(mass.area) : 0,
        bounds: boundsOf(body.mesh),
    };
}
