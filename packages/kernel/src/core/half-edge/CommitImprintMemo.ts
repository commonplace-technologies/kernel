/**
 * The bookkeeping of the commit imprint's queue (`CommitImprint.ts`): the
 * pairs of faces already met, and each face's box and plane read once
 * while the face stands as it is.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Box3 } from '../math/CurveSurfaceSolve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { loopEdges } from './FaceOutlineMeasure';
import { paddedCurveBox } from './FaceBounds';
import { flatFaceNormal } from './FaceRegion';

/**
 * The pairs already met, by face (not by a string of the two ids: the scan
 * reads every face for each subject face).
 * @internal
 */
export function metPairs(): { hasMet: (a: Face, b: Face) => boolean; markMet: (a: Face, b: Face) => void } {
    const met = new Map<Face, Set<Face>>();
    return {
        hasMet: (a, b) => met.get(a)?.has(b) ?? false,
        markMet: (a, b) => {
            let m = met.get(a);
            if (!m) met.set(a, (m = new Set()));
            m.add(b);
        },
    };
}

/**
 * Each face's box and plane, read once while the face stands as it is: a
 * face the subject is cut against thousands of times (a finely faceted
 * part, ABC 00067941) is not measured again for each. A face an imprint
 * or a nesting changes is passed to `changed` and measured afresh.
 * @internal
 */
export function faceMeasures(mesh: HalfEdgeMesh, bounds: (mesh: HalfEdgeMesh, f: Face) => Box3 | null): {
    boxOf: (f: Face) => Box3 | null;
    normalOf: (f: Face) => Vector3 | null;
    changed: (faces: Iterable<Face>) => void;
} {
    const boxes = new Map<Face, Box3 | null>();
    const normals = new Map<Face, Vector3 | null>();
    return {
        boxOf: (f) => {
            let b = boxes.get(f);
            if (b === undefined) boxes.set(f, (b = bounds(mesh, f)));
            return b;
        },
        normalOf: (f) => {
            let n = normals.get(f);
            if (n === undefined) normals.set(f, (n = flatFaceNormal(mesh, f)));
            return n;
        },
        changed: (faces) => {
            for (const f of faces) { boxes.delete(f); normals.delete(f); }
        },
    };
}

/**
 * The faces without holes whose outer loops could be copies of a given
 * loop: as many corners, their centroid in the grid cell of the loop's or
 * one beside it. A copy's corners each lie within `tol × max(1, |p|)` of
 * the loop's, so its centroid does too, and a cell that size for the
 * model's farthest point holds every copy. Read once per join pass, not
 * once per face it joins (a part of 83k faces, ABC 00067941). Candidates
 * come in the mesh's face order, the order the scan they replace read;
 * the caller checks each and skips faces removed since.
 * @internal
 */
export function copyCandidates(mesh: HalfEdgeMesh, tol: number): (loop: readonly HalfEdge[]) => Face[] {
    let reach = 1;
    for (const v of mesh.vertices.values()) reach = Math.max(reach, v.position.length());
    const cell = Math.max(tol * reach, Number.MIN_VALUE) * 2;
    const at = (loop: readonly HalfEdge[]): [number, number, number] => {
        let x = 0, y = 0, z = 0;
        for (const h of loop) { x += h.vertex.position.x; y += h.vertex.position.y; z += h.vertex.position.z; }
        const n = Math.max(1, loop.length);
        return [Math.floor(x / n / cell), Math.floor(y / n / cell), Math.floor(z / n / cell)];
    };
    const grid = new Map<string, Array<{ f: Face; i: number }>>();
    let i = 0;
    for (const f of mesh.faces.values()) {
        i++;
        if (f.innerLoops.length > 0) continue;
        const loop = mesh.getFaceHalfEdges(f, 'outer');
        if (loop.length === 0) continue;
        const k = `${loop.length}|${at(loop).join(',')}`;
        const list = grid.get(k);
        if (list) list.push({ f, i }); else grid.set(k, [{ f, i }]);
    }
    return (loop) => {
        const c = at(loop);
        const out: Array<{ f: Face; i: number }> = [];
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            out.push(...(grid.get(`${loop.length}|${c[0] + dx},${c[1] + dy},${c[2] + dz}`) ?? []));
        }
        return out.sort((a, b) => a.i - b.i).map((e) => e.f).filter((f) => mesh.faces.get(f.id) === f);
    };
}

/**
 * Whether two faces are in one shell (connected piece), each shell read
 * once, when a face of it is first asked about: reading `p`'s shell
 * afresh for each face with a copy read the whole piece each time (ABC
 * 00067941, a copy of most of its faces in another shell).
 *
 * The labels hold for the whole join pass. A join removes `p` only where
 * its copy is in `p`'s shell, so no two shells join. Nor does one split:
 * the shell is connected through shared vertices (`getConnectedComponent`),
 * and the faces round `p` stay joined to one another at `p`'s corners,
 * which outlive it, whether or not each is put on the copy's edge
 * (16k refused edge uses in that pass, each of which re-read the shell).
 * @internal
 */
export function shellLabels(mesh: HalfEdgeMesh): { sameShell: (a: Face, b: Face) => boolean } {
    const label = new Map<string, number>();
    let n = 0;
    const of = (f: Face): number => {
        let l = label.get(f.id);
        if (l === undefined) {
            l = n++;
            for (const g of mesh.getConnectedComponent(f.id)) label.set(g, l);
        }
        return l;
    };
    return { sameShell: (a, b) => of(a) === of(b) };
}

/**
 * Where each face the subject took in only by a vertex it moved (a
 * neighbor, not a face the operation made or moved) can have changed: the
 * boxes of its edges at those vertices and of the subject's own faces that
 * meet it there, which span where the edges were and are. Elsewhere it
 * stands where it stood and has met what it meets already, so the queue
 * tries it only against the faces near there: a large exact face beside a
 * pushed facet, touching a thousand facets of its own along its outline
 * (ABC 00062180), was cut against each of them. A neighbor with an edge
 * there whose box is not known keeps its whole box (it has no entry), and
 * so does a face whose every vertex moved: it was moved, not stretched,
 * and a curved face's interior moves with it beyond the box of its edges
 * (a dome lowered through a small plate crosses it only inside). Only a
 * flat face or a trimmed patch has a reach: their surfaces are held, not
 * made from their edges, so a stretched one stays put inside. A face whose
 * surface is made from its edges (a ruled wall between a moved edge and a
 * fixed one) changes inside too, and keeps its whole box.
 * @internal
 */
export function neighborReach(
    mesh: HalfEdgeMesh, faces: readonly Face[], madeIds: ReadonlySet<string>, movedVertices: ReadonlySet<Vertex>, boxOf: (f: Face) => Box3 | null,
): Map<Face, Box3> {
    const out = new Map<Face, Box3>();
    const moved = new Set([...movedVertices].map((v) => v.id));
    const loop = (f: Face): readonly HalfEdge[] => loopEdges(mesh, f), edgeBox = (h: HalfEdge) => paddedCurveBox(h, 0);
    const made = faces.filter((f) => madeIds.has(f.id));
    const madeAt = new Map<string, Face[]>();
    for (const f of made) for (const h of loop(f)) if (moved.has(h.vertex.id)) {
        let at = madeAt.get(h.vertex.id);
        if (!at) madeAt.set(h.vertex.id, (at = []));
        if (!at.includes(f)) at.push(f);
    }
    next: for (const f of faces) {
        if (madeIds.has(f.id) || !HELD_SURFACES.has(f.surface.kind) || loop(f).every((h) => moved.has(h.vertex.id))) continue;
        const box: Box3 = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
        const grow = (lo: ArrayLike<number>, hi: ArrayLike<number>): void => {
            for (let i = 0; i < 3; i++) { box.lo[i] = Math.min(box.lo[i], lo[i]); box.hi[i] = Math.max(box.hi[i], hi[i]); }
        };
        for (const h of loop(f)) {
            const ends = [h.vertex.id, h.twin?.vertex.id].filter((id): id is string => id !== undefined && moved.has(id));
            if (ends.length === 0) continue;
            const b = edgeBox(h);
            if (!b) continue next;
            grow(b, b.subarray(3));
            for (const id of ends) for (const g of madeAt.get(id) ?? []) {
                const gb = boxOf(g);
                if (!gb) continue next;
                grow(gb.lo, gb.hi);
            }
        }
        if (box.lo[0] <= box.hi[0]) out.set(f, box);
    }
    return out;
}

/** The surface kinds held apart from a face's edges ({@link neighborReach}). */
const HELD_SURFACES: ReadonlySet<string> = new Set(['planar', 'trimmed-patch']);
