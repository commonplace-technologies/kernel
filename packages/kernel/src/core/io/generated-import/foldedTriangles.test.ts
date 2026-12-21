/**
 * A triangle mesh that folds flat onto itself (`foldedTriangles.ts`):
 * a sliver wound against its neighbors, lying on them. Thingi10K 110356
 * has one in its base, turned over when the exporter rounded its corners;
 * the coplanar merge kept it as a face lying on the next, which validator
 * rule 20 (coplanar fold) refuses. The flat patch is triangulated again
 * from its outline, with no point moved.
 */
import { describe, it, expect } from 'vitest';
import type { ImportIR, Vec3 } from './ImportIR';
import { buildDefinitions } from './buildFromImportIR';
import { mendFoldedEdges } from './foldedTriangles';
import { computeSignedVolume, validateMesh } from '../../half-edge/MeshValidator';

function ir(faces: Vec3[][]): ImportIR {
    return {
        irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', notLoaded: [],
        definitions: [{ id: 'd', faces: faces.map((outer) => ({ outer })) }],
        instances: [{ definition: 'd', transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
    };
}

/**
 * A unit cube, each face its own triangles, wound outward. The bottom is
 * cut at a point `q` just past the diagonal from (0,0) to (1,1), on the
 * side of (1,0): the sliver between `q` and the diagonal is wound against
 * the triangles round it and lies on the one below the diagonal.
 */
function cubeWithFoldedSliver(eps: number): Vec3[][] {
    const q: Vec3 = [0.5, 0.5 - eps, 0];
    const A: Vec3 = [0, 0, 0], B: Vec3 = [1, 0, 0], C: Vec3 = [1, 1, 0], D: Vec3 = [0, 1, 0];
    const top = (p: Vec3): Vec3 => [p[0], p[1], 1];
    // Bottom, seen from below (outward): A, C, B is clockwise from above.
    const bottom: Vec3[][] = [[A, C, B], [A, D, q], [q, D, C], [A, q, C]];
    const quads: Vec3[][] = [
        [top(A), top(B), top(C), top(D)],
        [A, B, top(B), top(A)],
        [B, C, top(C), top(B)],
        [C, D, top(D), top(C)],
        [D, A, top(A), top(D)],
    ];
    return [...bottom, ...quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]])];
}

const folds = (errors: string[]) => errors.filter((e) => e.includes('zero-dihedral fold'));

describe('buildDefinitions — a mesh folded flat onto itself', () => {
    for (const allowOpen of [false, true]) {
        it(`builds the cube without the fold (${allowOpen ? 'pieces' : 'closed'})`, () => {
            const [b] = buildDefinitions(ir(cubeWithFoldedSliver(1e-3)), { allowOpen });
            expect(b).toMatchObject({ status: 'built', unfolded: 1 });
            const mesh = b.mesh!;
            expect(folds(validateMesh(mesh, '+1', { checkCoplanarFold: true }))).toEqual([]);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(mesh.faces.size).toBe(6);
            expect(computeSignedVolume(mesh)).toBeCloseTo(1, 12);
        });
    }

    it('leaves a mesh that does not fold as it was', () => {
        const [b] = buildDefinitions(ir(cubeWithFoldedSliver(-1e-3)), { allowOpen: true });
        expect(b.status).toBe('built');
        expect(b.unfolded).toBeUndefined();
        expect(b.mesh!.faces.size).toBe(6);
    });

    it('never joins source faces kept apart (a sheet folded shut)', () => {
        // Two triangles folded shut along x = 0, each a source face of its own.
        const sheet: Vec3[][] = [[[0, 0, 0], [0, 1, 0], [1, 0, 0]], [[0, 1, 0], [0, 0, 0], [0.8, 0.1, 0]]];
        const [b] = buildDefinitions(ir(sheet), { allowOpen: true, keepSourceFaces: true });
        expect(b.status).toBe('built');
        expect(b.unfolded).toBeUndefined();
        expect(b.mesh!.faces.size).toBe(2);
    });
});

describe('mendFoldedEdges — a cap standing on its base inside out', () => {
    it('removes the cap and splits the triangle across its base at its tip', () => {
        // In z = 0: the base p q, a triangle below it (q p w), and above it
        // the two triangles round the tip v. v lies 1e-5 below the base, so
        // the cap p q v is wound against everything round it and folds
        // onto (v q u1): a point of a noisy outline left beside its edge.
        const positions = [
            0, 0, 0, // 0 p
            1, 0, 0, // 1 q
            0.5, -1e-5, 0, // 2 v
            0.5, -1, 0, // 3 w
            1, 1, 0, // 4 u1
            0, 1, 0, // 5 u2
        ];
        const soup = {
            positions,
            tris: [1, 0, 3, /**/ 0, 1, 2, /**/ 2, 1, 4, /**/ 0, 2, 5],
            triFace: [0, 1, 2, 3],
            triPlane: new Array<number>(16).fill(0),
        };
        // Each triangle its own group (as the BSP soup's source faces may
        // be): a flip would move area between groups, so only the cap
        // mend, which keeps every triangle's group, may mend it.
        expect(mendFoldedEdges(soup, 1e-3, [0, 1, 2, 3])).toBeGreaterThan(0);
        const normalZ = (t: number) => {
            const [a, b, c] = [soup.tris[t * 3], soup.tris[t * 3 + 1], soup.tris[t * 3 + 2]];
            const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1];
            const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1];
            return ux * vy - uy * vx;
        };
        const count = soup.tris.length / 3;
        for (let t = 0; t < count; t++) expect(normalZ(t)).toBeGreaterThan(0);
        // Every side but the outline is shared, once each way: still closed where it was.
        const sides = new Set<string>();
        for (let t = 0; t < count; t++) for (let k = 0; k < 3; k++) sides.add(`${soup.tris[t * 3 + k]},${soup.tris[t * 3 + ((k + 1) % 3)]}`);
        for (const s of ['1,2', '2,0']) expect(sides.has(s) && sides.has(s.split(',').reverse().join(','))).toBe(true);
        // The area is the outline's (through v): 0.5 below the base, 0.5 - 5e-6 above it.
        let area = 0;
        for (let t = 0; t < count; t++) area += normalZ(t) / 2;
        // The cap went; the triangle below the base is split in two, both its group's.
        expect(count).toBe(4);
        expect(soup.triFace.filter((f) => f === 0)).toHaveLength(2);
        expect(area).toBeCloseTo(1 - 5e-6, 12);
    });
});

describe('mendFoldedEdges — a strip of no width along a cut line', () => {
    it('removes the strip and zips the two runs, so the faces either side meet edge to edge', () => {
        // In z = 0, along y = 0 from p to q: one face below (apex B) and one
        // above (apex T) meet across a strip of no width whose two runs
        // cross: the run below the strip passes a1, a2, 1e-6 ABOVE the
        // line, the run above it passes b1, b2, 1e-6 BELOW. The strip's
        // four triangles are each wound against everything round them
        // (Thingi 363052's cut line: two readings of one line, each
        // zigzagging across it). Two points on each run: no lens or cap.
        const positions = [
            0, 0, 0, // 0 p
            1, 0, 0, // 1 q
            0.2, 1e-6, 0, // 2 a1
            0.7, 1e-6, 0, // 3 a2
            0.4, -1e-6, 0, // 4 b1
            0.85, -1e-6, 0, // 5 b2
            0.5, -1, 0, // 6 B
            0.5, 1, 0, // 7 T
        ];
        const soup = {
            positions,
            // The face below, the face above, then the strip (a fan from p).
            tris: [
                2, 0, 6, /**/ 3, 2, 6, /**/ 1, 3, 6,
                5, 1, 7, /**/ 4, 5, 7, /**/ 0, 4, 7,
                0, 2, 3, /**/ 0, 3, 1, /**/ 0, 1, 5, /**/ 0, 5, 4,
            ],
            triFace: [0, 0, 0, 1, 1, 1, 2, 2, 2, 2],
            triPlane: new Array<number>(40).fill(0),
        };
        expect(mendFoldedEdges(soup, 1e-3, soup.triFace.slice())).toBeGreaterThan(0);
        const normalZ = (t: number) => {
            const [a, b, c] = [soup.tris[t * 3], soup.tris[t * 3 + 1], soup.tris[t * 3 + 2]];
            const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1];
            const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1];
            return ux * vy - uy * vx;
        };
        const count = soup.tris.length / 3;
        for (let t = 0; t < count; t++) expect(normalZ(t)).toBeGreaterThan(0);
        // The strip went; each face is split at the other run's points.
        expect(soup.triFace.filter((f) => f === 2)).toHaveLength(0);
        expect(soup.triFace.filter((f) => f === 0)).toHaveLength(5);
        expect(soup.triFace.filter((f) => f === 1)).toHaveLength(5);
        // The line p a1 b1 a2 b2 q is shared, once each way.
        const sides = new Set<string>();
        for (let t = 0; t < count; t++) for (let k = 0; k < 3; k++) sides.add(`${soup.tris[t * 3 + k]},${soup.tris[t * 3 + ((k + 1) % 3)]}`);
        for (const s of ['0,2', '2,4', '4,3', '3,5', '5,1']) expect(sides.has(s) && sides.has(s.split(',').reverse().join(','))).toBe(true);
    });
});

describe('mendFoldedEdges — a cap whose split would meet a corner at its own tip', () => {
    it('leaves no triangle with two corners at one point (Thingi10K 41713)', () => {
        // As above, but the triangle across the base has its third corner
        // w at the tip's own place: one point the soup holds twice (a
        // corner split between two fans). Splitting that triangle at the
        // tip makes triangles with two corners at v, whose face then runs
        // back along itself (validator rule 43): the import left three
        // needle triangles of 41713 out as a refused piece.
        const positions = [
            0, 0, 0, // 0 p
            1, 0, 0, // 1 q
            0.5, -1e-5, 0, // 2 v
            0.5, -1e-5, 0, // 3 w, at v
            1, 1, 0, // 4 u1
            0, 1, 0, // 5 u2
        ];
        const soup = {
            positions,
            tris: [1, 0, 3, /**/ 0, 1, 2, /**/ 2, 1, 4, /**/ 0, 2, 5],
            triFace: [0, 1, 2, 3],
            triPlane: new Array<number>(16).fill(0),
        };
        mendFoldedEdges(soup, 1e-3, [0, 1, 2, 3]);
        const at = (i: number) => positions.slice(i * 3, i * 3 + 3).join(',');
        for (let t = 0; t < soup.tris.length / 3; t++) {
            const [a, b, c] = [soup.tris[t * 3], soup.tris[t * 3 + 1], soup.tris[t * 3 + 2]].map(at);
            expect(a === b || b === c || a === c, `triangle ${t}`).toBe(false);
        }
    });
});

describe('mendFoldedEdges — a cap whose tip is off its base by a few thousandths of a degree', () => {
    // As the cap above, the tip v 1e-4 below a base of length 1: past the
    // weld band (1e-7 here), but 2e-4 rad seen from either end, which rule
    // 20 reads as flat (Thingi10K 45138: a wall's corner 0.0022 off the
    // edge where it meets the floor, 6.5 along it).
    const soup = () => ({
        positions: [0, 0, 0, /**/ 1, 0, 0, /**/ 0.5, -1e-4, 0, /**/ 0.5, -1, 0, /**/ 1, 1, 0, /**/ 0, 1, 0],
        tris: [1, 0, 3, /**/ 0, 1, 2, /**/ 2, 1, 4, /**/ 0, 2, 5],
        triFace: [0, 1, 2, 3],
        triPlane: new Array<number>(16).fill(0),
    });

    it('removes the cap and splits the triangle across its base at its tip', () => {
        const s = soup();
        expect(mendFoldedEdges(s, 1e-7, [0, 1, 2, 3])).toBeGreaterThan(0);
        // The cap went; the triangle below the base is split at v.
        expect(s.tris.length / 3).toBe(4);
        const sides = new Set<string>();
        for (let t = 0; t < s.tris.length / 3; t++) for (let k = 0; k < 3; k++) sides.add(`${s.tris[t * 3 + k]},${s.tris[t * 3 + ((k + 1) % 3)]}`);
        for (const e of ['1,2', '2,0']) expect(sides.has(e) && sides.has(e.split(',').reverse().join(','))).toBe(true);
    });

    it('leaves a cap whose tip is past the planarity angle', () => {
        const s = soup();
        s.positions[7] = -0.02; // 0.04 rad seen from either end
        expect(mendFoldedEdges(s, 1e-7, [0, 1, 2, 3])).toBe(0);
    });
});
