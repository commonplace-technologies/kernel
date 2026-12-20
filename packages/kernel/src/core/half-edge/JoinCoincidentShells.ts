/**
 * Join closed shells on the edges a model held joined before an operation
 * (ADR-110): shells drawn onto one edge that a Boolean took apart to cut.
 * Moved out of `RadialEdgeOps.ts`, whose `joinOverlap` it calls through
 * the registered radial edge operations (`false` when they have not loaded).
 *
 * @module
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { radialEdgeOpsOrNull } from './RadialRingCore';
import { joinScale } from './TouchBand';

/** Every half-edge leaving `v`, read off the mesh (every fan). */
function leaving(mesh: HalfEdgeMesh, v: Vertex): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) if (h.twin?.vertex === v) out.push(h);
    return out;
}

/** An exact key for a point. */
const pointKey = (p: Vector3): string => `${p.x},${p.y},${p.z}`;

/** Whether `p` lies on the segment `a → b`, within `tol`. */
function onSegment(a: Vector3, b: Vector3, p: Vector3, tol: number): boolean {
    const d = b.clone().sub(a);
    const len2 = d.lengthSq();
    const t = len2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(d) / len2)) : 0;
    return a.clone().addScaledVector(d, t).distanceTo(p) <= tol;
}

/**
 * ADR-110 — join closed shells where they share an edge the model held
 * joined before an operation: each shell holds its own copy of the edge,
 * on its own copies of the edge's ends (`SharedEdgeSoup.separateSharedEdges`;
 * the exact Boolean's sew). Each pair of straight edges leaving two such
 * copies the same way, or of arcs on one circle, is joined along the
 * stretch they share (`RadialEdgeOps.joinOverlap`): two uses of one edge.
 *
 * Only edges on one of the segments `along` are joined, and only copies
 * at points on one: a Boolean keeps solids that merely touch along an
 * edge apart (decided 2026-12-19, amending ADR-110), and joins again only
 * the edges its operands already shared (a shell drawn onto an edge).
 * Returns `false` when a point on `along` still has two vertices
 * afterwards (a join was refused); the mesh is then as the joins left it.
 *
 * @internal
 */
export function joinCoincidentShells(mesh: HalfEdgeMesh, along: ReadonlyArray<readonly [Vector3, Vector3]>): boolean {
    if (along.length === 0) return true;
    const ops = radialEdgeOpsOrNull();
    if (!ops) return false;
    const scaleOf = (p: Vector3) => joinScale(0, p);
    const onAlong = (p: Vector3): boolean => along.some(([a, b]) => onSegment(a, b, p, TOLERANCES.radialJoinRel * scaleOf(p)));
    for (let guard = 0; guard < 4 * mesh.vertices.size + 4; guard++) {
        const byPoint = new Map<string, Vertex[]>();
        for (const v of mesh.vertices.values()) {
            if (!onAlong(v.position)) continue;
            const k = pointKey(v.position);
            const list = byPoint.get(k);
            if (list) list.push(v);
            else byPoint.set(k, [v]);
        }
        const groups = [...byPoint.values()].filter((g) => g.length > 1);
        if (groups.length === 0) return true;
        let joined = false;
        search: for (const g of groups) {
            const scale = joinScale(0, g[0].position);
            for (let i = 0; i < g.length; i++) {
                for (let j = 0; j < g.length; j++) {
                    if (i === j) continue;
                    for (const e of leaving(mesh, g[i])) {
                        if ((e.curve.type !== 'line' && e.curve.type !== 'arc') || !e.face || !e.twin?.face) continue;
                        if (!onAlong(e.vertex.position.clone().add(g[i].position).multiplyScalar(0.5))) continue;
                        const de = e.vertex.position.clone().sub(g[i].position).normalize();
                        for (const f of leaving(mesh, g[j])) {
                            if (f.curve.type !== e.curve.type || (!f.face && !f.twin?.face)) continue;
                            const df = f.vertex.position.clone().sub(g[j].position).normalize();
                            if (e.curve.type === 'line' && de.dot(df) < 1 - TOLERANCES.tangentParallelism) continue;
                            const tol = TOLERANCES.radialJoinRel * Math.max(scale, e.vertex.position.distanceTo(g[i].position));
                            if (ops.joinOverlap(mesh, e, f, tol)) { joined = true; break search; }
                        }
                    }
                }
            }
        }
        if (!joined) return false;
    }
    return false;
}
