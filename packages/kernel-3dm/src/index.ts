// The 3DM package's entry: reads a Rhino .3dm file into kernel bodies and
// writes kernel bodies as a .3dm file, through McNeel's rhino3dm (openNURBS
// compiled to WebAssembly, loaded on first use). It uses the kernel package
// a consumer has installed (its `./step-support` entry), never a second
// copy. Each name is also in host code, which `npm run check:api` keeps
// equal to the tags.
export { read3dm, serve3dmReads, write3dm } from './threeDmApi';
export type { WorkerLike, Workers, WorkerScope } from '@commonplace-technologies/kernel/step-support';
export type { Read3dmOptions, Read3dmResult, Read3dmStats, Write3dmOptions, Write3dmResult } from './threeDmApi';
export type { PlacedModel } from '@commonplace-technologies/kernel/step-support';
