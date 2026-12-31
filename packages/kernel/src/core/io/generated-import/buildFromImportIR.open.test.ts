/**
 * `buildDefinitions(ir, { allowOpen: true })`: what a reviewed reader's
 * output gets. Open sheets are built as sheets; a definition is cut where
 * more than two faces share an edge and where separate pieces touch at a
 * corner; a closed piece is still turned outward.
 */
import { describe, it, expect } from 'vitest';
import { buildDefinitions } from './buildFromImportIR';
import type { ImportFace, ImportIR, Vec3 } from './ImportIR';
import { validateMesh } from '../../half-edge/MeshValidator';
import { calculateNewellVector } from '../../half-edge/MeshNormals';

const ir = (faces: ImportFace[]): ImportIR => ({
    irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
    definitions: [{ id: 'd', name: 'Part', faces }],
});
const quad = (...p: Vec3[]): ImportFace => ({ outer: p });

/** A unit box, every face wound outward. */
const box: ImportFace[] = [
    quad([0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]),
    quad([0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]),
    quad([0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]),
    quad([1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]),
    quad([1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]),
    quad([0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]),
];

describe('buildDefinitions — allowOpen', () => {
    it('still refuses an open sheet by default', () => {
        const [b] = buildDefinitions(ir([quad([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0])]));
        expect(b).toMatchObject({ status: 'refused', reason: 'open-shell' });
    });

    it('builds a sheet with a hole', () => {
        const [b] = buildDefinitions(ir([{
            outer: [[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]],
            holes: [[[1, 1, 0], [1, 2, 0], [2, 2, 0], [2, 1, 0]]],
        }]), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: true, builtFaces: 1 });
        expect([...b.mesh!.faces.values()][0].innerLoops.length).toBe(1);
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });

    it('keeps the way an open sheet faced in the file', () => {
        const [b] = buildDefinitions(ir([quad([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0])]), { allowOpen: true });
        const f = [...b.mesh!.faces.values()][0];
        expect(calculateNewellVector(b.mesh!, b.mesh!.getFaceVertices(f)).normalize().z).toBeGreaterThan(0.99);
        expect(b.flippedFaces).toBe(0);
    });

    it('builds a closed box as a closed, outward solid', () => {
        const inward = box.map((f) => ({ outer: [...f.outer].reverse() }));
        const [b] = buildDefinitions(ir(inward), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: false, builtFaces: 6, shellInverted: true });
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
    });

    it('builds two sheets that touch only at a corner, each with its own corner', () => {
        const [b] = buildDefinitions(ir([
            quad([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]),
            quad([1, 1, 0], [2, 1, 0], [2, 2, 0], [1, 2, 0]),
        ]), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', builtFaces: 2, pieces: 2 });
        expect(b.mesh!.vertices.size).toBe(8);
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });

    it('cuts three sheets meeting on one edge apart, and builds all three', () => {
        const [b] = buildDefinitions(ir([
            quad([0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]),
            quad([0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]),
            quad([0, 0, 0], [0, -1, 0], [0, -1, 1], [0, 0, 1]),
        ]), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', builtFaces: 3, cutEdges: 1 });
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });

    it('builds a box with a fin standing on it, the box closed and the fin a sheet', () => {
        const fin = quad([0.5, 0, 1], [0.5, 1, 1], [0.5, 1, 2], [0.5, 0, 2]);
        const [b] = buildDefinitions(ir([...box, fin]), { allowOpen: true });
        expect(b.status).toBe('built');
        expect(b.builtFaces).toBeGreaterThanOrEqual(7);
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });

    it('cuts sheets apart at a corner that only the triangles of an unfolded patch joined', () => {
        // Five corners of a flat strip whose triangles fold onto each other, and a wall under it from `c` to `b`:
        // unfolded, the strip and the wall meet at `b` alone.
        const a: Vec3 = [11, -2, 0], b: Vec3 = [9, -1, 0], c: Vec3 = [0, 0, 0], d: Vec3 = [12, 0, 0], e: Vec3 = [2, 1, 0];
        const wall = quad([0, 0, -18], b, c);
        const [r] = buildDefinitions(ir([quad(b, a, c), quad(d, e, a), quad(d, b, e), quad(e, c, a), wall]), { allowOpen: true });
        expect(r).toMatchObject({ status: 'built', open: true, unfolded: 1 });
        expect(r.refusedPieces).toEqual([]);
        expect(validateMesh(r.mesh!, '+1')).toEqual([]);
        // The wall is still there, whole.
        const areas = [...r.mesh!.faces.values()].map((f) => calculateNewellVector(r.mesh!, r.mesh!.getFaceVertices(f)).length() / 2);
        expect(areas.some((x) => Math.abs(x - 81.49846624) < 1e-6)).toBe(true);
    });
});
