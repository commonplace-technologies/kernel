import { draw, erase } from '@commonplace-technologies/kernel';
import { faceAt, polygon, sweepAlong, type P3 } from '../../kit';
import { ok } from '../../refuse';

const S: [number, number][] = [[0, 2], [3, 2], [3, 0], [8, 0], [8, 6], [0, 6]];

/** The rabbeted molding (s, z) swept round the closed 60 × 40 rectangle, s outward, mitered at the corners. */
export default async function build() {
    return (await sweepAlong(
        polygon(S.map(([s, z]) => [0, -20 - s, z] as P3)),
        async (m) => {
            const path = ok<{ edgeIds: string[] }>('path', await draw.line(m.ctx, { points: [[-30, -20, 0], [30, -20, 0], [30, 20, 0], [-30, 20, 0]], closed: true }));
            ok('leave the path open', await erase(m.ctx, { entityIds: [faceAt(m, [0, 0, 0])] }));
            return path;
        },
    )).mesh;
}
