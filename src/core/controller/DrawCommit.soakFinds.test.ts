/**
 * Lines and circles the drawing tools' fuzzer drew into models that the
 * commit then left broken. Each case is the model as it stood before the
 * stroke and the stroke as the tool commits it (`drawLineSegment`,
 * `commitCircle`), then the commit imprint; the checks are
 * `soakFindChecks.testutil.ts`'s.
 *
 * - `line-on-flat-ruled-region`: a flat region of a sheet cut by a
 *   circle is ruled from a line to an arc. A line drawn on it was kept as
 *   a trim of that surface (bowed, though the region is flat); the next
 *   line split the face, which became planar, and the trim was left with
 *   a host that has no rails. A line on a flat ruled face is straight now.
 * - `straight-line-between-wall-points`: a line with no curved host from
 *   a point of a curved wall's seam to a corner of its top split the wall
 *   along the chord under it (validator rule 21), as a rectangle's side
 *   did. It is a line now, not a split. It was then refused as a line
 *   across the wall's opening along its surface: the wall, kept by value
 *   (`trimmed-rail`) once its outline was cut, could not be read, so the
 *   line seemed to lie on it. Read, it is a line through space between
 *   two points of the wall (a detached wire), as the same line across
 *   the uncut wall is.
 * - `circle-round-wire-joined-island`: a circle drawn round faces that
 *   lines join to other faces inside it. The plane's cell runs out along
 *   each line to the island and back, so the island's outline was labeled
 *   with the new face but was on none of its loops. It is a hole of the
 *   face now, as an island a wire joins to the outline stays.
 */
import { beforeAll, describe, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { SnapshotCommand } from '../commands/MeshCommands';
import { drawLineSegment, type LineEnd } from './LineDraw';
import { commitCircle } from './DrawCommit';
import { CIRCLE_SOAK_FINDS, LINE_SOAK_FINDS, type LineStroke } from './DrawCommit.soakFinds.testutil';
import { commitAndCheck, loadSoakFindChecks } from './soakFindChecks.testutil';

/** Cases whose last stroke is refused, typed, rather than drawn. */
const REFUSED = new Set<string>([]);

const end = (e: LineStroke['start']): LineEnd => ({ ...e, position: new Vector3(e.position[0], e.position[1], e.position[2]) });

beforeAll(loadSoakFindChecks, 60_000);

describe('Line and Circle commits found by the drawing tools fuzzer', () => {
    for (const [name, c] of Object.entries(LINE_SOAK_FINDS)) {
        it(name, () => {
            const mesh = new HalfEdgeMesh();
            mesh.fromJSON(c.mesh);
            commitAndCheck(mesh, c.lines.map((l) => () => new SnapshotCommand(mesh, () => {
                drawLineSegment(mesh, end(l.start), end(l.end), { surfaceHostId: l.host });
            }, 'Line')), REFUSED.has(name));
        }, 60_000);
    }
    for (const [name, c] of Object.entries(CIRCLE_SOAK_FINDS)) {
        it(name, () => {
            const mesh = new HalfEdgeMesh();
            mesh.fromJSON(c.mesh);
            const v = (a: number[]) => new Vector3(a[0], a[1], a[2]);
            commitAndCheck(mesh, [() => new SnapshotCommand(mesh, () => {
                commitCircle(mesh, c.host ? mesh.faces.get(c.host) ?? null : null, v(c.center), c.radius, v(c.normal));
            }, 'Create circle')]);
        }, 60_000);
    }
});
