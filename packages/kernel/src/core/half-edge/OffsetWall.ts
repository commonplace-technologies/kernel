/**
 * ADR-101 Phase 2 — the wall: a face set's parallel copy, joined to the
 * original.
 *
 * Offset keeps the original (ADR-101 D4). The selected faces stay where
 * they are; a copy of them is made at one signed distance, each copy
 * plane parallel to its face, mitered where the faces meet; and the two
 * are joined by a rim along the boundary of the selection. What lies
 * between is the result:
 *
 *  - **an open sheet** (sketch faces, a folded strip) becomes a slab —
 *    Thicken;
 *  - **some faces of a closed solid** become a wall behind them; the
 *    unselected faces of that solid are removed (open), and the wall ends
 *    flush with the planes they lay in — Shell with openings;
 *  - **every face of a closed solid** gets the copy as a second shell —
 *    the sealed hollow.
 *
 * A negative distance builds the copy behind the faces (inward on a
 * solid: the outer dimensions hold); a positive one in front of them
 * (outward: the inner dimensions hold).
 *
 * Kernel-native: the copy's corners come from the plane solve
 * (`PlaneResolve.solvePlaneVertex`), with the rim planes held, and the
 * topology is built directly. There is no Boolean, so nothing depends on
 * the compositor being loaded and the result does not vary with the
 * frame. The originals keep their ids.
 *
 * Scope: flat faces whose edges are straight or arcs (holes and embedded
 * wires are copied with their face), and right circular cylinders and
 * cones (`PlaneResolveFrames.ts`); since ADR-028 R4 slice 6 also a cone's
 * tip (its apex moves along the axis) and a piece of a sphere or torus,
 * whose copy is the same piece offset, exactly (the walls a Revolve makes
 * of a straight or circle-arc profile edge). A rim along an arc is a curved band, or
 * a flat ring sector; along a full circle with a flat rim it is a ring
 * with a hole, and no seam.
 *
 * Full circles: an edge that is one whole circle has no direction of its
 * own in this kernel; it is read from what the circle bounds
 * (`selfLoopArcForward`), and that reading is wrong for a cavity. Where
 * the copy's circle would be misread (the sealed hollow of a cylinder
 * drawn as one circle), the copy's circle is built as two half circles
 * and its wall as two halves, whose direction is in the topology. The
 * few arrangements neither reading covers are refused `full-circle`.
 *
 * Refusals are typed {@link PlaneResolveRejection}s and leave the mesh
 * untouched.
 */
import { poleFaceSurface } from './RevolvePoleFaces';
import { buildRevolvedHollow, planRevolvedHollow, revolvedHollowSegments, type RevolvedHollowPlan } from './RevolvedHollow';
import { writeRingAroundFaces } from './VertexRing';
import { keepWalkThroughCurve, storeSenseLike } from './SelfLoopSense';
import { selfLoopArcForward } from './EdgeTessellation';
import { Matrix4, Vector3 } from '../math/linear';
import { carryCurve } from '../math/CarryCurve';
import { newEntityId } from './EntityId';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { makeQuadRuledSurface } from './FaceSurface';
import { reverseFaceWindingByComponent } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { TOLERANCES } from '../math/KernelTolerances';
import { isArc, type ArcCurve } from './EdgeCurve';
import {
    arcAt,
    reversePatchU,
    arcSegmentsAt,
    frameNormalAt,
    framePlanesAt,
    patchFacesLoop,
    tubeSurfaceAt,
    type FaceFrame,
    type PlaneMoveArc,
} from './PlaneResolveFrames';
import {
    PlaneResolveRejection,
    faceFrames,
    facesAroundVertex,
    planArcs,
    planeNormals,
    planeMoveLimitAt,
    planeMoveVertexAt,
    edgeIn,
    planCornerSplit,
    planeMoveLimitsWithSplits,
    solvePlaneVertex,
    type PlaneMoveLimit,
    type PlaneMoveSplit,
    type PlaneMoveVertex,
    type PlaneRate,
} from './PlaneResolve';
import { withArcLimits, withPathLimits, withRingLimits } from './PlaneResolveLimits';
import { facingWallLimits } from './OffsetWallLimits';
import { planCornerPath, type CornerPath } from './PlaneResolvePaths';
import { collectVertexFans, facesAroundEdge, isRingCorruption, setEdgeCurve, edgeStoresRadialRing, halfEdgesOfEdge } from './RadialRingCore';
import { newFace } from './KernelJournal';
import { developableOrShifted } from './OffsetWallShift';
import { halveCircles } from './OffsetWallHalves';
import { FlushTwists, refitThickness, wallTwistOf, type WallTwist } from './OffsetWallTwist';
import { buildDevelopableSheetWall } from './OffsetWallDevelopable';
import { RimPlanes } from './OffsetWallRims';

/** Two unit normals closer than this (`1 − |cos|`) are one plane. */
const SAME_PLANE = TOLERANCES.planeResolveAgreement;

/**
 * A planned wall. Valid for the mesh as it was when planned.
 * @internal
 */
export interface OffsetWallPlan {
    /** The selected faces: one side of the wall. */
    readonly faces: readonly Face[];
    /** Every vertex of the selected faces, with its copy's displacement per unit distance. */
    readonly vertices: readonly PlaneMoveVertex[];
    /** Every arc edge of the selected faces, with how its copy's center and radius change per unit distance. */
    readonly arcs: readonly PlaneMoveArc[];
    /**
     * Boundary edges that are one full circle whose rim is flat: the rim
     * there is a ring (the circle and its copy, one the hole of the
     * other), with no seam.
     */
    readonly rings: readonly HalfEdge[];
    /**
     * Full circles between two selected faces whose copy is built as two
     * half circles (the half-edge on the cylinder or cone's side).
     */
    readonly halved: readonly HalfEdge[];
    /**
     * Corners whose copy must become two (four selected faces that would
     * not stay at one point). The original corner is untouched; the copy
     * gains a vertex and an edge there.
     */
    readonly splits: readonly PlaneMoveSplit[];
    /** The boundary of the selection: half-edges on selected faces whose other side is not selected. */
    readonly boundary: readonly HalfEdge[];
    /** Unselected faces of the same closed solid: removed when the wall is built. */
    readonly removed: readonly Face[];
    /** The nearest distance below zero at which the copy degenerates, or `null`. */
    readonly min: PlaneMoveLimit | null;
    /** The nearest distance above zero at which the copy degenerates, or `null`. */
    readonly max: PlaneMoveLimit | null;
    /**
     * Decision 2026-11-19 — set on a twisted sheet's shifted copy
     * (`OffsetWallShift.ts`): the unit shift every vertex and curve moves
     * by, and the range over the sheet of the cosine of its lean to it
     * (the wall is `|d|·lean` thick, measured square to the sheet).
     */
    readonly shift?: Vector3;
    readonly lean?: { readonly min: number; readonly max: number };
    /** ADR-113 D4 — twisted quads whose copies are re-fitted through their corners (`OffsetWallTwist.ts`). */
    readonly refit?: readonly Face[];
    /** The re-fit reading itself: its arcs' copies (`WallTwist.arcAt`). */
    readonly twist?: WallTwist;
    /** Set when the wall ends flush with an unselected twisted quad (`FlushTwists`). */
    readonly flush?: FlushTwists;
    /**
     * Set when the selection is a whole solid of
     * revolution whose copy is built as the full turn of its offset profile
     * (`RevolvedHollow`); the per-vertex fields above are then empty.
     */
    readonly revolved?: RevolvedHollowPlan;
    /**
     * Set when the selection is developable sheets, each built as its exact
     * offset slab (`OffsetWallDevelopable`); `'joined'` when pieces are
     * joined along edges, their offsets joined there too.
     */
    readonly developable?: true | 'joined';
}

/**
 * What {@link buildOffsetWall} made.
 * @internal
 */
export interface OffsetWallResult {
    /** The copy of each selected face, in the plan's face order. */
    copies: Face[];
    /**
     * The second half of each wall round one full circle that had to be
     * built in two (on the copy behind the faces, on the originals in
     * front of them). Empty for most walls.
     */
    halves: Face[];
    /** One quad per boundary edge, joining the faces to their copies. */
    rims: Face[];
    /** Ids of the unselected faces that were removed. */
    removedFaceIds: string[];
    /** A shifted copy's thickness square to the sheet, thinnest and thickest (the stated loss). */
    thickness?: { thinnest: number; thickest: number; refit?: boolean };
    /** How far the wall's end strays from an unselected twisted face it ends flush with (the stated loss). */
    endGap?: number;
}

const originOf = (he: HalfEdge): Vertex => he.twin!.vertex;

/**
 * Plan the wall of `faces`. Reads the mesh and changes nothing.
 *
 * @throws {PlaneResolveRejection}
 * @internal
 */
export function planOffsetWall(mesh: HalfEdgeMesh, faces: readonly Face[]): OffsetWallPlan {
    try {
        return planFaceWall(mesh, faces);
    } catch (err) {
        // A solid of revolution whose corners the
        // plane solve cannot keep (a dome on its base) takes its sealed
        // hollow as the full turn of its offset profile.
        // A sheet with twisted faces (decision 2026-11-19): its shifted copy.
        // A developable sheet: its exact offset slab.
        // Paper pieces take their exact slab first; a sheet that is not
        // paper (its refusal says so) is twisted, and takes its shifted copy.
        const shifted = err instanceof PlaneResolveRejection && err.reason === 'unsupported-face'
            ? developableOrShifted(mesh, faces) : null;
        if (shifted) return shifted;
        // ADR-113 D4: twisted quads of a closed solid, re-fitted through their copies' corners.
        const twist = err instanceof PlaneResolveRejection && err.reason === 'unsupported-face' ? wallTwistOf(mesh, faces) : null;
        if (twist) return { ...planFaceWall(mesh, faces, twist), refit: twist.faces, twist };
        if (!(err instanceof PlaneResolveRejection) || err.reason !== 'curved-neighbor') throw err;
        const revolved = planRevolvedHollow(mesh, faces);
        if (!revolved) throw err;
        return {
            faces: [...faces], vertices: [], arcs: [], rings: [], halved: [], splits: [], boundary: [], removed: [],
            min: revolved.min, max: revolved.max, revolved,
        };
    }
}

function planFaceWall(mesh: HalfEdgeMesh, faces: readonly Face[], twist?: WallTwist): OffsetWallPlan {
    if (faces.length === 0) {
        throw new PlaneResolveRejection('nothing-to-move', /* internal */ 'no face is selected.');
    }
    const selected = new Set<Face>();
    const frameOfFace = faceFrames(mesh);
    // ADR-113 D4: a re-fitted twisted face reads as its mean plane, its corners as their tangent planes.
    const frameOf = twist ? (f: Face) => twist.frame(f) ?? frameOfFace(f) : frameOfFace;
    const normalOf = planeNormals(frameOf);
    for (const face of faces) {
        if (mesh.faces.get(face.id) !== face) {
            throw new PlaneResolveRejection('unknown-face', /* internal */ `face '${face.id}' is not in the mesh.`, [face.id]);
        }
        // ADR-107 Q2 (ruled 2026-10-04: refuse, typed) — the curve parallel
        // to an ellipse is not an ellipse, so no wall is built beside one.
        if (mesh.getFaceHalfEdges(face, 'all').some((he) => he.curve.type === 'ellipse')) {
            throw new PlaneResolveRejection(
                'unsupported-face',
                /* internal */ 'a selected face has an elliptical edge; the curve parallel to an ellipse is not an ellipse.',
                [face.id],
            );
        }
        if (!frameOf(face)) {
            throw new PlaneResolveRejection(
                'unsupported-face',
                /* internal */ 'a selected face is neither flat nor a right cylinder, cone, sphere or torus.',
                [face.id],
            );
        }
        selected.add(face);
    }

    // The shell(s) the selection lies on: every face reachable across an
    // edge, and whether each shell is closed.
    const shellIsClosed = new Map<Face, boolean>();
    for (const start of selected) {
        if (shellIsClosed.has(start)) continue;
        const component: Face[] = [];
        const seen = new Set<Face>([start]);
        const stack = [start];
        let isClosed = true;
        while (stack.length > 0) {
            const face = stack.pop()!;
            component.push(face);
            for (const he of mesh.getFaceHalfEdges(face, 'all')) {
                const other = he.twin?.face ?? null;
                if (!other) { isClosed = false; continue; }
                if (!seen.has(other)) { seen.add(other); stack.push(other); }
            }
        }
        for (const face of component) shellIsClosed.set(face, isClosed);
    }

    // The boundary of the selection, and the plane each rim lies in.
    const boundary: HalfEdge[] = [];
    const rimPlanes = new Map<Vertex, PlaneRate[]>();
    const enters = new Map<Vertex, number>();
    const leaves = new Map<Vertex, number>();
    /**
     * The plane(s) the rim along `he` lies in at its end `v`: the
     * neighbor's surface, or — at a free edge, or beside a coplanar
     * neighbor (a pane in a hole, the other half of a split face), which
     * gives no plane to end on — square to the selected face.
     */
    const curvedRim = new Set<Vertex>();
    const flush = new FlushTwists(mesh);
    const rims = new RimPlanes(); // one plane per run of rims the corner solve reads as one (`OffsetWallRims.ts`)
    const rimPlanesAt = (he: HalfEdge, face: Face, other: Face | null, v: Vertex): PlaneRate[] => {
        const own = frameOf(face)!;
        if (other) {
            const beside = frameOf(other);
            const curved = beside && beside.kind !== 'plane' ? framePlanesAt(beside, v.position, 0) : null;
            const twisted = beside ? null : flush.planesAt(he, other, v); if (twisted) return twisted;
            if (!beside || (beside.kind !== 'plane' && !curved)) {
                throw new PlaneResolveRejection(
                    'curved-neighbor',
                    /* internal */ 'a face beside the selection is neither flat nor a right cylinder, cone, sphere or torus, so the wall cannot end flush with it.',
                    [other.id],
                    [v.id],
                );
            }
            if (curved) {
                curvedRim.add(v);
                return curved;
            }
            const no = (beside as Extract<FaceFrame, { kind: 'plane' }>).normal;
            if (own.kind !== 'plane' || 1 - Math.abs(no.dot(own.normal)) > SAME_PLANE) return rims.add(he, v, [{ normal: no, rate: 0 }], true);
        }
        const nf = twist?.normalAt(face, v) ?? (own.kind === 'plane' ? own.normal : frameNormalAt(own, v.position));
        const along = isArc(he.curve)
            ? new Vector3().crossVectors(he.curve.normal, v.position.clone().sub(he.curve.center))
            : he.vertex.position.clone().sub(originOf(he).position);
        const normal = nf ? along.cross(nf) : along.set(0, 0, 0);
        if (!(normal.lengthSq() > 0)) {
            throw new PlaneResolveRejection('unsupported-face', /* internal */ 'a boundary edge has no length.', [face.id], [v.id]);
        }
        return rims.add(he, v, [{ normal: normal.normalize(), rate: 0 }], true);
    };
    for (const face of selected) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (!he.twin) {
                throw new PlaneResolveRejection('unsupported-face', /* internal */ 'a selected face has an edge with no twin.', [face.id]);
            }
            const other = he.twin.face;
            // ADR-110 phase 3 — a face standing on an edge of the selection
            // (a fin) is a neighbor the wall would leave attached to an
            // edge that moves: an open neighbor, as an unselected face of
            // an open surface is.
            if (edgeStoresRadialRing(he)) {
                const standing = facesAroundEdge(he).find((g) => g !== face && g !== other && !selected.has(g));
                if (standing) {
                    throw new PlaneResolveRejection(
                        'open-neighbor',
                        /* internal */ 'another face stands on an edge of the selection; select it too, or it would be left on an edge that moves.',
                        [face.id, standing.id],
                    );
                }
            }
            if (other && selected.has(other)) continue;
            if (other && !shellIsClosed.get(face)) {
                throw new PlaneResolveRejection(
                    'open-neighbor',
                    /* internal */ 'part of an open surface is selected; select all of it, or its unselected faces would be left attached to the wall.',
                    [face.id, other.id],
                );
            }
            const a = originOf(he);
            const b = he.vertex;
            boundary.push(he);
            for (const v of a === b ? [a] : [a, b]) {
                const list = rimPlanes.get(v) ?? [];
                list.push(...rimPlanesAt(he, face, other, v));
                rimPlanes.set(v, list);
            }
            leaves.set(a, (leaves.get(a) ?? 0) + 1);
            enters.set(b, (enters.get(b) ?? 0) + 1);
        }
    }
    rims.snap();
    for (const [v, n] of enters) {
        if (n !== 1 || leaves.get(v) !== 1) {
            throw new PlaneResolveRejection('pinched-boundary', /* internal */ 'the selection touches itself at a corner; a wall would pinch there.', [], [v.id]);
        }
    }

    // Every vertex of the selection: its copy stays on each selected
    // plane's copy and in each rim plane.
    const walkBound = mesh.halfEdges.size + 1;
    const vertices: PlaneMoveVertex[] = [];
    const splits: PlaneMoveSplit[] = [];
    const rateOf = new Map<Vertex, Vector3>();
    const pathOf = new Map<Vertex, CornerPath>();
    const seenVertices = new Set<Vertex>();
    for (const face of selected) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            const v = he.vertex;
            if (seenVertices.has(v)) continue;
            seenVertices.add(v);
            // Everything at this corner must belong to the wall-to-be: an
            // edge with neither side on the selection or on the solid being
            // opened (a loose line drawn from the corner, another solid
            // touching it) has no place in the rebuilt corner.
            // ADR-110 phase 2: every fan at the corner, every face on each
            // edge. A ring that does not close is left to the walks below.
            {
                let fans: HalfEdge[][] = [];
                try {
                    fans = collectVertexFans(v, walkBound, 'planOffsetWall');
                } catch (e) {
                    if (!isRingCorruption(e)) throw e;
                }
                for (const fan of fans) {
                    for (const h of fan) {
                        if (!facesAroundEdge(h).some((x) => shellIsClosed.has(x))) {
                            throw new PlaneResolveRejection(
                                'attached-geometry',
                                /* internal */ 'a loose edge or another object is attached to a corner of the selection.',
                                [],
                                [v.id],
                            );
                        }
                    }
                }
            }
            const planes: PlaneRate[] = [];
            const flat: PlaneRate[] = [];
            const curvedFrames: FaceFrame[] = [];
            const around: string[] = [];
            let curved = false;
            for (const f of facesAroundVertex(v, walkBound)) {
                if (!selected.has(f)) continue;
                const frame = frameOf(f)!;
                const asked = twist?.planesAt(f, v) ?? framePlanesAt(frame, v.position, 1);
                if (!asked) {
                    throw new PlaneResolveRejection('unsupported-face', /* internal */ 'a selected cone comes to a point.', [f.id], [v.id]);
                }
                if (frame.kind !== 'plane') { curved = true; curvedFrames.push(frame); } else flat.push(...asked);
                planes.push(...asked);
                around.push(f.id);
            }
            const rims = rimPlanes.get(v);
            if (rims) { planes.push(...rims); flat.push(...rims); }
            if (curvedRim.has(v)) curved = true;
            const solved = solvePlaneVertex(planes);
            if (!solved.ok && curved && !curvedRim.has(v) && curvedFrames.length === 1) {
                // The copy's corner slides along the line its flats meet
                // in (ADR-101 Phase 6 amendment, `PlaneResolvePaths.ts`).
                const line = solvePlaneVertex(flat);
                const path = line.ok ? planCornerPath(v.position, flat, line.rate, curvedFrames[0], 1) : null;
                if (path) {
                    pathOf.set(v, path);
                    rateOf.set(v, path.tangent);
                    vertices.push({ vertex: v, origin: v.position.clone(), rate: path.tangent, path });
                    continue;
                }
            }
            if (!solved.ok && curved) {
                throw new PlaneResolveRejection(
                    'curved-neighbor',
                    /* internal */ 'a curved face at a corner of the wall cannot be copied at one distance and keep its shape.',
                    around,
                    [v.id],
                );
            }
            if (!solved.ok && solved.reason === 'needs-new-edge' && !rims && around.length === 4) {
                // Four selected faces whose copies will not meet at one
                // point: the copy's corner splits (the original stays).
                const split = planCornerSplit(v, () => 1, normalOf);
                if (split && (split.positive || split.negative)) {
                    splits.push({ vertex: v, origin: v.position.clone(), ...split });
                    continue;
                }
            }
            if (!solved.ok) {
                const message = solved.reason === 'needs-new-edge'
                    ? 'more than three planes meet at a corner of the wall and would not stay at one point; the corner needs a new edge.'
                    : solved.reason === 'coplanar-neighbor'
                        ? 'a face beside the selection lies in the plane of a selected face at a corner.'
                        : 'two planes at a corner of the wall are too nearly parallel to intersect.';
                throw new PlaneResolveRejection(solved.reason, message, around, [v.id]);
            }
            rateOf.set(v, solved.rate);
            flush.note(v, planes);
            vertices.push({ vertex: v, origin: v.position.clone(), rate: solved.rate });
        }
    }

    const arcs = planArcs(mesh, selected, (v) => rateOf.get(v), new Set(splits.map((sp) => sp.vertex)), pathOf, undefined, twist?.arcEdges);
    const { rings, halved } = planRings(mesh, selected, boundary, frameOf, (v) => rateOf.get(v));
    const curvedCorners = new Set(pathOf.keys());
    const straight = planeMoveLimitsWithSplits(mesh, selected, (v) => rateOf.get(v), splits, normalOf, curvedCorners);
    let { min, max } = withRingLimits(mesh, withArcLimits(withPathLimits(straight, pathOf), arcs), selected, arcs);
    // Faces that face each other with no short edge between them (a
    // pocket's floor over the solid's bottom) meet without any edge of
    // the copy collapsing: the gap between them is its own limit.
    const gaps = facingWallLimits(mesh, selected, normalOf);
    if (gaps.behind && (!min || gaps.behind.t > min.t)) min = gaps.behind;
    if (gaps.front && (!max || gaps.front.t < max.t)) max = gaps.front;

    const removed: Face[] = [];
    for (const [face, isClosed] of shellIsClosed) {
        if (isClosed && !selected.has(face)) removed.push(face);
    }
    return { faces: [...selected], vertices, arcs, rings, halved, splits, boundary, removed, min, max, ...(flush.any ? { flush } : {}) };
}

const isFullCircle = (he: HalfEdge): boolean => isArc(he.curve) && he.twin !== null && he.twin.vertex === he.vertex;

/**
 * Sort the full circles of a selection: which boundary ones have a flat
 * ring for a rim, and which inner ones have their copy built as two half
 * circles.
 *
 * A full-circle edge is walked in the direction read from what it bounds
 * (`selfLoopArcForward`): a hole decides it; a wall with a hole at its
 * other end follows that; otherwise the two faces' positions along the
 * axis decide, which is right for a solid's outside and wrong for a
 * cavity. So the copy of a full circle is read correctly when
 *
 *  1. the circle is on the boundary and its rim is a flat ring (the
 *     smaller circle becomes the ring's hole), or
 *  2. it is on the boundary of a flat face (the rim is a band with a
 *     seam, between the face and its copy), or
 *  3. it lies between two selected faces and is a hole of one of them,
 *     or one of them is a wall whose other end is a case-1 ring or a
 *     hole of a selected face.
 *
 * Any other circle between two selected faces is **halved**: its copy is
 * two half circles, so its direction is carried by the topology. That
 * needs the wall beside it halved from end to end.
 *
 * @throws {PlaneResolveRejection} `full-circle` when a boundary
 * circle's rim is neither flat nor on a flat face, or a wall would be
 * halved at one end only.
 */
function planRings(
    mesh: HalfEdgeMesh,
    selected: ReadonlySet<Face>,
    boundary: readonly HalfEdge[],
    frameOf: (face: Face) => FaceFrame | null,
    rateOf: (v: Vertex) => Vector3 | undefined,
): { rings: HalfEdge[]; halved: HalfEdge[] } {
    const refuse = (he: HalfEdge): never => {
        throw new PlaneResolveRejection(
            'full-circle',
            /* internal */ 'a full circle in this selection cannot be given a wall as it is drawn; draw the circle as two arcs.',
            he.face ? [he.face.id] : [],
            [he.vertex.id],
        );
    };
    const onBoundary = new Set(boundary);
    const rings: HalfEdge[] = [];
    for (const he of boundary) {
        if (!isFullCircle(he)) continue;
        if (frameOf(he.face!)!.kind !== 'cone') continue; // case 2
        const rate = rateOf(he.vertex);
        const out = rate ? Math.abs(rate.dot((he.curve as ArcCurve).normal)) : Infinity;
        if (out > SAME_PLANE * Math.max(1, rate ? rate.length() : 1)) refuse(he);
        rings.push(he); // case 1
    }
    const isHole = (he: HalfEdge): boolean =>
        (he.face !== null && selected.has(he.face) && he.face.innerLoops.includes(he))
        || (he.twin !== null && he.twin.face !== null && selected.has(he.twin.face) && he.twin.face.innerLoops.includes(he.twin));
    const anchored = (he: HalfEdge): boolean => rings.includes(he) || isHole(he);
    const otherCircle = (wall: Face, side: HalfEdge): HalfEdge | undefined =>
        mesh.getFaceHalfEdges(wall, 'outer').find((h) => h !== side && isFullCircle(h));
    const halved: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    for (const face of selected) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (!isFullCircle(he) || seen.has(he) || onBoundary.has(he) || isHole(he)) continue;
            seen.add(he);
            seen.add(he.twin!);
            // Between two selected faces: read correctly when one is a
            // wall anchored at its other end.
            const sides = [he, he.twin!].filter((side) => frameOf(side.face!)!.kind === 'cone');
            if (sides.length === 0) refuse(he);
            const read = sides.some((side) => {
                const partner = otherCircle(side.face!, side);
                return partner !== undefined && anchored(partner);
            });
            if (!read) halved.push(sides[0]);
        }
    }
    // A wall is halved from end to end, or not at all.
    const isHalved = (he: HalfEdge): boolean => halved.includes(he) || halved.includes(he.twin!);
    for (const he of halved) {
        for (const side of [he, he.twin!]) {
            if (frameOf(side.face!)!.kind !== 'cone') continue;
            const partner = otherCircle(side.face!, side);
            if (!partner || !isHalved(partner)) refuse(side);
        }
    }
    return { rings, halved };
}

/**
 * The wall's far side and rim at `distance`, as pairs of points (fresh
 * vectors): the copy of every selected edge, a pillar at each corner of
 * the selection's boundary, and the new edge of each split corner. For
 * previews; changes nothing.
 * @internal
 */
export function offsetWallSegments(mesh: HalfEdgeMesh, plan: OffsetWallPlan, distance: number): Vector3[] {
    if (plan.revolved) return revolvedHollowSegments(plan.revolved, distance);
    const planned = new Map<Vertex, PlaneMoveVertex>(plan.vertices.map((m) => [m.vertex, m]));
    const splitOf = new Map<Vertex, PlaneMoveSplit>(plan.splits.map((sp) => [sp.vertex, sp]));
    const side = distance >= 0 ? 'positive' : 'negative';
    const at = (v: Vertex, he: HalfEdge): Vector3 => {
        const option = splitOf.get(v)?.[side];
        if (option) return v.position.clone().addScaledVector(edgeIn(he, option.stay.edges) ? option.stay.rate : option.go.rate, distance);
        const m = planned.get(v);
        return m ? planeMoveVertexAt(m, distance) : v.position.clone();
    };
    const pairs: Vector3[] = [];
    const seen = new Set<HalfEdge>();
    for (const arc of plan.arcs) {
        for (const x of halfEdgesOfEdge(arc.halfEdge)) seen.add(x); // each edge once (ADR-110)
        pairs.push(...arcSegmentsAt(arc, distance));
    }
    for (const face of plan.faces) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (seen.has(he) || !he.twin) continue;
            for (const x of halfEdgesOfEdge(he)) seen.add(x);
            pairs.push(at(he.twin.vertex, he), at(he.vertex, he));
        }
    }
    for (const he of plan.boundary) {
        if (plan.rings.includes(he)) continue; // a ring has no seam
        pairs.push(he.vertex.position.clone(), at(he.vertex, he));
    }
    for (const split of plan.splits) {
        const option = split[side];
        if (!option) continue;
        pairs.push(
            split.origin.clone().addScaledVector(option.stay.rate, distance),
            split.origin.clone().addScaledVector(option.go.rate, distance),
        );
    }
    return pairs;
}

/**
 * Build the planned wall at `distance`. Mutates the mesh; does not
 * validate or roll back (see {@link offsetWall}).
 *
 * @throws {PlaneResolveRejection} `edge-collapses` / `face-inverts` when
 * the copy would degenerate at that distance; `nothing-to-move` at zero.
 * Nothing is changed.
 * @internal
 */
export function buildOffsetWall(mesh: HalfEdgeMesh, plan: OffsetWallPlan, distance: number): OffsetWallResult {
    if (!Number.isFinite(distance) || distance === 0) {
        throw new PlaneResolveRejection('nothing-to-move', /* internal */ `a wall of thickness ${distance} is no wall.`);
    }
    const limit = planeMoveLimitAt(plan, distance);
    if (limit) {
        throw new PlaneResolveRejection(
            limit.reason,
            /* internal */ limit.reason === 'edge-collapses'
                ? `the wall is too thick: an edge of its far side would shrink to nothing at ${Math.abs(limit.t)}.`
                : limit.reason === 'walls-meet'
                    ? `the wall is too thick: the far sides of two faces that face each other would meet at ${Math.abs(limit.t)}.`
                    : `the wall is too thick: a face of its far side would turn inside out at ${Math.abs(limit.t)}.`,
            limit.faceIds,
            limit.vertexIds,
        );
    }
    if (plan.developable) return { ...buildDevelopableSheetWall(mesh, plan, distance), halves: [], removedFaceIds: [] };
    if (plan.revolved) {
        const copies = buildRevolvedHollow(mesh, plan.revolved, plan.faces, distance);
        return { copies, halves: [], rims: [], removedFaceIds: [] };
    }
    const selected = new Set(plan.faces);
    const selectedVertices = new Set(plan.vertices.map((m) => m.vertex));
    const frameOf = faceFrames(mesh);
    // Read before anything changes: how each selected face lies.
    for (const face of plan.faces) frameOf(face);

    // 1. Remove the unselected faces of the solid. Their edges that touch
    //    the selection stay (they become the rims' base edges).
    const removedFaceIds: string[] = [];
    const orphaned = new Set<HalfEdge>();
    for (const face of plan.removed) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            he.face = null;
            orphaned.add(he);
        }
        mesh.faces.delete(face.id);
        mesh.spatialIndex.remove(face.id);
        removedFaceIds.push(face.id);
    }
    const orphanVertices = new Set<Vertex>();
    for (const he of orphaned) {
        if (he.twin && he.twin.face) continue; // the other side is selected: keep the pair
        for (const h of [he, he.twin]) {
            if (!h) continue;
            mesh.halfEdges.delete(h.id);
            mesh.spatialIndex.remove(h.id);
            if (!selectedVertices.has(h.vertex)) orphanVertices.add(h.vertex);
        }
    }
    for (const v of orphanVertices) {
        mesh.vertices.delete(v.id);
        mesh.spatialIndex.remove(v.id);
    }

    // 2. The copy's vertices.
    const copyOf = new Map<Vertex, Vertex>();
    for (const m of plan.vertices) {
        const at = planeMoveVertexAt(m, distance);
        copyOf.set(m.vertex, plan.flush ? plan.flush.land(m.vertex, at, distance, (x) => mesh.addVertex(x)) : mesh.addVertex(at));
    }
    // A split corner has two copies: one for the edges that stay together,
    // one for those that go, and (step 4) an edge between them.
    const splitCopies = new Map<Vertex, { option: NonNullable<PlaneMoveSplit['positive']>; stay: Vertex; go: Vertex }>();
    for (const split of plan.splits) {
        const option = distance > 0 ? split.positive : split.negative;
        if (!option) {
            throw new PlaneResolveRejection(
                'needs-new-edge',
                /* internal */ 'more than three faces meet at a corner and its copy has no valid split on this side.',
                [],
                [split.vertex.id],
            );
        }
        splitCopies.set(split.vertex, {
            option,
            stay: mesh.addVertex(split.origin.clone().addScaledVector(option.stay.rate, distance)),
            go: mesh.addVertex(split.origin.clone().addScaledVector(option.go.rate, distance)),
        });
    }
    /** The copy of `v` as the end of the edge `he`. */
    const copyAt = (v: Vertex, he: HalfEdge): Vertex => {
        const sc = splitCopies.get(v);
        if (sc) return edgeIn(he, sc.option.stay.edges) ? sc.stay : sc.go;
        return copyOf.get(v)!;
    };

    // 3. The copy's edges. For a half-edge a → b on a selected face, its
    //    image runs b′ → a′ (the copy faces the other way).
    const image = new Map<HalfEdge, HalfEdge>();
    const rimTop = new Map<HalfEdge, HalfEdge>();
    const arcOf = new Map<HalfEdge, PlaneMoveArc>(plan.arcs.map((arc) => [arc.halfEdge, arc]));
    for (const face of plan.faces) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (image.has(he)) continue;
            const a = copyAt(originOf(he), he);
            const b = copyAt(he.vertex, he);
            const arc = arcOf.get(he) ?? arcOf.get(he.twin!);
            // A shifted copy's curve is the curve translated (exact).
            const carried = plan.shift && he.curve.type !== 'line'
                ? carryCurve(he.curve, new Matrix4().makeTranslation(plan.shift.clone().multiplyScalar(distance))) : null;
            const refitArc = plan.twist?.arcAt(he, a.position, b.position, distance); // ADR-113 D4: through three solved points
            const { h1, h2 } = carried ? mesh.createHalfEdgePair(b, a, carried) : refitArc ? mesh.createHalfEdgePair(b, a, refitArc)
                : arc ? mesh.createHalfEdgePair(b, a, arcAt(arc, distance)) : mesh.createHalfEdgePair(b, a);
            // Curve sense: the image's twin runs a′ → b′, as `he` walks its circle.
            if (a === b) storeSenseLike(h2, he, he.curveForward ?? selfLoopArcForward(he));
            image.set(he, h1);
            const twin = he.twin!;
            if (twin.face && selected.has(twin.face)) image.set(twin, h2);
            else rimTop.set(he, h2);
        }
    }

    // 4. The copy's faces: each loop reversed.
    const copies: Face[] = [];
    for (const face of plan.faces) {
        const copy: Face = newFace({
            id: newEntityId(),
            outerLoop: image.get(face.outerLoop!)!,
            innerLoops: face.innerLoops.map((he) => image.get(he)!),
            surface: { kind: 'planar' },
            ...(face.semanticType !== undefined ? { semanticType: face.semanticType } : {}),
            ...(face.color !== undefined ? { color: face.color } : {}),
            ...(face.kind !== undefined ? { kind: face.kind } : {}),
        });
        mesh.faces.set(copy.id, copy);
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            const c = image.get(he)!;
            c.face = copy;
            c.next = image.get(he.prev!)!;
            c.prev = image.get(he.next!)!;
        }
        copies.push(copy);
    }
    // 4b. The new edge of each split corner, threaded into the copies of
    //     the two faces that gain it. In the original, such a face runs
    //     arriving → leaving through the corner; its copy runs the other
    //     way, image(leaving) → image(arriving), with the new edge between.
    for (const [v, sc] of splitCopies) {
        const { h1: stayToGo, h2: goToStay } = mesh.createHalfEdgePair(sc.stay, sc.go);
        for (const o of [...sc.option.stay.edges, ...sc.option.go.edges]) {
            if (!o.face || !sc.option.faces.includes(o.face)) continue;
            const leaving = o;
            const arriving = o.prev!;
            if (arriving.vertex !== v) continue;
            const from = image.get(leaving)!;  // ends at the copy on leaving's side
            const to = image.get(arriving)!;   // starts at the copy on arriving's side
            const link = edgeIn(leaving, sc.option.stay.edges) ? stayToGo : goToStay;
            from.next = link;
            link.prev = from;
            link.next = to;
            to.prev = link;
            link.face = from.face;
        }
    }

    // 5. The rim: a pillar at each boundary vertex, a quad per boundary edge.
    const up = new Map<Vertex, HalfEdge>();
    const down = new Map<Vertex, HalfEdge>();
    const rings = new Set(plan.rings);
    for (const he of plan.boundary) {
        const a = originOf(he);
        if (up.has(a) || rings.has(he)) continue;
        const { h1, h2 } = mesh.createHalfEdgePair(a, copyOf.get(a)!);
        up.set(a, h1);
        down.set(a, h2);
    }
    const rims: Face[] = [];
    for (const he of plan.boundary) {
        if (rings.has(he)) {
            rims.push(buildRing(mesh, he, rimTop.get(he)!));
            continue;
        }
        const base = he.twin!;          // b → a
        const upA = up.get(originOf(he))!;   // a → a′
        const top = rimTop.get(he)!;    // a′ → b′
        const downB = down.get(he.vertex)!;  // b′ → b
        const loop = [base, upA, top, downB];
        const rim: Face = newFace({ id: newEntityId(), outerLoop: base, innerLoops: [], surface: { kind: 'planar' } });
        mesh.faces.set(rim.id, rim);
        for (let i = 0; i < 4; i++) {
            loop[i].face = rim;
            loop[i].next = loop[(i + 1) % 4];
            loop[i].prev = loop[(i + 3) % 4];
        }
        rims.push(rim);
    }

    // 5b. Full circles that would be misread as one circle become two
    //     half circles, and the walls between them two halves.
    //     Behind the faces the copy is the cavity side; in front of them
    //     (the shell turns over, step 7) the originals are.
    const { halves, rebuilt } = distance < 0
        ? halveCircles(mesh, plan, (he) => image.get(he)!, -1, frameOf)
        : halveCircles(mesh, plan, (he) => he, 1, frameOf);

    // 6. Each vertex points at a half-edge that leaves it.
    for (const face of [...plan.faces, ...copies, ...rims, ...halves]) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) originOf(he).halfEdge = he;
    }

    // 7. Built so far, the selected faces face away from the copy. In
    //    front of the faces (distance > 0) the wall is on their near side,
    //    so the whole shell turns over.
    if (distance > 0) reverseFaceWindingByComponent([...plan.faces, ...copies, ...rims, ...halves]);

    // 7b. A hole that is one full circle is walked clockwise about its
    //     arc's own normal, so that normal has to be the face's. On the
    //     cavity side (the copy behind the faces, the originals in front
    //     of them) the face now looks the other way from the arc.
    plan.faces.forEach((face, i) => {
        const frame = frameOf(face);
        if (!frame || frame.kind !== 'plane') return;
        const facing = frame.normal.clone().negate();
        for (const hole of (distance < 0 ? copies[i] : face).innerLoops) {
            if (!isFullCircle(hole) || !isArc(hole.curve) || hole.curve.normal.dot(facing) >= 0) continue;
            // The same circle from the same point, turning the other way.
            const turned: ArcCurve = {
                ...hole.curve,
                center: hole.curve.center.clone(),
                normal: hole.curve.normal.clone().negate(),
                refAxis: hole.curve.refAxis.clone(),
                startAngle: -hole.curve.startAngle,
            };
            keepWalkThroughCurve(hole, hole.curve, turned);
            setEdgeCurve(hole, turned);
        }
    });

    // 8. Surface descriptors (ADR-003: a quad is ruled), then the index.
    plan.faces.forEach((face, i) => {
        const loop = mesh.getFaceEdges(copies[i], 'outer');
        // A copy that gained an edge at a split corner is no longer its
        // original's kind: a quad is ruled (ADR-003), anything else planar.
        const same = loop.length === mesh.getFaceEdges(face, 'outer').length;
        const s = face.surface;
        if (same && s.kind === 'ruled-chain') {
            copies[i].surface = { kind: 'ruled-chain', rulingA: image.get(s.rulingA)!, rulingB: image.get(s.rulingB)! };
            return;
        }
        if (same && s.kind !== 'ruled') return;
        // A shifted ruled face's copy is the same rail pair translated.
        if (same && plan.shift && s.kind === 'ruled') { copies[i].surface = { kind: 'ruled', railA: image.get(s.railA)!, railB: image.get(s.railB)! }; return; }
        copies[i].surface = loop.length === 4 ? makeQuadRuledSurface(loop) : { kind: 'planar' };
    });
    // ADR-028 R4 slice 6 — a sphere or torus piece's copy is the same piece
    // offset (its net moved along its normals); a cone's tip is re-read
    // off its copied boundary. A face the step-7 turn put the other way
    // round has its net turned with it.
    plan.faces.forEach((face, i) => {
        const frame = frameOf(face);
        const copy = copies[i];
        if (frame?.kind === 'tube') {
            const net = tubeSurfaceAt(frame, distance, false);
            copy.surface = patchFacesLoop(mesh, copy, net) ? net : reversePatchU(net);
            if (distance > 0 && face.surface.kind === 'rational-bezier-bicubic-patch' && !patchFacesLoop(mesh, face, face.surface)) {
                face.surface = reversePatchU(face.surface);
            }
        } else if (frame?.kind === 'cone' && face.surface.kind === 'trimmed-rail') {
            copy.surface = poleFaceSurface(mesh, copy) ?? { kind: 'planar' };
            if (distance > 0) face.surface = poleFaceSurface(mesh, face) ?? face.surface;
        }
    });
    for (const rim of rims) {
        if (rim.innerLoops.length === 0) rim.surface = makeQuadRuledSurface(mesh.getFaceEdges(rim, 'outer'));
    }
    for (const face of [...halves, ...rebuilt]) {
        const loop = mesh.getFaceEdges(face, 'outer');
        face.surface = loop.length === 4 ? makeQuadRuledSurface(loop) : { kind: 'planar' };
    }
    for (const face of [...copies, ...rims, ...halves]) mesh.indexFace(face);
    // Faces whose circles were rebuilt have edges that end elsewhere now.
    for (const face of rebuilt) {
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            const start = originOf(he).position;
            mesh.spatialIndex.update({ id: he.id, position: start, type: 'edge', start, end: he.vertex.position });
        }
        mesh.reindexFace(face);
    }
    // ADR-109 phase 1: every loop this built or re-spliced belongs to one
    // of these faces (or is the twin side of one).
    writeRingAroundFaces([...plan.faces, ...copies, ...rims, ...halves, ...rebuilt], mesh.loopWalkBound());

    const thickness = plan.lean ? { thinnest: Math.abs(distance) * plan.lean.min, thickest: Math.abs(distance) * plan.lean.max }
        : plan.refit ? refitThickness(mesh, plan.refit, (v) => copyOf.get(v), plan.twist, distance) ?? undefined : undefined;
    return { copies, rims, halves, removedFaceIds, ...(thickness ? { thickness } : {}), ...plan.flush?.gap(rims, plan.boundary) };
}

/**
 * The rim along a full circle whose copy lies in its plane: a flat ring
 * between the two circles, the smaller one its hole. No seam is added.
 *
 * The hole's circle is given the ring's outward normal and a positive
 * sweep, which is the convention that fixes how a hole and the face
 * inside it are walked (`selfLoopArcForward`, as `imprintMonogon` sets
 * it). Outward is away from the wall the circle ends.
 */
function buildRing(mesh: HalfEdgeMesh, he: HalfEdge, top: HalfEdge): Face {
    const base = he.twin!;
    const wall = he.face!;
    const inner = (top.curve as ArcCurve).radius < (base.curve as ArcCurve).radius ? top : base;
    const outer = inner === top ? base : top;
    const circle = base.curve as ArcCurve;
    // Away from the wall: from its other circle toward this one.
    const partner = mesh.getFaceHalfEdges(wall, 'outer').find((h) => h !== he && isFullCircle(h));
    const outward = circle.normal.clone();
    if (partner && circle.center.clone().sub((partner.curve as ArcCurve).center).dot(outward) < 0) outward.negate();
    const hole = inner.curve as ArcCurve;
    const refAxis = inner.vertex.position.clone().sub(hole.center);
    refAxis.addScaledVector(outward, -refAxis.dot(outward)).normalize();
    const anchoredCurve: ArcCurve = {
        type: 'arc',
        center: hole.center.clone(),
        normal: outward,
        radius: hole.radius,
        startAngle: 0,
        sweepAngle: 2 * Math.PI,
        refAxis,
    };
    keepWalkThroughCurve(inner, inner.curve, anchoredCurve);
    setEdgeCurve(inner, anchoredCurve);
    const ring: Face = newFace({ id: newEntityId(), outerLoop: outer, innerLoops: [inner], surface: { kind: 'planar' } });
    mesh.faces.set(ring.id, ring);
    for (const loop of [outer, inner]) {
        loop.face = ring;
        loop.next = loop;
        loop.prev = loop;
    }
    return ring;
}

/**
 * ADR-101 D4 — give `faces` a wall `|distance|` thick: the faces stay,
 * their parallel copy is built at `distance` (negative: behind them),
 * and the two are joined along the selection's boundary. On a closed
 * solid the unselected faces are removed.
 *
 * Success mutates `mesh`; a refusal leaves it exactly as it was.
 *
 * @throws {PlaneResolveRejection}
 * @internal
 */
export function offsetWall(mesh: HalfEdgeMesh, faces: readonly Face[], distance: number): OffsetWallResult {
    const plan = planOffsetWall(mesh, faces);
    // Refuse before the snapshot when the distance is out of range.
    if (!Number.isFinite(distance) || distance === 0 || planeMoveLimitAt(plan, distance)) {
        return buildOffsetWall(mesh, plan, distance); // throws; nothing is changed
    }
    const before = mesh.toJSON();
    let result: OffsetWallResult;
    try {
        result = buildOffsetWall(mesh, plan, distance);
    } catch (err) {
        mesh.fromJSON(before);
        throw err;
    }
    const errors = validateMesh(mesh);
    if (errors.length > 0) {
        mesh.fromJSON(before);
        throw new PlaneResolveRejection(
            'invalid-result',
            /* internal */ `the wall is not a valid mesh: ${errors[0]}`,
            faces.map((f) => f.id),
        );
    }
    return result;
}
