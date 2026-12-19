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
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { aliasReleaseRatio } from './CarrierAliases';
import { carrierBand } from './CarrierSync';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';

/** One plane a vertex must lie on: `n · p = d`. */
interface Constraint { readonly root: string; readonly n: Vector3; readonly d: number }

/** The face's half-edges, every loop. */
function faceHalfEdges(mesh: HalfEdgeMesh, f: Face): HalfEdge[] {
    return mesh.getFaceHalfEdges(f, 'all');
}

/**
 * The least move `Δ` with `nᵢ · (p + Δ) = dᵢ` for every constraint:
 * `Δ = Σ λᵢ nᵢ`, `G λ = r`, `G` the Gram matrix of the normals and `r` the
 * residuals. `null` when the normals are dependent (planes that do not
 * meet as one point, line or plane).
 */
function leastMove(p: Vector3, cs: readonly Constraint[]): Vector3 | null {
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
 * Put the faces of `mesh`'s alias classes on their class planes. Returns
 * the farthest any vertex moved (0 when none did).
 * @internal
 */
export function snapAliasedFaces(mesh: HalfEdgeMesh): number {
    const t = mesh.records.carriers;
    if (t.empty) return 0;
    const band = carrierBand(mesh);
    const release = band * aliasReleaseRatio();
    // Each face of a class of two or more, and its class plane facing the face's carrier's way.
    const planeOf = new Map<Face, Constraint>();
    let anyOff = false;
    for (const f of mesh.faces.values()) {
        const id = t.ofFace.get(f.id);
        const c = id !== undefined ? t.plane(id) : undefined;
        if (!c || c.ghost || c.alias === undefined) continue;
        const root = t.plane(c.alias);
        if (!root || root.ghost) continue;
        const rn = new Vector3(...root.normal);
        const way = rn.dot(new Vector3(...c.normal)) >= 0 ? 1 : -1;
        if (c !== root && Math.abs(way * c.offset - root.offset) > 0) anyOff = true;
        planeOf.set(f, { root: root.id, n: rn.multiplyScalar(way), d: way * root.offset });
    }
    if (!anyOff) return 0;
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
    const moved = new Set<Vertex>();
    let farthest = 0;
    for (const [v, cs] of planesAt) {
        if (cs.length > 3) continue;
        const delta = leastMove(v.position, cs);
        if (!delta) continue;
        const len = delta.length();
        if (len === 0 || len > release) continue;
        v.position = v.position.clone().add(delta);
        moved.add(v);
        farthest = Math.max(farthest, len);
    }
    if (moved.size === 0) return 0;
    reindex(mesh, moved);
    return farthest;
}

/** The index entries of what moved: the vertices, the edges at them and the faces round those. */
function reindex(mesh: HalfEdgeMesh, moved: ReadonlySet<Vertex>): void {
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

