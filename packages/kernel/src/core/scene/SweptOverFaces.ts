/**
 * Whether a push took its face over another part of its own solid without a
 * wall of it crossing a face there: a slot's side pulled across the slot into
 * the material beyond (ABC 00064770). Its walls run in the planes of the
 * plate's two sides and past the end of the slot, which they share an edge
 * with, so rule 45 reads no crossing, and the solid held that material twice.
 *
 * Read by rays from the middle of the pushed face back the way it came: what
 * it swept was empty (pulled out) or full (pushed in), so the first face each
 * meets is where the push began, or a wall beside it.
 *
 * @module
 */
import { SWEPT_OVER_END_REL } from '../math/tolerances/scene';
import { faceFillTriangles } from '../half-edge/FaceFillTriangles';
import type { FacesFilled, FacesMeetImpl } from '../half-edge/FacesMeetCore';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { shellBox } from '../half-edge/PushJoinsSolids';
import { faceSurfaceBoxes } from '../half-edge/WallRayBroadPhase';
import { Box3, Ray, Vector3 } from '../math/linear';
import { rayTriangle } from '../math/PinnedThreeMath';
import { APPROXIMATION_REL } from '../math/tolerances/basis';

/** Rays are sent from at most this many of the face's triangles, a stride apart, and its last. */
const MOST_TRIANGLES = 8;

/** Where on a triangle: its middle, and close to each corner, which may go over a face before the middle does. */
const FROM = [[1 / 3, 1 / 3, 1 / 3], [0.98, 0.01, 0.01], [0.01, 0.98, 0.01], [0.01, 0.01, 0.98]] as const;

/** The three corners of the triangle at `i` of a fill. */
const cornersAt = (fill: ArrayLike<number>, i: number): [Vector3, Vector3, Vector3] =>
    [0, 3, 6].map((k) => new Vector3(fill[i + k], fill[i + k + 1], fill[i + k + 2])) as [Vector3, Vector3, Vector3];

/** The way the triangle on these corners faces (not unit). */
const facing = ([a, b, c]: readonly [Vector3, Vector3, Vector3]): Vector3 => b.clone().sub(a).cross(c.clone().sub(a));

/** The box of the points of a fill. */
const fillBox = (fill: ArrayLike<number>): Box3 => {
    const box = new Box3(), p = new Vector3();
    for (let i = 0; i + 3 <= fill.length; i += 3) box.expandByPoint(p.set(fill[i], fill[i + 1], fill[i + 2]));
    return box;
};

/** Whether `face` may have a point in `box`: `false` only where a box round all of it, its chords too, is clear of that one. */
function mayReach(face: Face, box: Box3): boolean {
    const boxes = faceSurfaceBoxes(face);
    if (!boxes) return true;
    const all = new Box3();
    for (const b of boxes) all.expandByPoint(new Vector3(b[0], b[1], b[2])).expandByPoint(new Vector3(b[3], b[4], b[5]));
    return all.intersectsBox(box);
}

/** The triangles of a fill with a point in `box`, as far as their own boxes tell. */
function trianglesIn(tris: ArrayLike<number>, box: Box3): number[] {
    const [lo, hi] = [box.min.toArray(), box.max.toArray()], kept: number[] = [];
    for (let k = 0; k + 9 <= tris.length; k += 9) {
        const clear = [0, 1, 2].some((x) => {
            const a = tris[k + x], b = tris[k + 3 + x], c = tris[k + 6 + x];
            return Math.min(a, b, c) > hi[x] || Math.max(a, b, c) < lo[x];
        });
        if (!clear) for (let i = k; i < k + 9; i++) kept.push(tris[i]);
    }
    return kept;
}

/**
 * The one shift the push of `topId` by `distance` moved all of it by, its box before the push `startBox`; `null` where
 * its parts moved unlike each other (a round wall about its axis).
 * @internal
 */
export function movedAsOne(mesh: HalfEdgeMesh, topId: string, distance: number, startBox: Box3): Vector3 | null {
    const box = shellBox(mesh, new Set([topId])), low = box.min.clone().sub(startBox.min), high = box.max.clone().sub(startBox.max);
    const near = APPROXIMATION_REL * Math.abs(distance);
    return low.distanceTo(high) <= near && Math.abs(low.length() - Math.abs(distance)) <= near ? low : null;
}

/**
 * A face of `among` that the push of `topId` by `distance` took it over, or
 * `null`; `startBox` is the face's box before the push, `beside` its walls and neighbors,
 * `fills` those rule 45 has just read faces of `mesh` in.
 * @internal
 */
export function sweptOverFace(mesh: HalfEdgeMesh, meet: FacesMeetImpl, topId: string, distance: number, startBox: Box3, among: ReadonlySet<string>, beside: readonly string[], fills: FacesFilled): string | null {
    const fillOf = (face: Face): ArrayLike<number> | null => fills.get(face.id) ?? faceFillTriangles(mesh, face);
    const top = mesh.faces.get(topId), fill = top && fillOf(top);
    const walls = new Set(beside), near = SWEPT_OVER_END_REL * Math.abs(distance);
    // A sheet given thickness keeps a face where it was, on which the push began: a steep one's chords can stand well short
    // of the pushed one's. Pushed in, it is `topId` that stays, and there is nothing to read back from it.
    const asAtStart = (id: string): boolean => {
        const box = shellBox(mesh, new Set([id]));
        return box.min.distanceTo(startBox.min) <= near && box.max.distanceTo(startBox.max) <= near;
    };
    if (!top || !fill) return null;
    // Every ray runs back from the pushed face by the length of the push: nothing clear of that box is met.
    const reach = fillBox(fill).expandByScalar(Math.abs(distance) + 2 * near);
    const reached = (id: string): boolean => { const face = mesh.faces.get(id); return !!face && mayReach(face, reach); };
    const others = [...among].filter((id) => id !== topId && !walls.has(id) && reached(id) && !asAtStart(id));
    if (others.length === 0 || asAtStart(topId)) return null;
    // One shift for all of it, or each point along its own normal.
    const shift = movedAsOne(mesh, topId, distance, startBox);
    const targets = [...others, ...[...walls].filter(reached)].flatMap((id) => {
        const face = mesh.faces.get(id), whole = face && fillOf(face), tris = whole ? trianglesIn(whole, reach) : [];
        return face && tris.length > 0 ? [{ face, tris }] : [];
    });
    if (!targets.some(({ face }) => !walls.has(face.id))) return null;
    const stride = 9 * Math.max(1, Math.ceil(fill.length / 9 / MOST_TRIANGLES)), met = new Vector3();
    for (let n = 0; n < fill.length + stride - 9; n += stride) {
        const corners = cornersAt(fill, Math.min(n, fill.length - 9)), [a, b, c] = corners, normal = facing(corners);
        if (!(normal.lengthSq() > 0)) continue;
        const back = shift ? shift.clone().negate() : normal.normalize().multiplyScalar(-distance), long = back.length();
        back.divideScalar(long);
        for (const [u, v, w] of FROM) {
            const from = a.clone().multiplyScalar(u).addScaledVector(b, v).addScaledVector(c, w), ray = new Ray(from.clone().addScaledVector(back, -near), back);
            let first: { face: Face; at: number } | null = null;
            for (const { face, tris } of targets) {
                for (let k = 0; k + 9 <= tris.length; k += 9) {
                    const corners = cornersAt(tris, k), at = rayTriangle(ray, ...corners, false, met) && met.distanceTo(from) * Math.sign(met.clone().sub(from).dot(back));
                    if (at === null || at >= long - near || (first && at >= first.at)) continue;
                    // At the end of the push only one it closes the gap to (or the wall to) counts, not one it comes level with.
                    if (at <= near && facing(corners).dot(back) * distance <= 0) continue;
                    first = { face, at };
                }
            }
            if (!first || walls.has(first.face.id)) continue;
            // Both are read off chords: no closer to an end than those stray from the faces there.
            const strays = [meet.strayAt(mesh, top, from), meet.strayAt(mesh, first.face, ray.at(first.at + near, met))];
            const end = strays.reduce<number>((sum, d) => sum + 2 * (d ?? long), near);
            if ((first.at > end || Math.abs(first.at) <= near) && first.at < long - end) return first.face.id;
        }
    }
    return null;
}
