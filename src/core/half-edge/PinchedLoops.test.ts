/**
 * Validator rule 32 (`PinchedLoops.ts`): a straight-edged flat face whose
 * loop passes through a vertex twice.
 *
 * Default-on since the audit of 2026-10-18. Every hit the suites, the
 * integration suite and the ADR-018 / ADR-080 / ADR-083 corpora produced
 * was one of three things: a hole touching the face's outline at a vertex
 * (a Boolean's coplanar merge, a closed triangle drawn from a corner), two
 * holes meeting at a corner, or an edge run out and back (a merge mid-way,
 * before the face is rebuilt from its region). The rule reads windings and
 * passes those. What it still reports is a face that is two regions joined
 * at a corner, or one region folded through a corner, which ADR-110 ruling
 * 5 keeps apart; the one producer of that the corpora found on an
 * otherwise valid mesh, the legacy `detectFace` closing a loop round an
 * opening that runs from a top face down a tunnel wall, now leaves the
 * closing edge a wire.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { classifyPinchedWalk, findPinchedLoops, PINCHED_LOOPS_IMPL } from './PinchedLoops';
import { loadPinchedLoops, pinchedLoopsImplOrNull, registerPinchedLoopsImpl } from './PinchedLoopsCore';
import { addCuboidShell, addOrientedCuboidShell } from './CuboidBuilder';
import { loadKernel } from '../kernelLoad';
import { subRegionOffset } from './SubRegionExtrude';
import { legacyEraseEdges } from '../controller/EraseController';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { kernelLine } from './KernelLine.testutil';

interface Frame { name: string; m: Matrix4; scale: number }
const TILT = new Matrix4().makeRotationAxis(new Vector3(0.36, -0.58, 0.73).normalize(), 0.71);
const FRAMES: Frame[] = [
    { name: 'axis-aligned', m: new Matrix4(), scale: 1 },
    { name: 'rotated, off-origin', m: new Matrix4().makeTranslation(13.5, -7.25, 4.75).multiply(TILT), scale: 1 },
    {
        name: 'building scale, tilted, off-origin',
        m: new Matrix4().makeTranslation(1350, -725, 475).multiply(TILT).multiply(new Matrix4().makeScale(40, 40, 40)),
        scale: 40,
    },
];

type P3 = readonly [number, number, number];
const pinches = (m: HalfEdgeMesh) => validateMesh(m).filter((e) => e.includes('pinched face'));

/** A loop of `face` that passes through a vertex twice, if any. */
function repeatedLoop(mesh: HalfEdgeMesh, face: Face): HalfEdge[] | null {
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        if (!root) continue;
        const loop = mesh.getFaceHalfEdges(face, root === face.outerLoop ? undefined : face.innerLoops.indexOf(root));
        const vs = loop.map((h) => h.vertex);
        if (new Set(vs).size < vs.length) return loop;
    }
    return null;
}
const facesWithRepeat = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].filter((f) => repeatedLoop(mesh, f));

beforeAll(async () => {
    await loadKernel();
});

describe.each(FRAMES)('rule 32 passes the loops the kernel runs through a vertex twice on purpose — $name', (frame) => {
    const P = (x: number, y: number, z = 0) => new Vector3(x, y, z).applyMatrix4(frame.m);
    const tol = 1e-6 * frame.scale;
    const vertex = (m: HalfEdgeMesh, x: number, y: number) => m.findVertexAt(P(x, y), tol) ?? m.addVertex(P(x, y));
    const ring = (m: HalfEdgeMesh, ps: [number, number][], route: 'legacy' | 'arrangement') => {
        for (let i = 0; i < ps.length; i++) {
            const a = vertex(m, ...ps[i]);
            const b = vertex(m, ...ps[(i + 1) % ps.length]);
            if (route === 'legacy') kernelLine(m, a, b);
            else sketchDrawSegment(m, a, b);
        }
    };
    const SQUARE: [number, number][] = [[0, 0], [4, 0], [4, 4], [0, 4]];

    for (const route of ['legacy', 'arrangement'] as const) {
        it(`a closed triangle drawn from a corner of a face is a hole touching its outline (${route})`, () => {
            const m = new HalfEdgeMesh();
            ring(m, SQUARE, route);
            ring(m, [[4, 0], [3, 1], [3.6, 1.6]], route);
            expect(m.faces.size).toBe(2);
            const around = facesWithRepeat(m);
            expect(around, 'the face around the triangle runs through the corner twice').toHaveLength(1);
            expect(validateMesh(m)).toEqual([]);
        });

        it(`two triangles meeting at a point inside a face are two holes meeting at a corner (${route})`, () => {
            const m = new HalfEdgeMesh();
            ring(m, SQUARE, route);
            ring(m, [[2, 2], [1, 1], [1, 3]], route);
            ring(m, [[2, 2], [3, 3], [3, 1]], route);
            expect(m.faces.size).toBe(3);
            const host = [...m.faces.values()].find((f) => f.innerLoops.length > 0)!;
            // (The legacy route lists the joined ring twice, once per
            // triangle.)
            if (route === 'arrangement') expect(host.innerLoops).toHaveLength(1);
            const hole = m.getFaceHalfEdges(host, 0).map((h) => h.vertex);
            expect(new Set(hole).size, 'one ring through the shared point twice').toBe(hole.length - 1);
            expect(validateMesh(m)).toEqual([]);
        });
    }

    it('an edge run out and back is not a pinch (the walk killEdge leaves before the region is rebuilt)', () => {
        const m = new HalfEdgeMesh();
        const [a, b, c, d] = [P(0, 0), P(1, 0), P(2, 0), P(1, 1)].map((p) => m.addVertex(p));
        // a → b → c → b → a → d: a spur from a, and one from b.
        const walk: Vertex[] = [b, c, b, a, d, a];
        expect(classifyPinchedWalk(walk, new Vector3(0, 0, 1).transformDirection(frame.m), 'inner', [P(0, 0), P(4, 0), P(4, 4)])).toBeNull();
    });
});

describe.each(FRAMES)('rule 32 still reports two regions joined at a corner — $name', (frame) => {
    const P = (x: number, y: number, z = 0) => new Vector3(x, y, z).applyMatrix4(frame.m);

    /**
     * Two triangle faces sharing only vertex O, their loops then spliced at
     * O into one face: the state the open-fan sort's shallow-wire rule left
     * before an earlier fix (a box top and a triangle hanging off its corner,
     * threaded into one loop).
     */
    function spliceAtSharedVertex(m: HalfEdgeMesh, keep: Face, absorb: Face, o: Vertex) {
        const inLoop = (f: Face) => m.getFaceHalfEdges(f);
        const aIn = inLoop(keep).find((h) => h.vertex === o)!;
        const bIn = inLoop(absorb).find((h) => h.vertex === o)!;
        const aOut = aIn.next!;
        const bOut = bIn.next!;
        aIn.next = bOut; bOut.prev = aIn;
        bIn.next = aOut; aOut.prev = bIn;
        for (const h of inLoop(keep)) h.face = keep;
        m.faces.delete(absorb.id);
    }
    /** A face on `first`, and a triangle from its corner `first[shared]` to the two points of `rest`. */
    const twoFaces = (first: P3[], rest: [P3, P3], shared = 2) => {
        const m = new HalfEdgeMesh();
        const v = (p: P3) => m.findVertexAt(P(...p), 1e-6 * frame.scale) ?? m.addVertex(P(...p));
        const loop = (ps: P3[]) => { for (let i = 0; i < ps.length; i++) kernelLine(m, v(ps[i]), v(ps[(i + 1) % ps.length])); };
        loop(first);
        loop([first[shared], ...rest]);
        expect(m.faces.size, 'two fans meeting only at the corner stay two faces').toBe(2);
        expect(validateMesh(m)).toEqual([]);
        const [f1, f2] = [...m.faces.values()];
        spliceAtSharedVertex(m, f1, f2, v(first[shared]));
        return m;
    };
    const twoTriangles = (far: [P3, P3]) => twoFaces([[2, 0, 0], [0, 2, 0], [0, 0, 0]], far);

    it('a triangle hanging off the corner out of the face\'s plane', () => {
        const m = twoTriangles([[-1, -1, 1.5], [-2, 0.5, 1]]);
        expect(findPinchedLoops(m).map((f) => f.reason)).toEqual(['part-off-plane']);
        expect(pinches(m)).toHaveLength(1);
    });

    it('a bowtie: a second triangle in the face\'s plane', () => {
        const m = twoTriangles([[-2, 0, 0], [0, -2, 0]]);
        expect(findPinchedLoops(m).map((f) => f.reason)).toEqual(['two-outlines']);
        expect(pinches(m)).toHaveLength(1);
    });

    it('a box top and a triangle off its corner, threaded into one loop (the earlier state)', () => {
        const m = twoFaces(
            [[0, 0, 2], [2, 0, 2], [2, 2, 2], [0, 2, 2]],
            [[3, 3, 3], [2, 3, 3]],
        );
        expect(findPinchedLoops(m).map((f) => f.reason)).toEqual(['part-off-plane']);
        expect(pinches(m)).toHaveLength(1);
    });
});

describe.each(FRAMES)('a line that closes a triangle on a top folded through a corner makes the triangle, not the fold (ADR-080 3D corpus seed 63971549) — $name', (frame) => {
    const k = frame.scale;
    const P = (p: P3) => new Vector3(...p).applyMatrix4(frame.m);
    const up = new Vector3(0, 0, 1).transformDirection(frame.m);

    it('the triangle is a face, no face runs through the corner twice, and the mesh stays valid', () => {
        const m = new HalfEdgeMesh();
        const weld = (p: P3) => m.findVertexAt(P(p), 1e-6 * k) ?? m.addVertex(P(p));
        const draw = (a: P3, b: P3) => kernelLine(m, weld(a), weld(b));
        addOrientedCuboidShell(m, [P([1, 0, 0]), P([4, 0, 0]), P([4, 4, 0]), P([1, 4, 0])], 2 * k);
        // A window on the top, pushed through.
        const r: P3[] = [[2, 2, 2], [3, 2, 2], [3, 3, 2], [2, 3, 2]];
        for (let i = 0; i < 4; i++) draw(r[i], r[(i + 1) % 4]);
        const host = [...m.faces.values()].find((f) => f.innerLoops.length > 0)!;
        expect(subRegionOffset(m, host, host.innerLoops[0], -2.5 * k).path).toBe('through-cut');
        // Two lines from the top's corners to a corner of the tunnel's mouth,
        // one from the mouth into the top, and the mouth edge between the
        // top and one tunnel wall erased (both faces go: they are not
        // coplanar), leaving one opening from the top down that wall.
        draw([4, 0, 2], [2, 1, 2]);
        draw([1, 0, 2], [3, 2, 2]);
        draw([3, 2, 2], [3, 1, 2]);
        const a = P([2, 3, 2]);
        const b = P([3, 3, 2]);
        const mouth = [...m.halfEdges.values()].find((h) => h.vertex.position.distanceTo(b) < 1e-6 * k
            && h.twin!.vertex.position.distanceTo(a) < 1e-6 * k)!;
        legacyEraseEdges(m, new Set([mouth.id]));
        const before = [m.vertices.size, m.halfEdges.size / 2, m.faces.size];
        expect(validateMesh(m)).toEqual([]);

        // The line from the top's corner to the mouth's corner closes a
        // walk round the opening through that corner twice (part on the
        // top, part down the tunnel wall), which the old detection
        // refused; it also closes the triangle (4,0)-(3,2)-(2,1) on the
        // top, with the line to (3,1) in it, which the arrangement fills
        // (ADR-080 W23).
        draw([4, 0, 2], [3, 2, 2]);

        expect([m.vertices.size, m.halfEdges.size / 2, m.faces.size]).toEqual([before[0], before[1] + 1, before[2] + 1]);
        const corners = (f: Face) =>
            m.getFaceVertices(f, 'outer').map((v) => v.position);
        const tri = [P([4, 0, 2]), P([3, 2, 2]), P([2, 1, 2])];
        expect([...m.faces.values()].filter((f) => {
            const c = corners(f);
            return c.length === 3 && tri.every((p) => c.some((q) => q.distanceTo(p) < 1e-6 * k));
        })).toHaveLength(1);
        expect(validateMesh(m, undefined, { checkPlanarFlatness: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        for (const f of m.faces.values()) {
            const n = m.getFaceVertices(f).map((v) => v.position.clone().sub(P([1, 0, 2])).dot(up) / k);
            if (n.every((z) => Math.abs(z) < 1e-6)) expect(repeatedLoop(m, f)).toBeNull();
        }
    });
});

describe('rule 32 before its chunk has loaded', () => {
    it('reports nothing, starts the load, and reports once it is in', async () => {
        const m = new HalfEdgeMesh();
        const v = (x: number, y: number) => m.findVertexAt(new Vector3(x, y, 0), 1e-6) ?? m.addVertex(new Vector3(x, y, 0));
        const loop = (ps: [number, number][]) => { for (let i = 0; i < ps.length; i++) kernelLine(m, v(...ps[i]), v(...ps[(i + 1) % ps.length])); };
        loop([[2, 0], [0, 2], [0, 0]]);
        loop([[0, 0], [-2, 0], [0, -2]]);
        const [f1, f2] = [...m.faces.values()];
        const o = v(0, 0);
        const aIn = m.getFaceHalfEdges(f1).find((h) => h.vertex === o)!;
        const bIn = m.getFaceHalfEdges(f2).find((h) => h.vertex === o)!;
        const [aOut, bOut] = [aIn.next!, bIn.next!];
        aIn.next = bOut; bOut.prev = aIn;
        bIn.next = aOut; aOut.prev = bIn;
        for (const h of m.getFaceHalfEdges(f1)) h.face = f1;
        m.faces.delete(f2.id);
        try {
            registerPinchedLoopsImpl(null);
            expect(pinches(m)).toEqual([]);
            await loadPinchedLoops();
            expect(pinchedLoopsImplOrNull()).toBe(PINCHED_LOOPS_IMPL);
            expect(pinches(m)).toHaveLength(1);
        } finally {
            registerPinchedLoopsImpl(PINCHED_LOOPS_IMPL);
        }
    });
});

describe('rule 32 opt-out', () => {
    it('`checkPinchedLoops: false` skips it', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(validateMesh(m, '+1', { checkPinchedLoops: false })).toEqual([]);
    });
});
