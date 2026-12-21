/**
 * ADR-043 Phase A — `planar` face-kind invariant-preserving policy.
 *
 * Planar faces (the default — every authoring tool's idle
 * resultant for non-curved geometry) carry two invariants:
 *
 *  - **`planarity`**: every corner vertex sits within
 *    `TOLERANCES.facePlanarity` of the face's fitted plane.
 *  - **`manifold-topology`**: post-edit, the mesh is still strict
 *    manifold (handled by ADR-034 elsewhere; this policy only flags
 *    the planarity invariant).
 *
 * Per ADR-043's planar section:
 *
 *  - Translate corner vertex parallel to face plane → permit
 *    (planarity preserved, no class change).
 *  - Translate corner vertex out of plane → `confirm` with proposals
 *    `auto-triangulate` (split into coplanar tris) and
 *    `convert-to-ruled` (re-tag the face).
 *  - Split-by-edge → permit (both halves stay planar; the inherited
 *    plane is unchanged when vertices are unchanged).
 *  - Split-by-loop → permit (hole adds an inner loop on the same plane).
 *  - Merge-across-edge → permit only if both faces' planes coincide
 *    within `TOLERANCES.facePlanarity`; else `confirm` with proposals
 *    `keep-separate` and `merge-as-ruled`.
 *  - Delete-edge / collapse-edge → permit (face shrinks; planarity is
 *    a class invariant under boundary retraction since vertices stay
 *    coplanar).
 *  - Translate-face / rotate-face → permit (rigid transforms preserve
 *    planarity by construction).
 *  - Translate-edge → analyze as the equivalent translate-vertex on
 *    both endpoints; permit if both stay in plane, else confirm.
 */
import { Vector3 } from '../../math/linear';
import type { Face, HalfEdge, Vertex, HalfEdgeMesh } from '../HalfEdgeMesh';
import type { FaceKindInvariantPolicy, TopologyEdit, EditAnalysis, EditProposal } from '../FaceKindInvariantPolicy';
import { TOLERANCES } from '../../math/KernelTolerances';
import { orient3d } from '../../math/ExactPredicates';
import { scaleFor, facePlanarityBand } from '../../math/ScaleRelativeTolerance';
import { selectExactPlaneTriple, selectWellConditionedTriple } from '../../math/NonDegenerateTriple';
import { edgeOf, edgeStoresRadialRing } from '../RadialRingCore';

/**
 * Compute the face's plane from its outer-loop corners. Returns null
 * when the loop has fewer than three vertices or is collinear.
 *
 * The plane is spanned by a WELL-CONDITIONED corner triple
 * (`selectWellConditionedTriple`: a diameter pair plus the corner
 * farthest from its line), anchored at its first corner. It used to be
 * the first triple clearing the `sin(θ) > 1e-9` walk, which accepts a
 * near-collinear lead whose plane can be steep against the face —
 * `(0,0,0) (1,0,0) (2,0,0.001)` spans `y = 0` under a pentagon in
 * `z ≈ 0`, so in-plane vertex moves were flagged out of plane and a move
 * to `(0.5, 0, -500)` was permitted (ADR-083 §Family 1).
 */
interface FacePlane {
    anchor: Vector3;
    normal: Vector3;
    /**
     * A reference triple for the ADR-083 exact-sign coplanarity escape,
     * present ONLY when every outer-loop corner is exactly coplanar with
     * it (`selectExactPlaneTriple`) — i.e. when its plane is the face's
     * plane, so `orient3d === 0` against it proves a point is on the
     * face's plane. `null` for a face that is not exactly planar: an
     * exact zero against some other corner triple's plane says nothing
     * about the distance from `(anchor, normal)`.
     */
    exactTri: [Vector3, Vector3, Vector3] | null;
    /**
     * The face's operand length scale (outer-loop AABB diagonal), for
     * the ADR-083 scale-relative planarity band. Computed here because
     * the outer-loop vertices are already in hand.
     */
    scale: number;
}

function facePlane(face: Face, mesh: HalfEdgeMesh): FacePlane | null {
    // Triple selection lives in `NonDegenerateTriple.ts` so this policy
    // and `RuledSurface.isEffectivelyPlanar` fit their reference plane the
    // same way.
    const verts = mesh.getFaceVertices(face, 'outer');
    if (verts.length < 3) return null;
    const positions = verts.map((v) => v.position);
    const tri = selectWellConditionedTriple(positions);
    if (tri === null) return null;
    const normal = new Vector3().crossVectors(
        new Vector3().subVectors(tri[1], tri[0]),
        new Vector3().subVectors(tri[2], tri[0]),
    );
    return {
        anchor: tri[0].clone(),
        normal: normal.normalize(),
        exactTri: cloneTriple(selectExactPlaneTriple(positions)),
        scale: scaleFor(positions),
    };
}

function cloneTriple(t: [Vector3, Vector3, Vector3] | null): [Vector3, Vector3, Vector3] | null {
    return t === null ? null : [t[0].clone(), t[1].clone(), t[2].clone()];
}

/** Perpendicular distance from `point` to the plane `(anchor, normal)`. */
function distanceToPlane(point: Vector3, anchor: Vector3, normal: Vector3): number {
    return Math.abs(new Vector3().subVectors(point, anchor).dot(normal));
}

/**
 * Whether `point` lies within the face's planarity tolerance of
 * `plane` (ADR-083, Family 1): on an exactly planar face, a point
 * exactly on the face's plane (`orient3d === 0` against `exactTri`) is
 * planar; otherwise the
 * distance must stay within a scale-relative band proportional to the
 * face's own extent. `dist` is still computed by the caller (it is
 * reported as the violation magnitude), so only the verdict changes.
 */
function withinPlanarityTolerance(point: Vector3, plane: FacePlane, dist: number): boolean {
    const t = plane.exactTri;
    if (t !== null && orient3d(t[0], t[1], t[2], point) === 0) return true;
    return dist <= facePlanarityBand(plane.scale, TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
}

/** Is `vertex` on the face's outer boundary loop? */
function vertexIsCorner(face: Face, vertex: Vertex, mesh: HalfEdgeMesh): boolean {
    const verts = mesh.getFaceVertices(face, 'outer');
    return verts.some((v) => v === vertex);
}

/** Is `edge` on the face's outer boundary loop? */
function edgeOnFace(face: Face, edge: HalfEdge): boolean {
    if (!face.outerLoop) return false;
    let h: HalfEdge = face.outerLoop;
    do {
        if (edgeOf(h) === edgeOf(edge)) return true; // the same edge (ADR-110 phase 2)
        if (!h.next) return false;
        h = h.next;
    } while (h !== face.outerLoop);
    return false;
}

/**
 * Build the standard "auto-triangulate" and "convert-to-ruled"
 * proposals for an out-of-plane translate. Both proposals carry the
 * same original edit shape — Phase B will interpret the proposal id
 * to choose the rewrite (triangulate the face before translating,
 * or re-tag as ruled). For Phase A we surface them as labeled hints.
 */
function outOfPlaneProposals(edit: TopologyEdit): EditProposal[] {
    return [
        { id: 'auto-triangulate', label: 'Auto-triangulate to keep planar', transformedEdit: edit },
        { id: 'convert-to-ruled', label: 'Convert face to ruled surface', transformedEdit: edit },
    ];
}

/**
 * Analyze a `translate-vertex` edit. The face's planarity invariant
 * is broken iff the translated vertex would land farther than
 * `TOLERANCES.facePlanarity` from the face's pre-edit plane. The
 * pre-edit plane is the right reference: we measure where the
 * translated vertex WOULD sit relative to where the face currently
 * sits.
 */
function analyzeTranslateVertex(
    face: Face,
    vertex: Vertex,
    delta: Vector3,
    mesh: HalfEdgeMesh,
    edit: TopologyEdit,
): EditAnalysis {
    // Vertex not incident to this face → no invariant of THIS face is
    // affected by the translate. Permit.
    if (!vertexIsCorner(face, vertex, mesh)) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Vertex is not a corner of this planar face; planarity unaffected.',
        };
    }
    const plane = facePlane(face, mesh);
    if (!plane) {
        // Degenerate face — no plane can be inferred. Defensive: a
        // mesh in this state is already corrupt; permit and let the
        // post-edit validator surface the structural error.
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Face has too few non-collinear vertices to define a plane; planarity check skipped.',
        };
    }
    const newPos = new Vector3().addVectors(vertex.position, delta);
    const dist = distanceToPlane(newPos, plane.anchor, plane.normal);
    if (withinPlanarityTolerance(newPos, plane, dist)) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Vertex translation stays within the face plane.',
        };
    }
    return {
        resultKind: 'planar',
        brokenInvariants: [
            {
                invariant: 'planarity',
                severity: 'warning',
                magnitude: dist,
                detail: `Vertex would sit ${dist.toExponential(3)} world units off the face's plane (tolerance ${TOLERANCES.facePlanarity.toExponential(3)}).`,
            },
        ],
        permitted: 'confirm',
        userExplanation:
            `This translation will move a corner vertex ${dist.toExponential(3)} units out of the face's plane. ` +
            'The face will no longer be planar.',
        proposals: outOfPlaneProposals(edit),
    };
}

/**
 * Analyze a `translate-edge` edit. The two endpoints of a translate-
 * edge gesture both move by the same `delta`; the face's planarity
 * is broken iff EITHER endpoint moves out of plane. We compute the
 * worst-case distance across the two endpoints and produce a single
 * combined analysis.
 */
function analyzeTranslateEdge(
    face: Face,
    edge: HalfEdge,
    delta: Vector3,
    mesh: HalfEdgeMesh,
    edit: TopologyEdit,
): EditAnalysis {
    if (!edgeOnFace(face, edge)) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Edge is not on this face; planarity unaffected.',
        };
    }
    const plane = facePlane(face, mesh);
    if (!plane) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Face has too few non-collinear vertices to define a plane; planarity check skipped.',
        };
    }
    // The "edge" half-edge points TO `edge.vertex`. The origin is the
    // twin's `vertex`. Both endpoints translate by `delta`.
    const origin = edge.twin?.vertex.position;
    const dest = edge.vertex.position;
    if (!origin) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Edge has no twin; planarity check skipped.',
        };
    }
    const newOrigin = new Vector3().addVectors(origin, delta);
    const newDest = new Vector3().addVectors(dest, delta);
    const distOrigin = distanceToPlane(newOrigin, plane.anchor, plane.normal);
    const distDest = distanceToPlane(newDest, plane.anchor, plane.normal);
    const worst = Math.max(distOrigin, distDest);
    if (
        withinPlanarityTolerance(newOrigin, plane, distOrigin) &&
        withinPlanarityTolerance(newDest, plane, distDest)
    ) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Edge translation stays within the face plane.',
        };
    }
    return {
        resultKind: 'planar',
        brokenInvariants: [
            {
                invariant: 'planarity',
                severity: 'warning',
                magnitude: worst,
                detail: `Worst endpoint sits ${worst.toExponential(3)} units off plane (tolerance ${TOLERANCES.facePlanarity.toExponential(3)}).`,
            },
        ],
        permitted: 'confirm',
        userExplanation:
            `This translation will move at least one endpoint ${worst.toExponential(3)} units out of the face's plane.`,
        proposals: outOfPlaneProposals(edit),
    };
}

/**
 * Analyze a `merge-faces-across-edge` edit. The neighbor's surface
 * kind is unknown to this policy (it's the OTHER face's policy that
 * runs); but the planar-side invariant question is "are the two
 * planes coincident within tolerance?" If yes → permit. If no →
 * confirm with a `merge-as-ruled` proposal.
 *
 * We assume `face` is the planar side; the caller's dispatch already
 * routed here through `face.surface.kind === 'planar'`.
 */
function analyzeMergeAcrossEdge(
    face: Face,
    edge: HalfEdge,
    mesh: HalfEdgeMesh,
    edit: TopologyEdit,
): EditAnalysis {
    // The shared edge must be on this face; otherwise the call is
    // ill-formed.
    if (!edgeOnFace(face, edge)) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'reject',
            userExplanation: 'Merge edge is not on this face.',
        };
    }
    // ADR-110 Q3 — an edge another face stands on holds it.
    if (edgeStoresRadialRing(edge)) {
        return { resultKind: 'planar', brokenInvariants: [], permitted: 'reject', userExplanation: 'Another face stands on this edge; the faces either side are not merged while it is there.' };
    }
    const other = edge.face === face ? edge.twin?.face : edge.face;
    if (!other || other === face) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'reject',
            userExplanation: 'Merge edge has no opposite face (boundary edge).',
        };
    }
    const planeA = facePlane(face, mesh);
    const planeB = facePlane(other, mesh);
    if (!planeA || !planeB) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'confirm',
            userExplanation: 'One face is degenerate; merge could produce a malformed face.',
            proposals: [
                { id: 'keep-separate', label: 'Keep separate', transformedEdit: edit },
            ],
        };
    }
    // The two planes are "coincident within tolerance" iff (a) the
    // normals are parallel (dimensionless `1 - |cos θ|` check against
    // `TOLERANCES.normalParallelism`) AND (b) the second anchor sits on
    // the first plane (distance check against `TOLERANCES.facePlanarity`).
    // See ADR-041 for the dimensional discipline.
    const dot = planeA.normal.dot(planeB.normal);
    const parallelMagnitude = 1 - Math.abs(dot); // dimensionless: 0 → exactly parallel
    const anchorDist = distanceToPlane(planeB.anchor, planeA.anchor, planeA.normal);
    const planeMatches =
        parallelMagnitude <= TOLERANCES.normalParallelism &&
        anchorDist <= TOLERANCES.facePlanarity;
    if (planeMatches && other.surface.kind === 'planar') {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Faces are coplanar; merge preserves planarity.',
        };
    }
    // The result kind depends on the proposal selection; default to
    // planar (the keep-separate / re-tag path). If the merge proceeds
    // without re-tagging, the merged face still claims to be planar
    // but is geometrically not — the `planarity` violation is the
    // diagnostic.
    return {
        resultKind: 'planar',
        brokenInvariants: [
            {
                invariant: 'planarity',
                severity: 'warning',
                magnitude: Math.max(parallelMagnitude, anchorDist),
                detail:
                    `Adjacent face's plane offset by ${parallelMagnitude.toExponential(3)} ` +
                    `(parallel residual) / ${anchorDist.toExponential(3)} (anchor distance).`,
            },
        ],
        permitted: 'confirm',
        userExplanation:
            'The two faces are not coplanar; merging would produce a non-planar face.',
        proposals: [
            { id: 'keep-separate', label: 'Keep separate', transformedEdit: edit },
            { id: 'merge-as-ruled', label: 'Merge as ruled surface', transformedEdit: edit },
        ],
    };
}

/**
 * Analyze a `split-face-by-edge` edit. A new edge between two
 * existing corner vertices keeps every corner where it is; both
 * halves inherit the same plane. Planarity is preserved as a class
 * invariant by construction. The only rare counter-case is when the
 * split's chord lies entirely off the plane (cannot happen unless
 * one endpoint is already off-plane, which the validator catches
 * separately).
 */
function analyzeSplitFaceByEdge(face: Face, fromV: Vertex, toV: Vertex, mesh: HalfEdgeMesh): EditAnalysis {
    const plane = facePlane(face, mesh);
    if (!plane) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Face is degenerate; split inherits the malformed state but does not introduce a new planarity violation.',
        };
    }
    // Defensive: confirm both endpoints sit on the face's plane.
    const distFrom = distanceToPlane(fromV.position, plane.anchor, plane.normal);
    const distTo = distanceToPlane(toV.position, plane.anchor, plane.normal);
    const worst = Math.max(distFrom, distTo);
    if (
        withinPlanarityTolerance(fromV.position, plane, distFrom) &&
        withinPlanarityTolerance(toV.position, plane, distTo)
    ) {
        return {
            resultKind: 'planar',
            brokenInvariants: [],
            permitted: 'permit',
            userExplanation: 'Split preserves planarity: both halves inherit the parent plane.',
        };
    }
    // One endpoint is already off-plane (the face is already in a
    // broken state). Surface a confirm so the user notices.
    return {
        resultKind: 'planar',
        brokenInvariants: [
            {
                invariant: 'planarity',
                severity: 'warning',
                magnitude: worst,
                detail: `Split endpoint sits ${worst.toExponential(3)} units off the face's plane.`,
            },
        ],
        permitted: 'confirm',
        userExplanation:
            'One of the split endpoints does not lie on the face plane; the resulting halves would not be planar.',
    };
}

/** @internal */
export const PLANAR_POLICY: FaceKindInvariantPolicy = {
    kind: 'planar',
    analyzeEdit(face: Face, edit: TopologyEdit, mesh: HalfEdgeMesh): EditAnalysis {
        switch (edit.kind) {
            case 'translate-vertex':
                return analyzeTranslateVertex(face, edit.vertex, edit.delta, mesh, edit);
            case 'translate-edge':
                return analyzeTranslateEdge(face, edit.edge, edit.delta, mesh, edit);
            case 'translate-face':
                return {
                    resultKind: 'planar',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Rigid translation preserves planarity by construction.',
                };
            case 'rotate-face':
                return {
                    resultKind: 'planar',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Rigid rotation preserves planarity by construction.',
                };
            case 'split-face-by-edge':
                return analyzeSplitFaceByEdge(face, edit.fromV, edit.toV, mesh);
            case 'split-face-by-loop':
                return {
                    resultKind: 'planar',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Inner loop adds a hole on the same plane; planarity preserved.',
                };
            case 'merge-faces-across-edge':
                return analyzeMergeAcrossEdge(face, edit.edge, mesh, edit);
            case 'delete-edge':
                return {
                    resultKind: 'planar',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Deleting an interior edge reduces the face boundary; planarity preserved.',
                };
            case 'collapse-edge':
                return {
                    resultKind: 'planar',
                    brokenInvariants: [],
                    permitted: 'permit',
                    userExplanation: 'Edge collapse merges two corners; the remaining vertices stay coplanar by construction.',
                };
        }
    },
};
