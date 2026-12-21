/**
 * A STEP document of plain objects for the writer's tests: Contexts, their
 * placements, and no composer (`getComposedAssembly` answers `null`, and
 * counts the calls). The app's scene graph is the real one; the writer
 * reads either structurally (`StepDocument`).
 */
import { Matrix4, Quaternion, Vector3 } from '../../kernel/src/core/math/linear';
import { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { newEntityId } from '../../kernel/src/core/half-edge/EntityId';
import type { StepContext, StepDocument, StepInstance } from './StepExporter';

/**
 * Contexts and their placements, as the writer reads them.
 * @internal
 */
export class StepTree implements StepDocument {
    readonly rootDefinitionId = 'model';
    /** How many times the writer asked for a composite. */
    composed = 0;
    private readonly defs = new Map<string, StepContext>();

    constructor(rootMesh: HalfEdgeMesh = new HalfEdgeMesh()) {
        this.defs.set(this.rootDefinitionId, { id: this.rootDefinitionId, name: 'Model', sign: '+1', geometry: rootMesh, children: [] });
    }

    /** A new Context holding `mesh`; its id. */
    createDefinition(mesh: HalfEdgeMesh, name: string, sign: '+1' | '-1' = '+1'): string {
        const id = newEntityId();
        this.defs.set(id, { id, name, sign, geometry: mesh, children: [] });
        return id;
    }

    getDefinition(id: string): StepContext | undefined {
        return this.defs.get(id);
    }

    /** Place `inst` in Context `parentId`. */
    addChild(parentId: string, inst: StepInstance): void {
        this.defs.get(parentId)!.children.push(inst);
    }

    getComposedAssembly(): null {
        this.composed++;
        return null;
    }
}

/**
 * A placement of Context `definitionId` at `m`.
 * @internal
 */
export const placed = (definitionId: string, name: string, m: Matrix4): StepInstance =>
    ({ id: newEntityId(), definitionId, name, matrix: m.clone(), updateMatrix: () => {} });

/**
 * A rigid placement: moved to `at`, turned `angle` about z, scaled by `scale`.
 * @internal
 */
export const place = (at: Vector3, angle = 0, scale = new Vector3(1, 1, 1)): Matrix4 =>
    new Matrix4().compose(at, new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), angle), scale);
