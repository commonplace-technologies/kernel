/**
 * Carrying an edge's curve through a map (ADR-107): a line, an arc, an
 * ellipse and the Bézier kinds have an exact image; a curve that lives on
 * a host face has none. Read by the exact snaps across frames, the sweep
 * tools and Offset's rungs.
 * @internal
 */
import { Matrix3, Vector3, type Matrix4 } from './linear';
import { matrix4Determinant } from './PinnedThreeMath';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { TOLERANCES } from './KernelTolerances';

/**
 * Does the linear part of `m` keep lengths in proportion? Its scale, and
 * whether it mirrors; `null` when it scales unevenly or shears.
 * @internal
 */
export function curveMapSimilarity(m: Matrix4): { s: number; mirror: boolean } | null {
    const e = m.elements;
    const x = new Vector3(e[0], e[1], e[2]);
    const y = new Vector3(e[4], e[5], e[6]);
    const z = new Vector3(e[8], e[9], e[10]);
    const lx = x.lengthSq(), ly = y.lengthSq(), lz = z.lengthSq();
    const tol = TOLERANCES.carrySimilarityRel * Math.max(lx, ly, lz);
    if (Math.abs(lx - ly) > tol || Math.abs(lx - lz) > tol) return null;
    if (Math.abs(x.dot(y)) > tol || Math.abs(x.dot(z)) > tol || Math.abs(y.dot(z)) > tol) return null;
    return { s: Math.sqrt(lx), mirror: matrix4Determinant(m) < 0 };
}

/**
 * `curve` (an edge running `start → end`) carried through `m`, or `null`
 * when it lives on a host face (a trim, an ADR-106 curve). An arc under a
 * map that does not keep lengths in proportion is the ellipse it becomes
 * (ADR-107): `U = L·(R·ref)`, `V = L·(R·(n × ref))`, the same angles, so
 * the same parameter reads the same point.
 * @internal
 */
export function carryCurve(curve: EdgeCurve, m: Matrix4): EdgeCurve | null {
    const P = (p: Vector3) => p.clone().applyMatrix4(m);
    switch (curve.type) {
        case 'line':
            return curve;
        case 'ellipse': {
            const lin = new Matrix3().setFromMatrix4(m);
            return {
                type: 'ellipse', center: P(curve.center),
                axisU: curve.axisU.clone().applyMatrix3(lin), axisV: curve.axisV.clone().applyMatrix3(lin),
                startAngle: curve.startAngle, sweepAngle: curve.sweepAngle,
            };
        }
        case 'arc': {
            const sim = curveMapSimilarity(m);
            const lin = new Matrix3().setFromMatrix4(m);
            if (!sim) {
                const bin = new Vector3().crossVectors(curve.normal, curve.refAxis);
                return {
                    type: 'ellipse', center: P(curve.center),
                    axisU: curve.refAxis.clone().multiplyScalar(curve.radius).applyMatrix3(lin),
                    axisV: bin.multiplyScalar(curve.radius).applyMatrix3(lin),
                    startAngle: curve.startAngle, sweepAngle: curve.sweepAngle,
                };
            }
            // Under a mirror the image of (n × ref) is −(n′ × ref′): flip the
            // normal so the arc still runs from the same point the same way.
            const normal = curve.normal.clone().applyMatrix3(lin).normalize().multiplyScalar(sim.mirror ? -1 : 1);
            const refAxis = curve.refAxis.clone().applyMatrix3(lin).normalize();
            return { ...curve, center: P(curve.center), normal, refAxis, radius: curve.radius * sim.s };
        }
        case 'bezier-cubic':
            return { type: curve.type, controls: curve.controls.map(P) as [Vector3, Vector3, Vector3, Vector3] };
        case 'rational-bezier-cubic':
            return { type: curve.type, controls: curve.controls.map(P) as unknown as typeof curve.controls, weights: curve.weights };
        case 'bezier-general':
            return { type: curve.type, controls: curve.controls.map(P) };
        case 'rational-bezier-general':
            return { type: curve.type, controls: curve.controls.map(P), weights: curve.weights };
        default:
            return null;
    }
}
