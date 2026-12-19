// The STL package's entry: writes kernel bodies as STL, and reads an STL
// file into kernel bodies whose faces lie on surfaces fitted to its
// triangles, and exports that fitter for a host's own mesh patches. It uses the kernel package
// a consumer has installed (its `./step-support` entry), never a second
// copy. Each name is also in host code, which `npm run check:api` keeps
// equal to the tags.
export { readStl, serveStlReads, writeStl } from '../core/stlApi';
// The worker types are written once, beside readStep.
export type { ReadWorkerLike, ReadWorkers, ReadWorkerScope, WorkerLike, Workers, WorkerScope } from '@commonplace-technologies/kernel/step-support';
export type { StlFitReport, StlReadOptions, StlReadResult, StlWriteBody, StlWriteOptions, StlWriteResult } from '../core/stlApi';
export { fitSurface, largestSurfaceDistance } from '../core/surfaceFitApi';
export type { FittedSurface, SurfaceFit, SurfaceFitOptions, SurfaceFitPatch } from '../core/surfaceFitApi';
export { paperFit } from '../core/paperFitApi';
export { simplifyMesh } from '../core/simplifyMeshApi';
export type { SimplifyMeshOptions, SimplifyMeshResult } from '../core/simplifyMeshApi';
export type { PaperFitDistances, PaperFitLeftOffPiece, PaperFitOptions, PaperFitPiece, PaperFitPieceDistances, PaperFitResult } from '../core/paperFitApi';
