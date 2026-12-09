/**
 * ADR-002 Level 2b — apex collapse (`extrudeFace(face, d, out, 0)`) of a
 * circle, a circle split into two arcs, and a half-disk: the outline has
 * fewer than three corners, and the side over each curved edge is a cone
 * patch read off its rim and the apex (`RevolvePoleFaces.poleFaceSurface`),
 * as a revolved cone's tip is. A polygon outline still needs three
 * corners (`ApexCollapseExtrude.test.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { arcFromThreePoints } from '../math/ArcMath';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { openEdges, quantKey, tJunctions } from '../bsp/TessellationGateway.hostPatch.testutil';
import { loadKernel } from '../kernelLoad';

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;

interface Frame { name: string; s: number; map: (p: Vector3) => Vector3; dir: (v: Vector3) => Vector3 }
const rigid = (e: Euler, t: Vector3, s: number): Frame['map'] => {
    const q = new Quaternion().setFromEuler(e);
    return (p) => p.clone().multiplyScalar(s).applyQuaternion(q).add(t);
};
const rot = (e: Euler): Frame['dir'] => {
    const q = new Quaternion().setFromEuler(e);
    return (v) => v.clone().applyQuaternion(q);
};
const E1 = new Euler(0.7, -0.4, 1.1), E2 = new Euler(-0.3, 0.9, 2.2);
const FRAMES: Frame[] = [
    { name: 'axis-aligned', s: 1, map: (p) => p.clone(), dir: (v) => v.clone() },
    { name: 'rotated, off-origin', s: 1, map: rigid(E1, new Vector3(137.5, -62.25, 41.125), 1), dir: rot(E1) },
    { name: 'building scale, rotated, off-origin', s: 40, map: rigid(E2, new Vector3(-820, 1400, 260), 40), dir: rot(E2) },
];

/** Volume of the BSP soup (divergence theorem), and its watertightness. */
function soupVolume(mesh: HalfEdgeMesh, scale: number): number {
    const polys = tessellateMeshForBsp(mesh, 'A');
    expect(openEdges(polys, quantKey(scale))).toBe(0);
    expect(tJunctions(polys, 1e-9 * scale)).toBe(0);
    let v = 0;
    for (const p of polys) {
        const [a, b, c] = p.vertices;
        v += a.dot(new Vector3().crossVectors(b, c)) / 6;
    }
    return v;
}

function expectClosedValid(mesh: HalfEdgeMesh): void {
    expect(validateMesh(mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
    const m = new HalfEdgeMesh();
    m.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
    expect(validateMesh(m, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
}

/** The cone patches: `trimmed-rail` faces whose rail B is one point. */
function conePatches(mesh: HalfEdgeMesh): Face[] {
    return [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail'
        && f.surface.rails.railB.type === 'segment' && f.surface.rails.railB.a.equals(f.surface.rails.railB.b));
}

beforeAll(async () => { await loadKernel(); });

describe('ADR-002 Level 2b — a circle collapses to a cone', () => {
    for (const f of FRAMES) {
        const r = 2 * f.s, h = 3 * f.s;
        const c = f.map(new Vector3(0, 0, 0));
        const n = f.dir(new Vector3(0, 0, 1));

        it(`a free circle: a cone on its disc, the apex on the axis (${f.name})`, () => {
            const m = new HalfEdgeMesh();
            const { face } = m.makeCircleEdge(c, r, n);
            const out: { apexVertex?: Vertex } = {};
            m.extrudeFace(face, h, out, 0);
            expectClosedValid(m);
            expect(computeEulerPoincareCounts(m)).toMatchObject({ V: 2, E: 2, F: 2, H: 0 });
            expect(conePatches(m)).toHaveLength(1);
            const apex = out.apexVertex!.position;
            expect(Math.abs(apex.distanceTo(c) - h)).toBeLessThan(1e-9 * f.s);
            expect(Math.abs(Math.abs(apex.clone().sub(c).normalize().dot(n)) - 1)).toBeLessThan(1e-12);
            const want = Math.PI * r * r * h / 3;
            expect(Math.abs(Math.abs(soupVolume(m, f.s)) / want - 1)).toBeLessThan(0.01);
        });

        it(`a circle split into two arcs: two cone halves sharing the apex (${f.name})`, () => {
            const m = new HalfEdgeMesh();
            const { face } = m.makeCircleEdge(c, r, n);
            const seam = face.outerLoop!.vertex.position.clone();
            m.splitEdge(face.outerLoop!, c.clone().multiplyScalar(2).sub(seam));
            m.extrudeFace(m.faces.get(face.id)!, h, undefined, 0);
            expectClosedValid(m);
            expect(computeEulerPoincareCounts(m)).toMatchObject({ V: 3, E: 4, F: 3 });
            expect(conePatches(m)).toHaveLength(2);
            const want = Math.PI * r * r * h / 3;
            expect(Math.abs(Math.abs(soupVolume(m, f.s)) / want - 1)).toBeLessThan(0.01);
        });

        it(`a half-disk: a flat triangle over the chord, a half cone over the arc (${f.name})`, () => {
            const m = new HalfEdgeMesh();
            const p = (x: number, y: number) => f.map(new Vector3(x, y, 0));
            const v1 = m.addVertex(p(-2, 0)), v2 = m.addVertex(p(2, 0));
            m.makeFaceEdge(v1, v2);
            m.makeArcEdge(v1, v2, arcFromThreePoints(p(-2, 0), p(0, 2), p(2, 0)), false, true);
            const face = [...m.faces.values()][0];
            m.extrudeFace(face, h, undefined, 0);
            expectClosedValid(m);
            expect(conePatches(m)).toHaveLength(1);
            expect([...m.faces.values()].filter((x) => x.surface.kind === 'planar')).toHaveLength(2);
            // The apex sits over the half-disk's own pivot (the arc's
            // center), so the cone is half a right cone.
            const want = Math.PI * r * r * h / 6;
            expect(Math.abs(Math.abs(soupVolume(m, f.s)) / want - 1)).toBeLessThan(0.01);
        });

        it(`the top of a cylinder: a cone roof, one closed solid (${f.name})`, () => {
            const { mesh } = buildMonogonSolid({ center: c, axis: n, radius: r, height: h });
            const top = [...mesh.faces.values()].find((x) => x.surface.kind === 'planar'
                && x.outerLoop!.vertex.position.clone().sub(c).dot(n) > h / 2)!;
            mesh.extrudeFace(top, h, undefined, 0);
            expectClosedValid(mesh);
            expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 0 });
            expect(conePatches(mesh)).toHaveLength(1);
            const want = Math.PI * r * r * h * (1 + 1 / 3);
            expect(Math.abs(Math.abs(soupVolume(mesh, f.s)) / want - 1)).toBeLessThan(0.01);
        });
    }
});
