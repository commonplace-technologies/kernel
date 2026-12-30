/**
 * A push of a solid's face undone because of an open sheet beside the
 * solid or joined to its edges: the push run on the solids alone, and the
 * sheets put back.
 *
 * The push is the solid's. A sheet standing on an edge the push moves,
 * shortens or takes away was drawn along with it off its own surface, or
 * came back joined to nothing. Set aside, it stays where it was, as beside
 * a Boolean (`SheetImprint`): what lies in the volume the push added or
 * took goes, and an edge that still runs along the solid's is joined to it.
 */
import { facesMeetImplOrNull } from '../half-edge/FacesMeetCore';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { radialEdgeOpsOrNull } from '../half-edge/RadialRingCore';
import type { FaceOffsetStepResult } from './OffsetCore';
import type { Step, StepInput } from './OffsetCappedSheet';
import { withRetry } from './OffsetRetry';
import { meshAtStart, type OffsetStepEnv } from './OffsetStepEnv';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';

/**
 * Run `step`; where its answer was not a solid (`cannot-build`) and open
 * sheets stand beside the solid pushed, run it without them and put them
 * back. The answer stands only where the whole is valid and no two faces
 * run through each other that did not before.
 * @internal
 */
export function withSheetsAside(mesh: HalfEdgeMesh, input: StepInput, env: OffsetStepEnv, step: Step): FaceOffsetStepResult {
    return withRetry(mesh, input, env, step, (code) => code === 'cannot-build', (m, id) => {
        const ops = radialEdgeOpsOrNull(), drill = RAIL_SWEEP_HELD ? null : railSweepOrNull(), meet = facesMeetImplOrNull();
        if (!ops || !drill || !meet) return null;
        const split = ops.splitAttachedSheets(m);
        if (!split.sheets || !split.shells.faces.has(id)) return null;
        m.fromJSON(split.shells.toJSON());
        return {
            finish: () => {
                m.fromJSON(drill.sheetsBesideChange(m, split, Math.abs(input.distance) / 2).toJSON());
                return validateMesh(m, '+1').length === 0 && !meet.crossesAnew(m, () => meshAtStart(input.startState));
            },
        };
    });
}
