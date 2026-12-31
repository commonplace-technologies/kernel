// The kernel package's three.js adapter, behind its `./three` entry
// (packages/kernel/src/kernel/three.ts, `@commonplace-technologies/kernel/three`)
// (ADR-132 §4). The kernel's math value types are its own
// (packages/kernel/src/core/math/linear), and `three` is an optional peer dependency: only
// a consumer that imports this entry needs it installed.
//
// Most three.js code needs nothing from here. The kernel's `Vector2`,
// `Vector3`, `Matrix3`, `Matrix4` and `Line3` have three's methods and
// arithmetic and are interchangeable with three's types, the kernel reads
// any `{ x, y, z }` point and any `{ elements }` matrix it is given, and
// a three.js object reads the kernel's points as it reads its own. Convert
// with these functions where an object must be three's own class (a scene
// property, an `instanceof` check, `Box3.setFromObject`), and draw a
// tessellation frame with the two geometry builders.
import {
    Box3 as ThreeBox3,
    BufferGeometry,
    Float32BufferAttribute,
    Matrix4 as ThreeMatrix4,
    Quaternion as ThreeQuaternion,
    Vector3 as ThreeVector3,
} from 'three';
import type { TessellationFrame } from '../core/half-edge/KernelTessellation';
import type { Matrix4Like, Vector3Like } from '../core/math/Vec3Like';

/**
 * A three.js `Vector3` with the coordinates of a kernel point (or any
 * `{ x, y, z }`), written into `target` when given.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function toThreeVector3(p: Vector3Like, target: ThreeVector3 = new ThreeVector3()): ThreeVector3 {
    return target.set(p.x, p.y, p.z);
}

/**
 * A three.js `Matrix4` with the entries of a kernel transform (column-major
 * `elements`, as both libraries store them).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function toThreeMatrix4(m: Matrix4Like, target: ThreeMatrix4 = new ThreeMatrix4()): ThreeMatrix4 {
    return target.fromArray(Array.from(m.elements));
}

/**
 * A three.js `Quaternion` with the components of a kernel rotation.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function toThreeQuaternion(
    q: {
        /** The quaternion's x component. */
        readonly x: number;
        /** The quaternion's y component. */
        readonly y: number;
        /** The quaternion's z component. */
        readonly z: number;
        /** The quaternion's w (scalar) component. */
        readonly w: number;
    },
    target: ThreeQuaternion = new ThreeQuaternion(),
): ThreeQuaternion {
    return target.set(q.x, q.y, q.z, q.w);
}

/**
 * A three.js `Box3` with the corners of a kernel bounding box
 * (`HalfEdgeMesh.boundingBox()`, or any `{ min, max }`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function toThreeBox3(box: {
    /** The corner with the smallest coordinates. */
    readonly min: Vector3Like;
    /** The corner with the largest coordinates. */
    readonly max: Vector3Like;
}, target: ThreeBox3 = new ThreeBox3()): ThreeBox3 {
    target.min.set(box.min.x, box.min.y, box.min.z);
    target.max.set(box.max.x, box.max.y, box.max.z);
    return target;
}

/**
 * The faces of a tessellation frame (`kernelTessellation(mesh).frame(…)`)
 * as one indexed-free triangle geometry with `position` and `normal`, and
 * one draw group per face, in the frame's order: `geometry.groups[i]` is
 * `frame.faces[i]`, so a host can give faces their own materials.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function facesToBufferGeometry(frame: TessellationFrame): BufferGeometry {
    let count = 0;
    for (const f of frame.faces) count += f.positions.length;
    const positions = new Float32Array(count);
    const normals = new Float32Array(count);
    const geometry = new BufferGeometry();
    let at = 0;
    frame.faces.forEach((f, i) => {
        positions.set(f.positions, at);
        normals.set(f.normals, at);
        geometry.addGroup(at / 3, f.positions.length / 3, i);
        at += f.positions.length;
    });
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    return geometry;
}

/**
 * The edges of a tessellation frame as segment pairs for three.js
 * `LineSegments`: each polyline's points joined in order, every edge
 * after the last. Soft edges are left out unless `soft` is set.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function edgesToBufferGeometry(frame: TessellationFrame, options: {
    /** Include soft edges. Default `false`. */
    readonly soft?: boolean;
} = {}): BufferGeometry {
    const out: number[] = [];
    for (const e of frame.edges) {
        if (e.soft && !options.soft) continue;
        const p = e.points;
        for (let i = 3; i + 2 < p.length; i += 3) out.push(p[i - 3], p[i - 2], p[i - 1], p[i], p[i + 1], p[i + 2]);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(out, 3));
    return geometry;
}
