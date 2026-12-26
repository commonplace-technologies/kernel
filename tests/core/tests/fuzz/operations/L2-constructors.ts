/**
 * ADR-018 Phase 1 — L2 constructor operations.
 *
 * Tool-level building blocks built on top of L1's Euler primitives.
 * `extrudeFace` is the canonical L2 op: takes a face, pushes a copy
 * along its normal at a given distance, joins the two with side
 * faces. Touches the same machinery as the cuboid verb / offset and is
 * a high-leverage target for catching cross-construct interaction
 * bugs.
 *
 * Phase 1 ships `extrudeFace` and `filletEdgePair`. Other L2 ops
 * (`mergeTriangles`, `splitFace`, `cutFace` via Cutter,
 * `punchHole` / `fillHole` per ADR-006) follow in successive PRs as
 * their args surfaces stabilize — each needs its own arbArgs design
 * (cut paths, chord endpoints, hole-loop seeds) and its own canApply
 * gate.
 */
import { edgeOf, edgeStoresRadialRing } from '../../../../../packages/kernel/src/core/half-edge/RadialRingCore';
import { DegenerateFaceNormal } from '../../../../../packages/kernel/src/core/half-edge/DegeneracyErrors';
import * as fc from 'fast-check';
import { TOLERANCES } from '../../../../../packages/kernel/src/core/math/KernelTolerances';
import { railPairScale } from '../../../../../packages/kernel/src/core/math/RailPairScale';
import { scaleFor } from '../../../../../packages/kernel/src/core/math/ScaleRelativeTolerance';
import { ZERO_AREA_REL } from '../../../../../packages/kernel/src/core/half-edge/DegeneracyRules';
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import type { FuzzOp } from '../FuzzOp';
import { filletCorner } from '../../../../../packages/kernel/src/core/half-edge/FilletCorner';
import type { HalfEdge, HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import {
    applySolidEdgeFillet,
    planSolidEdgeFillet,
    readSolidFilletEdge,
} from '../../../../../packages/kernel/src/core/half-edge/SolidEdgeFillet';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../../../../../packages/kernel/src/core/half-edge/CurvedSurfaceBuilders';
import { TrimmedRailOffsetRejection } from '../../../../../packages/kernel/src/core/half-edge/TrimmedRailOffset';

/**
 * `extrudeFace` — extrudes a face by a signed distance along its
 * normal. Requires at least one face.
 *
 * Distance is bounded to a moderate range so the resulting topology
 * stays in the same numeric scale as the [-100, 100] L1 coords; very
 * large extrudes are valid but unhelpful for the fuzzer (they don't
 * stress different code paths than moderate extrudes do, and they
 * shrink-toward-0 well).
 *
 * Refuses ADR-009 developable-bezier faces (the current kernel
 * implementation throws on those — that's not a bug to surface
 * here). The `canApply` filter screens them out; the harness logs
 * skipped ops separately from validator failures.
 * @internal
 */
export const extrudeFaceOp: FuzzOp<{ faceIdx: number; distance: number }> = {
    name: 'extrudeFace',
    layer: 2,
    weight: 2,
    canApply: (mesh) => {
        // At least one face that isn't a developable-bezier (ADR-009
        // F4 follow-up — extruding those is intentionally rejected in
        // the kernel so we shouldn't ask the fuzzer to provoke that).
        for (const face of mesh.faces.values()) {
            if (face.surface.kind !== 'developable-bezier') return true;
        }
        return false;
    },
    arbArgs: fc.record({
        faceIdx: fc.integer({ min: 0, max: 1024 }),
        distance: fc.float({ min: -50, max: 50, noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, { faceIdx, distance }) => {
        const eligible = [];
        for (const face of mesh.faces.values()) {
            if (face.surface.kind !== 'developable-bezier') eligible.push(face);
        }
        if (eligible.length === 0) return;
        const face = eligible[faceIdx % eligible.length];
        // The kernel rejects |distance| < 1e-12 in the untapered path
        // (zero-length pillars confuse the tangent-plane edge sort).
        // Skip silently here — it's a documented kernel posture, not a
        // bug to surface to fast-check. fast-check shrinks `distance`
        // toward 0 and would otherwise hit the throw on every shrink
        // step; the early return keeps the fuzzer focused on real
        // topological issues.
        if (Math.abs(distance) < 1e-12) return;
        // A `trimmed-rail` face is offset along its surface, and its walls
        // are rail pairs between each outline curve and its copy. Below the
        // surface's resolution (`railSurfaceIncidenceRel` of its scale)
        // every ruling of such a wall reads collapsed, a wall of no area:
        // that is the Offset tool's drag seed, topology for the drag to
        // move, not a result, the same posture as the floor above.
        if (face.surface.kind === 'trimmed-rail'
            && Math.abs(distance) <= TOLERANCES.railSurfaceIncidenceRel * railPairScale(face.surface.rails)) return;
        // The same posture for any face: a wall along an edge of length L
        // moved by d has a Newell vector 2·L·|d| long, zero area once that is
        // within `ZERO_AREA_REL` of its extent squared (validator rule 34).
        // A distance that leaves even the face's widest wall so thin is a
        // drag seed, not a result (fuzz hunt bucket 9288e9a557: a triangle
        // 141 long moved 1e-12).
        if (Math.abs(distance) <= ZERO_AREA_REL * scaleFor(mesh.getFaceVertices(face, 'outer').map((v) => v.position))) return;
        const counts = () => `${mesh.vertices.size}/${mesh.halfEdges.size}/${mesh.faces.size}`;
        const before = counts();
        const snapshot = mesh.toJSON();
        const facesBefore = new Set(mesh.faces.keys());
        try {
            mesh.extrudeFace(face, distance);
        } catch (err) {
            // A face with no plane (a wall left 1e-12 thin by an earlier
            // step) is refused before anything changes: an answer,
            // not a fuzz failure.
            if (err instanceof DegenerateFaceNormal) return;
            // A curved face the offset cannot carry (an opening, a raised
            // circle, a reach past its focal line) is refused, typed, with
            // the mesh as it was: an answer, as `makeFaceEdge`'s op reads a
            // `NonManifoldRejection`. A refusal that changed it is a failure.
            if (err instanceof TrimmedRailOffsetRejection && counts() === before) return;
            throw err;
        }
        // `extrudeFace` builds a wall at every edge of the face, whatever
        // lies beside it. Where the face beside an edge lies in the wall's
        // plane on the side the wall goes (any push of a box's face into
        // the box; a push out beside a taller wall), the wall lies on it,
        // facing the other way: a fold (rule 20). That is the raw op's
        // contract, not a defect: Offset's grow detects the laid wall and
        // fuses the segment into the solid instead (`grownFaceLaidOnFace`,
        // `fuseGrownPrism`), and an inward push carves. So such an
        // extrusion is an answer here, the mesh put back (a soak find,
        // which the shrinker had walked down to this floor).
        if (wallsLaidOnNeighbors(mesh, facesBefore)) mesh.fromJSON(snapshot);
    },
};

/**
 * Does a face made since `facesBefore` fold onto a face it shares an edge
 * with (validator rule 20: coplanar across the edge, wound against it)?
 */
function wallsLaidOnNeighbors(mesh: HalfEdgeMesh, facesBefore: ReadonlySet<string>): boolean {
    const fold = /^Faces (\S+) and (\S+): coplanar across half-edge \S+ but wound in opposite directions/;
    return validateMesh(mesh, undefined, { checkCoplanarFold: true }).some((e) => {
        const m = fold.exec(e);
        return !!m && (!facesBefore.has(m[1]) || !facesBefore.has(m[2]));
    });
}

/**
 * `filletEdgePair` — replaces a corner of a face (two adjacent edges
 * meeting at a shared vertex) with a tangent arc edge, through the
 * kernel's `filletCorner` (`FilletCorner.ts`): the
 * same surgery a host's fillet tool and the `tool.arc.fillet` verb
 * run — split each operand edge at a tangent point, add an arc edge
 * between the two new vertices (which routes through `splitFace` when
 * the two new vertices share a face — the path that produced the
 * phantom-face bug), then trim the corner-side wings.
 *
 * Args:
 *   - faceIdx: picks a face (mod count) from those with ≥3 boundary
 *     edges (a triangle has exactly one corner per vertex; smaller
 *     faces don't have meaningful corners to fillet).
 *   - cornerIdx: picks a vertex around the chosen face's outer loop
 *     (mod loop length). The two operand edges are the ones meeting
 *     at that vertex within the face.
 *   - radiusFrac: setback distance as a fraction of the shorter
 *     adjacent edge length, drawn from [0.05, 0.45] so the tangent
 *     points stay strictly interior to both operand edges.
 *
 * Skips silently when the geometry is degenerate (operand edges
 * collinear, chord too small, normal degenerate) — these are
 * legitimate skips, not bugs.
 * @internal
 */
export const filletEdgePairOp: FuzzOp<{
    faceIdx: number;
    cornerIdx: number;
    radiusFrac: number;
}> = {
    name: 'filletEdgePair',
    layer: 2,
    weight: 1,
    canApply: (mesh) => {
        // Need at least one face with a 3+-edge outer loop.
        for (const face of mesh.faces.values()) {
            if (face.surface.kind === 'developable-bezier') continue;
            if (!face.outerLoop) continue;
            let count = 0;
            let h: HalfEdge | null = face.outerLoop;
            const start = face.outerLoop;
            for (let safety = 0; h && safety < 64; safety++) {
                count++;
                const next: HalfEdge | null = h.next;
                if (!next || next === start) break;
                h = next;
            }
            if (count >= 3) return true;
        }
        return false;
    },
    arbArgs: fc.record({
        faceIdx: fc.integer({ min: 0, max: 1024 }),
        cornerIdx: fc.integer({ min: 0, max: 1024 }),
        radiusFrac: fc.float({
            min: Math.fround(0.05),
            max: Math.fround(0.45),
            noNaN: true,
            noDefaultInfinity: true,
        }),
    }),
    apply: (mesh, { faceIdx, cornerIdx, radiusFrac }) => {
        // 1. Pick a face with a walk-able outer loop of ≥3 edges. The
        //    fuzz op's trim path (delete wing twins) only updates the
        //    base face's outer loop; wall faces sharing a wing's twin
        //    end up referencing deleted half-edges and validate dirty.
        //    Restrict to *free* 2D-sketch faces (every outer-loop
        //    twin has face=null) — exercising the operator on
        //    closed-shell faces hits a separate face-loop rewiring
        //    bug (not the coincident-shell refusal) not covered by this fuzz op.
        const eligible: { face: typeof mesh.faces extends Map<string, infer F> ? F : never; loopEdges: HalfEdge[] }[] = [];
        for (const face of mesh.faces.values()) {
            if (face.surface.kind === 'developable-bezier') continue;
            if (!face.outerLoop) continue;
            const loopEdges: HalfEdge[] = [];
            let h: HalfEdge | null = face.outerLoop;
            const start = face.outerLoop;
            let isFree2DSketch = true;
            for (let safety = 0; h && safety < 64; safety++) {
                loopEdges.push(h);
                if (h.twin && h.twin.face !== null) isFree2DSketch = false;
                // ADR-110 phase 3 — the same guard as the tool's: an edge
                // with another use is not a free sketch's.
                if (edgeStoresRadialRing(h)) isFree2DSketch = false;
                const next: HalfEdge | null = h.next;
                if (!next || next === start) break;
                h = next;
            }
            if (loopEdges.length >= 3 && isFree2DSketch) {
                eligible.push({ face, loopEdges });
            }
        }
        if (eligible.length === 0) return;
        const { loopEdges } = eligible[faceIdx % eligible.length];

        // 2. Pick a corner. In a face loop, each consecutive pair of
        //    edges (e_prev, e_curr) shares the vertex `e_prev.vertex`
        //    (= `e_curr.twin.vertex` if well-formed). Walk the loop
        //    and pick by index.
        const eA_prev = loopEdges[cornerIdx % loopEdges.length];
        const eA = eA_prev.next;
        if (!eA) return;
        const cornerVertex = eA_prev.vertex;
        const A = eA_prev.twin?.vertex; // origin of eA_prev
        const B = eA.vertex;             // destination of eA
        if (!A || !B || A === cornerVertex || B === cornerVertex || A === B) return;
        // The setbacks below are measured along straight legs; a point
        // so placed on an arc (an earlier fillet's) is off it, and the
        // split would leave the arc's pieces ending away from it.
        if (eA_prev.curve.type !== 'line' || eA.curve.type !== 'line') return;

        // 3. The setback along each leg, as a fraction of the shorter
        //    leg, read as the radius whose tangent points sit there
        //    (`setback = r / tan(θ/2)`).
        const dirCA = new Vector3().subVectors(A.position, cornerVertex.position);
        const dirCB = new Vector3().subVectors(B.position, cornerVertex.position);
        const lenCA = dirCA.length();
        const lenCB = dirCB.length();
        if (lenCA < 1e-6 || lenCB < 1e-6) return;
        dirCA.divideScalar(lenCA);
        dirCB.divideScalar(lenCB);
        const setback = Math.min(lenCA, lenCB) * radiusFrac;
        if (setback < 1e-6) return;
        const theta = Math.acos(Math.max(-1, Math.min(1, dirCA.dot(dirCB))));
        const radius = setback * Math.tan(theta / 2);
        if (!Number.isFinite(radius) || radius < 1e-6) return;

        // 4. The kernel's corner fillet (verb audit row 17,
        //    `FilletCorner.ts`): the tool's surgery — split each operand
        //    edge at its tangent point, add the arc (through `splitFace`
        //    when the two new vertices share a face, the path that
        //    produced a phantom face), trim the wings. A
        //    degenerate corner or the ADR-034 preflight comes back as a
        //    typed refusal with the mesh untouched: a legitimate skip.
        filletCorner(mesh, eA_prev, eA, radius, { firstSide: A.position.clone(), secondSide: B.position.clone() });
    },
};

/** A straight edge with a different face on each side: a solid's edge candidate. */
function solidEdgeCandidates(mesh: Parameters<FuzzOp['canApply']>[0]): HalfEdge[] {
    const out: HalfEdge[] = [];
    // ADR-110 phase 3 — each edge once over every use (`edgeOf`); a
    // one-use edge keeps the half it always took.
    const seen = new Set<HalfEdge>();
    for (const he of mesh.halfEdges.values()) {
        if (!he.twin) continue;
        if (edgeStoresRadialRing(he)) {
            if (seen.has(edgeOf(he))) continue;
        } else if (he.id > he.twin.id) continue;
        if (he.curve.type !== 'line') continue;
        if (he.face && he.twin.face && he.face !== he.twin.face) {
            seen.add(edgeOf(he));
            out.push(he);
        }
    }
    return out;
}

/**
 * ADR-108 K9 row 3 — `filletSolidEdge`: round an edge of a closed shell
 * (`SolidEdgeFillet.ts`), the case `filletEdgePairOp` skips. Picks a
 * straight edge with a face on each side; the radius is a fraction of the
 * largest that fits, so most draws build and the rest are the kernel's
 * typed refusals (an end that needs a vertex blend, an end face not
 * square, a flat or curved neighbor), which skip.
 * @internal
 */
export const filletSolidEdgeOp: FuzzOp<{ edgeIdx: number; radiusFrac: number }> = {
    name: 'filletSolidEdge',
    layer: 2,
    weight: 1,
    canApply: (mesh) => solidEdgeCandidates(mesh).length > 0,
    arbArgs: fc.record({
        edgeIdx: fc.integer({ min: 0, max: 1024 }),
        radiusFrac: fc.float({
            min: Math.fround(0.05),
            max: Math.fround(0.95),
            noNaN: true,
            noDefaultInfinity: true,
        }),
    }),
    apply: (mesh, { edgeIdx, radiusFrac }) => {
        const candidates = solidEdgeCandidates(mesh);
        if (candidates.length === 0) return;
        const reading = readSolidFilletEdge(mesh, candidates[edgeIdx % candidates.length]);
        if (!reading.ok) return;
        const probe = planSolidEdgeFillet(mesh, reading, reading.maxRadius);
        const sup = !probe.ok && probe.maxRadius !== undefined ? probe.maxRadius : reading.maxRadius;
        const plan = planSolidEdgeFillet(mesh, reading, sup * radiusFrac);
        if (!plan.ok) return;
        applySolidEdgeFillet(mesh, plan);
    },
};

/** @internal */
export const L2_OPS: FuzzOp[] = [extrudeFaceOp as FuzzOp, filletEdgePairOp as FuzzOp, filletSolidEdgeOp as FuzzOp];
