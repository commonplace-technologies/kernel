/**
 * Reading a body for an agent: each face's kind, normal, area and center,
 * a body's bounds, and its summary.
 */
import { computeMassProperties, kernelQuery, type HalfEdgeMesh } from '@commonplace-technologies/kernel';
import type { Model } from './model';
import type { Vec3 } from './render';

export const round = (x: number | null | undefined): number | null => (x === null || x === undefined ? null : Number.isFinite(x) ? Math.round(x * 1e6) / 1e6 : x);
export const roundV = (v: ArrayLike<number> | null | undefined): number[] | null => (v ? Array.from(v, (x) => round(x) ?? 0) : null);

export interface FaceInfo {
    id: string;
    surface: string;
    flat: boolean;
    /** The outward unit normal of a flat face; null for a curved one. */
    normal: number[] | null;
    area: number;
    center: number[];
    edges: number;
    holes: number;
}

/**
 * A face's area, center and summed normal from its fill triangles, in
 * double precision (the display frame is single precision, which loses
 * small faces far from the origin). They hold for curved faces too.
 */
export function faceGeometry(mesh: HalfEdgeMesh, faceId: string): { center: Vec3; area: number; normal: Vec3 } | null {
    const p = kernelQuery(mesh)!.faceTriangles(faceId);
    if (!p) return null;
    let a = 0, x = 0, y = 0, zz = 0, nx = 0, ny = 0, nz = 0;
    for (let i = 0; i + 8 < p.length; i += 9) {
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
    const l = Math.hypot(nx, ny, nz);
    return {
        area: a,
        center: a > 0 ? [x / a, y / a, zz / a] : [p[0], p[1], p[2]],
        normal: l > 0 ? [nx / l, ny / l, nz / l] : [0, 0, 0],
    };
}

const unit = (v: ArrayLike<number>): Vec3 => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
};

/** Each face, unrounded: for filters and sorting. */
export function facesOfRaw(mesh: HalfEdgeMesh, ids?: readonly string[]): FaceInfo[] {
    const q = kernelQuery(mesh)!;
    const out: FaceInfo[] = [];
    for (const fid of ids ?? q.faceIds()) {
        const f = q.face(fid);
        if (!f) continue;
        const g = faceGeometry(mesh, fid);
        // The record's area reads the outline's corners, and a face bounded by one closed curve (a disc)
        // has no outline polygon, so a face with any curved side reads its triangles instead.
        const straight = f.edgeIds.every((e) => q.edge(e)?.curve === 'line');
        out.push({
            id: fid,
            surface: q.faceSurface(fid)?.kind ?? f.surface,
            flat: f.flat,
            normal: !f.flat ? null : straight && f.normal ? unit(f.normal) : g ? g.normal : null,
            area: straight && f.area ? f.area : g?.area ?? f.area ?? 0,
            center: g ? [...g.center] : [],
            edges: f.edgeIds.length,
            holes: f.holes.length,
        });
    }
    return out;
}

/** A face as the agent reads it: numbers rounded to a millionth. */
export function roundFace(f: FaceInfo): FaceInfo {
    return { ...f, normal: roundV(f.normal), area: round(f.area) ?? 0, center: roundV(f.center) ?? [] };
}

export function facesOf(mesh: HalfEdgeMesh, ids?: readonly string[]): FaceInfo[] {
    return facesOfRaw(mesh, ids).map(roundFace);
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
