/**
 * A tool joined to, or cut out of, a mesh that holds two closed solids
 * overlapping each other (fuzz hunt f773a63789: a ring's end pulled past a
 * box that stood in the ring). Joined by one Boolean, the two became one
 * shell with the faces of each still running through the other.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { findSolidShells } from '../half-edge/DisjointShells';
import { checkFacesMeet } from '../half-edge/FacesMeet';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { carveCutterExactly, fuseSolidExactly } from './TrimmedRailDrill';

beforeAll(async () => { await loadKernel(); }, 60_000);

type Span = [number, number];
/** One mesh of boxes, each its own shell. */
function boxes(...spans: [Span, Span, Span][]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (const [x, y, z] of spans) {
        addPolygonPrismShell(mesh, [[x[0], z[0]], [x[1], z[0]], [x[1], z[1]], [x[0], z[1]]].map(([a, c]) => new Vector3(a, y[0], c)), y[0] - y[1]);
    }
    return mesh;
}
const LEFT: [Span, Span, Span] = [[0, 2], [0, 2], [0, 2]];
const RIGHT: [Span, Span, Span] = [[1, 4], [0.5, 1.5], [0.5, 1.5]];
/** A staple over both: it stands in the left box's top and the right box's, clear of where the two cross. */
function staple(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const outline = [[0.5, 1.8], [1, 1.8], [1, 2.5], [3, 2.5], [3, 1.2], [3.5, 1.2], [3.5, 3], [0.5, 3]];
    addPolygonPrismShell(mesh, outline.map(([x, z]) => new Vector3(x, 0.8, z)), -0.4);
    return mesh;
}

/** Nothing wrong with the mesh, no face through another; the volume of each of its solids. */
function soundShells(mesh: HalfEdgeMesh): number[] {
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    expect(checkFacesMeet(mesh)).toEqual([]);
    return findSolidShells(mesh).solids.map((s) => computeMassProperties(mesh, { faceIds: [...s] }).volume!).sort((a, b) => a - b);
}

describe('a tool and two solids that overlap each other', () => {
    it('joined to both: one solid, the space the two share counted once', () => {
        const mesh = boxes(LEFT, RIGHT);
        expect(fuseSolidExactly(mesh, staple())).toBeNull();
        // 8 + 3 less the 1 they share, and the staple's 1 less the 0.1 of it that stands in them.
        const volumes = soundShells(mesh);
        expect(volumes).toHaveLength(1);
        expect(volumes[0]).toBeCloseTo(10.9, 9);
    });

    it('beside a third solid it does not reach, which stays as it was', () => {
        const mesh = boxes(LEFT, RIGHT, [[6, 7], [0, 1], [0, 1]]);
        expect(fuseSolidExactly(mesh, staple())).toBeNull();
        const volumes = soundShells(mesh);
        expect(volumes).toHaveLength(2);
        expect(volumes[0]).toBeCloseTo(1, 9);
        expect(volumes[1]).toBeCloseTo(10.9, 9);
    });

    it('cut out of both: two solids, each less what the staple took', () => {
        const mesh = boxes(LEFT, RIGHT);
        expect(carveCutterExactly(mesh, staple())).toBeNull();
        const volumes = soundShells(mesh);
        expect(volumes).toHaveLength(2);
        expect(volumes[0]).toBeCloseTo(2.94, 9);
        expect(volumes[1]).toBeCloseTo(7.96, 9);
    });
});
