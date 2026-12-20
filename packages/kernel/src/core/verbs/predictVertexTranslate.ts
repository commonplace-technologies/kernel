/**
 * The mesh a plain Move, Rotate, Scale or Mirror makes, built on a copy:
 * what the ADR-043 gate's policies that judge a face after the edit read
 * (`RuledPolicy`'s developability guard, `TopologyEdit.after`).
 */
import type { Matrix4, Vector3 } from '../math/linear';
import type { ArcRule } from '../commands/CurveReconciler';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { HeldCurve } from '../half-edge/CylinderHold';
import { analyzePlacementInvariants, type VertexMoveInvariantOutcome } from '../half-edge/analyzeVertexMoveInvariants';
import { displaceVertices, placeVertices } from './VertexPlacement';
import { VerbOperandError } from './VerbCore';

/**
 * The mesh a plain Move of `vertices` by `localDelta` makes, built on a
 * copy by {@link displaceVertices} (the curves the vertices wholly own go
 * with them; an arc with one end moved re-fits by `arcRule`). Ids are the
 * mesh's. For the ADR-043 gate's policies that judge a face after the
 * edit (`RuledPolicy`'s developability guard); `null` when the copy
 * cannot be made.
 * @internal
 */
export function predictVertexTranslate(
    mesh: HalfEdgeMesh,
    vertices: ReadonlySet<string>,
    localDelta: Vector3,
    arcRule?: ArcRule,
): HalfEdgeMesh | null {
    try {
        const copy = new HalfEdgeMesh();
        copy.fromJSON(mesh.toJSON());
        displaceVertices(copy, vertices, localDelta, null, { arcRule });
        return copy;
    } catch {
        return null;
    }
}

/**
 * What places vertices by a map ({@link placementInvariantOutcome}).
 * @internal
 */
export interface PlacementSpec {
    vertices: ReadonlySet<string>;
    positions: ReadonlyMap<string, Vector3>;
    matrix: Matrix4;
    /** ADR-124 Q1: a held cylinder's rim. */
    heldCurves?: readonly HeldCurve[];
    /** ADR-124 Q3: how an arc with one end moved re-fits. */
    arcRule?: ArcRule;
}

/**
 * The ADR-043 gate for a Rotate, Scale or Mirror of `mesh` (at its state
 * before the edit): `analyzePlacementInvariants` against the mesh
 * `placeVertices` makes on a copy, built only if a face asks. `null` when
 * nothing objects. `mesh` is not changed.
 * @internal
 */
export function placementInvariantOutcome(mesh: HalfEdgeMesh, spec: PlacementSpec): VertexMoveInvariantOutcome | null {
    return analyzePlacementInvariants(mesh, spec.vertices, () => {
        try {
            const copy = new HalfEdgeMesh();
            copy.fromJSON(mesh.toJSON());
            placeVertices(copy, spec.vertices, spec.positions, spec.matrix, { heldCurves: spec.heldCurves, arcRule: spec.arcRule });
            return copy;
        } catch {
            return null;
        }
    });
}

/**
 * The transform steps' opt-in to the ADR-043 developability guard.
 * @internal
 */
export interface TwistCurvedOption {
    /**
     * Let a developable curved wall (a cylinder or cone) twist into a
     * non-developable ruled surface. Omitted or false: such an edit is
     * refused (`face-kind-invariant`), as the gizmo asks before it.
     */
    twistCurved?: boolean;
}

/**
 * The refusal of a transform the ADR-043 gate objects to, the app
 * having no dialog to ask with.
 * @internal
 */
export function invariantRefusal(name: string, outcome: VertexMoveInvariantOutcome): VerbOperandError {
    return new VerbOperandError(
        `${name} refused. ${outcome.title}. The app asks before breaking a curved face; this verb does not break one `
        + '(`twistCurved` lets a curved wall twist).',
        'face-kind-invariant',
    );
}

/**
 * Throw {@link invariantRefusal} when a Rotate, Scale or Mirror of `mesh`
 * (at its state before the edit) would twist a developable curved wall.
 * @internal
 */
export function refusePlacementTwist(name: string, mesh: HalfEdgeMesh, spec: PlacementSpec): void {
    const outcome = placementInvariantOutcome(mesh, spec);
    if (outcome) throw invariantRefusal(name, outcome);
}
