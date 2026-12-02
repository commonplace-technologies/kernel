/**
 * DevEdgeConstructionValidation — opt-in per-OP validateMesh
 * postcondition on the edge-construction path (`makeFaceEdge` /
 * `makeFaceEdgeWithCrossings`).
 *
 * Division of labor with the existing layers:
 *
 *   - `DevCommandValidation` — per-COMMAND, dev-build
 *     default-on: attributes corruption to a user gesture.
 *   - THIS module — per-OP, always opt-in: attributes corruption to the
 *     individual kernel construction call *within* a gesture (a
 *     `makeFaceEdgeWithCrossings` chain can run many `makeFaceEdge` +
 *     `splitEdge` ops; the command-level check can't say which one broke
 *     the mesh). Intended for kernel test suites, fuzz harnesses (the
 *     ADR-080 Phase 0 arrangement fuzz), and console debugging.
 *   - `runPostcondition` (EulerOperators.ts) — the same contract for the
 *     canonical Euler operators, via their explicit `validate` params.
 *
 * Contract: THROWS on violation (like `runPostcondition`, unlike the
 * report-don't-throw command layer) — an opted-in construction test wants
 * hard attribution at the exact call. Never enabled by default anywhere:
 * `HalfEdgeMesh.debugEdgeConstructionValidator` is `null` (zero-cost)
 * until `enableEdgeConstructionValidation()` installs the hook.
 *
 * Lives as a separate module because the dependency direction forbids
 * `HalfEdgeMesh` importing `MeshValidator` (the validator imports the
 * mesh's types); the mesh holds only an injectable hook.
 */
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

function throwingValidator(mesh: HalfEdgeMesh, label: string): void {
    const errors = validateMesh(mesh);
    if (errors.length > 0) {
        throw new Error(
            `${label} postcondition failure (edge-construction validation):\n  ` +
                errors.join('\n  '),
        );
    }
}

/**
 * Install the throwing per-op validator on the edge-construction path.
 * Returns a disposer (also available as
 * {@link disableEdgeConstructionValidation}) — tests should disable in
 * `afterEach`/`finally` so unrelated suites keep the zero-cost default.
 * @internal
 */
export function enableEdgeConstructionValidation(): () => void {
    HalfEdgeMesh.debugEdgeConstructionValidator = throwingValidator;
    return disableEdgeConstructionValidation;
}

/**
 * Remove the hook (restores the zero-cost default).
 *
 * @internal
 */
export function disableEdgeConstructionValidation(): void {
    HalfEdgeMesh.debugEdgeConstructionValidator = null;
}

/**
 * Whether the per-op construction validator is currently installed.
 *
 * @internal
 */
export function isEdgeConstructionValidationEnabled(): boolean {
    return HalfEdgeMesh.debugEdgeConstructionValidator !== null;
}
