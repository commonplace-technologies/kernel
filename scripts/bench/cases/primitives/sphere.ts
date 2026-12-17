import { draw, revolve } from '@commonplace-technologies/kernel';
import { model } from '../../kit';
import { ok } from '../../refuse';

/** Radius 5 about the origin: a half circle from pole to pole revolved about z. */
export default async function build() {
    const { mesh, ctx } = model();
    const arc = ok('arc', await draw.arcCenterRadius(ctx, { center: [0, 0, 0], start: [0, 0, -5], sweepDegrees: 180, normal: [0, -1, 0] }));
    ok('revolve', await revolve(ctx, { profile: { kind: 'wire', edgeIds: arc.edgeIds }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 }));
    return mesh;
}
