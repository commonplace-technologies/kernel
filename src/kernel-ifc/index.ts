// The IFC package's entry: reads an IFC file's building elements into
// kernel bodies, and the rest of the file into a read-only source
// document. It uses the kernel package a consumer has installed (its
// `./step-support` entry), never a second copy. Each name is also in
// host code, which `npm run check:api` keeps equal to the tags.
export { readIfc, readIfcDocument, serveIfcReads } from '../core/ifcApi';
export type {
    IfcBody, IfcClassificationInfo, IfcCrsInfo, IfcCutStats, IfcDocument, IfcDocumentResult, IfcElement, IfcEntity, IfcGeoreference, IfcHeader, IfcMapConversionInfo, IfcMaterialInfo, IfcMaterialItem,
    IfcPlace, IfcPlainValue, IfcProperty, IfcPropertySetInfo, IfcQuantity, IfcQuantitySetInfo, IfcReadOptions, IfcReadResult, IfcRootInfo, IfcSelect, IfcSelectCandidate, IfcSelectPlace, IfcStats,
    IfcValue,
} from '../core/ifcApi';
// The worker types are written once, beside readStep.
export type { ReadWorkerLike, ReadWorkers, ReadWorkerScope, WorkerLike, Workers, WorkerScope } from '@commonplace-technologies/kernel/step-support';
export type { IfcDocumentParts } from '../core/io/ifc/ifcDocument';
