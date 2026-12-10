// The FOLD package's entry: reads a FOLD file (`.fold`) into a kernel
// sheet and writes a kernel sheet as one. It uses the kernel package a
// consumer has installed (its `./step-support` entry), never a second
// copy. Each name is also in host code, which `npm run check:api` keeps
// equal to the tags.
export { readFold, writeFold } from '../core/foldApi';
export type { FoldReadResult, FoldUnits, FoldWriteOptions, FoldWriteResult } from '../core/foldApi';
