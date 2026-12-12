import { box, combine, cylinder, pushFaces } from '../../kit';

/** A 40 × 30 × 8 plate drilled by a hole of radius 5 at (20, 15); the hole's wall offset 2 into the plate. */
export default async function build() {
    const plate = await combine(await box([0, 0, 0], [40, 30, 8]), 'subtract', await cylinder([20, 15, -1], [20, 15, 9], 5));
    // The wall's front faces into the hole: pushing it 2 into the plate is a push of -2 along its front.
    return (await pushFaces(plate, [[20, 15, 4]], -2)).mesh;
}
