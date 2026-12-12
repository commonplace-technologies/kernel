import { draw, offset } from '@commonplace-technologies/kernel';
import { model } from '../../kit';
import { ok } from '../../refuse';

/** The ellipse x²/25 + y²/9 ≤ 1 at z = 0, pushed up 10. */
export default async function build() {
    for (const distance of [10, -10]) {
        const m = model();
        ok('ellipse', await draw.ellipse(m.ctx, { center: [0, 0, 0], axis: [5, 0, 0], secondRadius: 3, normal: [0, 0, 1] }));
        const faceId = [...m.mesh.faces.keys()][0];
        ok('push', await offset(m.ctx, { mode: 'push', faceIds: [faceId], distance }));
        if ([...m.mesh.vertices.values()].every((v) => v.position.z > -1e-9)) return m.mesh;
    }
    throw new Error('neither push went up');
}
