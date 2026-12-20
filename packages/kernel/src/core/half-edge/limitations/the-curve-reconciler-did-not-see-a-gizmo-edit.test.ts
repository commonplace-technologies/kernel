// Regression for docs/limitations/retired/the-curve-reconciler-did-not-see-a-gizmo-edit.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { MeshHistory } from '../../commands/MeshHistory';
import { SnapshotCommand } from '../../commands/MeshCommands';
import type { ArcCurve } from '../EdgeCurve';

// ---------------------------------------------------------------------------
// The curve reconciler did not see an edit that reloads the mesh — CLOSED 2026-10-03
// ---------------------------------------------------------------------------
// The limitations list: "The curve reconciler did not see a gizmo
// edit". Its baseline of arcs that were consistent before the command was a
// set of curve OBJECTS; every gizmo command starts with `mesh.fromJSON(...)`,
// which makes new ones, so no arc was in the baseline and none was touched.
// The baseline now holds arc values keyed by half-edge id.
describe('regression: the curve reconciler does not see an edit that reloads the mesh first (found 2026-10-02) — CLOSED 2026-10-03', () => {
    /** Drag a circle's rim vertex out by 2, as a command; `reload` restores the mesh first, as the gizmo does. */
    function dragRim(reload: boolean): ArcCurve {
        const mesh = new HalfEdgeMesh();
        const { vertex } = mesh.makeCircleEdge(new Vector3(), 5, new Vector3(0, 0, 1));
        const start = mesh.toJSON();
        new MeshHistory().execute(new SnapshotCommand(mesh, () => {
            if (reload) mesh.fromJSON(start);
            mesh.vertices.get(vertex.id)!.position.add(new Vector3(2, 0, 0));
        }));
        return [...mesh.halfEdges.values()][0].curve as ArcCurve;
    }

    it('control: an edit made on the live objects is re-fitted', () => {
        expect(dragRim(false).radius).toBeCloseTo(7, 12);
    });

    it('the same edit is re-fitted when the command reloads the mesh first', () => {
        expect(dragRim(true).radius).toBeCloseTo(7, 12);
    });
});