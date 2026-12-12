import { ball, combine } from '../../kit';

/** Two balls of radius 5 about the origin and (6, 0, 0), united. */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 5), 'unite', await ball([6, 0, 0], 5))).mesh;
}
