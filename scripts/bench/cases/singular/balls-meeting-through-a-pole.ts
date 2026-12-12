import { ball, combine } from '../../kit';

/** Balls of radius 5 about the origin and (4.8, 0, 3.6), poles on the verticals, united. */
export default async function build() {
    return (await combine(await ball([0, 0, 0], 5), 'unite', await ball([4.8, 0, 3.6], 5))).mesh;
}
