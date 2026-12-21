/**
 * How far an arc or ellipse reaches along itself, bounded above
 * (`|sweep|` × its radius, or semi-major axis); `Infinity` for any other
 * curve. The imprint drops a conic whose span is under the weld: a
 * face-face intersection clipped where the faces only touch comes out as
 * an arc of sweep ~1e-16, which cuts nothing and, read as a closed loop,
 * refused the cut (DeepCAD corpus at scale 1, 2026-11-11). Its own module
 * so it stays off first paint.
 * @internal
 */
import type { EdgeCurve } from './EdgeCurve';
import { ellipseMajorRadius } from '../math/EllipseMath';

/** @internal */
export function conicSpan(c: EdgeCurve): number {
    if (c.type === 'arc') return Math.abs(c.sweepAngle) * c.radius;
    if (c.type === 'ellipse') return Math.abs(c.sweepAngle) * ellipseMajorRadius(c);
    return Infinity;
}
