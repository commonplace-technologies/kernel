import { Refused } from '../../refuse';

/**
 * A 40 square at z = 0 to the octagon (the 28 square with its corners cut)
 * at z = 30, each corner of the square joined to a whole cut side of the
 * octagon by a flat triangle.
 *
 * The kernel's loft pairs profiles of unequal corner counts by resampling
 * them, which joins each square corner to an octagon corner: a different
 * solid (32,160 against 33,760). It has no way to pair a corner with a whole
 * side, and guide rails need the same corner count on every profile.
 */
export default async function build(): Promise<never> {
    throw new Refused('loft cannot pair a corner of one profile with a whole side of the other; unequal corner counts are resampled corner to corner');
}
