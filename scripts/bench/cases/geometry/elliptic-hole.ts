import { draw, offset } from '@commonplace-technologies/kernel';
import { box, combine, model } from '../../kit';
import { ok } from '../../refuse';

/** A block 24 × 16 × 8 bored through along z by the elliptic cylinder x²/36 + y²/9 < 1, run past both faces. */
export default async function build() {
    const cutter = model();
    ok('ellipse', await draw.ellipse(cutter.ctx, { center: [0, 0, -1], axis: [6, 0, 0], secondRadius: 3, normal: [0, 0, 1] }));
    const faceId = [...cutter.mesh.faces.keys()][0];
    ok('push', await offset(cutter.ctx, { mode: 'push', faceIds: [faceId], distance: 10 }));
    if (![...cutter.mesh.vertices.values()].some((v) => v.position.z > 8.5)) {
        ok('push', await offset(cutter.ctx, { mode: 'push', faceIds: [[...cutter.mesh.faces.keys()][0]], distance: -20 }));
    }
    return (await combine(await box([-12, -8, 0], [12, 8, 8]), 'subtract', cutter)).mesh;
}
