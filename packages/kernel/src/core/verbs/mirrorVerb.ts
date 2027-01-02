/**
 * Mirror: reflect whole bodies of the edited mesh in a plane, in place or
 * as a copy, as one undo step named `Mirror` (https://github.com/commonplace-technologies/kernel/issues/1597).
 *
 * A reflection maps every exact curve and surface to an exact curve and
 * surface of the same kind (`CarryTransform`), and turns every face inside
 * out: a loop that ran counter-clockwise about its outward normal runs
 * clockwise about the image's. The step is the carry followed by a
 * re-winding of the pieces (`MirrorPlacement.rewindPiecesForMirror`):
 * every half-edge takes its twin's end, every loop and vertex ring runs
 * the other way, and every face's parameters are reflected in `v`, so each
 * face's front is the mirror image of its front. A crease's mark and its
 * fold angles are read from the sheet's front, so they stay as they are;
 * a folded curved crease's flat record is reflected in the sheet's own
 * frame.
 *
 * Whole bodies only: a reflection of part of a body would turn part of a
 * shell over. In place, every id is kept. A copy's ids are new, each
 * `made` from the entity it is the image of.
 * @internal
 */
import { Matrix3, Matrix4, Vector3 } from '../math/linear';
import { hypot3 } from '../math/hypot';
import type { Point3 } from '../half-edge/KernelQuery';
import type { MirrorParams, MirrorValue } from '../verbTypes';
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { HalfEdgeMesh as HalfEdgeMeshClass } from '../half-edge/HalfEdgeMesh';
import { carryGeometryWithVertices } from '../half-edge/CarryTransform';
import { mirrorPieceRefusal, rewindPiecesForMirror } from '../half-edge/MirrorPlacement';
import { reindexMovedVertices } from '../half-edge/ReindexMovedVertices';
import type { CurvedFoldRecord } from '../half-edge/CurvedFoldRecord';
import { edgeCurveFromJSON, edgeCurveToJSON, type EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { carryCurve } from '../math/CarryCurve';
import { kernelQuery } from '../half-edge/KernelQuery';
import type { VerbOperandIds } from './VerbBecame';
import { activeMesh, runMeshVerb, VerbOperandError, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { MIRROR_CODES } from './verbCodes';
import { joined, unshared, type Json } from './insertVerb';
import { say, sentences } from '../messages/say';

/**
 * The operands of {@link mirror}.
 * @internal
 */
export type MirrorRun = MirrorParams;

/**
 * The reflection in the plane through `origin` square to `normal`:
 * `p ↦ p − 2((p − o)·n)n` for the unit normal `n`.
 * @internal
 */
export function reflectionIn(origin: Point3, normal: Point3): Matrix4 {
    const n = new Vector3(normal[0], normal[1], normal[2]).normalize();
    const d = n.x * origin[0] + n.y * origin[1] + n.z * origin[2];
    const { x, y, z } = n;
    return new Matrix4().set(
        1 - 2 * x * x, -2 * x * y, -2 * x * z, 2 * d * x,
        -2 * x * y, 1 - 2 * y * y, -2 * y * z, 2 * d * y,
        -2 * x * z, -2 * y * z, 1 - 2 * z * z, 2 * d * z,
        0, 0, 0, 1,
    );
}

/** The vertex ids of the named bodies, or of every body. Throws an operand refusal for an unknown body. */
function piecesOf(mesh: HalfEdgeMesh, bodyIds: readonly string[] | undefined): { vertices: Set<string>; bodies: string[] } {
    const bodies = kernelQuery(mesh).bodies();
    const chosen = bodyIds === undefined ? bodies : bodyIds.map((id) => {
        const body = bodies.find((b) => b.id === id);
        if (!body) throw new VerbOperandError(say('unknown-body', { id }));
        return body;
    });
    const vertices = new Set<string>();
    for (const b of chosen) for (const v of b.vertexIds) vertices.add(v);
    return { vertices, bodies: chosen.map((b) => b.id) };
}

/**
 * Reflect the pieces on `vertices` of `mesh` by `matrix`, in place: the
 * carry, the re-winding, and each folded curved crease's flat record.
 */
function reflectPieces(mesh: HalfEdgeMesh, vertices: ReadonlySet<string>, matrix: Matrix4): void {
    for (const id of vertices) mesh.vertices.get(id)!.position.applyMatrix4(matrix);
    const report = carryGeometryWithVertices(mesh, vertices, matrix);
    if (report.stretched > 0) throw new VerbOperandError(say('would-stretch', { why: report.refusal ? 'circle' : 'curve' }));
    rewindPiecesForMirror(mesh, vertices);
    reflectRecords(mesh, vertices, matrix);
    const seen = new Set<CurvedFoldRecord>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.curvedFold || !vertices.has(h.vertex.id)) continue;
        if (seen.has(h.curvedFold)) continue;
        h.curvedFold = reflectCurvedFold(h.curvedFold, h);
        seen.add(h.curvedFold);
    }
    // The spatial index, as after any move: a local read (a draw's seed face) finds the faces where they now are.
    reindexMovedVertices(mesh, vertices);
}

/** `id` with a mirror count after it, one no record in `map` has. */
function freshKey(map: ReadonlyMap<string, unknown>, id: string): string {
    const base = id.replace(/~\d+$/, '');
    let n = 1;
    while (map.has(`${base}~${n}`)) n++;
    return `${base}~${n}`;
}

/**
 * The Revolve and Sweep records of the pieces, carried through the
 * reflection so they still describe their solids. A ring turned by `a`
 * about direction `d` mirrors to the mirrored ring turned by `a` about
 * `−R·d` (a reflection reverses every turn's sense), so a revolution keeps
 * its angles and takes the reflected point and the reversed reflected
 * direction. A sweep's station placements each take the reflection.
 *
 * Each record carried goes under a new key: the step's reconcile reads a
 * record it holds a before-state for against that state, and the reflected
 * record no longer describes the vertices as they were, so it would be
 * dropped as stale. Under a key the step did not capture, it is this step's
 * own record, as a Revolve's or a Sweep's is.
 */
function reflectRecords(mesh: HalfEdgeMesh, vertices: ReadonlySet<string>, matrix: Matrix4): void {
    const inPieces = (rings: readonly (readonly string[])[]) => rings.every((ring) => ring.every((id) => vertices.has(id)));
    const linear = new Matrix3().setFromMatrix4(matrix);
    const { revolutions, sweeps } = mesh.records;
    for (const [id, r] of [...revolutions]) {
        if (!inPieces(r.rings)) continue;
        revolutions.delete(id);
        revolutions.set(freshKey(revolutions, id), {
            ...r,
            axis: {
                origin: r.axis.origin.clone().applyMatrix4(matrix),
                direction: r.axis.direction.clone().applyMatrix3(linear).negate().normalize(),
            },
        });
    }
    for (const [id, r] of [...sweeps]) {
        if (!inPieces(r.rings)) continue;
        sweeps.delete(id);
        sweeps.set(freshKey(sweeps, id), { ...r, placements: r.placements.map((p) => matrix.clone().multiply(p)) });
    }
}

/**
 * A folded curved crease's flat record after the sheet is mirrored. The
 * record is in the sheet's own frame: origin at the crease's start as the
 * held half runs, x along its chord, z the held face's front. The mirror
 * reverses the half (its start is the old end) and the front is the
 * mirror image of the old front, so the new frame is the old one turned
 * end for end along x: a point `(x, y)` is `(L − x, y)`, `L` the chord.
 */
function reflectCurvedFold(record: CurvedFoldRecord, _h: HalfEdge): CurvedFoldRecord {
    // The new frame is the old one reflected in its x axis (y ↦ −y), and
    // the crease is walked from its other end: the corners swap ends, and
    // every curve and plan runs the other way.
    const flip = (p: readonly [number, number]): [number, number] => [p[0], -p[1]];
    const S = new Matrix4().makeScale(1, -1, 1);
    const curve = (json: EdgeCurveJSON): EdgeCurveJSON => {
        const carried = carryCurve(edgeCurveFromJSON(json), S);
        if (!carried) throw new Error('mirror: a folded crease\'s curve would not reflect');
        return edgeCurveToJSON(carried);
    };
    const [cs, ce, gEnd, gStart, oEnd, oStart] = record.corners;
    const p = record.plan;
    const plan: CurvedFoldRecord['plan'] = p.kind === 'cubic'
        ? { ...p, crease: [flip(p.crease[3]), flip(p.crease[2]), flip(p.crease[1]), flip(p.crease[0])], rulingDirection: flip(p.rulingDirection) }
        : { ...p, center: flip(p.center), startAngle: -(p.startAngle + p.sweepAngle), sweepAngle: p.sweepAngle };
    return {
        ...record,
        plan,
        corners: [flip(ce), flip(cs), flip(gStart), flip(gEnd), flip(oStart), flip(oEnd)],
        curves: {
            crease: curve(record.curves.crease),
            ...(record.curves.groundEdge ? { groundEdge: curve(record.curves.groundEdge) } : {}),
            ...(record.curves.otherEdge ? { otherEdge: curve(record.curves.otherEdge) } : {}),
        },
    };
}

/**
 * Mirror whole bodies of the edited mesh in a plane, in place or as a
 * copy, as one undo step. Refusals: `zero-normal`, `unknown-body`,
 * `shared-edge` (an edge of three or more faces), `would-stretch`.
 * @internal
 */
export function mirror(ctx: MeshVerbContext, params: MirrorRun, run?: VerbRunOptions): VerbOutcome<MirrorValue, typeof MIRROR_CODES> {
    const mesh = activeMesh(ctx);
    const { origin, normal } = params.plane;
    let matrix: Matrix4 | null = null;
    let pieces: { vertices: Set<string>; bodies: string[] } | null = null;
    let taken: VerbOperandIds | null = null;
    return runMeshVerb(ctx, {
        name: sentences(say('step.mirror')),
        codes: MIRROR_CODES,
        mesh,
        operands: () => taken,
        check: () => {
            if (hypot3(normal[0], normal[1], normal[2]) === 0) throw new VerbOperandError(say('zero-normal'));
            matrix = reflectionIn(origin, normal);
            pieces = piecesOf(mesh, params.bodyIds);
            if (mirrorPieceRefusal(mesh, pieces.vertices) !== null) throw new VerbOperandError(say('shared-edge#mirror'));
        },
        mutate: (target): MirrorValue => {
            const m = matrix!;
            const p = pieces!;
            if (!params.copy) {
                reflectPieces(target, p.vertices, m);
                return { bodyIds: kernelQuery(target).bodies().filter((b) => b.vertexIds.some((v) => p.vertices.has(v))).map((b) => b.id) };
            }
            // A copy: the pieces reflected on a scratch mesh, their records
            // alone joined into the edited mesh under new ids.
            const scratch = new HalfEdgeMeshClass();
            scratch.fromJSON(target.toJSON());
            reflectPieces(scratch, p.vertices, m);
            const piece = onlyPieces(unshared(scratch.toJSON() as Json), p.vertices);
            const before = new Set(target.faces.keys());
            const beforeVertices = new Set(target.vertices.keys());
            const { json, original } = joinedFresh(unshared(target.toJSON() as Json), piece);
            target.fromJSON(json);
            taken = {
                faces: new Set([...target.faces.keys()].filter((id) => !before.has(id))),
                halfEdges: new Set([...original.keys()].filter((id) => target.halfEdges.has(id))),
                vertices: new Set([...original.keys()].filter((id) => target.vertices.has(id))),
                original,
                sameModel: true,
            };
            return { bodyIds: kernelQuery(target).bodies().filter((b) => b.vertexIds.some((v) => !beforeVertices.has(v))).map((b) => b.id) };
        },
    }, run);
}

/** The records of a saved mesh on `vertices` alone: whole bodies, so nothing kept points outside. Feature records are left out. */
function onlyPieces(json: Json, vertices: ReadonlySet<string>): Json {
    const halfEdges = (json.halfEdges as Json[]).filter((h) => vertices.has(h.vertex as string));
    const kept = new Set(halfEdges.map((h) => h.id as string));
    return {
        vertices: (json.vertices as Json[]).filter((v) => vertices.has(v.id as string)),
        halfEdges,
        faces: (json.faces as Json[]).filter((f) => kept.has(f.outerLoop as string)),
    };
}

/** {@link joined}, with every id of `other` new (the copy and its source share every id). */
function joinedFresh(target: Json, other: Json): { json: Json; original: Map<string, string> } {
    return joined(target, other);
}
