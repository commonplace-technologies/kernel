/**
 * Shared fixtures for the hand-drawn solid tests (kernel and Line tool):
 * a tetrahedron, a box and the golden-path house, drawn edge by edge in
 * three frames. Not shipped (`*.testutil.ts`).
 */
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { kernelLine } from './KernelLine.testutil';

/** @internal */
export type P3 = readonly [number, number, number];
/** @internal */
export type Edge = readonly [number, number];

/** A solid: its corners, and its faces as corner loops (any winding).
 * @internal */
export interface Solid {
    readonly name: string;
    readonly points: readonly P3[];
    readonly faces: readonly (readonly number[])[];
}

/** Every dihedral under 84°: the last face to close used to be refused.
 * @internal */
export const TET: Solid = {
    name: 'tetrahedron',
    points: [[0, 0, 0], [3, 0, 0], [1, 2.5, 0], [1.2, 0.9, 2.7]],
    faces: [[0, 1, 2], [0, 1, 3], [1, 2, 3], [0, 2, 3]],
};

/** @internal */
export const BOX: Solid = {
    name: 'box',
    points: [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0], [0, 0, 1.5], [3, 0, 1.5], [3, 2, 1.5], [0, 2, 1.5]],
    faces: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
};

/** The golden-path house: floor, two pentagon gables, two walls, two slopes.
 * @internal */
export const HOUSE: Solid = {
    name: 'house',
    points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0], [0, 0, 2], [2, 0, 2], [2, 2, 2], [0, 2, 2], [1, 0, 3], [1, 2, 3]],
    faces: [[0, 1, 2, 3], [0, 1, 5, 8, 4], [3, 2, 6, 9, 7], [0, 3, 7, 4], [1, 2, 6, 5], [4, 8, 9, 7], [5, 6, 9, 8]],
};

/** A wedge: its slope meets its floor at 22°.
 * @internal */
export const WEDGE: Solid = {
    name: 'wedge',
    points: [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0], [0, 0, 1.2], [0, 2, 1.2]],
    faces: [[0, 1, 2, 3], [0, 1, 4], [3, 2, 5], [1, 2, 5, 4], [0, 3, 5, 4]],
};

/** An L-shaped prism: a concave floor and top.
 * @internal */
export const L_PRISM: Solid = {
    name: 'L prism',
    points: [
        [0, 0, 0], [3, 0, 0], [3, 1, 0], [1, 1, 0], [1, 3, 0], [0, 3, 0],
        [0, 0, 2], [3, 0, 2], [3, 1, 2], [1, 1, 2], [1, 3, 2], [0, 3, 2],
    ],
    faces: [
        [0, 1, 2, 3, 4, 5], [6, 7, 8, 9, 10, 11],
        [0, 1, 7, 6], [1, 2, 8, 7], [2, 3, 9, 8], [3, 4, 10, 9], [4, 5, 11, 10], [5, 0, 6, 11],
    ],
};

/** An octahedron: four faces at every corner.
 * @internal */
export const OCTAHEDRON: Solid = {
    name: 'octahedron',
    points: [[1.5, 0, 0], [0, 1.5, 0], [-1.5, 0, 0], [0, -1.5, 0], [0, 0, 1.7], [0, 0, -1.7]],
    faces: [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4], [1, 0, 5], [2, 1, 5], [3, 2, 5], [0, 3, 5]],
};

/** A box with a hip roof: faces 0–3 are the roof, 4–7 the walls, 8 the floor.
 * @internal */
export const HIP_HOUSE: Solid = {
    name: 'hip-roofed box',
    points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0], [0, 0, 2], [2, 0, 2], [2, 2, 2], [0, 2, 2], [1, 1, 3]],
    faces: [[4, 5, 8], [5, 6, 8], [6, 7, 8], [7, 4, 8], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7], [0, 1, 2, 3]],
};

/**
 * Every face after the first shares an edge with a face drawn before it
 * (a solid grown a face at a time, never two faces meeting only at a
 * corner).
 * @internal
 */
export function growsByEdges(solid: Solid, perm: readonly number[]): boolean {
    const shares = (a: readonly number[], b: readonly number[]) => a.filter((x) => b.includes(x)).length >= 2;
    return perm.every((f, i) => i === 0 || perm.slice(0, i).some((g) => shares(solid.faces[f], solid.faces[g])));
}

/** A frame the solid is drawn in.
 * @internal */
export interface Frame {
    readonly name: string;
    readonly m: Matrix4;
}

/** Axis-aligned; rotated off-origin; building scale tilted off-origin.
 * @internal */
export const FRAMES: readonly Frame[] = [
    { name: 'axis-aligned', m: new Matrix4() },
    {
        name: 'rotated off-origin',
        m: new Matrix4().makeRotationAxis(new Vector3(0.3, -0.5, 0.81).normalize(), 1.1).setPosition(7.3, -4.1, 2.9),
    },
    {
        name: 'building scale tilted off-origin',
        m: new Matrix4()
            .makeRotationAxis(new Vector3(-0.6, 0.2, 0.77).normalize(), 0.7)
            .scale(new Vector3(40, 40, 40))
            .setPosition(1300, -870, 45),
    },
];

/** The validator's opt-in rules for a hand-drawn closed solid.
 * @internal */
export const CLOSED_STRICT = { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true } as const;
/** The same, for a result that need not be closed.
 * @internal */
export const OPEN_STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;

/** Every edge of `solid`, once.
 * @internal */
export function edgesOf(solid: Solid): Edge[] {
    const seen = new Set<string>();
    const out: Edge[] = [];
    for (const f of solid.faces) {
        for (let i = 0; i < f.length; i++) {
            const a = f[i];
            const b = f[(i + 1) % f.length];
            const key = a < b ? `${a}-${b}` : `${b}-${a}`;
            if (!seen.has(key)) { seen.add(key); out.push([a, b]); }
        }
    }
    return out;
}

/** The sorted corner sets of the solid's faces: the census a closed draw gives.
 * @internal */
export function fullCensus(solid: Solid): string[] {
    return solid.faces.map((f) => [...f].sort((x, y) => x - y).join(',')).sort();
}

/** Draw `order` over the solid's corners (mapped through `frame`) with the Line tool's op.
 * @internal */
export function drawSolid(solid: Solid, order: readonly Edge[], frame: Frame): { mesh: HalfEdgeMesh; census: string[] } {
    const mesh = new HalfEdgeMesh();
    const vs = solid.points.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2]).applyMatrix4(frame.m)));
    for (const [a, b] of order) kernelLine(mesh, vs[a], vs[b]);
    return { mesh, census: censusOf(mesh, solid, frame) };
}

/** The sorted corner sets of `mesh`'s faces, by the solid's corner indices.
 * @internal */
export function censusOf(mesh: HalfEdgeMesh, solid: Solid, frame: Frame): string[] {
    const world = solid.points.map((p) => new Vector3(p[0], p[1], p[2]).applyMatrix4(frame.m));
    const indexOf = (p: Vector3): number => {
        let best = -1;
        let bestD = Infinity;
        world.forEach((w, i) => {
            const d = w.distanceToSquared(p);
            if (d < bestD) { bestD = d; best = i; }
        });
        return best;
    };
    return [...mesh.faces.values()]
        .map((f) => mesh.getFaceVertices(f, 'outer').map((v) => indexOf(v.position)).sort((x, y) => x - y).join(','))
        .sort();
}

/** The face loops of `faces` in `perm` order, each drawn the way `forward[i]` says.
 * @internal */
export function faceLoopOrder(faces: readonly (readonly number[])[], perm: readonly number[], forward: readonly boolean[]): Edge[] {
    const out: Edge[] = [];
    perm.forEach((fi, k) => {
        const loop = forward[k] ? faces[fi] : [...faces[fi]].reverse();
        for (let i = 0; i < loop.length; i++) out.push([loop[i], loop[(i + 1) % loop.length]]);
    });
    return out;
}

/** Every permutation of `xs`.
 * @internal */
export function permutations<T>(xs: readonly T[]): T[][] {
    if (xs.length <= 1) return [xs.slice()];
    const out: T[][] = [];
    xs.forEach((x, i) => {
        for (const p of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) out.push([x, ...p]);
    });
    return out;
}

/** A seeded generator in [0, 1).
 * @internal */
export function seeded(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

/** A random order of the solid's edges, each drawn either way.
 * @internal */
export function randomEdgeOrder(solid: Solid, next: () => number): Edge[] {
    const order = edgesOf(solid).map(([a, b]) => (next() < 0.5 ? [b, a] : [a, b]) as Edge);
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}

/** Does `mesh` hold a face of more than four corners that are not in one plane?
 * @internal */
export function hasSkewFace(mesh: HalfEdgeMesh): boolean {
    for (const f of mesh.faces.values()) {
        const vs = mesh.getFaceVertices(f, 'outer');
        if (vs.length <= 4) continue;
        const n = mesh.computePathNormal(vs);
        const p = vs.map((v) => v.position);
        const band = planarityBand(scaleFor(p), getPlanarityRel());
        if (p.some((q) => Math.abs(q.clone().sub(p[0]).dot(n)) > band)) return true;
    }
    return false;
}
