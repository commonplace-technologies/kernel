/**
 * A net laid flat in the model, and folded back up.
 *
 * **Lay Out Net** unfolds faces (`Unfolding.unfoldFaces`, exact pieces
 * only) into one net and draws it flat in the mesh, beside the
 * faces: one face per piece, a crease wherever the net is hinged, and
 * each crease marked mountain or valley with the dihedral it had on the
 * faces (Mark Crease's record), so the sheet carries the angles it folds
 * back to. v1 lays out flat pieces with straight edges and no holes, the
 * panels the Fold verb folds (ADR-123); a curved or holed face is
 * refused.
 *
 * **Fold Up Net** folds such a sheet (`planFold`: the ADR-123 rigid
 * solver; a net is a tree of panels, so every crease turns on its own) to
 * its marks or to the angles given, then joins every seam whose two edges
 * met (`JoinSeams.joinSeams`): the shell closes. It refuses, with the
 * model unchanged, a fold that stops short (`locked`, `contact`), a seam
 * whose edges are apart (`seam-gap`, naming them and by how much), and,
 * unless `requireClosed` is false, a sheet that joins but does not close
 * (`not-closed`).
 *
 * Each is one undo step.
 * @internal
 */
import type { Point3 } from '../half-edge/KernelQuery';
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { drawFilledFromArrangement } from '../half-edge/FaceDetection';
import { reindexMovedVertices } from '../half-edge/ReindexMovedVertices';
import { joinSeams, type OpenSeam } from '../half-edge/JoinSeams';
import { FOLD_REFUSALS, planFold } from '../folding/planFold';
import { readFoldSheet } from '../folding/FoldSheet';
import type { FoldDriveOutcome } from '../folding/RigidFoldSolver';
import type { PatternIsland, Point2 } from '../analysis/Unfolding';
import { loadUnfolding, unfoldingOrNull } from '../analysis/UnfoldingCore';
import { RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { stateChangeStep } from './stateChangeStep';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { FOLD_UP_NET_CODES, LAY_OUT_NET_CODES } from './verbCodes';
import { reverseFreeSheet } from '../half-edge/MeshReverse';
import { sheetMaterialFrom, type PlainSheetMaterial } from '../folding/SheetPlate';
import { hypot2 } from '../math/hypot';

function editedMesh(ctx: MeshVerbContext): HalfEdgeMesh | undefined {
    try { return activeMesh(ctx); } catch { return undefined; }
}

/** The net's clearance from the faces it was unfolded from, as a fraction of their box's diagonal. */
const NET_CLEARANCE_REL = 0.25;

// ── Lay Out Net ─────────────────────────────────────────────────────────

/**
 * The operands of {@link layOutNet}.
 * @internal
 */
export const layOutNetParams = z.object({
    faceIds: z
        .array(z.string().min(1))
        .min(1)
        .describe("Face ids of the mesh to unfold into one net: flat, straight-edged, without holes."),
    at: z
        .tuple([z.number(), z.number(), z.number()])
        .optional()
        .describe("Where the net's lower-left corner goes, flat in the plane z = at[2]. Default: beside the faces, on their lowest level."),
    mark: z
        .boolean()
        .optional()
        .describe('Mark each crease mountain or valley with the angle it had on the faces (default true).'),
    material: z
        .object({
            thickness: z.number().positive().describe('Plate thickness, model units.'),
            radius: z.number().min(0).optional().describe('Inside bend radius (default 0).'),
            kFactor: z.number().min(0).max(0.5).optional().describe('Neutral layer depth over the thickness (default DIN 6935).'),
        })
        .optional()
        .describe("Lay out for a plate of this material: the faces are the part's outside, each fold gives up its bend deduction, and the value carries the material to set on the net."),
});

/**
 * {@link layOutNetParams} as a plain type.
 * @internal
 */
export interface LayOutNetParams {
    /** Face ids of the mesh to unfold into one net: flat, straight-edged, without holes. */
    readonly faceIds: readonly string[];
    /** Where the net's lower-left corner goes, flat in the plane `z = at[2]`. Default: beside the faces, on their lowest level. */
    readonly at?: Point3 | undefined;
    /** Mark each crease mountain or valley with the angle it had on the faces. Default `true`. */
    readonly mark?: boolean | undefined;
    /**
     * Lay out for a plate of this material: the faces are the part's
     * outside, each fold gives up its bend deduction, and the value carries
     * the material to set on the net.
     */
    readonly material?: {
        /** The plate's thickness, in model units. */
        readonly thickness: number;
        /** The inside bend radius. Default 0. */
        readonly radius?: number | undefined;
        /** The depth of the neutral layer over the thickness. Default: DIN 6935. */
        readonly kFactor?: number | undefined;
    } | undefined;
}

/**
 * A crease of a laid-out net and the fold angle it had on the faces.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface NetCrease {
    /** The crease's edge id. */
    readonly edgeId: string;
    /** Its dihedral on the faces, degrees: positive a mountain seen from the faces' front. */
    readonly degrees: number;
}

/**
 * What {@link layOutNet} made.
 * @internal
 */
export interface LayOutNetValue {
    /** The net's faces, one per face unfolded. */
    readonly faceIds: readonly string[];
    /** Which face of the net each unfolded face became, by unfolded face id. */
    readonly faceOf: Record<string, string>;
    /** Its creases, with the angle each folds back to. */
    readonly creases: readonly NetCrease[];
    /**
     * Laid out for a plate: the material to set on the net (Sheet
     * Material), its plate behind the faces, so the folded plate's
     * outside skin is the part (ADR-135 D5).
     */
    readonly material?: PlainSheetMaterial;
}

/** Why a set of faces does not lay out as one net. */
type LayOutRefusal = 'not-one-net' | 'not-flat' | 'has-hole' | 'curved-edge' | 'refused-face' | 'hem-mold-line' | 'curved-fold' | 'corner-relief' | 'failed';

const LAY_OUT_REFUSALS: Readonly<Record<LayOutRefusal, string>> = {
    'not-one-net': 'These faces do not unfold into one net: they must join across edges, and lay flat without overlapping.',
    'not-flat': 'Lay Out Net lays out flat faces; one of these is curved.',
    'has-hole': 'Lay Out Net lays out faces without holes; one of these has one.',
    'curved-edge': 'Lay Out Net lays out straight-edged faces; one of these has a curved edge.',
    'refused-face': 'One of these faces cannot be unfolded.',
    'hem-mold-line': 'A closed hem has no mold line; draw the part as a sheet and fold it.',
    'curved-fold': 'A fold here is not between straight edges, so it has no straight mold line to measure from.',
    'corner-relief': 'With this thickness two folds that meet at a corner no longer meet on the net: a bent part needs a relief cut there. Lay out faces whose folds do not share a corner.',
    failed: 'The net could not be drawn as faces.',
};

const layOutRefusal = (code: LayOutRefusal, detail = ''): VerbOperandError =>
    new VerbOperandError(LAY_OUT_REFUSALS[code] + detail, code);

/** One straight edge of the net on the page, and its fold angle if it is a crease. */
interface PageEdge { a: number; b: number; fold?: number }

/** The net on the page: its corners, and its edges, outline first. */
function pageNet(island: PatternIsland): { points: Point2[]; edges: PageEdge[]; pieces: { faceId: string; corners: number[] }[] } {
    let size = 0;
    for (const p of island.pieces) for (const ring of p.loops) for (const [x, y] of ring) size = Math.max(size, Math.abs(x), Math.abs(y));
    const eps = Math.max(size, TOLERANCES.zeroVectorLength) * RESIDUAL_REL * 16;
    const points: Point2[] = [];
    const at = (p: Point2): number => {
        for (let i = 0; i < points.length; i++) if (hypot2(points[i][0] - p[0], points[i][1] - p[1]) <= eps) return i;
        points.push(p);
        return points.length - 1;
    };
    const cuts: PageEdge[] = [];
    const folds: PageEdge[] = [];
    const seen = new Set<string>();
    const pieces: { faceId: string; corners: number[] }[] = [];
    for (const piece of island.pieces) {
        if (piece.method !== 'planar') throw layOutRefusal('not-flat');
        if (piece.loops.length !== 1) throw layOutRefusal('has-hole');
        const corners: number[] = [];
        for (const edge of piece.edges) {
            if (edge.path.length !== 2 || edge.role === 'touch') throw layOutRefusal('curved-edge');
            const a = at(edge.path[0]);
            const b = at(edge.path[1]);
            corners.push(a);
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            if (seen.has(key)) continue;
            seen.add(key);
            if (edge.role === 'fold') folds.push({ a, b, fold: edge.foldDegrees ?? 0 });
            else cuts.push({ a, b });
        }
        pieces.push({ faceId: piece.faceId, corners });
    }
    // A net is a tree of pieces, each fold drawn once. A fold drawn twice
    // has two sides of different lengths: a plate's bend deductions shrank
    // a piece across two folds at one corner (ADR-135 D4).
    if (folds.length !== island.pieces.length - 1) throw layOutRefusal('corner-relief');
    return { points, edges: [...cuts, ...folds], pieces };
}

/**
 * Unfold `faceIds` into one net and draw it flat in the mesh,
 * as one undo step named `Lay Out Net`. Refuses with `not-one-net`,
 * `not-flat`, `has-hole`, `curved-edge` or `refused-face`.
 * @internal
 */
export function layOutNet(ctx: MeshVerbContext, params: LayOutNetParams, run?: VerbRunOptions): VerbOutcome<LayOutNetValue, typeof LAY_OUT_NET_CODES> {
    return runVerb(ctx, {
        name: 'Lay Out Net',
        codes: LAY_OUT_NET_CODES,
        mesh: editedMesh(ctx),
        // The unfold module stays off first paint (its first-paint rule).
        load: [loadUnfolding],
        check: () => {
            const mesh = activeMesh(ctx);
            const ids = [...new Set(params.faceIds)];
            // The faces are the part's outside: its plate goes behind them.
            const material: PlainSheetMaterial | undefined = params.material && {
                thickness: params.material.thickness, side: 'front', joint: 'bend',
                radius: params.material.radius ?? 0, kFactor: params.material.kFactor,
            };
            const pattern = unfoldingOrNull()!.unfoldFaces(mesh, ids, {
                exactOnly: true,
                material: material && { thickness: material.thickness, side: 'front', radius: material.radius ?? 0, kFactor: material.kFactor },
            });
            if (pattern.refused.length > 0) {
                const r = pattern.refused[0];
                throw layOutRefusal('refused-face', ` (${r.faceId}: ${r.message})`);
            }
            if (pattern.thickness && 'refused' in pattern.thickness) throw layOutRefusal(pattern.thickness.refused.code);
            if (pattern.islands.length !== 1) throw layOutRefusal('not-one-net');
            const net = pageNet(pattern.islands[0]);
            const origin = params.at ? new Vector3(...params.at) : besideFaces(mesh, ids);
            let lx = Infinity, ly = Infinity;
            for (const [x, y] of net.points) { lx = Math.min(lx, x); ly = Math.min(ly, y); }
            return { mesh, material, net, origin, lx, ly };
        },
        body: (_notify, { mesh, material, net, origin, lx, ly }) => {
            return stateChangeStep(ctx.commandManager, mesh, 'Lay Out Net', () => {
                const vertices = net.points.map(([x, y]) => mesh.addVertex(new Vector3(origin.x + x - lx, origin.y + y - ly, origin.z)));
                drawFilledFromArrangement(mesh, () => net.edges.map((e) => mesh.makeFaceEdge(vertices[e.a], vertices[e.b])), false);
                const faceOf: Record<string, string> = {};
                const faces: Face[] = [];
                for (const piece of net.pieces) {
                    const face = faceThrough(mesh, piece.corners.map((i) => vertices[i]));
                    if (!face) throw new Error('Lay Out Net: a piece of the net was not drawn as a face.');
                    faceOf[piece.faceId] = face.id;
                    faces.push(face);
                }
                // Each piece lies on the page as its face is seen from the
                // front: the net must face +z, or it folds up inside out.
                const up = (): boolean => faces.every((f) => (kernelQuery(mesh)!.face(f.id)?.normal?.[2] ?? 0) > 0);
                if (!up() && !(reverseFreeSheet(mesh, faces[0]) && up())) {
                    throw new Error('Lay Out Net: the net was drawn facing down and could not be turned over.');
                }
                const q = kernelQuery(mesh)!;
                const creases: NetCrease[] = [];
                for (const e of net.edges) {
                    if (e.fold === undefined) continue;
                    const h = mesh.findHalfEdge(vertices[e.a], vertices[e.b]);
                    if (!h || !h.face || !h.twin?.face) throw new Error('Lay Out Net: a crease of the net was not drawn between two faces.');
                    creases.push({ edgeId: q.edgeIdOf(h.id) ?? h.id, degrees: e.fold });
                    if (params.mark !== false) markHalves(h, e.fold);
                }
                const value: LayOutNetValue = { faceIds: faces.map((f) => f.id), faceOf, creases, ...(material ? { material } : {}) };
                return value;
            });
        },
    }, run);
}

/** Mark both halves of the crease `h` with the fold angle `degrees`. */
function markHalves(h: HalfEdge, degrees: number): void {
    const mark = { kind: degrees >= 0 ? 'mountain' as const : 'valley' as const, angle: Math.min(180, Math.abs(degrees)) };
    h.crease = { ...mark };
    h.twin!.crease = { ...mark };
}

/** The face whose outer loop runs through exactly `corners`. */
function faceThrough(mesh: HalfEdgeMesh, corners: readonly Vertex[]): Face | null {
    const want = new Set(corners);
    const first = corners[0];
    for (const face of mesh.faces.values()) {
        const loop = mesh.getFaceVertices(face);
        if (loop.length !== want.size || !loop.includes(first)) continue;
        if (loop.every((v) => want.has(v))) return face;
    }
    return null;
}

/**
 * Where a net goes by default: past everything in the Context in +x (by a
 * quarter of the faces' diagonal), level with the faces' lowest corner,
 * so it is drawn clear of every face.
 */
function besideFaces(mesh: HalfEdgeMesh, faceIds: readonly string[]): Vector3 {
    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const id of faceIds) {
        const face = mesh.faces.get(id);
        if (!face) continue;
        for (const v of mesh.getFaceVertices(face)) { lo.min(v.position); hi.max(v.position); }
    }
    if (lo.x > hi.x) return new Vector3();
    const all = mesh.vertexBounds();
    return new Vector3(Math.max(all.max.x, hi.x) + lo.distanceTo(hi) * NET_CLEARANCE_REL, lo.y, lo.z);
}

// ── Fold Up Net ─────────────────────────────────────────────────────────

/**
 * The operands of {@link foldUpNet}.
 * @internal
 */
export const foldUpNetParams = z.object({
    faceIds: z
        .array(z.string().min(1))
        .min(1)
        .describe("The net: face ids of the mesh, a flat, straight-edged sheet in one piece with no holes."),
    groundFaceId: z
        .string()
        .min(1)
        .optional()
        .describe('The panel that stays still. Default: the largest.'),
    angles: z
        .array(z.object({
            edgeId: z.string().min(1).describe('A crease of the net (either half).'),
            degrees: z.number().min(-180).max(180).describe('Its fold angle: positive a mountain, negative a valley.'),
        }))
        .min(1)
        .optional()
        .describe('Creases to fold to these angles. Default: every marked crease to its mark.'),
    contact: z
        .enum(['stop', 'pass'])
        .optional()
        .describe("Panels that would pass through each other on the way: 'stop' (default; refused as 'contact') or 'pass' through."),
    requireClosed: z
        .boolean()
        .optional()
        .describe('Refuse a net that folds and joins but leaves edges open (default true).'),
    material: z
        .object({
            thickness: z.number().positive(),
            side: z.enum(['front', 'middle', 'back']),
            joint: z.enum(['bend', 'hinge']).optional(),
            radius: z.number().min(0).optional(),
            kFactor: z.number().min(0).max(0.5).optional(),
            maxFold: z.number().optional(),
        })
        .optional()
        .describe("The net's plate material (Lay Out Net's `material`): its plates stop the fold, and the seams are left to the plate, which is the part."),
});

/**
 * The how-word of {@link foldUpNet}, given in its options (the third
 * argument); the public verb puts it beside the operands.
 * @internal
 */
export interface FoldUpNetHow {
    /** Panels that would pass through each other on the way: `'stop'` (default; refused as `contact`) or `'pass'` through. */
    readonly contact?: 'stop' | 'pass' | undefined;
}

/**
 * {@link foldUpNetParams} as a plain type.
 * @internal
 */
export interface FoldUpNetParams {
    /** The net: face ids of the mesh, a flat, straight-edged sheet in one piece with no holes. */
    readonly faceIds: readonly string[];
    /** The panel that stays still. Default: the largest. */
    readonly groundFaceId?: string | undefined;
    /** Creases to fold to these angles. Default: every marked crease to its mark. */
    readonly angles?: readonly {
        /** A crease of the net (either half). */
        readonly edgeId: string;
        /** Its fold angle: positive a mountain, negative a valley. */
        readonly degrees: number;
    }[] | undefined;
    /** Refuse a net that folds and joins but leaves edges open. Default `true`. */
    readonly requireClosed?: boolean | undefined;
    /** The net's plate material: its plates stop the fold, and the seams are left to the plate, which is the part. */
    readonly material?: Omit<PlainSheetMaterial, 'creases'> | undefined;
}

/**
 * What {@link foldUpNet} did.
 * @internal
 */
export interface FoldUpNetValue {
    /** How the fold ended. */
    readonly outcome: FoldDriveOutcome;
    /** Every crease's fold angle after the fold, degrees, by edge id. */
    readonly angles: Record<string, number>;
    /** Seam edge pairs joined into one edge. */
    readonly joinedEdgeCount: number;
    /** Every edge of the folded faces has a face on both sides. */
    readonly closed: boolean;
    /** The folded faces. */
    readonly faceIds: readonly string[];
    /** Edges left open (only with `requireClosed: false`). */
    readonly open: readonly OpenSeam[];
}

/** A refusal found after the mesh changed: thrown past `stateChangeStep` so it puts the mesh back. */
class FoldUpRefusal extends Error {
    readonly refusal: VerbOperandError;
    constructor(refusal: VerbOperandError) {
        super(refusal.message);
        this.refusal = refusal;
    }
}

function gapMessage(open: readonly OpenSeam[], q: ReturnType<typeof kernelQuery>): string {
    const pairs = open.filter((s) => s.mateHalfEdgeId !== null && s.halfEdgeId < s.mateHalfEdgeId);
    const named = pairs.slice(0, 3).map((s) =>
        `edges ${q?.edgeIdOf(s.halfEdgeId) ?? s.halfEdgeId} and ${q?.edgeIdOf(s.mateHalfEdgeId!) ?? s.mateHalfEdgeId} are ${Number(s.gap!.toPrecision(3))} apart`);
    const more = pairs.length > 3 ? `, and ${pairs.length - 3} more` : '';
    return `The net's seams do not meet when folded: ${named.join('; ')}${more}.`;
}

/**
 * Fold a net up and join its seams, as one undo step named `Fold Up
 * Net`. Refuses with the fold's reasons (`not-a-disk`, `unknown-crease`,
 * `nothing-to-fold`, …), with `locked` or `contact` when the fold stops
 * short of its angles, with `seam-gap` when a seam's edges do not meet,
 * and with `not-closed` when the joined sheet is not closed (unless
 * `requireClosed` is false).
 * @internal
 */
export function foldUpNet(ctx: MeshVerbContext, params: FoldUpNetParams & FoldUpNetHow, run?: VerbRunOptions): VerbOutcome<FoldUpNetValue, typeof FOLD_UP_NET_CODES> {
    return runVerb(ctx, {
        name: 'Fold Up Net',
        codes: FOLD_UP_NET_CODES,
        mesh: editedMesh(ctx),
        check: () => {
            const mesh = activeMesh(ctx);
            // The sheet the net's faces make: the first thing the fold reads.
            const read = readFoldSheet(kernelQuery(mesh)!, params.faceIds);
            if (!read.ok) throw new VerbOperandError(FOLD_REFUSALS[read.reason], read.reason);
            return mesh;
        },
        body: (_notify, mesh) => {
            const fq = kernelQuery(mesh)!;
            const { material } = params;
            const plan = planFold(fq, {
                faceIds: params.faceIds,
                groundFaceId: params.groundFaceId,
                ...(params.angles ? { angles: params.angles } : { progress: 1 }),
                contact: params.contact,
                ...(material ? { material: sheetMaterialFrom(material, (id) => fq.edgeIdOf(id)) } : {}),
            });
            if (!plan.ok) throw new VerbOperandError(plan.message, plan.code);
            const { sheet, solver, outcome } = plan;
            if (outcome !== 'reached') {
                const code = outcome === 'contact' ? 'contact' : 'locked';
                throw new VerbOperandError(`${FOLD_REFUSALS[code]} The net stopped short of its angles.`, code);
            }
            const positions = solver.positions();
            const angles: Record<string, number> = {};
            sheet.creases.forEach((c, i) => { angles[c.edgeId] = (solver.angle(i) * 180) / Math.PI; });
            try {
                return stateChangeStep(ctx.commandManager, mesh, 'Fold Up Net', () => {
                    const moved = new Set<string>();
                    sheet.vertexIds.forEach((id, i) => {
                        const v = mesh.vertices.get(id)!;
                        const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
                        if (v.position.x === x && v.position.y === y && v.position.z === z) return;
                        v.position.set(x, y, z);
                        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
                        moved.add(id);
                    });
                    reindexMovedVertices(mesh, moved);
                    const faces = sheet.panelIds.map((id) => mesh.faces.get(id)!);
                    // A thick net's sheet is its flat pattern: each bend gave
                    // up its deduction, so the sheet's seams stand apart by
                    // design and the plate's skins are what meet (ADR-135 D2).
                    if (material) return { outcome, angles, joinedEdgeCount: 0, closed: false, faceIds: faces.map((f) => f.id), open: [] };
                    const report = joinSeams(mesh, faces);
                    const q = kernelQuery(mesh);
                    if (report.open.some((s) => s.mateHalfEdgeId !== null)) {
                        throw new FoldUpRefusal(new VerbOperandError(gapMessage(report.open, q), 'seam-gap'));
                    }
                    const closed = report.open.length === 0;
                    if (!closed && params.requireClosed !== false) {
                        throw new FoldUpRefusal(new VerbOperandError(
                            `The net folds, but ${report.open.length} of its edges have no seam to join: it does not close.`, 'not-closed'));
                    }
                    return {
                        outcome,
                        angles,
                        joinedEdgeCount: report.joined,
                        closed,
                        faceIds: faces.filter((f) => mesh.faces.get(f.id) === f).map((f) => f.id),
                        open: report.open,
                    };
                });
            } catch (e) {
                if (e instanceof FoldUpRefusal) throw e.refusal;
                throw e;
            }
        },
    }, run);
}
