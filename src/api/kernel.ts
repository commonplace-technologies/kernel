// ADR-065 D2 — the kernel sub-barrel: the half-edge mesh and the kernel
// interface. Re-exports only @public names; check:api keeps it in step
// with the tags.
export type { IGeometryKernel } from '../core/IGeometryKernel';
export { HalfEdgeMesh } from '../core/half-edge/HalfEdgeMesh';
export type {
    ContainmentResult,
    Face,
    FaceLoopSelector,
    HalfEdge,
    Vertex,
} from '../core/half-edge/HalfEdgeMesh';
