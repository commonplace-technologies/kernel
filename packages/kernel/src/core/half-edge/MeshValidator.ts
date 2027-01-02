import { toleranceProblems } from './EntityTolerance';
import { checkWork } from '../WorkLimits';
import { ruledChainProblem } from './RuledChain';
import { railHostOf } from './RailHostView';
import { isMeshClosed } from './MeshClosure';
export { isMeshClosed };
import type { HalfEdgeMesh, HalfEdge, Vertex, Face } from './HalfEdgeMesh';
import { countConnectedComponents } from './MeshComponents';
import { isRuledSurface, isDevelopableBezier, isTangentDevelopable, isRationalBezierBicubicPatchFace, isNurbsSurfaceBicubicFace, faceSurfaceToMathSurface, hasRails } from './FaceSurface';
import {
    isArc,
    isArcBasisOrthonormal,
    isSurfaceTrim,
    isDevelopedArcTrim,
    isGeodesicCircleTrim,
    isIntrinsicCircleTrim,
    surfaceTrimHostCache,
    SurfaceTrimUnresolved,
    type SurfaceTrim,
} from './EdgeCurve';
import { isAdmissibleLoopLength, isShortLoop, densifyLoop, newellNormal, curvedLoopRing, curvedHolesInPlane, holesOffFlatFace } from './ShortCurvedLoop';
import { deviationOf } from './RenderDeviation';
import { sampleHalfEdgeAtParameters, tessellateHalfEdge, tessellateSurfaceTrim } from './EdgeTessellation';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { checkHostPatchFaces, isTrimRailWall } from './HostPatchCore';
import { checkCoplanarFold } from './CoplanarFold';
import { checkTrimmedRailFaces } from './TrimmedRailCore';
import { checkTrimmedPatchFaces } from './TrimmedPatchCore';
import { checkPatchIntersectionEdges } from './PatchIntersectionCore';
import { checkSurfaceIntersectionEdges } from './SurfaceIntersectionCore';
import { checkRowEdges } from './RowEdge';
import { checkGluedSeams } from './GluedSeamRule';
import { collectVertexFans, loadRadialRing, meshStoresRadialRing, radialEdgeOpsOrNull, radialRingImplOrNull } from './RadialRingCore';
import { classifyRuling, RULE7C_PARAMS, rulingLengthTolerance, spanRatioRounding, spanRatiosAgree } from '../analysis/RulingClassifier';
import { Vector3 } from '../math/linear';
import { getCollinearOverlap, getSegmentIntersection, segmentPairWeld } from '../math/MathUtils';
import { curvesStandApart, selfCrossingOuterLoops } from './SelfCrossingLoop';
import { foldedBackFaces } from './FoldedBackLoop';
import { checkEllipseEdges, curveEndTolerance } from './CurveEndChecks';
import { loopTolerance, vertexCheckBand } from './TouchBand';
export { checkEllipseEdges };
import { pointInBoundedLoop2D, bounds2D, type Point2D } from './PointInLoop2D';
import { ruledOuterLoopTest } from './RuledLoopContainment';
import { conicCrossing, conicLoopTest } from './ConicLoopContainment';
import { isLangRoschelDevelopable } from '../math/BezierMath';
import { firstFormTangentDevelopable } from '../math/TangentDevelopableMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { pointOnArc } from '../math/ArcMath';
import { degenerateLoopAreaFloorSq, isUnitLengthNormal, PATH_NORMAL_AREA_CALIBRATION } from './FaceDetection';
import { checkPlanarFlatness } from './PlanarFlatnessRule';
import { scaleFor, facePlanarityBand } from '../math/ScaleRelativeTolerance';
import { selectExactPlaneTriple } from '../math/NonDegenerateTriple';
import { isDetachedWire, threadedSuccessor } from './VertexRing';
import { checkRationalEdgeWeights, checkZeroLengthLines, checkZeroAreaFaces, loopSignedVolume6, validationStopped } from './DegeneracyRules';
import { walkLoopStrict } from './DegeneracyErrors';
import { cornerBoxCenter, isRuledQuad, momentSignedVolume, quadSignedVolume6 } from './ShellVolume';
import { meshEffectiveHoleCount } from './FaceRegion';
import { everyHalfEdgeTwoFaced, firstOpenBoundary } from './ValidatorRuleScope';
import { pinchedLoopsImplOrNull } from './PinchedLoopsCore';
import { coincidentFacesImplOrNull } from './CoincidentFacesCore';
import { facesMeetImplOrNull } from './FacesMeetCore';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { FACE_PLANARITY, LOOP_BOX_PAD_REL, ZERO_LENGTH } from '../math/tolerances/halfEdge';
import { surfaceTrimHostScale } from './MeshSurfaceTrimEdges';
import { checkStoredSenses } from './SelfLoopSense';

/**
 * Rule 8e's broad-phase AABB pad, as a fraction of the face's extent
 * (ADR-083 D2: it pads lengths): `1e-6` at unit extent, as before.
 */
const LOOP_AABB_PAD_REL = LOOP_BOX_PAD_REL;

/**
 * ADR-026 Phase 3 — tolerance for the SurfaceTrim
 * endpoint-on-surface check (rule 15), as a fraction of the host face's
 * extent (`HalfEdgeMesh.surfaceTrimHostScale`; ADR-083 Wave 2): `1e-6` at
 * unit extent, the absolute world-unit band it was. A `surface-trim` edge's
 * tessellated polyline is, by construction, ON the host's rail-pair
 * surface; the meaningful invariant is that the trim's parameter-space
 * ENDPOINTS evaluate (through `S(u, v)`) to the edge's actual
 * topological vertices. This tolerance bounds that endpoint match.
 * Loose enough to absorb arc-rail trig jitter, tight enough to catch a
 * trim whose `uvCurve` endpoints don't correspond to its edge's
 * vertices (the real authoring-bug signature this rule guards).
 */
const SURFACE_TRIM_ENDPOINT_REL = APPROXIMATION_REL;

/**
 * Rule 25(a)'s fast reading: whether the stored successors form a
 * permutation of each vertex's outgoing half-edges. A successor is set and
 * leaves the same vertex; the successors are distinct (as many as the
 * half-edges with a twin); and every such half-edge is one, which also
 * rules out a successor outside the mesh (it would take the place of one
 * that is not reached).
 */
function vertexRingSound(mesh: HalfEdgeMesh): boolean {
    const successors = new Set<HalfEdge>();
    let count = 0;
    for (const h of mesh.halfEdges.values()) {
        const t = h.twin;
        if (!t) continue;
        const r = h.rotationNext;
        if (!r || !r.twin || r.twin.vertex !== t.vertex) return false;
        successors.add(r);
        count++;
    }
    if (successors.size !== count) return false;
    for (const h of mesh.halfEdges.values()) if (h.twin && !successors.has(h)) return false;
    return true;
}

/**
 * Validates the topological and geometric invariants of a HalfEdgeMesh.
 * Returns an array of error strings. An empty array means the mesh is valid.
 *
 * @param mesh - The mesh to validate.
 * @param componentSign - Optional. When provided, enables rule 9 (ADR-007):
 *   faces with `kind === 'interior'` must only appear on `'+1'` components.
 *   Also enables rule 10 (ADR-014 Phase 6.2): for a closed
 *   mesh, the signed volume must match the sign — `+1` ⇒ positive,
 *   `-1` ⇒ negative. Catches full-shell inversion that the topological
 *   rules can't see (twins + face loops stay intact when every face
 *   flips together). When omitted, both signed checks are skipped —
 *   use when the validator is invoked without knowing the owning
 *   component (e.g., isolated kernel tests).
 *   The W13 gate passes '+1' (since 2026-11-25): it runs
 *   after the command's orientation pass, so a closed solid it sees inside
 *   out is a defect.
 * @param opts.expectClosed - Optional. When `true`, rule 14 (Euler–Poincaré
 *   postcondition) escalates a non-integer genus or a failed
 *   invariant to a validation error. When omitted, it runs on a closed
 *   solid (a face on both sides of every half-edge) and is skipped
 *   otherwise: the formula doesn't apply to open meshes, wire-only
 *   sketches, or a shell carrying attached sheets. `false` skips it.
 * @param opts.checkRotationClosure - Optional. Rule 11 (vertex rotation
 *   closure): the canonical DCEL outgoing-edge circulation
 *   `h = h.twin.next` from `v.halfEdge` must close back on itself for
 *   every vertex. This catches the corruption family behind the
 *   bounded-walker hangs that the bounded walkers paper
 *   over at read time. ON by default since 2026-11-24 (audit follow-up):
 *   the whole suite ran clean with it on, the blockers this docstring used
 *   to list (`reverseFaceWinding` over a threaded slit, the
 *   `deleteEntities` null-`.next` cascade, ADR-083 seed 8593460) no longer
 *   reproduce. Pass `false` to skip it.
 * @param opts.checkCoplanarFold - Optional. Rule 20 (coplanar fold): two planar faces that share an edge and lie in one plane
 *   must be wound the same way. Catches a face that covers an open sheet's
 *   unbounded exterior, which rules 1–17 all pass. ON by default since
 *   2026-11-26; pass `false` to skip it.
 * @param opts.checkZeroArea - Optional. Rule 34, zero-area faces (see
 *   `DegeneracyRules.ts`). ON by default since 2026-11-25, once the
 *   producers that left one were fixed; pass `false` to skip it (an
 *   assembly of one face per triangle that a merge then absorbs).
 * @param opts.checkLoopMembership - Optional. Rule 22 (loop membership,
 *   the converse of rule 3): a half-edge labeled with a face must lie on
 *   one of that face's loops. Catches a face whose loop was cut in two
 *   with one half kept, and a wire dropped out of both sub-loops by a
 *   split, both of which rules 1–17 pass. ON by default since 2026-11-24
 *   (the W13 gate runs it); pass `false` to skip it. The one
 *   producer the suite still reaches is pinned in the tool fuzzer's
 *   known-bug list in host code (`line-across-hole-crossing`).
 * @param opts.checkRotationRing - Optional. Rule 25 (ADR-109): the stored
 *   vertex ring (`h.rotationNext`) is a ring at every vertex, and the face
 *   loops follow it (`h.twin.next` is the next threaded half-edge in the
 *   ring). ON by default, in a shipped build too since 2026-11-25 (it was
 *   on under vitest only; measured then at 0.1% of a NIST part's edits and
 *   about 5–8% of a whole-mesh gate check on a dense 5k–13k-vertex mesh,
 *   with its fast path). Pass `false` to skip it (a test that corrupts
 *   `.next` on purpose and asserts the exact error list).
 * @param opts.checkRadialRing - Optional. Rule 29 (ADR-110): every
 *   stored radial ring (`h.radialNext`, written only on an edge with more
 *   than one use) is well formed. ON by default, as rule 25; pass `false`
 *   to skip it.
 * @param opts.checkPinchedLoops - Optional. Rule 32 (`PinchedLoops.ts`):
 *   a straight-edged `planar` or `ruled` face whose loop passes through a
 *   vertex twice is two regions joined at a corner, or one folded through
 *   a corner, which ADR-110 ruling 5 keeps apart. Rule 13 does not see it
 *   (no twin pair). The loop is cut at its repeats and each part read
 *   against the face's normal, so the repeats the kernel makes on purpose
 *   pass: a hole touching the outline at a vertex (a Boolean's coplanar
 *   merge, a closed triangle drawn from a corner), two holes meeting at a
 *   corner, and an edge run out and back. Curved faces are not read (a
 *   band's seam, a decal's rim vertex). ON by default since the audit of
 *   2026-10-18; pass `false` to skip it. The reading is lazy (off first
 *   paint, loaded as the kernel evaluates); until it has loaded the rule
 *   reports nothing.
 * @param opts.checkComplexCounts - Optional. Rule 30 (ADR-110 D5): the
 *   complex's counts are consistent: `b₁ = b₀ + b₂ − χ` is not negative,
 *   and the cover relates to the complex as D5 states. ON by default since
 *   2026-11-25 on a mesh with an edge of more than one use (a stored
 *   radial ring); elsewhere the complex is the cover, which rule 14
 *   counts. Pass `true` to read it on every mesh, `false` to skip it. A
 *   whole-mesh count; a scoped check reads the touched parts
 *   (`ScopedValidation.ts`).
 * @param opts.checkVertexFans - Optional. Rule 30's D4 half: every
 *   half-edge is in a fan reached from its vertex's anchor, so no two fans
 *   meet only at a vertex (ADR-110 D4; ADR-110 ruling 5). OFF by default because
 *   the kernel makes such pinches today and keeps them (a cut of two equal
 *   crossing cylinders, DeepCAD 0048's edge-touching plates); ON when
 *   `checkComplexCounts` is passed `true`, as rule 30 always was when
 *   asked for (the fuzz harness and the radial-ring suites).
 * @param opts.checkFaceLiveness - Optional. Rule 23 (face liveness):
 *   every half-edge's `face` is a face of the mesh. Catches a merge or
 *   erase that deleted a face and left the half-edges of one of its loops
 *   naming it, which every other rule passes (rule 22 skips a face that
 *   is not in the mesh). ON by default since 2026-11-24;
 *   pass `false` to skip it.
 * @param opts.checkPlanarFlatness - Optional. Rule 24 (planar
 *   flatness): a face whose surface kind is `planar` has its simple outer
 *   loop, curved edges sampled, within the kernel's scale-relative
 *   planarity band of its Newell plane. Catches a face that kept the kind
 *   while its loop left the plane (a fin's far edges threaded into a
 *   solid's face), which every other rule passes. A tolerant edge or
 *   vertex (ADR-126) widens the band by its tolerance, as rule 35 does; a
 *   loop with no area (rule 34's) is not read. ON by default since
 *   2026-11-24, once the producers that left curved or bent
 *   faces labeled `planar` (window panes, cone poles, sub-region bump
 *   strips) gave them their surfaces; pass `false` to skip it.
 * @param opts.checkCoincidentFaces - Optional. Rule 36
 *   (`CoincidentFaces.ts`): two vertices, or two faces with the same
 *   boundary and region, lying on each other within one connected shell
 *   (two shells placed on each other are separate and pass). ON by
 *   default; pass `false` to skip it. Lazy like rule 32: until it has
 *   loaded it reports nothing.
 * @param opts.checkFlatOverlap - Optional. Rule 36c, OFF by default: see `CoincidentFaces.ts`.
 * @param opts.checkFacesMeet - Optional. Rule 45, OFF by default: see `FacesMeet.ts` (lazy: await `loadFacesMeet` first).
 * @param opts.inferClosedSolid - Optional, default `true`: a mesh with a
 *   face on both sides of every half-edge is counted as a closed solid by
 *   rule 14 when `expectClosed` is omitted. `false` for a view that is
 *   part of a solid (a scoped run).
 * @param opts.eulerCounts - Optional. With `expectClosed`, called with
 *   the {@link computeEulerPoincareCounts} rule 14 read, so a caller that
 *   also needs them does not count the mesh again.
 * @param opts.signedVolume - Optional. Called with the
 *   {@link computeSignedVolume} rule 10 read (when it runs: a closed mesh
 *   with `componentSign`), so a caller that also needs the volume does
 *   not measure the mesh again (a curved shell is measured on its
 *   tessellation).
 * @internal
 */
export function validateMesh(
    mesh: HalfEdgeMesh,
    componentSign?: '+1' | '-1',
    opts?: {
        expectClosed?: boolean;
        checkRotationClosure?: boolean;
        checkCoplanarFold?: boolean;
        checkLoopMembership?: boolean;
        checkZeroArea?: boolean;
        checkFaceLiveness?: boolean;
        checkPlanarFlatness?: boolean;
        checkRotationRing?: boolean;
        checkRadialRing?: boolean;
        checkComplexCounts?: boolean;
        checkVertexFans?: boolean;
        checkPinchedLoops?: boolean;
        checkCoincidentFaces?: boolean;
        checkFlatOverlap?: boolean; checkFacesMeet?: boolean; // Rules 36c and 45, both opt-in.
        checkFoldedBack?: boolean; // Rule 43 (`FoldedBackLoop.ts`): on unless false, or checkZeroArea is false and this unset.
        inferClosedSolid?: boolean;
        eulerCounts?: (counts: EulerPoincareCounts) => void;
        signedVolume?: (volume: number) => void;
        /**
         * Tubes a vertex borrows for rules 27(b) and 28 (ADR-041(b),
         * amended 2026-11-13; `vertexTubes`): the exact imprint lends a
         * seam vertex its partner's on the other solid.
         */
        lentVertexTubes?: ReadonlyMap<Vertex, number>;
        onNotChecked?: (rule: 32 | 36) => void; // Hears each lazy rule asked for but not loaded yet, so not read.
        reportAnyStop?: boolean; checkShortLoops?: boolean; checkHolePlanes?: boolean; // The public `validate` only: a rule that throws on the model's data is a problem (`validationStopped`); rule 34 reads one- and two-edge straight loops too; rule 8d reads a hole against its flat face's plane.
    }
): string[] {
    const errors: string[] = [];
    try { validateMeshInto(errors, mesh, componentSign, opts); } catch (e) { errors.push(validationStopped(e, opts?.reportAnyStop)); }
    // Curve-sense plan: under vitest, a mesh that validates clean is settled; its stored senses are compared.
    return errors;
}

function validateMeshInto(errors: string[], mesh: HalfEdgeMesh, componentSign: '+1' | '-1' | undefined, opts: Parameters<typeof validateMesh>[2]): void {
    let placedTolerance: number | undefined; // rule 8d: the widest tolerance in the mesh, read once, at the first hole off its plane
    // 1. Twin consistency: h.twin is not null and h.twin.twin === h
    for (const [id, h] of mesh.halfEdges) {
        if (!h.twin) {
            errors.push(`HalfEdge ${id}: twin is null`);
        } else if (h.twin.twin !== h) {
            errors.push(`HalfEdge ${id}: twin.twin !== self (twin.twin is ${h.twin.twin?.id ?? 'null'})`);
        }
    }

    // 2. Face loop closure: following next from face.outerLoop returns to start
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (!face.outerLoop) {
            errors.push(`Face ${faceId}: outerLoop is null`);
            continue;
        }

        let h = face.outerLoop;
        let steps = 0;
        const maxSteps = mesh.halfEdges.size;
        let closed = false;

        do {
            steps++;
            if (!h.next) {
                errors.push(`Face ${faceId}: loop broken at half-edge ${h.id} (next is null) after ${steps} steps`);
                break;
            }
            h = h.next;
            if (h === face.outerLoop) {
                closed = true;
                break;
            }
        } while (steps < maxSteps);

        if (!closed && h.next !== null) {
            errors.push(`Face ${faceId}: loop did not close within ${maxSteps} steps`);
        }
    }

    // 17. Loop continuity: `h.next` must START where `h` ENDS.
    //
    // Rule 2 above walks each face loop and checks that it CLOSES —
    // that following `.next` comes back to the root. Closure alone is
    // a weak invariant: a cycle of the right LENGTH through the wrong
    // half-edges closes just as happily as the correct one. The
    // missing half is continuity — the DCEL requires
    // `h.next.twin.vertex === h.vertex` (the origin of the successor
    // is the destination of its predecessor), and nothing before this
    // rule checked it.
    //
    // That gap is exactly where the `offsetFace` (frame-inset) and
    // `extrudeFaceApexCollapse` off-by-ones lived. Both indexed
    // `getFaceEdges` as if `edges[i]` ran `verts[i] → verts[i+1]`,
    // when the two arrays are keyed on each half-edge's DESTINATION
    // (`edges[i].vertex === verts[i]`, so `edges[i]` runs
    // `verts[i-1] → verts[i]`). Every quad / triangle they built
    // therefore joined its boundary edge to the spoke-and-inner-edge
    // pair one step further along the loop. The loops still closed
    // after the right number of hops; V/E/F, the Euler characteristic,
    // the bounding box and every other rule here stayed clean — so
    // `validateMesh` passed a mesh whose `h → h.twin → h.twin.next`
    // vertex rotation did not come back to its own vertex at any
    // original corner. The per-command postcondition gate refused it
    // (it opts into rule 11) while `validateMesh` said nothing, which
    // is the disagreement this rule removes.
    //
    // Checked per HALF-EDGE rather than per face loop, so it covers
    // the null-face boundary loops too — they are not reachable from
    // `mesh.faces` but are just as load-bearing for the rotation walk.
    // O(E), no allocation, no loop walking.
    //
    // Null `twin` / null `next` are rules 1 and 2's business; this
    // rule stays silent on them rather than double-reporting.
    for (const [id, h] of mesh.halfEdges) {
        const nxt = h.next;
        if (!nxt || !nxt.twin) continue;
        if (nxt.twin.vertex !== h.vertex) {
            errors.push(
                `HalfEdge ${id}: next ${nxt.id} starts at vertex ` +
                    `${nxt.twin.vertex?.id ?? 'null'} but ${id} ends at ` +
                    `${h.vertex?.id ?? 'null'} (loop is discontinuous)`,
            );
        }
    }

    // 3. Face-edge agreement: every half-edge in a face loop has h.face === face
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (!face.outerLoop) continue;

        let h = face.outerLoop;
        let steps = 0;
        const maxSteps = mesh.halfEdges.size;

        do {
            if (h.face !== face) {
                errors.push(`Face ${faceId}: half-edge ${h.id} in loop has face=${h.face?.id ?? 'null'} instead of ${faceId}`);
            }
            steps++;
            if (!h.next) break;
            h = h.next;
        } while (h !== face.outerLoop && steps < maxSteps);
    }

    // 4. No dangling vertex references: every half-edge's vertex exists in mesh.vertices
    for (const [id, h] of mesh.halfEdges) {
        if (!h.vertex) {
            errors.push(`HalfEdge ${id}: vertex is null`);
        } else if (!mesh.vertices.has(h.vertex.id)) {
            errors.push(`HalfEdge ${id}: vertex ${h.vertex.id} not found in mesh.vertices`);
        }
    }

    // 5. No NaN/Infinity in positions
    for (const [id, v] of mesh.vertices) {
        const { x, y, z } = v.position;
        if (!isFinite(x) || !isFinite(y) || !isFinite(z)) {
            errors.push(`Vertex ${id}: position has non-finite values (${x}, ${y}, ${z})`);
        }
    }

    // 6. Vertex halfEdge validity: if vertex.halfEdge is set, it must be in the mesh
    for (const [id, v] of mesh.vertices) {
        if (v.halfEdge && !mesh.halfEdges.has(v.halfEdge.id)) {
            errors.push(`Vertex ${id}: halfEdge ${v.halfEdge.id} not found in mesh.halfEdges`);
        }
    }

    // 16. Loop liveness: every half-edge reachable from a face's loop
    // roots (outerLoop + innerLoops) must exist in mesh.halfEdges.
    //
    // Rules 2/3 walk the `.next` chain through OBJECT POINTERS and never
    // consult map membership, so a loop that threads through a DELETED
    // half-edge — one evicted from `mesh.halfEdges` whose stale `.next`
    // still re-enters live edges and closes — passes them silently.
    // That is not hypothetical: the pre-unification `killEdge` on a
    // monogon circle edge left exactly this state (survivor's outerLoop
    // pointing at the deleted self-looped half-edge) and `validateMesh`
    // reported CLEAN — the silent-corruption pin that motivated the
    // ADR-080 W13 production postcondition. Found by the KEF/killEdge
    // degenerate-input probe; the killEdge bail closes that
    // producer, this rule closes the detector gap for the class.
    for (const [faceId, face] of mesh.faces) { checkWork();
        const roots: Array<[string, typeof face.outerLoop]> = [
            ['outer loop', face.outerLoop],
        ];
        for (let i = 0; i < face.innerLoops.length; i++) {
            roots.push([`inner loop ${i}`, face.innerLoops[i]]);
        }
        for (const [label, root] of roots) {
            if (!root) continue; // null outerLoop already reported by rule 2
            let h = root;
            let steps = 0;
            const maxSteps = mesh.halfEdges.size + 1;
            do {
                if (!mesh.halfEdges.has(h.id)) {
                    errors.push(
                        `Face ${faceId}: ${label} half-edge ${h.id} not found in ` +
                            `mesh.halfEdges (loop threads through a deleted half-edge)`,
                    );
                    break; // one report per loop — the walk past a dead edge is unreliable
                }
                if (!h.next) break; // rule 2 reports the broken chain
                h = h.next;
            } while (h !== root && ++steps < maxSteps);
        }
    }

    // 22. Loop membership (on unless opts.checkLoopMembership is false): a
    // half-edge labeled with a face lies on one of that face's loops.
    //
    // The converse of rule 3. Rule 3 walks each face's loop and checks
    // that its members carry the face; nothing checked that every
    // half-edge CARRYING the face is a member. A face whose loop was cut
    // in two with only one half kept (the `splitFace` fallback on a
    // T drawn stem-first, before `resolveSplitArrivalsBySector`) passes
    // rules 1–17: the kept half closes, is continuous and agrees with
    // its face, while the other half's half-edges still name the face
    // and are reachable from none of its loop roots. So does a slit
    // dropped out of both sub-loops by a split at the vertex it hangs
    // from. One report per face. O(E).
    if (opts?.checkLoopMembership ?? true) {
        const onLoop = new Set<HalfEdge>();
        const maxSteps = mesh.halfEdges.size + 1;
        for (const face of mesh.faces.values()) {
            for (const root of [face.outerLoop, ...face.innerLoops]) {
                let h: HalfEdge | null = root;
                let steps = 0;
                while (h && !onLoop.has(h) && steps++ < maxSteps) {
                    if (h.face === face) onLoop.add(h);
                    h = h.next;
                }
            }
        }
        const strays = new Map<string, { count: number; first: string }>();
        for (const [id, h] of mesh.halfEdges) {
            if (!h.face || onLoop.has(h) || !mesh.faces.has(h.face.id)) continue;
            const entry = strays.get(h.face.id);
            if (entry) entry.count++;
            else strays.set(h.face.id, { count: 1, first: id });
        }
        for (const [faceId, { count, first }] of strays) {
            errors.push(
                `Face ${faceId}: ${count} half-edge(s) labeled with it lie on none of ` +
                    `its loops (first: ${first})`,
            );
        }
    }

    // 23. Face liveness (on unless opts.checkFaceLiveness is false): a
    // half-edge's face is a face of the mesh.
    //
    // Rule 16 checks that every loop runs through live half-edges; this
    // is the other direction of the same link. Nothing checked it, so a
    // merge that deleted a face and left the half-edges of one of its
    // loops naming it passed every rule: `killEdge` dropped the dying
    // face's holes that way, and the outline of a host whose pane edge
    // was erased. One report per dead face. O(E).
    if (opts?.checkFaceLiveness ?? true) {
        const dead = new Map<string, { count: number; first: string }>();
        for (const [id, h] of mesh.halfEdges) {
            if (!h.face || mesh.faces.has(h.face.id)) continue;
            const entry = dead.get(h.face.id);
            if (entry) entry.count++;
            else dead.set(h.face.id, { count: 1, first: id });
        }
        for (const [faceId, { count, first }] of dead) {
            errors.push(
                `HalfEdge ${first}: face ${faceId} is not in the mesh ` +
                    `(${count} half-edge(s) name it)`,
            );
        }
    }

    // 11. Vertex rotation closure (on unless opts.checkRotationClosure is false).
    //
    // The canonical DCEL vertex circulation is `h = h.twin.next`,
    // walked from `v.halfEdge`. It must:
    //  - visit only outgoing half-edges of `v` (h.twin.vertex === v),
    //  - never revisit a half-edge before returning to start, and
    //  - close back on `v.halfEdge` in at most `deg(v) ≤ halfEdges.size`
    //    steps.
    //
    // A broken rotation is what hung the four bounded walkers
    // (the same family): `findHalfEdge`,
    // `findCommonFace`, `getFaceHalfEdges`, `getFaceVertices`,
    // `getConnectedComponent` all rely on this cycle closing. The
    // bounded patches catch the runaway at read time; this rule
    // catches it at write time (next `validateMesh` after the kernel
    // op that caused it), making the corruption attributable to
    // the specific op instead of bubbling up later as a renderer
    // tab-killer.
    //
    // The original signature was the arc-arc lens authoring path
    // (`makeArcEdgeWithCrossings` → `splitEdgesByCutter` → second
    // sub-arc finds a pre-existing edge between the just-split
    // intersection vertices → `makeDigonArcEdge`). Pre-fix,
    // `makeDigonArcEdge` hard-wired `b1 ↔ a2` for the outer cycle,
    // valid only when v1/v2 had degree exactly 2 on the existing
    // wire; at higher degree it created a 2-cycle that excluded
    // the rest of the fan from the rotation walk. Post-fix this
    // rule passes on the arc-arc trigger.
    //
    // ON by default since 2026-11-24; see the `checkRotationClosure`
    // parameter doc on `validateMesh`.
    const rule11 = opts?.checkRotationClosure ?? true;
    const rule11Rings = rule11 && meshStoresRadialRing(mesh);
    if (rule11) for (const [id, v] of mesh.vertices) {
        if (!v.halfEdge) continue; // isolated vertex
        if (!mesh.halfEdges.has(v.halfEdge.id)) continue; // rule 6 reports
        // ADR-110 D4 — every fan at `v`: the anchor's, and (where an edge
        // at `v` has more than one use) each fan joined through its ring.
        let fanStarts: HalfEdge[] = [v.halfEdge];
        if (rule11Rings) {
            try {
                const fans = collectVertexFans(v, mesh.loopWalkBound(), 'validateMesh');
                if (fans.length > 1) fanStarts = [v.halfEdge, ...fans.slice(1).map((f) => f[0])];
            } catch {
                // rules 25 / 29 report a ring that does not close
            }
        }
        for (const fanStart of fanStarts) {
        // ADR-109 phase 4 — this rule walks the THREADED ring, which a
        // detached wire is not in; start from a threaded half-edge.
        let start = fanStart;
        if (isDetachedWire(start)) {
            const t = threadedSuccessor(start);
            if (!t || isDetachedWire(t)) continue; // nothing threaded here
            start = t;
        }
        let h = start;
        let steps = 0;
        const maxSteps = mesh.halfEdges.size + 1;
        const visited = new Set<string>();
        let closed = false;
        while (steps <= maxSteps) {
            if (!h.twin) {
                errors.push(`Vertex ${id}: rotation reached half-edge ${h.id} with no twin at step ${steps}`);
                break;
            }
            if (h.twin.vertex !== v) {
                errors.push(`Vertex ${id}: rotation reached half-edge ${h.id} whose twin destination is not this vertex (got ${h.twin.vertex?.id ?? 'null'}) at step ${steps}`);
                break;
            }
            if (visited.has(h.id)) {
                errors.push(`Vertex ${id}: rotation revisited half-edge ${h.id} at step ${steps} without closing back to ${start.id} — outgoing-edge cycle does not close`);
                break;
            }
            visited.add(h.id);
            if (!h.twin.next) {
                errors.push(`Vertex ${id}: rotation broken at half-edge ${h.twin.id}: .next is null at step ${steps}`);
                break;
            }
            h = h.twin.next;
            steps++;
            if (h === start) {
                closed = true;
                break;
            }
        }
        if (!closed && steps > maxSteps) {
            errors.push(`Vertex ${id}: rotation walk exceeded ${maxSteps} steps without closing back to ${start.id}`);
        }
        }
    }

    // 25. The vertex ring (ADR-109). Two statements, O(H), one report
    //     each with the count:
    //
    //     (a) The stored ring is a ring: every half-edge's `rotationNext`
    //         is another half-edge of the mesh leaving the same vertex,
    //         and every half-edge is the successor of exactly one. The
    //         successor map is then a permutation of each vertex's
    //         outgoing half-edges, so every walk around a vertex closes
    //         (a vertex may have more than one cycle: the pinch of two
    //         fans that meet at a point). Catches a wire dropped from its
    //         ring, which nothing else sees: it is in no face loop.
    //     (b) The face loops follow the ring: for every threaded
    //         half-edge `h`, `h.twin.next` is the first half-edge after
    //         `h` in the ring that is not a detached wire; a detached
    //         wire is in no `.next` chain. Phases 1–4 wrote the ring
    //         alongside the threading and this was "stored equals
    //         derived"; since phase 5 nothing derives the ring for a
    //         reader, but surgery that splices face loops by hand still
    //         writes the entries it changed from the loops it built
    //         (`VertexRing.writeRingFromThreading`), and this is what
    //         checks the two agree.
    //
    //     Default ON, in a shipped build too since 2026-11-25 (the W13
    //     gate's whole-mesh check; a scoped check reads the touched rings,
    //     `ScopedValidation.ts`); `opts.checkRotationRing: false` skips it.
    if (opts?.checkRotationRing ?? true) {
        // (b) first: a disagreement here is the more specific report.
        let mismatches = 0;
        let first = '';
        for (const [id, h] of mesh.halfEdges) {
            if (isDetachedWire(h)) continue;
            const derived = h.twin ? h.twin.next : null;
            if (threadedSuccessor(h) !== derived) {
                if (mismatches === 0) {
                    first = `${id} (stored ${h.rotationNext === undefined ? 'unset'
                        : h.rotationNext?.id ?? 'null'}, derived ${derived?.id ?? 'null'})`;
                }
                mismatches++;
            }
        }
        if (mismatches > 0) {
            errors.push(
                `Vertex ring: ${mismatches} half-edge(s) store a rotationNext that differs from ` +
                    `twin.next (the face loops do not follow the ring); first: ${first}`,
            );
        }
        // (a). First the cheap reading of a sound ring: each successor
        //     leaves the half-edge's own end, no half-edge is the successor
        //     of two (the successors are as many as the half-edges), and
        //     every half-edge is someone's successor, so none points out of
        //     the mesh. Only when that fails is each fault named below, at
        //     the cost of a map (rule 25 is on in shipped builds since
        //     2026-11-25; the fast path keeps it near a tenth of the
        //     validator on a large mesh).
        if (!vertexRingSound(mesh)) {
            const ledTo = new Map<HalfEdge, number>();
            const flagged = new Set<HalfEdge>(); // A half-edge with a bad successor can be the successor of none too: counted once.
            let firstNotRing = '';
            const flag = (h: HalfEdge, why: string) => {
                if (flagged.size === 0) firstNotRing = `${h.id} (${why})`;
                flagged.add(h);
            };
            for (const h of mesh.halfEdges.values()) {
                if (!h.twin) continue; // rule 1 reports
                const r = h.rotationNext;
                if (!r) { flag(h, /* internal */ 'no successor'); continue; }
                if (mesh.halfEdges.get(r.id) !== r) { flag(h, /* internal */ `successor ${r.id} is not in the mesh`); continue; }
                if (!r.twin || r.twin.vertex !== h.twin.vertex) { flag(h, /* internal */ `successor ${r.id} leaves another vertex`); continue; }
                ledTo.set(r, (ledTo.get(r) ?? 0) + 1);
            }
            for (const h of mesh.halfEdges.values()) {
                if (!h.twin) continue;
                const n = ledTo.get(h) ?? 0;
                if (n !== 1) flag(h, /* internal */ `the successor of ${n} half-edges`);
            }
            if (flagged.size > 0) {
                errors.push(
                    `Vertex ring: ${flagged.size} half-edge(s) are not in a ring of their vertex ` +
                        `(a successor that is missing or leaves another vertex, or a half-edge ` +
                        `that is the successor of none or of several); first: ${firstNotRing}`,
                );
            }
        }
    }

    // 7. Ruled face well-formedness (ADR-002).
    //
    // Every face with `surface?.kind === 'ruled'` must satisfy:
    //   a. railA and railB are distinct half-edges on the face's own
    //      boundary loop.
    //   b. The remaining non-rail boundary half-edges are straight
    //      ("ruling" edges — they connect corresponding rail endpoints
    //      and by construction carry no arc curve).
    //   c. Geometric invariant per `ruling` variant:
    //        - 'parallel':  B(u) − A(u) is a constant vector.
    //        - 'converging': |B(u_i) − B(u_j)| / |A(u_i) − A(u_j)| is a
    //          constant scalar > 0 (the uniform scale factor). A pure
    //          parallel degenerate (scale === 1) stays tagged 'parallel'
    //          at construction, so a 'converging' tag implies a genuine
    //          non-unit scale.
    //        - 'general':  reserved, no check (Level 3, not built).
    //
    // Ruled faces are always constructed, never discovered — extrudeFace
    // and future loft/taper ops tag their output. Bugs in those
    // constructors are the primary thing this check catches.
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (!isRuledSurface(face.surface)) continue;
        const { railA, railB } = face.surface;

        // 7a. Rail membership.
        if (railA === railB) {
            errors.push(`Face ${faceId}: ruled surface railA === railB`);
            continue;
        }
        if (!mesh.halfEdges.has(railA.id)) {
            errors.push(`Face ${faceId}: ruled surface railA ${railA.id} not in mesh`);
            continue;
        }
        if (!mesh.halfEdges.has(railB.id)) {
            errors.push(`Face ${faceId}: ruled surface railB ${railB.id} not in mesh`);
            continue;
        }
        if (railA.face !== face) {
            errors.push(`Face ${faceId}: ruled surface railA ${railA.id} has face=${railA.face?.id ?? 'null'}`);
            continue;
        }
        if (railB.face !== face) {
            errors.push(`Face ${faceId}: ruled surface railB ${railB.id} has face=${railB.face?.id ?? 'null'}`);
            continue;
        }

        // Walk the boundary loop collecting non-rail half-edges. A wire
        // drawn on the face (a slit) is in no face loop since ADR-109
        // phase 4, so it is never taken for a ruling.
        let foundA = false;
        let foundB = false;
        const rulingEdges: typeof railA[] = [];
        if (!face.outerLoop) {
            errors.push(`Face ${faceId}: ruled surface face has null halfEdge`);
            continue;
        }
        let h = face.outerLoop;
        let loopSteps = 0;
        const loopMax = mesh.halfEdges.size + 1;
        do {
            if (h === railA) foundA = true;
            else if (h === railB) foundB = true;
            else rulingEdges.push(h);
            if (!h.next) break;
            h = h.next;
            loopSteps++;
        } while (h !== face.outerLoop && loopSteps < loopMax);

        if (!foundA) {
            errors.push(`Face ${faceId}: ruled surface railA ${railA.id} not on boundary loop`);
            continue;
        }
        if (!foundB) {
            errors.push(`Face ${faceId}: ruled surface railB ${railB.id} not on boundary loop`);
            continue;
        }

        // 7b. Non-rail ruling edges are straight.
        for (const re of rulingEdges) {
            if (re.curve.type !== 'line') {
                errors.push(`Face ${faceId}: ruled surface has curved non-rail edge ${re.id} on boundary (rulings must be straight)`);
            }
        }

        // 7d. ADR-026 4c-7 — a wall whose rails are trims (an Offset bump)
        // must pair one ring with itself at two offsets; checked in the
        // lazy chunk (`DevelopedDiscBump.checkTrimRailWall`).
        if (isTrimRailWall(face)) {
            const bump = developedArcImplOrNull()?.bump;
            if (bump) bump.checkTrimRailWall(face, errors);
            else errors.push(`Face ${faceId}: 7d not loaded`);
            continue;
        }

        // 7c. Geometric invariant — derive classification from geometry
        // and validate the appropriate invariant.
        const ruling = classifyRuling(face);

        // Sample both rails at matched u values, pairing aSamples[i]
        // with bSamples[i] as a ruling (the strip tessellator's
        // convention: railA forward, railB reversed — realized here by
        // evaluating railB at `1 − u`).
        //
        // The sample set is DELIBERATELY different from the
        // classifier's (validator-enforcement lane, 2026-07-25).
        // `classifyRuling` samples uniformly at u = i/4 (N=5) and only
        // returns 'parallel' / 'converging' when the invariant holds at
        // THOSE parameters with the SAME tolerance — so a validator
        // re-check on the identical grid was a tautology that could
        // never fire. Sampling here at the MIDPOINTS of the
        // classifier's intervals (1/8, 3/8, 5/8, 7/8) gives rule 7c
        // independent teeth: real drift / tessellation bugs that hide
        // between the classifier's samples now trip the invariant. The
        // three anchors {0, 1/2, 1} are shared with the classifier ON
        // PURPOSE: the parallel check's reference offset is taken at
        // u = 0, so a rail pair that is internally consistent on each
        // grid but drifts BETWEEN the grids is also caught. N=7,
        // deterministic. Tolerances unchanged.
        //
        // The converging span ratio is the exception (found by the tool fuzzer, 2026-10-17): the classifier now also requires it on THIS
        // grid, since a uniform grid cannot tell a short arc from a line
        // (equal chords, equal steps) and the face is then a valid
        // `general` ruled face, not a broken cone. The converging branch
        // below holds what the classifier checked; it guards the two
        // staying in step.
        const N = RULE7C_PARAMS.length;
        let aSamples, bSamples;
        try {
            aSamples = sampleHalfEdgeAtParameters(railA, [...RULE7C_PARAMS]);
            bSamples = sampleHalfEdgeAtParameters(
                railB,
                RULE7C_PARAMS.map((u) => 1 - u),
            );
        } catch (e) {
            errors.push(`Face ${faceId}: ruled surface rail sampling failed: ${(e as Error).message}`);
            continue;
        }

        // 'general' (also the classifier's fallback, so sampled first): no shape constraint — just verify the
        // boundary has exactly 4 edges (2 rails + 2 rulings) and that
        // the topology is well-formed (already checked above).
        if (ruling === 'general') {
            const boundarySize = rulingEdges.length + 2; // +2 for railA, railB
            if (boundarySize < 4) {
                errors.push(
                    `Face ${faceId}: ruled(general) face has ${boundarySize} boundary edges (expected >= 4)`
                );
            }
            continue;
        }

        // ADR-083 Wave 1: the length checks below read the classifier's
        // band (1e-6 of the rails' extent), so the two agree at every
        // scale; the span-ratio drift stays dimensionless.
        const lengthTol = rulingLengthTolerance([...aSamples, ...bSamples]);

        if (ruling === 'parallel') {
            // B(u) − A(u) must be the same offset for every u.
            const dx0 = bSamples[0].x - aSamples[0].x;
            const dy0 = bSamples[0].y - aSamples[0].y;
            const dz0 = bSamples[0].z - aSamples[0].z;
            let violated = false;
            for (let i = 1; i < N; i++) {
                const dxi = bSamples[i].x - aSamples[i].x;
                const dyi = bSamples[i].y - aSamples[i].y;
                const dzi = bSamples[i].z - aSamples[i].z;
                const err = Math.hypot(dxi - dx0, dyi - dy0, dzi - dz0); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
                if (err > lengthTol) {
                    errors.push(
                        `Face ${faceId}: ruled(parallel) invariant violated at u=${RULE7C_PARAMS[i]}: ` +
                        `offset drift ${err.toExponential(2)} > ${lengthTol.toExponential(2)}`
                    );
                    violated = true;
                    break;
                }
            }
            if (violated) continue;
        } else if (ruling === 'converging') {
            // |B(u_i) − B(u_j)| / |A(u_i) − A(u_j)| must be a constant
            // scale > 0 across all valid pairs. Use adjacent pairs to
            // avoid compounding numerical error.
            let referenceScale: number | null = null;
            let referenceRounding = 0;
            let violated = false;
            for (let i = 0; i < N - 1; i++) {
                const aSpan = aSamples[i].distanceTo(aSamples[i + 1]);
                const bSpan = bSamples[i].distanceTo(bSamples[i + 1]);
                if (aSpan < lengthTol) continue; // rail A locally degenerate
                const scale = bSpan / aSpan;
                const rounding = spanRatioRounding(scale, aSpan, bSpan, lengthTol);
                if (referenceScale === null) {
                    referenceScale = scale;
                    referenceRounding = rounding;
                } else if (!spanRatiosAgree(scale, rounding, referenceScale, referenceRounding)) {
                    errors.push(
                        `Face ${faceId}: ruled(converging) invariant violated: ` +
                        `scale ${scale.toFixed(6)} != reference ${referenceScale.toFixed(6)}`
                    );
                    violated = true;
                    break;
                }
            }
            if (violated) continue;
            if (referenceScale === null) { // no ratio measured
                errors.push(
                    `Face ${faceId}: ruled(converging) rail A is degenerate at every sample; the scale invariant could not be checked`,
                );
            } else if (referenceScale <= 0) {
                errors.push(`Face ${faceId}: ruled(converging) scale ${referenceScale} must be > 0`);
            }
        }
    }

    // 7.4. n-sided ruled face (ADR-100 amendment): its two rulings are
    // non-adjacent straight edges of its own outer loop, every edge of it
    // is straight, and it has no hole or wire (`RuledChain.ts`).
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (face.surface.kind !== 'ruled-chain') continue;
        const problem = ruledChainProblem(mesh, face, face.surface);
        if (problem) errors.push(`Face ${faceId}: ruled-chain surface: ${problem}`);
    }

    // 7.5. Developable Bezier face well-formedness (ADR-009 F2).
    //
    // Every face with `surface.kind === 'developable-bezier'` must
    // satisfy:
    //   a. railA and railB are distinct boundary half-edges of THIS
    //      face, both carrying cubic Bezier curves — either
    //      non-rational `bezier-cubic` or rational
    //      `rational-bezier-cubic` (F5a Phase 2b, 2026-05-11).
    //   b. The other two boundary half-edges (rulings) are straight
    //      lines — required by the (1, 3) bilinear-in-v
    //      parameterization.
    //   c. The eight control points satisfy the Lang–Röschel ladder
    //      coplanarity equations at every rung (j = 0, 1, 2). The
    //      constructor `makeDevelopableBezierFace` rejects rails that
    //      don't, but mid-edit topology bugs or post-construction
    //      mutations could break this — that's exactly what this
    //      check catches. For rational rails, the ladder check also
    //      enforces weight-proportionality (after Shelden, p. 184).
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (!isDevelopableBezier(face.surface)) continue;
        const { railA, railB } = face.surface;

        // 7.5a. Rail membership.
        if (railA === railB) {
            errors.push(`Face ${faceId}: developable-bezier railA === railB`);
            continue;
        }
        if (!mesh.halfEdges.has(railA.id)) {
            errors.push(`Face ${faceId}: developable-bezier railA ${railA.id} not in mesh`);
            continue;
        }
        if (!mesh.halfEdges.has(railB.id)) {
            errors.push(`Face ${faceId}: developable-bezier railB ${railB.id} not in mesh`);
            continue;
        }
        if (railA.face !== face) {
            errors.push(`Face ${faceId}: developable-bezier railA ${railA.id} has face=${railA.face?.id ?? 'null'}`);
            continue;
        }
        if (railB.face !== face) {
            errors.push(`Face ${faceId}: developable-bezier railB ${railB.id} has face=${railB.face?.id ?? 'null'}`);
            continue;
        }
        const railACurveType = railA.curve.type;
        if (railACurveType !== 'bezier-cubic' && railACurveType !== 'rational-bezier-cubic') {
            errors.push(`Face ${faceId}: developable-bezier railA ${railA.id} is not a cubic Bezier (curve type ${railACurveType})`);
            continue;
        }
        const railBCurveType = railB.curve.type;
        if (railBCurveType !== 'bezier-cubic' && railBCurveType !== 'rational-bezier-cubic') {
            errors.push(`Face ${faceId}: developable-bezier railB ${railB.id} is not a cubic Bezier (curve type ${railBCurveType})`);
            continue;
        }

        // Walk the boundary loop collecting non-rail half-edges.
        if (!face.outerLoop) {
            errors.push(`Face ${faceId}: developable-bezier face has null outerLoop`);
            continue;
        }
        let foundA = false;
        let foundB = false;
        const rulingEdges: HalfEdge[] = [];
        let h = face.outerLoop;
        let loopSteps = 0;
        const loopMax = mesh.halfEdges.size + 1;
        do {
            if (h === railA) foundA = true;
            else if (h === railB) foundB = true;
            else rulingEdges.push(h);
            if (!h.next) break;
            h = h.next;
            loopSteps++;
        } while (h !== face.outerLoop && loopSteps < loopMax);

        if (!foundA) {
            errors.push(`Face ${faceId}: developable-bezier railA ${railA.id} not on boundary loop`);
            continue;
        }
        if (!foundB) {
            errors.push(`Face ${faceId}: developable-bezier railB ${railB.id} not on boundary loop`);
            continue;
        }

        // 7.5b. Non-rail ruling edges are straight lines.
        for (const re of rulingEdges) {
            if (re.curve.type !== 'line') {
                errors.push(
                    `Face ${faceId}: developable-bezier face has non-line ruling edge ` +
                    `${re.id} (curve type ${re.curve.type}; rulings must be straight)`,
                );
            }
        }

        // 7.5c. Lang–Röschel: the ladder, and no ruling twist.
        const ladder = isLangRoschelDevelopable(railA, railB);
        if (!ladder.ok) {
            errors.push(
                `Face ${faceId}: developable-bezier Lang–Röschel check failed — ${ladder.reason}`,
            );
        }
    }

    // 7.6. Tangent-developable face well-formedness (ADR-031 F5c-kernel).
    //
    // Every face with `surface.kind === 'tangent-developable'` must
    // satisfy:
    //   a. The directrix is one of:
    //      - non-rational cubic Bezier (§7) with four finite controls
    //      - rational cubic Bezier (§8) with four finite controls and
    //        four positive finite weights
    //      - cubic clamped NURBS (§8) with finite controls, positive
    //        weights, non-decreasing clamped knots
    //   b. `sRange[0] < sRange[1]` with both values finite.
    //   c. **Optional defense-in-depth check** — sample the
    //      first-form's `gMixed` coefficient at a handful of `(t, s)`
    //      points. The first-form's `K` is identically zero by
    //      construction, but a directrix that's been post-construction
    //      mutated would surface here. The check samples `(t, s)` at
    //      the four corners + four edge midpoints and verifies
    //      `gMixed` is finite.
    //
    // Developability itself is by construction — see ADR-031 §D4. No
    // Lang–Röschel ladder check is needed. The rule below catches
    // post-construction mutation bugs.
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (!isTangentDevelopable(face.surface)) continue;
        const { directrix, rulingRange: sRange } = face.surface;

        // 7.6a. Directrix shape. Dispatch on the runtime tag.
        const directrixType =
            'type' in directrix
                ? directrix.type
                : ('degree' in directrix && 'knots' in directrix
                    ? `nurbs-degree-${directrix.degree}`
                    : 'unknown');

        let controlsFinite = true;
        if ('type' in directrix && directrix.type === 'bezier-cubic') {
            if (!Array.isArray(directrix.controls) || directrix.controls.length !== 4) {
                errors.push(
                    `Face ${faceId}: tangent-developable directrix has ${directrix.controls?.length ?? 'no'} ` +
                    `controls (expected 4 for a cubic Bezier).`,
                );
                continue;
            }
            for (let i = 0; i < 4; i++) {
                const c = directrix.controls[i];
                if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) {
                    errors.push(
                        `Face ${faceId}: tangent-developable directrix control ${i} has non-finite ` +
                        `components (${c?.x}, ${c?.y}, ${c?.z}).`,
                    );
                    controlsFinite = false;
                }
            }
        } else if ('type' in directrix && directrix.type === 'rational-bezier-cubic') {
            if (!Array.isArray(directrix.controls) || directrix.controls.length !== 4) {
                errors.push(
                    `Face ${faceId}: tangent-developable rational directrix has ` +
                    `${directrix.controls?.length ?? 'no'} controls (expected 4 for a cubic).`,
                );
                continue;
            }
            if (!Array.isArray(directrix.weights) || directrix.weights.length !== 4) {
                errors.push(
                    `Face ${faceId}: tangent-developable rational directrix has ` +
                    `${directrix.weights?.length ?? 'no'} weights (expected 4 for a cubic).`,
                );
                continue;
            }
            for (let i = 0; i < 4; i++) {
                const c = directrix.controls[i];
                if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) {
                    errors.push(
                        `Face ${faceId}: tangent-developable rational directrix control ${i} has non-finite ` +
                        `components (${c?.x}, ${c?.y}, ${c?.z}).`,
                    );
                    controlsFinite = false;
                }
                const w = directrix.weights[i];
                if (!Number.isFinite(w) || w <= 0) {
                    errors.push(
                        `Face ${faceId}: tangent-developable rational directrix weight ${i} = ${w} ` +
                        `is not a positive finite number.`,
                    );
                    controlsFinite = false;
                }
            }
        } else if (
            'degree' in directrix &&
            directrix.degree === 3 &&
            'knots' in directrix
        ) {
            // NURBS — sanity-check the invariants without re-running the
            // full decomposition (the kernel ran decomposition at
            // construction; this is defense against post-construction
            // mutation only).
            const nurbs = directrix;
            if (!Array.isArray(nurbs.controls) || nurbs.controls.length < 4) {
                errors.push(
                    `Face ${faceId}: tangent-developable NURBS directrix has ` +
                    `${nurbs.controls?.length ?? 'no'} controls (need ≥ 4 for cubic).`,
                );
                continue;
            }
            if (!Array.isArray(nurbs.weights) || nurbs.weights.length !== nurbs.controls.length) {
                errors.push(
                    `Face ${faceId}: tangent-developable NURBS directrix weights length ` +
                    `(${nurbs.weights?.length ?? 'no'}) mismatches controls (${nurbs.controls.length}).`,
                );
                continue;
            }
            const expectedKnotLen = nurbs.controls.length + 4;
            if (!Array.isArray(nurbs.knots) || nurbs.knots.length !== expectedKnotLen) {
                errors.push(
                    `Face ${faceId}: tangent-developable NURBS directrix knot vector length ` +
                    `${nurbs.knots?.length ?? 'no'} != n+p+2 = ${expectedKnotLen}.`,
                );
                continue;
            }
            for (let i = 0; i < nurbs.controls.length; i++) {
                const c = nurbs.controls[i];
                if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) {
                    errors.push(
                        `Face ${faceId}: tangent-developable NURBS directrix control ${i} has non-finite ` +
                        `components (${c?.x}, ${c?.y}, ${c?.z}).`,
                    );
                    controlsFinite = false;
                }
                const w = nurbs.weights[i];
                if (!Number.isFinite(w) || w <= 0) {
                    errors.push(
                        `Face ${faceId}: tangent-developable NURBS directrix weight ${i} = ${w} ` +
                        `is not a positive finite number.`,
                    );
                    controlsFinite = false;
                }
            }
            // Knot vector: clamped + non-decreasing.
            const p = 3;
            const k0 = nurbs.knots[0];
            const kEnd = nurbs.knots[nurbs.knots.length - 1];
            for (let i = 1; i <= p; i++) {
                if (nurbs.knots[i] !== k0) {
                    errors.push(
                        `Face ${faceId}: tangent-developable NURBS directrix knot vector is not ` +
                        `clamped at the start (knots[${i}]=${nurbs.knots[i]} vs knots[0]=${k0}).`,
                    );
                    controlsFinite = false;
                    break;
                }
            }
            for (let i = nurbs.knots.length - p - 1; i < nurbs.knots.length - 1; i++) {
                if (nurbs.knots[i] !== kEnd) {
                    errors.push(
                        `Face ${faceId}: tangent-developable NURBS directrix knot vector is not ` +
                        `clamped at the end (knots[${i}]=${nurbs.knots[i]} vs knots[end]=${kEnd}).`,
                    );
                    controlsFinite = false;
                    break;
                }
            }
            for (let i = 1; i < nurbs.knots.length; i++) {
                if (nurbs.knots[i] < nurbs.knots[i - 1]) {
                    errors.push(
                        `Face ${faceId}: tangent-developable NURBS directrix knot vector is not ` +
                        `non-decreasing (knots[${i}]=${nurbs.knots[i]} < knots[${i - 1}]=${nurbs.knots[i - 1]}).`,
                    );
                    controlsFinite = false;
                    break;
                }
            }
        } else {
            errors.push(
                `Face ${faceId}: tangent-developable directrix has unknown type '${directrixType}'; ` +
                `admitted: 'bezier-cubic', 'rational-bezier-cubic', NurbsCurveCubic.`,
            );
            continue;
        }
        if (!controlsFinite) continue;

        // 7.6b. sRange.
        const sMin = sRange[0];
        const sMax = sRange[1];
        if (!Number.isFinite(sMin) || !Number.isFinite(sMax)) {
            errors.push(
                `Face ${faceId}: tangent-developable sRange has non-finite components ` +
                `([${sMin}, ${sMax}]).`,
            );
            continue;
        }
        if (!(sMin < sMax)) {
            errors.push(
                `Face ${faceId}: tangent-developable sRange has s_min >= s_max ` +
                `([${sMin}, ${sMax}]).`,
            );
            continue;
        }

        // 7.6c. First-form metric sample defends against directrix
        // mutation that breaks the surface definition without
        // surfacing in (a) or (b). The math substrate's
        // `firstFormTangentDevelopable` evaluates `S_t`, `S_s` and
        // their dot products; any non-finite result here means the
        // surface is no longer well-defined.
        const samplePoints: Array<[number, number]> = [
            [0, sMin], [0, sMax], [1, sMin], [1, sMax],
            [0.5, sMin], [0.5, sMax], [0, 0.5 * (sMin + sMax)], [1, 0.5 * (sMin + sMax)],
        ];
        let sampleOk = true;
        const mathSurface = faceSurfaceToMathSurface(face.surface);
        for (const [t, s] of samplePoints) {
            try {
                const form = firstFormTangentDevelopable(mathSurface, t, s);
                if (
                    !Number.isFinite(form.ds_dt_norm) ||
                    !Number.isFinite(form.ds_ds_norm) ||
                    !Number.isFinite(form.gMixed)
                ) {
                    errors.push(
                        `Face ${faceId}: tangent-developable first-form has non-finite ` +
                        `components at (t=${t}, s=${s}).`,
                    );
                    sampleOk = false;
                    break;
                }
            } catch (e) {
                errors.push(
                    `Face ${faceId}: tangent-developable first-form sampling threw at ` +
                    `(t=${t}, s=${s}): ${(e as Error).message}`,
                );
                sampleOk = false;
                break;
            }
        }
        if (!sampleOk) continue;
    }

    // 7.7. Rational bicubic Bezier patch face well-formedness
    //      (ADR-009 F5a Phase 3d-kernel).
    //
    // Every face with `surface.kind === 'rational-bezier-bicubic-patch'`
    // must satisfy:
    //   a. `controls` is a length-16 array of finite `Vector3`s (the
    //      4×4 control net, row-major).
    //   b. `weights` is a length-16 array of positive finite numbers
    //      (the 4×4 weight net, row-major).
    //
    // **Developability is NOT checked.** Rational bicubic Bezier patches
    // are GENERALLY non-developable — `K` varies across the patch by
    // design (saddle, dome, ridge). The face kind is admitted as a
    // first-class doubly-curved surface in the kernel. Consumers that
    // need a flat pattern handle the deferral (`unfoldFace` returns
    // `null`); the validator does not flag the non-developability.
    //
    // **Boundary-consistency check** (comparing the kernel's
    // `RationalBezierCubic` half-edge curves to the four boundary
    // curves derived from rows / columns of the 4×4 net) is deferred:
    // it would require reconciling the kernel's curve-on-edge
    // representation against the math substrate's derived boundary —
    // the builder guarantees consistency at construction, and the
    // simpler "controls / weights well-formed" check below catches the
    // most common breakage (file corruption, post-construction
    // mutation of the controls / weights arrays). Future slice may add
    // the boundary-consistency cross-check.
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (!isRationalBezierBicubicPatchFace(face.surface)) continue;
        const { controls, weights } = face.surface;

        // 7.7a. Controls.
        if (!Array.isArray(controls) || controls.length !== 16) {
            errors.push(
                `Face ${faceId}: rational-bezier-bicubic-patch has ${controls?.length ?? 'no'} ` +
                `controls (expected 16 for a 4×4 control net).`,
            );
            continue;
        }
        let controlsOk = true;
        for (let i = 0; i < 16; i++) {
            const c = controls[i];
            if (
                !c ||
                !Number.isFinite(c.x) ||
                !Number.isFinite(c.y) ||
                !Number.isFinite(c.z)
            ) {
                errors.push(
                    `Face ${faceId}: rational-bezier-bicubic-patch control ${i} has non-finite ` +
                    `components (${c?.x}, ${c?.y}, ${c?.z}).`,
                );
                controlsOk = false;
            }
        }
        if (!controlsOk) continue;

        // 7.7b. Weights.
        if (!Array.isArray(weights) || weights.length !== 16) {
            errors.push(
                `Face ${faceId}: rational-bezier-bicubic-patch has ${weights?.length ?? 'no'} ` +
                `weights (expected 16 for a 4×4 weight net).`,
            );
            continue;
        }
        for (let i = 0; i < 16; i++) {
            const w = weights[i];
            if (!Number.isFinite(w) || w <= 0) {
                errors.push(
                    `Face ${faceId}: rational-bezier-bicubic-patch weight ${i} = ${w} is not a ` +
                    `positive finite number.`,
                );
            }
        }
    }

    // 7.8. NURBS surface face well-formedness (ADR-035 Phase 1).
    //
    // Every face with `surface.kind === 'nurbs-surface-bicubic'` must
    // satisfy the same well-formedness conditions the builder enforces:
    //
    //   a. `degreeU === 3` and `degreeV === 3` (bicubic only).
    //   b. `countU >= 4`, `countV >= 4`, both integers.
    //   c. `controls.length === countU * countV` with all components
    //      finite.
    //   d. `weights.length === countU * countV` with each weight a
    //      positive finite number.
    //   e. `knotsU.length === countU + 4` and `knotsV.length ===
    //      countV + 4`.
    //   f. Both knot vectors are non-decreasing, finite, and clamped
    //      at both ends with multiplicity `p + 1 = 4`.
    //   g. Both knot vectors have non-degenerate range (start !=
    //      end).
    //
    // **Developability is NOT checked.** NURBS surface faces are
    // GENERALLY non-developable by design; the kind itself is the
    // signal. Consumers needing flat patterns route through
    // `unfoldFace`, which returns `null` for this kind.
    //
    // **Boundary-consistency check** (comparing the kernel's rational
    // cubic Bezier half-edge curves to the boundary curves derived
    // from rows / columns of the surface's NURBS net) is deferred to
    // a follow-up validator slice, mirroring the deferral for rule
    // 7.7. The builder guarantees consistency at construction; this
    // rule catches the most common breakage (file corruption, post-
    // construction mutation of the surface arrays).
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (!isNurbsSurfaceBicubicFace(face.surface)) continue;
        const surf = face.surface.surface;

        // 7.8a. Degrees (bicubic only).
        if (surf.degreeU !== 3 || surf.degreeV !== 3) {
            errors.push(
                `Face ${faceId}: nurbs-surface-bicubic has degreeU=${surf.degreeU}, ` +
                `degreeV=${surf.degreeV} (only bicubic surfaces are supported).`,
            );
            continue;
        }

        // 7.8b. Counts.
        const countU = surf.uCount;
        const countV = surf.vCount;
        if (!Number.isInteger(countU) || countU < 4) {
            errors.push(
                `Face ${faceId}: nurbs-surface-bicubic has countU=${countU} ` +
                `(must be an integer ≥ 4 for a cubic surface).`,
            );
            continue;
        }
        if (!Number.isInteger(countV) || countV < 4) {
            errors.push(
                `Face ${faceId}: nurbs-surface-bicubic has countV=${countV} ` +
                `(must be an integer ≥ 4 for a cubic surface).`,
            );
            continue;
        }

        // 7.8c. Controls.
        const expectedNetSize = countU * countV;
        if (!Array.isArray(surf.controls) || surf.controls.length !== expectedNetSize) {
            errors.push(
                `Face ${faceId}: nurbs-surface-bicubic has ${surf.controls?.length ?? 'no'} ` +
                `controls (expected countU * countV = ${expectedNetSize}).`,
            );
            continue;
        }
        let controlsOk = true;
        for (let i = 0; i < expectedNetSize; i++) {
            const c = surf.controls[i];
            if (
                !c ||
                !Number.isFinite(c.x) ||
                !Number.isFinite(c.y) ||
                !Number.isFinite(c.z)
            ) {
                errors.push(
                    `Face ${faceId}: nurbs-surface-bicubic control ${i} has non-finite ` +
                    `components (${c?.x}, ${c?.y}, ${c?.z}).`,
                );
                controlsOk = false;
            }
        }
        if (!controlsOk) continue;

        // 7.8d. Weights.
        if (!Array.isArray(surf.weights) || surf.weights.length !== expectedNetSize) {
            errors.push(
                `Face ${faceId}: nurbs-surface-bicubic has ${surf.weights?.length ?? 'no'} ` +
                `weights (expected countU * countV = ${expectedNetSize}).`,
            );
            continue;
        }
        let weightsOk = true;
        for (let i = 0; i < expectedNetSize; i++) {
            const w = surf.weights[i];
            if (!Number.isFinite(w) || w <= 0) {
                errors.push(
                    `Face ${faceId}: nurbs-surface-bicubic weight ${i} = ${w} is not a ` +
                    `positive finite number.`,
                );
                weightsOk = false;
            }
        }
        if (!weightsOk) continue;

        // 7.8e, 7.8f, 7.8g. Knot vectors.
        const p = 3;
        const checkKnotVector = (
            knots: readonly number[] | undefined,
            count: number,
            name: 'knotsU' | 'knotsV',
        ): boolean => {
            const expectedLen = count + p + 1;
            if (!Array.isArray(knots) || knots.length !== expectedLen) {
                errors.push(
                    `Face ${faceId}: nurbs-surface-bicubic ${name} has length ` +
                    `${knots?.length ?? 'no'} (expected count + degree + 1 = ${expectedLen}).`,
                );
                return false;
            }
            for (let i = 0; i < knots.length; i++) {
                if (!Number.isFinite(knots[i])) {
                    errors.push(
                        `Face ${faceId}: nurbs-surface-bicubic ${name}[${i}] = ${knots[i]} is ` +
                        `not finite.`,
                    );
                    return false;
                }
            }
            for (let i = 1; i < knots.length; i++) {
                if (knots[i] < knots[i - 1]) {
                    errors.push(
                        `Face ${faceId}: nurbs-surface-bicubic ${name} is not non-decreasing ` +
                        `(${name}[${i}]=${knots[i]} < ${name}[${i - 1}]=${knots[i - 1]}).`,
                    );
                    return false;
                }
            }
            const k0 = knots[0];
            for (let i = 1; i <= p; i++) {
                if (knots[i] !== k0) {
                    errors.push(
                        `Face ${faceId}: nurbs-surface-bicubic ${name} is not clamped at the ` +
                        `start (${name}[${i}]=${knots[i]} vs ${name}[0]=${k0}).`,
                    );
                    return false;
                }
            }
            const kEnd = knots[knots.length - 1];
            for (let i = knots.length - p - 1; i < knots.length - 1; i++) {
                if (knots[i] !== kEnd) {
                    errors.push(
                        `Face ${faceId}: nurbs-surface-bicubic ${name} is not clamped at the ` +
                        `end (${name}[${i}]=${knots[i]} vs ${name}[end]=${kEnd}).`,
                    );
                    return false;
                }
            }
            if (k0 === kEnd) {
                errors.push(
                    `Face ${faceId}: nurbs-surface-bicubic ${name} has degenerate parameter ` +
                    `range (start ${k0} equals end ${kEnd}).`,
                );
                return false;
            }
            return true;
        };
        if (!checkKnotVector(surf.knotsU, countU, 'knotsU')) continue;
        if (!checkKnotVector(surf.knotsV, countV, 'knotsV')) continue;
    }

    // 8. Face inner loops (ADR-006 H4).
    //
    // Faces gained `innerLoops: HalfEdge[]` in H1 for representing
    // trimmed regions (holes). The invariants below make sure each
    // inner loop is topologically well-formed and geometrically
    // sensible relative to its outer loop, and that multiple inner
    // loops on the same face don't intersect each other.
    //
    //   8a. Each inner loop is a closed half-edge cycle.
    //   8b. Every half-edge in each inner loop has `h.face === face`.
    //   8c. Inner-loop winding is opposite the outer-loop winding
    //       (normals anti-parallel, so both produce the same outward
    //       normal for the trimmed face — per ADR-006 Layer 1).
    //   8d. Inner loop lies geometrically inside the outer loop (2D
    //       projection onto the outer-loop plane). Skipped for faces
    //       whose outer loop isn't planar within tolerance — trimmed
    //       ruled-surface containment lands later.
    //   8e. Inner loops don't cross each other or the outer loop in
    //       3D (segment-segment intersection test).
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (face.innerLoops.length === 0) continue;

        // 8a + 8b: walk each inner loop once, collect edges, verify
        // closure and face ownership. Error-emission status is tracked
        // per loop (`loopOk`) so a broken earlier loop never swallows
        // a later loop's "did not close within maxSteps" error. The
        // face-level aggregate (`anyLoopBroken`) only gates the
        // downstream geometric checks.
        const innerLoopEdges: HalfEdge[][] = [];
        let anyLoopBroken = false;
        for (let li = 0; li < face.innerLoops.length; li++) {
            const start = face.innerLoops[li];
            const edges: HalfEdge[] = [];
            const visited = new Set<HalfEdge>();
            let h: HalfEdge = start;
            const maxSteps = mesh.halfEdges.size;
            let closed = false;
            let loopOk = true;
            for (let i = 0; i < maxSteps; i++) {
                if (visited.has(h)) {
                    if (h === start) { closed = true; break; }
                    errors.push(
                        `Face ${faceId}: innerLoops[${li}] revisits half-edge ${h.id} before closing`
                    );
                    loopOk = false;
                    break;
                }
                visited.add(h);
                edges.push(h);
                if (!h.next) {
                    errors.push(`Face ${faceId}: innerLoops[${li}] broken at ${h.id} (next is null)`);
                    loopOk = false;
                    break;
                }
                h = h.next;
                if (h === start) { closed = true; break; }
            }
            if (!closed && loopOk) {
                errors.push(`Face ${faceId}: innerLoops[${li}] did not close within ${maxSteps} steps`);
                loopOk = false;
            }
            // ADR-026 4c-0: a 1- or 2-edge loop is admissible when every
            // edge is curved (full-circle arc monogon, two-arc lens).
            if (edges.length > 0 && !isAdmissibleLoopLength(edges)) {
                errors.push(
                    `Face ${faceId}: innerLoops[${li}] has only ${edges.length} edges ` +
                    `(< 3, and not all curved)`
                );
            }
            // 8b
            for (const e of edges) {
                if (e.face !== face) {
                    errors.push(
                        `Face ${faceId}: innerLoops[${li}] half-edge ${e.id} has face=${e.face?.id ?? 'null'} instead of ${faceId}`
                    );
                }
            }
            innerLoopEdges.push(edges);
            if (!loopOk) anyLoopBroken = true;
        }
        if (anyLoopBroken) continue; // skip further geometric checks on a broken loop

        // Collect outer-loop edges too for the intersection check.
        if (!face.outerLoop) continue; // already reported by rule 2
        const outerEdges = mesh.getFaceHalfEdges(face, 'outer');
        if (outerEdges.length === 0) continue;
        const outerShort = isShortLoop(outerEdges);
        if (outerShort && !isAdmissibleLoopLength(outerEdges)) continue;

        // Compute outer normal; determine if outer is planar enough to
        // run the 2D checks (8c, 8d).
        //
        // ADR-026 4c-0: a short curved loop (a monogon disc carrying a
        // nested hole) has no corner polygon — one vertex has no Newell
        // normal, two give zero — so it is read through its densified
        // boundary instead. Loops of three or more corners keep the
        // corner-based numerics unchanged.
        const outerVerts = outerEdges.map(e => e.vertex);
        // A short loop of `surface-trim`s that cannot be evaluated throws
        // `SurfaceTrimUnresolved` from densifyLoop; rule 15 reports the
        // trim, and the 8c/8d checks skip the loop (never throw here).
        const outerRing = outerShort ? densifyOrNull(outerEdges) : null;
        if (outerShort && !outerRing) continue;
        const outerPoly: { position: Vector3 }[] = outerRing
            ? outerRing.map((position) => ({ position }))
            : outerVerts;
        const outerNormal = outerShort
            ? newellNormal(outerPoly.map((p) => p.position))
            : mesh.computePathNormal(outerVerts);
        // A `trimmed-patch` face has its loops' winding and containment
        // checked in the surface's own `(u, v)` (rule 27). Its corners can
        // be coplanar while the patch bulges off them (three corners always
        // are: a sphere's octant with a window in it), so the corner
        // polygon says nothing about where a hole is: 8c and 8d skip it. So
        // does a `trimmed-rail` face, whose loops rule 21(d) checks in
        // `(u, v)`: a closed band's outer loop can take in openings its
        // seam runs through, and its corner polygon then has a
        // normal that says nothing about the holes'.
        const uvLoops = face.surface.kind === 'trimmed-patch' || face.surface.kind === 'trimmed-rail';
        const outerNormalUsable = !uvLoops && loopNormalUsable(outerNormal, outerRing);
        const outerPlanar = outerNormalUsable && isLoopPlanar(outerPoly, outerNormal.clone().normalize());
        const outerDensified: Vector3[] = outerPoly.map((p) => p.position);
        // A longer outer loop with a curved edge, on a face that really is
        // FLAT (its dense boundary lies in one plane — a curved wall's four
        // corners can be coplanar while the wall bulges off them, and that
        // face keeps the corner reading): rules 8d and 8e read it as drawn.
        const outerCurvedRing = ((): Vector3[] | null => {
            if (outerShort || !outerPlanar) return null;
            if (!outerEdges.some((e) => e.curve && e.curve.type !== 'line')) return null;
            const dense = densifyOrNull(outerEdges);
            if (!dense || dense.length < 3) return null;
            const n = newellNormal(dense);
            if (!(n.lengthSq() > 0)) return null;
            return isLoopPlanar(dense.map((position) => ({ position })), n.normalize()) ? dense : null;
        })();

        // ADR-026 §4c.4.3 — an inner loop made entirely of developed-arc
        // trims hosted on THIS face is a decal on a curved host: it has
        // no plane for 8c's Newell normal or 8d/8f's planar containment
        // to read, and rule 15(f, g) checks its containment and winding
        // in the host's developed frame instead. Skip it here.
        const developedLoop: boolean[] = innerLoopEdges.map((edges) =>
            edges.length > 0 && edges.every((e) => isIntrinsicCircleTrim(e.curve) && e.curve.hostFaceId === faceId),
        );

        // Densified rings of the SHORT curved inner loops (8c, 8d, 8f).
        // Undefined for ordinary loops, whose corner polygon is used.
        const shortInnerRings: (Vector3[] | undefined)[] = innerLoopEdges.map((edges, li) =>
            isShortLoop(edges) && !developedLoop[li] ? densifyOrNull(edges) ?? undefined : undefined,
        );

        // 8c: inner-loop winding is opposite outer. Check only when
        // both loops have well-defined non-degenerate normals.
        for (let li = 0; li < innerLoopEdges.length; li++) {
            if (developedLoop[li]) continue; // rule 15(g)
            // A longer curved hole in a flat face is read through its dense boundary too, as the outer loop is:
            // its corner polygon can wind the other way (a slot along an arc of more than half a turn, ABC 00068336).
            const ring = shortInnerRings[li] ?? (outerPlanar ? curvedLoopRing(innerLoopEdges[li]) ?? undefined : undefined);
            const innerVerts = innerLoopEdges[li].map(e => e.vertex);
            if (!ring && innerVerts.length < 3) continue;
            const innerNormal = ring ? newellNormal(ring) : mesh.computePathNormal(innerVerts);
            if (!loopNormalUsable(innerNormal, ring ?? null) || !outerNormalUsable) continue;
            if (ring) {
                // Densified normals are unnormalized (|N| = 2·area);
                // the threshold below is on the cosine.
                innerNormal.normalize();
            }
            // A longer outer loop with a curved edge is read through its
            // dense boundary, as 8d reads it: its corner polygon can wind
            // the other way (a ring with a bite out of its rim keeps a long
            // arc whose two corners, with the bite's, run clockwise).
            const outerRef = outerCurvedRing
                ? newellNormal(outerCurvedRing).normalize()
                : outerShort ? outerNormal.clone().normalize() : outerNormal;
            const dot = innerNormal.dot(outerRef);
            // Inner should be anti-parallel (dot ≈ -1) to outer; if
            // it's aligned (dot > 0.5) the winding is wrong.
            if (dot > 0.5) {
                errors.push(
                    `Face ${faceId}: innerLoops[${li}] winding is same-direction as outer ` +
                    `(dot=${dot.toFixed(3)}, expected ~ -1)`
                );
            }
        }

        // 8d: each inner loop lies inside the outer loop (planar only). Read at
        // a vertex of it that is not on the outer loop: a line across a notch
        // (ADR-108 K9 row 2) has its ends on both, neither inside nor outside.
        if (outerPlanar) {
            // A longer outer loop with a CURVED edge is read through its
            // dense boundary too: its corner polygon cuts each arc off at
            // its chord, and a hole standing in the part an arc bulges out
            // to would test "outside" (a ring in a face bounded by two
            // 157° arcs and a notch — found by ADR-026 §G slice 4).
            const polyPoints = outerShort
                ? outerDensified
                : outerCurvedRing ?? outerVerts.map(v => v.position);
            const planeNormal = outerShort ? outerNormal.clone().normalize() : outerNormal;
            // Its arcs and ellipses are read exactly, not as their chords: a hole nearer the rim than the chord sag would test
            // "outside" (a gear's tooth tips 15 µm inside a disc, ABC 00060961). A curved ruled face is read in its (u, v).
            const insideOuter = (outerShort || outerCurvedRing ? conicLoopTest(outerEdges, planeNormal) : ruledOuterLoopTest(mesh, face, outerEdges))
                ?? planarPolygonTest(polyPoints, planeNormal);
            // Each inner loop's ring and its containment test, made once
            // for the pairwise 8f check (null: a developed loop, skipped).
            const ringTests: ({ ring: Vector3[]; inside: (p: Vector3) => boolean } | null | undefined)[] = [];
            const ringTestOf = (lj: number) => {
                if (ringTests[lj] !== undefined) return ringTests[lj];
                const other = shortInnerRings[lj] ?? (developedLoop[lj] ? null : curvedLoopRing(innerLoopEdges[lj]))
                    ?? innerLoopEdges[lj].map((e) => e.vertex.position);
                return (ringTests[lj] = other.length < 3 ? null : { ring: other, inside: planarPolygonTest(other, planeNormal) });
            };
            if (opts?.checkHolePlanes) for (const li of holesOffFlatFace(() => (placedTolerance ??= loopTolerance(mesh.halfEdges.values())), face.surface.kind, outerEdges, !!outerCurvedRing, innerLoopEdges, shortInnerRings, developedLoop, planeNormal, (pts) => isLoopPlanar([...polyPoints.map((position) => ({ position })), ...pts], planeNormal.clone().normalize()))) errors.push(`Face ${faceId}: innerLoops[${li}] lies off the face's plane (inner loop must be contained in the face)`);
            for (let li = 0; li < innerLoopEdges.length; li++) {
                if (developedLoop[li]) continue; // rule 15(f)
                const ring = shortInnerRings[li];
                if (ring) {
                    // ADR-026 4c-0: a short curved loop touches the outer
                    // boundary at no vertex, so a single sample cannot
                    // speak for it — a circle can straddle an outer edge
                    // with its one vertex inside. Every ring sample must
                    // be inside. This also stands in for rule 8e, whose
                    // straight chords collapse to a POINT on a self-loop.
                    const off = ring.find((p) => !insideOuter(p));
                    if (off) {
                        errors.push(
                            `Face ${faceId}: innerLoops[${li}] (short curved loop) leaves the outer loop ` +
                            `near (${off.x.toFixed(3)}, ${off.y.toFixed(3)}, ${off.z.toFixed(3)}) ` +
                            `(inner loop must be contained in the face)`
                        );
                    }
                    // 8f: a short curved loop must not overlap another
                    // inner loop — no sample of either may lie inside the
                    // other. (Rule 8e's chord test is blind to a ring.)
                    for (let lj = 0; lj < innerLoopEdges.length; lj++) {
                        if (lj === li) continue;
                        // Two short rings: report the pair once.
                        if (shortInnerRings[lj] && lj < li) continue;
                        const other = ringTestOf(lj);
                        if (!other) continue;
                        const self = ringTestOf(li)!;
                        const overlaps = ring.some((p) => other.inside(p)) || other.ring.some((p) => self.inside(p));
                        if (overlaps) {
                            errors.push(
                                `Face ${faceId}: innerLoops[${li}] (short curved loop) overlaps ` +
                                `innerLoops[${lj}]`
                            );
                        }
                    }
                    continue;
                }
                const innerVerts = innerLoopEdges[li].map(e => e.vertex);
                if (innerVerts.length < 3) continue;
                const sample = innerVerts.find((v) => !outerVerts.includes(v));
                if (sample && !insideOuter(sample.position)) {
                    errors.push(
                        `Face ${faceId}: innerLoops[${li}] vertex ${sample.id} falls outside ` +
                        `outer loop (inner loop must be contained in the face)`
                    );
                }
            }
        }

        // 8e: inner loops don't cross each other or the outer loop.
        // Pairwise segment-segment intersection on all boundary edges.
        // The full intersection test is expensive (allocates several
        // Vector3s, runs cross products + solves), so we precompute a
        // per-edge 3D AABB and use an overlap test as a broad-phase
        // reject. For typical face topologies (outer quad + one inner
        // rect = 8 edges, 28 pairs) the broad-phase is essentially
        // free; for large faces or many holes it prevents O(n²)
        // allocation spikes when `validateMesh` runs on every command.
        const allLoops: HalfEdge[][] = [outerEdges, ...innerLoopEdges];
        // On a flat face with a curved outer loop (one of one or two arcs
        // included: a disc split once), a curved edge is tested as the
        // polyline it is drawn with, not as its chord (which is a point
        // for a ring, and for a wide arc cuts across the face). Everywhere
        // else an edge is its two ends, as before.
        const curvedOuter = outerCurvedRing ?? outerRing ?? (!outerShort && outerPlanar && curvedHolesInPlane(innerLoopEdges, (pts) => isLoopPlanar([...outerPoly, ...pts], outerNormal.clone().normalize())) || null);
        const polylineOf = (e: HalfEdge): Vector3[] | null => {
            const start = e.twin?.vertex.position;
            if (!start) return null;
            if (!curvedOuter || !e.curve || e.curve.type === 'line') return [start, e.vertex.position];
            try {
                const dense = tessellateHalfEdge(e, deviationOf(e), mesh);
                return dense.length >= 2 ? dense : [start, e.vertex.position];
            } catch (err) {
                if (err instanceof SurfaceTrimUnresolved) return [start, e.vertex.position];
                throw err;
            }
        };
        const loopPolylines: (Vector3[] | null)[][] = allLoops.map((loop) => loop.map(polylineOf));
        const aabbOf = (pts: Vector3[] | null) => {
            if (!pts) return null;
            const box = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
            for (const q of pts) {
                box.minX = Math.min(box.minX, q.x); box.maxX = Math.max(box.maxX, q.x);
                box.minY = Math.min(box.minY, q.y); box.maxY = Math.max(box.maxY, q.y);
                box.minZ = Math.min(box.minZ, q.z); box.maxZ = Math.max(box.maxZ, q.z);
            }
            return box;
        };
        const loopAabbs = loopPolylines.map((loop) => loop.map(aabbOf)), loopScale = loopPolylines.map((loop) => scaleFor(loop.flatMap((pl) => pl ?? [])));
        const aabbPad = LOOP_AABB_PAD_REL * scaleFor(loopPolylines.flat().flatMap((pl) => pl ?? []));

        for (let lA = 0; lA < allLoops.length; lA++) {
            for (let lB = lA; lB < allLoops.length; lB++) {
                const A = allLoops[lA];
                const B = allLoops[lB];
                const aabbA = loopAabbs[lA];
                const aabbB = loopAabbs[lB];
                for (let i = 0; i < A.length; i++) {
                    const eA = A[i];
                    const boxA = aabbA[i];
                    if (!boxA) continue;
                    const aStart = eA.twin?.vertex.position;
                    const aEnd = eA.vertex.position;
                    if (!aStart) continue;
                    const jStart = lA === lB ? i + 1 : 0;
                    for (let j = jStart; j < B.length; j++) {
                        const eB = B[j];
                        if (eA === eB) continue;
                        const boxB = aabbB[j];
                        if (!boxB) continue;
                        // Broad-phase: skip pairs whose AABBs don't
                        // overlap. Tolerance included so near-misses
                        // don't get dropped on floating-point jitter.
                        if (!aabbsOverlap(boxA, boxB, aabbPad)) continue;
                        const bStart = eB.twin?.vertex.position;
                        const bEnd = eB.vertex.position;
                        if (!bStart) continue;
                        // Skip shared-endpoint pairs (adjacent edges
                        // within the same loop always share a vertex).
                        if (
                            eA.vertex === eB.vertex ||
                            eA.vertex === eB.twin?.vertex ||
                            eA.twin?.vertex === eB.vertex ||
                            eA.twin?.vertex === eB.twin?.vertex
                        ) continue;
                        const pa = loopPolylines[lA][i];
                        const pb = loopPolylines[lB][j];
                        let hit: Vector3 | null = null;
                        if (pa && pb && (pa.length > 2 || pb.length > 2)) {
                            for (let x = 0; x + 1 < pa.length && !hit; x++) {
                                for (let y = 0; y + 1 < pb.length && !hit; y++) {
                                    hit = getSegmentIntersection(pa[x], pa[x + 1], pb[y], pb[y + 1]);
                                }
                            }
                            // A straight edge beside an arc or ellipse is judged against the conic, not its chords.
                            const exact = hit ? conicCrossing(eA, pa, eB, pb) : undefined;
                            if (exact !== undefined) hit = exact;
                        } else {
                            hit = getSegmentIntersection(aStart, aEnd, bStart, bEnd, segmentPairWeld(aStart, aEnd, bStart, bEnd, Math.min(loopScale[lA], loopScale[lB])));
                        }
                        const straight = (e: HalfEdge) => !e.curve || e.curve.type === 'line';
                        // Chords that meet where the curves themselves stay apart cross nothing.
                        if (hit && !(straight(eA) && straight(eB)) && curvesStandApart(mesh, eA, eB)) hit = null;
                        // Two straight edges along each other cross nowhere,
                        // but the loop overlaps itself there all the same.
                        const along = hit || !straight(eA) || !straight(eB) ? null : getCollinearOverlap(aStart, aEnd, bStart, bEnd, segmentPairWeld(aStart, aEnd, bStart, bEnd, Math.min(loopScale[lA], loopScale[lB])));
                        const at = hit ?? along;
                        if (at) {
                            const labelA = lA === 0 ? 'outer' : `innerLoops[${lA - 1}]`;
                            const labelB = lB === 0 ? 'outer' : `innerLoops[${lB - 1}]`;
                            errors.push(
                                `Face ${faceId}: ${labelA} edge ${eA.id} ${hit ? 'crosses' : 'runs along'} ${labelB} edge ${eB.id} ` +
                                `at (${at.x.toFixed(3)}, ${at.y.toFixed(3)}, ${at.z.toFixed(3)})`
                            );
                        }
                    }
                }
            }
        }
    }

    errors.push(...selfCrossingOuterLoops(mesh)); // 8g. A face without holes does not cross itself (8e: holed faces).
    // 43. A flat face's loop does not run back along itself, a bridge of no width 8g reads as no crossing (`FoldedBackLoop.ts`).
    if (opts?.checkFoldedBack ?? opts?.checkZeroArea ?? true) errors.push(...foldedBackFaces(mesh));
    // A closed solid: faces, and a face on both sides of every half-edge
    // (an attached sheet, which `isMeshClosed` reads closed, is not). Rule
    // 14 reads it as its default: a caller that
    // says nothing about closure still has a closed solid counted as one;
    // `expectClosed: false` turns it off. Only a mesh the rules above passed
    // is counted so: a broken loop is already reported. Rule 10 still needs
    // a sign, since an edit may leave a single shell inside out for the
    // command's orientation pass to turn (`normalizeShellOrientation`); the
    // W13 gate, which runs after that pass, supplies '+1'.
    const closedSolid = (opts?.inferClosedSolid ?? true) && errors.length === 0 && mesh.faces.size > 0 && everyHalfEdgeTwoFaced(mesh);

    // 9. Interior-face sign consistency (ADR-007).
    //
    // A face with `kind === 'interior'` represents a '+1' (solid) face
    // that has been trimmed against a '-1' (void) during composition.
    // Voids themselves have only exterior-facing outer faces; they never
    // carry interior faces. Enforcing this here catches composition bugs
    // that would otherwise produce inside-out geometry downstream.
    //
    // Only runs when the caller supplied `componentSign`; isolated kernel
    // tests that don't know the owning component's sign are not forced
    // to fabricate one.
    if (componentSign === '-1') {
        for (const [faceId, face] of mesh.faces) { checkWork();
            if (face.kind === 'interior') {
                errors.push(
                    `Face ${faceId}: kind='interior' is not permitted on a '-1' (void) component`
                );
            }
        }
    }

    // 10. Signed-volume sign consistency (ADR-014 Phase 6.2).
    //
    // For a CLOSED mesh whose owning Context's sign is known, the
    // mesh's signed volume must match the sign:
    //   - '+1' (solid)  → outward normals → positive signed volume
    //   - '-1' (void)   → inward normals  → negative signed volume
    //
    // Catches full-mesh inversion bugs that rules 1–8 don't surface.
    // Example: shell a unit cube inward by 1.5. Every face flips
    // direction atomically; twin pairing and loop closure all stay
    // intact, but the cube is now inside-out. The signed volume
    // changes sign — that's the residual signal we use here.
    //
    // Only runs when:
    //   - `componentSign` is supplied (caller knows the kind)
    //   - the mesh is closed (every half-edge has a non-null face on
    //     itself AND on its twin — wire/boundary edges leave the
    //     enclosed-volume formula undefined)
    //
    // We also short-circuit when there are zero faces — empty meshes
    // have signed volume 0 by convention and shouldn't trip the rule.
    if (componentSign !== undefined) {
        const v = signedVolumeViolation(mesh, componentSign, opts?.signedVolume);
        if (v) errors.push(v);
    }

    // 13. Face boundary simplicity.
    //
    // Surfaces the figure-eight face-loop corruption produced by
    // `sortEdgesAtVertex`'s tangent-plane sort at non-coplanar 3+
    // degree corners. Since ADR-109 phase 4 a face loop
    // carries no slit, so `HalfEdgeMesh.isLoopSimple` reports any twin
    // pair on it (the balanced-bracket allowance for Path Y slits is
    // gone).
    //
    // The rule reads through `face.isSimpleCache` via
    // `mesh.isFaceOuterLoopSimple(face)`, which lazily recomputes
    // only when the cache is stale (faces whose outer-loop topology
    // has been mutated since the last validation). The previous
    // disable was driven by the cost of walking every face's outer
    // loop on every `validateMesh` call; the cache reduces that
    // to "walk only the faces that changed".
    //
    // Rule 13 is gated on rule 2 success: `isFaceOuterLoopSimple`
    // delegates to `isLoopSimple`, which returns `false` for ANY
    // non-closing loop — not only the figure-eight signature. If
    // rule 2 has already reported a closure failure for the face,
    // rule 13 would add a misleading "figure-eight / non-nested twin
    // pair" error for what is really an ordinary closure problem.
    // We collect face IDs that rule 2 flagged (outerLoop null, broken
    // next chain, or non-closing within budget) and skip rule 13 for
    // those — the user already has the precise diagnosis.
    const rule2FailedFaceIds = new Set<string>();
    for (const err of errors) {
        const match = /^Face ([^:]+): (outerLoop is null|loop broken at half-edge|loop did not close within)/.exec(err);
        if (match) rule2FailedFaceIds.add(match[1]);
    }
    for (const [faceId, face] of mesh.faces) { checkWork();
        if (!face.outerLoop) continue; // rule 2 already catches null outerLoop
        if (rule2FailedFaceIds.has(faceId)) continue; // rule 2 already reported a loop issue
        if (!mesh.isFaceOuterLoopSimple(face)) {
            errors.push(
                `Face ${faceId} boundary is not simple (figure-eight / non-nested twin pair)`
            );
        }
    }

    // 20. Coplanar fold: two planar faces that share an
    //     edge and lie in one plane must face the SAME way.
    //
    //     Across a shared edge, the two faces traverse it in opposite
    //     directions, so in a flat sheet their loops wind the same way
    //     and their Newell normals agree. A pair with OPPOSITE normals
    //     is a zero-dihedral fold: one face lies on top of the other.
    //     The signature is the open-sheet case. A reversed fan
    //     sort fused the lens with the sheet's unbounded exterior, and
    //     the remainder with the outside bulge. That left two faces
    //     that cover both sides of every edge, with χ = 0 where the
    //     sheet should have χ = 1. Every rule above passes that: twins,
    //     closure, continuity and face labels are all consistent. Only
    //     the geometry shows it: the exterior-covering face winds
    //     against its neighbor.
    //
    //     A closed solid never meets this, because adjacent faces there
    //     make a real dihedral angle; a coplanar antiparallel pair is a
    //     degenerate fin whatever produced it. Curved edges are sampled
    //     so a lens has area; a face whose sampled boundary is not
    //     planar within the scale-relative band (a ruled band, a folded
    //     quad) is skipped, as is one whose normal vanishes. Faces that
    //     rule 2 reported are skipped too.
    //
    //     Antiparallel is read within the planarity band as an angle
    //     (~0.57°), and a pair inside it counts only where one face also
    //     lies within the linear tolerance (`LINEAR_REL` of the model's
    //     size) of the other's plane (2026-11-26). The angle alone took a
    //     real wedge thinner than the band for a fold: a push through a
    //     thin slab of an STL leaves 0.1° wedges whose faces stand 0.017
    //     apart (Thingi 87863), valid solids every other kernel keeps. A
    //     face folded flat lies on its neighbor at any size and still
    //     fails, as rule 36c holds an overlap to its plane. This is not a
    //     sliver filter: a needle folded shut is as much a fold as a sheet.
    //
    //     ON by default since 2026-11-26 (pass
    //     `checkCoplanarFold: false` to skip). Tried 2026-11-25, it refused
    //     83 of the 2,107 corpus cases; the grow and patch-push joins
    // and the BSP unfold fixed most. What it still
    //     refuses is a result that is folded: STL files whose own triangles
    //     fold (a source defect), and the push and Boolean results listed in
    //     host code, which refuse cleanly rather
    //     than return a folded solid.
    if (opts?.checkCoplanarFold !== false) errors.push(...checkCoplanarFold(mesh, rule2FailedFaceIds).errors);

    // 24. Planar flatness: a face of kind `planar` is flat. Its simple
    //     outer loop (slits filtered, ADR-058; a wire standing on the face
    //     is not part of its outline), with every curved edge sampled,
    //     lies within the scale-relative planarity band of its Newell
    //     plane. Every other rule reads the kind and the topology, so a
    //     face that keeps `planar` while its loop leaves the plane passes
    //     them all. The producer that motivated it: a rectangle closing
    //     on a solid's upright edge with its far side out of the box used
    //     to thread the far side into the box's face, a seven-corner
    //     `planar` face a wire's length off its plane. An imported face's
    //     tolerant edges and vertices (ADR-126 D2) may leave the plane by
    //     their tolerance, as rule 35 allows (NIST FTC 07 e2). The import's
    //     shell trial runs it, so a cone tip `buildBrepShell` could not read
    //     a surface for is refused, not built flat (NIST STC 07 e3). Faces
    //     rule 2 reported are skipped; a face with a vanishing normal is skipped
    //     (a degenerate loop is another rule's business).
    if (opts?.checkPlanarFlatness ?? true) errors.push(...checkPlanarFlatness(mesh, rule2FailedFaceIds));

    // 14. Euler–Poincaré postcondition (Mantyla 1988 §4.4).
    //
    // For a closed orientable 2-manifold the invariant
    //
    //     V − E + F − H = 2 (C − G)
    //
    // must hold, where:
    //   - V = vertex count
    //   - E = edge count (half-edges ÷ 2)
    //   - F = face count
    //   - H = sum of inner-loop counts across all faces (total holes)
    //   - C = number of connected components
    //   - G = total genus, derived as C − (V − E + F − H) / 2
    //
    // Cross-checks ADR-053's claim that the kernel produces 2-manifolds
    // in steady state. Empirical scaffolding for any future MVFS /
    // MFKRH primaries.
    //
    // The invariant does NOT hold for meshes with isolated wires or
    // boundary edges (open surfaces). In those modes the diagnostic
    // counts are still returned via `computeEulerPoincareCounts`, but
    // the rule only fails when the caller signals `expectClosed: true`.
    //
    // Isolated free vertices are NOT such a mode: they are not cells of
    // the complex, so `computeEulerPoincareCounts` omits them from both
    // `V` and `C` and the invariant holds over the manifold part. A
    // closed solid carrying a plotted point (or an erase's leftover
    // endpoint) therefore still passes under `expectClosed` — which is
    // what keeps the offset tool's closed-operand postcondition from
    // rolling back every offset once a point exists. The Mantyla formulation is
    // a postcondition on the steady-state output of an Euler-operator
    // sequence — `expectClosed` is the caller's signal that they
    // believe the sequence has terminated with a closed 2-manifold.
    if (opts?.expectClosed ?? closedSolid) {
        // The genus test alone passes an open band (an annulus reads
        // as genus 1, as a torus does), so a caller that says the mesh is
        // closed also has every boundary edge refused: a half-edge with no
        // face whose twin has one. A wire (no face on either side) is not a
        // boundary, and a closed shell carrying attached sheets is closed
        // (ADR-110 D7: their boundaries are the sheets').
        if (!closedSolid) {
            const open = firstOpenBoundary(mesh);
            if (open) {
                errors.push(`HalfEdge ${open.id}: open boundary edge (no face on one side) — not a closed 2-manifold`);
            }
        }
        const v = eulerPoincareViolation(mesh, opts?.eulerCounts);
        if (v) errors.push(v);
    }

    // 15. SurfaceTrim host resolution + endpoint-on-surface (ADR-026
    //     Phase 3). A `surface-trim` edge's geometry is a 2D `(u, v)`
    //     curve on a host face's rail-pair surface, referenced by
    //     `hostFaceId`. The by-id reference (rather than a pointer) is
    //     what keeps the edge→face dependency acyclic, but it must be
    //     validated:
    //       (a) `hostFaceId` resolves to a face that exists in the mesh
    //           (no dangling host — the ADR's named "circular reference"
    //           failure mode);
    //       (b) the host face exposes a rail pair (ruled /
    //           developable-bezier) — a SurfaceTrim on a planar / NURBS
    //           host has no `S(u, v) = (1−v)·railA(u) + v·railB(u)` to
    //           evaluate;
    //       (c) the trim's parameter-space endpoints evaluate (through
    //           the rail-pair surface) to the edge's actual topological
    //           vertices — i.e. the tessellated polyline's endpoints
    //           land within tolerance of the edge's origin / dest. This
    //           is the concrete "UV samples land within tolerance of the
    //           host surface" check: the whole polyline is on the
    //           surface by construction, so the load-bearing invariant
    //           is that the trim describes the SAME edge its half-edges
    //           connect.
    //
    //
    //     ADR-026 Phase 4c (slice 4c-2) adds, per trim:
    //       - the resolved-host cache: when bound it must be the face
    //         the mesh resolves (`cache === mesh.faces.get(hostFaceId)`);
    //         a `developed-arc` must be bound (it is evaluated mesh-free);
    //       - `offset` is finite, and non-zero only on a `developed-arc`;
    //     and for a `developed-arc`:
    //       (d) the host classifies `cylindrical | conical` (the v1
    //           closed-form classes; `torsal` is slice 4c-T);
    //       (e) a self-loop edge ⇔ `|sweepAngle| = 2π` (within TOLERANCES.developedFullSweep);
    //       (f) the ring lies strictly inside the host domain and does
    //           not overlap its own periodic copy on a closed band; the
    //           center `u` is canonical `[0, 1)` on a closed band;
    //       (g) on a self-loop, the side rule decides (exactly one side
    //           is the inside), no inner loop walks the ring forward, and
    //           the ring winds CCW about the host's front (sweep > 0) so
    //           the hole in the rail host opposes its outer loop
    //           (ADR-006), checked in the developed frame;
    //       (h) the endpoint check (c) evaluates `S + offset·N`.
    //
    //     ADR-108 D7 — a `geodesic-circle` (a circle on a wall that does
    //     not unroll) must be bound like a developed arc and is checked by
    //     `GeodesicCircleTrim`: (d) its rays integrate on the host, (e) it
    //     is a full circle on a self-loop, (f) the ring is simple, winds
    //     once, stays inside the domain and clears its periodic copy (so
    //     the disc is embedded), (i) a lifted ring (the rim of an Offset
    //     bump, `S + offset·n̂`) bounds only a cap or a bump wall, (g) as
    //     above.
    //
    //     One half-edge per twin pair carries the canonical check
    //     (both share the same curve object); we just check every
    //     surface-trim half-edge — the endpoint test is symmetric under
    //     origin/dest swap, so the twin produces the same verdict. The
    //     4c-2 descriptor checks run once per trim object.
    const descriptorVerdict = new Map<SurfaceTrim, boolean>();
    const trimHostScale = new Map<Face, number>();
    for (const [id, h] of mesh.halfEdges) {
        if (!isSurfaceTrim(h.curve)) continue;
        const trim = h.curve;
        const realHost = mesh.faces.get(trim.hostFaceId);
        if (!realHost) {
            errors.push(
                `HalfEdge ${id}: surface-trim hostFaceId ${trim.hostFaceId} ` +
                `does not resolve to a face in the mesh (dangling host reference)`,
            );
            continue;
        }
        // ADR-026 §G slice 3 — a `trimmed-rail` face hosts through its rail
        // view; a rail-pair face is its own host.
        const hostFace = railHostOf(realHost) ?? realHost;
        if (!hasRails(hostFace.surface)) {
            errors.push(
                `HalfEdge ${id}: surface-trim host face ${trim.hostFaceId} ` +
                `has surface kind '${hostFace.surface.kind}' which exposes no ` +
                `rail pair — a SurfaceTrim requires a ruled / developable-bezier ` +
                `host to evaluate S(u, v)`,
            );
            continue;
        }
        let evaluable = descriptorVerdict.get(trim);
        if (evaluable === undefined) {
            evaluable = checkTrimDescriptor(id, h, trim, hostFace, realHost, errors);
            descriptorVerdict.set(trim, evaluable);
        }
        if (!evaluable) continue;
        const origin = h.twin ? h.twin.vertex.position : null;
        if (!origin) continue; // boundary half-edge — rule 1 reports the missing twin
        const dest = h.vertex.position;
        let polyline: Vector3[] | null;
        try {
            polyline = tessellateSurfaceTrim(trim, hostFace, mesh);
        } catch (err) {
            if (!(err instanceof SurfaceTrimUnresolved)) throw err;
            errors.push(`HalfEdge ${id}: surface-trim cannot be evaluated — ${err.message}`);
            continue;
        }
        if (!polyline || polyline.length < 2) {
            errors.push(
                `HalfEdge ${id}: surface-trim tessellation against host ` +
                `${trim.hostFaceId} produced no polyline`,
            );
            continue;
        }
        // The polyline is in the uvCurve's canonical start→end order;
        // the edge may walk it in either direction, so accept the
        // smaller of the two endpoint-pairing distances.
        const first = polyline[0];
        const last = polyline[polyline.length - 1];
        const forwardErr = Math.max(
            first.distanceTo(origin), last.distanceTo(dest),
        );
        const reverseErr = Math.max(
            first.distanceTo(dest), last.distanceTo(origin),
        );
        const endpointErr = Math.min(forwardErr, reverseErr);
        let hostScale = trimHostScale.get(realHost);
        if (hostScale === undefined) {
            hostScale = surfaceTrimHostScale(mesh, realHost);
            trimHostScale.set(realHost, hostScale);
        }
        const endpointTol = SURFACE_TRIM_ENDPOINT_REL * hostScale;
        if (endpointErr > endpointTol) {
            errors.push(
                `HalfEdge ${id}: surface-trim endpoints do not land on the host ` +
                `surface at the edge's vertices (max endpoint error ` +
                `${endpointErr.toExponential(2)} > tol ${endpointTol.toExponential(2)}) — ` +
                `the uvCurve does not correspond to this edge on host ${trim.hostFaceId}`,
            );
        }
    }

    // 18. host-patch faces (ADR-026 §4c.7) — `HostPatch.validateHostPatchFaces`,
    //     reached through the lazy core (`HostPatchCore.checkHostPatchFaces`).
    errors.push(...checkHostPatchFaces(mesh));

    // 21. trimmed-rail faces (ADR-026 §G) — `TrimmedRail.validateTrimmedRailFaces`,
    //     reached through the lazy core. A face that is a region of a
    //     rail-pair surface carried by value: its boundary vertices lie on
    //     that surface, its edges stay within a chord's sagitta of it, and
    //     its loops are simple and correctly wound in `(u, v)`.
    errors.push(...checkTrimmedRailFaces(mesh, opts?.lentVertexTubes));

    // 27. trimmed-patch faces (ADR-108 K4) — `TrimmedPatch.validateTrimmedPatchFaces`,
    //     reached through the lazy core. A region of a grid-kind surface
    //     carried by value, checked as rule 21 checks a rail pair's.
    //     27(e) (ADR-006 addendum, 2026-10-18): a half-edge's parametric
    //     trim curve, only on such a face, ending on its vertices and
    //     within its tolerance of the half-edge's curve.
    errors.push(...checkTrimmedPatchFaces(mesh, opts?.lentVertexTubes));

    // 37. surface-intersection edges (ADR-106; rule 24 until 2026-11-24) —
    //     `SurfaceIntersectionEdge.validate`, reached through the lazy core.
    //     An edge that is the curve two rail-pair surfaces share: its chart
    //     is well formed, its nodes lie on both surfaces and on the
    //     `trimmed-rail` faces beside it, and it runs between the edge's
    //     two vertices.
    errors.push(...checkSurfaceIntersectionEdges(mesh));

    // 28. patch-intersection edges (ADR-108 K4) —
    //     `PatchIntersectionEdge.validate`, reached through the lazy core.
    //     The curve a grid-kind surface shares with another: its chart is
    //     well formed, its nodes lie on both surfaces, and it runs between
    //     the edge's two vertices.
    errors.push(...checkPatchIntersectionEdges(mesh, opts?.lentVertexTubes));

    // 38. Row edges (rule 35 until 2026-11-24) — `RowEdge.checkRowEdges`. A by-value trim
    //     rim on a `uv-line` or `uv-arc`, not a self-loop, its two ends the edge's two vertices.
    errors.push(...checkRowEdges(mesh));

    // 19. Arc frame orthonormality. `ArcCurve` requires
    //     `|normal| = |refAxis| = 1` and `normal · refAxis = 0`; every
    //     kernel constructor establishes that through `normalizeArcBasis`,
    //     and the loader keeps a frame outside the band verbatim so a
    //     corrupt document is reported here rather than silently repaired.
    //     Twins share one curve object, so each is checked once.
    const arcsSeen = new Set<unknown>();
    for (const [id, h] of mesh.halfEdges) {
        if (!isArc(h.curve) || arcsSeen.has(h.curve)) continue;
        arcsSeen.add(h.curve);
        if (!isArcBasisOrthonormal(h.curve, TOLERANCES.arcOrthonormality)) {
            const { normal: n, refAxis: r } = h.curve;
            errors.push(
                `HalfEdge ${id}: arc frame is not orthonormal ` +
                `(|normal| = ${n.length()}, |refAxis| = ${r.length()}, ` +
                `normal·refAxis = ${n.dot(r)}; tol ${TOLERANCES.arcOrthonormality})`,
            );
        }
    }

    // 33. Rational edge weights; 34. zero-area faces; 40. straight edges
    //     of no length (`DegeneracyRules.ts`).
    errors.push(...checkRationalEdgeWeights(mesh));
    errors.push(...checkZeroLengthLines(mesh));
    if (opts?.checkZeroArea ?? true) errors.push(...checkZeroAreaFaces(mesh, opts?.checkShortLoops));

    // 39. Ellipse edges (ADR-107 D1; rule 25 until 2026-11-24). Every field finite; the curve has
    //     not collapsed onto a segment (`|U × V| > ε·|U|·|V|`);
    //     `|sweepAngle| ≤ 2π`; the edge's two vertices are the curve's
    //     two ends (`P(startAngle)` and `P(startAngle + sweepAngle)`,
    //     either way round, within the on-curve band); and the edge is a
    //     self-loop exactly when the sweep is a full turn.
    errors.push(...checkEllipseEdges(mesh));

    // 31. A curve ends at its own vertices. The arc and Bezier analog of
    //     rule 39's end check: an arc's `P(0)` / `P(1)` (a self-loop
    //     circle's both at its one vertex), a Bezier's first and last
    //     control point (a rational one's only when that weight is
    //     positive), read the way the half-edge walks the curve.
    //     `surface-trim`, `surface-intersection` and `patch-intersection`
    //     edges already have this check in rules 15, 37 and 28. At a
    //     tolerant end the band widens by the vertex's (`TouchBand`).
    errors.push(...checkCurveEnds(mesh));
    // 41. A whole circle or ellipse stores its walk, its halves opposite (curve-sense plan C5). 42. Glued seams (ADR-308, `GluedSeamRule.ts`).
    errors.push(...checkStoredSenses(mesh.halfEdges), ...checkGluedSeams(mesh));
    // 35. ADR-126 D8: the tolerances a model carries (`ToleranceRule.ts`,
    //     lazy; until it has loaded the rule reports nothing).
    errors.push(...toleranceProblems(mesh));

    // 29. The radial ring (ADR-110). Where an edge has more than one use
    //     (three or more faces on it), `radialNext` stores the ring of its
    //     face-bearing half-edges; a one-use edge stores nothing. Every
    //     stored ring spans one edge, closes, meets each member once, and
    //     holds each use's two faces radially next to each other
    //     (`RadialRing.checkRadialRings`). ON by default, as rule 25;
    //     `opts.checkRadialRing: false` skips it.
    //     The checker is lazy (`RadialRing.ts`) and loads with the edit
    //     lane; before it has loaded, a mesh that stores a ring is reported
    //     as unchecked and the load is started. Under vitest a setup file
    //     loads it first.
    if ((opts?.checkRadialRing ?? true) && meshStoresRadialRing(mesh)) {
        const radial = radialRingImplOrNull();
        if (radial) errors.push(...radial.checkRadialRings(mesh));
        else {
            void loadRadialRing().catch(() => undefined);
            errors.push('Radial ring: a half-edge stores radialNext, and rule 29 is not loaded yet');
        }
    }

    // 30. The complex's counts (ADR-110 D5): b1 = b0 + b2 − χ is not
    //     negative (b2 from the face-side walk over the radial rings), and
    //     the cover relates to the complex as χ(complex) = χ(cover) −
    //     Σ(fans − 1) + Σ(uses − 1). With `checkVertexFans`, also D4: every
    //     half-edge is in a fan reached from its vertex's anchor. The
    //     counter is lazy, in the radial ring module, which loads with the
    //     edit lane (`EditLane.ts`); under vitest a setup file loads it.
    //     By default the counts are read only on a mesh that stores a
    //     radial ring: with one use on every edge the complex's counts are
    //     the cover's, which rule 14 reads, and the face-side walk for b2
    //     costs more than the rest of this validator on a large mesh
    //     (measured 2026-11-25: +0.8 s at 39k vertices). Passed `true`,
    //     they are read on every mesh.
    if (opts?.checkComplexCounts ?? meshStoresRadialRing(mesh)) {
        const radial = radialEdgeOpsOrNull();
        if (radial) errors.push(...radial.checkRadialCounts(mesh, meshEffectiveHoleCount(mesh), { fans: opts?.checkVertexFans ?? opts?.checkComplexCounts === true }));
        else {
            void loadRadialRing().catch(() => undefined);
            errors.push('Complex counts: rule 30 is not loaded yet');
        }
    }

    // 32. Pinched loops: see `opts.checkPinchedLoops` and `PinchedLoops.ts` (lazy;
    //     until it has loaded it reports nothing, and `opts.onNotChecked` hears so).
    if (opts?.checkPinchedLoops ?? true) {
        const pinched = pinchedLoopsImplOrNull();
        if (pinched) errors.push(...pinched.checkPinchedLoops(mesh)); else opts?.onNotChecked?.(32);
    }

    // 36. Coincident vertices and faces in one shell: `opts.checkCoincidentFaces`, `CoincidentFaces.ts` (lazy, as 32).
    if (opts?.checkCoincidentFaces ?? true) {
        const coincident = coincidentFacesImplOrNull();
        if (coincident) errors.push(...coincident.checkCoincidentFaces(mesh, { flatOverlap: opts?.checkFlatOverlap ?? false })); else opts?.onNotChecked?.(36);
    }

    // 45. Faces that share no edge do not meet (`FacesMeet.ts`; opt-in, lazy).
    if (opts?.checkFacesMeet) errors.push(...(facesMeetImplOrNull()?.checkFacesMeet(mesh) ?? []));
}

/**
 * Rule 31 — an arc's or a Bezier's curve starts and ends at its
 * half-edge's vertices. The direction is read as every sampler reads it
 * (`EdgeTessellation`): the half-edge walks the curve forward when the
 * curve's start is nearer its origin than its destination, and the twin
 * walks it backward. A self-loop's two ends must both be its one vertex,
 * so its direction (`selfLoopArcForward`) does not enter. Twins share one
 * curve object, so each is checked once.
 * @internal
 */
export function checkCurveEnds(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    const seen = new Set<unknown>();
    for (const [id, h] of mesh.halfEdges) {
        const c = h.curve;
        if (seen.has(c) || !h.twin) continue;
        let start: Vector3;
        let end: Vector3;
        const box: Vector3[] = [];
        if (c.type === 'arc') {
            start = pointOnArc(c, 0);
            end = pointOnArc(c, 1);
            box.push(c.center.clone().addScalar(c.radius), c.center.clone().subScalar(c.radius));
        } else if (
            c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic'
            || c.type === 'bezier-general' || c.type === 'rational-bezier-general'
        ) {
            const n = c.controls.length - 1;
            if (n < 1) continue;
            if ('weights' in c && !(c.weights[0] > TOLERANCES.minWeight && c.weights[n] > TOLERANCES.minWeight)) {
                seen.add(c);
                errors.push(`HalfEdge ${id}: ${c.type} has an end weight that is not positive, so it has no end point`);
                continue;
            }
            start = c.controls[0];
            end = c.controls[n];
            box.push(...c.controls);
        } else continue;
        seen.add(c);
        const origin = h.twin.vertex.position;
        const dest = h.vertex.position;
        if (![start.x, start.y, start.z, end.x, end.y, end.z].every(Number.isFinite)) {
            errors.push(`HalfEdge ${id}: ${c.type} has a non-finite end`);
            continue;
        }
        const forward = start.distanceToSquared(origin) <= start.distanceToSquared(dest);
        const gap = forward
            ? start.distanceTo(origin) + end.distanceTo(dest)
            : start.distanceTo(dest) + end.distanceTo(origin);
        box.push(origin, dest, start, end);
        // ADR-126 D4/D8: each end's band widens by its vertex's
        // (`TouchBand.vertexCheckBand`), as rule 39 reads an ellipse's.
        const band = 2 * curveEndTolerance(box) + vertexCheckBand(h.twin.vertex) + vertexCheckBand(h.vertex);
        if (gap > band) {
            errors.push(`HalfEdge ${id}: ${c.type} does not end at its vertices (gap ${gap}, tol ${band})`);
        }
    }
    return errors;
}

/**
 * Rule 15 — the per-trim descriptor checks added by ADR-026 slice 4c-2
 * (cache, offset, and 15(d–g) for a `developed-arc`). Pushes into
 * `errors`; returns `false` when the trim cannot be evaluated at all, so
 * the caller skips the endpoint check (c/h).
 */
function checkTrimDescriptor(
    id: string,
    h: HalfEdge,
    trim: SurfaceTrim,
    hostFace: Face,
    realHost: Face,
    errors: string[],
): boolean {
    const tag = `HalfEdge ${id}: surface-trim`;
    const devArc = isDevelopedArcTrim(trim);
    // ADR-108 D7 — a geodesic circle is a self-loop ring like a developed
    // arc: it needs its host bound and its own rule-15 checks.
    const geodesic = isGeodesicCircleTrim(trim);

    // Resolved-host cache (ADR-026 §4c.4.2): the face in the mesh, whose
    // surface a consumer then reads (through its rail view if it has one).
    const cached = surfaceTrimHostCache(trim);
    if (cached !== undefined && cached !== realHost) {
        errors.push(`${tag} resolved-host cache is stale`);
    } else if (cached === undefined && (devArc || geodesic)) {
        errors.push(`${tag} ${trim.uvCurve.type} resolved-host cache is unbound`);
    }

    // Offset.
    if (trim.offset !== undefined) {
        if (!Number.isFinite(trim.offset)) {
            errors.push(`${tag} offset ${trim.offset} is not finite`);
            return false;
        }
        if (trim.offset !== 0 && !devArc && !geodesic) {
            errors.push(`${tag} offset is admitted on developed-arc and geodesic-circle trims only`);
            return false;
        }
    }
    if (!isDevelopedArcTrim(trim) && !isGeodesicCircleTrim(trim)) return true;

    const impl = developedArcImplOrNull();
    if (!impl) {
        errors.push(`${tag} ${trim.uvCurve.type} evaluator not loaded`);
        return false;
    }
    if (isGeodesicCircleTrim(trim)) return impl.geodesic.checkDescriptor(h, trim, hostFace, tag, errors);
    return impl.checkDevelopedArcDescriptor(h, trim, hostFace, tag, errors);
}

/**
 * {@link densifyLoop}, or `null` when a `surface-trim` in the loop cannot
 * be evaluated (rule 15 reports it). The validator never throws.
 */
function densifyOrNull(edges: readonly HalfEdge[]): Vector3[] | null {
    try {
        return densifyLoop(edges);
    } catch (err) {
        if (err instanceof SurfaceTrimUnresolved) return null;
        throw err;
    }
}

/**
 * Diagnostic counts for the Euler–Poincaré invariant (Mantyla 1988 §4.4).
 *
 *   V − E + F − H = 2 (C − G)
 *
 * - `V` — vertex count.
 * - `E` — edge count (half-edges ÷ 2).
 * - `F` — face count (the kernel does not store an infinite outer face).
 * - `H` — total inner-loop count across all faces (each inner loop is
 *         one hole / ring on that face).
 * - `C` — number of connected components of the entity graph
 *         (vertex → outgoing half-edges → twin → next ...).
 * - `G` — derived genus: `C − (V − E + F − H) / 2`. Integer-valued and
 *         non-negative for a closed 2-manifold; fractional / negative
 *         on open meshes, isolated wires, or non-manifold corruption.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface EulerPoincareCounts {
    /** Vertices. */ readonly V: number;
    /** Edges. */ readonly E: number;
    /** Faces. */ readonly F: number;
    /** Inner loops (holes and rings), over all faces. */ readonly H: number;
    /** Connected components. */ readonly C: number;
    /** Genus, derived: `C − (V − E + F − H) / 2`. */ readonly G: number }

/**
 * Rule 10 alone: a closed mesh's signed volume against its sign, the
 * violation `validateMesh` reports in its words, or `null`. For a check
 * that runs the whole-solid rules without the per-entity ones (the
 * gate's scoped check, `ScopedValidation.ts`).
 * @internal
 */
export function signedVolumeViolation(mesh: HalfEdgeMesh, componentSign: '+1' | '-1', onVolume?: (volume: number) => void): string | null {
    if (mesh.faces.size === 0 || !isMeshClosed(mesh)) return null;
    const volume = computeSignedVolume(mesh);
    onVolume?.(volume);
    // Tiny tolerance so a near-zero (degenerate) closed mesh — e.g. a
    // flat-collapsed cuboid — emits a precise error rather than a
    // sign-flip false positive (`TOLERANCES.signedVolume`, ADR-041).
    const VOL_TOL = TOLERANCES.signedVolume;
    if (componentSign === '+1' && volume < -VOL_TOL) {
        return `Mesh: signed volume is ${volume.toFixed(6)} (expected positive for sign='+1') — likely full-shell inversion`;
    }
    if (componentSign === '-1' && volume > VOL_TOL) {
        return `Mesh: signed volume is ${volume.toFixed(6)} (expected negative for sign='-1') — likely full-shell inversion`;
    }
    return null;
}

/**
 * Rule 14's count alone: the Euler–Poincaré violation of a mesh read as
 * closed, in `validateMesh`'s words, or `null`.
 * @internal
 */
export function eulerPoincareViolation(mesh: HalfEdgeMesh, onCounts?: (counts: EulerPoincareCounts) => void): string | null {
    const counts = computeEulerPoincareCounts(mesh);
    onCounts?.(counts);
    const lhs = counts.V - counts.E + counts.F - counts.H;
    const rhs = 2 * (counts.C - counts.G);
    if (!Number.isInteger(counts.G) || counts.G < 0) {
        return `Mesh: Euler–Poincaré genus G=${counts.G} is not a non-negative integer ` +
            `(V=${counts.V}, E=${counts.E}, F=${counts.F}, H=${counts.H}, C=${counts.C}) — ` +
            `not a closed 2-manifold`;
    }
    if (lhs !== rhs) {
        return `Mesh: Euler–Poincaré invariant violated: V−E+F−H=${lhs} != 2·(C−G)=${rhs} ` +
            `(V=${counts.V}, E=${counts.E}, F=${counts.F}, H=${counts.H}, C=${counts.C}, G=${counts.G})`;
    }
    return null;
}

/**
 * Compute the Euler–Poincaré diagnostic counts for `mesh`. Always
 * available (no precondition); the formula's interpretation depends
 * on whether the mesh is a closed 2-manifold — see {@link validateMesh}
 * rule 14 for the strict-fail invariant under `expectClosed: true`.
 *
 * **The counts measure the mesh's CELL COMPLEX, and a vertex with no
 * incident half-edge is not one of its cells.** Every isolated vertex
 * is skipped — both in `V` and in `C`. This matters because the
 * kernel really does carry isolated vertices in steady state: a
 * {@link Vertex.isPoint} plotted point is one by construction, and
 * `deleteEntities` leaves an erased edge's endpoints behind as
 * another. Counting them would add 1 to `V` and 1 to `C` per vertex,
 * so `G = C − (V − E + F − H) / 2` would move by ½ each — the genus of
 * an untouched cuboid would read 2.5 because a point was plotted
 * beside it, and every consumer of the diagnostic would inherit the
 * nonsense:
 *
 *   - rule 14 under `expectClosed` fails on the non-integer `G`, so
 *     the offset tool would roll back every offset on a closed solid
 *     ("the result was not a valid solid") once any point existed;
 *   - `MeshBoolean`'s operand genus read would misdescribe the input;
 *   - {@link normalizeShellOrientation}'s `C === 1` shell gate would
 *     stop engaging, silently retiring the right-side-out repair.
 *
 * Excluding them is not a carve-out for points — it is what the
 * formula has always meant. On a mesh with no isolated vertices
 * (every fixture in the suite, every Boolean result, every builder
 * output) the returned counts are unchanged.
 *
 * Isolation is judged by INCIDENCE, not by the `halfEdge` pointer
 * alone: a vertex referenced as some half-edge's head is part of the
 * complex even if its own pointer is transiently null mid-operation.
 *
 * Reference: Mantyla, *An Introduction to Solid Modeling*, 1988, §4.4
 * — "The Euler–Poincaré formula".
 * @internal
 */
export function computeEulerPoincareCounts(mesh: HalfEdgeMesh): EulerPoincareCounts {
    // ADR-110 D5 — rule 14 counts the COVER: each fan a vertex, each use
    // an edge, over the closed shells (attached sheets are carried, D7).
    // On a mesh with one use per edge that is the count below, unchanged.
    if (meshStoresRadialRing(mesh)) {
        const ops = radialEdgeOpsOrNull();
        if (ops) return ops.coverShellCounts(mesh);
    }
    const isolated = isolatedVertices(mesh);
    const V = mesh.vertices.size - isolated.size;
    const E = mesh.halfEdges.size / 2;
    const F = mesh.faces.size;

    // Ruling (2026-10-04): a bridge is a detached wire
    // and its island stays an inner loop, but `H` skips an inner loop a
    // wire joins to the outline (`FaceRegion.effectiveHoleCount`), so the
    // count keeps the value it had while the bridge threaded the island
    // into the outline. With no wire in a face this is its inner loops.
    const H = meshEffectiveHoleCount(mesh);

    const C = countConnectedComponents(mesh, isolated);
    const G = C - (V - E + F - H) / 2;

    // ADR-110 ruling 4 — closed shells that touch along edges, each with
    // its own use of the edge and no stored ring (the form the exact
    // Boolean takes them in): counted on the cover, as with the ring. Read
    // only where the plain count fails, so no mesh it passes changes.
    if (!Number.isInteger(G) || G < 0) {
        const ops = radialEdgeOpsOrNull();
        // A shell pinched at a vertex (two fans meeting at the point
        // only, ADR-110 ruling 5 as amended 2026-11-25: kept) is counted on its
        // cover too, each fan a vertex.
        if (ops && (ops.edgeTouchingShellsWithoutRing(mesh) || ops.shellPinchedAtVertex(mesh))) {
            return ops.coverShellCounts(mesh);
        }
    }

    return { V, E, F, H, C, G };
}

/**
 * The vertices carrying no incident half-edge — the mesh's isolated
 * 0-cells: {@link Vertex.isPoint} plotted points, and the endpoints an
 * edge erase left behind.
 *
 * A vertex with edges is always the head (`h.vertex`) of at least one
 * half-edge, since both endpoints of a pair are heads of one side. So
 * "referenced as a head" is a complete incidence test, and it holds
 * even while a vertex's own `halfEdge` pointer is transiently null
 * (mid-`makeFaceEdge`, mid-`splitEdge`) — which is why the pointer
 * alone is not the test.
 * @internal
 */
export function isolatedVertices(mesh: HalfEdgeMesh): Set<Vertex> {
    const incident = new Set<Vertex>();
    for (const h of mesh.halfEdges.values()) incident.add(h.vertex);

    const isolated = new Set<Vertex>();
    for (const v of mesh.vertices.values()) {
        if (v.halfEdge === null && !incident.has(v)) isolated.add(v);
    }
    return isolated;
}

/**
 * Signed enclosed volume of a closed mesh, via the divergence theorem
 * applied to a triangle fan of each face's outer loop:
 *
 *   V = Σ_triangles (v0 · (v1 × v2)) / 6
 *
 * For a closed mesh with CCW boundary traversal (per ADR-006 outer-loop
 * convention), positive normals → positive volume, inverted shells →
 * negative volume.
 *
 * Inner loops (face holes per ADR-006) participate as triangle fans
 * with opposite winding — they subtract from the face's contribution.
 *
 * Performance: O(half-edges). Each face contributes (vertexCount - 2)
 * triangles; total work is sum of all loop walks across the mesh.
 */
/**
 * Signed volume of a CLOSED mesh by the divergence theorem, summed
 * over every face loop as wound (inner loops included). Positive when
 * the shell's normals point outward.
 *
 * Exported so the ADR-014 rule-10 check and the shell-orientation
 * normalizer decide from the SAME number — a normalizer that flipped
 * on its own reimplementation could disagree with the rule it exists
 * to satisfy.
 *
 * @internal
 */
export function computeSignedVolume(mesh: HalfEdgeMesh): number {
    // ADR-110 D7 — only the closed shells enclose anything: an attached
    // sheet (a fin) is open geometry and is left out of the sum.
    if (meshStoresRadialRing(mesh)) {
        const ops = radialEdgeOpsOrNull();
        if (ops && ops.closedShellFaces(mesh).size < mesh.faces.size) {
            return computeSignedVolume(ops.closedShellsCopy(mesh));
        }
    }
    // A shell with a curved edge or a curved face is not its corners: a
    // cylinder raised from a circle has two vertices, and the corner fan
    // below reads its volume as zero (or, once a cutter has left corners
    // on the wall, as whatever those corners happen to span — measured
    // NEGATIVE on a correctly wound notched cylinder). Such a shell is
    // measured on its faces' own surfaces, `⅓ Σ ∬ (p − o) · dA⃗`, each
    // face's flux from its moments (`computeFaceMoments`, the mass
    // properties' measure), kept per face content: a face no edit touched,
    // in this mesh or a copy of it, is not measured again. (It used to be
    // the composer's whole-shell soup, welded and healed, built afresh for
    // every check.)
    if (!isPolyhedralShell(mesh)) return momentSignedVolume(mesh);
    // About the center of the shell's box, not the world origin: far from
    // the origin the fan's terms are of size |p|³ and their rounding
    // swamps a small shell's volume.
    const o = cornerBoxCenter(mesh);
    let v6 = 0; // accumulator for 6 × signed volume
    for (const face of mesh.faces.values()) {
        if (!face.outerLoop) continue;
        if (isRuledQuad(face)) {
            // A twisted ruled quad is a bilinear patch: its flux is the
            // mean of the two diagonal fans, not either one.
            v6 += quadSignedVolume6(face.outerLoop, o);
            continue;
        }
        v6 += loopSignedVolume6(face.outerLoop, o);
        for (const inner of face.innerLoops) {
            // Inner loops walk CW relative to the face normal (ADR-006);
            // their fan contribution naturally subtracts because the
            // cross product is negated by the winding flip.
            v6 += loopSignedVolume6(inner, o);
        }
    }
    return v6 / 6;
}

/** Every edge straight and every face planar, a (flat or twisted)
 * straight-edged ruled quad, or a flat ruled face: the corners are the
 * shell. A ruled face that is neither a quad nor flat (a twisted wall a
 * cutter left more corners or a hole on) is a patch its corners do not
 * span; the shell is measured on its faces' moments. */
function isPolyhedralShell(mesh: HalfEdgeMesh): boolean {
    for (const he of mesh.halfEdges.values()) if (he.curve.type !== 'line') return false;
    for (const face of mesh.faces.values()) {
        const k = face.surface.kind;
        if (k === 'planar') continue;
        if (k !== 'ruled') return false;
        if (!isRuledQuad(face) && !isRuledFaceFlat(face)) return false;
    }
    return true;
}

/** Every corner of a `ruled` face (holes included) within the planarity
 * band of the outer loop's plane: its corner fan is its flux.
 * @internal
 */
export function isRuledFaceFlat(face: Face): boolean {
    if (!face.outerLoop) return false;
    const corners: Vertex[] = [];
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        for (const h of walkLoopStrict(start, 'computeSignedVolume')) corners.push(h.vertex);
    }
    const n = newellNormal(corners.map((v) => v.position));
    if (n.lengthSq() === 0) return false;
    return isLoopPlanar(corners, n.normalize());
}

/**
 * Check whether every vertex of a loop lies within the planarity band of
 * the plane defined by `vertices[0]` and `normal` (a `tol` looser than the
 * default widens the band; see `facePlanarityBand`). Used by H4's inner-loop
 * checks to gate 2D containment tests. Hot-path — called per-face
 * during validation, so the inner subtraction-and-dot is written
 * without Vector3 allocations.
 *
 * @internal exported for the ADR-083 collinear-triple regression tests;
 * not part of the public API.
 */
export function isLoopPlanar(
    vertices: { position: Vector3 }[],
    normal: Vector3,
    tol = FACE_PLANARITY
): boolean {
    if (vertices.length < 3) return false;
    const p0 = vertices[0].position;
    const p0x = p0.x, p0y = p0.y, p0z = p0.z;
    const nx = normal.x, ny = normal.y, nz = normal.z;

    // ADR-083 (Family 1): exact-sign + scale-relative band.
    // A loop whose vertices are ALL exactly coplanar with a
    // non-degenerate reference triple (orient3d === 0) is definitely
    // planar; otherwise every vertex must sit within a band
    // proportional to the loop's OWN extent (operand-first, D2) of
    // the passed-in `normal`'s plane. All-or-nothing, not a per-vertex skip: a near-collinear
    // triple clears the `sin(θ)` walk yet spans a plane steep against
    // the loop, and an exact zero against THAT plane says nothing
    // about distance from the loop's plane (see
    // `selectExactPlaneTriple`). A fully collinear loop yields no
    // triple and takes the band.
    const positions = vertices.map((v) => v.position);
    if (selectExactPlaneTriple(positions) !== null) return true;
    const band = facePlanarityBand(scaleFor(positions), tol, TOLERANCES.facePlanarity);
    for (let i = 1; i < vertices.length; i++) {
        const p = vertices[i].position;
        const d = Math.abs(
            (p.x - p0x) * nx +
            (p.y - p0y) * ny +
            (p.z - p0z) * nz
        );
        if (d > band) return false;
    }
    return true;
}


/**
 * 3D AABB overlap test with an inflation tolerance. Returns true if
 * the two boxes overlap in every axis after expanding each by `tol`.
 * Used by rule 8e to skip `getSegmentIntersection` on far-apart edge
 * pairs without missing near-collinear near-misses.
 */
/**
 * Is `n` a usable loop normal for rule 8? A densified ring's raw Newell
 * vector (`ring` given, `|N|` = 2·area, a length²) against Family 5's
 * deriver on the ring's own extent, `1e-12` at unit extent; a
 * `computePathNormal` result (unit, or the raw sub-floor vector) by the
 * unit band (ADR-083 Note S). Both were `lengthSq() > 1e-12`.
 */
function loopNormalUsable(n: Vector3, ring: Vector3[] | null): boolean {
    return ring
        ? n.lengthSq() >= degenerateLoopAreaFloorSq(ring, PATH_NORMAL_AREA_CALIBRATION)
        : isUnitLengthNormal(n.lengthSq());
}

function aabbsOverlap(
    a: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number; },
    b: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number; },
    tol: number
): boolean {
    if (a.maxX + tol < b.minX || b.maxX + tol < a.minX) return false;
    if (a.maxY + tol < b.minY || b.maxY + tol < a.minY) return false;
    if (a.maxZ + tol < b.minZ || b.maxZ + tol < a.minZ) return false;
    return true;
}

/**
 * 2D ray-cast point-in-polygon test on a polygon living in an
 * arbitrary 3D plane: the polygon is projected onto a plane basis built
 * from its edge 0 direction and the face normal's cross product, and the
 * returned predicate projects a query point the same way and delegates to
 * the shared `pointInLoop2D` utility.
 *
 * The polygon is projected once, with its 2D bounds
 * (`pointInBoundedLoop2D`). Rules 8d/8f ask this of every
 * sample of every short curved inner loop against the outline and against
 * each other loop; re-projecting the polygon per query made a face with a
 * few hundred round holes take minutes (ABC 00065312).
 *
 * Straight-edge only — the rule-8d caller already guards this branch
 * with `outerPlanar`, and inner loops on twisted ruled faces are not
 * yet validated (see ADR-008 / H4 follow-up for UV-space trimming).
 */
function planarPolygonTest(poly: Vector3[], normal: Vector3): (point: Vector3) => boolean {
    if (poly.length < 3) return () => false;
    const planePoint = poly[0];
    const u = poly[1].clone().sub(planePoint);
    const uLen = u.length();
    // ADR-083: zero sentinel — guards the division, not a size test.
    if (uLen < ZERO_LENGTH) return () => false;
    u.divideScalar(uLen);
    const v = normal.clone().cross(u);
    const poly2D: Point2D[] = poly.map(p => {
        const r = p.clone().sub(planePoint);
        return [r.dot(u), r.dot(v)];
    });
    const box = bounds2D(poly2D);
    const rel = new Vector3();
    return (point: Vector3) => {
        rel.copy(point).sub(planePoint);
        return pointInBoundedLoop2D(rel.dot(u), rel.dot(v), poly2D, box);
    };
}
