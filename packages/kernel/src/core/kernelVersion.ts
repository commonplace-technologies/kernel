/**
 * The version of the kernel package, as npm names it: write it into a saved
 * document or a problem report, so a result can be repeated with the
 * release that gave it. It is not `MODEL_FORMAT_VERSION`, which names
 * the shape of a saved file and changes only when that shape does.
 *
 * `npm run version:set` writes it with the packages' versions, and
 * `kernelVersion.test.ts` keeps the two equal.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const KERNEL_VERSION: string = '0.2.1-pre.0';
