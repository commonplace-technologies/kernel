/**
 * ADR-101 Phase 2 — one plane for rims whose planes the wall's corner
 * solve reads as one. Moved out of `OffsetWall.ts` (file-size cap).
 *
 * Each rim of a wall lies in a plane: its unselected neighbor's, or one
 * square to the selected face. At a corner, `solvePlaneVertex` merges two
 * rim planes whose normals agree within `planeResolveAgreement` and keeps
 * the first. Two rims that meet at a corner in planes a hair apart (a
 * welded T-junction: a box's side and the side of a box set beside it,
 * tilted by the weld) then put that corner's copy in one plane, while the
 * other end of the second rim is solved in its own. That rim's four
 * corners are off one plane by the wall's thickness times the angle
 * between the two: a twisted quad, which is not paper.
 *
 * So the rims are grouped as the corner solve groups them, across shared
 * corners (union-find), and every rim of a group is given one plane: the
 * plane of the group's longest rim edge. Each rim keeps its corner (the
 * plane's offset is the corner's own), so a rim along a straight run
 * stays flat, and no corner moves past the agreement the solve already
 * allows.
 */
import type { HalfEdge, Vertex } from './HalfEdgeMesh';
import type { PlaneRate } from './PlaneResolve';
import { TOLERANCES } from '../math/KernelTolerances';

/** Two unit normals closer than this (`1 − |cos|`) are one plane to the corner solve. */
const SAME_PLANE = TOLERANCES.planeResolveAgreement;

/** A flat rim plane at one end of a boundary edge. */
interface RimEnd { he: HalfEdge; v: Vertex; plane: PlaneRate; length: number }

/**
 * The wall's flat rim planes as the planner reads them, snapped to one
 * plane per group that the corner solve would merge.
 * @internal
 */
export class RimPlanes {
    private readonly ends: RimEnd[] = [];

    /** Record `planes`, the rim along `he` at its end `v`, and return them. Only a single flat plane is grouped. */
    add(he: HalfEdge, v: Vertex, planes: PlaneRate[], flat: boolean): PlaneRate[] {
        if (flat && planes.length === 1) {
            this.ends.push({ he, v, plane: planes[0], length: he.vertex.position.distanceTo(he.twin!.vertex.position) });
        }
        return planes;
    }

    /** Give every rim of a group the normal of its longest edge's rim. */
    snap(): void {
        const n = this.ends.length;
        const parent = Array.from({ length: n }, (_, i) => i);
        const find = (i: number): number => {
            while (parent[i] !== i) i = parent[i] = parent[parent[i]];
            return i;
        };
        const same = (a: RimEnd, b: RimEnd) => 1 - Math.abs(a.plane.normal.dot(b.plane.normal)) <= SAME_PLANE;
        // Two ends of one rim, or two rims at one corner, in what the solve reads as one plane.
        const byEdge = new Map<HalfEdge, number>();
        const byVertex = new Map<Vertex, number[]>();
        for (let i = 0; i < n; i++) {
            const e = this.ends[i];
            const at = byVertex.get(e.v) ?? [];
            for (const j of [byEdge.get(e.he), ...at]) {
                if (j !== undefined && same(e, this.ends[j])) parent[find(i)] = find(j);
            }
            byEdge.set(e.he, i);
            at.push(i);
            byVertex.set(e.v, at);
        }
        const longest = new Map<number, RimEnd>();
        for (let i = 0; i < n; i++) {
            const root = find(i);
            const best = longest.get(root);
            if (!best || this.ends[i].length > best.length) longest.set(root, this.ends[i]);
        }
        for (let i = 0; i < n; i++) {
            const e = this.ends[i];
            const rep = longest.get(find(i))!;
            // A chain of near planes can drift: snap only an end the representative still agrees with.
            if (rep === e || !same(e, rep)) continue;
            const sign = e.plane.normal.dot(rep.plane.normal) < 0 ? -1 : 1;
            e.plane.normal = rep.plane.normal.clone().multiplyScalar(sign);
        }
    }
}
