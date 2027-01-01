/**
 * A push that drives a solid into another solid of the same Context joins
 * the two into one solid (decision 2026-11-25: merge
 * them into one solid). Before it, the two closed shells were left
 * overlapping: the commit imprint never meets two closed shells, and the
 * grow fallback's fuse reads only its own shell. A face of one then lay
 * inside the other (the tool soak's "drawn inside out", 2026-11-25
 * classes 5 and 6), and a later imprint that welded the two at a shared
 * corner made one shell that runs through itself.
 *
 * After the push, each other closed shell whose box meets the pushed
 * shell's is unioned with it by the exact Boolean (the re-fitted BSP after
 * it, nothing faceted: `fuseSolidExactly`). A union that leaves two shells
 * (they only touch at an edge or a corner, or not at all) changes nothing.
 * Open geometry beside them is carried over as it is.
 *
 * Only what the push swept into is joined: a shell whose box meets the
 * box of the pushed face at the start and at the end
 * ({@link pushStartBox}). A shell elsewhere on the pushed solid that
 * already ran through it (the bodies of an imported part, as many
 * Thingi10K meshes have) is left as it was, and so is one the Boolean
 * declines to join: the push then commits as it did before the ruling,
 * with the two apart.
 *
 * @module
 */
import { Box3, Vector3 } from '../math/linear';
import { findSolidShells, meshUnionOfParts, sketchPartOf, solidPartOf } from './DisjointShells';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { meshStoresRadialRing, requireRadialEdgeOps } from './RadialRingCore';
import type { CarverOrLoading, ExactCarver } from './ExactCarve';
import { activeWeldTolerance } from './Cutter';
import { computeSignedVolume } from './MeshValidator';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { computeFaceBoundingSphere, MAX_BOUNDARY_WALK_STEPS, paddedCurveBox, type FaceBoundingSphere } from './FaceBounds';

/**
 * What {@link joinSolidsThePushMet} did: `joined` shells unioned into the
 * pushed one, `declined` shells the Boolean would not join (left apart);
 * `refused` while the Boolean's chunk is still loading (the mesh is then
 * as the push left it).
 * @internal
 */
export interface PushJoin {
    joined: number;
    declined: number;
    refused?: { code: 'loading'; detail: string };
}

/**
 * A box round the faces `ids` of `mesh`: the points of their edges (a
 * curved edge sampled), which bound a flat face and a ruled one (it lies
 * between its rails); any other kind is boxed by its bounding sphere
 * (`FaceBounds`, which bounds the kinds that bulge past their edges).
 * @internal
 */
export function shellBox(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): Box3 {
    const box = new Box3();
    const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    for (const id of ids) {
        const f = mesh.faces.get(id);
        if (!f) continue;
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            if (h.curve.type === 'line') box.expandByPoint(h.vertex.position);
            else for (const p of sampleHalfEdgeUniform(h, 33, mesh)) box.expandByPoint(p);
        }
        const kind = f.surface.kind;
        if (kind === 'planar' || kind === 'ruled' || kind === 'ruled-chain') continue;
        computeFaceBoundingSphere(f, mesh.getFaceVertices(f), s);
        const r = Math.sqrt(s.maxRsq);
        if (!Number.isFinite(r) || !Number.isFinite(s.cx + s.cy + s.cz)) continue;
        box.expandByPoint(new Vector3(s.cx - r, s.cy - r, s.cz - r));
        box.expandByPoint(new Vector3(s.cx + r, s.cy + r, s.cz + r));
    }
    return box;
}

/**
 * The faces of the shell holding `faceId` when it is closed (every
 * half-edge of its faces has a face across), else `null`. The shell is
 * read as `findSolidShells` reads it, face to face across twin pairs (a
 * sheet joined at an edge is not part of it), and only it is walked.
 */
function closedShellFaces(mesh: HalfEdgeMesh, faceId: string): Set<string> | null {
    const shell = shellFaces(mesh, faceId, true);
    return shell?.closed ? shell.faces : null;
}

/**
 * The faces of the shell holding `faceId`, read face to face across twin
 * pairs, and whether it is closed; `null` when the mesh has no such face.
 * `closedOnly` stops the walk at the first edge with no face across (the
 * faces then are not the whole shell).
 */
function shellFaces(mesh: HalfEdgeMesh, faceId: string, closedOnly = false): { faces: Set<string>; closed: boolean } | null {
    const first = mesh.faces.get(faceId);
    if (!first) return null;
    const faces = new Set<string>([faceId]);
    const stack = [first];
    let closed = true;
    while (stack.length > 0) {
        const f = stack.pop()!;
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            const across = h.twin?.face;
            if (!across || !mesh.faces.has(across.id)) {
                if (closedOnly) return { faces, closed: false };
                closed = false;
                continue;
            }
            if (!faces.has(across.id)) { faces.add(across.id); stack.push(across); }
        }
    }
    return { faces, closed };
}

/**
 * Every face whose box meets `box`: a light pass over the faces (their
 * corners, a curved edge by its hull box, a face that bulges past its
 * edges by its bounding sphere), with no shell split and no sampling. A
 * face can meet the box with none of its edges in it (a slab's top that
 * a wall is pushed into), so the spatial index of edges alone would miss
 * it.
 */
function facesMeetingBox(mesh: HalfEdgeMesh, box: Box3): Face[] {
    const out: Face[] = [];
    const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    const { min, max } = box;
    for (const f of mesh.faces.values()) {
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        let unbounded = false;
        const loops = f.innerLoops.length === 0 ? null : [f.outerLoop, ...f.innerLoops];
        for (let li = 0; li < (loops ? loops.length : 1); li++) {
            const start = loops ? loops[li] : f.outerLoop;
            let h = start;
            for (let k = 0; h && k < MAX_BOUNDARY_WALK_STEPS; k++) {
                const p = h.vertex.position;
                if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
                if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
                if (p.z < z0) z0 = p.z; if (p.z > z1) z1 = p.z;
                if (h.curve.type !== 'line') {
                    const c = paddedCurveBox(h, 0);
                    if (!c) unbounded = true;
                    else {
                        if (c[0] < x0) x0 = c[0]; if (c[1] < y0) y0 = c[1]; if (c[2] < z0) z0 = c[2];
                        if (c[3] > x1) x1 = c[3]; if (c[4] > y1) y1 = c[4]; if (c[5] > z1) z1 = c[5];
                    }
                }
                h = h.next;
                if (h === start) break;
            }
        }
        const kind = f.surface.kind;
        if (unbounded || (kind !== 'planar' && kind !== 'ruled' && kind !== 'ruled-chain')) {
            computeFaceBoundingSphere(f, mesh.getFaceVertices(f), s);
            const r = Math.sqrt(s.maxRsq);
            if (!Number.isFinite(r) || !Number.isFinite(s.cx + s.cy + s.cz)) { out.push(f); continue; }
            x0 = Math.min(x0, s.cx - r); y0 = Math.min(y0, s.cy - r); z0 = Math.min(z0, s.cz - r);
            x1 = Math.max(x1, s.cx + r); y1 = Math.max(y1, s.cy + r); z1 = Math.max(z1, s.cz + r);
        }
        if (x1 >= min.x && x0 <= max.x && y1 >= min.y && y0 <= max.y && z1 >= min.z && z0 <= max.z) out.push(f);
    }
    return out;
}

/**
 * Before a push of `faceId` (the mesh at the gesture's start): the box of
 * the face, for {@link joinSolidsThePushMet} after the push. `undefined`
 * when there is no such face.
 * @internal
 */
export function pushStartBox(mesh: HalfEdgeMesh, faceId: string): Box3 | undefined {
    return mesh.faces.has(faceId) ? shellBox(mesh, new Set([faceId])) : undefined;
}

/**
 * Union every closed shell of `mesh` that the push of `faceId` (its face
 * now; `startBox` the face's box before) swept into (see the module). `carver` is the exact Boolean's
 * chunk, as the grow fallback asks for it. No closed shell holds
 * `faceId`, or none meets it: nothing changes.
 * @internal
 */
export function joinSolidsThePushMet(
    mesh: HalfEdgeMesh,
    faceId: string,
    carver: () => CarverOrLoading,
    startBox?: Box3,
    atStart?: () => HalfEdgeMesh,
): PushJoin {
    const none: PushJoin = { joined: 0, declined: 0 };
    if (!mesh.faces.has(faceId)) return none;
    // Found from the pushed shell and the faces near what it swept, not
    // from every shell of the model: a push on a large model costs about
    // what it touches (the whole-model split runs only once a shell is met).
    const own = closedShellFaces(mesh, faceId);
    if (!own) return none;
    // What the push swept: the face at its start and at its end (the
    // whole pushed shell when the start is not known).
    const box = startBox ? shellBox(mesh, new Set([faceId])).union(startBox) : shellBox(mesh, own);
    const pad = activeWeldTolerance() * Math.max(1, box.getSize(new Vector3()).length());
    box.expandByScalar(pad);
    const near = new Set<string>();
    for (const f of facesMeetingBox(mesh, box)) {
        if (own.has(f.id) || near.has(f.id)) continue;
        const shell = closedShellFaces(mesh, f.id);
        if (shell && shellBox(mesh, shell).intersectsBox(box)) for (const id of shell) near.add(id);
    }
    if (near.size === 0) return none;
    const split = findSolidShells(mesh);
    const pushed = split.solids.find((s) => s.has(faceId));
    if (!pushed) return none;
    const met = split.solids.filter((s) => s !== pushed && [...s].some((id) => near.has(id)));
    if (met.length === 0) return none;
    const drill = carver();
    if (drill === 'loading') return { ...none, refused: { code: 'loading', detail: /* internal */ 'the Boolean has not loaded' } };
    // A build without the Boolean leaves them apart, as before the ruling.
    if (!drill) return { ...none, declined: met.length };

    const solid = solidPartOf(mesh, [pushed]);
    let start: HalfEdgeMesh | undefined;
    let joined = 0;
    let declined = 0;
    const kept: Set<string>[] = [];
    for (const other of met) {
        const tool = solidPartOf(mesh, [other]);
        const trial = solid.toJSON();
        const apart = computeSignedVolume(solid) + computeSignedVolume(tool);
        const refusal = drill.fuseSolidExactly(solid, tool);
        if (refusal) {
            // The Boolean declines: the two stay apart, as before.
            solid.fromJSON(trial);
            kept.push(other);
            declined++;
            continue;
        }
        // Two shells after the union: they met at an edge or a corner, or
        // only their boxes met. Kept apart, as drawn.
        if (findSolidShells(solid).solids.length > 1) {
            solid.fromJSON(trial);
            kept.push(other);
            continue;
        }
        // Solids that only touch stay apart (decision 2026-12-19): a union that bounds as much as the two apart (to
        // the volume's resolution), of solids that touched before the push, met nothing the push swept in. Joined,
        // the weld dragged the other solid's corners by the push and twisted its walls (fuzz hunt bucket
        // 8365c9b4ee: a 1.5e-6 pull of a side beside a solid resting on top; a half cylinder's flat side pushed
        // beside its mirror copy, where the two volumes differ by 1e-13 in rounding).
        const overlapBand = Math.max(pad ** 3, RESOLUTION_REL * Math.abs(apart));
        if (atStart && !(apart - computeSignedVolume(solid) > overlapBand) && touchedAtStart(start ??= atStart(), faceId, other, drill)) {
            solid.fromJSON(trial);
            kept.push(other);
            continue;
        }
        joined++;
    }
    if (joined === 0) return { ...none, declined };
    const rest = split.solids.filter((s) => s !== pushed && (!met.includes(s) || kept.includes(s)));
    putSolidsBack(mesh, split, rest, solid);
    return { joined, declined };
}

/**
 * Did the solid holding `faceId` and the solid `other` (by its face ids)
 * already join into one when fused in `start`, the mesh before the push?
 */
function touchedAtStart(start: HalfEdgeMesh, faceId: string, other: ReadonlySet<string>, drill: ExactCarver): boolean {
    const split = findSolidShells(start);
    const pushed = split.solids.find((s) => s.has(faceId));
    const was = split.solids.find((s) => s !== pushed && [...other].some((id) => s.has(id)));
    if (!pushed || !was) return false;
    const solid = solidPartOf(start, [pushed]);
    return !drill.fuseSolidExactly(solid, solidPartOf(start, [was])) && findSolidShells(solid).solids.length === 1;
}

/**
 * Put `solid` in `mesh` in place of every closed shell of `split` (the
 * mesh's shells) but `rest`, which stay as they are. Open geometry beside
 * them is carried over: a sheet joined to a shell's edge is joined again
 * where `solid` keeps that edge (ADR-110 Q6), as a Boolean carries it.
 * @internal
 */
export function putSolidsBack(
    mesh: HalfEdgeMesh,
    split: ReturnType<typeof findSolidShells>,
    rest: readonly Set<string>[],
    solid: HalfEdgeMesh,
): void {
    const shells = rest.length > 0 ? meshUnionOfParts(solid, [solidPartOf(mesh, rest)]) : solid;
    if (meshStoresRadialRing(mesh)) {
        const ops = requireRadialEdgeOps('putSolidsBack');
        const parts = ops.splitAttachedSheets(mesh);
        mesh.fromJSON(ops.carryAttachedSheets(shells, [parts]).mesh.toJSON());
        return;
    }
    const sketch = split.hasSketch ? sketchPartOf(mesh, split.solids) : null;
    mesh.fromJSON((sketch ? meshUnionOfParts(shells, [sketch]) : shells).toJSON());
}

/**
 * The faces of the closed shell holding `faceId` that meet what its push
 * swept: the box of the face now and `startBox`, its box before. `null`
 * when no closed shell holds the face.
 * @internal
 */
export function facesThePushSwept(mesh: HalfEdgeMesh, faceId: string, startBox: Box3): Set<string> | null {
    const own = closedShellFaces(mesh, faceId);
    return own && facesOfShellInBox(mesh, own, faceId, startBox);
}

/**
 * The faces of the open sheet holding `faceId` that meet what its push
 * swept, as {@link facesThePushSwept} reads them for a closed shell.
 * `null` when the shell holding the face is closed.
 * @internal
 */
export function sheetFacesThePushSwept(mesh: HalfEdgeMesh, faceId: string, startBox: Box3): Set<string> | null {
    const own = shellFaces(mesh, faceId);
    return own && !own.closed ? facesOfShellInBox(mesh, own.faces, faceId, startBox) : null;
}

function facesOfShellInBox(mesh: HalfEdgeMesh, own: ReadonlySet<string>, faceId: string, startBox: Box3): Set<string> {
    const box = shellBox(mesh, new Set([faceId])).union(startBox);
    box.expandByScalar(activeWeldTolerance() * Math.max(1, box.getSize(new Vector3()).length()));
    return new Set(facesMeetingBox(mesh, box).filter((f) => own.has(f.id)).map((f) => f.id));
}
