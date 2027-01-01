// The verb fuzzer's measure check (VerbFuzzer.ts `measureDisagrees`): how
// far a solid's kernel volume may stray from its triangles', and whether a
// gap closes as the chords get finer.

/**
 * How far the kernel's volume of a solid may stray from its triangles'
 * (`measureDisagrees`): the soup is chorded at a hundredth of the render
 * sag (`FINE_SOUP`), well under this, so a larger gap is a wrong measure or a surface that is
 * not the face its edges bound.
 * @internal
 */
export const MEASURE_REL = 2e-3;

/**
 * What the soup at a tenth of the sag (`finer`) says of the gap between
 * the kernel's volume and the soup's at the coarser sag (`coarse`). The
 * gap must at least halve (a chord's error falls with its sag, about
 * tenfold here) or it is not the chords': a surface that is not the face
 * its edges bound converges to its own volume, not the kernel's
 * (`'diverges'`). Having halved, `'agrees'` when it is within
 * {@link MEASURE_REL} (or `floor`), else `'closing'`.
 * @internal
 */
export function chordGap(kernel: number, coarse: number, finer: number, floor = 0): 'agrees' | 'closing' | 'diverges' {
    const left = Math.abs(kernel - finer);
    if (left > Math.abs(kernel - coarse) / 2) return 'diverges';
    return left <= Math.max(floor, MEASURE_REL * Math.max(Math.abs(kernel), Math.abs(finer))) ? 'agrees' : 'closing';
}
