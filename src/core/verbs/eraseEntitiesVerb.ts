/**
 * Erase vertices, edges and faces of a mesh as a kernel verb: the
 * host's Delete with the ids as operands and the mesh as the host
 * (`eraseKernelEntities`, the body both run). One undo step named
 * `Erase`, checked by the postcondition gate.
 *
 * What each kind of id does (docs/kernel/ERASE.md):
 *
 * - **Edge** (either half). A wire leaves, and a corner left with no edge
 *   goes with it. An edge between two coplanar flat faces merges them
 *   into one (the inverse of a split); a corner left as a straight
 *   pass-through heals. Any other edge of a face's boundary takes the
 *   face with it, its other edges left as wires.
 * - **Vertex.** A corner where two collinear edges meet heals: the two
 *   edges become one and the faces stay. Any other corner takes its
 *   edges with it, as above.
 * - **Face.** The face goes; its edges and corners stay.
 *
 * Edges are erased first, then vertices, then faces, so an id an earlier
 * step consumed is skipped. Every id must name something in the mesh
 * (`unknown-entity`, the mesh untouched).
 * @internal
 */
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import { eraseEdges, eraseVertices } from '../controller/EraseController';
import { eraseKernelEntities, type EraseCounts } from '../controller/eraseEntities';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { ERASE_CODES } from './verbCodes';
import { operand } from '../deprecatedNames';

/**
 * The operands of {@link eraseEntities}.
 * @internal
 */
export const eraseEntitiesParams = (() => {
    const entityIds = z
        .array(z.string().min(1))
        .min(1)
        .describe("Vertex, edge (either half) and face ids of the edited Context's mesh. Duplicates are allowed.");
    return z.union([z.object({ entityIds }), z.object({ ids: entityIds.describe('The earlier name of entityIds, read until 0.2.0.') })]);
})();

/**
 * The operands of the kernel's `erase`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type EraseParams =
    | {
        /** Vertex, edge (either half) and face ids of the mesh. At least one; each must name something in the mesh. */
        readonly entityIds: readonly string[];
    }
    | {
        /** The earlier name of `entityIds`, read until 0.2.0. @deprecated Use `entityIds`. */
        readonly ids: readonly string[];
    };

/**
 * What the kernel's `erase` did, counted. The ids it removed are the
 * result's `removed`; an erase makes nothing new, so `created` is empty.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type EraseValue = EraseCounts;

const OPERATORS = () => ({ eraseEdges, eraseVertices });

/** The first id of `ids` that names nothing in `mesh`, else `null`. */
function unknownId(mesh: HalfEdgeMesh, ids: readonly string[]): { id: string; more: number } | null {
    const unknown = ids.filter((id) => !mesh.faces.has(id) && !mesh.halfEdges.has(id) && !mesh.vertices.has(id));
    return unknown.length === 0 ? null : { id: unknown[0], more: unknown.length - 1 };
}

/**
 * Erase `ids` from the edited mesh as one undo step.
 * @internal
 */
export function eraseEntities(ctx: MeshVerbContext, params: EraseParams, run?: VerbRunOptions): VerbOutcome<EraseValue, typeof ERASE_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: 'Erase',
        codes: ERASE_CODES,
        mesh,
        check: () => {
            const m = activeMesh(ctx);
            const unknown = unknownId(m, operand(params, 'entityIds', 'ids'));
            if (unknown) {
                const more = unknown.more > 0 ? ` (and ${unknown.more} more)` : '';
                throw new VerbOperandError(`Erase: no vertex, edge or face has the id ${unknown.id}${more}.`, 'unknown-entity');
            }
            return m;
        },
        body: (_notify, m) => {
            let value: EraseValue | undefined;
            const committed = ctx.commandManager.execute(new SnapshotCommand(m, () => {
                value = eraseKernelEntities(m, new Set(operand(params, 'entityIds', 'ids')), OPERATORS);
            }, 'Erase'));
            return { committed, value };
        },
    }, run);
}
