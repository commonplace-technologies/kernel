/**
 * The push of a flat face with a round rim past where the round band
 * beside the rim runs out: a rod's or a tube's end pushed in past the
 * chamfer round it. The face goes on with the band's far rim for its
 * outline, and the band is gone, as the flat faces beside a flat outline
 * go (`OffsetPastEvent`, decision 2026-12-23).
 *
 * Built by the slide itself, no Boolean: the face slides to where the
 * band's two rims meet, takes the far rim, and slides on along the next
 * band by what is left of the push.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { openEditCheck } from '../half-edge/ScopedValidation';
import { findSolidShells } from '../half-edge/DisjointShells';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { setLoopRoot, setOutgoing, threadLoops } from '../half-edge/LinkSplice';
import { applyPlaneMove, isPlaneResolveRejection, planeMoveLimitAt, reindexPlaneMove, type PlaneMovePlan } from '../half-edge/PlaneResolve';
import type { Vector3 } from '../math/linear';
import { offsetSaid } from '../half-edge/OffsetSaid';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { refuseSaid, type OffsetNoticeEnv } from './OffsetStepEnv';

type PlanSlide = (mesh: HalfEdgeMesh, face: Face) => PlaneMovePlan | null;

/** The faces round one rim of a face, each a band's piece between that rim and the band's far rim. */
interface Band {
    /** The loop of the face the band stands on: 0 the outer loop, `i` its inner loop `i − 1`. */
    index: number;
    near: HalfEdge[];
    /** Each piece's half-edge on the far rim, in the order of `near`; it runs the way the face's own loop does. */
    far: HalfEdge[];
    /** The pieces' half-edges between the two rims. */
    sides: HalfEdge[];
}

/** The band beside loop `index` of `face`: pieces of four sides, their near and far sides arcs, joined only to one another in between. */
function bandAt(mesh: HalfEdgeMesh, face: Face, index: number): Band | null {
    const near = mesh.getFaceHalfEdges(face, index === 0 ? 'outer' : index - 1);
    const far: HalfEdge[] = [], sides: HalfEdge[] = [];
    const pieces = new Set<Face>();
    for (const e of near) {
        const h = e.twin, piece = h?.face;
        if (!h || !piece || piece === face || pieces.has(piece) || piece.innerLoops.length > 0) return null;
        pieces.add(piece);
        const loop = mesh.getFaceHalfEdges(piece);
        const at = loop.indexOf(h);
        if (loop.length !== 4 || at < 0) return null;
        const across = loop[(at + 2) % 4];
        if (h.curve.type !== 'arc' || across.curve.type !== 'arc') return null;
        far.push(across);
        sides.push(loop[(at + 1) % 4], loop[(at + 3) % 4]);
    }
    const between = new Set(sides);
    return sides.every((s) => s.twin && between.has(s.twin)) && far.every((f) => f.twin?.face && !pieces.has(f.twin.face)) ? { index, near, far, sides } : null;
}

/** How far along `n` the far rim of `band` lies from its near one. */
const depthOf = (band: Band, n: Vector3): number => band.far[0].vertex.position.clone().sub(band.near[0].vertex.position).dot(n);

/** Give `face` the far rim of `band`, whose rims have met, and take the band away. */
function closeBand(mesh: HalfEdgeMesh, face: Face, band: Band): void {
    const spent = new Set<HalfEdge>(band.sides);
    const corners = new Set(band.near.map((e) => e.vertex));
    for (const e of band.near) { spent.add(e); spent.add(e.twin!); }
    for (const f of band.far) {
        mesh.faces.delete(f.face!.id);
        mesh.spatialIndex.remove(f.face!.id);
    }
    for (const h of spent) {
        mesh.halfEdges.delete(h.id);
        mesh.spatialIndex.remove(h.id);
    }
    for (const v of corners) {
        mesh.vertices.delete(v.id);
        mesh.spatialIndex.remove(v.id);
    }
    setLoopRoot(face, band.index, band.far[0]);
    face.isSimpleCache = null;
    for (const [i, f] of band.far.entries()) {
        // A trim on the band is none on the face.
        f.paramTrim = undefined;
        setOutgoing(f.vertex, band.far[(i + 1) % band.far.length]);
    }
    threadLoops([band.far], face);
}

/**
 * The ids of the solid `face` bounds (its faces, half-edges and corners) where its slide has pressed it flat: every
 * corner in the face's plane, and every wall that is not flat closed up along its seams. Else `null`.
 */
function pressedFlat(mesh: HalfEdgeMesh, face: Face, tol: number): Set<string> | null {
    const shell = findSolidShells(mesh).solids.find((solid) => solid.has(face.id));
    if (!shell) return null;
    const n = flatFaceNormal(mesh, face)!.normalize(), at = mesh.getFaceVertices(face, 'outer')[0].position;
    const ids = new Set<string>(shell);
    const closedUp = new Set<string>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || !shell.has(h.face.id)) continue;
        if (Math.abs(h.vertex.position.clone().sub(at).dot(n)) > tol) return null;
        if (h.curve.type === 'line' && h.twin!.vertex.position.distanceTo(h.vertex.position) <= tol) closedUp.add(h.face.id);
        ids.add(h.id).add(h.vertex.id);
    }
    return [...shell].every((id) => closedUp.has(id) || flatFaceNormal(mesh, mesh.faces.get(id)!)) ? ids : null;
}

/**
 * Slide `face` by `distance`, past the round bands beside it that run out
 * on the way.
 *
 *  - `'done'`: the face has moved, the mesh is for the caller to check.
 *    A push of exactly the way to the part's far end takes the part away.
 *  - a number: the far end of the whole part lies that far along the push,
 *    which goes on past it.
 *  - `null`: something else stops the slide.
 *
 * The mesh is left part of the way unless `'done'`.
 */
function slideRoundEndPast(mesh: HalfEdgeMesh, face: Face, distance: number, planSlide: PlanSlide): 'done' | number | null {
    const box = mesh.boundingBox();
    const tol = APPROXIMATION_REL * (box ? box.max.clone().sub(box.min).length() : 1);
    let left = distance;
    try {
        for (;;) {
            const plan = planSlide(mesh, face);
            if (!plan || plan.splits.length > 0) return null;
            const limit = planeMoveLimitAt(plan, left);
            if (!limit) {
                applyPlaneMove(plan, left);
                reindexPlaneMove(mesh, plan);
                return 'done';
            }
            if (limit.arcRunsOut) return null;
            // The limit stands a hair short of where the rims meet: the far rim's own height is where they do.
            const n = flatFaceNormal(mesh, face)!.normalize();
            const spent = [0, ...face.innerLoops.map((_, i) => i + 1)]
                .map((index) => bandAt(mesh, face, index))
                .filter((b): b is Band => !!b && Math.abs(depthOf(b, n) - limit.t) <= tol);
            if (spent.length === 0) return null;
            const depth = depthOf(spent[0], n);
            applyPlaneMove({ ...plan, min: null, max: null }, depth);
            reindexPlaneMove(mesh, plan);
            left -= depth;
            const gone = pressedFlat(mesh, face, tol);
            if (gone) {
                if (Math.abs(left) > tol) return distance - left;
                mesh.deleteEntities(gone);
                return 'done';
            }
            // A flat face beyond the band lies in the pushed face's plane now: a shoulder the push would go on into.
            if (spent.some((band) => band.far.some((f) => flatFaceNormal(mesh, f.twin!.face!)))) return null;
            for (const band of spent) closeBand(mesh, face, band);
            mesh.reindexFace(face);
            if (Math.abs(left) <= tol) return 'done';
        }
    } catch (err) {
        if (isPlaneResolveRejection(err)) return null;
        throw err;
    }
}

/**
 * The push of `face` by `distance`, past the first event of its slide
 * (`planSlide`), where round bands beside its rims run out on the way:
 * whether it was made or refused (nothing of the part would be left), or
 * `null`, the mesh untouched, where it is no such push.
 * @internal
 */
export function pushRoundEndPast(mesh: HalfEdgeMesh, face: Face, distance: number, expectClosed: boolean, env: OffsetNoticeEnv, planSlide: PlanSlide): 'done' | 'refused' | null {
    if (!flatFaceNormal(mesh, face) || ![0, ...face.innerLoops.map((_, i) => i + 1)].some((index) => bandAt(mesh, face, index))) return null;
    // Tried on a copy: the caller's face stays the mesh's own where it does not go.
    const copy = mesh.clone(), check = openEditCheck(copy);
    const slid = slideRoundEndPast(copy, copy.faces.get(face.id)!, distance, planSlide);
    const problems = slid === 'done' ? check.validate('+1', expectClosed ? { expectClosed: true } : undefined) : [];
    check.close();
    if (typeof slid === 'number') {
        refuseSaid(env, 'too-far', offsetSaid('offset/too-far', { what: 'emptied' }, env.formatDistance), [slid]);
        return 'refused';
    }
    return slid === 'done' && problems.length === 0 && slideRoundEndPast(mesh, face, distance, planSlide) === 'done' ? 'done' : null;
}
