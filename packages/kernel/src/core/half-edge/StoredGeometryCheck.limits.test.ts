// The load check's limits, each at its edge: the value just inside loads
// and the value just outside is refused, so a limit that moved, or one
// read from the wrong place, fails here. The model is a 2 × 1 × 1 box
// saved by the kernel, with one stored curve or surface written over it,
// as a file from elsewhere would arrive.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { writtenGeometryProblem } from './StoredGeometryCheck';

type Saved = { vertices: Array<{ position: unknown }>; halfEdges: Array<Record<string, unknown>>; faces: Array<Record<string, unknown>>; carriers?: unknown; curveGrids?: unknown };

function box(): Saved {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
    return JSON.parse(JSON.stringify(mesh.toJSON())) as Saved;
}

/** What the load check says of the box with `curve` on its first half-edge, or `null`. */
function curveProblem(curve: unknown, edit?: (doc: Saved) => void): string | null {
    const doc = box();
    doc.halfEdges[0].curve = curve;
    edit?.(doc);
    return writtenGeometryProblem(doc as unknown as Record<string, unknown>);
}

const arc = (fields: Record<string, unknown>) => ({ type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: 0, sweepAngle: 1, refAxis: [1, 0, 0], ...fields });
const bezier = (second: unknown) => ({ type: 'bezier-cubic', controls: [[0, 0, 0], second, [1, 1, 0], [1, 0, 0]] });
const HOLDS = /^The curve of half-edge \S+ holds (.+) where it needs a finite number in range\.$/;
const held = (problem: string | null) => problem?.match(HOLDS)?.[1] ?? problem;
const TURN = 2 * Math.PI;

describe('the load check: how far a stored sweep and start angle may turn', () => {
    it('loads a sweep of a turn and a hundredth, either way, and refuses one past it', () => {
        expect(curveProblem(arc({ sweepAngle: TURN * 1.01 }))).toBeNull();
        expect(curveProblem(arc({ sweepAngle: -TURN * 1.01 }))).toBeNull();
        expect(curveProblem(arc({ sweepAngle: TURN * 1.02 }))).toMatch(/^The curve of half-edge \S+ turns 1\.02 times; a stored curve turns once at most\.$/);
        expect(curveProblem(arc({ sweepAngle: -TURN * 1.5 }))).toMatch(/turns 1\.5 times/);
    });

    it('holds only a sweep to that limit: another number as large loads', () => {
        expect(curveProblem(arc({ radius: 7 }))).toBeNull();
        expect(curveProblem(arc({ startAngle: 7 }))).toBeNull();
    });

    it('loads a start angle of 1,024 turns, either way, and refuses one past it', () => {
        expect(curveProblem(arc({ startAngle: TURN * 1024 }))).toBeNull();
        expect(curveProblem(arc({ startAngle: -TURN * 1024 }))).toBeNull();
        expect(held(curveProblem(arc({ startAngle: TURN * 1024.5 })))).toBe(String(TURN * 1024.5));
        expect(held(curveProblem(arc({ startAngle: -7000 })))).toBe('-7000');
    });

    it('holds only a start angle to that limit: a length as large loads', () => {
        expect(curveProblem(arc({ radius: 7000 }))).toBeNull();
        expect(curveProblem(bezier([0, 7000, 0]))).toBeNull();
    });
});

describe('the load check: how far a stored number may reach', () => {
    // The box's size is its diagonal, √6: longer than its longest side.
    const reach = 1e4 * Math.sqrt(6);

    it('loads a number at ten thousand times the model\'s diagonal and refuses one past it', () => {
        expect(curveProblem(bezier([0, 24_494, 0]))).toBeNull();
        expect(curveProblem(bezier([0, -24_494, 0]))).toBeNull();
        expect(held(curveProblem(bezier([0, 24_496, 0])))).toBe('24496');
        expect(held(curveProblem(bezier([0, -24_496, 0])))).toBe('-24496');
        expect(reach).toBeGreaterThan(24_494);
        expect(reach).toBeLessThan(24_496);
    });

    it('reads the model\'s size from every axis of its vertices', () => {
        // One vertex moved out along each axis in turn: the reach follows it.
        for (const axis of [0, 1, 2]) {
            const move = (doc: Saved) => {
                const position = doc.vertices[0].position;
                const xyz = Array.isArray(position) ? position : Object.values(position as Record<string, number>);
                xyz[axis] = 1000;
                doc.vertices[0].position = Array.isArray(position) ? xyz : { x: xyz[0], y: xyz[1], z: xyz[2] };
            };
            expect(curveProblem(bezier([0, 9_000_000, 0]), move)).toBeNull();
            expect(held(curveProblem(bezier([0, 11_000_000, 0]), move))).toBe('11000000');
        }
    });

    it('never reaches past a trillion, however large the model', () => {
        const far = (doc: Saved) => { doc.vertices[0].position = [1e11, 0, 0]; };
        expect(curveProblem(bezier([0, 1e12, 0]), far)).toBeNull();
        expect(held(curveProblem(bezier([0, 1.1e12, 0]), far))).toBe('1100000000000');
    });

    it('holds a knot to a trillion, not to the model', () => {
        expect(curveProblem({ type: 'made-up', knots: [0, 1e12] })).toBeNull();
        expect(held(curveProblem({ type: 'made-up', knots: [0, 1.1e12] }))).toBe('1100000000000');
    });

    it('loads the smallest number that is not zero, and zero, and refuses a smaller one', () => {
        expect(curveProblem(bezier([0, 0, 0]))).toBeNull();
        expect(curveProblem(bezier([0, 1e-150, 0]))).toBeNull();
        expect(curveProblem(bezier([0, -1e-150, 0]))).toBeNull();
        expect(held(curveProblem(bezier([0, 9e-151, 0])))).toBe('9e-151');
    });
});

describe('the load check: how deep a stored curve may nest', () => {
    const nestedLists = (levels: number) => { let v: unknown = [0, 0, 0]; for (let i = 0; i < levels; i++) v = [v]; return v; };
    const nestedObjects = (levels: number) => { let v: unknown = { x: 0 }; for (let i = 0; i < levels; i++) v = { inner: v }; return v; };
    const NESTED = /^The curve of half-edge \S+ nests more than 32 levels deep\.$/;

    it('loads lists down to level 31 and refuses one at level 32', () => {
        // The curve is level 0 and its `controls` list level 1, so a point 30 lists further down is at level 31.
        expect(curveProblem({ type: 'made-up', controls: nestedLists(30) })).toBeNull();
        expect(curveProblem({ type: 'made-up', controls: nestedLists(31) })).toMatch(NESTED);
    });

    it('counts objects as it counts lists', () => {
        expect(curveProblem({ type: 'made-up', inner: nestedObjects(30) })).toBeNull();
        expect(curveProblem({ type: 'made-up', inner: nestedObjects(31) })).toMatch(NESTED);
    });

    it('counts the same in a face\'s surface and in what the faces share', () => {
        const surface = box();
        surface.faces[0].surface = { kind: 'made-up', inner: nestedObjects(31) };
        expect(writtenGeometryProblem(surface as unknown as Record<string, unknown>)).toMatch(/^The surface of face \S+ nests more than 32 levels deep\.$/);
        surface.faces[0].surface = { kind: 'made-up', inner: nestedObjects(30) };
        expect(writtenGeometryProblem(surface as unknown as Record<string, unknown>)).toBeNull();
        for (const key of ['carriers', 'curveGrids'] as const) {
            const shared = box();
            shared[key] = { a: { inner: nestedObjects(30) } };
            expect(writtenGeometryProblem(shared as unknown as Record<string, unknown>)).toBe('A surface the faces share nests more than 32 levels deep.');
            shared[key] = { a: { inner: nestedObjects(29) } };
            expect(writtenGeometryProblem(shared as unknown as Record<string, unknown>)).toBeNull();
        }
    });
});

describe('the load check: what it shows of a value it cannot use', () => {
    it('shows a value of up to 40 characters whole, and cuts a longer one to 37 and three dots', () => {
        const forty = 'a'.repeat(38), fortyOne = 'a'.repeat(39);
        expect(held(curveProblem(bezier([0, forty, 0])))).toBe(`"${forty}"`);
        expect(held(curveProblem(bezier([0, fortyOne, 0])))).toBe(`"${'a'.repeat(36)}...`);
    });

    it('asks no order of a list under `knots` that holds no numbers', () => {
        expect(curveProblem({ type: 'made-up', knots: [[2], [1]] })).toBeNull();
        expect(curveProblem({ type: 'made-up', knots: [] })).toBeNull();
    });
});

describe('the load check: how far a stored arc or ellipse may reach', () => {
    // The kernel writes these: a plane nearly along a cylinder's axis cuts an ellipse millions of times the model's size across, of which an edge sweeps a sliver.
    const ellipse = (fields: Record<string, unknown>) => ({ type: 'ellipse', center: [1, 0, 0], axisU: [7.5e6, 0, 0], axisV: [0, 0.75, 0], startAngle: Math.PI / 2, sweepAngle: 6e-8, ...fields });

    it('loads a conic whose center and axes lie far out, when it starts within reach and is no longer than it', () => {
        expect(curveProblem(ellipse({}))).toBeNull();
        expect(curveProblem(arc({ center: [1 - 1e11, 0, 0], radius: 1e11, sweepAngle: 1e-11 }))).toBeNull();
    });

    it('refuses one longer than the reach, or starting past it', () => {
        expect(held(curveProblem(ellipse({ sweepAngle: 0.01 })))).toBe('7500000');
        expect(held(curveProblem(arc({ radius: 1e6 })))).toBe('1000000');
        expect(held(curveProblem(ellipse({ startAngle: 0 })))).toBe('7500001');
        expect(held(curveProblem(arc({ center: [0, 0, 0], radius: 1e11, sweepAngle: 1e-11 })))).toBe('100000000000');
    });

    it('holds its center and axes to a trillion', () => {
        expect(held(curveProblem(ellipse({ axisU: [1.1e12, 0, 0], sweepAngle: 1e-14 })))).toBe('1100000000000');
    });
});
