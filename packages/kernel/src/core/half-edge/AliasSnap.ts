/**
 * ADR-310 D3: before a Boolean, the faces of each alias class are put on
 * their class's plane (the eldest carrier's, as the older face keeps its id
 * in a merge), so the Boolean reads a coincidence it decided once as a
 * coincidence still, until the faces part past the release band
 * (`CarrierAliases.ts`).
 *
 * Each vertex of a face in a class of two or more moves the least distance
 * that puts it on every class plane its faces lie in (one plane: its
 * projection; two or three: the nearest point on their meet, solved from
 * the 2 × 2 or 3 × 3 Gram matrix). A vertex whose planes do not meet in a
 * point, line or plane near it, or that would move farther than the
 * release band, stays. Flat faces bounded by straight edges only: a face
 * with a curved edge is left where it is.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { getLinearRel } from './useExactTopology';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { aliasHoldRatio } from './CarrierAliases';
import { carrierBand } from './CarrierSync';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { cornersEffectivelyPlanar } from '../math/NonDegenerateTriple';

/**
 * One plane a vertex must lie on: `n · p = d`.
 * @internal
 */
export interface Constraint { readonly root: string; readonly n: Vector3; readonly d: number }

/** The face's half-edges, every loop. */
function faceHalfEdges(mesh: HalfEdgeMesh, f: Face): HalfEdge[] {
    return mesh.getFaceHalfEdges(f, 'all');
}

/**
 * The least move `Δ` with `nᵢ · (p + Δ) = dᵢ` for every constraint:
 * `Δ = Σ λᵢ nᵢ`, `G λ = r`, `G` the Gram matrix of the normals and `r` the
 * residuals. `null` when the normals are dependent (planes that do not
 * meet as one point, line or plane).
 * @internal
 */
export function leastMove(p: Vector3, cs: readonly Constraint[]): Vector3 | null {
    const k = cs.length;
    const r = cs.map((c) => c.d - c.n.dot(p));
    const g = cs.map((a) => cs.map((b) => a.n.dot(b.n)));
    // Gaussian elimination with partial pivoting on the k × k system.
    const m = g.map((row, i) => [...row, r[i]]);
    for (let col = 0; col < k; col++) {
        let piv = col;
        for (let i = col + 1; i < k; i++) if (Math.abs(m[i][col]) > Math.abs(m[piv][col])) piv = i;
        if (Math.abs(m[piv][col]) < RESOLUTION_REL) return null;
        [m[col], m[piv]] = [m[piv], m[col]];
        for (let i = 0; i < k; i++) {
            if (i === col) continue;
            const f = m[i][col] / m[col][col];
            for (let j = col; j <= k; j++) m[i][j] -= f * m[col][j];
        }
    }
    const out = new Vector3();
    for (let i = 0; i < k; i++) out.add(cs[i].n.clone().multiplyScalar(m[i][k] / m[i][i]));
    return out;
}

/**
 * The gap below which a class member already lies on its class's plane:
 * the resolution of the model's size (`RESOLUTION_REL` where the weld is
 * `LINEAR_REL`), far above rounding and far below the weld. Below it
 * nothing moves, so rounding that differs from one frame to the next
 * (a rigid move of the model) moves nothing in one frame only.
 */
function stillBand(band: number): number {
    return band * (RESOLUTION_REL / getLinearRel());
}

/**
 * Whether some carrier of `mesh`'s alias classes lies off its class's
 * plane by more than rounding ({@link stillBand}), so
 * {@link snapAliasedFaces} has work to do. Within the weld too: a member
 * the move step of a model put nearer its root than the weld must snap
 * as it would where it is held farther, or the Boolean differs by frame.
 * @internal
 */
export function aliasSnapPending(mesh: HalfEdgeMesh): boolean {
    const t = mesh.records.carriers;
    if (t.empty) return false;
    const band = carrierBand(mesh);
    for (const c of t.carriers.values()) {
        if (c.kind !== 'plane' || c.ghost || c.alias === undefined || c.alias === c.id) continue;
        const root = t.plane(c.alias);
        if (!root || root.ghost) continue;
        const way = root.normal[0] * c.normal[0] + root.normal[1] * c.normal[1] + root.normal[2] * c.normal[2] >= 0 ? 1 : -1;
        if (Math.abs(way * c.offset - root.offset) > stillBand(band)) return true;
    }
    return false;
}

/**
 * Put the faces of `mesh`'s alias classes on their class planes. Returns
 * the farthest any vertex moved (0 when none did).
 * @internal
 */
export function snapAliasedFaces(mesh: HalfEdgeMesh): number {
    if (!aliasSnapPending(mesh)) return 0;
    const t = mesh.records.carriers;
    const band = carrierBand(mesh);
    const release = band * aliasHoldRatio();
    const still = stillBand(band);
    // Each face of a class of two or more, and its class plane facing the face's carrier's way.
    const planeOf = new Map<Face, Constraint>();
    for (const f of mesh.faces.values()) {
        const id = t.ofFace.get(f.id);
        const c = id !== undefined ? t.plane(id) : undefined;
        if (!c || c.ghost || c.alias === undefined) continue;
        const root = t.plane(c.alias);
        if (!root || root.ghost) continue;
        const rn = new Vector3(...root.normal);
        const way = rn.dot(new Vector3(...c.normal)) >= 0 ? 1 : -1;
        planeOf.set(f, { root: root.id, n: rn.multiplyScalar(way), d: way * root.offset });
    }
    // Faces with a curved edge stay: moving their ends would leave the curve off them.
    for (const f of [...planeOf.keys()]) if (faceHalfEdges(mesh, f).some((h) => h.curve && h.curve.type !== 'line')) planeOf.delete(f);

    // Each vertex's planes: those of the class faces around it.
    const planesAt = new Map<Vertex, Constraint[]>();
    for (const [f, c] of planeOf) {
        for (const h of faceHalfEdges(mesh, f)) {
            const v = h.vertex;
            const list = planesAt.get(v) ?? [];
            // One plane per class, whichever way its faces face.
            if (!list.some((o) => o.root === c.root)) list.push(c);
            planesAt.set(v, list);
        }
    }
    // An end of a curved edge stays too, whatever face it is on: the curve would be left off it.
    for (const h of mesh.halfEdges.values()) if (h.curve && h.curve.type !== 'line') { planesAt.delete(h.vertex); if (h.twin) planesAt.delete(h.twin.vertex); }
    const shortest = shortestEdges(mesh, planesAt);
    const moves = new Map<Vertex, Vector3>();
    for (const [v, cs] of planesAt) {
        if (cs.length > 3) continue;
        const delta = leastMove(v.position, cs);
        if (!delta) continue;
        const len = delta.length();
        if (len <= still || len > release || len * CRUSH_RATIO >= (shortest.get(v) ?? Infinity)) continue;
        moves.set(v, delta);
    }
    holdFacesTheMovesWouldTwist(mesh, moves);
    let farthest = 0;
    for (const [v, delta] of moves) {
        v.position = v.position.clone().add(delta);
        farthest = Math.max(farthest, delta.length());
    }
    if (moves.size === 0) return 0;
    reindex(mesh, new Set(moves.keys()));
    return farthest;
}

/**
 * Drop from `moves` every move of a face's corners that would leave a
 * flat face off flat: a face whose corners lie in one plane keeps them
 * there, all moved or none. A corner held where it is (by the crush
 * ratio, at a curved edge's end, or past the release band) while its
 * face's other corners went onto the class plane twisted the face by the
 * move, a weld's width over the face's length: a box side a push left a
 * millionth off its neighbor's plane, three corners snapped onto that
 * plane and the fourth held by the millionth-long edge at it, became a
 * twisted quad, no longer paper (fuzz hunt e74f40cac1 and b5f862225b). A
 * face a hold leaves partly moved is read again, until none is.
 */
function holdFacesTheMovesWouldTwist(mesh: HalfEdgeMesh, moves: Map<Vertex, Vector3>): void {
    const around = new Map<Vertex, Face[]>();
    for (const f of mesh.faces.values()) {
        for (const h of faceHalfEdges(mesh, f)) {
            if (!moves.has(h.vertex)) continue;
            const list = around.get(h.vertex) ?? [];
            if (!list.includes(f)) list.push(f);
            around.set(h.vertex, list);
        }
    }
    let changed = true;
    while (changed) {
        changed = false;
        for (const [v, faces] of around) {
            if (!moves.has(v)) continue;
            for (const f of faces) {
                const corners = [...new Set(faceHalfEdges(mesh, f).map((h) => h.vertex))];
                const now = corners.map((c) => c.position);
                if (!cornersEffectivelyPlanar(now)) continue;
                const after = corners.map((c) => { const d = moves.get(c); return d ? c.position.clone().add(d) : c.position; });
                if (cornersEffectivelyPlanar(after)) continue;
                for (const c of corners) moves.delete(c);
                changed = true;
            }
        }
    }
}

/**
 * How many times its move a vertex's shortest edge must be for the vertex
 * to snap. The snap mends drift; it never crushes a feature smaller than
 * the weld (a 0.1 mm block cut from a 300 m site, ADR-126's local
 * tolerance), whose opposite faces the alias pass may class together.
 */
const CRUSH_RATIO = 10;

/** The length of the shortest edge at each vertex of `at`. */
function shortestEdges(mesh: HalfEdgeMesh, at: ReadonlyMap<Vertex, unknown>): Map<Vertex, number> {
    const out = new Map<Vertex, number>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const a = h.twin.vertex, b = h.vertex;
        if (!at.has(a) && !at.has(b)) continue;
        const len = a.position.distanceTo(b.position);
        for (const v of [a, b]) if (at.has(v) && len < (out.get(v) ?? Infinity)) out.set(v, len);
    }
    return out;
}

/**
 * The index entries of what moved: the vertices, the edges at them and the faces round those.
 * @internal
 */
export function reindex(mesh: HalfEdgeMesh, moved: ReadonlySet<Vertex>): void {
    const faces = new Set<Face>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const start = h.twin.vertex, end = h.vertex;
        if (!moved.has(start) && !moved.has(end)) continue;
        mesh.spatialIndex.update({ id: h.id, position: start.position, type: 'edge', start: start.position, end: end.position });
        if (h.face) faces.add(h.face);
    }
    for (const v of moved) mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    for (const f of faces) {
        invalidateFaceSimpleCache(mesh, f);
        mesh.reindexFace(f);
    }
}

