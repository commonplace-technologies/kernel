// The STL package's entry: writes kernel bodies as STL, and reads an STL
// file into kernel bodies whose faces lie on surfaces fitted to its
// triangles. It uses the kernel package
// a consumer has installed (its `./step-support` entry), never a second
// copy. Each name is also in host code, which `npm run check:api` keeps
// equal to the tags.
export { readStl, serveStlReads, writeStl } from '../core/stlApi';
export type { ReadWorkerLike, ReadWorkers, ReadWorkerScope, StlFitReport, StlReadOptions, StlReadResult, StlWriteBody, StlWriteOptions, StlWriteResult } from '../core/stlApi';
