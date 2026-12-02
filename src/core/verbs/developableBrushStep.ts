/**
 * The Developable Brush's one undo step (ADR-032,
 * ADR-031 §6): two cubic Bezier rails become a `developable-bezier` face
 * when the pair is developable as a whole, a chain of developable faces
 * along shared rulings when one spans them
 * (`half-edge/DevelopableChainBuild.ts`), a chain FITTED along the rails'
 * curved torsal path when its far rail lands within a tolerance of rail B
 * (`analysis/RailPairChainFit.ts`), and a `ruled` face otherwise.
 *
 * The Developable Brush tool's commit and the `tool.developableBrush` verb
 * both run {@link developableBrushStep}, so the gesture and a headless call
 * build one model. Kept apart from `developableVerb.ts` because it reaches
 * the chain decomposition and its builder, which only the Brush's chunk
 * loads: the verb imports it lazily ({@link loadDevelopableBrushStep}).
 * @internal
 */
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { buildDevelopableChain } from '../half-edge/DevelopableChainBuild';
import { isLangRoschelDevelopable, LANG_ROSCHEL_TOLERANCE } from '../math/BezierMath';
import { decomposeRailPair, type ChainDecomposition, type ChainRefusal } from '../math/DevelopableChain';
import { ladderRatios } from '../math/DevelopabilityResidual';
import { fitRailPairChain, type RailPairFit, type RailPairFitRefusal } from '../analysis/RailPairChainFit';
import { toleranceContext } from '../ToleranceContext';
import type { VerbNotice } from './VerbNotice';
import { DEVELOPABLE_BRUSH_NAME } from './developableVerb';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';

export { DEVELOPABLE_BRUSH_NAME, DEVELOPABLE_BRUSH_SELF_CROSSING_HINT } from './developableVerb';

/**
 * Which of the three outcomes a Brush commit made.
 * @internal
 */
export type DevelopableBrushKind = 'developable-bezier' | 'chain' | 'fitted' | 'ruled';

/**
 * What {@link developableBrushStep} did.
 * @internal
 */
export interface DevelopableBrushStepResult {
    committed: boolean;
    /** The outcome, when it committed. */
    kind: DevelopableBrushKind | null;
    /** The faces made, in chain order (one for a whole or ruled pair). */
    faces: Face[];
    /** The undo step, when it committed (the imprint's subject). */
    command: SnapshotCommand;
    /** The pair's chain decomposition, or why it has none. */
    chain: ChainDecomposition | ChainRefusal;
    /** The worst Lang–Röschel ladder ratio, for a ruled fallback's message. */
    worstRatio: number;
    /** The fitted chain, or why none was fitted (only when no exact chain spans the rails). */
    fit: RailPairFit | RailPairFitRefusal | null;
    /** How far the fitted chain's far rail may stand from rail B. */
    fitTolerance: number;
}

/**
 * How a Brush step may fit a chain where no exact one spans the rails.
 * @internal
 */
export interface DevelopableBrushOptions {
    /**
     * How far the fitted chain's far rail may stand from rail B (model
     * units). Defaults to the model's linear tolerance, so the rails stay
     * where they were drawn to within it.
     */
    fitTolerance?: number;
}

/**
 * Commit rails `railACurve` / `railBCurve` (in the mesh's own frame) as ONE
 * {@link SnapshotCommand} named `Developable Brush`, through the W13 gate:
 * the whole pair when Lang–Röschel holds, else its chain when one spans
 * the rails, else a general ruled face. A kernel refusal throws inside
 * the command, which rolls it back. `chain` is the pair's decomposition
 * when the caller already has it (the tool's preview cache).
 * @internal
 */
export function developableBrushStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    railACurve: BezierCurve,
    railBCurve: BezierCurve,
    chain: ChainDecomposition | ChainRefusal = decomposeRailPair(railACurve, railBCurve),
    options: DevelopableBrushOptions = {},
): DevelopableBrushStepResult {
    const capture: { faces: Face[]; kind: DevelopableBrushKind | null; worstRatio: number } = {
        faces: [],
        kind: null,
        worstRatio: 0,
    };
    const fitTolerance = options.fitTolerance ?? toleranceContext.linear;
    let fit: RailPairFit | RailPairFitRefusal | null = null;
    const fitted = (): RailPairFit | RailPairFitRefusal => (fit ??= fitRailPairChain(railACurve, railBCurve, fitTolerance));

    const command = new SnapshotCommand(
        mesh,
        () => {
            capture.faces = [];
            // The whole pair first, exactly as before ADR-031 §6: two
            // Bezier wire rails and one face between them.
            const ladderOk = (() => {
                const ratios = ladderRatios(railACurve, railBCurve);
                return ratios !== null && Math.max(...ratios) <= LANG_ROSCHEL_TOLERANCE;
            })();
            if (!ladderOk && chain.ok) {
                // ADR-031 §6 — the chain of developable pieces, one
                // face each, sharing the ruling edges.
                const built = buildDevelopableChain(mesh, chain);
                if (!built) throw new Error('developableBrush: the chain built no faces');
                capture.faces = built.faces;
                capture.kind = 'chain';
                return;
            }
            // No exact chain: one fitted along the rails' curved torsal
            // path, its far rail within the tolerance of rail B.
            const f = !ladderOk && !chain.ok && chain.reason === 'no-chain' ? fitted() : null;
            if (f?.ok) {
                const built = buildDevelopableChain(mesh, f.chain);
                if (!built) throw new Error('developableBrush: the fitted chain built no faces');
                capture.faces = built.faces;
                capture.kind = 'fitted';
                return;
            }

            // Vertex authoring: rail A endpoints, then rail B
            // endpoints. Snapping is the host's job —
            // the click positions already sit on what they snapped to.
            const aStart: Vertex = mesh.addVertex(railACurve.controls[0].clone());
            const aEnd: Vertex = mesh.addVertex(railACurve.controls[3].clone());
            const bStart: Vertex = mesh.addVertex(railBCurve.controls[0].clone());
            const bEnd: Vertex = mesh.addVertex(railBCurve.controls[3].clone());

            // Author the two Bezier wire edges. `makeBezierEdge`
            // throws if the two vertices share a face — here both
            // pairs are fresh, so the call is safe.
            const railAEdge: HalfEdge = mesh.makeBezierEdge(aStart, aEnd, railACurve);
            const railBEdge: HalfEdge = mesh.makeBezierEdge(bStart, bEnd, railBCurve);

            // Pair the rails for the F2 boundary loop convention
            // (railA u=0→1, railB u=1→0 — ADR-002 ruled walk).
            // `makeDevelopableBezierFace` and `loftBetweenEdges`
            // both accept railA forward and the twin of railB,
            // because the twin walks the curve in reverse.
            const railBReverse: HalfEdge = railBEdge.twin
                ?? (() => {
                    throw new Error(
                        'developableBrush: rail B edge missing twin (kernel invariant)',
                    );
                })();

            // Check Lang–Röschel on the real half-edges (now that
            // they're in the mesh and carry the curves). The
            // result drives the developable / ruled branch and
            // also gives us a worst-ratio diagnostic to surface
            // when we fall back.
            const ladder = isLangRoschelDevelopable(railAEdge, railBReverse);
            capture.worstRatio = ladder.worstRatio ?? 0;

            if (ladder.ok) {
                const developableFace = mesh.makeDevelopableBezierFace(
                    railAEdge,
                    railBReverse,
                );
                if (developableFace) {
                    capture.faces = [developableFace];
                    capture.kind = 'developable-bezier';
                    return;
                }
                // Should never happen — the ladder passed but the
                // kernel refused. Treat as a hard bug and let the
                // snapshot roll back.
                throw new Error(
                    'developableBrush: Lang–Röschel ok but ' +
                    'makeDevelopableBezierFace returned null',
                );
            }

            // No chain spans the rails — fall back to a general ruled
            // face. Same rails, same boundary topology, just a ruled
            // descriptor. The user can fix the rails later and
            // re-authoring is one undo unit.
            const ruledFace = mesh.loftBetweenEdges(railAEdge, railBReverse);
            if (!ruledFace) {
                throw new Error(
                    'developableBrush: ruled fallback rejected by ' +
                    'loftBetweenEdges — bug or unexpected mesh state',
                );
            }
            capture.faces = [ruledFace];
            capture.kind = 'ruled';
        },
        DEVELOPABLE_BRUSH_NAME,
    );

    const committed = commandManager.execute(command);
    return {
        committed,
        kind: committed ? capture.kind : null,
        faces: committed ? capture.faces : [],
        command,
        chain,
        worstRatio: capture.worstRatio,
        fit,
        fitTolerance,
    };
}

/**
 * What the person is told about a committed Brush step: a ruled fallback
 * says why the pair is not developable (`warning`), a chain names its
 * pieces (`status`), a whole developable face says nothing. The Brush
 * tool shows the same words (the fallback as its footer error).
 * @internal
 */
export function developableBrushNotice(step: DevelopableBrushStepResult): VerbNotice | null {
    const { chain } = step;
    if (step.kind === 'ruled') {
        const why = chain.ok
            ? ''
            : chain.reason === 'degenerate'
                ? ' A corner ruling has no length.'
                : ' No chain of plane, cylinder, cone and tangent-developable pieces spans these rails' + fitWhy(step) + '.';
        return {
            level: 'warning',
            code: 'developableBrush.ruled-fallback',
            message: 'Developable Brush: rail pair is not Lang–Röschel ' +
                `developable (worst ratio ${step.worstRatio.toExponential(2)});${why} ` +
                'Created a general ruled face instead.',
        };
    }
    if (step.kind === 'fitted' && step.fit?.ok) {
        return {
            level: 'status',
            code: 'developableBrush.fitted',
            message: `Developable Brush: fitted ${step.fit.pieces} cone and cylinder faces along the rails; `
                + `rail B moved by at most ${step.fit.deviation.toPrecision(2)} (tolerance ${step.fitTolerance.toPrecision(2)}).`,
        };
    }
    if (step.kind === 'chain' && chain.ok) {
        const names = chain.pieces.map((p) => p.pieceClass).join(', ');
        return {
            level: 'status',
            code: 'developableBrush.chain',
            message: chain.pieces.length === 1
                ? `Developable Brush: made one ${names} face.`
                : `Developable Brush: made ${chain.pieces.length} developable faces along shared rulings (${names}).`,
        };
    }
    return null;
}

/** Why the fit did not stand in for an exact chain, for the fallback's message. */
function fitWhy(step: DevelopableBrushStepResult): string {
    const f = step.fit;
    if (!f || f.ok) return '';
    if (f.reason === 'bound' && f.deviation !== undefined) {
        return `, and a fitted chain would move rail B by ${f.deviation.toPrecision(2)}, more than the tolerance ${step.fitTolerance.toPrecision(2)}`;
    }
    return f.reason === 'edge-of-regression' ? ', and a fitted chain\'s rulings would cross between the rails' : '';
}
