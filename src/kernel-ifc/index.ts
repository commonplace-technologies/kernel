// The IFC package's entry: reads an IFC file's building elements into
// kernel bodies, and the rest of the file into a read-only source
// document. It uses the kernel package a consumer has installed (its
// `./step-support` entry), never a second copy. Each name is also in
// host code, which `npm run check:api` keeps equal to the tags.
export { readIfc, readIfcDocument } from '../core/ifcApi';
export type {
    IfcBody, IfcClassificationInfo, IfcCutStats, IfcDocument, IfcDocumentResult, IfcElement, IfcEntity, IfcHeader, IfcMaterialInfo, IfcMaterialItem,
    IfcPlace, IfcPlainValue, IfcProperty, IfcPropertySetInfo, IfcQuantity, IfcQuantitySetInfo, IfcReadResult, IfcRootInfo, IfcStats, IfcValue,
} from '../core/ifcApi';
