/**
 * The BSP tessellation gateway on a wall that does not unroll.
 *
 * A strip face that twists is cut into rows as well as columns
 * (`BspEdgeSampler.rowsOf`, from `RuledTwistGrid.planRuledRows` at the
 * strip's own columns), its sides publish the row points for the faces
 * across them, and a hole's rim is split at the rows as the cells split
 * it. Every developable strip keeps one row per column (the count pins in
 * `TessellationGateway.arcBounded.test.ts` hold that).
 *
 * Measured WITHOUT the gateway: the hyperbolic paraboloid's own equation
 * `z = x·y`, otherwise the chart's nearest point by Newton (`footOnWall`);
 * areas by Gauss–Legendre quadrature of the chart. Each wall in three
 * frames (axis-aligned; rotated about a skew axis off the origin; building
 * scale, tilted, off the origin).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { BspPolygon } from './BspTree';
import { tessellateMeshForBsp } from './TessellationGateway';
import { meshDifference } from './MeshBoolean';
import { quantKey, rimSharedBitwise, tJunctions } from './TessellationGateway.hostPatch.testutil';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { deviationOfSurface } from '../half-edge/RenderDeviation';
import { RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import {
    FRAMES, chartPartials, footOnWall, hyparSheet, place, tiltedBand, twistedQuad, twistedTopBox,
    type Frame, type GWall,
} from '../half-edge/GeodesicCircle.testutil';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
}, 120_000);

type Wall = GWall & { offSurface?: (p: Vector3) => number };

const WALLS: Array<{ make: (f: Frame) => Wall; solid: boolean; r: number; kind: 'hypar' | 'band' | 'other' }> = [
    { make: hyparSheet, solid: false, r: 0.8, kind: 'hypar' },
    { make: twistedQuad, solid: false, r: 0.9, kind: 'other' },
    { make: (f) => tiltedBand(f), solid: true, r: 1.5, kind: 'band' },
    { make: twistedTopBox, solid: true, r: 0.8, kind: 'other' },
];

const ofFace = (polys: readonly BspPolygon[], face: Face) => polys.filter((p) => p.sourceFace?.faceId === face.id);

function offWall(w: Wall, host: Face, p: Vector3): number {
    if (w.offSurface) return w.offSurface(p);
    return footOnWall(host, p)!.point.distanceTo(p);
}

function maxSag(w: Wall, host: Face, polys: readonly BspPolygon[]): number {
    let worst = 0;
    for (const { vertices: [a, b, c] } of polys) {
        for (const m of [
            a.clone().add(b).add(c).divideScalar(3), a.clone().add(b).multiplyScalar(0.5),
            b.clone().add(c).multiplyScalar(0.5), c.clone().add(a).multiplyScalar(0.5),
        ]) worst = Math.max(worst, offWall(w, host, m));
    }
    return worst;
}

const area = (polys: readonly BspPolygon[]) => polys.reduce((s, { vertices: [p, q, r] }) =>
    s + q.clone().sub(p).cross(r.clone().sub(p)).length() / 2, 0);

/** `∫∫ |S_u × S_v|` over the chart (8-point Gauss–Legendre, 16 × 16 panels). */
function chartArea(host: Face): number {
    const gx = [-0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
        0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
    const gw = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620,
        0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
    const P = 16;
    let total = 0;
    for (let i = 0; i < P; i++) for (let j = 0; j < P; j++) {
        for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) {
            const { su, sv } = chartPartials(host, (i + 0.5 * (gx[a] + 1)) / P, (j + 0.5 * (gx[b] + 1)) / P);
            total += gw[a] * gw[b] * su.cross(sv).length() / (4 * P * P);
        }
    }
    return total;
}

/**
 * Directed edges with no reverse partner, vertices keyed on a 1e-9 grid of
 * the wall's scale (the weld the existing gateway suites use), leaving out
 * those along `skip` (segments: an open sheet's own outline).
 */
function openDirected(polys: readonly BspPolygon[], scale: number, skip: Array<[Vector3, Vector3]> = []): number {
    const key = quantKey(scale);
    const at = new Map<string, Vector3>();
    const count = new Map<string, number>();
    for (const p of polys) {
        const k = p.vertices.map(key);
        p.vertices.forEach((v, i) => at.set(k[i], v));
        for (let i = 0; i < 3; i++) {
            const e = `${k[i]}>${k[(i + 1) % 3]}`;
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    const along = (m: Vector3) => skip.some(([a, b]) => {
        const ab = b.clone().sub(a);
        const t = m.clone().sub(a).dot(ab) / ab.lengthSq();
        return t > -1e-9 && t < 1 + 1e-9 && a.clone().addScaledVector(ab, t).distanceTo(m) < 1e-6 * scale;
    });
    let open = 0;
    for (const [e, n] of count) {
        const [a, b] = e.split('>');
        if (n === (count.get(`${b}>${a}`) ?? 0)) continue;
        if (!along(at.get(a)!.clone().add(at.get(b)!).multiplyScalar(0.5))) open++;
    }
    return open;
}

/** An open sheet's own outline, which {@link openDirected} leaves out. */
function outlineOf(w: GWall, solid: boolean): Array<[Vector3, Vector3]> {
    if (solid) return [];
    const ring = w.mesh.getFaceVertices(w.mesh.faces.get(w.host.id)!).map((v) => v.position.clone());
    return ring.map((a, i): [Vector3, Vector3] => [a, ring[(i + 1) % ring.length]]);
}

/**
 * The relative area a wall's chords may lose: chords at the wall's own
 * sag `1e-3 · size` cut about `8·sag·κ` off a doubly curved chart's area
 * (1 to 1.8 % on these walls, the same at every scale).
 */
const AREA_BAND = 25 * RENDER_DEVIATION_REL;

/**
 * What the gateway holds a wall to: the twist to the wall's own render
 * deviation (`deviationOfSurface`) by its rows, the rails' sagitta as its
 * columns can under the density cap
 * (65 samples a rail; rows at most every grid line). So the budget is the
 * render deviation, plus the capped rails' sagitta on the band between
 * circles of radius `5k` (`R·(1 − cos(π/64))`), and at building scale on
 * the hypar what its twist `|S_uv·n̂| ≤ 16k` per unit parameter leaves in
 * a 64 × 64 grid (`16k / (4·64²)`); then the rounding of the chart foot.
 */
function budget(w: GWall, f: Frame, kind: 'hypar' | 'band' | 'other'): number {
    const reach = w.mesh.getFaceVertices(w.host).reduce((m, v) => Math.max(m, v.position.length()), 0) + w.scale;
    const own = deviationOfSurface(w.host);
    const twist = kind === 'hypar' ? Math.max(own, (16 * f.k) / (4 * 64 * 64)) : own;
    const rails = kind === 'band' ? 5 * f.k * (1 - Math.cos(Math.PI / 64)) : 0;
    return (twist + rails) * 1.02 + 64 * reach * Number.EPSILON;
}

describe('the BSP gateway cuts a wall that does not unroll into rows', () => {
    for (const f of FRAMES) {
        for (const c of WALLS) {
            const name = c.make(f).name;

            it(`[${name}] the wall's polygons lie on it within the render deviation, with its area; the soup is sound`, () => {
                const w = c.make(f);
                const polys = tessellateMeshForBsp(w.mesh, 'A');
                const wall = ofFace(polys, w.host);
                expect(maxSag(w, w.host, wall)).toBeLessThan(budget(w, f, c.kind));
                expect(Math.abs(area(wall) / chartArea(w.host) - 1)).toBeLessThan(AREA_BAND);
                expect(openDirected(polys, w.scale, outlineOf(w, c.solid))).toBe(0);
                // T-junctions on the wall itself (the closure count above
                // covers the faces across it; a flat side's earcut leaves
                // slivers along its straight runs that lie within any
                // tolerance of an edge without being one).
                expect(tJunctions(wall, 1e-9 * w.scale)).toBe(0);
                // Each polygon's normal is the unit normal of its own plane,
                // wound with its vertices, and every one faces the same side
                // of the wall (`S_u × S_v` at the chart's nearest point).
                const sides = new Set<number>();
                wall.forEach((p, i) => {
                    const [a, b, q] = p.vertices;
                    const n = b.clone().sub(a).cross(q.clone().sub(a));
                    expect(n.normalize().dot(p.normal)).toBeGreaterThan(1 - 1e-9);
                    if (i % 17 !== 0) return;
                    const foot = footOnWall(w.host, a.clone().add(b).add(q).divideScalar(3))!;
                    const { su, sv } = chartPartials(w.host, foot.u, foot.v);
                    sides.add(Math.sign(su.cross(sv).dot(p.normal)));
                });
                expect(sides.size).toBe(1);
            }, 120_000);

            it(`[${name}] a circle on it: wall and disc lie on the wall, share the rim, and the soup closes`, () => {
                const w = c.make(f);
                const res = imprintDevelopedCircle(w.mesh, w.host, w.center, c.r * f.k);
                const host = w.mesh.faces.get(w.host.id)!;
                const polys = tessellateMeshForBsp(w.mesh, 'A');
                const wall = ofFace(polys, host);
                const disc = ofFace(polys, res.disc);
                expect(maxSag(w, host, wall)).toBeLessThan(budget(w, f, c.kind));
                expect(maxSag(w, host, disc)).toBeLessThan(budget(w, f, c.kind));
                // The hole is exactly the disc: wall + disc = the chart.
                expect(Math.abs((area(wall) + area(disc)) / chartArea(host) - 1)).toBeLessThan(1e-2);
                expect(openDirected(polys, w.scale, outlineOf(w, c.solid))).toBe(0);
                // The disc's rim is the wall's hole, point for point.
                expect(rimSharedBitwise(wall, disc, w.scale).missing).toBe(0);
                expect(tJunctions([...wall, ...disc], 1e-9 * w.scale)).toBe(0);
            }, 120_000);
        }
    }
});

describe('a Boolean on a wall that does not unroll stays clean', () => {
    for (const f of FRAMES) {
        it(`[${f.name}] a box with a twisted top, a block cut out of the raised corner`, () => {
            const w = twistedTopBox(f);
            const cutter = new HalfEdgeMesh();
            addCuboidShell(cutter, { min: new Vector3(2.5, 2.5, 2), max: new Vector3(5, 5, 6) });
            for (const v of cutter.vertices.values()) v.position.copy(place(f, v.position));
            const before = computeEulerPoincareCounts(w.mesh);
            const r = meshDifference(w.mesh, cutter);
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeEulerPoincareCounts(r.mesh).G).toBe(before.G);
        }, 120_000);
    }
});

describe('a flat face across a hole in a twisted wall meets the rows', () => {
    /** A 4 × 4 × 3 box whose corner (4, 4, 3) is lifted to 6: a top twisted
     * enough to be cut into rows in every frame. */
    function steepTop(f: Frame): { mesh: HalfEdgeMesh; host: Face } {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 3) });
        for (const v of mesh.vertices.values()) if (v.position.equals(new Vector3(4, 4, 3))) v.position.z = 6;
        for (const v of mesh.vertices.values()) v.position.copy(place(f, v.position));
        const host = [...mesh.faces.values()].find((x) => x.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, x))!;
        return { mesh, host };
    }
    for (const f of FRAMES) {
        it(`[${f.name}] a pocket in the twisted top: the top keeps its surface with the pocket's mouth as a hole, and the soup closes`, () => {
            const w = steepTop(f);
            const cutter = new HalfEdgeMesh();
            addCuboidShell(cutter, { min: new Vector3(1.2, 1.4, 1.5), max: new Vector3(2.9, 2.6, 9) });
            for (const v of cutter.vertices.values()) v.position.copy(place(f, v.position));
            const r = meshDifference(w.mesh, cutter, { refitCurvedFaces: true });
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            const top = [...r.mesh.faces.values()].find((x) => x.surface.kind === 'ruled' && x.innerLoops.length === 1);
            expect(top).toBeDefined();
            const polys = tessellateMeshForBsp(r.mesh, 'A');
            const wall = ofFace(polys, top!);
            const scale = 6 * f.k;
            // On the bilinear top, measured by Newton on the original top's chart.
            let worst = 0;
            for (const { vertices: [a, b, c] } of wall) {
                const m = a.clone().add(b).add(c).divideScalar(3);
                worst = Math.max(worst, footOnWall(w.host, m)!.point.distanceTo(m));
            }
            expect(worst).toBeLessThan(deviationOfSurface(top!) * 1.02 + 64 * (scale + f.offset.length()) * Number.EPSILON);
            // Each pocket wall's top edge carries the rim's row crossings.
            expect(openDirected(polys, scale)).toBe(0);
            expect(tJunctions(wall, 1e-9 * scale)).toBe(0);
        }, 120_000);
    }
});
