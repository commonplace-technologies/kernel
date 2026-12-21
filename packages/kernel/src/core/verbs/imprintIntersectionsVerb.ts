/**
 * Imprint Intersections as a core verb (ADR-106 Phase 4,
 * ADR-108 K7): two faces of the mesh are cut along the curve
 * they share. Each face the curve crosses completely is split along it
 * (flat or ruled faces, holed or not, each curve kept in its exact form);
 * on a face it stops inside, it lies as a line of its own (ADR-109).
 * Nothing is removed: the person erases the piece they do not want.
 *
 * The cut is rehearsed on a copy first, so a refusal (the faces do not
 * cross, a kind the imprint does not take) comes back typed with no
 * command run. The kernel's own `reason` is the error code. One undo step
 * (`SnapshotCommand`, named `Imprint Intersections`).
 *
 * The cut and the evaluators it reads (K1, K3 and the developed-arc
 * evaluator) load on first use.
 * @internal
 */
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { ImprintIntersectionsResult } from '../half-edge/SurfaceIntersectionImprint';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { kernelPart } from '../kernelPart';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { IMPRINT_CODES } from './verbCodes';
import { operand } from '../deprecatedNames';
import { say, sentences } from '../messages/say';

type ImprintModule = typeof import('../half-edge/SurfaceIntersectionImprint');

let imprint: ImprintModule | null = null;

const loadImprint = kernelPart('surface-intersection-imprint', 
    () => import('../half-edge/SurfaceIntersectionImprint').then((m) => { imprint = m; return m; }),
);

function imprintModule(): ImprintModule {
    if (imprint === null) throw new Error('The surface intersection imprint did not load.');
    return imprint;
}

/**
 * The operands of {@link imprintIntersections}.
 * @internal
 */
export const imprintIntersectionsParams = z.union([
    z.object({
        firstFaceId: z.string().min(1).describe('One face id of the mesh.'),
        secondFaceId: z.string().min(1).describe('The other face id of the mesh, distinct from firstFaceId.'),
    }),
    z.object({
        faceA: z.string().min(1).describe('The earlier name of firstFaceId, read until 0.2.0.'),
        faceB: z.string().min(1).describe('The earlier name of secondFaceId, read until 0.2.0.'),
    }),
]);

/** @internal */
export type ImprintIntersectionsParams = z.infer<typeof imprintIntersectionsParams>;

/**
 * What {@link imprintIntersections} did.
 * @internal
 */
export interface ImprintIntersectionsValue {
    /** Faces divided by the curve. */
    cut: number;
    /** Faces the curve stops inside, where it is drawn as a line. */
    drawn: number;
    /** The pieces of the divided faces. */
    pieces: string[];
    /** Why a face was not cut, when one was not. */
    notCut: { faceId: string; reason: string; message: string }[];
}

const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * The line the app writes to its history (after `System: `).
 * @internal
 */
export function imprintIntersectionsSummary(value: ImprintIntersectionsValue): string {
    if (value.cut === 0) {
        return 'Drew the curve the two faces share on both; it stops inside each, so neither is divided';
    }
    const tail = value.notCut.length > 0
        ? `; the other was not cut (${lowerFirst(value.notCut[0].message).replace(/\.$/, '')})`
        : value.drawn > 0 ? '; on the other it stops inside, and is drawn there as a line' : '';
    return `Cut ${value.cut === 1 ? '1 face' : `${value.cut} faces`} along the curve they share${tail}`;
}

/**
 * Cut `firstFaceId` and `secondFaceId` along the curve they share, as one undo step.
 * Refuses with `unknown-face` or `same-face` for bad operands, and with
 * the kernel's reason (`no-intersection`, …) when the cut is refused.
 * When the kernel throws something that is not a refusal, an `error`
 * notice `imprint.kernel-rejected` carries what it threw.
 * @internal
 */
export function imprintIntersections(
    ctx: MeshVerbContext,
    params: ImprintIntersectionsParams,
    run?: VerbRunOptions,
): VerbOutcome<ImprintIntersectionsValue, typeof IMPRINT_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: sentences(say('step.imprint-intersections')),
        codes: IMPRINT_CODES,
        // ADR-108 K7: the cut is the general imprint, which reads K3 (where
        // the faces meet) and K1 (where that curve crosses their edges);
        // the validator's rules for what it makes live in these chunks too.
        load: [loadImprint, loadDevelopedArcEvaluator, loadCurveIntersectionSolver, loadFaceIntersectionSolver],
        mesh,
        check: () => {
            const m = activeMesh(ctx);
            const firstId = operand(params, 'firstFaceId', 'faceA'), secondId = operand(params, 'secondFaceId', 'faceB');
            const a = m.faces.get(firstId);
            const b = m.faces.get(secondId);
            if (!a || !b) {
                const missing = a ? secondId : firstId;
                throw new VerbOperandError(say('unknown-face', { face: missing }));
            }
            if (a === b) throw new VerbOperandError(say('imprint/same-face'));
            return { m, a, b };
        },
        body: (notify, { m, a, b }) => {
            const { imprintIntersections: cutFaces, SurfaceImprintRejection } = imprintModule();

            // Ask first, on a copy: a refusal is then typed, with no
            // command run and no error raised (a command whose action
            // throws is reported as an error, which a refusal is not).
            try {
                const rehearsal = new HalfEdgeMesh();
                rehearsal.fromJSON(m.toJSON());
                cutFaces(rehearsal, rehearsal.faces.get(a.id)!, rehearsal.faces.get(b.id)!);
            } catch (e) {
                if (e instanceof SurfaceImprintRejection) throw e;
                notify({ level: 'error', code: 'imprint.kernel-rejected', message: String(e) });
                throw new VerbOperandError(say('imprint/kernel-rejected'), undefined, String(e));
            }

            let thrown: unknown = null;
            let result: ImprintIntersectionsResult | null = null;
            const command = new SnapshotCommand(m, () => {
                try { result = cutFaces(m, a, b); } catch (e) { thrown = e; throw e; }
            }, sentences(say('step.imprint-intersections')));
            const report = () => {
                if (thrown) notify({ level: 'error', code: 'imprint.kernel-rejected', message: String(thrown) });
            };
            let committed: boolean;
            try {
                committed = ctx.commandManager.execute(command);
            } catch (e) {
                // A command manager whose error handler rethrows.
                report();
                throw e;
            }
            if (!committed || !result) {
                report();
                return { committed: false };
            }
            const done: ImprintIntersectionsResult = result;
            const divided = done.cut.filter((c) => c.pieces.length > 1);
            const value: ImprintIntersectionsValue = {
                cut: divided.length,
                drawn: done.cut.length - divided.length,
                pieces: divided.flatMap((c) => c.pieces.map((f) => f.id)).filter((id) => m.faces.has(id)),
                notCut: done.notCut.map((n) => ({ faceId: n.faceId, reason: n.reason, message: n.message })),
            };
            notify({ level: 'status', code: 'imprint.cut', message: imprintIntersectionsSummary(value) });
            return { committed: true, value };
        },
    }, run);
}
