/**
 * The Developable Brush's one undo step (ADR-032,
 * ADR-031 §6): two cubic Bezier rails become a `developable-bezier` face
 * when the pair is developable as a whole, a chain of developable faces
 * along shared rulings when one spans them
 * (`half-edge/DevelopableChainBuild.ts`), a chain FITTED along the rails'
 * curved torsal path when its far rail lands within a tolerance of rail B
 * (`analysis/RailPairChainFit.ts`), cones on both rails folded along
 * the rulings they share when asked (`creased`, `math/DevelopableChain.creasedRailPair`), and a
 * `ruled` face otherwise.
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
import { isLangRoschelDevelopable } from '../math/BezierMath';
import { creasedRailPair, decomposeRailPair, type ChainDecomposition, type ChainRefusal } from '../math/DevelopableChain';
import { isDevelopableRailPair } from '../math/DevelopabilityResidual';
import { fitRailPairChain, type RailPairFit, type RailPairFitRefusal } from '../analysis/RailPairChainFit';
import { toleranceContext } from '../ToleranceContext';
import type { VerbNotice } from './VerbNotice';
import { DEVELOPABLE_BRUSH_NAME } from './developableVerb';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';
import { say, sentences } from '../messages/say';

export { DEVELOPABLE_BRUSH_NAME, DEVELOPABLE_BRUSH_SELF_CROSSING_HINT } from './developableVerb';

/**
 * Which outcome a Brush commit made.
 * @internal
 */
export type DevelopableBrushKind = 'developable-bezier' | 'chain' | 'fitted' | 'creased' | 'ruled';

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
    /** The worst Lang–Röschel ratio (ladder or ruling twist), for a ruled fallback's message. */
    worstRatio: number;
    /** The fitted chain, or why none was fitted (only when no exact chain spans the rails). */
    fit: RailPairFit | RailPairFitRefusal | null;
    /** How far the fitted chain's far rail may stand from rail B. */
    fitTolerance: number;
    /** For `kind: 'creased'`: the largest fold, in radians, and how many rulings fold. */
    fold?: number;
    folds?: number;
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
    /**
     * Where no exact chain spans the rails, make cones that meet both
     * rails exactly, folded along the rulings they share, instead of
     * fitting a chain or making a ruled face.
     */
    creased?: boolean;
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
    const capture: { faces: Face[]; kind: DevelopableBrushKind | null; worstRatio: number; fold?: number; folds?: number } = {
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
            const ladderOk = isDevelopableRailPair(railACurve, railBCurve);
            if (!ladderOk && chain.ok) {
                // ADR-031 §6 — the chain of developable pieces, one
                // face each, sharing the ruling edges.
                const built = buildDevelopableChain(mesh, chain);
                if (!built) throw new Error('developableBrush: the chain built no faces');
                capture.faces = built.faces;
                capture.kind = 'chain';
                return;
            }
            // No exact chain, and folds asked for: cones meeting both
            // rails exactly, folded along the rulings they share.
            const creased = !ladderOk && !chain.ok && chain.reason === 'no-chain' && options.creased ? creasedRailPair(railACurve, railBCurve) : null;
            if (creased) {
                const built = buildDevelopableChain(mesh, creased.chain);
                if (!built) throw new Error('developableBrush: the creased pair built no faces');
                capture.faces = built.faces;
                capture.kind = 'creased';
                capture.fold = creased.fold;
                capture.folds = creased.folds;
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
            capture.worstRatio = Math.max(ladder.worstRatio ?? 0, ladder.worstTwistRatio ?? 0);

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
        ...(committed && capture.fold !== undefined ? { fold: capture.fold, folds: capture.folds } : {}),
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
        const why = chain.ok ? 'none' : chain.reason === 'degenerate' ? 'degenerate' : fitWhy(step);
        const f = step.fit;
        return {
            level: 'warning',
            code: 'developableBrush.ruled-fallback',
            message: sentences(say('developableBrush.ruled-fallback', {
                why,
                ratio: step.worstRatio,
                deviation: f && !f.ok && f.deviation !== undefined ? f.deviation : 0,
                tolerance: step.fitTolerance,
            })),
        };
    }
    if (step.kind === 'fitted' && step.fit?.ok) {
        return {
            level: 'status',
            code: 'developableBrush.fitted',
            message: sentences(say('developableBrush.fitted', { count: step.fit.pieces, twisted: step.fit.twisted ? 'yes' : 'no', deviation: step.fit.deviation, tolerance: step.fitTolerance })),
        };
    }
    if (step.kind === 'creased' && step.fold !== undefined) {
        return {
            level: 'status',
            code: 'developableBrush.creased',
            message: sentences(say('developableBrush.creased', { count: step.faces.length, folds: step.folds ?? 0, angle: step.fold * 180 / Math.PI })),
        };
    }
    if (step.kind === 'chain' && chain.ok) {
        return {
            level: 'status',
            code: 'developableBrush.chain',
            message: sentences(say('developableBrush.chain', { count: chain.pieces.length, pieces: chain.pieces.map((p) => `term.piece-${p.pieceClass}`) })),
        };
    }
    return null;
}

/** Why the fit did not stand in for an exact chain, for the fallback's message. */
function fitWhy(step: DevelopableBrushStepResult): 'bound' | 'crossing' | 'no-chain' {
    const f = step.fit;
    if (!f || f.ok) return 'no-chain';
    if (f.reason === 'bound' && f.deviation !== undefined) return 'bound';
    return f.reason === 'edge-of-regression' ? 'crossing' : 'no-chain';
}
