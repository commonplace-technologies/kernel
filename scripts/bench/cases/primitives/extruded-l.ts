import { offset } from '@commonplace-technologies/kernel';
import { profile } from '../../kit';
import { ok } from '../../refuse';

const L: [number, number, number][] = [[0, 0, 0], [20, 0, 0], [20, 5, 0], [5, 5, 0], [5, 15, 0], [0, 15, 0]];

/** The L outline in the xy plane, pushed 8 along +z. */
export default async function build() {
    // A drawn face's front depends on its winding: push 8 along its front, and if
    // that went down, push the other way instead.
    for (const distance of [8, -8]) {
        const m = await profile(L);
        ok('push', await offset(m.ctx, { mode: 'push', faceIds: [m.faceId], distance }));
        if ([...m.mesh.vertices.values()].every((v) => v.position.z > -1e-9)) return m.mesh;
    }
    throw new Error('neither push went up');
}
