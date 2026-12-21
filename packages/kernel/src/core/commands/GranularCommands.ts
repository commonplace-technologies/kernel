import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Command } from './Command';

// ---------------------------------------------------------------------------
// AddVerticesCommand
// ---------------------------------------------------------------------------

/** @internal */
export interface AddVertexSpec {
    position: Vector3;
    /**
     * `true` adds the vertex as a plotted **point mark**
     * (`Vertex.isPoint`) rather than a plain construction vertex — what
     * the point tool commits. Omitted leaves the vertex unflagged, so
     * every pre-existing caller is byte-identical.
     */
    point?: boolean;
}

/**
 * Command that adds vertices to the mesh. Undo removes them.
 *
 * More efficient than a full-state SnapshotCommand when the operation only
 * adds isolated vertices (e.g. placing points before drawing edges).
 * @internal
 */
export class AddVerticesCommand implements Command {
    private mesh: HalfEdgeMesh;
    private specs: AddVertexSpec[];
    private createdIds: string[] = [];

    /**
     * @param mesh - The half-edge mesh to mutate.
     * @param specs - Array of vertex positions to add.
     */
    constructor(mesh: HalfEdgeMesh, specs: AddVertexSpec[]) {
        this.mesh = mesh;
        this.specs = specs;
    }

    /**
     * The mesh this command adds to, so the W13 postcondition gate and the
     * read-only Context guard see the step (Point).
     */
    get validationTarget(): HalfEdgeMesh {
        return this.mesh;
    }

    execute(): void {
        // On redo, if we already have IDs, the old vertices are gone so we
        // create fresh ones. The IDs will differ on redo but that is acceptable
        // for this granular command (commands downstream should not cache IDs
        // across undo boundaries).
        this.createdIds = [];
        for (const spec of this.specs) {
            const v = this.mesh.addVertex(spec.position.clone(), { point: spec.point });
            this.createdIds.push(v.id);
        }
    }

    undo(): void {
        if (this.createdIds.length === 0) return;
        this.mesh.deleteEntities(new Set(this.createdIds));
        this.createdIds = [];
    }

    /** Returns the IDs of the vertices created by the most recent execute(). */
    getCreatedIds(): readonly string[] {
        return this.createdIds;
    }
}
