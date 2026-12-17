import { draw, revolve } from '@commonplace-technologies/kernel';
import { combine, cylinder, model, profile } from '../../kit';
import { ok } from '../../refuse';

const deg = Math.PI / 180;

/** A hub of radius 10, a stop between 120° and 135° out to 25, and the rib 5–20 × 0–4 turned from 0° to the stop at 120°: one solid. */
export default async function build() {
    const stop = model();
    ok('stop', await draw.cuboid(stop.ctx, { base: { kind: 'sector', center: [0, 0, 0], rim: [25 * Math.cos(120 * deg), 25 * Math.sin(120 * deg), 0], normal: [0, 0, 1], sweepDegrees: (15 * deg) * 180 / Math.PI }, height: 10 }));
    const rib = await profile([[5, 0, 0], [20, 0, 0], [20, 0, 4], [5, 0, 4]]);
    ok('turn the rib', await revolve(rib.ctx, { profile: { kind: 'face', faceId: rib.faceId }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 120 }));
    const hubAndStop = await combine(await cylinder([0, 0, 0], [0, 0, 10], 10), 'unite', stop);
    return (await combine(hubAndStop, 'unite', rib)).mesh;
}
