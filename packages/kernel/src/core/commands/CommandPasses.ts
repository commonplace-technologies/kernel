/**
 * The command passes of the edit lane (`CommandPassLane.ts`): what
 * the command manager runs after each edit. Loaded by the lane, or
 * imported statically by the kernel entry, never by first paint.
 * @internal
 */
export { validateMeshAfterCommand } from './DevCommandValidation';
export { normalizeShellOrientation } from './ShellOrientationNormalizer';
export { reconcileDerivedCurves, captureCurveBaseline, reconcileCurvesOf } from './CurveReconciler';
export { MeshDeltaMismatch, applyMeshDelta, diffMeshJSON, jsonEqual } from './MeshDelta';
export { splitSharedLines, settleSharedLines } from '../half-edge/SharedLines';
