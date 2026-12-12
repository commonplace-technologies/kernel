import { ball, combine } from '../../kit';

/** The common part of four balls of radius 10 on the vertices of a regular tetrahedron of side 10. */
export default async function build() {
    const s3 = Math.sqrt(3);
    const solid = await ball([0, 0, 0], 10);
    await combine(solid, 'intersect', await ball([10, 0, 0], 10));
    await combine(solid, 'intersect', await ball([5, 5 * s3, 0], 10));
    return (await combine(solid, 'intersect', await ball([5, (5 * s3) / 3, 10 * Math.sqrt(2 / 3)], 10))).mesh;
}
