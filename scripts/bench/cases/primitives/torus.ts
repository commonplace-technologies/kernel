import { draw, revolve } from '@commonplace-technologies/kernel';
import { model } from '../../kit';
import { ok } from '../../refuse';

/** Tube radius 2 about a center circle of radius 10: a circle at x = 10 in the xz plane, revolved about z. */
export default async function build() {
    const { mesh, ctx } = model();
    ok('circle', await draw.circle(ctx, { center: [10, 0, 0], radius: 2, normal: [0, 1, 0] }));
    const faceId = [...mesh.faces.keys()][0];
    ok('revolve', await revolve(ctx, { profile: { kind: 'face', faceId }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 }));
    return mesh;
}
