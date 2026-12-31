// The edit lane, registered at load: this file builds meshes as it is collected (its first-paint rule).
import '../kernel';
import { describe, it, expect } from 'vitest';
import { earcut } from '../math/earcut';
import { Vector3 } from '../math/linear';
import { earcutPlanarRing, halfEdgeToMeshGL, meshGLToHalfEdge } from './MeshGLConverter';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * A densified planar ring was oriented from ONE triangle.
 *
 * `orientTrisToNormal` used to decide a whole earcut triangulation's
 * winding from the first triangle whose cross product cleared an
 * absolute `1e-18`. When a planar face shares an edge with a
 * non-degenerate ruled quad, that edge is expanded to N collinear
 * samples, and earcut can emit a sliver along it first. On a face that is
 * planar only within the coplanar merge's sag gate the sliver stands
 * nearly edge-on to the face, so the sign of its dot product with the
 * face normal is noise — and the whole face came out inside-out, opening
 * the soup along every one of its edges.
 *
 * The rings below are tilted, off-origin and at product scale (meters, a
 * part a few centimeters across), with corners within 0.1 mm of their
 * plane and one edge carrying six collinear interior samples. Each one
 * flips under the first-triangle rule.
 */

const NO_FACE = null as unknown as Face;
const NO_MESH = null as unknown as HalfEdgeMesh;

/** Rings found by search; every one is wound backwards by the first-triangle rule. */
const RINGS: Record<string, number[][]> = {
    'pentagon, long edge densified': [
        [0.0923958, 0.0648247, 0.0438133], [0.1041882, 0.068124, 0.0394381], [0.1048111, 0.0693859, 0.0394727],
        [0.1054341, 0.0706479, 0.0395074], [0.1060571, 0.0719098, 0.0395421], [0.10668, 0.0731718, 0.0395767],
        [0.107303, 0.0744337, 0.0396114], [0.107926, 0.0756956, 0.0396461], [0.108549, 0.0769576, 0.0396807],
        [0.0969874, 0.0836886, 0.0461609], [0.0945806, 0.0739126, 0.0448602],
    ],
    'pentagon, steep plane': [
        [0.122888, 0.0741327, 0.0295294], [0.1173313, 0.0792705, 0.0192556], [0.1163366, 0.0687436, 0.0274183],
        [0.1191654, 0.0666295, 0.0320197], [0.1281538, 0.0693242, 0.0390576], [0.1274015, 0.0700111, 0.0376964],
        [0.1266493, 0.070698, 0.0363352], [0.125897, 0.071385, 0.0349741], [0.1251448, 0.0720719, 0.0336129],
        [0.1243925, 0.0727588, 0.0322518], [0.1236403, 0.0734458, 0.0308906],
    ],
    'hexagon': [
        [0.1123781, 0.0501665, 0.0229246], [0.1156139, 0.0403936, 0.0200301], [0.120735, 0.0369678, 0.0199865],
        [0.1306279, 0.0406507, 0.0234935], [0.1310816, 0.0417439, 0.0239782], [0.1315354, 0.0428371, 0.0244628],
        [0.1319892, 0.0439303, 0.0249475], [0.132443, 0.0450235, 0.0254321], [0.1328968, 0.0461167, 0.0259167],
        [0.1333505, 0.0472098, 0.0264014], [0.1338043, 0.048303, 0.026886], [0.1214662, 0.0494108, 0.0244609],
    ],
    'hexagon, densified edge leads the ring': [
        [0.0645189, 0.0469526, 0.0423936], [0.0637635, 0.0476831, 0.0407575], [0.0630081, 0.0484137, 0.0391214],
        [0.0622526, 0.0491442, 0.0374852], [0.0614972, 0.0498747, 0.0358491], [0.0607418, 0.0506053, 0.0342129],
        [0.0599864, 0.0513358, 0.0325768], [0.0592309, 0.0520664, 0.0309407], [0.0480106, 0.0444855, 0.0310854],
        [0.0546289, 0.0404577, 0.0425936], [0.0560706, 0.0346283, 0.0518702], [0.0686948, 0.0429817, 0.0517999],
    ],
};

/** A soup's positions are float32, so the fixtures are too. */
function positionsOf(ring: number[][]): number[] {
    return ring.flat().map((c) => Math.fround(c));
}

function newell(ring: number[][]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        n.x += (a[1] - b[1]) * (a[2] + b[2]);
        n.y += (a[2] - b[2]) * (a[0] + b[0]);
        n.z += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return n;
}

/** Sum of `cross · normal` over the triangles: positive iff the face is wound with its normal, by area. */
function areaWeightedAgreement(tris: number[], positions: number[], normal: Vector3): number {
    let sum = 0;
    for (let t = 0; t < tris.length; t += 3) {
        const [p, q, r] = [tris[t], tris[t + 1], tris[t + 2]].map(
            (i) => new Vector3(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]));
        sum += new Vector3().crossVectors(q.sub(p), r.sub(p)).dot(normal);
    }
    return sum;
}

/** Directed edges used once, with no reverse partner: the triangulation's own boundary. */
function boundaryEdges(tris: number[]): Set<string> {
    const open = new Map<string, number>();
    for (let t = 0; t < tris.length; t += 3) {
        for (let e = 0; e < 3; e++) {
            const a = tris[t + e], b = tris[t + (e + 1) % 3];
            const rev = `${b}>${a}`;
            if (open.has(rev)) open.delete(rev);
            else open.set(`${a}>${b}`, 1);
        }
    }
    return new Set(open.keys());
}

describe('MeshGLConverter — a sliver does not decide a planar ring\'s winding', () => {
    for (const [name, ring] of Object.entries(RINGS)) {
        describe(name, () => {
            const positions = positionsOf(ring);
            const indices = ring.map((_, i) => i);
            const tris = earcutPlanarRing(indices, positions, NO_FACE, NO_MESH);

            it('triangulates every ring point', () => {
                expect(tris.length / 3).toBe(ring.length - 2);
                expect(new Set(tris).size).toBe(ring.length);
            });

            it('is wound with the ring, by area', () => {
                expect(areaWeightedAgreement(tris, positions, newell(ring))).toBeGreaterThan(0);
            });

            it('runs its boundary in the ring\'s own direction, so a neighbor\'s reversed edge cancels it', () => {
                const expected = new Set(indices.map((i) => `${i}>${(i + 1) % ring.length}`));
                expect(boundaryEdges(tris)).toEqual(expected);
            });

            it('gives the mirrored winding for the reversed ring', () => {
                const reversed = [...indices].reverse();
                const back = earcutPlanarRing(reversed, positions, NO_FACE, NO_MESH);
                const expected = new Set(reversed.map((v, i) => `${v}>${reversed[(i + 1) % reversed.length]}`));
                expect(boundaryEdges(back)).toEqual(expected);
            });
        });
    }

    it('the fixture really leads with a sliver wound against the face (the precondition of the old fault)', () => {
        const ring = RINGS['pentagon, long edge densified'];
        const positions = positionsOf(ring);
        const tris = earcutPlanarRing(ring.map((_, i) => i), positions, NO_FACE, NO_MESH);
        const normal = newell(ring).normalize();
        const areas: number[] = [];
        const cosines: number[] = [];
        for (let t = 0; t < tris.length; t += 3) {
            const [p, q, r] = [tris[t], tris[t + 1], tris[t + 2]].map(
                (i) => new Vector3(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]));
            const c = new Vector3().crossVectors(q.sub(p), r.sub(p));
            areas.push(c.length() / 2);
            cosines.push(c.length() > 0 ? c.dot(normal) / c.length() : 0);
        }
        const total = areas.reduce((s, a) => s + a, 0);
        // The first triangle is a sliver: under 1% of the face, yet past the old absolute 1e-18 gate.
        expect(areas[0] / total).toBeLessThan(0.01);
        expect((2 * areas[0]) ** 2).toBeGreaterThan(1e-18);
        // It is wound AGAINST the face normal while the face as a whole is wound with it: the triangle the old
        // rule read, and the reason it flipped everything.
        expect(cosines[0]).toBeLessThan(0);
        expect(areaWeightedAgreement(tris, positions, newell(ring))).toBeGreaterThan(0);
    });

    it('control: a clean convex ring with no densified edge keeps its winding', () => {
        const ring = [[0.1, 0.05, 0.03], [0.12, 0.05, 0.032], [0.125, 0.07, 0.036], [0.11, 0.08, 0.037], [0.098, 0.068, 0.033]];
        const positions = positionsOf(ring);
        const tris = earcutPlanarRing(ring.map((_, i) => i), positions, NO_FACE, NO_MESH);
        expect(boundaryEdges(tris)).toEqual(new Set(ring.map((_, i) => `${i}>${(i + 1) % ring.length}`)));
    });

    it('control: the converter still round-trips a cube to a closed, outward soup', () => {
        const v = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((c) => 0.05 * c + 0.1);
        const t = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
        const mesh = meshGLToHalfEdge({ numProp: 3, vertProperties: Float64Array.from(v), triVerts: Uint32Array.from(t) }, { mergeCoplanar: true });
        const soup = halfEdgeToMeshGL(mesh, 1);
        expect(boundaryEdges(Array.from(soup.triVerts)).size).toBe(0);
        let vol = 0;
        for (let i = 0; i < soup.triVerts.length; i += 3) {
            const [a, b, c] = [0, 1, 2].map((k) => new Vector3(
                soup.vertProperties[3 * soup.triVerts[i + k]], soup.vertProperties[3 * soup.triVerts[i + k] + 1], soup.vertProperties[3 * soup.triVerts[i + k] + 2]));
            vol += a.dot(new Vector3().crossVectors(b, c)) / 6;
        }
        expect(vol).toBeCloseTo(0.05 ** 3, 9);
    });
});

/**
 * The wider form — no ruled neighbor and no densified edge.
 *
 * The converter earcuts every CONCAVE planar loop (a corner fan is a
 * triangulation only of a convex one), so `orientTrisToNormal` decides the
 * winding of any concave face the coplanar merge produces. Such a face is
 * flat only within the merge's sag gate, and that is enough: earcut's
 * first triangle can be a thin one standing off the face.
 *
 * Each fixture is a prism over a concave polygon whose top corners sit
 * within 0.1 mm of their plane, tilted, off-origin and at product scale.
 * The lifts are taken at a tenth (`LIFT`, 10 µm): the merge's sag gate is
 * 1e-3 of the pair's own extent (decision 2026-10-21, "Relative
 * 1e-3"), 30 µm on these 30 mm caps, where it was an absolute 5 mm.
 * It goes through the whole production path: soup → `meshGLToHalfEdge`
 * with the coplanar merge → `halfEdgeToMeshGL`. Under the first-triangle
 * rule the top came out inside-out: six unmatched directed edges and a
 * NEGATIVE signed volume, on every one of them.
 */
interface Prism { poly: number[][]; lift: number[]; h: number; yaw: number; tilt: number; o: number[] }

const LIFT = 0.1;

const PRISMS: Record<string, Prism> = {
    'heptagon, steep tilt': {
        poly: [[0.014097, 0.00067], [0.003513, 0.004229], [-0.002312, 0.009936], [-0.007074, 0.003053], [-0.012438, -0.005127], [-0.001109, -0.005909], [0.010166, -0.012093]],
        lift: [-0.0000882, -0.0000917, 0.0000432, -0.000058, 0.0000394, 0.0000115, 0.0000143],
        h: 0.014873, yaw: 4.32832, tilt: 0.94751, o: [0.09724, 0.07756, 0.04296],
    },
    'heptagon, shallow tilt': {
        poly: [[0.013071, 0.000666], [0.005642, 0.005453], [-0.001867, 0.010771], [-0.006582, 0.003687], [-0.013498, -0.004499], [-0.001212, -0.005127], [0.008306, -0.01086]],
        lift: [0.0000723, -0.0000848, -0.0000492, -0.0000476, -0.0000883, -0.0000999, 0.0000308],
        h: 0.015271, yaw: 0.99137, tilt: 0.5544, o: [0.13714, 0.0742, 0.05882],
    },
    'hexagon': {
        poly: [[0.015661, -0.002534], [0.002556, 0.007413], [-0.005111, 0.01508], [-0.005742, 0.000474], [-0.008066, -0.009627], [0.002375, -0.006266]],
        lift: [0.0000835, -0.0000388, 0.0000258, -0.0000079, 0.0000779, -0.0000628],
        h: 0.015794, yaw: 1.09163, tilt: 1.2247, o: [0.14425, 0.08563, 0.03926],
    },
};

/** The prism as a closed, outward triangle soup: caps by earcut, sides as quads. */
function prismSoup(p: Prism): { vertProperties: Float64Array; triVerts: Uint32Array; numProp: number; nominalVolume: number } {
    const n = p.poly.length;
    const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw), ct = Math.cos(p.tilt), st = Math.sin(p.tilt);
    const place = ([x, y, z]: number[]): number[] => {
        const y1 = y * ct - z * st, z1 = y * st + z * ct;
        return [p.o[0] + x * cy - y1 * sy, p.o[1] + x * sy + y1 * cy, p.o[2] + z1];
    };
    const v: number[] = [];
    for (let i = 0; i < n; i++) v.push(...place([p.poly[i][0], p.poly[i][1], 0]));
    for (let i = 0; i < n; i++) v.push(...place([p.poly[i][0], p.poly[i][1], p.h + LIFT * p.lift[i]]));
    let twiceArea = 0;
    for (let i = 0; i < n; i++) { const a = p.poly[i], b = p.poly[(i + 1) % n]; twiceArea += a[0] * b[1] - b[0] * a[1]; }
    const t: number[] = [];
    const cap = earcut(p.poly.flat());
    for (let k = 0; k < cap.length; k += 3) {
        const [a, b, c] = [cap[k], cap[k + 1], cap[k + 2]];
        const ccw = (p.poly[b][0] - p.poly[a][0]) * (p.poly[c][1] - p.poly[a][1]) - (p.poly[c][0] - p.poly[a][0]) * (p.poly[b][1] - p.poly[a][1]) > 0;
        const [i0, i1, i2] = ccw ? [a, b, c] : [a, c, b];
        t.push(i0 + n, i1 + n, i2 + n, i0, i2, i1);          // top faces up, bottom faces down
    }
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; t.push(i, j, j + n, i, j + n, i + n); }
    return { numProp: 3, vertProperties: Float64Array.from(v), triVerts: Uint32Array.from(t), nominalVolume: (twiceArea / 2) * p.h };
}

describe('MeshGLConverter — a concave face with no densified edge is wound right too', () => {
    for (const [name, prism] of Object.entries(PRISMS)) {
        describe(name, () => {
            const src = prismSoup(prism);
            const mesh = meshGLToHalfEdge(src, { mergeCoplanar: true });
            const soup = halfEdgeToMeshGL(mesh, 1);
            const tris = Array.from(soup.triVerts);
            const positions = Array.from(soup.vertProperties);

            it('the fixture is a closed solid, and the merge leaves the top and bottom as one concave face each', () => {
                expect(boundaryEdges(Array.from(src.triVerts)).size).toBe(0);
                const loops = [...mesh.faces.values()].map((f) => mesh.getFaceVertices(f, 'outer').length);
                // (two coplanar side quads may also merge, so count at least the two caps)
                expect(loops.filter((k) => k >= prism.poly.length).length).toBeGreaterThanOrEqual(2);
            });

            it('tessellates to a closed soup', () => {
                expect(boundaryEdges(tris).size).toBe(0);
            });

            it('has the prism\'s volume, with the right sign', () => {
                let vol = 0;
                for (let i = 0; i < tris.length; i += 3) {
                    const [a, b, c] = [0, 1, 2].map((k) => new Vector3(positions[3 * tris[i + k]], positions[3 * tris[i + k] + 1], positions[3 * tris[i + k] + 2]));
                    vol += a.dot(new Vector3().crossVectors(b, c)) / 6;
                }
                expect(vol).toBeGreaterThan(0);
                expect(Math.abs(vol - src.nominalVolume) / src.nominalVolume).toBeLessThan(0.02);
            });
        });
    }
});
