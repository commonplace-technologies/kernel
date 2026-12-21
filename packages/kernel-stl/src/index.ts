// The STL package's entry: writes kernel bodies as STL, and reads an STL
// file into kernel bodies whose faces lie on surfaces fitted to its
// triangles, and exports that fitter for a host's own mesh patches. It uses the kernel package
// a consumer has installed (its `./step-support` entry), never a second
// copy. Each name is also in host code, which `npm run check:api` keeps
// equal to the tags.
export { readStl, serveStlReads, writeStl } from './stlApi';
// The worker types are written once, beside readStep.
export type { ReadWorkerLike, ReadWorkers, ReadWorkerScope, WorkerLike, Workers, WorkerScope } from '@commonplace-technologies/kernel/step-support';
export type { StlFitReport, StlReadOptions, StlReadResult, StlWriteOptions, StlWriteResult } from './stlApi';
export { fitSurface, largestSurfaceDistance } from './surfaceFitApi';
export type { FittedSurface, SurfaceFit, SurfaceFitOptions, SurfaceFitPatch } from './surfaceFitApi';
export { paperFit } from './paperFitApi';
export { simplifyMesh } from './simplifyMeshApi';
export type { SimplifyMeshOptions, SimplifyMeshResult } from './simplifyMeshApi';
export type { PaperFitDistances, PaperFitLeftOffPiece, PaperFitOptions, PaperFitPiece, PaperFitPieceDistances, PaperFitResult } from './paperFitApi';
