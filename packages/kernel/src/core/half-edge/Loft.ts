/**
 * ADR-027 Phase L1 — `loftFaceToProfile`.
 *
 * Skin-between-profiles for the MVP user gesture: take one existing
 * face (Profile A) and a list of target corner positions (Profile B),
 * produce a closed lofted shell with Profile A as the bottom cap,
 * Profile B as the top cap, and N ruled-quad side strips between them.
 *
 * ## Why one face + positions, not two faces
 *
 * The naive approach — author both profiles as faces, then loft N
 * strips between them via `loftBetweenEdges` — runs into
 * `sortEdgesAtVertex`'s slit-face promotion:
 * after the first strip lands, the kernel re-sorts the corner-vertex
 * fan and promotes adjacent boundary half-edges' faces in a way that
 * corrupts subsequent strip lofts. The Phase L1 MVP sidesteps this by
 * not asking the kernel to stitch independent lofts together. Instead,
 * we use `extrudeFace(face, 1e-9)` — which creates the entire strip
 * topology in one atomic kernel call — and then reposition the top
 * vertices to Profile B's coordinates.
 *
 * The result is topologically identical to a true two-face loft:
 *   - N strips (the extrude's sides), surface kind `'ruled'` per ADR-002.
 *   - 1 bottom cap (the original face).
 *   - 1 top cap (the extruded copy, repositioned).
 *
 * If the caller wants a "loft between two existing faces" gesture, they
 * pre-author Face A, capture Face B's positions, delete Face B, and
 * call this function. The deletion + capture pattern is a 2-step
 * caller convention — simpler than threading a second-face parameter
 * through the kernel.
 *
 * ## Future Phase L2+ (per ADR-027)
 *
 * Phase L2: auto-correspondence for different vertex counts (insert
 * virtual vertices on the lower-count profile via `splitEdge`).
 *
 * Phase L4: guide rails (warp the bilinear interpolation along a
 * specified curve).
 *
 * Phase L5: N-profile loft (more than 2 profiles) — `loftFaceThroughProfiles`
 * below. Lofts through a CHAIN of 3+ ordered profiles (the face is profile 0;
 * a list supplies profiles 1..k as position rings) by a
 * "migrate-up chain": each intermediate cap MIGRATES UP to become the next
 * segment's base (exactly as `loftFaceToProfile`'s source face migrates up),
 * so there are NO internal membrane faces at the interior stations and vertex
 * correspondence is GLOBAL BY CONSTRUCTION (the same migrated ring carries
 * through P0→P1→…→Pk, so no twist accumulates and no global-correspondence
 * machinery is needed). v1 caps BOTH ends → a closed solid loft.
 */

import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { reindexMovedVertices } from './ReindexMovedVertices';
import { edgeCurveFromJSON, edgeCurveToJSON, type ArcCurve, type BezierCurve, type EdgeCurve, type EllipseCurve } from './EdgeCurve';
import { setEdgeCurve } from './RadialRingCore';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { topVerticesInProfileOrder } from './ExtrudeCorrespondence';
import { toleranceContext } from '../ToleranceContext';
import { TOLERANCES } from '../math/KernelTolerances';
import { WELD_REL } from '../math/ScaleRelativeTolerance';
import { EXTRUDE_SEED_DISTANCE } from '../math/tolerances/halfEdge';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';

/**
 * Loft a closed shell from one face (Profile A) to a list of target
 * corner positions (Profile B).
 *
 * @param mesh - The host mesh. Mutated in place on success.
 * @param face - Profile A; an existing face in `mesh`. Its outer-loop
 *        winding determines vertex correspondence with `targetPositions`.
 *        Phase L1 MVP requires `face.innerLoops.length === 0`.
 * @param targetPositions - Profile B's corner positions, in the SAME
 *        index order as `face`'s outer-loop walk. Must have
 *        `targetPositions.length === face.outerLoop.length`.
 * @param options.targetCurves - Profile B's edge
 *        curves, entry `i` the edge from `targetPositions[i]` to
 *        `targetPositions[i + 1]` (an arc, an ellipse or a Bézier kind;
 *        `null` or a line for a straight edge). Each side strip is then
 *        ruled between the source edge and that curve, exact. Without it,
 *        a curved source edge is carried to the top only when every
 *        target is the source corner moved by one vector (the curve moved
 *        with it); otherwise the call throws before changing the mesh.
 * @returns An object with:
 *           - `topVertices` — the new top-cap vertices in outer-loop
 *             index order (same length as `targetPositions`).
 *           - `topFace` — the top cap face (created by `extrudeFace`),
 *             repositioned to Profile B's plane.
 *           - `sideFaces` — the N ruled-strip side faces, in outer-
 *             loop index order.
 * @throws If profile lengths mismatch, fewer than 3 corners (a face with a
 *         curved edge may have one or two: a disc, a lens), `face` has
 *         inner loops, a curved source edge has no target curve and the
 *         targets are not a translate of the source, or any side strip would be geometrically
 *         degenerate (coincident adjacent targets, a target coincident
 *         with its paired source, or an otherwise zero-area strip — see
 *         the degenerate-target guard below).
 * @internal
 */
export function loftFaceToProfile(
    mesh: HalfEdgeMesh,
    face: Face,
    targetPositions: ReadonlyArray<Vector3>,
    options: { targetCurves?: ReadonlyArray<EdgeCurve | null> } = {},
): { topVertices: Vertex[]; topFace: Face; sideFaces: Face[] } {
    if (face.innerLoops.length > 0) {
        throw new Error(
            'loftFaceToProfile: Phase L1 MVP does not handle profiles with ' +
            'inner loops (got face with ' + face.innerLoops.length + ' inner ' +
            'loops). Inscribed-hole lofts are a Phase L3+ refinement.',
        );
    }
    const outerVerts = mesh.getFaceVertices(face);
    const outerEdges = outerHalfEdgesFrom(mesh, face, outerVerts);
    const curved = outerEdges.some((h) => h.curve.type !== 'line');
    if (outerVerts.length < (curved ? 1 : 3)) {
        throw new Error(
            `loftFaceToProfile: face has only ${outerVerts.length} corners; ` +
            'need at least 3 for a non-degenerate loft.',
        );
    }
    if (outerVerts.length !== targetPositions.length) {
        throw new Error(
            `loftFaceToProfile: profile vertex counts mismatch (face has ` +
            `${outerVerts.length}, target has ${targetPositions.length}). ` +
            'Phase L1 MVP requires equal vertex counts; Phase L2 will add ' +
            'auto-correspondence via `splitEdge` on the lower-count profile.',
        );
    }

    // ── Degenerate-target guard (a generalization of the earlier
    // `revolveOpenProfile` coincident-vertex guard).
    //
    // `targetPositions` is a LOOSE position array — the kernel does not
    // see it as a `Face` and `validateMesh` is purely TOPOLOGICAL (it has
    // no zero-area-face or coincident-vertex rule). So the only place a
    // degenerate top profile can be rejected is HERE, at the builder entry
    // point, BEFORE `extrudeFace` mutates the mesh.
    //
    // Each side strip `i` is the quad
    //   (sourceA = outerVerts[i],  sourceB = outerVerts[i+1],
    //    targetB = targetPositions[i+1], targetA = targetPositions[i])
    // and `extrudeFace` mints two NEW pillar edges (sourceA→targetA,
    // sourceB→targetB) plus one NEW top-ring edge (targetA→targetB). The
    // source ring is an existing `Face`, so its edges are already non-
    // degenerate (a `Face` cannot carry a zero-length edge) — we only have
    // to validate the geometry the targets introduce:
    //
    //   (a) a NEW top-ring edge collapses to zero length when two ADJACENT
    //       targets coincide → zero-length edge + zero-area strip;
    //   (b) a NEW pillar edge collapses to zero length when a target
    //       coincides with its PAIRED source → the side quad's vertical
    //       edge collapses;
    //   (c) the side quad is otherwise ZERO-AREA (collinear corners, or a
    //       target landing on the NEXT source so the quad has a repeated
    //       corner) — caught by a Newell area-to-perimeter *width* test,
    //       which stays dimensionally a length so it can reuse the same
    //       canonical tolerance with NO new epsilon.
    //
    // We REJECT rather than silently snap/dedup: dedup would change the
    // user's profile behind their back, and the resulting zero-area faces
    // poison normals, tessellation, area, unfold, and the BSP Booleans —
    // none of which `validateMesh` would flag. The check is factored into
    // `assertLoftSegmentNonDegenerate` (below) so the N-profile op
    // (`loftFaceThroughProfiles`) can reuse the IDENTICAL logic on every
    // segment of its chain. Reuses `toleranceContext.linear` (the canonical
    // model-unit point-coincidence threshold per ADR-041) for both the
    // edge-length and the strip-width test.
    assertLoftSegmentNonDegenerate(
        outerVerts.map((v) => v.position),
        targetPositions,
        'loftFaceToProfile',
        outerEdges.map((h) => h.curve.type !== 'line'),
    );

    // The top loop's curves, decided before the mesh
    // changes: the target's own (ruled side strips between each source edge
    // and its target edge), or a curved source edge moved with a translate.
    const topCurves = topLoopCurves(outerVerts, outerEdges, targetPositions, options.targetCurves);

    // Capture the original face's outer-loop twin BEFORE extrudeFace,
    // mirroring the cylinder-authoring pattern in
    // `CylinderInnerLoop.test.ts`. After extrudeFace, the original
    // face migrates UP to become the top cap; the loop where it used
    // to sit becomes a null-face boundary, and
    // `closeBottomFromNullFaceLoop` materializes a fresh bottom cap
    // face from that boundary.
    if (!face.outerLoop) {
        throw new Error(
            'loftFaceToProfile: face has no outerLoop. Cannot construct ' +
            'the swept shell.',
        );
    }
    const baseOuterTwin = face.outerLoop.twin;
    if (!baseOuterTwin) {
        throw new Error(
            'loftFaceToProfile: face\'s outer-loop half-edge has no twin. ' +
            'Mesh topology is corrupted; refuse to construct the loft.',
        );
    }

    // Snapshot face IDs BEFORE extrudeFace so we can collect the
    // newly-authored side faces by ID novelty afterwards (per review). Cheap O(F) scan vs the O(F·N) `includes`
    // shape match it replaces.
    const preExistingFaceIds = new Set(mesh.faces.keys());

    // `extrudeFace` with distance=SEED creates the topology (top cap +
    // pillar verts + side faces) without translating the top vertices
    // meaningfully. Then we manually move each top vertex to the
    // target position.
    //
    // The kernel rejects distance ≤ 1e-12 in the untapered path (ADR-
    // 018 Phase 2 fuzz finding) — use a sub-epsilon seed (1e-9) so
    // the topology lands cleanly. The seed is well below any
    // architectural-scale tolerance and gets overwritten by the
    // target positions below.
    // ADR-083: a seed, not a tolerance — it only has to clear extrudeFace's absolute zero sentinel.
    const SEED = EXTRUDE_SEED_DISTANCE;
    const out: { topFace?: Face; topArcCurves?: Array<ArcCurve | EllipseCurve>; topBezierCurves?: BezierCurve[] } = {};
    const topVertices = mesh.extrudeFace(face, SEED, out);
    if (!out.topFace) {
        throw new Error(
            'loftFaceToProfile: extrudeFace did not produce a top face. ' +
            'This is unexpected for an untapered scale=1 extrude on a ' +
            'face without inner loops; check the kernel API contract.',
        );
    }
    // Close the bottom cap. The base outer-loop twin (captured above)
    // now bounds a null-face loop where the original face used to sit.
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    if (topVertices.length !== targetPositions.length) {
        throw new Error(
            `loftFaceToProfile: extrudeFace returned ${topVertices.length} ` +
            `top vertices but ${targetPositions.length} target positions were ` +
            'supplied. The kernel\'s outer-loop walk and the caller-supplied ' +
            'order are out of sync.',
        );
    }

    // Reposition each top vertex to its target, and give the top loop its
    // curves (the ones `extrudeFace` cloned are the source's, at the
    // source's place).
    for (let i = 0; i < topVertices.length; i++) {
        topVertices[i].position.copy(targetPositions[i]);
    }
    // The moved vertices and their edges too, not only the faces.
    reindexMovedVertices(mesh, new Set(topVertices.map((v) => v.id)));
    const topEdges = outerHalfEdgesFrom(mesh, out.topFace, topVertices);
    for (let i = 0; i < topEdges.length; i++) setEdgeCurve(topEdges[i], topCurves[i]);

    // Refresh the spatial-index entries for the faces whose centroids
    // moved (top cap + every side face). Without this, picking /
    // raycasting / snapping target the OLD centroid positions until
    // some downstream mutation triggers reindex. Per review.
    mesh.reindexFace(out.topFace);
    const sideFaces: Face[] = [];
    for (const f of mesh.faces.values()) {
        if (preExistingFaceIds.has(f.id)) continue;
        if (f === out.topFace) continue;
        // Newly-created face that isn't the top cap → either the
        // bottom cap (just created) or a side strip. The bottom cap
        // shares the SAME corner positions as the original profile —
        // skip it by recognizing any face whose vertices are all in
        // outerVerts. Side strips have a mix of top + base vertices.
        const verts = mesh.getFaceVertices(f);
        const fromBase = verts.filter((v) => outerVerts.includes(v)).length;
        const fromTop = verts.filter((v) => topVertices.includes(v)).length;
        if (fromTop > 0 && fromBase > 0) {
            sideFaces.push(f);
            mesh.reindexFace(f);
        } else if (fromBase === verts.length) {
            // bottom cap — also reindex (vertices haven't moved but
            // outer-loop wiring changed, so the spatial-index cache
            // may be stale).
            mesh.reindexFace(f);
        }
    }

    return { topVertices, topFace: out.topFace, sideFaces };
}

/**
 * Per-segment degenerate-target guard, factored out of `loftFaceToProfile`
 * so the N-profile op (`loftFaceThroughProfiles`) can apply the identical
 * rejection logic to EVERY segment of the chain.
 *
 * Validates one lofted segment from a source ring (`sourcePositions`, an
 * existing non-degenerate ring — either an authored `Face`'s outer loop or a
 * prior station's already-validated target ring) to a target ring
 * (`targetPositions`, a LOOSE position array the kernel never sees as a
 * `Face`). The three rejection cases mirror `loftFaceToProfile`'s inline
 * guard exactly:
 *
 *   (a) a NEW top-ring edge collapses when two ADJACENT targets coincide;
 *   (b) a NEW pillar edge collapses when a target coincides with its PAIRED
 *       source;
 *   (c) the side quad is otherwise ZERO-AREA (collinear corners, or a target
 *       landing on the NEXT source) — caught by a Newell area-to-perimeter
 *       *width* test (dimensionally a length, so it reuses the same canonical
 *       linear tolerance with no new epsilon).
 *
 * Reuses `toleranceContext.linear` (ADR-041 canonical point-coincidence
 * threshold) for both the edge-length and the strip-width test. `segmentLabel`
 * is woven into the thrown message so an N-profile caller can point the user
 * at the offending station (e.g. "station 1→2").
 *
 * @throws If any of (a)/(b)/(c) trips for some corner of the segment.
 */
function assertLoftSegmentNonDegenerate(
    sourcePositions: ReadonlyArray<Vector3>,
    targetPositions: ReadonlyArray<Vector3>,
    segmentLabel: string,
    curvedEdges?: ReadonlyArray<boolean>,
): void {
    const TOL = toleranceContext.linear;
    const n = sourcePositions.length;
    for (let i = 0; i < n; i++) {
        const sourceA = sourcePositions[i];
        const sourceB = sourcePositions[(i + 1) % n];
        const targetA = targetPositions[i];
        const targetB = targetPositions[(i + 1) % n];
        // A curved edge's ends may coincide (a circle's one corner) and its
        // strip is not its chord quad: only the pillar is checked.
        const curvedEdge = curvedEdges?.[i] ?? false;

        // (a) New top-ring edge targetA→targetB.
        if (!curvedEdge && targetA.distanceTo(targetB) <= TOL) {
            throw new Error(
                `${segmentLabel}: target positions ${i} and ${(i + 1) % n} ` +
                'are coincident (within tolerance). Adjacent equal targets ' +
                'collapse the new top-ring edge to zero length and the side ' +
                'strip to zero area; fix the target profile so consecutive ' +
                'corners are distinct.',
            );
        }
        // (b) New pillar edge sourceA→targetA.
        if (sourceA.distanceTo(targetA) <= TOL) {
            throw new Error(
                `${segmentLabel}: target position ${i} coincides with its ` +
                `paired source corner ${i} (within tolerance). The side ` +
                'strip\'s pillar edge would collapse to zero length; offset ' +
                'the target off the source corner so the strip has positive ' +
                'height.',
            );
        }
        // (c) Zero-area side quad. Newell vector around (sourceA, sourceB,
        // targetB, targetA) is twice the signed area times the unit normal;
        // dividing its magnitude by the perimeter yields a characteristic
        // strip WIDTH (a length), comparable to the linear tolerance with no
        // new epsilon. Catches collinear corners and the "target landed on
        // the NEXT source" repeated-corner collapse that (a)/(b) miss.
        const quad = [sourceA, sourceB, targetB, targetA];
        const newell = new Vector3(0, 0, 0);
        let perimeter = 0;
        for (let k = 0; k < 4; k++) {
            const p = quad[k];
            const q = quad[(k + 1) % 4];
            newell.x += (p.y - q.y) * (p.z + q.z);
            newell.y += (p.z - q.z) * (p.x + q.x);
            newell.z += (p.x - q.x) * (p.y + q.y);
            perimeter += p.distanceTo(q);
        }
        const width = perimeter > TOL ? newell.length() / perimeter : 0;
        if (!curvedEdge && width <= TOL) {
            throw new Error(
                `${segmentLabel}: side strip ${i} (between source corners ` +
                `${i}→${(i + 1) % n}) is degenerate — zero area within ` +
                'tolerance (collinear corners, or a target coincident with ' +
                'an adjacent source). A zero-area strip poisons normals and ' +
                'tessellation; fix the target profile.',
            );
        }
    }
}

/**
 * The outer-loop half-edges of `face`, entry `i` the one leaving
 * `verts[i]` (the face's own vertex walk).
 */
function outerHalfEdgesFrom(mesh: HalfEdgeMesh, face: Face, verts: ReadonlyArray<Vertex>): HalfEdge[] {
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    return verts.map((v) => {
        const h = loop.find((x) => x.twin?.vertex === v);
        if (!h) throw new Error('loftFaceToProfile: a profile corner has no outer-loop edge leaving it.');
        return h;
    });
}

const LINE: EdgeCurve = { type: 'line' };

/** A curve kind a top edge may take: one the side strip's ruled surface reads as a rail. */
function isRailCurve(c: EdgeCurve): boolean {
    return c.type === 'line' || c.type === 'arc' || c.type === 'ellipse' || c.type === 'bezier-cubic'
        || c.type === 'rational-bezier-cubic' || c.type === 'bezier-general' || c.type === 'rational-bezier-general';
}

/** `c` moved by `d`: its own copy. */
function translatedCurve(c: EdgeCurve, d: Vector3): EdgeCurve {
    const copy = edgeCurveFromJSON(edgeCurveToJSON(c));
    if (copy.type === 'arc' || copy.type === 'ellipse') copy.center.add(d);
    else if ('controls' in copy) for (const p of copy.controls) (p as Vector3).add(d);
    return copy;
}

/**
 * The curve of each top edge: the target's own
 * (copied), or a translate of the source edge's when every target is its
 * source corner moved by one vector. Throws (the mesh untouched) for a
 * curved source edge with neither.
 */
function topLoopCurves(
    sourceVerts: ReadonlyArray<Vertex>,
    sourceEdges: ReadonlyArray<HalfEdge>,
    targets: ReadonlyArray<Vector3>,
    targetCurves: ReadonlyArray<EdgeCurve | null> | undefined,
): EdgeCurve[] {
    if (targetCurves && targetCurves.length !== targets.length) {
        throw new Error(`loftFaceToProfile: ${targetCurves.length} target curves for ${targets.length} target corners.`);
    }
    const d = targets[0].clone().sub(sourceVerts[0].position);
    const scale = Math.max(1, d.length(), ...sourceVerts.map((v) => v.position.length()));
    const translate = sourceVerts.every((v, i) => targets[i].clone().sub(v.position).distanceTo(d) <= WELD_REL * scale);
    return sourceEdges.map((h, i) => {
        const given = targetCurves?.[i];
        if (given) {
            if (!isRailCurve(given)) {
                throw new Error(`loftFaceToProfile: a '${given.type}' target edge cannot be a loft rail.`);
            }
            return given.type === 'line' ? LINE : edgeCurveFromJSON(edgeCurveToJSON(given));
        }
        if (h.curve.type === 'line') return LINE;
        if (translate && isRailCurve(h.curve)) return translatedCurve(h.curve, d);
        throw new Error(
            `loftFaceToProfile: source edge ${i} is a '${h.curve.type}'; give the target's edge curve ` +
            '(or move every corner by one vector), so the top is not read as the source\'s chord.',
        );
    });
}

/**
 * ADR-027 Phase L5 — N-profile loft kernel op.
 *
 * Loft a closed solid shell THROUGH a chain of 3+ ordered profiles. The
 * `face` is profile 0 (P0); `profilePositionsList` supplies profiles 1..k as
 * position rings, each in the SAME index order as `face`'s outer-loop walk.
 * The result is a single closed shell:
 *
 *   1 bottom cap (P0)  +  Σ over the k segments of N side strips  +  1 top
 *   cap (Pk)
 *
 * with NO internal membrane faces at the interior stations P1..P_{k-1}.
 *
 * ## Approach — a "migrate-up chain"
 *
 * ```
 * extrudeFace(P0) → reposition migrated top ring → P1 → closeBottom   // seal FIRST end only
 * for i in 1..k-1:
 *     extrudeFace(cap_i) → reposition migrated top ring → P_{i+1}      // NO closeBottom
 *     // cap_i MIGRATES UP to become cap_{i+1}; the P_i ring becomes the
 *     // shared interior band between segment i-1 and i — NOT a membrane
 * keep the final cap_k                                                 // capped both ends
 * ```
 *
 * Each `extrudeFace(cap_i, SEED)` authors a whole strip topology atomically
 * (mirroring `loftFaceToProfile`), and `cap_i` MIGRATES UP to become the next
 * segment's base — exactly as `loftFaceToProfile`'s source face migrates up to
 * become the top cap. So the interior stations leave NO membrane faces, and
 * because the SAME migrated ring vertices carry through P0→P1→…→Pk,
 * correspondence is GLOBAL BY CONSTRUCTION: there is no twist accumulation and
 * no global-correspondence machinery is required. The bottom cap is
 * materialized ONCE (after the first segment) from the null-face loop the
 * original face leaves behind; the final cap is simply kept.
 *
 * REQUIRES every profile (P0 included) to have an equal vertex count — the
 * same restriction `loftFaceToProfile` imposes today. Resampling differing
 * profiles to a common count is the TOOL's job (a separate gesture change), not
 * this kernel op's. Like `loftFaceToProfile`, this is a line-edge-only,
 * inner-loop-free MVP.
 *
 * @param mesh - The host mesh. Mutated in place on success.
 * @param face - Profile 0 (P0); an existing line-edge-only face in `mesh` with
 *        no inner loops. Its outer-loop winding fixes the index order every
 *        target ring must follow.
 * @param profilePositionsList - Profiles 1..k as position rings (k ≥ 2, so the
 *        total chain is ≥ 3 profiles). Every ring must have
 *        `ring.length === face.outerLoop.length`. Each ring is in the SAME
 *        index order as `face`'s outer-loop walk. Adjacent rings (and P0→P1)
 *        must form non-degenerate segments per the per-segment guard.
 * @returns An object with:
 *           - `topVertices` — the final top-cap (Pk) vertices in outer-loop
 *             index order.
 *           - `topFace` — the final top cap (Pk), repositioned to the last
 *             ring's coordinates.
 *           - `sideFaces` — every ruled-strip side face across all k segments,
 *             in authoring order (segment 0 first, then segment 1, …).
 *           - `stationVertices` — the migrated ring vertices at each interior
 *             station P1..P_{k-1} followed by Pk, i.e. `stationVertices[s]` is
 *             the ring at profile index `s+1`. Useful for callers that want to
 *             address the interior bands. Length === `profilePositionsList.length`.
 * @throws If `profilePositionsList` has fewer than 2 rings (need 3+ profiles
 *         total), `face` has inner loops or non-line edges, `face` has fewer
 *         than 3 corners, any ring's vertex count mismatches `face`'s, or any
 *         segment is geometrically degenerate (per the per-segment guard).
 *         The pre-flight validation runs BEFORE any mesh mutation, so a
 *         rejected call leaves `mesh` untouched.
 * @internal
 */
export function loftFaceThroughProfiles(
    mesh: HalfEdgeMesh,
    face: Face,
    profilePositionsList: ReadonlyArray<ReadonlyArray<Vector3>>,
): {
    topVertices: Vertex[];
    topFace: Face;
    sideFaces: Face[];
    stationVertices: Vertex[][];
} {
    // ── Pre-flight validation — ALL checks run BEFORE any mesh mutation, so a
    // rejected N-profile call leaves the mesh exactly as it was found.
    if (profilePositionsList.length < 2) {
        throw new Error(
            `loftFaceThroughProfiles: need at least 2 target profile rings ` +
            `(3+ profiles total counting the face); got ` +
            `${profilePositionsList.length}. For a single target ring use ` +
            '`loftFaceToProfile` instead.',
        );
    }
    if (face.innerLoops.length > 0) {
        throw new Error(
            'loftFaceThroughProfiles: does not handle profiles with inner ' +
            `loops (got face with ${face.innerLoops.length} inner loops). ` +
            'Inscribed-hole lofts are a Phase L3+ refinement.',
        );
    }
    const outerVerts = mesh.getFaceVertices(face);
    const n = outerVerts.length;
    if (n < 3) {
        throw new Error(
            `loftFaceThroughProfiles: face has only ${n} corners; need at ` +
            'least 3 for a non-degenerate loft.',
        );
    }
    for (let s = 0; s < profilePositionsList.length; s++) {
        if (profilePositionsList[s].length !== n) {
            throw new Error(
                `loftFaceThroughProfiles: profile vertex counts mismatch ` +
                `(face has ${n}, target profile ${s + 1} has ` +
                `${profilePositionsList[s].length}). All profiles must share ` +
                'an equal vertex count; resampling differing profiles to a ' +
                'common count is the loft TOOL\'s job, not this kernel op\'s.',
            );
        }
    }
    // Line-edge-only restriction (same as `loftFaceToProfile`): repositioning
    // migrated top vertices to arbitrary targets would leave cloned arc/Bezier
    // curve descriptors inconsistent with the new endpoints.
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        if (he.curve.type !== 'line') {
            throw new Error(
                'loftFaceThroughProfiles: profile must have line edges only ' +
                `(got '${he.curve.type}' edge). Arc / Bezier profile-edge ` +
                'support is a follow-up (mirrors the Phase L1b gap in ' +
                '`loftFaceToProfile`).',
            );
        }
    }
    // Per-segment degeneracy: the chain is
    //   P0(source ring) → P1 → P2 → … → Pk.
    // Segment 0 lofts the authored face ring to ring[0]; segment i (i ≥ 1)
    // lofts ring[i-1] to ring[i]. Validate EVERY segment up front (generalizes
    // `loftFaceToProfile`'s single-segment guard to the whole chain) so we
    // never start mutating the mesh on a chain that degenerates midway.
    let prevRing: ReadonlyArray<Vector3> = outerVerts.map((v) => v.position);
    for (let s = 0; s < profilePositionsList.length; s++) {
        assertLoftSegmentNonDegenerate(
            prevRing,
            profilePositionsList[s],
            /* internal */ `loftFaceThroughProfiles segment ${s} (profile ${s}→${s + 1})`,
        );
        prevRing = profilePositionsList[s];
    }

    // ── Mutation — migrate-up chain. Each segment extrudes the CURRENT cap
    // (which migrates up to become the next cap), repositions its migrated top
    // ring to the segment's target, and — for the FIRST segment only — seals
    // the bottom cap from the null-face loop the original face leaves behind.
    const SEED = TOLERANCES.minExtrudeDistance; // sub-epsilon seed; overwritten by the targets below
    const sideFaces: Face[] = [];
    const stationVertices: Vertex[][] = [];

    let currentFace = face;
    let currentProfile: Vertex[] = outerVerts;
    for (let s = 0; s < profilePositionsList.length; s++) {
        const targets = profilePositionsList[s];

        // FIRST segment only: capture the base outer-loop twin BEFORE
        // extrudeFace so we can materialize the bottom cap afterward (the
        // original face migrates UP; the loop where it sat becomes a null-face
        // boundary). Later segments must NOT close a bottom — their base IS the
        // previous segment's migrated cap, a shared interior band, not a free
        // boundary.
        let baseOuterTwin: HalfEdge | null = null;
        if (s === 0) {
            if (!currentFace.outerLoop) {
                throw new Error(
                    'loftFaceThroughProfiles: face has no outerLoop. Cannot ' +
                    'construct the swept shell.',
                );
            }
            baseOuterTwin = currentFace.outerLoop.twin;
            if (!baseOuterTwin) {
                throw new Error(
                    'loftFaceThroughProfiles: face\'s outer-loop half-edge ' +
                    'has no twin. Mesh topology is corrupted; refuse to ' +
                    'construct the loft.',
                );
            }
        }

        // Snapshot face IDs to identify this segment's newly-authored side
        // faces by ID novelty afterward (cheap O(F) scan, the
        // pattern in `loftFaceToProfile`).
        const beforeIds = new Set(mesh.faces.keys());

        const out: { topFace?: Face; topArcCurves?: Array<ArcCurve | EllipseCurve>; topBezierCurves?: BezierCurve[] } = {};
        const sourceVerts = mesh.getFaceVertices(currentFace, 'outer');
        const rawTop = mesh.extrudeFace(currentFace, SEED, out);
        if (!out.topFace) {
            throw new Error(
                `loftFaceThroughProfiles: extrudeFace did not produce a top ` +
                `face at segment ${s}. Unexpected for an untapered scale=1 ` +
                'extrude on a loop without inner loops; check the kernel API ' +
                'contract.',
            );
        }
        if (rawTop.length !== n) {
            throw new Error(
                `loftFaceThroughProfiles: extrudeFace returned ` +
                `${rawTop.length} top vertices at segment ${s} but the ` +
                `profile has ${n} corners. The kernel's outer-loop walk and ` +
                'the caller-supplied order are out of sync.',
            );
        }

        // In PROFILE order: `extrudeFace` returns them in the cap's loop
        // order, which starts one corner further on at every segment
        // (`ExtrudeCorrespondence`).
        const topVertices = topVerticesInProfileOrder(currentProfile, sourceVerts, rawTop, 'loftFaceThroughProfiles');
        currentProfile = topVertices;

        // Materialize the bottom cap from the FIRST segment's null-face loop.
        if (s === 0 && baseOuterTwin) {
            closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        }

        // Reposition each migrated top vertex to this segment's target.
        for (let i = 0; i < n; i++) {
            topVertices[i].position.copy(targets[i]);
        }
        // The moved vertices and their edges too, not only the faces.
        reindexMovedVertices(mesh, new Set(topVertices.map((v) => v.id)));
        stationVertices.push(topVertices);

        // Collect this segment's side faces (new this iter, minus the migrated
        // cap) and reindex them — extrudeFace indexed them with SEED-displaced
        // centroids; we just moved the top ring, so refresh.
        for (const f of mesh.faces.values()) {
            if (beforeIds.has(f.id)) continue;
            if (f === out.topFace) continue;
            // A newly-created non-cap face is either a side strip (mix of base
            // + top vertices) or, for segment 0, the freshly-sealed bottom cap
            // (all base vertices). Only side strips go in `sideFaces`; reindex
            // both since their wiring / centroids changed.
            const verts = mesh.getFaceVertices(f);
            const fromTop = verts.filter((v) => topVertices.includes(v)).length;
            if (fromTop > 0 && fromTop < verts.length) {
                sideFaces.push(f);
            }
            mesh.reindexFace(f);
        }
        mesh.reindexFace(out.topFace);

        // The cap migrates UP to become the next segment's base.
        currentFace = out.topFace;
    }

    // After the final segment, `currentFace` is the kept top cap (Pk) and
    // `stationVertices[last]` is its ring.
    const topFace = currentFace;
    const topVertices = stationVertices[stationVertices.length - 1];
    return { topVertices, topFace, sideFaces, stationVertices };
}
