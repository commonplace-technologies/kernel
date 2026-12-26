/**
 * A constraint's T-split, carried out on the mesh for the arrangement
 * sync's reconcile (`ArrangementSync`, ADR-080 Phase 2).
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { Vector3 } from '../math/linear';
import type { Adoption, ConstraintSplit } from './ArrangementSync';
import { planePointToWorld } from './PlanarClusters';

/**
 * Execute one sanctioned boundary T-split as a paired 3D `splitEdge` and
 * re-map the arrangement children onto the resulting mesh half-edges
 * (ADR-080 Phase 2, third slice). Precondition: run on the still-valid
 * adopted mesh, before the wireframe diff.
 * @internal
 */
export function applyConstraintSplit(mesh: HalfEdgeMesh, ctx: Adoption, split: ConstraintSplit): void {
    const { fragToHe, foreignHalfIds, heToFrag, vidToVertex, vertexToVid, frame } = ctx;
    const heP = fragToHe.get(split.parentFrag);
    if (!heP || !heP.twin) return; // defensive — validate guaranteed presence
    const [va] = ctx.constraintEndpoints.get(split.parentFrag)!;
    // INVARIANT (load-bearing, review):
    // `fragToHe.get(cf)` runs `cf.a → cf.b` with its origin at `va`, AND is
    // the CLUSTER-side half. This holds because `Arrangement2D.insertSegment`
    // labels a single-span fragment's `a` at the FIRST insertion argument
    // (the mesh half's origin — the dominant-axis chain sort places the
    // A-endpoint first regardless of direction sign), and `createFragment`
    // never canonicalizes a/b; so in `adoptFaceCluster` `paIsOrigin` is
    // always true and `heAB = he` (the ingested cluster-side half), never
    // the twin. The `foreignHalfIds` remapping below therefore adds the
    // genuinely-foreign side-wall halves (`childAM.twin`, `childMB.twin`),
    // never a cluster half. A future `insertSegment` sort/canonicalization
    // change that reverses a single-span fragment's orientation would
    // silently poison `foreignHalfIds` — keep this invariant if that code moves.
    // `heP` runs parent.a → parent.b, so its origin sits at `va`, dest at `b`.

    const pm = ctx.arr.vertexPosition(split.splitVid);
    if (!pm) return;
    const world = frame ? planePointToWorld(frame, pm) : new Vector3(pm.x, pm.y, 0);

    // A caller that does NOT pre-split (rectangle tool, imported geometry,
    // a programmatic draw — the line tool's on-edge snap always pre-splits)
    // may have minted a FREE endpoint vertex exactly where the boundary
    // will split. `splitEdge` mints its own vertex M, so the stray free
    // vertex would orphan; drop it first (degree-0 ⇒ safe) and let M be
    // canonical. The chord's foot resolves to M via the arrangement vid.
    const weldTol = Math.max(ctx.arr.weldTolerance(), ctx.planeTol);
    const stray = mesh.findVertexAt(world, weldTol);
    if (stray && stray.halfEdge === null) {
        mesh.spatialIndex.remove(stray.id);
        mesh.vertices.delete(stray.id);
        ctx.vertexToVid.delete(stray.id); // defensive hygiene
    }

    // ADR-080 Phase 3, step 2: on an entangled sketch plane `heP` may be
    // the foreign half (the arrangement keeps the first insertion's
    // orientation, whichever half that was); the pieces are read back by
    // their ends, and the foreign pair follows the parent's foreign half.
    const parentForward = foreignHalfIds.has(heP.id);
    const A = heP.twin.vertex;
    const B = heP.vertex;
    const left = heP.face, right = heP.twin.face;
    const M = mesh.splitEdge(heP, world);
    // (Of an edge's several uses, the parent's own: the one with its faces.)
    const child = (from: Vertex, to: Vertex): HalfEdge => {
        const h = mesh.findHalfEdge(from, to)!;
        return halfEdgesOfEdge(h).find((x) => x.vertex === to && x.face === left && x.twin!.face === right) ?? h;
    };
    const childAM = child(A, M), childMB = child(M, B);
    foreignHalfIds.delete(heP.id);
    foreignHalfIds.delete(heP.twin!.id);
    for (const h of parentForward ? [childAM, childMB] : [childAM.twin!, childMB.twin!]) foreignHalfIds.add(h.id);
    const foreignMA = childAM.twin!;
    const foreignBM = childMB.twin!;

    // Map the new interior vid to M.
    vidToVertex.set(split.splitVid, M);
    vertexToVid.set(M.id, split.splitVid);

    // Drop the parent mapping; map each child to the mesh half running
    // child.a → child.b (foreign or cluster, per its recorded orientation).
    fragToHe.delete(split.parentFrag);
    const live = ctx.arr.allFragments();
    const near = live.find((f) => f.id === split.childNear)!;
    const far = live.find((f) => f.id === split.childFar)!;
    // childNear spans {va, m}; childFar spans {m, vb}.
    // childAM is A→M (origin va, dest m); childMB is M→B (origin m, dest vb).
    fragToHe.set(near.id, near.a === va ? childAM : childAM.twin!);
    fragToHe.set(far.id, far.a === split.splitVid ? childMB : childMB.twin!);
    // Register both mesh half ids of each child.
    heToFrag.set(childAM.id, near.id);
    heToFrag.set(foreignMA.id, near.id);
    heToFrag.set(childMB.id, far.id);
    heToFrag.set(foreignBM.id, far.id);
    // These are now tracked constraint fragments (their foreign side is a
    // side wall) for the rest of the sync's bookkeeping.
    ctx.constraintFragIds.delete(split.parentFrag);
    ctx.constraintFragIds.add(near.id);
    ctx.constraintFragIds.add(far.id);
    ctx.constraintVids.add(split.splitVid);
    ctx.constraintEndpoints.set(near.id, [near.a, near.b]);
    ctx.constraintEndpoints.set(far.id, [far.a, far.b]);
    ctx.constraintEndpoints.delete(split.parentFrag);
}
