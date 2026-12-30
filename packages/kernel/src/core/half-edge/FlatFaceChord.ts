/**
 * Whether a chord a split would run along stays on its face: the flat
 * test (`chordLeavesFlatFace`), its curved forms for a face on a rail pair
 * (`chordEndOffRailSurface`) and for a twisted quad
 * (`chordLeavesTwistedRailFace`). `makeFaceEdge` refuses or draws as a
 * line a chord these say leaves its face.
 */
import { Vector3 } from '../math/linear';
import { projectToRailPair } from '../math/RailPairEval';
import { railPairScale } from '../math/RailPairScale';
import { TOLERANCES } from '../math/KernelTolerances';
import { vertexTolerance } from './TouchBand';
import { bandScale, planarityBand } from '../math/ScaleRelativeTolerance';
import { flatFaceNormal } from './FaceRegion';
import { hasRails } from './FaceSurface';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { distanceToRailSurface } from './RailSurfaceDistance';
import { deviationOf } from './RenderDeviation';
import { tessellateHalfEdge } from './EdgeTessellation';
import { getLinearRel, getPlanarityRel } from './useExactTopology';
import { scaleFor } from '../math/ScaleRelativeTolerance';

/**
 * The curved form of {@link chordLeavesFlatFace}, for a face on a rail
 * pair (or a trimmed piece of one): an end of the chord that is not a vertex of the face's loops and
 * lies off the face's surface (a slit's tip standing off a wall). A chord
 * of a curved face may leave every plane, never the surface its ends are
 * on: the split would put a boundary vertex off the face.
 * @internal
 */
export function chordEndOffRailSurface(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const onLoops = new Set(mesh.getFaceVertices(face, 'all'));
    // (An end goes on the face's outline: on a trimmed piece it is held to the
    // band that outline is, validator rule 21.)
    const s = face.surface;
    if (s.kind === 'trimmed-rail') {
        const on = TOLERANCES.railSurfaceIncidenceRel * railPairScale(s.rails);
        return [v1, v2].some((v) => !onLoops.has(v) && projectToRailPair(s.rails, v.position).dist > on + vertexTolerance(v));
    }
    return pointsOffRailSurface(mesh, face, [v1, v2].filter((v) => !onLoops.has(v)).map((v) => v.position));
}

/**
 * Whether one of `points` lies off the surface of `face`, a face on a
 * rail pair (or a trimmed piece of one), by more than the planarity band.
 * @internal
 */
export function pointsOffRailSurface(mesh: HalfEdgeMesh, face: Face, points: readonly Vector3[]): boolean {
    if (points.length === 0) return false;
    const verts = mesh.getFaceVertices(face, 'outer');
    if (verts.length < 2) return false;
    const band = planarityBand(scaleFor(verts.map((v) => v.position)), getPlanarityRel());
    for (const p of points) {
        const s = face.surface;
        const off = s.kind === 'trimmed-rail'
            ? projectToRailPair(s.rails, p).dist
            : distanceToRailSurface(mesh, face, p) ?? 0;
        if (off > band) return true;
    }
    return false;
}

/**
 * Predicate: would splitting the flat face `face` along the chord
 * `v1 → v2` run the chord off the face? `makeFaceEdge` refuses such a
 * chord (`unspecified-non-manifold`). Until ADR-110 phase 4 the refusal
 * was this module's `face-split-chord` arm, tagged `manifold-edge` as a
 * third face on a solid's edge; that arm is retired (see the module note).
 * @internal
 *
 * `makeFaceEdge` splits a face whenever the chord's two ends share it.
 * Two ends share a face through its loop, and a loop can reach a vertex
 * that is not on the face: a wire drawn from a corner of a closed solid
 * has no gap in the corner's fan to go in, so it is threaded into one
 * face's sector as a slit wherever it points (ADR-058 Path Y). A chord
 * from the tip of such a wire back to the face splits the face into two
 * loops, one of them running out along the wire. When the wire leaves
 * the face's plane, neither loop is flat: the face keeps its `planar`
 * kind with corners a wire's length off its plane, and every validator
 * rule passes it. When the wire stays in the plane but outside the face
 * (a flange beyond the face's edge), the face grows over the flange and
 * the flange's own face lies on it, facing the other way: a coplanar fold
 * (validator rule 20). Which of the two a gesture gets depends on which
 * sector the wire happened to be threaded into.
 *
 * The gesture behind both is a face closing on an edge of the solid out
 * of the solid: a rectangle with one side on a box's upright edge and
 * the rest standing out of the box. That face is not a piece of `face`;
 * since ADR-110 it is a face of its own on a new use of the solid's edge
 * (`SheetOnSharedEdge.ts`), and since ADR-109 phase 4 its closing side no
 * longer shares a face through its lines (they are detached wires), so
 * that gesture no longer reaches this test. What does is a line run off a
 * face along a slit, which `makeFaceEdge` draws as a loose line.
 *
 * The test: each end of the chord is a vertex of the face's simple
 * loops (outer or inner), or lies within the kernel's planarity band
 * of the face's plane and not outside its outline. A wire drawn INSIDE
 * the face (a slit) passes, which is the split the op exists for.
 *
 * Only a FLAT face is tested: one whose kind is `planar` or a rail pair
 * of straight rails, whose simple outer loop lies within the planarity
 * band of its Newell plane. A curved face is split along chords off any
 * plane by design (a window on a wall), so it is never refused here.
 * The band is `planarityBand(extent, getPlanarityRel())` over the face's
 * loop and the chord together, so "off the plane" is what the kernel calls not planar.
 * An end on a straight side of the face, between its corners, is off
 * it: the split needs a corner there. An outline test that cannot decide
 * (`indeterminate`) does not refuse.
 *
 * Cost: O(|loops|), plus one point-in-face test per end that is not on
 * the face's loops.
 */
export function chordLeavesFlatFace(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const surface = face.surface;
    if (surface.kind === 'trimmed-rail') return chordEndOffRailSurface(mesh, face, v1, v2);
    if (surface.kind !== 'planar') {
        if (!hasRails(surface)) return false;
        if (surface.railA.curve.type !== 'line' || surface.railB.curve.type !== 'line') {
            return chordEndOffRailSurface(mesh, face, v1, v2) || chordEndOnStraightSide(mesh, face, v1, v2);
        }
    }
    const verts = mesh.getFaceVertices(face, 'outer');
    const onLoops = new Set(mesh.getFaceVertices(face, 'all'));
    if (onLoops.has(v1) && onLoops.has(v2)) return false;
    // (A face between two arcs has two corners: its plane is read off the arcs.)
    const normal = verts.length < 3 ? flatFaceNormal(mesh, face) : mesh.computePathNormal(verts);
    if (!normal || normal.lengthSq() === 0) return false;
    normal.normalize();
    const extent = scaleFor([...verts, v1, v2].map((v) => v.position));
    const band = planarityBand(extent, getPlanarityRel());
    const origin = verts[0].position;
    const offPlane = (p: Vector3): number => Math.abs(normal.x * (p.x - origin.x)
        + normal.y * (p.y - origin.y) + normal.z * (p.z - origin.z));
    // A twisted face: only an end on one of its straight sides is read
    // (fuzz hunt bucket b0bbe82b7a, third cause: a loose line's tip on the
    // side of a twisted quad of four lines, the chord from the far corner
    // to it; the piece holding the side ran back along it).
    for (const v of verts) if (offPlane(v.position) > band) return chordEndOnStraightSide(mesh, face, v1, v2);
    for (const v of [v1, v2]) {
        if (onLoops.has(v)) continue;
        if (offPlane(v.position) > band) return true;
        if (onStraightSide(mesh, face, v, extent)) return true;
        if (pointInFaceTrimmedTriState(mesh, v.position, face, band) === 'outside') return true;
    }
    return false;
}

/**
 * Does an end of the chord `v1 → v2` that is not a vertex of `face`'s
 * loops lie on a straight side of the face (its corners included)? Read
 * for a face on a rail pair with a curved rail, whose straight sides are
 * its end rulings: {@link chordLeavesFlatFace} reads it for a flat face
 * along with its other tests. A split from such an end runs along the
 * side, and the piece holding the side runs back along itself (validator
 * rule 43; fuzz hunt bucket b0bbe82b7a, a wire's tip standing on the far
 * corner of a flat Bézier patch's end ruling). `makeFaceEdge` refuses it:
 * drawn as a loose line, it would lie along the side.
 * @internal
 */
export function chordEndOnStraightSide(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const onLoops = new Set(mesh.getFaceVertices(face, 'all'));
    const extent = scaleFor([...mesh.getFaceVertices(face, 'outer'), v1, v2].map((v) => v.position));
    return [v1, v2].some((v) => !onLoops.has(v) && onStraightSide(mesh, face, v, extent));
}

/**
 * Whether a vertex `v` that is not on `face`'s loops lies on one of its
 * straight sides (read as {@link chordEndOnStraightSide} reads a chord's
 * ends): a corner of a loose-line run there is no corner the face has, and
 * a split taking the run into its loops would touch its own side there.
 * @internal
 */
export function looseVertexOnStraightSide(mesh: HalfEdgeMesh, face: Face, v: Vertex): boolean {
    const extent = scaleFor([...mesh.getFaceVertices(face, 'outer'), v].map((x) => x.position));
    return onStraightSide(mesh, face, v, extent);
}

/**
 * Whether `v` lies on a straight side of `face`, corners included. An end
 * on a side is not a corner the split can start from, and the
 * point-in-face test cannot say which side of the boundary it is on: its
 * answer there turned on where the loop starts. "On a side" is
 * coincidence, read at the kernel's linear tolerance, not at the
 * planarity band: that band is 1% of the extent, so with it a wire's tip
 * well inside the face, a hundredth of the sheet from a side, read as on
 * that side and its closing line was refused. On a flat face it is read in
 * the face's plane for an end in that plane within the planarity band: a
 * tip on a side's line in the plane but a hair off the plane is on the
 * side (fuzz hunt bucket 2f372b6604: a tip 1e-4 off a
 * 32-long sheet's plane, on its side, read as inside, and the split's
 * outline ran through its own edge). An end farther off the plane stands
 * above the side, not on it, and is a loose line's tip.
 */
function onStraightSide(mesh: HalfEdgeMesh, face: Face, v: Vertex, extent: number): boolean {
    const onSide = getLinearRel() * bandScale(extent);
    const normal = flatFaceNormal(mesh, face);
    const inPlane = normal && { normal, band: planarityBand(extent, getPlanarityRel()) };
    return mesh.getFaceHalfEdges(face, 'all').some((h) => h.curve.type === 'line'
        && onSegment(v.position, h.twin!.vertex.position, h.vertex.position, onSide, inPlane));
}

/**
 * Does a chord of the twisted quad `face` (a rail pair of two straight
 * rails whose corners are not in one plane: a hyperbolic paraboloid) have
 * an end off its surface? Such an end is a wire's tip the face shares only
 * through the wire lying in its region; the chord is not on the face, and
 * splitting along it would leave a `planar` face that is not flat (a
 * hand-drawn octahedron's spokes and equator, drawn in some orders).
 * `makeFaceEdge` draws it as a line, not a split. {@link chordLeavesFlatFace}
 * does not judge a face that is not flat.
 * @internal
 */
export function chordLeavesTwistedRailFace(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const surface = face.surface;
    if (surface.kind === 'planar' || surface.kind === 'trimmed-rail' || !hasRails(surface)) return false;
    if (surface.railA.curve.type !== 'line' || surface.railB.curve.type !== 'line') return false;
    const verts = mesh.getFaceVertices(face, 'outer');
    if (verts.length < 4) return false;
    const normal = mesh.computePathNormal(verts);
    if (normal.lengthSq() === 0) return false;
    normal.normalize();
    const band = planarityBand(scaleFor(verts.map((v) => v.position)), getPlanarityRel());
    const origin = verts[0].position;
    const flat = verts.every((v) => Math.abs(v.position.clone().sub(origin).dot(normal)) <= band);
    return !flat && chordEndOffRailSurface(mesh, face, v1, v2);
}

/**
 * `p` lies on the segment `a`–`b`, within `band` of it. With `inPlane`,
 * a height over the segment along its `normal` of up to its `band` is
 * left out of the distance.
 */
function onSegment(p: Vector3, a: Vector3, b: Vector3, band: number, inPlane: { normal: Vector3; band: number } | null = null): boolean {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const len2 = abx * abx + aby * aby + abz * abz;
    if (len2 === 0) return false;
    const t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2;
    if (t < 0 || t > 1) return false;
    let dx = a.x + t * abx - p.x, dy = a.y + t * aby - p.y, dz = a.z + t * abz - p.z;
    if (inPlane) {
        const { normal } = inPlane;
        const k = dx * normal.x + dy * normal.y + dz * normal.z;
        if (Math.abs(k) > inPlane.band) return false;
        dx -= k * normal.x; dy -= k * normal.y; dz -= k * normal.z;
    }
    return dx * dx + dy * dy + dz * dz <= band * band;
}

/**
 * Would a straight chord from `v1` to `v2`, both corners of the flat
 * face `face`'s outline, split it into two pieces wound against each
 * other? Then the chord runs outside the face somewhere, past a corner
 * closer to it than the loop-crossing test can see, and the split folds
 * one piece flat over the other (validator rule 20; a line past the
 * corner of a sliver of a sheet between two arcs, found by a fuzz run).
 * `false` for a face that is not flat, or ends not on its outline.
 * @internal
 */
export function chordFoldsFlatFace(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const runs = loop.map((h) => {
        const origin = h.twin?.vertex;
        if (!origin) return null;
        if (h.curve.type === 'line') return { origin, pts: [origin.position] };
        const dense = tessellateHalfEdge(h, deviationOf(h), mesh);
        return { origin, pts: dense.slice(0, -1) };
    });
    if (runs.some((r) => !r)) return false;
    const ok = runs as { origin: Vertex; pts: Vector3[] }[];
    const i1 = ok.findIndex((r) => r.origin === v1);
    const i2 = ok.findIndex((r) => r.origin === v2);
    if (i1 < 0 || i2 < 0 || ok.filter((r) => r.origin === v1 || r.origin === v2).length !== 2) return false;
    const piece = (from: number, to: number): Vector3[] => {
        const pts: Vector3[] = [];
        for (let i = from; i !== to; i = (i + 1) % ok.length) pts.push(...ok[i].pts);
        pts.push(ok[to].origin.position);
        return pts;
    };
    const all = ok.flatMap((r) => r.pts);
    const n = newellOf(all);
    const extent = scaleFor(all);
    if (!(n.length() > 0) || !(extent > 0)) return false;
    n.normalize();
    const band = planarityBand(extent, getPlanarityRel());
    if (all.some((p) => Math.abs(p.clone().sub(all[0]).dot(n)) > band)) return false;
    const a = newellOf(piece(i1, i2));
    const b = newellOf(piece(i2, i1));
    const tiny = getLinearRel() * bandScale(extent) * extent;
    if (!(a.length() > tiny) || !(b.length() > tiny)) return false;
    return a.dot(b) < 0;
}

function newellOf(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n;
}
