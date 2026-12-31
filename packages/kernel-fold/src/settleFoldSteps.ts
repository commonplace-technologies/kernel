/**
 * A FOLD file's fold steps settled onto the sheet the import built. A
 * folded state read off a file's coordinates (`foldStates.ts`) is only as
 * rigid as the file: one written by a simulation whose faces stretch a
 * little (Origami Simulator), or rounded to a few decimals, gives angles
 * whose loops of panels miss closing by more than a stored step may, and
 * the kernel would drop the whole sequence when it is read
 * (`FOLD_STEPS_LOST`). Each such step is posed and brought to the nearest
 * state the sheet can take by Newton's method on the closure residual
 * (`RigidFoldSolver.close`); a step that does not close within
 * {@link FOLD_FILE_SETTLE_DEGREES} of the file's angles is left out, so
 * the steps that do still fold the sheet.
 * @module
 */
import type { HalfEdge, HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { kernelQuery } from '@commonplace-technologies/kernel/step-support';
import { readFoldSheet } from '@commonplace-technologies/kernel/step-support';
import { RigidFoldSolver } from '@commonplace-technologies/kernel/step-support';
import { FOLD_FILE_SETTLE_DEGREES, FOLD_STEP_ANGLE } from '@commonplace-technologies/kernel/step-support';
import { maxOf } from '@commonplace-technologies/kernel/step-support';

/**
 * What settling did: the steps it moved and by how much at most (degrees),
 * and the indices of the steps it left out.
 * @internal
 */
export interface SettledSteps {
    moved: number;
    worst: number;
    dropped: number[];
}

/**
 * Settle the fold steps stored on `mesh`'s creases (see the module). The
 * mesh is changed in place: each crease's `foldSteps` list.
 * @internal
 */
export function settleFoldSteps(mesh: HalfEdgeMesh): SettledSteps {
    const out: SettledSteps = { moved: 0, worst: 0, dropped: [] };
    const q = kernelQuery(mesh);
    const read = readFoldSheet(q, q.faceIds());
    if (!read.ok) return out;
    const { sheet } = read;
    const halves = sheet.creases.map((c) => (c.virtual ? undefined : mesh.halfEdges.get(c.edgeId)));
    const records = halves.map((h) => h?.foldSteps);
    const n = Math.max(0, maxOf(records.map((r) => r?.length ?? 0)));
    if (n === 0 || records.some((r) => r !== undefined && r.length !== n)) return out;
    const lists = records.map((r) => (r ? [...r] : new Array<number>(n).fill(0)));
    const keep: number[] = [];
    for (let k = 0; k < n; k++) {
        const angles = Float64Array.from(lists, (l) => (l[k] * Math.PI) / 180);
        const solver = new RigidFoldSolver(sheet, { ground: 0 });
        if (solver.pose(angles) <= FOLD_STEP_ANGLE) { keep.push(k); continue; }
        if (!solver.close()) { out.dropped.push(k); continue; }
        let worst = 0;
        const settled = lists.map((_, c) => (solver.angle(c) * 180) / Math.PI);
        settled.forEach((d, c) => { worst = Math.max(worst, Math.abs(d - lists[c][k])); });
        if (worst > FOLD_FILE_SETTLE_DEGREES) { out.dropped.push(k); continue; }
        settled.forEach((d, c) => { lists[c][k] = d; });
        out.moved++;
        out.worst = Math.max(out.worst, worst);
        keep.push(k);
    }
    halves.forEach((h: HalfEdge | undefined, c) => {
        if (!h) return;
        const list = keep.map((k) => lists[c][k]);
        h.foldSteps = list;
        if (h.twin) h.twin.foldSteps = [...list];
    });
    return out;
}
