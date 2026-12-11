/**
 * Rectangles the drawing tools' fuzzer drew into models that the commit
 * then left broken. Each case is the model as it stood before the
 * rectangle's commit and the rectangle's four corners, drawn here the way
 * the Rectangle tool commits them (`rectangleCommand`, then the commit
 * imprint). The result must pass the validator with planar flatness and
 * radial rings checked, keep every face loop's `prev` links the inverse of
 * its `next` links, walk every radial ring back to its start, and undo and
 * redo byte for byte.
 *
 * - `tilted-loop-at-wire-end`: a loop whose first corner is the end of a
 *   wire lying in a face, its other corners off the face's plane, was
 *   punched into that face as a hole (a loop through one vertex twice).
 * - `corner-on-two-shells`: a corner where two shells hold a vertex each
 *   was reached on one shell's vertex and left from the other's, so the
 *   rectangle bridged the shells and their coincident faces became one
 *   shell's (validator rule 36).
 * - `sheet-join-prev-links`: a sheet joined onto an edge left a face
 *   loop's `prev` pointing at a deleted half-edge; a rollback from the
 *   change journal then could not restore it.
 * - `erase-offset-radial-ring`: the imprint joined a face lying on another
 *   onto an edge whose half already had a second use; that use stayed out
 *   of the new ring with its old successor, and the next walk round the
 *   edge never returned.
 * - `chord-under-curved-wall`: a straight side between two points of a
 *   curved wall's boundary split the wall along a chord that runs under
 *   it, leaving a piece whose boundary is off its surface (rule 21). The
 *   side is a line now, not a split. The rectangle it closes across the
 *   wall's opening was refused, typed, until a straight wire at a cut
 *   (`trimmed-rail`) wall's corner was read against the wall's surface
 *   (fuzz hunt bucket 9b341efffb): now it is drawn, and valid.
 * - `rectangle-over-divided-opening`: a side drawn across a box's open
 *   foot divided the opening into two holes of the face around it; the
 *   rectangle then closed over one of them, and the hole it covers stayed
 *   a hole of the face outside (the hole was tested at a corner it shares
 *   with the new face's outline, and an outline sharing any side with a
 *   hole was never tested at all).
 * - `sheet-through-solid-crossing`: a rectangle standing on a line across
 *   a solid's foot rises through the solid and out through two of its
 *   faces. Where it crosses them the line is kept as two copies (an edge
 *   of each face's pieces, or a slit in a face it stops inside), and
 *   validator rule 30's walk round the faces' sides read each copy alone,
 *   so the sheet seemed to join the solid's inside to its outside (a
 *   negative count of loops).
 * - `loop-beside-fin-on-shared-edge`: a side closed a loop in a face's
 *   plane on the free side of that face's edge, an edge a fin standing on
 *   it also uses. The new face took the free half without joining the
 *   edge's radial ring, so the next side's walk round the edge never
 *   returned to its start. The ring now takes the half. The rectangle
 *   was then refused, typed (its last side's cell would take a dart of
 *   the fin's, arrangement-E6); since the face-cluster sync declines a
 *   cluster that edge sits inside (fuzz hunt 457936880c), it is drawn.
 */
import { beforeAll, describe, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { rectangleCommand, type RectangleCorners } from './RectangleDraw';
import { RECTANGLE_SOAK_FINDS } from './RectangleDraw.soakFinds.testutil';
import { commitAndCheck, loadSoakFindChecks } from './soakFindChecks.testutil';

const CASES = RECTANGLE_SOAK_FINDS;
/** Cases whose rectangle is refused, typed, rather than drawn (none now). */
const REFUSED = new Set<string>([]);

beforeAll(loadSoakFindChecks, 60_000);

describe('Rectangle commits found by the drawing tools fuzzer', () => {
    for (const [name, c] of Object.entries(CASES)) {
        it(name, () => {
            const mesh = new HalfEdgeMesh();
            mesh.fromJSON(c.mesh);
            const rect = c.rect.map(([x, y, z]) => new Vector3(x, y, z)) as unknown as RectangleCorners;
            commitAndCheck(mesh, [() => rectangleCommand(mesh, rect, { authoringCamera: 'world', operationId: 'soak' })], REFUSED.has(name));
        }, 60_000);
    }
});
