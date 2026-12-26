/**
 * A freeform part's volume can take a minute to measure (ABC 00069097,
 * 45 s), so a Boolean the exact engine alone is asked for measures an
 * operand's volume only for an answer it returns. An operand turned inside
 * out is refused as before.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { FACE_MOMENT_CACHE_STATS } from '../half-edge/FaceMomentCache';
import { reverseFaceWindingByComponent } from '../half-edge/FaceWinding';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { containedOperandAnswer } from './ContainedOperand';
import { plainlyFacesOut } from './InsideOutOperand';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion } from './MeshBoolean';
import { thinOverlapTouch } from './ThinOverlapTouch';

beforeAll(async () => { await loadExactBooleanEngine(); }, 60_000);

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

/** A bar with one curved side (a cubic Bézier), its section `size` times 4 by 3.5, centered near `x`. */
function bar(x: number, size: number, height: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const at = (u: number, v: number) => new Vector3(x + size * u, size * v, 0);
    const a = m.addVertex(at(-2, -1));
    const { vertex: b } = m.makeEdgeVertex(a, at(2, -1));
    const { vertex: c } = m.makeEdgeVertex(b, at(2, 1));
    const d = m.addVertex(at(-2, 1));
    m.makeBezierEdge(c, d, { type: 'bezier-cubic', controls: [at(2, 1), at(1, 3), at(-1, 3), at(-2, 1)] });
    m.makeFaceEdge(d, a);
    const face = [...m.faces.values()][0];
    const base = face.outerLoop!.twin!;
    m.extrudeFace(face, height);
    closeBottomFromNullFaceLoop(m, base);
    return m;
}

/** A cylinder whose rims are whole circles. */
function wholeCircles(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const { face } = m.makeCircleEdge(new Vector3(0, 0, 0), 2, new Vector3(0, 0, 1));
    const base = face.outerLoop!.twin!;
    m.extrudeFace(face, 4);
    closeBottomFromNullFaceLoop(m, base);
    return m;
}

function insideOut(m: HalfEdgeMesh): HalfEdgeMesh {
    reverseFaceWindingByComponent([...m.faces.values()]);
    return m;
}

const measured = () => FACE_MOMENT_CACHE_STATS.hits + FACE_MOMENT_CACHE_STATS.misses + FACE_MOMENT_CACHE_STATS.uncacheable;

describe('plainlyFacesOut', () => {
    it('reads the side a closed solid faces without measuring a surface', () => {
        const tube = meshDifference(bar(0, 1, 3), bar(0, 0.5, 3), { exactFirst: true });
        if (!tube.ok) throw new Error(tube.reason);
        for (const make of [() => box([0, 0, 0], [4, 3, 2]), () => bar(100, 1, 5), () => tube.mesh.clone()]) {
            const [out, turned] = [make(), insideOut(make())];
            const before = measured();
            expect(plainlyFacesOut(out)).toBe(true);
            expect(plainlyFacesOut(turned)).toBe(false);
            expect(measured()).toBe(before);
            expect(computeSignedVolume(out)).toBeGreaterThan(0);
            expect(computeSignedVolume(turned)).toBeLessThan(0);
        }
    });

    it('says nothing of two shells, an open one, or one with a whole circle', () => {
        const two = box([0, 0, 0], [1, 1, 1]);
        addCuboidShell(two, { min: new Vector3(3, 0, 0), max: new Vector3(4, 1, 1) });
        expect(plainlyFacesOut(two)).toBe(false);
        const open = new HalfEdgeMesh();
        open.makeCircleEdge(new Vector3(0, 0, 0), 2, new Vector3(0, 0, 1));
        expect(plainlyFacesOut(open)).toBe(false);
        expect(plainlyFacesOut(wholeCircles())).toBe(false);
    });
});

describe('a Boolean asked of the exact engine alone', () => {
    it('refuses an inside-out operand, either one, every operation', () => {
        for (const op of [meshUnion, meshDifference, meshIntersection]) for (const rod of [() => bar(0, 1, 4), wholeCircles]) {
            for (const [a, b] of [[insideOut(rod()), box([0, -1, 1], [5, 1, 2])], [rod(), insideOut(box([0, -1, 1], [5, 1, 2]))]]) {
                const r = op(a, b, { exactFirst: true, exactOnly: true });
                expect(r.ok ? 'ok' : r.reason).toBe('inverted-operand');
            }
            expect(op(rod(), box([0, -1, 1], [5, 1, 2]), { exactFirst: true, exactOnly: true }).ok).toBe(true);
        }
    });
});

describe('what a refusal asks next', () => {
    it('settles two solids that plainly cross on their corners, and measures no volume', () => {
        const a = bar(0, 1, 4), b = box([0, -1, 1], [5, 1, 2]);
        const before = measured();
        expect(thinOverlapTouch(a, b, 'union', () => { throw new Error('asked for the overlap'); })).toBeNull();
        expect(containedOperandAnswer(a, b, 'union')).toBeNull();
        expect(measured()).toBe(before);
    });
});
