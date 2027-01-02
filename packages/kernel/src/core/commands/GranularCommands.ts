import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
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
    /** The vertices the first run made, put back as they were on redo. */
    private made: Vertex[] = [];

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
        // On redo, put back the vertices the first run made, ids and all,
        // so ids a caller kept from the first run (the verb's result, a
        // saved document) name the same points after undo and redo.
        if (this.made.length > 0) {
            for (const v of this.made) {
                this.mesh.vertices.set(v.id, v);
                this.mesh.spatialIndex.insert({ id: v.id, position: v.position, type: 'vertex' });
            }
            this.createdIds = this.made.map((v) => v.id);
            return;
        }
        // Each id recorded as it is made, so an undo after a run stopped
        // part way (a work limit trips in `addVertex`) removes what it made.
        this.createdIds = [];
        for (const spec of this.specs) {
            const v = this.mesh.addVertex(spec.position.clone(), { point: spec.point });
            this.made.push(v);
            this.createdIds.push(v.id);
        }
    }

    undo(): void {
        if (this.createdIds.length === 0) return;
        this.mesh.deleteEntities(new Set(this.createdIds));
        this.createdIds = [];
        // A run stopped part way is not redone as a part.
        if (this.made.length < this.specs.length) this.made = [];
    }

    /** Returns the IDs of the vertices created by the most recent execute(). */
    getCreatedIds(): readonly string[] {
        return this.createdIds;
    }
}
