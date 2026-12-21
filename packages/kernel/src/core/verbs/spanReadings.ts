/**
 * ADR-130 — the readings of a span between two curves (Loft through two open
 * edges). The solver offers what it can build for the pair, and `Tab` cycles
 * them (ADR-124 Q4: only buildable readings are offered):
 *
 *   - **ruled** — the straight rulings between the rails (`loftBetweenEdges`,
 *     today's Skin). Always offered: the default.
 *   - **developable** — the `developable-bezier` patch on the same rails
 *     (`makeDevelopableBezierFace`, the surface Developable Brush builds), when
 *     both rails are free cubic Béziers whose control nets pass the
 *     Lang–Röschel ladder.
 *
 * Both readings make one face on the rails, so a re-solve keeps the boundary
 * the person picked. Kept apart from `skinVerb.ts` because the ladder check
 * reaches `BezierMath`, which only the surface tools' chunks load.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { edgeOf } from '../half-edge/RadialRingCore';
import { isLangRoschelDevelopable } from '../math/BezierMath';
import { orientRailB, skinStep, SKIN_REJECTED_MESSAGE, type SkinStepResult } from './skinVerb';
import { VerbOperandError } from './VerbCore';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';

/**
 * How a span between two curves is built.
 * @internal
 */
export type SpanReading = 'ruled' | 'developable';

/**
 * The prompt's word for each reading.
 * @internal
 */
export const SPAN_READING_LABEL: Readonly<Record<SpanReading, string>> = {
    ruled: 'Ruled',
    developable: 'Developable',
};

function isCubicBezier(h: HalfEdge): boolean {
    return h.curve.type === 'bezier-cubic' || h.curve.type === 'rational-bezier-cubic';
}

/**
 * The readings the solver can build between `railA` and `railBAsPicked`,
 * the default first. Ruled is always first; developable follows only when
 * the patch builder would accept the pair.
 * @internal
 */
export function spanReadings(railA: HalfEdge, railBAsPicked: HalfEdge): SpanReading[] {
    const readings: SpanReading[] = ['ruled'];
    const railB = orientRailB(railA, railBAsPicked);
    if (
        railA.face === null && railB.face === null
        && edgeOf(railA) !== edgeOf(railB)
        && isCubicBezier(railA) && isCubicBezier(railB)
        && isLangRoschelDevelopable(railA, railB).ok
    ) {
        readings.push('developable');
    }
    return readings;
}

/**
 * Build the span between `railA` and `railBAsPicked` as `reading`, one undo
 * step named `Skin` either way (the verb the history has always shown for a
 * two-rail span). A pair the builder refuses is rolled back inside the step.
 * @internal
 */
export function spanStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    railA: HalfEdge,
    railBAsPicked: HalfEdge,
    reading: SpanReading,
): SkinStepResult {
    if (reading === 'ruled') return skinStep(commandManager, mesh, railA, railBAsPicked);
    const railB = orientRailB(railA, railBAsPicked);
    const made = { face: null as Face | null };
    const command = new SnapshotCommand(mesh, () => {
        made.face = mesh.makeDevelopableBezierFace(railA, railB);
        if (!made.face) throw new VerbOperandError(SKIN_REJECTED_MESSAGE, 'skin-rejected');
    }, sentences(say('step.skin')));
    const committed = commandManager.execute(command);
    const face = committed && made.face && mesh.faces.has(made.face.id) ? made.face : null;
    if (!face) {
        const refusal = commandManager.lastRefusal();
        return { committed: false, rejected: refusal?.kind === 'threw' };
    }
    return { committed: true, face, command, rejected: false };
}
