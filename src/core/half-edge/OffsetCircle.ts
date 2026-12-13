/**
 * The closed circle's edge rung (reported 2026-10-24): the ring a
 * circle offset in its plane makes, and the open cylinder it makes swept
 * off its plane. Loaded lazily (`OffsetCircleCore`), off first paint;
 * `OffsetCore.ladderCircleStep` runs them inside its command.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { commitCircle } from '../controller/DrawCommit';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
// The push below builds through the curved-surface builders (off first paint).
import './CurvedSurfaceBuilders';
import type { ArcCurve, EllipseCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { offsetFaceNormal } from './OffsetPlan';
import { reverseFreeSheet } from './MeshReverse';
import { CurveRewrite } from './EdgeCurveCopy';

/**
 * A closed circle: its center, radius and unit normal (Offset's
 * `LadderCircle`).
 * @internal
 */
export interface OffsetCircleShape {
    center: Vector3;
    radius: number;
    normal: Vector3;
}

/**
 * A closed circle offset in its own plane (2026-10-24): the concentric
 * circle of radius `r + distance`, drawn as the Circle tool draws it, so
 * the ring between the two is a face.
 *
 * - **Toward a flat face of its plane** (inward over its disc, or outward
 *   over the face it is a hole in): the copy is imprinted on that face, as
 *   a circle drawn there is; the face is split into the ring and the rest.
 * - **Outward with nothing there**: the copy is drawn loose (a new disc);
 *   the imprint on commit then makes the circle's own disc that disc's
 *   hole (`CommitImprint` `nestSheet`), so the new disc is the ring.
 * - **A circle with no face on either side**: the outer of the two is drawn
 *   as a disc, the inner imprinted on it, and the inner disc removed: the
 *   ring alone, both rims its edges.
 *
 * Returns the ring's id when it can be told apart.
 * @internal
 */
export function ladderCircleRing(mesh: HalfEdgeMesh, he: HalfEdge, circle: OffsetCircleShape, distance: number, inPlaneTol: number): string | null {
    const { center, radius, normal } = circle;
    const copy = radius + distance;
    const u = he.vertex.position.clone().sub(center);
    u.addScaledVector(normal, -u.dot(normal)).normalize();
    // A point between the circle and its copy: on the ring.
    const between = center.clone().addScaledVector(u, radius + distance / 2);
    const flatHost = (f: Face | null): f is Face => {
        if (!f) return false;
        const n = offsetFaceNormal(mesh, f);
        return n.lengthSq() > 0 && n.normalize().cross(normal).length() < inPlaneTol
            && mesh.pointInFaceTrimmed(between, f);
    };
    const sides = [he.face, he.twin?.face ?? null];
    const host = sides.find(flatHost) ?? null;
    const ringAt = (): string | null =>
        [...mesh.faces.values()].find((f) => flatHost(f))?.id ?? null;
    if (host) {
        commitCircle(mesh, host, center, copy, normal);
        return ringAt();
    }
    if (sides.every((f) => f === null)) {
        // A bare circle: draw the outer as a disc, imprint the inner on it,
        // and take the inner disc away.
        const seam = he.vertex.position.clone().sub(center);
        mesh.deleteEntities(new Set([he.id, he.twin!.id]));
        const outer = mesh.makeCircleEdge(center, Math.max(radius, copy), normal, seam).face;
        const inner = commitCircle(mesh, outer, center, Math.min(radius, copy), normal);
        const innerDisc = inner.map((h) => [h.face, h.twin?.face]).flat()
            .find((f): f is Face => !!f && f !== outer && mesh.faces.get(f.id) === f
                && !mesh.pointInFaceTrimmed(between, f)) ?? null;
        if (innerDisc) mesh.deleteEntities(new Set([innerDisc.id]));
        return ringAt();
    }
    if (distance < 0) {
        throw new Error('there is no flat face inside the circle to draw its copy on.');
    }
    // Outward into empty space: a new disc, which the imprint on commit
    // makes the ring round the circle's own disc.
    const drawn = commitCircle(mesh, null, center, copy, normal);
    return drawn[0]?.face?.id ?? drawn[0]?.twin?.face?.id ?? null;
}

/**
 * A closed circle swept OFF its plane (2026-10-24): the open cylinder
 * between it and its copy translated by `offset` — the disc it bounds, if
 * any, stays. Built as a push of the disc (an existing one, or one made for
 * the purpose), its far cap then removed, its near end capped again when
 * the circle had a disc. A circle with a face on both sides, or
 * whose face is not a plain disc, has no free side to stand a tube on and
 * is refused. Returns the wall's id.
 * @internal
 */
export function ladderCircleTube(mesh: HalfEdgeMesh, he: HalfEdge, circle: OffsetCircleShape, offset: Vector3): string | null {
    const sides = [he.face, he.twin?.face ?? null].filter((f): f is Face => f !== null);
    if (sides.length === 2) {
        throw new Error('this circle has a face on both sides, so there is no free side to stand a tube on. Push one of the faces instead.');
    }
    let disc: Face;
    let keepBase: boolean;
    if (sides.length === 1) {
        disc = sides[0];
        if (mesh.getFaceHalfEdges(disc, 'all').length !== 1) {
            throw new Error('the face this circle bounds is not a plain disc, so there is no free side to stand a tube on.');
        }
        keepBase = true;
    } else {
        const seam = he.vertex.position.clone().sub(circle.center);
        mesh.deleteEntities(new Set([he.id, he.twin!.id]));
        disc = mesh.makeCircleEdge(circle.center, circle.radius, circle.normal, seam).face;
        keepBase = false;
    }
    let n = offsetFaceNormal(mesh, disc).normalize();
    if (n.dot(offset) < 0) {
        if (!reverseFreeSheet(mesh, disc)) throw new Error('the disc could not be turned to face the sweep.');
        n = offsetFaceNormal(mesh, disc).normalize();
    }
    // Pushed along its normal by the offset's part across the plane, then
    // the far rim slid by the rest (an oblique offset leans the cylinder).
    const rise = offset.dot(n);
    const slide = offset.clone().addScaledVector(n, -rise);
    // The push carries the disc to the far end; the near end is capped
    // again from the loop it leaves (as a sketch's push is), so the disc
    // stays where it was.
    const baseTwin = disc.outerLoop?.twin ?? null;
    const baseSurface = disc.surface;
    if (!baseTwin) throw new Error('the disc has no rim to stand a tube on.');
    const out: { topFace?: Face; topArcCurves?: Array<ArcCurve | EllipseCurve> } = {};
    const top = mesh.extrudeFace(disc, rise, out);
    if (slide.lengthSq() > 0) {
        for (const v of top) v.position.add(slide);
    }
    const topFace = out.topFace;
    if (slide.lengthSq() > 0 && topFace) {
        // The cap's curves slide on copies (`EdgeCurveCopy.ts`).
        const rewrite = new CurveRewrite();
        for (const he of mesh.getFaceHalfEdges(topFace, 'all')) if (he.curve.type === 'arc' || he.curve.type === 'ellipse') rewrite.take(he);
        for (const arc of out.topArcCurves ?? []) rewrite.of(arc).center.add(slide);
        rewrite.commit();
    }
    if (!topFace) throw new Error('the kernel could not build the cylinder.');
    const wall = baseTwin.twin?.face ?? null;
    if (keepBase) closeBottomFromNullFaceLoop(mesh, baseTwin, baseSurface);
    mesh.deleteEntities(new Set([topFace.id]));
    return wall?.id ?? null;
}
