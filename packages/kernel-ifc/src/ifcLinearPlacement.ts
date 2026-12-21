/**
 * Linear placements (`IfcLinearPlacement`, IFC 4.3): an element placed at
 * a distance along an alignment's curve, offset across it, up from it and
 * along it, its axes turned with the curve's frame there.
 *
 * The curves are the IFC 4.3 alignment curves (`ifcAlignmentCurve.ts`,
 * evaluated by kernel-civil): a composite curve of `IfcCurveSegment`s, a
 * gradient curve over one, and a segmented reference curve (a cant) over
 * that, every parent kind and segments measured by length or by parameter
 * value. A placement is a point and a frame evaluated on the curve, not a
 * curve built.
 *
 * Refused by name: a distance along given as a nonzero parameter value,
 * and the pre-release (IFC 4.3 RC) form of the entity.
 */
import type { StepEntity, StepValue } from '@commonplace-technologies/kernel/step-support';
import { RESOLUTION_REL, say, sentences } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { IfcAlignmentCurves } from './ifcAlignmentCurve';
import { IfcUnsupported, mul, num, type IfcModel, type Mat4, type V3 } from './ifcModel';

/**
 * Reads linear placements for one file: each curve read once.
 * @internal
 */
export class IfcLinearPlacements {
    private readonly g: IfcModel;
    private readonly curves: IfcAlignmentCurves;
    constructor(g: IfcModel, curves = new IfcAlignmentCurves(g)) {
        this.g = g;
        this.curves = curves;
    }

    /**
     * An `IfcLinearPlacement(PlacementRelTo, RelativePlacement,
     * CartesianPosition)` as a matrix in the world, `placement` reading the
     * placement it is relative to.
     */
    placement(e: StepEntity, placement: (v: StepValue | undefined) => Mat4): Mat4 {
        const g = this.g;
        if (e.args.length !== 3) throw new IfcUnsupported(e.type, sentences(say('ifc-why.pre-release-form-linear-placement')));
        const rel = g.entity(e.args[1], e.type);
        if (rel.type !== 'IFCAXIS2PLACEMENTLINEAR') throw new IfcUnsupported(rel.type, sentences(say('ifc-why.expected-linear-axis-placement')));
        // IfcAxis2PlacementLinear(Location: IfcPointByDistanceExpression, Axis, RefDirection)
        const loc = g.entity(rel.args[0], rel.type);
        if (loc.type !== 'IFCPOINTBYDISTANCEEXPRESSION') throw new IfcUnsupported(loc.type, sentences(say('ifc-why.expected-point-distance')));
        // (DistanceAlong, OffsetLateral, OffsetVertical, OffsetLongitudinal, BasisCurve)
        const along = loc.args[0];
        if (along?.k === 'typed' && along.type === 'IFCPARAMETERVALUE' && num(along) !== 0) throw new IfcUnsupported(loc.type, sentences(say('ifc-why.distance-along-given-parameter-value')));
        const u = (num(along) ?? NaN) * g.scale;
        if (!Number.isFinite(u)) throw new IfcUnsupported(loc.type, sentences(say('ifc-why.distance-along-not-number')));
        const off = (k: number) => (num(loc.args[k]) ?? 0) * g.scale;
        const curve = this.curves.curve(g.entity(loc.args[4], loc.type));
        // Past an end by no more than the file's precision is at that end: files round the distance and the curve's end apart.
        const slack = Math.max(RESOLUTION_REL * Math.max(1, Math.abs(curve.end)), g.eps);
        if (u < curve.start - slack || u > curve.end + slack) throw new IfcUnsupported(loc.type, sentences(say('ifc-why.distance-along-past-end-curve')));
        // The curve's frame: x along the tangent, y to the left, z up (both turned by any cant).
        const { p, t, left, up } = curve.frame(Math.min(Math.max(u, curve.start), curve.end));
        const y = left;
        const o: V3 = [0, 1, 2].map((i) => p[i] + left[i] * off(1) + up[i] * off(2) + t[i] * off(3)) as V3;
        const curveFrame: Mat4 = [...t, 0, ...y, 0, ...up, 0, ...o, 1];
        // Axis and RefDirection are in the curve's frame.
        const turned = g.maybe(rel.args[1]) || g.maybe(rel.args[2]) ? axes(g.maybe(rel.args[1]) ? g.direction(rel.args[1]) : [0, 0, 1], g.maybe(rel.args[2]) ? g.direction(rel.args[2]) : [1, 0, 0], rel.type) : null;
        const local = turned ? mul(curveFrame, turned) : curveFrame;
        return mul(placement(e.args[0]), local);
    }
}

/** The rotation whose z is `axis` and whose x is `ref` made square to it. */
function axes(axis: V3, ref: V3, what: string): Mat4 {
    const zl = hypot3(axis[0], axis[1], axis[2]);
    if (!(zl > RESOLUTION_REL)) throw new IfcUnsupported(what, sentences(say('ifc-why.axis-no-length')));
    const z: V3 = [axis[0] / zl, axis[1] / zl, axis[2] / zl];
    const d = ref[0] * z[0] + ref[1] * z[1] + ref[2] * z[2];
    const xr: V3 = [ref[0] - d * z[0], ref[1] - d * z[1], ref[2] - d * z[2]];
    const xl = hypot3(xr[0], xr[1], xr[2]);
    if (!(xl > RESOLUTION_REL)) throw new IfcUnsupported(what, sentences(say('ifc-why.axis-reference-direction-parallel')));
    const x: V3 = [xr[0] / xl, xr[1] / xl, xr[2] / xl];
    const y: V3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    return [...x, 0, ...y, 0, ...z, 0, 0, 0, 0, 1];
}
