// The civil package's entry: IFC 4.3 alignments (horizontal, vertical and
// cant) evaluated exactly from their design parameters or their curve
// segments, with stationing and the station and offset of a point. Its
// code is kernel package members (src/core/civil), reached through the
// kernel package's `./step-support` entry, never a second copy. Each name
// is also in host code, which `npm run check:api` keeps equal to the tags.
export { Alignment, alignmentFromDesign, JOIN_TOLERANCE } from '../core/civil/alignment';
export type { AlignmentInput, Frame, Gap, ProfileGap, StationEquation } from '../core/civil/alignment';
export { horizontalCurveSegments } from '../core/civil/horizontal';
export type { CantAngles, HorizontalKind, HorizontalSegment } from '../core/civil/horizontal';
export type { ProfilePoint, VerticalKind, VerticalSegment } from '../core/civil/vertical';
export type { CantInput, CantKind, CantPoint, CantSegment } from '../core/civil/cant';
export type { Located } from '../core/civil/locate';
export { makeSegment } from '../core/civil/segment';
export type { CurveSegmentSpec, Measure, PlanePoint, Segment } from '../core/civil/segment';
export { makeParent } from '../core/civil/parent';
export type { Parent, ParentSpec, Placement2 } from '../core/civil/parent';
export { CivilRefusal } from '../core/civil/refusal';
export type { CivilRefusalCode } from '../core/civil/refusal';
