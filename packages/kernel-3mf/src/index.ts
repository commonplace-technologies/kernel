// The 3MF package's entry: writes kernel bodies as 3MF files for 3D
// printing. It uses the kernel package a consumer has installed (its
// `./step-support` entry), never a second copy. Each name is also in host
// code, which `npm run check:api` keeps equal to the tags.
export { write3mf } from './threeMfApi';
export type { Write3mfOptions, Write3mfResult } from './threeMfApi';
