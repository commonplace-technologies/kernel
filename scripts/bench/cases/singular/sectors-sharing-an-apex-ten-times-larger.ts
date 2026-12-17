import {  } from '@commonplace-technologies/kernel';
import { Matrix4 } from '@commonplace-technologies/kernel/math';
import { ball, combine, cone, moved } from '../../kit';

const R = 100;

/** The 45° sector of the ball of radius R about +z. */
async function sector() {
    const h = R * 1.5;
    return combine(await ball([0, 0, 0], R), 'intersect', await cone(h, h, 0, 0));
}

/** Two 45° sectors of the ball of radius 100, apex at the origin, about +z and turned 60° about y: their common solid. */
export default async function build() {
    const turned = await moved(await sector(), new Matrix4().makeRotationY(Math.PI / 3));
    return (await combine(await sector(), 'intersect', turned)).mesh;
}
