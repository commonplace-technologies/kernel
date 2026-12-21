import {  } from '@commonplace-technologies/kernel';
import { Matrix4 } from '@commonplace-technologies/kernel/math';
import { ball, combine, halfSpace, moved } from '../../kit';

/** The ellipsoid with semi-axes 6, 4 and 3, everything below z = 0 cut away. */
export default async function build() {
    const e = await moved(await ball([0, 0, 0], 1), new Matrix4().makeScale(6, 4, 3));
    return (await combine(e, 'subtract', await halfSpace([0, 0, -1], 0))).mesh;
}
