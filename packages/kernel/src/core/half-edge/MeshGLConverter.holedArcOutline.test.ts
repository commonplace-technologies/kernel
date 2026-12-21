/**
 * The composer soup of a FLAT face with a hole and an arc on its outline,
 * beside a holed curved wall, is watertight.
 *
 * A porch box through a cylinder's wall, welded to it, with a vertical
 * shaft cut through the porch outside the cylinder: the porch's top and
 * bottom are `planar` faces whose outer loop is `arc, line, line, line`
 * (the arc shared with the wall's hole rim) and which carry one hole each
 * (the shaft). The wall, holed where the porch goes through, splits its
 * hole rims at its grid columns when it is emitted, so some of the rim's
 * samples lie on the rim's CHORDS, and the flat face across the rim reads
 * the same samples. On the flat face's earcut-with-holes path, earcut
 * emitted a zero-area ear on three such collinear samples AND the
 * triangle across the chord, and the T-junction repair then split that
 * triangle at the middle sample as well: the face ran the rim's sub-edges
 * twice and the chord once, unmatched. Measured before the fix (found
 * 2026-10-14 extending a host test, which bakes the same
 * shape): 20 open directed edges axis-aligned, 33 tilted off-origin, 75 at
 * building scale, with `validateMesh` clean and the volume right.
 *
 * Built here with the BSP Boolean and the ADR-026 §G re-fit, as Solidify
 * builds it (weld, then cut). Three frames: axis-aligned; rotated, tilted
 * and off-origin; building scale, tilted and off-origin. The viewport fill
 * of the same face (`faceFillTriangles`) is checked against the face's
 * closed-form area, so a fill that covered the rim twice would show.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { faceFillTriangles } from './FaceFillTriangles';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadKernel } from '../kernelLoad';
import { meshDifference, meshUnion } from '../bsp/MeshBoolean';
import { localBox, monogonHost, openSoupEdges, type RefitHost } from '../bsp/TrimmedRailRefit.testutil';
import { renderDeviationFor } from './RenderDeviation';

beforeAll(async () => {
    await loadKernel();
    await loadDevelopedArcEvaluator();
}, 120_000);
// A curved Boolean at building scale is seconds on a quiet machine.
vi.setConfig({ testTimeout: 240_000 });

const CYLINDERS: { name: string; k: number; build: () => RefitHost }[] = [
    { name: 'axis-aligned', k: 1, build: () => monogonHost('cylinder', { radius: 5, height: 8 }) },
    {
        name: 'rotated, tilted and off-origin', k: 1,
        build: () => monogonHost('tilted', { radius: 5, height: 8, center: new Vector3(31, -17, 9), axis: new Vector3(1, 2, 3) }),
    },
    {
        name: 'building scale, tilted and off-origin', k: 10,
        build: () => monogonHost('building', { radius: 50, height: 80, center: new Vector3(310, -170, 90), axis: new Vector3(1, 2, 3) }),
    },
];

function ok(r: ReturnType<typeof meshUnion>): HalfEdgeMesh {
    if (!r.ok) throw new Error(`Boolean failed: ${JSON.stringify(r).slice(0, 300)}`);
    return r.mesh;
}

/** The planar faces with an arc on the outline and a hole. */
function holedArcFaces(mesh: HalfEdgeMesh): Face[] {
    return [...mesh.faces.values()].filter((f) =>
        f.surface.kind === 'planar'
        && f.innerLoops.length === 1
        && mesh.getFaceHalfEdges(f).some((he) => he.curve.type === 'arc'));
}

function area(flat: ArrayLike<number>, tris: ArrayLike<number> | null): number {
    let sum = 0;
    const n = tris ? tris.length : flat.length / 3;
    for (let t = 0; t + 2 < n; t += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => {
            const i = tris ? tris[t + k] : t + k;
            return new Vector3(flat[3 * i], flat[3 * i + 1], flat[3 * i + 2]);
        });
        sum += b.sub(a).cross(c.sub(a)).length() / 2;
    }
    return sum;
}

describe('a flat face with a hole and an arc on its outline, beside a holed wall: the soup is watertight', () => {
    for (const c of CYLINDERS) {
        it(c.name, () => {
            const host = c.build();
            const k = c.k;
            const porch = localBox(host, new Vector3(-1, 3, 3).multiplyScalar(k), new Vector3(1, 7, 5).multiplyScalar(k));
            const shaft = localBox(host, new Vector3(-0.5, 5.75, 2).multiplyScalar(k), new Vector3(0.5, 6.5, 6).multiplyScalar(k));
            const opts = { refitCurvedFaces: true };
            const mesh = ok(meshDifference(ok(meshUnion(host.mesh, porch, opts)), shaft, opts));

            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const ep = computeEulerPoincareCounts(mesh);
            expect(`V${ep.V} E${ep.E} F${ep.F} H${ep.H} C${ep.C} G${ep.G}`).toBe('V18 E27 F12 H3 C1 G1');
            const faces = holedArcFaces(mesh);
            expect(faces).toHaveLength(2);
            for (const f of faces) {
                expect(mesh.getFaceHalfEdges(f).map((he) => he.curve.type).sort()).toEqual(['arc', 'line', 'line', 'line']);
            }

            expect(openSoupEdges(mesh)).toBe(0);

            // Each face, as the soup and as the viewport fill it, covers its
            // own area once: the porch's 2 × 4 less the disc's part
            // (∫₋₁¹ √(25 − x²) − 3 dx) and the shaft's 1 × 0.75. The arc
            // bulges into the face, so its chords add at most a sagitta
            // (the render deviation of its radius 5) along its length (≈ 2).
            const disc = (x: number) => (x * Math.sqrt(25 - x * x) + 25 * Math.asin(x / 5)) / 2;
            const want = (8 - (disc(1) - disc(-1) - 6) - 0.75) * k * k;
            const chords = 2.1 * k * renderDeviationFor(5 * k);
            const ids = new Map(faces.map((f, i) => [f.id, i + 1]));
            const soup = halfEdgeToMeshGL(mesh, 0, undefined, ids);
            for (const f of faces) {
                const own: number[] = [];
                for (let t = 0; t < soup.faceID!.length; t++) {
                    if (soup.faceID![t] === ids.get(f.id)) own.push(soup.triVerts[3 * t], soup.triVerts[3 * t + 1], soup.triVerts[3 * t + 2]);
                }
                const soupArea = area(soup.vertProperties, own);
                expect(soupArea).toBeGreaterThan(want - 1e-9 * want);
                expect(soupArea - want).toBeLessThan(chords);

                const fill = faceFillTriangles(mesh, f);
                expect(fill).not.toBeNull();
                const fillArea = area(fill!, null);
                expect(fillArea).toBeGreaterThan(want - 1e-9 * want);
                expect(fillArea - want).toBeLessThan(chords);
            }
        });
    }
});
