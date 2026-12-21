/**
 * Random solids for the STEP export checks: a box with a cylinder or a cone
 * frustum added or cut away along an axis at any angle (so its rims are
 * ellipses where it meets the box), and a placement to write it under (a
 * rotation, a translation, a uniform scale, sometimes a mirror) in meters,
 * millimeters or inches. Shared by the round trip (`stepRoundTrip.test.ts`)
 * and the independent measure (`stepIndependentMeasure.test.ts`).
 */
import * as fc from 'fast-check';
import { Matrix4, Quaternion, Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { MeshHistory, meshVerbContext } from '../../../../../packages/kernel/src/core/commands/MeshHistory';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../../../../../packages/kernel/src/core/half-edge/CuboidBuilder';
import '../../../../../packages/kernel/src/core/half-edge/CurvedSurfaceBuilders';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { revolve, revolveSweepOfDegrees } from '../../../../../packages/kernel/src/core/half-edge/RevolveCompose';
import { handFace } from '../../../../../packages/kernel/src/core/math/CurveSurfaceIntersection.testutil';
import { subtract, unite } from '../../../../../packages/kernel/src/core/verbs/combineVerb';

/** @internal */
export type Units = 'm' | 'mm' | 'in';

/** @internal */
const arbUnit = fc.tuple(fc.double({ min: -1, max: 1, noNaN: true }), fc.double({ min: -1, max: 1, noNaN: true }), fc.double({ min: -1, max: 1, noNaN: true }))
    .map(([x, y, z]) => new Vector3(x, y, z))
    .filter((v) => v.length() > 0.2)
    .map((v) => v.normalize());
/**
 * An axis: one of the box's own directions half the time (rims are circles), else any (rims are ellipses).
 * @internal
 */
const arbAxis = fc.oneof(fc.constantFrom(new Vector3(0, 0, 1), new Vector3(1, 0, 0), new Vector3(0, 1, 0)), arbUnit);

/** @internal */
export interface Case {
    tool: 'cylinder' | 'frustum';
    op: 'subtract' | 'unite';
    axis: Vector3;
    radius: number;
    offset: [number, number];
    place: { axis: Vector3; angle: number; at: [number, number, number]; scale: number; mirror: boolean };
    units: Units;
    move: { axis: Vector3; angle: number; at: [number, number, number] };
}

/** @internal */
export const arbCase: fc.Arbitrary<Case> = fc.record({
    tool: fc.constantFrom('cylinder' as const, 'frustum' as const),
    op: fc.constantFrom('subtract' as const, 'unite' as const),
    axis: arbAxis,
    radius: fc.double({ min: 0.08, max: 0.3, noNaN: true }),
    offset: fc.tuple(fc.double({ min: -0.15, max: 0.15, noNaN: true }), fc.double({ min: -0.15, max: 0.15, noNaN: true })),
    place: fc.record({
        axis: arbUnit, angle: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        at: fc.tuple(fc.double({ min: -50, max: 50, noNaN: true }), fc.double({ min: -50, max: 50, noNaN: true }), fc.double({ min: -50, max: 50, noNaN: true })),
        scale: fc.constantFrom(1, 0.001, 2.5, 40), mirror: fc.boolean(),
    }),
    units: fc.constantFrom('m' as const, 'mm' as const, 'in' as const),
    move: fc.record({
        axis: arbUnit, angle: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        at: fc.tuple(fc.double({ min: -5, max: 5, noNaN: true }), fc.double({ min: -5, max: 5, noNaN: true }), fc.double({ min: -5, max: 5, noNaN: true })),
    }),
});

/**
 * Two unit vectors square to `axis` and to each other.
 * @internal
 */
function across(axis: Vector3): [Vector3, Vector3] {
    const a = Math.abs(axis.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const u = a.sub(axis.clone().multiplyScalar(a.dot(axis))).normalize();
    return [u, axis.clone().cross(u)];
}

/**
 * A cylinder of `radius` along `axis` through `center`, `length` long, centered there.
 * @internal
 */
function cylinder(center: Vector3, axis: Vector3, radius: number, length: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(center.clone().addScaledVector(axis, -length / 2), radius, axis);
    const twin = face.outerLoop!.twin!;
    mesh.extrudeFace(face, length);
    closeBottomFromNullFaceLoop(mesh, twin);
    return mesh;
}

/**
 * A cone frustum turned about `axis` through `center`: radius `r` at one end, `r/2` at the other, `length` long.
 * @internal
 */
function frustum(center: Vector3, axis: Vector3, r: number, length: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const [u] = across(axis);
    const at = (radial: number, along: number) => center.clone().addScaledVector(u, radial).addScaledVector(axis, along);
    const h = length / 2;
    // A ring profile (its inner side a cylinder of a small radius) clear of the axis, as the revolve verb turns one.
    const inner = r / 8;
    const face = handFace(mesh, [at(inner, -h), at(r, -h), at(r / 2, h), at(inner, h)], () => ({ kind: 'planar' }));
    revolve(mesh, { kind: 'face', face }, { origin: center.clone(), direction: axis.clone() }, revolveSweepOfDegrees(360));
    return mesh;
}

/** @internal */
export function similarity(p: Case['place']): Matrix4 {
    const m = new Matrix4().compose(new Vector3(...p.at), new Quaternion().setFromAxisAngle(p.axis, p.angle), new Vector3(p.scale, p.scale, p.scale));
    return p.mirror ? m.multiply(new Matrix4().makeScale(-1, 1, 1)) : m;
}

/**
 * The case's solid, or `null` when the Boolean refuses it (a case the property then skips).
 * @internal
 */
export async function build(c: Case): Promise<HalfEdgeMesh | null> {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-0.5, -0.4, -0.3), max: new Vector3(0.5, 0.4, 0.3) });
    const [u, v] = across(c.axis);
    const center = new Vector3().addScaledVector(u, c.offset[0]).addScaledVector(v, c.offset[1]);
    // Long enough to pass through the box at any angle when cut; reaching out of it when added.
    const tool = c.tool === 'cylinder' ? cylinder(center, c.axis, c.radius, 2.4) : frustum(center, c.axis, c.radius, 2.4);
    const verb = c.op === 'subtract' ? subtract : unite;
    const r = await verb(meshVerbContext(mesh, new MeshHistory()), { other: tool });
    return r.ok ? mesh : null;
}
