// The civil package's entry: IFC 4.3 alignments (horizontal, vertical and
// cant) evaluated exactly from their design parameters or their curve
// segments, with stationing and the station and offset of a point. Its
// code is kernel package members (packages/kernel/src/core/civil), reached through the
// kernel package's `./step-support` entry, never a second copy. Each name
// is also in host code, which `npm run check:api` keeps equal to the tags.
export { Alignment, alignmentFromDesign, JOIN_TOLERANCE } from '@commonplace-technologies/kernel/step-support';
export type { AlignmentInput, Frame, Gap, ProfileGap, StationEquation } from '@commonplace-technologies/kernel/step-support';
export { horizontalCurveSegments } from '@commonplace-technologies/kernel/step-support';
export type { CantAngles, HorizontalKind, HorizontalSegment } from '@commonplace-technologies/kernel/step-support';
export type { ProfilePoint, VerticalKind, VerticalSegment } from '@commonplace-technologies/kernel/step-support';
export type { CantInput, CantKind, CantPoint, CantSegment } from '@commonplace-technologies/kernel/step-support';
export type { Located } from '@commonplace-technologies/kernel/step-support';
export { makeSegment } from '@commonplace-technologies/kernel/step-support';
export type { CurveSegmentSpec, Measure, PlanePoint, Segment } from '@commonplace-technologies/kernel/step-support';
export { makeParent } from '@commonplace-technologies/kernel/step-support';
export type { Parent, ParentSpec, Placement2 } from '@commonplace-technologies/kernel/step-support';
export { CivilRefusal } from '@commonplace-technologies/kernel/step-support';
export type { CivilRefusalCode } from '@commonplace-technologies/kernel/step-support';
// The LandXML reader: terrain surfaces, alignments and named points.
export { readLandXml } from './landXmlApi';
export type { LandXmlAlignment, LandXmlBoundary, LandXmlFeature, LandXmlParcel, LandXmlPipe, LandXmlPipeNetwork, LandXmlPoint, LandXmlProfile, LandXmlReadOptions, LandXmlReadResult, LandXmlSection, LandXmlStructure, LandXmlSuperelevation, LandXmlSurface } from './landXmlApi';
