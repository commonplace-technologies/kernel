import {  } from '@commonplace-technologies/kernel';
import { Matrix4 } from '@commonplace-technologies/kernel/math';
import { ball, moved } from '../../kit';

/** The unit ball stretched to semi-axes 6, 4 and 3 along x, y and z. */
export default async function build() {
    return (await moved(await ball([0, 0, 0], 1), new Matrix4().makeScale(6, 4, 3))).mesh;
}
