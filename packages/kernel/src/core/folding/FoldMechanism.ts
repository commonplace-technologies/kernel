/**
 * A sheet read as a mechanism (Tachi, "Simulation of Rigid Origami",
 * 4OSME 2009): its creases, the closure rows the rigid fold solver keeps
 * and their derivatives by each crease's angle, and how many ways the
 * sheet can fold from where it stands. A host that moves the panels with
 * a solver of its own (panels as rigid parts, creases as hinges) reads
 * here what Fold would keep and what freedoms Fold sees.
 *
 * Angles are degrees, as everywhere in the public kernel. A loop's turn
 * rows are degrees too, so a turn row's derivative by a crease's angle is
 * that crease's unit direction leaving the vertex (Tachi's eq. 8). Round a
 * hole the loop also has three placement rows, in model units.
 *
 * Reads the model through `kernelQuery()` only; changes nothing.
 *
 * @module
 */
import type { KernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet, type FoldSheetRefusal } from './FoldSheet';
import { RigidFoldSolver } from './RigidFoldSolver';
import { FOLD_REFUSALS } from './planFold';

const DEGREES = 180 / Math.PI;

/**
 * One crease of a {@link FoldMechanism}.
 * @internal
 */
export interface FoldMechanismCrease {
    /** The crease's edge. */
    readonly edgeId: string;
    /** The vertex the edge starts at. */
    readonly startVertexId: string;
    /** The vertex the edge ends at. */
    readonly endVertexId: string;
    /** The face on the edge's own side: the fold angle turns `inFaceId`'s face relative to it. */
    readonly outFaceId: string;
    /**
     * The face on the edge's twin's side. The fold angle turns it about
     * the edge, start to end, right-handed, relative to `outFaceId`'s:
     * positive is a mountain.
     */
    readonly inFaceId: string;
    /** The fold angle the rows are read at, degrees. */
    readonly degrees: number;
}

/**
 * One closure loop of a {@link FoldMechanism}: the panels round an interior
 * vertex, or round a hole in the sheet, that must come back onto
 * themselves.
 * @internal
 */
export interface FoldClosureLoop {
    /** The interior vertex the loop goes round, or null for a hole in the sheet. */
    readonly vertexId: string | null;
    /** The creases crossed going round, in order, as indices into `creases`. */
    readonly creases: readonly number[];
    /**
     * How far the loop is from closing: its turn (3 numbers, a rotation
     * vector in degrees) and round a hole its placement (3 more, model
     * units). Zero, to rounding, where the sheet stands.
     */
    readonly residual: readonly number[];
    /** For each crease in `creases`, the rows' derivatives by its angle (per degree). */
    readonly derivatives: readonly (readonly number[])[];
}

/**
 * The sheet as a mechanism, or why the faces are not a sheet.
 * @internal
 */
export type FoldMechanism =
    | {
        /** The faces are a sheet, and were read. */
        readonly ok: true;
        /** The face that stays put: the rows are in the frame it carries. */
        readonly groundFaceId: string;
        /** Every crease of the sheet. */
        readonly creases: readonly FoldMechanismCrease[];
        /** Every closure loop: round each vertex inside the sheet, then round each hole in it. */
        readonly loops: readonly FoldClosureLoop[];
        /**
         * How many ways the sheet can fold from here: its creases less
         * the rank of the closure rows (first order). Null for a sheet too
         * large to rank (over four million row entries).
         */
        readonly freedomCount: number | null;
    }
    | {
        readonly ok: false;
        /** Why, as a code. */
        readonly code: FoldSheetRefusal | 'not-in-operand' | 'unknown-crease';
        /** Why, in a sentence. */
        readonly message: string;
    };

/**
 * Options of {@link foldMechanism}.
 * @internal
 */
export interface FoldMechanismOptions {
    /** The face that stays put (default the first of `faceIds`). */
    readonly groundFaceId?: string;
    /**
     * Fold angles to read the rows at instead of where the sheet stands,
     * degrees by crease edge id; creases left out keep their angle. The
     * model is not moved, and the rows say how far those angles are from
     * a state the sheet can take.
     */
    readonly degrees?: Readonly<Record<string, number>>;
}

/**
 * Read the sheet the faces `faceIds` make as a mechanism.
 * @internal
 */
export function foldMechanism(q: KernelQuery, faceIds: readonly string[], options: FoldMechanismOptions = {}): FoldMechanism {
    const read = readFoldSheet(q, faceIds);
    if (!read.ok) return { ok: false, code: read.reason, message: FOLD_REFUSALS[read.reason] };
    const { sheet } = read;
    const groundFaceId = options.groundFaceId ?? sheet.panelIds[0];
    const ground = sheet.panelIds.indexOf(groundFaceId);
    if (ground < 0) return { ok: false, code: 'not-in-operand', message: FOLD_REFUSALS['not-in-operand'] };
    // Bent panels' diagonals are the solver's own: a sheet read here has none.
    const solver = new RigidFoldSolver(sheet, { ground });
    const angles = Float64Array.from(sheet.creases, (c) => c.angle0);
    for (const [edgeId, degrees] of Object.entries(options.degrees ?? {})) {
        const c = sheet.creaseByEdge.get(edgeId) ?? sheet.creaseByEdge.get(q.edge(edgeId)?.id ?? '');
        if (c === undefined || !Number.isFinite(degrees)) return { ok: false, code: 'unknown-crease', message: FOLD_REFUSALS['unknown-crease'] };
        angles[c] = degrees / DEGREES;
    }
    if (options.degrees) solver.pose(angles);

    const rows = solver.closureRows();
    const holes = sheet.scale;
    const loops = rows.loops.map((loop, k): FoldClosureLoop => {
        const w = loop.width;
        // Turn rows in degrees (derivatives unitless); placement rows back
        // in model units (the solver keeps them over the sheet's size).
        const perDegree = (d: number) => (d < 3 ? 1 : holes / DEGREES);
        const residual = Array.from({ length: w }, (_, d) => rows.residual[loop.offset + d] * (d < 3 ? DEGREES : holes));
        return {
            vertexId: k < sheet.interior.length ? sheet.vertexIds[sheet.interior[k]] : null,
            creases: loop.entries.map((e) => e.crease),
            residual,
            derivatives: loop.entries.map((_, j) => Array.from({ length: w }, (_, d) => loop.derivatives[j * w + d] * perDegree(d))),
        };
    });
    return {
        ok: true,
        groundFaceId,
        creases: sheet.creases.map((c, i) => ({
            edgeId: c.edgeId,
            startVertexId: sheet.vertexIds[c.start],
            endVertexId: sheet.vertexIds[c.end],
            outFaceId: sheet.panelIds[c.out],
            inFaceId: sheet.panelIds[c.in],
            degrees: solver.angle(i) * DEGREES,
        })),
        loops,
        freedomCount: solver.degreesOfFreedom(),
    };
}
