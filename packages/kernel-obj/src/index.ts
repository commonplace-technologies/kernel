// The OBJ package's entry: writes kernel bodies as Wavefront OBJ. It uses
// the kernel package a consumer has installed (its `./step-support`
// entry), never a second copy. Each name is also in host code, which
// `npm run check:api` keeps equal to the tags.
export { writeObj } from './objApi';
export type { ObjWriteOptions, ObjWriteResult } from './objApi';
