/**
 * The solid of a pushed face's frustums where an arm of the face narrows to a ridge, a corner opens into edges or
 * the outline parts on the way: put together from its outlines, not extruded.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { outlinePlane } from '../half-edge/FaceFlatness';
import { triangulateRings } from '../half-edge/CollinearRuns';
import { meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import { validateMesh } from '../half-edge/MeshValidator';
import type { Plane } from './BesidePlane';
import type { Layer, SlideFrustum } from './OffsetPastEvent';
import { planeFrame } from './PlaneOutline';

/**
 * Whether the outline runs back along itself at corner `i`, or has no length there: `settle` takes that corner next.
 * @internal
 */
export function doublesBack(ring: readonly { readonly p: Vector3 }[], i: number, tol: number): boolean {
    const n = ring.length;
    const u = ring[i].p.clone().sub(ring[(i - 1 + n) % n].p), v = ring[(i + 1) % n].p.clone().sub(ring[i].p);
    if (u.length() <= tol || v.length() <= tol) return true;
    return u.dot(v) < 0 && u.clone().cross(v).length() <= tol * Math.max(u.length(), v.length());
}

/**
 * The stack built from its outlines: each side of each layer a flat polygon,
 * taking every corner of the outlines either side of a level that lies on its
 * edge there, and the two caps. `null` where they close no solid.
 * @internal
 */
export function ridgedSolid(f: SlideFrustum, layers: readonly Layer[]): HalfEdgeMesh | null {
    const points: Vector3[] = [];
    const index = (p: Vector3): number => {
        const k = points.findIndex((q) => q.distanceTo(p) <= f.tol);
        return k >= 0 ? k : points.push(p) - 1;
    };
    // The plane each triangle was filled in: sides that lean on past one another by a twist's little stay apart.
    const tris: number[] = [], within: number[] = [], planes: Plane[] = [];
    const between = (a: number, b: number, level: readonly number[]): number[] => {
        const ab = points[b].clone().sub(points[a]);
        const along = (k: number) => points[k].clone().sub(points[a]).dot(ab) / ab.lengthSq();
        return a === b ? [] : level.filter((k) => k !== a && k !== b && along(k) > 0 && along(k) < 1
            && points[a].clone().addScaledVector(ab, along(k)).distanceTo(points[k]) <= f.tol).sort((x, y) => along(x) - along(y));
    };
    // `out`: the way the polygon faces. Each is fanned or clipped in its own plane.
    const fill = (ring: readonly number[], out: Vector3): boolean => {
        const loop = ring.filter((k, i) => k !== ring[(i - 1 + ring.length) % ring.length]);
        if (loop.length < 3) return true;
        let plane = planes.findIndex(({ n, d }) => n.dot(out) > 0 && loop.every((k) => Math.abs(n.dot(points[k]) - d) <= f.tol + f.slack));
        if (plane < 0) plane = planes.push({ n: out, d: out.dot(points[loop[0]]) }) - 1;
        const [u, w] = planeFrame(out);
        const got = triangulateRings([loop], points, (i) => ({ x: points[i].dot(u), y: points[i].dot(w) }));
        for (let i = 0; got && i < got.length; i += 3) {
            const [a, b, c] = [got[i], got[i + 1], got[i + 2]];
            const turn = points[b].clone().sub(points[a]).cross(points[c].clone().sub(points[a])).dot(out);
            tris.push(a, ...(turn > 0 ? [b, c] : [c, b]));
            within.push(plane);
        }
        return !!got;
    };
    const dir = Math.sign(f.reach);
    if (!fill(layers[0].near.map(index), f.normal.clone().multiplyScalar(-dir))) return null;
    // The sides of a stack and what closes it; `below`: the corners at its first level that are not its own.
    const stack = (on: readonly Layer[], below: readonly Vector3[]): boolean => {
        const last = on[on.length - 1], parts = last.parts ?? [];
        const starts = parts.flatMap((part) => part[0]?.near ?? []);
        // The corners at each level: layer `l` goes from levels[l] to levels[l + 1].
        const levels = [[...below, ...on[0].near], ...on.map((l, k) => [...l.far, ...(on[k + 1]?.near ?? starts)])].map((ps) => [...new Set(ps.map(index))]);
        for (const [l, layer] of on.entries()) {
            const n = layer.near.length;
            for (let i = 0; i < n; i++) {
                const j = (i - 1 + n) % n;
                const [a, b, c, d] = [layer.near[j], layer.near[i], layer.far[i], layer.far[j]].map(index);
                // The outline turns left seen from in front, so a side faces right of its edge.
                const edge = a !== b ? points[b].clone().sub(points[a]) : points[c].clone().sub(points[d]);
                const up = points[c].clone().add(points[d]).sub(points[a]).sub(points[b]).multiplyScalar(dir);
                if (!fill([a, ...between(a, b, levels[l]), b, c, ...between(c, d, levels[l + 1]), d], edge.cross(up).normalize())) return false;
            }
        }
        if (parts.some((part) => part.length > 0)) return parts.every((part) => part.length === 0 || stack(part, [...last.far, ...starts]));
        return fill(settledRing(last.far, f.tol).map(index), f.normal.clone().multiplyScalar(dir));
    };
    if (!stack(layers, [])) return null;
    try {
        const soup = { numProp: 3 as const, vertProperties: new Float64Array(points.flatMap((p) => p.toArray())), triVerts: new Uint32Array(tris) };
        let mesh = meshGLToHalfEdge(soup, { mergeCoplanar: true });
        // Joined, two sides a twist's little apart make one that is not flat: each plane's own triangles only, then.
        const flat = (face: Face): boolean => (outlinePlane(mesh, face, f.tol)?.off ?? Infinity) <= f.tol + f.slack;
        if (![...mesh.faces.values()].every(flat)) mesh = meshGLToHalfEdge(soup, { mergeCoplanar: true, mergeWithin: new Uint32Array(within) });
        return validateMesh(mesh, '+1', { expectClosed: true }).length === 0 ? mesh : null;
    } catch {
        return null;
    }
}

/** `ps` without the corners that lie on the one before or run out along a line and back. */
function settledRing(ps: readonly Vector3[], tol: number): Vector3[] {
    const ring = [...ps];
    for (let i = 0; ring.length >= 3 && i < ring.length;) {
        const at = ring.map((p) => ({ p }));
        if (doublesBack(at, i, tol)) { ring.splice(i, 1); i = 0; } else i++;
    }
    return ring;
}
