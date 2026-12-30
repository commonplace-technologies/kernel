/**
 * How the faces beside a face of a solid stand: whether each lies in one
 * plane, and whether all of them stand square to the face, so that sliding
 * the face (every face beside it holding its plane) translates its outline.
 */
import { cylinderOf } from '../half-edge/CylinderHold';
import { outlinePlane, roundedFacePlane } from '../half-edge/FaceFlatness';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { offsetFaceNormal } from '../half-edge/OffsetPlan';
import { faceFrame } from '../half-edge/PlaneResolveFrames';
import { getPlanarityRel } from '../half-edge/useExactTopology';
import * as libm from '../math/fdlibm';
import { TOLERANCES } from '../math/KernelTolerances';
import { facesAround } from './RuledStanding';

/**
 * Whether `face`'s outer loop lies in one plane and its holes in that
 * plane too. The outer loop alone does not say: a disc (one corner) reads
 * flat whatever its hole does, and a move that carried a hole's corners
 * off the disc's plane left the disc flat by that reading (fuzz hunt
 * bucket d288001ffe: a box corner poking through a cylinder's end, its
 * side pushed out, slid the corners of the end's hole along it; the soup
 * read the bent hole and enclosed 0.56 more than the kernel).
 * @internal
 */
export function loopsInOnePlane(mesh: HalfEdgeMesh, face: Face): boolean {
    if (!mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)) return false;
    if (face.innerLoops.length === 0) return true;
    const n = flatFaceNormal(mesh, face);
    const at = mesh.getFaceHalfEdges(face, 'outer')[0]?.vertex.position;
    if (!n || !at) return true;
    const d = n.dot(at);
    return face.innerLoops.every((_, i) => mesh.getFaceVertices(face, i).every((v) => Math.abs(n.dot(v.position) - d) <= TOLERANCES.facePlanarity));
}

/**
 * Whether the plane of `wall` runs along `n`; `null` where it has none. One
 * whose corners stand off its plane by rounding does where a plane along `n`
 * fits them as well: it leans by no more, over its height, than they stand off.
 */
function standsSquare(mesh: HalfEdgeMesh, wall: Face, n: Vector3): boolean | null {
    const m = loopsInOnePlane(mesh, wall) ? flatFaceNormal(mesh, wall) : null;
    if (m) return Math.abs(m.clone().normalize().dot(n)) <= TOLERANCES.planeResolveAgreement;
    const rounded = wall.innerLoops.length === 0 && !flatFaceNormal(mesh, wall) ? roundedFacePlane(mesh, wall) : null;
    if (!rounded) return null;
    const heights = mesh.getFaceVertices(wall, 'outer').map((v) => v.position.dot(n));
    return Math.abs(rounded.n.dot(n)) * (Math.max(...heights) - Math.min(...heights)) <= 2 * rounded.off;
}

/**
 * Whether flat `f` faces the way `n` (of unit length) does: beside a pushed face, the plane that face goes on in.
 * @internal
 */
export function facesAlike(mesh: HalfEdgeMesh, f: Face, n: Vector3): boolean {
    return (flatFaceNormal(mesh, f)?.normalize().dot(n) ?? 0) >= TOLERANCES.coplanarNormalDot;
}

/** The sine of the most a face may slope from a pushed one and still look level with it: one degree. */
const NEARLY_LEVEL = libm.sin(Math.PI / 180);

/**
 * Whether flat faces of unit normals `a` and `b` are level with one another, or a degree or less from it.
 * @internal
 */
export const nearlyLevel = (a: Vector3, b: Vector3): boolean => a.clone().cross(b).length() <= NEARLY_LEVEL;

/**
 * Whether flat `face` has a flat face beside it that slopes from it by a degree or less, all the others
 * standing square to it (or, not `alone`, whatever the others are). A push of it is cut straight, as a part of one flat face is: followed, that neighbor would run
 * over the pushed face within a small part of any push (DeepCAD 0057-00576154: a slope of 0.28 degrees covers 77 mm in the first 0.38 mm).
 * @internal
 */
export function nearlyLevelBeside(mesh: HalfEdgeMesh, face: Face, alone = true): boolean {
    const n = flatFaceNormal(mesh, face)?.normalize();
    if (!n) return false;
    const beside = mesh.getFaceHalfEdges(face, 'outer').map((h) => h.twin?.face ?? null);
    const slopes = beside.map((f) => (f && facesAlike(mesh, f, n) ? flatFaceNormal(mesh, f)!.normalize().cross(n).length() : Infinity));
    return slopes.some((s) => s > TOLERANCES.planeResolveAgreement && s <= NEARLY_LEVEL)
        && (!alone || beside.every((f, i) => slopes[i] <= NEARLY_LEVEL || (!!f && facesStandSquare(mesh, [f], n))));
}

/**
 * Whether each of `walls` is flat, or a cylinder, and runs along `n`.
 * @internal
 */
export function facesStandSquare(mesh: HalfEdgeMesh, walls: readonly Face[], n: Vector3): boolean {
    return walls.every((wall) => {
        const square = standsSquare(mesh, wall, n);
        if (typeof square === 'boolean') return square;
        if (flatFaceNormal(mesh, wall)) return false;
        const cut = faceFrame(mesh, wall); // a wall a Boolean left, on its rails
        const c = cylinderOf(mesh, wall) ?? (cut?.kind === 'cone' && cut.slope === 0 ? cut : null);
        return !!c && c.axis.clone().normalize().cross(n).length() <= TOLERANCES.planeResolveAgreement;
    });
}

/**
 * Whether the wall across each edge of one loop of flat `face` is square to
 * it: flat, or a cylinder whose rulings run along the face's normal.
 * @internal
 */
export function edgesStandSquare(mesh: HalfEdgeMesh, face: Face, loop: 'outer' | number): boolean {
    const n = offsetFaceNormal(mesh, face);
    return mesh.getFaceHalfEdges(face, loop).every((h) => !!h.twin?.face && facesStandSquare(mesh, [h.twin.face], n));
}

/**
 * Whether every face around `face`'s corners (its holes' too) is flat and
 * square to its normal: then sliding the face is translating its outline,
 * so the slide and the prism it sweeps are one solid. With `round`, a
 * cylinder that runs along the normal counts as well.
 * @internal
 */
export function wallsStandSquare(mesh: HalfEdgeMesh, face: Face, round = false): boolean {
    const n = offsetFaceNormal(mesh, face);
    const corners = [...mesh.getFaceVertices(face, 'outer'), ...face.innerLoops.flatMap((_, i) => mesh.getFaceVertices(face, i))];
    for (const f of facesAround(corners)) {
        if (f === face) continue;
        if (!(round ? facesStandSquare(mesh, [f], n) : standsSquare(mesh, f, n))) return false;
    }
    return true;
}

/**
 * Whether a face around `face`'s corners is `planar` but too uneven to hold a
 * plane (`roundedFacePlane`), and leans off square to `face`: no push can keep
 * that one flat, since sliding `face` turns it and a straight prism leaves a
 * step in it. A square one, uneven or not, the prism runs along.
 * @internal
 */
export function unevenFaceLeansBeside(mesh: HalfEdgeMesh, face: Face): boolean {
    const n = offsetFaceNormal(mesh, face);
    const fold = libm.sin(getPlanarityRel()); // the lean a wall may have and count as square (`OffsetWallCutter`)
    for (const f of facesAround([...mesh.getFaceVertices(face, 'outer'), ...face.innerLoops.flatMap((_, i) => mesh.getFaceVertices(face, i))])) {
        if (f === face || f.surface.kind !== 'planar' || faceFrame(mesh, f) !== null) continue;
        if (mesh.getFaceHalfEdges(f, 'all').some((h) => h.curve && h.curve.type !== 'line')) continue;
        const m = outlinePlane(mesh, f, Infinity)?.n;
        if (m && Math.abs(m.dot(n)) >= fold) return true;
    }
    return false;
}
