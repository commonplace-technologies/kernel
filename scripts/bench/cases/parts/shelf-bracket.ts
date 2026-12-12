import { draw, offset } from '@commonplace-technologies/kernel';
import { model } from '../../kit';
import { ok } from '../../refuse';

/** The L outline in the xz plane (post 20 × 120, arm out to x = 100, inside corner rounded to 8), from y = -5 to 5. */
export default async function build() {
    for (const distance of [10, -10]) {
        const m = model();
        const r = 4 * Math.SQRT2;
        ok('outline', await draw.line(m.ctx, { points: [[28, -5, 100], [100, -5, 100], [100, -5, 120], [0, -5, 120], [0, -5, 0], [20, -5, 0], [20, -5, 92]] }));
        ok('round', await draw.arc(m.ctx, { start: [20, -5, 92], through: [28 - r, -5, 92 + r], end: [28, -5, 100] }));
        const faceId = [...m.mesh.faces.keys()][0];
        ok('push', await offset(m.ctx, { mode: 'push', faceIds: [faceId], distance }));
        if ([...m.mesh.vertices.values()].every((v) => v.position.y > -5 - 1e-9)) return m.mesh;
    }
    throw new Error('neither push went toward +y');
}
