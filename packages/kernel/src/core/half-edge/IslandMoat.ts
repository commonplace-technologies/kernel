/**
 * The composer's carve of a flat face with something standing in it, on a
 * part with only flat faces: the cutter is the sweep of the face's outline
 * with the sweep of every island (an inner loop that something stands on:
 * a pin, a boss) taken out of it, so the push leaves a moat around the
 * island and the ground beneath it. The outline's sweep alone cut the
 * island loose from beneath. `ExactCarve.ts` does the same for the exact
 * carve on a part with curved faces.
 */
import { Vector3, type Matrix4 } from '../math/linear';
import { addPolygonPrismShell } from './CuboidBuilder';
import { ISLAND_OVERHANG, standingLoops } from './ExactCarve';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { composePolyhedralSyncIfReady } from './LiveComposer';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { computeSignedVolume } from './MeshValidator';
import { findSolidShells, solidPartOf } from './DisjointShells';

/**
 * The outlines of the islands standing in flat `face`, each densified and
 * walked as an outer loop walks its outline (its Newell normal is the
 * face's).
 * @internal
 */
export function islandOutlines(host: HalfEdgeMesh, face: Face): Vector3[][] {
    return standingLoops(host, face).map((k) => densifiedLoop(host, host.getFaceEdges(face, k).map((h) => h.twin!).reverse()));
}

/**
 * The sweep of a face's outline as a cutter, `cutter`, with the sweep of
 * each of `islands` taken out of it. The sweep goes `sweep` along `nn`
 * times `sign`, from `lift` off the face's plane, slanted by `slantPerUnit`
 * per unit of travel, as the cutter's own; each island's sweep reaches a
 * little past both of its ends, so none of its caps lies in one of
 * `cutter`'s. Throws when the composer cannot take them out; `cutter`
 * itself before the composer has loaded (the carve then refuses).
 * @internal
 */
export function moatAroundIslands(
    cutter: HalfEdgeMesh,
    islands: readonly Vector3[][],
    sweep: { nn: Vector3; sign: number; length: number; lift: number; slantPerUnit: Vector3 },
    frame: Matrix4 | undefined,
): HalfEdgeMesh {
    const { nn, sign, length, lift, slantPerUnit } = sweep;
    const over = length * ISLAND_OVERHANG;
    // Travel τ along sign·nn from the face's plane puts an outline point q at q + sign·nn·τ + slantPerUnit·τ.
    const at = (q: Vector3, tau: number) => q.clone().addScaledVector(nn, sign * tau).addScaledVector(slantPerUnit, tau);
    const out = new HalfEdgeMesh();
    for (const loop of islands) {
        const start = loop.map((q) => at(q, -lift - over));
        const before = new Set(out.vertices.keys());
        addPolygonPrismShell(out, start, sign * (length + 2 * over));
        if (slantPerUnit.lengthSq() > 0) {
            // The far cap (every vertex the prism added off its start plane) takes the slant of its travel.
            for (const [id, v] of out.vertices) {
                if (!before.has(id) && Math.abs(v.position.clone().sub(start[0]).dot(nn)) > length / 2) v.position.addScaledVector(slantPerUnit, length + 2 * over);
            }
        }
    }
    const composed = composePolyhedralSyncIfReady(cutter, out, undefined, frame);
    if (!composed) return cutter; // the composer has not loaded: the carve itself says so
    const moated = composed.mesh;
    if (!moated) throw new Error('the moat around what stands on the face could not be cut from the sweep');
    for (const f of moated.faces.values()) if (f.kind === 'interior') f.kind = undefined;
    return moated;
}

/**
 * Is nothing of `mesh` left behind the plane through `origin` facing `n`
 * (plan 101 Q8: the push went through the solid behind the face)? Also
 * when what is left bounds no volume: slivers the composer's rounding
 * leaves where the whole slab went (Thingi10K 42734, a plate pushed in
 * past its thickness, left faces lying on each other, volume about −1e-5
 * of a 94-unit plate).
 *
 * `within`: the model's other solids before the push, each as its face
 * ids. A shell of `mesh` that is one of them as it was, every face kept and
 * none added, is not read: a solid the push did not touch is not what it
 * left (a solid beside the face's plane read as something left behind it,
 * and a push through a whole prism emptied it where the same push on its
 * other side was refused). A shell the carve changed is read, a solid
 * overlapping the pushed one included (a soup's parts, which the composer
 * may unite and rename). No shell read: the pushed solid went.
 * @internal
 */
export function nothingBehind(
    mesh: HalfEdgeMesh, origin: Vector3, n: Vector3,
    within?: readonly ReadonlySet<string>[],
): boolean {
    if (within) {
        const solids = findSolidShells(mesh).solids;
        const untouched = (s: ReadonlySet<string>) => within.some((o) => o.size === s.size && [...s].every((id) => o.has(id)));
        const read = solids.filter((s) => !untouched(s));
        if (read.length === 0) return true;
        if (read.length < solids.length) mesh = solidPartOf(mesh, read);
    }
    const box = mesh.boundingBox();
    const diagonal = box ? box.max.clone().sub(box.min).length() : 1;
    const tol = APPROXIMATION_REL * diagonal;
    if (Math.abs(computeSignedVolume(mesh)) <= APPROXIMATION_REL * diagonal ** 3) return true;
    return ![...mesh.vertices.values()].some((v) => v.position.clone().sub(origin).dot(n) < -tol);
}

/**
 * `loop` (each half-edge walked from its twin's vertex to its own) as a
 * polygon, its curved edges densified to the render chord budget, as
 * `densifiedOuterBoundary` densifies a face's outline.
 */
function densifiedLoop(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): Vector3[] {
    const pts: Vector3[] = [];
    for (const he of loop) {
        if (he.curve.type === 'line') {
            pts.push(he.vertex.position.clone());
            continue;
        }
        const samples = tessellateHalfEdge(he, deviationOf(he), mesh);
        if (samples.length === 1) pts.push(samples[0].clone());
        for (let i = 1; i < samples.length; i++) pts.push(samples[i].clone());
    }
    return pts;
}
