/**
 * ADR-118 slice 3 — the exact Boolean: select the imprinted pieces, sew
 * them, heal and validate.
 *
 * {@link exactBoolean} runs ADR-118 D2 on two closed solids:
 *
 * 1. **Imprint** (`imprintSolids`) and **classify**
 *    (`classifyImprintedPieces`), slice 2: both operands cut along every
 *    curve where they meet, every face a piece, every piece `in`, `out` or
 *    `on` the other (with its sense).
 * 2. **Select** by the Thibault–Naylor table of `Recombine.ts`
 *    (`keepsPiece`), lifted from triangles to face pieces. A shared region
 *    is kept once, from A's side.
 * 3. **Sew.** For a difference, B (cut) is turned inside out first
 *    (`turnInsideOut`: loops reversed, each surface kind's front turned
 *    over by its own convention). Then the kept pieces of both go into one
 *    mesh. At each seam (a partner pair, slice 2) the kept pieces are
 *    counted on each side: one of A and one of B are joined (A's kept half
 *    and B's kept half become twins, B's end vertices merged into A's, one
 *    curve object for the pair); two of one operand and none of the other
 *    leave that operand's edge as it is; none on either drops the seam.
 *    Two of each (four faces on one edge) would need a second use of the
 *    edge (ADR-110 `addEdgeUse`) and is refused by name for now; an odd
 *    count is refused (a selection that leaves the shell open).
 * 4. **Heal.** Coplanar flat pieces on either side of a seam are merged
 *    (`MergeController.mergeCoplanarFaces`, which re-derives the face
 *    through `rebuildFaceRegion`), and a seam vertex left between two
 *    collinear straight edges is removed. The merge refuses curved faces,
 *    so pieces of one curved surface on both sides of a seam stay two
 *    faces (no fixture leaves one).
 * 5. **Validate** (D7): `validateMesh` as a closed `+1` solid and the
 *    Euler–Poincaré counts of a closed shell set (an integral genus, not
 *    negative). The volume cross-check against the BSP engine that stood
 *    beside these while the engine was new is gone (slice 9): every
 *    Boolean fixture agreed with it.
 *
 * Never throws: every failure is a typed refusal naming its stage, and the
 * caller falls back to the BSP engine (D1). Wired into `MeshBoolean`'s
 * entries behind `BooleanOptions.exactFirst` (slice 4), which the
 * commit-time callers that ask for the curved re-fit pass (Solidify, Bake
 * Union, Bake Subtract, Intersect) while the `exactBooleanFirst` gate is on
 * (`ExactBooleanFlag.ts`, on by default).
 *
 * The solvers must have loaded: `loadFaceIntersectionSolver`,
 * `loadCurveIntersectionSolver`, `loadDevelopedArcEvaluator`, and
 * `loadHostPatchImpl` for patch walls (the volume of a patch wall is
 * measured on its tessellation, which needs the last two).
 *
 * @see ADR-118
 * @internal
 */
import { checkWork, rethrowStop } from '../WorkLimits';
import { rehostOffDroppedPieces } from '../half-edge/BandFeatures';
import { Vector3 } from '../math/linear';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { newEntityId } from '../half-edge/EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { dropStaleTrims } from '../half-edge/ParametricTrimEval';
import { meshFromJSON, meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import { developableRailsOf, tangentDevelopablesByValue } from '../half-edge/DevelopableSheetOffset';
import { plainlyFacesOut } from './InsideOutOperand';
import { computeEulerPoincareCounts, computeSignedVolume, signedVolumeViolation, validateMesh, type EulerPoincareCounts } from '../half-edge/MeshValidator';
import {
    classifyImprintedPieces, imprintSolids,
    type PieceClassifyRefusal, type SolidImprintRefusal, type SolidImprintStats,
} from '../half-edge/SolidImprint';
import { takeTouchingStubs } from '../half-edge/ImprintLineContact';
import { hasWallBetweenTrims, turnInsideOut } from '../half-edge/MirrorPlacement';
import { keepHalfWalkThroughCurve } from '../half-edge/SelfLoopSense';
import { sheetResultProblem } from './SheetBounds';
import { volumeOutOfBounds } from './VolumeBounds';
import { pinchedVertices } from '../half-edge/PinchedVertices';
import { splitPinchBetweenShells } from '../half-edge/SplitPinchBetweenShells';
import { TOLERANCE_CAP_REL, VECTOR_AREA_CLOSURE_REL } from '../math/tolerances/halfEdge';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { TRIMMED_RAIL_ON_SURFACE_REL } from '../half-edge/TrimmedRail';
import { railPairScale } from '../math/RailPairSurface';
import { computeFaceMoments } from '../half-edge/FaceArea';
import { resultThinnerThanWeld, thinnerThanWeld, withoutWeldThinShells } from './WeldThinShells';
import { M_AREA, M_VEC } from '../half-edge/SurfaceMoments';
import { meshStoresRadialRing } from '../half-edge/RadialRingCore';
import { writeRingFromThreading } from '../half-edge/VertexRing';
import { developedArcImplOrNull } from '../half-edge/DevelopedArcCore';
import { faceIntersectionSolverOrNull } from '../math/FaceIntersection';
import { curveIntersectionSolverOrNull } from '../math/CurveIntersection';
import type { SolidSide } from '../half-edge/ExactSolidClassify';
import { sheetClassifier } from '../half-edge/OpenSheetSide';
import { healSeams, loopHalves } from './FlatFaceHeal';
import { pairUsesBySide } from '../half-edge/PinchedEdgePairing';
import { keepsPiece, type BooleanOp } from './Recombine';
import { rigidSpan, withOperandWeld } from './BooleanScale';
import { withToleranceCapOf } from '../half-edge/EntityTolerance';
import { seamVerticesOntoBothSides } from './SeamVertexPoint';
import { CoincidenceRecord } from './CoincidenceRecord';
import { exactBooleanByGroups, separateGroups } from './BooleanGroups';
import { mayBorderTolerantEdge, seamGap, setVertexTolerance } from '../half-edge/ToleranceOps';
import { clearRingEntries, linkTwins, retargetEnd, setOutgoing } from '../half-edge/LinkSplice';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { noteFaceMade, recordFaceLineage, splitRoot, type FaceLineageLog } from '../half-edge/FaceLineage';
import { curveEndsOntoMapped, isRailOf, originOf, sameClosedConic, endsStraight, seamContradiction, seamEndBand, seamLine, seamReachContradiction, seatOnClosedRail, touchingSeamOnOneCurve } from './ExactBooleanSeams';
import { flatFaceIds, flattenWeldedQuads, notFlatFaceIds } from './WeldedFlatPieces';

// ─── Public types ────────────────────────────────────────────────────

/**
 * Why the exact Boolean did not return a result, by stage. Each leads the
 * operation to the BSP engine (ADR-118 D1, D6).
 *
 * - `input`: an operand has no faces (`empty-operand`), is not a closed
 *   valid shell (`not-closed`), or carries an edge with more than one use
 *   (`radial-edges`: an attached sheet; the BSP path splits those off);
 * - `imprint`, `classify`: slice 2's refusals, passed through;
 * - `select`: nothing is kept (`empty-result`: an intersection of solids
 *   apart, a difference that removes everything);
 * - `sew`: B cannot be turned inside out (`reverse-unsupported`), a kept
 *   piece has an edge whose other side was dropped and which is no seam
 *   (`open-boundary`), a seam keeps an odd number of pieces
 *   (`unbalanced-seam`), the two kept
 *   halves of a seam run the same way (`seam-sense`), or both are rails
 *   of a band on two different curve objects round a closed seam that
 *   are not one circle (`seam-rail-conflict`), or a tolerant seam would
 *   have to grow past the cap to cover the curve it drops
 *   (`tolerance-over-cap`, ADR-126 D6), or two seams cross at one point where the solids' surfaces touch
 *   (`seams-cross`: not a verdict, as the imprint may have split one
 *   vertex in two; the BSP engine is still asked, and its failure is
 *   reported as a result touching itself, `ExactBooleanPolicy`). A
 *   line the solids touch along inside a face of one is no refusal: it
 *   is kept as a touch, never shared (`ImprintLineContact`);
 * - `validate`: the result fails `validateMesh` (`invalid`; `pinched`
 *   when it touches itself at a point, ADR-034 property 4), its Euler–
 *   Poincaré counts are not those of closed shells (`euler`), its volume
 *   is outside the bounds the operands set (`volume-bounds`: a cylinder
 *   left whole inside the other solid, whose caps' sense
 *   `selfLoopArcForward` reads off the geometry as a solid's, counts as
 *   material), or a face faces in (`turned-over`: the vector area is not
 *   zero);
 * - `internal`: something threw (`threw`).
 * @internal
 */
export type ExactBooleanRefusal =
    | { stage: 'input'; reason: 'empty-operand' | 'not-closed' | 'radial-edges' }
    | { stage: 'imprint'; reason: SolidImprintRefusal }
    | { stage: 'classify'; reason: PieceClassifyRefusal }
    | { stage: 'select'; reason: 'empty-result' }
    | {
        stage: 'sew';
        reason: 'reverse-unsupported' | 'open-boundary' | 'unbalanced-seam' | 'seam-sense' | 'seam-rail-conflict' | 'tolerance-over-cap' | 'coincidence-contradicts'
            | 'seams-cross';
    }
    | { stage: 'validate'; reason: 'invalid' | 'pinched' | 'euler' | 'volume-bounds' | 'turned-over' }
    | { stage: 'internal'; reason: 'threw' };

/**
 * Milliseconds per stage.
 * @internal
 */
export interface ExactBooleanTimings {
    imprint: number;
    classify: number;
    sew: number;
    heal: number;
    validate: number;
}

/**
 * @internal
 */
export type ExactBooleanResult =
    | {
        kind: 'exact';
        mesh: HalfEdgeMesh;
        /** The result's enclosed volume (`computeSignedVolume`); 0 for an open sheet's (`PrepareExactOptions.openA`). */
        volume: number;
        stats: ExactBooleanStats;
        timings: ExactBooleanTimings;
    }
    | (ExactBooleanRefusal & { kind: 'refused'; message: string; timings: Partial<ExactBooleanTimings> });

/**
 * @internal
 */
export interface ExactBooleanStats {
    imprint: SolidImprintStats;
    /** Pieces kept from each operand. */
    keptA: number;
    keptB: number;
    /** Seams where a piece of A and a piece of B were joined. */
    joined: number;
    /** Faces merged into a neighbor on one plane by the heal. */
    healed: number;
}

/**
 * The imprint and classification of two operands, computed once and
 * shared by every operation on them ({@link sewExactBoolean} works on
 * copies and never changes it).
 * @internal
 */
export interface PreparedExactBoolean {
    /** The cut operands. */
    a: HalfEdgeMesh;
    b: HalfEdgeMesh;
    /** Seam partners by half-edge id: one half of A's edge, one half of B's. */
    partners: ReadonlyArray<{ a: string; b: string; ends?: 'straight' | 'crossed' }>;
    /** ADR-309 D1: vertex ids the imprint's edge cuts made one point (A's, B's). */
    cuts?: ReadonlyArray<{ a: string; b: string }>;
    /** Each piece's classification against the other operand, by face id. */
    sideA: ReadonlyMap<string, PieceSide>;
    sideB: ReadonlyMap<string, PieceSide>;
    stats: SolidImprintStats;
    timings: Pick<ExactBooleanTimings, 'imprint' | 'classify'>;
    /**
     * Each operand's enclosed volume as given, measured by the input
     * check. The cut operands enclose the same volumes; measuring them
     * again read every cut piece's moments afresh (ABC 00060821: 25 s of
     * a push carve's 3,564 cutter walls, most of them dropped by the sew).
     * Absent where the check did not measure: the sew measures the cut
     * operands then.
     */
    volumeA?: number;
    volumeB?: number;
    /** A is an open sheet (`PrepareExactOptions.openA`): it has no `volumeA`. */
    openA?: boolean;
    /** The imprint's weld: how far off its plane a cut piece of a flat face may lie and stay flat. */
    tol?: number;
    /** The operands' faces that were not flat before the cut, by id (`notFlatFaceIds`). */
    notFlat?: ReadonlySet<string>;
    /** The operands' faces that were flat before the cut, by id (`flatFaceIds`). */
    flat?: ReadonlySet<string>;
    /**
     * Each cut piece that has an id of its own, with the id of the
     * operand's face it was cut from (`FaceLineage.ts`). A piece that
     * still has its face's id is not listed. The sew reads it to keep a
     * face's id on a piece the result keeps (`keepIdsOnKeptPieces`).
     */
    pieceOfA?: ReadonlyMap<string, string>;
    pieceOfB?: ReadonlyMap<string, string>;
}

/**
 * @internal
 */
export interface PieceSide {
    side: SolidSide;
    sense?: 'same' | 'opposed';
}

type Refused = Extract<ExactBooleanResult, { kind: 'refused' }>;

const refused = (r: ExactBooleanRefusal, message: string, timings: Partial<ExactBooleanTimings> = {}): Refused =>
    ({ ...r, kind: 'refused', message, timings });

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// ─── Helpers ─────────────────────────────────────────────────────────

/** A copy sharing nothing with `mesh`: what a JSON round trip gives, made directly (`MeshClone.ts`). */
function copyOf(mesh: HalfEdgeMesh): HalfEdgeMesh {
    return mesh.clone();
}

// ─── Upfront bail (slice 4) ──────────────────────────────────────────

/**
 * Why the exact engine would refuse these operands without trying, or
 * `null` when it is worth running. ADR-118 slice 4: `MeshBoolean` asks
 * this before {@link exactBoolean}, so operands the engine is known not
 * to take go straight to the BSP engine without paying for the imprint and
 * the classification (seconds on curved operands). O(V + E + F), no
 * allocation beyond the scan; it never starts a solver.
 *
 * - `not-loaded`: the face-face, curve-face or developed-arc solver has
 *   not loaded (each call starts its load, so a later Boolean may run
 *   exact);
 * - `empty-operand`: an operand has no faces;
 * - `radial-edges`: an operand stores the radial ring (an attached sheet
 *   still on it; `booleanOnShells` splits those off first);
 * - `reverse-unsupported`: a difference whose B holds a wall between two
 *   trims, which `turnInsideOut` refuses (`hasWallBetweenTrims`);
 * - `face-kind-unsupported`: an operand has a `tangent-developable` face
 *   that cannot be held as the `trimmed-rail` face it is (a directrix that
 *   is not a cubic Bézier), which the imprint refuses to cut.
 * @internal
 */
export function exactBooleanSkipReason(
    a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp,
): 'not-loaded' | 'empty-operand' | 'radial-edges' | 'reverse-unsupported' | 'face-kind-unsupported' | null {
    if (a.faces.size === 0 || b.faces.size === 0) return 'empty-operand';
    if (meshStoresRadialRing(a) || meshStoresRadialRing(b)) return 'radial-edges';
    // Each OrNull call starts its own load: ask all three.
    const loaded = [faceIntersectionSolverOrNull(), curveIntersectionSolverOrNull(), developedArcImplOrNull()];
    if (loaded.some((x) => x === null)) return 'not-loaded';
    // A tangent developable is cut as the `trimmed-rail` face it is (`exactBoolean`).
    for (const m of [a, b]) {
        for (const f of m.faces.values()) if (f.surface.kind === 'tangent-developable' && developableRailsOf(m, f) === null) return 'face-kind-unsupported';
    }
    if (op === 'difference' && hasWallBetweenTrims(b)) return 'reverse-unsupported';
    return null;
}

// ─── Prepare: imprint and classify (slice 2) ─────────────────────────

/**
 * How {@link prepareExactBoolean} may treat its operands.
 * @internal
 */
export interface PrepareExactOptions {
    /**
     * The operands are the caller's to give away (a worker's job, read
     * from its message): they are cut where they are, not copied first,
     * and are not to be read afterwards.
     */
    consume?: boolean;
    /**
     * A is an open sheet, not a closed solid: B is joined to it or cut from
     * it beside the sheet, where its faces have a front and a back
     * (`sheetClassifier`). Refused (`open-boundary`) where the result would
     * lose any of the sheet's open edge: what is inside is not decided there.
     */
    openA?: boolean;
}

/**
 * Check the operands, imprint them and classify their pieces. Never
 * throws.
 * @internal
 */
export function prepareExactBoolean(a: HalfEdgeMesh, b: HalfEdgeMesh, opts: PrepareExactOptions = {}): PreparedExactBoolean | Refused {
    return withToleranceCapOf([a, b], () => prepare(a, b, opts));
}

function prepare(a: HalfEdgeMesh, b: HalfEdgeMesh, opts: PrepareExactOptions): PreparedExactBoolean | Refused {
    try {
        if (a.faces.size === 0 || b.faces.size === 0) return refused({ stage: 'input', reason: 'empty-operand' }, /* internal */ 'An operand has no faces.');
        if (meshStoresRadialRing(a) || meshStoresRadialRing(b)) {
            return refused({ stage: 'input', reason: 'radial-edges' }, /* internal */ 'An operand has an edge with more than one use.');
        }
        const volumes: Array<number | undefined> = [];
        // The volume (rule 10) of an operand that plainly faces out is measured once the imprint and the classification
        // stand: most refusals come from those, and need none (ABC 00069097: 45 s). An imprint in place cuts the operand it would measure.
        const late: (() => string | null)[] = [];
        for (const [i, m] of [a, b].entries()) {
            if (i === 0 && opts.openA) {
                const errs = validateMesh(m);
                if (errs.length > 0) return refused({ stage: 'input', reason: 'not-closed' }, `Operand ${'AB'[i]}: ${errs.slice(0, 2).join('; ')}`);
                continue;
            }
            const wait = opts.consume !== true && plainlyFacesOut(m);
            const errs = validateMesh(m, wait ? undefined : '+1', { expectClosed: true, signedVolume: (v) => { volumes[i] = v; } });
            if (errs.length > 0) return refused({ stage: 'input', reason: 'not-closed' }, `Operand ${'AB'[i]}: ${errs.slice(0, 2).join('; ')}`);
            if (wait) late.push(() => { const e = signedVolumeViolation(m, '+1', (v) => { volumes[i] = v; }); return e && `Operand ${'AB'[i]}: ${e}`; });
        }
        const t0 = now();
        // Read before the imprint: one that consumes the operands cuts them in place.
        const notFlat = notFlatFaceIds([a, b]);
        const flat = flatFaceIds([a, b]);
        const idsA = new Set(a.faces.keys()), idsB = new Set(b.faces.keys());
        const { value: imp, log } = recordFaceLineage(() => imprintSolids(a, b, { inPlace: opts.consume === true, openA: opts.openA }));
        const t1 = now();
        if (imp.kind === 'refused') return refused({ stage: 'imprint', reason: imp.reason }, imp.message, { imprint: t1 - t0 });
        const pieceOfA = piecesOf(imp.a, idsA, log), pieceOfB = piecesOf(imp.b, idsB, log);
        flattenWeldedQuads(imp.a, notFlat, imp.tol, { flat, pieceOf: (id) => pieceOfA.get(id) });
        flattenWeldedQuads(imp.b, notFlat, imp.tol, { flat, pieceOf: (id) => pieceOfB.get(id) });
        const cls = classifyImprintedPieces(imp, opts.openA ? sheetClassifier : undefined);
        const t2 = now();
        const timings = { imprint: t1 - t0, classify: t2 - t1 };
        if (cls.kind === 'refused') return refused({ stage: 'classify', reason: cls.reason }, `Face ${cls.face.id}: ${cls.message}`, timings);
        for (const measure of late) {
            const inverted = measure();
            if (inverted) return refused({ stage: 'input', reason: 'not-closed' }, inverted);
        }
        const sides = (xs: typeof cls.a) => new Map(xs.map((c) => [c.face.id, { side: c.side, sense: c.sense }] as const));
        return {
            a: imp.a,
            b: imp.b,
            partners: imp.partners.map((p) => ({ a: p.a.id, b: p.b.id, ends: p.ends })),
            cuts: imp.cuts,
            sideA: sides(cls.a),
            sideB: sides(cls.b),
            stats: imp.stats,
            timings,
            volumeA: volumes[0],
            volumeB: volumes[1],
            openA: opts.openA,
            tol: imp.tol,
            notFlat,
            flat,
            pieceOfA,
            pieceOfB,
        };
    } catch (e) {
        rethrowStop(e);
        return refused({ stage: 'internal', reason: 'threw' }, e instanceof Error ? e.message : String(e));
    }
}

/** The faces of the cut operand `mesh` cut from a face of `original` (ids), each with that face's id. */
function piecesOf(mesh: HalfEdgeMesh, original: ReadonlySet<string>, log: FaceLineageLog): Map<string, string> {
    const out = new Map<string, string>();
    for (const id of mesh.faces.keys()) {
        if (original.has(id)) continue;
        const root = splitRoot(log, id);
        if (root !== id && original.has(root)) out.set(id, root);
    }
    return out;
}

// ─── Select, sew, heal, validate ─────────────────────────────────────

/** The sewn result before healing, or a refusal. */
type Sewn = { kind: 'sewn'; mesh: HalfEdgeMesh; seamHalves: Set<string>; seamVertices: Set<string>; keptA: number; keptB: number; joined: number; rank: (face: Face) => number };

/**
 * Why the result's faces cannot all face out, or `null`: a closed surface
 * whose faces all face the same way (out) has zero vector area
 * (`∮ n dA = 0`), each face measured on its own surface
 * (`computeFaceMoments`). A face turned over adds twice its own. The
 * validator cannot see it where a face's front is read off the geometry:
 * a whole circle (a cap's rim) is walked the way `selfLoopArcForward`
 * reads off its two faces.
 */
function facesTurnedOver(mesh: HalfEdgeMesh): string | null {
    const o = new Vector3();
    const vec = new Vector3();
    let area = 0;
    for (const f of mesh.faces.values()) {
        checkWork();
        const m = computeFaceMoments(mesh, f, o);
        area += m[M_AREA];
        vec.x += m[M_VEC]; vec.y += m[M_VEC + 1]; vec.z += m[M_VEC + 2];
    }
    if (!(area > 0) || vec.length() <= VECTOR_AREA_CLOSURE_REL * area) return null;
    return `The result's faces do not all face out: their vector area is ${vec.length().toPrecision(3)} over an area of ${area.toPrecision(6)}.`;
}

function sew(p: PreparedExactBoolean, op: BooleanOp): Sewn | Refused {
    const [ca, cb] = withToleranceCapOf([p.a, p.b], () => [copyOf(p.a), copyOf(p.b)]);
    // A whole circle's walk is its stored sense (curve-sense plan), which a copy keeps and B's turn
    // turns over: no walk is re-read once the pieces are sewn.
    const keep = (side: 'A' | 'B', c: PieceSide | undefined): boolean =>
        !!c && keepsPiece(side, c.side, c.sense === 'same', op);
    // A line B only touches A along, from an edge of a face the difference does not keep to nowhere.
    const stubs = op === 'difference'
        ? takeTouchingStubs(ca, cb, p.partners, (f) => { const c = p.sideB.get(f.id); return !c || keep('B', c); }, p.tol ?? activeWeldTolerance())
        : new Set<string>();
    if (op === 'difference') {
        const why = turnInsideOut(cb);
        if (why) return refused({ stage: 'sew', reason: 'reverse-unsupported' }, /* internal */ `B cannot be turned inside out: ${why}.`);
    }
    const keptA = new Set([...ca.faces.values()].filter((f) => keep('A', p.sideA.get(f.id))));
    const keptB = new Set([...cb.faces.values()].filter((f) => keep('B', p.sideB.get(f.id))));
    if (keptA.size + keptB.size === 0) {
        return refused({ stage: 'select', reason: 'empty-result' }, /* internal */ `The ${op} keeps no piece of either solid.`);
    }
    const kept = (h: HalfEdge | null): boolean => !!h && !!h.face && (keptA.has(h.face) || keptB.has(h.face));
    // A line the solids touch along inside a face of one
    // (`ImprintLineContact`) is kept as a touch, never shared, as points
    // are (decided 2026-12-09): each solid keeps its own surface there,
    // the face with no edge along the line, the other solid's edge (or
    // face) as it was. Where the result keeps surface on both sides of the
    // line, two of its solids touch along it, or one touches itself there.
    // Sharing the line would take an edge with free ends inside the face,
    // a wire for one of its uses, which no face of a closed shell holds
    // (fuzz hunt 4293349a53, run 70: a box's edge 7e-7 into a cylinder's
    // wall, refused in both orders) (#627).

    // Seams: the kept halves on each side, B's ends merged into A's.
    // Only a joined seam's ends are merged: a seam no kept piece crosses
    // (the solids touch there, as a box's face touches a wedge's corner
    // edge) leaves each solid its own vertices there, two shells that
    // touch, not one shell pinched at a vertex the heal would then take
    // from one of them (the verb fuzzer, seed 3). Where those pairs lie in
    // one shell of the result, it is a solid touching itself, kept so,
    // nothing shared there (decided 2026-12-20; ADR-034 property 5).
    const vmap = new Map<Vertex, Vertex>();
    // ADR-309 D1, D3: every end the sew judges one point, decided once, kept as one class.
    // No pair's band is below the Boolean's own (`seamEndBand` adds each vertex's band to it).
    const record = new CoincidenceRecord((u, v) => seamEndBand(p.tol, u, v), p.tol ?? activeWeldTolerance());
    for (const c of p.cuts ?? []) {
        const va = ca.vertices.get(c.a), vb = cb.vertices.get(c.b);
        const no = va && vb ? record.join(va, vb, `cut ${c.a}`) : null;
        if (no) return refused(...seamContradiction(no.at, no.u, no.v, no.gap));
    }
    const joins: Array<{ x: HalfEdge; y: HalfEdge }> = [];
    const seamHalves = new Set<HalfEdge>();
    const seamVertices = new Set<Vertex>();
    for (const pr of p.partners) {
        if (stubs.has(pr.b)) continue;
        const ha = ca.halfEdges.get(pr.a);
        const hb = cb.halfEdges.get(pr.b);
        if (!ha || !hb || !ha.twin || !hb.twin) {
            return refused({ stage: 'internal', reason: 'threw' }, /* internal */ `Seam ${pr.a} / ${pr.b} not found in the copies.`);
        }
        const a0 = originOf(ha), a1 = ha.vertex;
        const b0 = originOf(hb), b1 = hb.vertex;
        const kA = [ha, ha.twin].filter(kept);
        const kB = [hb, hb.twin].filter(kept);
        if (kA.length === 2 && kB.length === 2) {
            // The two solids touch along this seam and nowhere across it.
            // Each keeps its own edge, on its own vertices: solids that
            // only touch along an edge share nothing there (decided
            // 2026-12-19, amending ADR-110), as at a point.
            const straight = endsStraight(pr, op, a0, a1, b0, b1);
            // B's ends take A's position, so the two edges coincide exactly:
            // two imprints of one point can differ in the last bits, and in
            // one frame and not in another (a cylinder's wall read at a
            // half turn, 1e-15 off its axis plane; the metamorphic check,
            // OCCT bfuse_complex J1 moved).
            for (const [vb, va] of [[b0, straight ? a0 : a1], [b1, straight ? a1 : a0]] as const) {
                const gap = vb.position.distanceTo(va.position);
                // ADR-309 D3: the imprint made these one seam, so its ends one point each.
                const no = record.join(va, vb, pr.a);
                if (no) return refused(...seamContradiction(no.at, no.u, no.v, no.gap));
                if (gap > activeWeldTolerance()) continue;
                vb.position.copy(va.position);
                // B's curves and faces there now miss the point by the gap
                // (a half-cylinder's top line 1e-6 off a box's edge: its arc
                // 1.3e-6 off its end, fuzz hunt 4293349a53): the point takes
                // it as its tolerance, on whichever vertex the join keeps (ADR-126 D8).
                if (gap > resolutionAt(hb, rigidSpan([ca, cb]))) for (const v of [vb, va]) v.tol = Math.max(v.tol ?? 0, (vb.tol ?? 0) + gap);
            }
            // Two edges on one curve: a line and the arc tangent to it
            // within the weld (fuzz hunt fb9ff3ce53) take one.
            touchingSeamOnOneCurve(ha, hb);
            // An end the imprint put on a straight edge of the other solid
            // (a short box against a tall one's edge) joins nothing now:
            // the heal takes it back out where it is collinear.
            for (const v of [a0, a1, b0, b1]) seamVertices.add(v);
            continue;
        }
        const straight = endsStraight(pr, op, a0, a1, b0, b1);
        const ends: Array<[Vertex, Vertex]> = [[b0, straight ? a0 : a1], [b1, straight ? a1 : a0]];
        seamVertices.add(a0); seamVertices.add(a1);
        for (const h of [...kA, ...kB]) seamHalves.add(h);
        const n = kA.length + kB.length;
        if (n === 0 || (kA.length === 2 && kB.length === 0) || (kA.length === 0 && kB.length === 2)) continue;
        if (kA.length === 1 && kB.length === 1) {
            for (const [vb, va] of ends) {
                // Two seams that cross where the surfaces touch (a tube
                // grazing a wall, crossing it on both sides of the point):
                // B's imprint holds one vertex there and A's two, one on
                // each pair of opposite pieces. Each kept piece of B runs
                // between both of A's, so a face of the result would
                // touch itself at that point (ADR-034 property 4), unless
                // the imprint split one vertex of A in two: the BSP
                // engine is asked.
                const was = vmap.get(vb);
                // ADR-309 D3: one vertex of B is one point: the imprint made it the end of
                // seams whose ends on A lie apart, or the end of a seam whose other end is
                // apart from it. Either way the decisions contradict each other.
                const no = record.join(va, vb, pr.a);
                if (no) return refused(...seamContradiction(no.at, no.u, no.v, no.gap));
                if (was && was !== va && was.position.distanceTo(va.position) <= activeWeldTolerance()) {
                    return refused({ stage: 'sew', reason: 'seams-cross' },
                        /* internal */ `Seams cross at a point where the solids' surfaces touch (seam ${pr.a}): a face of the result would touch itself there.`);
                }
                vmap.set(vb, va);
            }
            joins.push({ x: kA[0], y: kB[0] });
            continue;
        }
        return refused({ stage: 'sew', reason: 'unbalanced-seam' },
            /* internal */ `The seam ${pr.a} keeps ${kA.length} piece(s) of A and ${kB.length} of B: the result would be open there.`);
    }
    // ADR-309 D3: no class reaches past a vertex it does not hold (Segal's near value).
    const reach = record.nearValueContradiction([...ca.vertices.values(), ...cb.vertices.values()], activeWeldTolerance());
    if (reach) return refused(...seamReachContradiction(reach.at, reach.u, reach.v, reach.gap));
    const mapped = (v: Vertex): Vertex => vmap.get(v) ?? v;

    // Every kept half whose other side was dropped must be joined at a seam.
    const joined = new Set<HalfEdge>();
    for (const { x, y } of joins) { joined.add(x); joined.add(y); }
    const halves: HalfEdge[] = [], rim: HalfEdge[] = [];
    for (const [mesh, faces] of [[ca, keptA], [cb, keptB]] as const) {
        for (const f of faces) {
            for (const h of loopHalves(mesh, f)) {
                halves.push(h);
                if (p.openA && h.twin && !h.twin.face) { rim.push(h.twin); continue; }
                if (!kept(h.twin) && !joined.has(h)) {
                    return refused({ stage: 'sew', reason: 'open-boundary' },
                        /* internal */ `A kept piece (${f.id}) has an edge whose other side was dropped, and the edge is no seam.`);
                }
            }
        }
    }

    // An open sheet keeps its open edge whole, the loops along it as they were.
    if (p.openA && rim.length !== [...ca.halfEdges.values()].filter((h) => !h.face && h.twin?.face).length) {
        return refused({ stage: 'sew', reason: 'open-boundary' }, /* internal */ 'The Boolean reaches an open edge of the sheet.');
    }
    halves.push(...rim);

    // A joined seam's vertex at whichever side's point lies nearer the faces there (`SeamVertexPoint.ts`).
    const movedA = seamVerticesOntoBothSides(vmap, ca, cb, halves, rigidSpan([ca, cb]));

    // Join: the two kept halves of a seam run opposite ways between the
    // same two vertices; they become twins on one curve object.
    for (const { x, y } of joins) {
        const yFrom = mapped(originOf(y)), yTo = mapped(y.vertex);
        if (yFrom !== x.vertex || yTo !== originOf(x)) {
            return refused({ stage: 'sew', reason: 'seam-sense' }, /* internal */ `The two kept halves of the seam ${x.id} run the same way.`);
        }
    }
    let capOf: number | undefined;
    for (const { x, y } of joins) {
        // One curve per seam. A rail of a band keeps its own curve object
        // (its sense is the one the rail rules read), so where B's half
        // is a rail and A's is not, B's curve is the seam's. Where both
        // are rails (two bands of one surface meeting end to end: a
        // flange's bore continuing a hole's wall), an open seam may still
        // take A's curve: a rail with two ends is read from its origin to
        // its end whichever way its curve runs (`sampleHalfEdgeAtParameters`).
        // A closed one (a full turn on one vertex) has no ends to read its
        // sense by, so two curves there are refused, unless they are one
        // circle or ellipse from one start, walked either way
        // (`sameClosedConic`: two coaxial walls stacked end to end, OCCT's
        // bfuse L2, bopfuse ZD4 and ZL6; a cutter's end circle on a host
        // wall's rail, ABC 00061495), when either serves.
        const railX = isRailOf(x), railY = isRailOf(y);
        const closedSeam = originOf(x) === x.vertex;
        if (railX && railY && x.curve !== y.curve && x.curve.type !== 'line' && closedSeam && !sameClosedConic(x.curve, y.curve)) {
            return refused({ stage: 'sew', reason: 'seam-rail-conflict' }, /* internal */ `Both sides of the seam ${x.id} are rails of a band, on two curves.`);
        }
        const curve = seamLine(x, y) ?? (railY && !railX ? y.curve : x.curve);
        // ADR-126 D6/D7: a seam with a tolerant half keeps the larger
        // tolerance, grown to cover the tube of the curve it drops (the
        // dropped side's faces lie within its own tolerance of it); past
        // the cap, a named refusal and the BSP fallback. On both halves;
        // beside a face that may not border one (D3), none.
        let tol = Math.max(x.tol ?? 0, y.tol ?? 0);
        if (tol > 0 && x.curve !== y.curve) {
            const dropped = curve === x.curve ? y : x;
            tol = Math.max(tol, (dropped.tol ?? 0) + seamGap(ca, x, cb, y, tol / 4));
        }
        if (closedSeam && curve !== x.curve) seatOnClosedRail(ca, x, curve);
        // A whole conic's halves keep their walks on the seam's curve (curve-sense plan).
        keepHalfWalkThroughCurve(x, x.curve, curve);
        keepHalfWalkThroughCurve(y, y.curve, curve);
        x.curve = curve;
        y.curve = curve;
        linkTwins(x, y);
        if (tol > 0) {
            const keep = mayBorderTolerantEdge(ca, x) && mayBorderTolerantEdge(cb, y); // x is A's half, y B's
            capOf ??= TOLERANCE_CAP_REL * rigidSpan([ca, cb]);
            if (keep && tol > capOf) {
                return refused({ stage: 'sew', reason: 'tolerance-over-cap' }, /* internal */ `The seam ${x.id} would need a tolerance of ${tol}, over the cap ${capOf}.`);
            }
            x.tol = y.tol = keep ? tol : undefined;
        }
    }
    capOf ??= TOLERANCE_CAP_REL * rigidSpan([ca, cb]);
    curveEndsOntoMapped(halves.filter((h) => cb.halfEdges.get(h.id) === h), mapped, capOf);
    if (movedA.size > 0) curveEndsOntoMapped(halves.filter((h) => ca.halfEdges.get(h.id) === h && (movedA.has(h.vertex) || movedA.has(originOf(h)))), mapped, capOf);
    let diag: number | undefined;
    for (const h of halves) {
        if (cb.halfEdges.get(h.id) !== h) continue;
        // ADR-126 D6 — the kept vertex takes the larger tolerance of the
        // two, as the seam's edge does: B's faces meet it within B's band,
        // grown by the gap between the two past the linear resolution
        // (ABC 0007 00073168: 3.9e-10 off B's ruled wall). The resolution
        // is the smaller of the pair's and the face's own: validator rule
        // 21 reads a `trimmed-rail` face's vertices at its own rails'
        // scale, under the pair's diagonal (fuzz hunt 4293349a53: a
        // cylinder's end 1e-9 inside a box's side, the box's corner kept
        // 1e-9 past the wall's rail, over a wall 0.87 across).
        const v = h.vertex, kept = mapped(v);
        const gap = v === kept ? 0 : v.position.distanceTo(kept.position);
        const own = gap > resolutionAt(h, diag ??= rigidSpan([ca, cb])) ? (v.tol ?? 0) + gap : v.tol ?? 0;
        if (own > (kept.tol ?? 0)) kept.tol = own;
        retargetEnd(h, kept);
    }

    // A face cut in pieces keeps its id on the largest piece the result
    // keeps, decided now that the selection is known: the imprint left it
    // on whichever piece the cut began with, often one the selection drops.
    // A feature hosted on a piece the selection drops moves to the kept piece of its band (`rehostOffDroppedPieces`).
    rehostOffDroppedPieces(ca, keptA, p.pieceOfA);
    rehostOffDroppedPieces(cb, keptB, p.pieceOfB);
    keepIdsOnKeptPieces(ca, keptA, p.pieceOfA, halves);
    if (op === 'difference') newIdsForCutter(keptB, p.pieceOfB, halves);
    else keepIdsOnKeptPieces(cb, keptB, p.pieceOfB, halves);

    // One mesh: the kept faces, their half-edges and vertices. An id B
    // shares with A (a copy of one solid against itself) is minted again.
    const out = new HalfEdgeMesh();
    const claim = <T extends { id: string }>(map: Map<string, T>, x: T): void => {
        if (map.get(x.id) === x) return;
        if (map.has(x.id)) x.id = newEntityId();
        map.set(x.id, x);
    };
    for (const f of [...keptA, ...keptB]) {
        f.isSimpleCache = null;
        claim(out.faces, f);
    }
    for (const h of halves) {
        claim(out.halfEdges, h);
        claim(out.vertices, h.vertex);
    }
    // The ring follows the threading (no wires on a closed shell), one use
    // per edge, and each vertex names one of its outgoing halves. The
    // operands' entries are cleared first, so none leads to a dropped half.
    for (const h of halves) {
        clearRingEntries(h);
        setOutgoing(originOf(h), h);
    }
    writeRingFromThreading(halves);
    const sewn = copyOf(out);
    // Pieces sewn to each other across an edge they only touch along: each
    // face paired with its own solid's (`pairUsesBySide`); the heal's
    // vertex split then gives each solid its own ends there.
    pairUsesBySide(sewn);
    return {
        kind: 'sewn',
        mesh: sewn,
        seamHalves: new Set([...seamHalves].filter((h) => out.halfEdges.get(h.id) === h).map((h) => h.id)),
        seamVertices: new Set([...seamVertices].filter((v) => out.vertices.get(v.id) === v).map((v) => v.id)),
        keptA: keptA.size,
        keptB: keptB.size,
        joined: joins.length,
        rank: survivorRanks(keptA, keptB, p),
    };
}

/**
 * Give each face of `mesh` that the cut divided its id back on the
 * largest of its pieces in `kept`, where the piece that held the id is
 * not kept. Largest by surface area; equal areas go to the piece with the
 * smaller id, so the answer does not depend on the order the imprint made
 * them in. A face another face or edge of the result names by id (a
 * `host-patch` face's host, a `surface-trim` edge's) keeps its ids as
 * they are: the name would point at another face.
 */
function keepIdsOnKeptPieces(
    mesh: HalfEdgeMesh, kept: ReadonlySet<Face>, pieceOf: ReadonlyMap<string, string> | undefined, halves: readonly HalfEdge[],
): void {
    if (!pieceOf || pieceOf.size === 0) return;
    const byFace = new Map<string, Face[]>();
    let keptOwn: Set<string> | null = null;
    for (const f of kept) {
        const from = pieceOf.get(f.id);
        if (from === undefined) continue;
        keptOwn ??= new Set([...kept].map((k) => k.id));
        if (keptOwn.has(from)) continue;
        const list = byFace.get(from);
        if (list) list.push(f); else byFace.set(from, [f]);
    }
    if (byFace.size === 0) return;
    const named = new Set<string>();
    for (const f of kept) if (f.surface.kind === 'host-patch') named.add(f.surface.hostFaceId);
    for (const h of halves) if ('hostFaceId' in h.curve && typeof h.curve.hostFaceId === 'string') named.add(h.curve.hostFaceId);
    for (const [from, pieces] of byFace) {
        if (named.has(from) || pieces.some((f) => named.has(f.id))) continue;
        let best = pieces[0], bestArea = -Infinity;
        for (const f of pieces) {
            const area = computeFaceSurfaceArea(mesh, f);
            if (area > bestArea || (area === bestArea && f.id < best.id)) { best = f; bestArea = area; }
        }
        // The piece that held the id is dropped: the id is free in the copy.
        const held = mesh.faces.get(from);
        if (held && kept.has(held)) continue;
        mesh.faces.delete(best.id);
        best.id = from;
        mesh.faces.set(from, best);
    }
}

/**
 * A difference's cutter faces are new in the result: each kept piece of
 * the second operand takes a fresh id (as Parasolid deletes a tool body's
 * attributes in a subtraction). The cutter is read, never changed, so a
 * host that keeps it would otherwise hold two faces under one id. A face
 * the result names by id (a `host-patch` face's host) keeps its id.
 */
function newIdsForCutter(keptB: ReadonlySet<Face>, pieceOf: ReadonlyMap<string, string> | undefined, halves: readonly HalfEdge[]): void {
    const named = new Set<string>();
    for (const f of keptB) if (f.surface.kind === 'host-patch') named.add(f.surface.hostFaceId);
    for (const h of halves) if ('hostFaceId' in h.curve && typeof h.curve.hostFaceId === 'string') named.add(h.curve.hostFaceId);
    for (const f of keptB) {
        if (named.has(f.id)) continue;
        const from = pieceOf?.get(f.id) ?? f.id;
        f.id = newEntityId();
        noteFaceMade(f, [from]);
    }
}

/**
 * Which of two faces merging in the heal keeps its id, as a rank (lower
 * keeps): a face of the first operand that still has its own id, then a
 * piece of one cut off, then the same for the second operand. So a
 * merged face keeps the first operand's id, and an operand's own face
 * before a piece the cut made.
 */
function survivorRanks(keptA: ReadonlySet<Face>, keptB: ReadonlySet<Face>, p: PreparedExactBoolean): (face: Face) => number {
    const ranks = new Map<string, number>();
    for (const f of keptB) ranks.set(f.id, p.pieceOfB?.has(f.id) ? 3 : 2);
    for (const f of keptA) ranks.set(f.id, p.pieceOfA?.has(f.id) ? 1 : 0);
    return (face) => ranks.get(face.id) ?? 4;
}

/**
 * Select, sew, heal and validate one operation on a prepared pair. Works
 * on copies of the cut operands, so one preparation serves all three
 * operations. Never throws.
 * @internal
 */
export function sewExactBoolean(p: PreparedExactBoolean, op: BooleanOp): ExactBooleanResult {
    const timings: Partial<ExactBooleanTimings> = { ...p.timings };
    try {
        let t = now();
        const s = sew(p, op);
        timings.sew = now() - t;
        if (s.kind === 'refused') return { ...s, timings: { ...timings, ...s.timings } };
        // A shell thinner than the weld among others is no part of the result (`withoutWeldThinShells`).
        const mesh = withoutWeldThinShells(s.mesh);
        // B's seam ends now sit on A's vertices: a flat piece of B whose
        // corner moved up to the weld is still flat (a box
        // united with one a millionth off it).
        flattenWeldedQuads(mesh, p.notFlat ?? notFlatFaceIds([p.a, p.b]), p.tol ?? activeWeldTolerance(),
            p.flat ? { flat: p.flat, pieceOf: (id) => p.pieceOfA?.get(id) ?? p.pieceOfB?.get(id) } : undefined);

        // Heal the seams left on one plane.
        t = now();
        // Where two faces merge, the older one keeps its id (`survivorRanks`).
        const healed = healSeams(mesh, s.seamHalves, s.seamVertices, s.rank);
        // ADR-126 D8: a seam vertex's own tolerance below the seam's it now joins is the seam's.
        for (const id of s.seamVertices) { const v = mesh.vertices.get(id); if (v?.tol !== undefined) setVertexTolerance(v, v.tol); }
        dropStaleTrims(mesh, s.seamVertices);
        timings.heal = now() - t;
        // Pieces touching at one point they share, or along an edge, are
        // kept as separate solids, each with its own vertices there (ADR-034
        // property 4, decided 2026-12-09; ADR-110 as amended 2026-12-19):
        // the form two boxes placed corner to corner already have.
        splitPinchBetweenShells(mesh);

        // Validate.
        t = now();
        if (p.openA) {
            const wrong = validateMesh(mesh), bad = wrong.length > 0 ? null : sheetResultProblem(op, p.a, mesh, p.volumeB ?? computeSignedVolume(p.b));
            timings.validate = now() - t;
            if (wrong.length > 0) return refused({ stage: 'validate', reason: 'invalid' }, wrong.slice(0, 3).join('; '), timings);
            if (bad) return refused({ stage: 'validate', reason: bad.reason }, bad.message, timings);
            const stats = { imprint: p.stats, keptA: s.keptA, keptB: s.keptB, joined: s.joined, healed };
            return { kind: 'exact', mesh, volume: 0, stats, timings: { imprint: 0, classify: 0, sew: 0, heal: 0, validate: 0, ...timings } };
        }
        let counts: EulerPoincareCounts | null = null;
        let measured: number | null = null;
        const errs = validateMesh(mesh, '+1', {
            expectClosed: true,
            eulerCounts: (c) => { counts = c; },
            signedVolume: (vol) => { measured = vol; },
        });
        if (errs.length > 0) {
            timings.validate = now() - t;
            // Two faces of the operands that meet within the tolerance can
            // sew a sliver whose walls coincide (an intersection of a box with
            // one turned a millionth of a radian against it): nothing is kept.
            // Only a closed shell refused for that alone is measured.
            if (errs.every((e) => e.includes('[rule36]')) && thinnerThanWeld(mesh)) return refused({ stage: 'select', reason: 'empty-result' }, /* internal */ `The ${op} keeps only a sliver thinner than the tolerance.`, timings);
            const pinched = pinchedVertices(mesh).length > 0;
            return refused({ stage: 'validate', reason: pinched ? 'pinched' : 'invalid' }, errs.slice(0, 3).join('; '), timings);
        }
        const ep = counts ?? computeEulerPoincareCounts(mesh);
        const chi = ep.V - ep.E + ep.F - ep.H;
        if (chi % 2 !== 0 || !Number.isInteger(ep.G) || ep.G < 0 || ep.C < 1) {
            timings.validate = now() - t;
            return refused({ stage: 'validate', reason: 'euler' }, /* internal */ `V − E + F − H = ${chi} over ${ep.C} shell(s): genus ${ep.G}.`, timings);
        }
        const volume = measured ?? computeSignedVolume(mesh);
        // All of it thinner than the weld: the same verdict as a sliver among other shells (`resultThinnerThanWeld`).
        if (resultThinnerThanWeld(mesh, volume)) {
            return refused({ stage: 'select', reason: 'empty-result' }, /* internal */ `The ${op} keeps only a sliver thinner than the tolerance.`, timings);
        }
        const bounds = volumeOutOfBounds(op, p.volumeA ?? computeSignedVolume(p.a), p.volumeB ?? computeSignedVolume(p.b), volume);
        const turned = bounds ? null : facesTurnedOver(mesh);
        timings.validate = now() - t;
        if (bounds) return refused({ stage: 'validate', reason: 'volume-bounds' }, bounds, timings);
        if (turned) return refused({ stage: 'validate', reason: 'turned-over' }, turned, timings);

        return {
            kind: 'exact',
            mesh,
            volume,
            stats: { imprint: p.stats, keptA: s.keptA, keptB: s.keptB, joined: s.joined, healed },
            timings: { imprint: 0, classify: 0, sew: 0, heal: 0, validate: 0, ...timings },
        };
    } catch (e) {
        rethrowStop(e);
        return refused({ stage: 'internal', reason: 'threw' }, e instanceof Error ? e.message : String(e), timings);
    }
}

/**
 * Whether `mesh` encloses no more than a sheet the weld tolerance thick
 * over its surface: volume at most half its area times the weld.
 */
/**
 * The exact Boolean of two closed solids (ADR-118; see the module doc):
 * the result mesh, or a typed refusal naming the stage that stopped it.
 * Neither operand is changed, unless `opts.consume` gives them away.
 * Never throws.
 * @internal
 */
export function exactBoolean(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, opts: PrepareExactOptions = {}): ExactBooleanResult {
    // A `tangent-developable` face is cut as the `trimmed-rail` face it is, on a copy.
    const ha = tangentDevelopablesByValue(a), hb = tangentDevelopablesByValue(b);
    if (ha && hb && (ha !== a || hb !== b)) return exactBoolean(ha, hb, op, { ...opts, consume: true });
    // Shells too far apart for any band of the whole to reach across are
    // cut cluster by cluster, each at its own scale (`BooleanGroups.ts`).
    const groups = opts.openA ? null : separateGroups(a, b);
    if (groups) return exactBooleanByGroups(groups, op, exactBooleanWhole);
    return exactBooleanWhole(a, b, op, opts);
}

/**
 * {@link exactBoolean} as one cluster, whatever the operands' clusters.
 * @internal
 */
export function exactBooleanWhole(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, opts: PrepareExactOptions = {}): ExactBooleanResult {
    const p = prepareExactBoolean(a, b, opts);
    if ('kind' in p && p.kind === 'refused') return p;
    return sewExactBoolean(p as PreparedExactBoolean, op);
}

// ─── Serializable entry point (off the main thread) ──────────────────

/**
 * One exact Boolean as data, for a worker (`exact-boolean.worker.ts`):
 * the operation and the two operands as `meshToJSON` snapshots (ids,
 * positions to the last bit, curves and surfaces by value).
 * @internal
 */
export interface ExactBooleanJob {
    op: BooleanOp;
    a: unknown;
    b: unknown;
}

/**
 * What an {@link ExactBooleanJob} came back as: the result as a
 * `meshToJSON` snapshot, or the typed refusal. `stage: 'skip'` is an
 * upfront bail ({@link exactBooleanSkipReason}): nothing was tried.
 * @internal
 */
export type ExactBooleanJobResult =
    | { kind: 'exact'; mesh: unknown; volume: number; timings: ExactBooleanTimings }
    | {
        kind: 'refused';
        stage: ExactBooleanRefusal['stage'] | 'skip';
        reason: string;
        message: string;
        timings: Partial<ExactBooleanTimings>;
    };

/**
 * {@link exactBoolean} on serialized operands, with the upfront bail
 * first, as `MeshBoolean.exactFirst` runs it. The result is serialized
 * again, so it crosses a `postMessage` as it is. Never throws.
 * @internal
 */
export function exactBooleanFromJSON(job: ExactBooleanJob): ExactBooleanJobResult {
    try {
        const a = new HalfEdgeMesh();
        const b = new HalfEdgeMesh();
        meshFromJSON(a, job.a);
        meshFromJSON(b, job.b);
        const skip = exactBooleanSkipReason(a, b, job.op);
        if (skip) return { kind: 'refused', stage: 'skip', reason: skip, message: `Skipped: ${skip}.`, timings: {} };
        // As `MeshBoolean` runs it: at the operands' size when no weld is set.
        // The operands were read for this job alone: cut where they are.
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, job.op, { consume: true }));
        if (r.kind === 'refused') return { kind: 'refused', stage: r.stage, reason: r.reason, message: r.message, timings: r.timings };
        return { kind: 'exact', mesh: meshToJSON(r.mesh), volume: r.volume, timings: r.timings };
    } catch (e) {
        rethrowStop(e);
        return { kind: 'refused', stage: 'internal', reason: 'threw', message: e instanceof Error ? e.message : String(e), timings: {} };
    }
}

/**
 * The gap past which B's vertex at the end of `h` lends its kept vertex a
 * tolerance: the linear resolution of the pair's diagonal, or of the
 * rails of `h`'s face where that face is `trimmed-rail` and smaller
 * (validator rule 21's on-surface band).
 */
function resolutionAt(h: HalfEdge, diagonal: number): number {
    const s = h.face?.surface;
    const pair = RESOLUTION_REL * diagonal;
    return s?.kind === 'trimmed-rail' ? Math.min(pair, TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(s.rails)) : pair;
}

