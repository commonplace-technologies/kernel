/**
 * What kind of surface a face is, and what kind of curve an edge is, for
 * the Surface Type overlay and the Edge Type coloring. The indices are
 * the rows of a host's geometry-class table, in order. Off first
 * paint: `KernelTessellation` loads it when either display comes on.
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { classifyRuling } from './RulingClassifier';

/**
 * The surface class of `face`: 0 planar, 1 ruled that unrolls (cylinder,
 * cone), 2 ruled and twisted, 3 a developable patch, 4 a doubly curved
 * patch, 5 trimmed or on a host surface.
 * @internal
 */
export function surfaceClassIndex(mesh: HalfEdgeMesh, face: Face): number {
    switch (face.surface.kind) {
        case 'planar':
            return 0;
        case 'ruled':
        case 'ruled-chain': {
            if (isEffectivelyPlanar(mesh, face)) return 0;
            if (face.surface.kind === 'ruled') {
                const ruling = classifyRuling(face);
                if (ruling === 'parallel' || ruling === 'converging') return 1;
            }
            return 2;
        }
        case 'developable-bezier':
        case 'tangent-developable':
            return 3;
        case 'rational-bezier-bicubic-patch':
        case 'nurbs-surface-bicubic':
            return 4;
        default:
            // host-patch, trimmed-rail, trimmed-patch
            return 5;
    }
}

/**
 * The curve class of an edge: 0 line, 1 arc, 2 ellipse, 3 Bézier, 4
 * rational Bézier, 5 a trim on a surface, 6 a surface intersection.
 * @internal
 */
export function edgeClassIndex(curve: EdgeCurve): number {
    switch (curve.type) {
        case 'line': return 0;
        case 'arc': return 1;
        case 'ellipse': return 2;
        case 'bezier-cubic':
        case 'bezier-general': return 3;
        case 'rational-bezier-cubic':
        case 'rational-bezier-general': return 4;
        case 'surface-trim': return 5;
        default: return 6;
    }
}

// The curvature map's samples load with the classifier (`KernelTessellation.loadGeometryClass`).
export { CURVATURE_STRIDE, faceCurvatureSamples } from './CurvatureField';
export { combCurve, curvatureCombs, faceIsocurves } from './AnalysisLines';
