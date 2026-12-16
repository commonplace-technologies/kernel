/**
 * Move, Rotate and Scale of corners, edges and faces as a kernel verb
 * {@link planTransform} answers what a transform
 * would make without touching the mesh, and {@link transformEntities}
 * commits exactly that as one undo step. Both run the solve a host's
 * Move, Rotate and Scale commit runs: the bend
 * re-solve (ADR-100: twist, keep flat or fold; split and weld), the
 * cylinder hold (ADR-124), the arc rule, the ADR-043 curved-face gate,
 * and after a translation the collinear / coplanar merge.
 *
 * The contract (docs/kernel/TRANSFORM.md):
 *
 * - **Pure plan.** A plan is a function of (mesh, ids, matrix, options)
 *   only: the mesh is read, never written, so a host rebuilds its preview
 *   from the gesture's start every frame. The commit re-plans from the
 *   mesh it is given; given the same mesh, it makes what the plan said.
 * - **Ids.** Every vertex, edge and face keeps its id unless the plan's
 *   `removed` lists it. A weld keeps `keepId` (the end that moves, when
 *   only one does: a dragged corner keeps its id) and removes `dropId`
 *   and the welded edge's two half-edges; the edges that ended at
 *   `dropId` keep their ids and end at `keepId`. A split corner keeps its
 *   id; the new corner and the new edge are new. New entities' ids are
 *   made at commit and read from the result's `created`.
 * - **Preview.** `plan.preview` is the commit's result with every weld
 *   left open: the closing edge squeezed to zero length, both corners
 *   kept, so the corner under the cursor stays put while the gesture runs
 *   (decision 2026-11-29). The commit welds.
 * - **Refusals.** Typed codes (`TRANSFORM_REFUSAL_CODES`), the mesh
 *   untouched.
 * @internal
 */
import { say } from '../messages/say';
import { Matrix3, Matrix4, Vector3 } from '../math/linear';
import type { ArcRule } from '../commands/CurveReconciler';
import { SnapshotCommand } from '../commands/MeshCommands';
import { MergeController } from '../controller/MergeController';
import { analyzeVertexMoveInvariants } from '../half-edge/analyzeVertexMoveInvariants';
import { resolveBend, type BendMode, type BendWeld, type MoveBendResult } from '../half-edge/BendResolve';
import { carryProbe } from '../half-edge/CarryTransform';
import type { HeldCurve } from '../half-edge/CylinderHold';
import { developedArcImplOrNull, loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { HostedWallOutcome, HostedWallPlan } from '../half-edge/HostedWallCopy';
import { planarStraightNormal } from '../half-edge/PlaneResolve';
import { reindexMovedVertices } from '../half-edge/ReindexMovedVertices';
import type { Point3 } from '../half-edge/KernelQuery';
import { toMatrix4, type Mat4Like } from '../math/Vec3Like';
import { VERB_ZERO_LENGTH_LINEAR } from '../math/tolerances/other';
import { LINEAR_MAP_REL, SCALE_MIN_FACTOR } from '../math/tolerances/scene';
import { toleranceContext } from '../ToleranceContext';
import { bentFaces, loadPaperCheck, notPaper, notPaperNotice } from './paperNotice';
import { invariantRefusal, predictVertexTranslate, refusePlacementTwist } from './predictVertexTranslate';
import { VerbOperandError, activeMesh, runVerb, type GeneralRefusalCode, type MeshVerbContext, type VerbEntityIds, type VerbError, type VerbResult, type VerbRunOptions } from './VerbCore';
import {
    applyBendTopology, bendEditNote, displaceVertices, hasBendTopology, mergeAfterMove, placeVertices, type BendTopology,
} from './VertexPlacement';
import { hypot3 } from '../math/hypot';
import { operand, withDeprecatedNames } from '../deprecatedNames';

/** The largest displacement or scale accepted (beyond it the spatial index would rasterize ~1e9 cells). */
const MAX_TRANSFORM_MAGNITUDE = 1e7;

/**
 * Every code {@link planTransform} and {@link transformEntities} refuse
 * with, besides the runner's own (`postcondition-refused`,
 * `read-only-context`, `unsupported-geometry`, `threw`).
 * @internal
 */
export const TRANSFORM_REFUSAL_CODES = [
    // Operands
    'nothing-to-transform', 'unknown-entity', 'invalid-operands',
    // The matrix
    'not-affine', 'reflects', 'degenerate-matrix', 'too-far', 'no-change',
    // A curve the map cannot carry
    'would-stretch',
    // The bend re-solve (ADR-100 D4, `BendResolveRejectionReason`)
    'face-inverts', 'edge-collapses', 'needs-new-edge', 'ill-conditioned', 'over-constrained',
    'curved-neighbor', 'holed-face', 'cannot-fold',
    // ADR-043: a curved face would lose its kind
    'face-kind-invariant',
] as const;

/**
 * A code from {@link TRANSFORM_REFUSAL_CODES}.
 * @internal
 */
export type TransformRefusalCode = (typeof TRANSFORM_REFUSAL_CODES)[number];

/**
 * How a transform answers what it meets.
 * @internal
 */
export interface TransformOptions {
    /**
     * A flat face beside the selection that would bend (ADR-100): `twist`
     * (the default) lets it become a ruled surface, `flat` re-solves its
     * neighbors so every face stays flat (splitting or welding corners
     * where it must), `fold` creases it so each piece stays flat.
     */
    readonly bend?: BendMode;
    /** Under `fold`, which of the equally good first creases each bent face takes (0, the default, is the dog-ear). */
    readonly foldVariant?: number;
    /**
     * ADR-124: a rotation or scale that tilts a flat face on a cylinder
     * `hold`s the cylinder (the default; the rim becomes an ellipse) or
     * makes it `follow` the face. A translation tilts nothing.
     */
    readonly curved?: 'hold' | 'follow';
    /** ADR-124 Q3: how an arc with one end moved follows: keep its `angle` (default), its `radius`, or its `tangent`. */
    readonly arcRule?: ArcRule;
    /** ADR-043: let a developable curved wall twist into a non-developable ruled surface. Default: refused (`face-kind-invariant`). */
    readonly twistCurved?: boolean;
}

/**
 * Every {@link TransformOptions} word: the public verb reads them from its
 * options and puts them under the operands' `options` (until 0.2.0, where
 * they may still be given).
 * @internal
 */
export const TRANSFORM_OPTION_KEYS = ['bend', 'foldVariant', 'curved', 'arcRule', 'twistCurved'] as const satisfies readonly (keyof TransformOptions)[];

/**
 * The operands of {@link planTransform} and {@link transformEntities}.
 * @internal
 */
export type TransformParams = (
    | {
        /** Vertex, edge (either half) and face ids. An edge moves both its ends; a face every corner, its holes' too. */
        readonly entityIds: readonly string[];
    }
    | {
        /** The earlier name of `entityIds`, read until 0.2.0. @deprecated Use `entityIds`. */
        readonly ids: readonly string[];
    }
) & {
    /** The affine map, in the mesh's frame: a translation, a rotation, a scale, or any product of them with a positive determinant. */
    readonly matrix: Mat4Like;
    /** How faces that bend, arcs and curved walls answer the map. @deprecated Give these words in the options, the third argument; read here until 0.2.0. */
    readonly options?: TransformOptions;
};

/**
 * A weld: an edge the transform closes up becomes one corner.
 * @internal
 */
export interface TransformWeld {
    /** The corner that stays: the end that moves, when only one does. */
    readonly keepId: string;
    /** The corner removed; its edges now end at `keepId`. */
    readonly dropId: string;
    /** The half-edge (either) of the edge that closes up; it and its twin are removed. */
    readonly edgeId: string;
}

/**
 * A split: a corner that cannot stay one point becomes two, joined by a
 * new edge (ADR-100 Phase 3).
 * @internal
 */
export interface TransformSplit {
    /** The corner. It keeps its id, and goes where `positions` says. */
    readonly vertexId: string;
    /** The two faces that gain the new edge. */
    readonly faceIds: readonly [string, string];
    /** Where the new corner goes. */
    readonly position: Point3;
}

/**
 * What a transform would make, from {@link planTransform}.
 * @internal
 */
export interface TransformPlan {
    /** Always true: a plan, where {@link planTransform}'s refusal has `ok` false. */
    readonly ok: true;
    /** True when the map moves nothing (an identity): every other field is empty and `preview` is a copy of the mesh. */
    readonly unchanged: boolean;
    /** Where every vertex the transform moves goes, re-solved neighbors included, by id on the mesh as it is. */
    readonly positions: ReadonlyMap<string, Point3>;
    /**
     * How a bend was answered: `none` (no flat face bent), `twist`,
     * `flat` (neighbors re-solved), `fold` (creased), or `hold` (a
     * cylinder held, ADR-124).
     */
    readonly bend: 'none' | 'twist' | 'flat' | 'fold' | 'hold';
    /** The edges the transform closes up, each becoming one corner. */
    readonly welds: readonly TransformWeld[];
    /** The corners that cannot stay one point, each becoming two. */
    readonly splits: readonly TransformSplit[];
    /** A fold's creases, each a new soft edge between two existing corners. */
    readonly creases: readonly (readonly [string, string])[];
    /** Faces whose surface kind the transform changes (a twist's ruled faces, faces made flat again). Their ids stay. */
    readonly reshapedFaceIds: readonly string[];
    /** Existing ids the commit removes (welds, the merge after a translation); the commit's imprint may remove more. */
    readonly removed: VerbEntityIds;
    /** How many new vertices, half-edges and faces the commit makes, before its imprint. */
    readonly createdCounts: {
        /** New vertices. */
        readonly vertices: number;
        /** New half-edges. */
        readonly halfEdges: number;
        /** New faces. */
        readonly faces: number;
    };
    /**
     * The result to draw while the gesture runs: the commit's, with every
     * weld left open (the edge squeezed to zero length, both corners
     * kept). A detached mesh: hand it to `kernelTessellation` and
     * `kernelQuery` as any other.
     */
    readonly preview: HalfEdgeMesh;
    /** The readings a host may offer (ADR-100, ADR-124): whether flat faces bend, whether a cylinder could be held, how many crease choices a fold has. */
    readonly readings: {
        /** Whether a flat face bends. */
        readonly bends: boolean;
        /** Whether a cylinder could be held. */
        readonly holds: boolean;
        /** How many crease choices a fold has (`foldVariant` picks one). */
        readonly foldVariantCount: number;
        /** The earlier name of `foldVariantCount`, kept until 0.2.0. @deprecated Use `foldVariantCount`. */
        readonly foldVariants: number;
    };
    /** A sentence for the cursor when a corner splits or an edge welds, else `null`. */
    readonly note: string | null;
}

/**
 * What {@link transformEntities} did.
 * @internal
 */
export interface TransformValue {
    /** The edges the transform closed up, each now one corner. */
    readonly welds: readonly TransformWeld[];
    /** The corners split in two. */
    readonly splits: readonly TransformSplit[];
    /** How a bend was answered, as {@link TransformPlan.bend}. */
    readonly bend: TransformPlan['bend'];
    /** A sentence about a split or a weld, else `null`. */
    readonly note: string | null;
}

// ── The solve ─────────────────────────────────────────────────────────

interface Solve {
    matrix: Matrix4;
    /** The map is a translation: the Move path (displace, then merge). */
    delta: Vector3 | null;
    vertices: Set<string>;
    targets: Map<string, Vector3>;
    bend: MoveBendResult;
    /** The re-solve's positions (`resolved`), or the plain targets. */
    positions: ReadonlyMap<string, Vector3>;
    solved: Map<string, Vector3> | null;
    topology: BendTopology;
    heldCurves?: readonly HeldCurve[];
    hosted: HostedWallPlan | null;
    options: TransformOptions;
}

/** The vertices a transform of `ids` moves: each vertex, both ends of each edge, every vertex of each face (holes too). */
function vertexIdsOf(mesh: HalfEdgeMesh, ids: readonly string[]): Set<string> {
    if (ids.length === 0) throw new VerbOperandError('Transform: nothing to transform.', 'nothing-to-transform');
    const out = new Set<string>();
    for (const id of ids) {
        const vertex = mesh.vertices.get(id);
        const edge = mesh.halfEdges.get(id);
        const face = mesh.faces.get(id);
        if (!vertex && !edge && !face) throw new VerbOperandError(`Transform: there is no vertex, edge or face ${id}.`, 'unknown-entity');
        if (vertex) out.add(id);
        if (edge) {
            out.add(edge.vertex.id);
            if (edge.twin) out.add(edge.twin.vertex.id);
        }
        if (face) for (const v of mesh.getFaceVertices(face, 'all')) out.add(v.id);
    }
    return out;
}

function checkMatrix(m: Matrix4): { linear: Matrix3; translation: boolean } {
    const e = m.elements;
    if (!e.every(Number.isFinite)) throw new VerbOperandError('Transform: the matrix has a coordinate that is not a finite number.', 'invalid-operands');
    if (Math.abs(e[3]) > LINEAR_MAP_REL || Math.abs(e[7]) > LINEAR_MAP_REL || Math.abs(e[11]) > LINEAR_MAP_REL || Math.abs(e[15] - 1) > LINEAR_MAP_REL) {
        throw new VerbOperandError('Transform: the matrix is not affine (its last row is not 0 0 0 1).', 'not-affine');
    }
    const linear = new Matrix3().setFromMatrix4(m);
    const det = linear.determinant();
    if (det < 0) throw new VerbOperandError('Transform: the matrix reflects. A mirror turns faces over and is not this verb.', 'reflects');
    if (det <= SCALE_MIN_FACTOR ** 3) throw new VerbOperandError('Transform: the matrix collapses the selection (its determinant is about zero).', 'degenerate-matrix');
    const l = linear.elements;
    // A map can keep a unit volume and still flatten one direction (scale
    // 1e-14 one way, 1e7 the other two): each column's height off the
    // plane of the other two must be a scale this verb takes.
    const col = (c: number) => new Vector3(l[3 * c], l[3 * c + 1], l[3 * c + 2]);
    for (let c = 0; c < 3; c++) {
        const across = col((c + 1) % 3).cross(col((c + 2) % 3)).length();
        if (!(det / across > SCALE_MIN_FACTOR)) {
            throw new VerbOperandError('Transform: the matrix collapses the selection along one direction.', 'degenerate-matrix');
        }
    }
    for (let c = 0; c < 3; c++) {
        if (hypot3(l[3 * c], l[3 * c + 1], l[3 * c + 2]) > MAX_TRANSFORM_MAGNITUDE) {
            throw new VerbOperandError(`Transform: the matrix scales by more than ${MAX_TRANSFORM_MAGNITUDE}.`, 'too-far');
        }
    }
    const translation = l.every((x, i) => Math.abs(x - ((i % 4) === 0 ? 1 : 0)) <= LINEAR_MAP_REL);
    return { linear, translation };
}

/**
 * Whether `matrix` moves each of `targets`' vertices by its translation
 * alone, to within the zero length: a linear part within
 * {@link LINEAR_MAP_REL} of the identity can still move a vertex far from
 * the origin (a 5e-7 turn at 1e6 is half a unit), and a translation would
 * drop that move.
 */
function movesAsTranslation(mesh: HalfEdgeMesh, matrix: Matrix4, targets: ReadonlyMap<string, Vector3>): boolean {
    const e = matrix.elements;
    const zero = toleranceContext.linearTimes(VERB_ZERO_LENGTH_LINEAR);
    for (const [id, p] of targets) {
        const v = mesh.vertices.get(id)!.position;
        if (hypot3(p.x - v.x - e[12], p.y - v.y - e[13], p.z - v.z - e[14]) > zero) return false;
    }
    return true;
}

/** Is the linear part a rotation (orthonormal)? A rotation carries every curve; a scale may not. */
function isRotation(linear: Matrix3): boolean {
    const l = linear.elements;
    const col = (c: number) => new Vector3(l[3 * c], l[3 * c + 1], l[3 * c + 2]);
    const [a, b, c] = [col(0), col(1), col(2)];
    const near = (x: number, y: number) => Math.abs(x - y) <= LINEAR_MAP_REL;
    return near(a.lengthSq(), 1) && near(b.lengthSq(), 1) && near(c.lengthSq(), 1) && near(a.dot(b), 0) && near(b.dot(c), 0) && near(a.dot(c), 0);
}

/** The solve, or a typed refusal thrown; `null` for a map that moves nothing. */
function solve(mesh: HalfEdgeMesh, params: TransformParams): Solve | null {
    const options = params.options ?? {};
    const vertices = vertexIdsOf(mesh, operand<readonly string[], 'entityIds', 'ids'>(params, 'entityIds', 'ids'));
    const matrix = toMatrix4(params.matrix).clone();
    const { linear, translation } = checkMatrix(matrix);
    const targets = new Map<string, Vector3>();
    let reach = 0;
    for (const id of vertices) {
        const v = mesh.vertices.get(id)!;
        const p = v.position.clone().applyMatrix4(matrix);
        reach = Math.max(reach, p.distanceTo(v.position));
        targets.set(id, p);
    }
    if (!(reach <= MAX_TRANSFORM_MAGNITUDE)) throw new VerbOperandError(`Transform: a vertex would move more than ${MAX_TRANSFORM_MAGNITUDE}.`, 'too-far');
    if (reach < toleranceContext.linearTimes(VERB_ZERO_LENGTH_LINEAR)) return null;
    const delta = translation && movesAsTranslation(mesh, matrix, targets)
        ? new Vector3(matrix.elements[12], matrix.elements[13], matrix.elements[14])
        : null;
    // A map the carry cannot follow (a scale flattening a circle) is refused whole, as Scale is.
    if (!delta && !isRotation(linear)) {
        const probe = carryProbe(mesh, vertices, matrix);
        if (probe.stretched > 0) {
            throw new VerbOperandError(
                probe.refusal
                    ? `A circle drawn on this wall would not fit on the scaled wall: ${probe.refusal}`
                    : 'This scale would flatten a circle or arc of the selection. Scale it along another direction, or leave it out of the selection.',
                'would-stretch',
            );
        }
    }
    const mode = options.bend ?? 'twist';
    // Move reads no tilt; Rotate and Scale pass the map, which a cylinder hold reads.
    const bend = resolveBend(mesh, targets, {
        mode,
        foldVariant: options.foldVariant,
        ...(delta ? {} : { curved: options.curved ?? 'hold', matrix }),
    });
    if (bend.kind === 'refused') throw new VerbOperandError(`Transform refused. ${bend.rejection.message}`, bend.rejection.reason);
    let topology: BendTopology = {};
    let solved: Map<string, Vector3> | null = null;
    let heldCurves: readonly HeldCurve[] | undefined;
    if (bend.kind === 'resolved') {
        solved = bend.positions;
        heldCurves = bend.heldCurves;
        topology = { splits: bend.splits, welds: bend.welds };
    } else if (bend.kind === 'folded') {
        topology = { chords: bend.chords };
    } else {
        topology = { chains: bend.chains, flattened: bend.flattened, chords: bend.chords, welds: bend.welds };
    }
    const folded = hasBendTopology(topology);
    const positions: ReadonlyMap<string, Vector3> = solved ?? targets;

    // A decal or window sliding along its wall is rebuilt there (decision
    //  2026-10-15), as Move does; when one would not slide, the plan
    // is dropped and the curved-face gate sees every vertex.
    const gateVerts = new Set(vertices);
    let hosted: HostedWallPlan | null = null;
    const impl = developedArcImplOrNull()?.hostedWall;
    if (delta && impl) hosted = impl.planMove(mesh, vertices);
    if (delta && hosted && impl) {
        if (solved || folded) {
            hosted = null;
        } else {
            const probe = copyOf(mesh);
            let outcome: HostedWallOutcome | null = null;
            const plan = hosted;
            displaceVertices(probe, vertices, delta, null, { placeHosted: (m) => (outcome = impl.place(probe, plan, m)) });
            const o = outcome as HostedWallOutcome | null;
            if (!o || o.notes.length > 0) hosted = null;
            else for (const item of hosted.items) for (const id of item.vertices) gateVerts.delete(id);
        }
    }
    // ADR-043 — a curved face the transform would break; a flat one was
    // answered by the bend re-solve. There is no dialog: fail closed.
    if (delta) {
        if (!solved && !folded && gateVerts.size > 0) {
            const outcome = analyzeVertexMoveInvariants(mesh, gateVerts, delta, {
                skipFace: (face) => planarStraightNormal(mesh, face) !== null,
                after: () => predictVertexTranslate(mesh, gateVerts, delta, options.arcRule),
                accept: options.twistCurved ? ['ruled-developable'] : undefined,
            });
            if (outcome) throw invariantRefusal('Transform', outcome);
        }
    } else if (!folded && !options.twistCurved) {
        refusePlacementTwist('Transform', mesh, { vertices, positions, matrix, heldCurves, arcRule: options.arcRule });
    }
    return { matrix, delta, vertices, targets, bend, positions, solved, topology, heldCurves, hosted, options };
}

function copyOf(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const copy = new HalfEdgeMesh();
    copy.fromJSON(mesh.toJSON());
    return copy;
}

/**
 * Make the solve on `target`, which is at the state the solve read.
 * `welds: false` leaves each weld open: the drop corner goes where the
 * kept one goes, so the edge is drawn squeezed to zero length.
 */
function make(target: HalfEdgeMesh, s: Solve, welds: boolean): void {
    const topology = welds ? s.topology : { ...s.topology, welds: undefined };
    applyBendTopology(target, topology);
    let solved = s.solved;
    const open = welds ? [] : (s.topology.welds ?? []);
    if (open.length > 0 && solved) {
        solved = new Map(solved);
        for (const w of open) {
            const keep = solved.get(w.keepId) ?? target.vertices.get(w.keepId)?.position;
            if (keep) solved.set(w.dropId, keep.clone());
        }
    }
    if (s.delta) {
        const hosted = s.hosted;
        const impl = developedArcImplOrNull()?.hostedWall;
        const displaced = displaceVertices(target, s.vertices, s.delta, solved, {
            arcRule: s.options.arcRule,
            heldCurves: s.heldCurves,
            ...(hosted && impl ? { placeHosted: (m: Matrix4) => impl.place(target, hosted, m) } : {}),
        });
        for (const id of displaced) {
            const v = target.vertices.get(id);
            if (v) target.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        }
        reindexMovedVertices(target, displaced);
        // An open weld's zero-length edge is not merged away: the commit welds it.
        if (open.length === 0) mergeAfterMove(target, displaced, new MergeController(target), 'transformEntities');
        return;
    }
    const positions = solved ?? s.positions;
    placeVertices(target, s.vertices, positions, s.matrix, { heldCurves: s.heldCurves, arcRule: s.options.arcRule });
}

function bendOf(s: Solve): TransformPlan['bend'] {
    const b = s.bend;
    if (b.kind === 'folded') return 'fold';
    if (b.kind === 'resolved') return (b.heldCurves?.length ?? 0) > 0 ? 'hold' : 'flat';
    if (b.kind === 'translate') return b.twistedFaceIds.length > 0 || (b.chains?.length ?? 0) > 0 ? 'twist' : (b.chords?.length ?? 0) > 0 ? 'fold' : 'none';
    return 'none';
}

function weldsOf(mesh: HalfEdgeMesh, welds: readonly BendWeld[] | undefined): TransformWeld[] {
    return (welds ?? []).map((w) => {
        const keep = mesh.vertices.get(w.keepId);
        let edgeId = '';
        for (const h of mesh.halfEdges.values()) {
            if (h.vertex.id === w.dropId && h.twin?.vertex === keep) { edgeId = h.id; break; }
        }
        return { keepId: w.keepId, dropId: w.dropId, edgeId };
    });
}

const p3 = (v: Vector3): Point3 => [v.x, v.y, v.z];

function idDiff(before: HalfEdgeMesh, after: HalfEdgeMesh): { removed: VerbEntityIds; created: TransformPlan['createdCounts'] } {
    const gone = <T>(a: Map<string, T>, b: Map<string, T>) => [...a.keys()].filter((id) => !b.has(id));
    const added = <T>(a: Map<string, T>, b: Map<string, T>) => [...b.keys()].filter((id) => !a.has(id)).length;
    return {
        removed: { vertices: gone(before.vertices, after.vertices), halfEdges: gone(before.halfEdges, after.halfEdges), faces: gone(before.faces, after.faces) },
        created: { vertices: added(before.vertices, after.vertices), halfEdges: added(before.halfEdges, after.halfEdges), faces: added(before.faces, after.faces) },
    };
}

function emptyPlan(mesh: HalfEdgeMesh): TransformPlan {
    return {
        ok: true, unchanged: true, positions: new Map(), bend: 'none', welds: [], splits: [], creases: [], reshapedFaceIds: [],
        removed: { vertices: [], halfEdges: [], faces: [] }, createdCounts: { vertices: 0, halfEdges: 0, faces: 0 },
        preview: copyOf(mesh), readings: planReadings(false, false, 0), note: null,
    };
}

function planOf(mesh: HalfEdgeMesh, s: Solve): TransformPlan {
    const result = copyOf(mesh);
    make(result, s, true);
    const welds = s.topology.welds ?? [];
    let preview = result;
    if (welds.length > 0) {
        preview = copyOf(mesh);
        make(preview, s, false);
    }
    const positions = new Map<string, Point3>();
    for (const [id, p] of s.positions) positions.set(id, p3(p));
    const { removed, created } = idDiff(mesh, result);
    const b = s.bend;
    const bends = b.kind === 'translate'
        ? b.twistedFaceIds.length > 0 || (b.chords?.length ?? 0) > 0
        : b.kind === 'resolved' ? b.bentFaceIds.length > 0 : true;
    return {
        ok: true,
        unchanged: false,
        positions,
        bend: bendOf(s),
        welds: weldsOf(mesh, welds),
        splits: (s.topology.splits ?? []).map((x) => ({ vertexId: x.vertexId, faceIds: x.faceIds, position: p3(x.position) })),
        creases: (s.topology.chords ?? []).map(([a, c]) => [a, c] as const),
        reshapedFaceIds: [...(s.topology.chains ?? []).map((c) => c.faceId), ...(s.topology.flattened ?? [])],
        removed,
        createdCounts: created,
        preview,
        readings: planReadings(bends, b.holds === true, b.kind === 'folded' ? b.variants : 0),
        note: bendEditNote(s.topology),
    };
}

// ── The verbs ─────────────────────────────────────────────────────────

/** `params` with `options` (the third argument) under `options`; a word given in both is refused. */
function withOptions(params: TransformParams, options: TransformOptions | undefined): TransformParams {
    if (!options) return params;
    const twice = TRANSFORM_OPTION_KEYS.find((k) => options[k] !== undefined && params.options?.[k] !== undefined);
    if (twice) throw new VerbOperandError(say('given-twice/invalid-operands', { verb: 'planTransform', word: twice }));
    return { ...params, options: { ...params.options, ...options } };
}

/**
 * What transforming `params.entityIds` of `mesh` by `params.matrix` would make,
 * without changing `mesh`: a {@link TransformPlan}, or the refusal the
 * commit would return. Deterministic in (mesh, ids, matrix, options).
 * @internal
 */
export function planTransform(mesh: HalfEdgeMesh, params: TransformParams, options?: TransformOptions): TransformPlan | (VerbError & {
    /** False: the commit would refuse, with this code and message. */
    readonly ok: false;
}) {
    try {
        const s = solve(mesh, withOptions(params, options));
        return s ? planOf(mesh, s) : emptyPlan(mesh);
    } catch (error) {
        if (error instanceof VerbOperandError) return { ok: false, code: error.code, message: error.message };
        const reason = (error as { reason?: unknown } | null)?.reason;
        return { ok: false, code: typeof reason === 'string' ? reason : 'threw', message: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * Transform `params.entityIds` by `params.matrix` as one undo step named
 * `Move`, `Rotate` or `Scale` (by the map), making what
 * {@link planTransform} plans, then imprinting what moved where it now
 * crosses other faces (ADR-108 D8) unless `imprint` is false. Refuses
 * with a code from {@link TRANSFORM_REFUSAL_CODES} (`no-change` for a
 * map that moves nothing), the mesh untouched.
 * @internal
 */
export function transformEntities(
    ctx: MeshVerbContext,
    params: TransformParams & { imprint?: boolean },
    runOptions?: VerbRunOptions,
): Promise<VerbResult<TransformValue, TransformRefusalCode | GeneralRefusalCode>> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    // The solve runs as the verb's check, inside the runner (review): after its chunks load (the hosted-wall reading
    // needs the developed-arc evaluator), inside a dry run's sandbox (a
    // hosted-wall probe draws ids), and refused with the verb's codes.
    let vertexIds: string[] = [];
    try { if (mesh) vertexIds = [...vertexIdsOf(mesh, operand<readonly string[], 'entityIds', 'ids'>(params, 'entityIds', 'ids'))]; } catch { vertexIds = []; }
    return runVerb<TransformValue, TransformRefusalCode, Solve>(ctx, {
        name: mesh ? nameOf(mesh, params) : 'Move',
        mesh,
        codes: TRANSFORM_REFUSAL_CODES,
        load: [loadDevelopedArcEvaluator, loadPaperCheck],
        ...(params.imprint === false || vertexIds.length === 0 ? {} : { imprint: { subject: { vertexIds } } }),
        check: () => {
            const target = mesh ?? activeMesh(ctx);
            const s = solve(target, params);
            if (!s) throw new VerbOperandError('Transform: the matrix moves nothing.', 'no-change');
            return s;
        },
        body: (notify, run) => {
            const target = mesh ?? activeMesh(ctx);
            const value: TransformValue = {
                welds: weldsOf(target, run.topology.welds),
                splits: (run.topology.splits ?? []).map((x) => ({ vertexId: x.vertexId, faceIds: x.faceIds, position: p3(x.position) })),
                bend: bendOf(run),
                note: bendEditNote(run.topology),
            };
            const name = nameOf(target, params);
            // A `twist` bend leaves a face beside the selection not paper (§6 rule 1: say so).
            // Faces with a corner moved and one not are read before and after; a face that
            // was paper and is not any more is the loss.
            const moved = movedVertexIds(target, run);
            const was = new Set(notPaper(target, bentFaces(target, moved)).map((f) => f.id));
            const committed = ctx.commandManager.execute(new SnapshotCommand(target, () => make(target, run, true), name));
            if (committed) {
                const twisted = notPaper(target, bentFaces(target, moved)).filter((f) => !was.has(f.id)).length;
                if (twisted > 0) notify(notPaperNotice('transform.not-developable', name, twisted));
            }
            return { committed, value };
        },
    }, runOptions);
}

/** The vertices a commit moves: the selection's and those the bend re-solve places beside it. */
function movedVertexIds(mesh: HalfEdgeMesh, s: Solve): Set<string> {
    const out = new Set(s.vertices);
    if (s.solved) {
        for (const [id, p] of s.solved) {
            const v = mesh.vertices.get(id);
            if (v && !v.position.equals(p)) out.add(id);
        }
    }
    return out;
}

/** The step's name, by the map: `Move` (it moves every vertex by its translation), `Rotate` or `Scale`. */
function nameOf(mesh: HalfEdgeMesh, params: TransformParams): string {
    try {
        const matrix = toMatrix4(params.matrix);
        const { linear, translation } = checkMatrix(matrix);
        const targets = new Map<string, Vector3>();
        for (const id of vertexIdsOf(mesh, operand<readonly string[], 'entityIds', 'ids'>(params, 'entityIds', 'ids'))) targets.set(id, mesh.vertices.get(id)!.position.clone().applyMatrix4(matrix));
        if (translation && movesAsTranslation(mesh, matrix, targets)) return 'Move';
        return isRotation(linear) ? 'Rotate' : 'Scale';
    } catch {
        return 'Move';
    }
}

/** A plan's readings, still answering to `foldVariants` (until 0.2.0) without listing it. */
function planReadings(bends: boolean, holds: boolean, foldVariantCount: number): TransformPlan['readings'] {
    return withDeprecatedNames({ bends, holds, foldVariantCount } as TransformPlan['readings'], { foldVariants: 'foldVariantCount' });
}
