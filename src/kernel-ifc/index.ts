// The IFC package's entry: reads an IFC file's building elements into
// kernel bodies. It uses the kernel package a consumer has installed
// (its `./step-support` entry), never a second copy. Each name is also in
// host code, which `npm run check:api` keeps equal to the tags.
export { readIfc } from '../core/ifcApi';
export type { IfcBody, IfcCutStats, IfcElement, IfcReadResult, IfcStats } from '../core/ifcApi';
