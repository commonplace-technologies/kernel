/**
 * ADR-107 Q9 follow-up — a mesh placed under a MIRROR is the carry plus a
 * re-winding of every shell (`MirrorPlacement`).
 *
 * Ground truth is independent of the code under test: a mirrored solid has
 * the source's volume times `|det|`, on the POSITIVE side (rule 10 of the
 * validator reads the sign), and its render soup encloses the same volume
 * (a face turned the wrong way would subtract from it). Two maps: a plain
 * flip in x, and a flip with an uneven scale, a rotation and a translation.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from '../math/linear';

import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { normalAt, resolveRailBFlip } from './RuledSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { hasRails } from './FaceSurface';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { canMirror, mirrorPieceRefusal, reversesOrientation } from './MirrorPlacement';
import { digonHost } from '../bsp/TrimmedRailRefit.testutil';
import { meshDifference } from '../bsp/MeshBoolean';
import { placeMeshForCompose } from '../scene/PlaceMesh';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const FLIP = new Matrix4().makeScale(-1, 1, 1);
const HARD = new Matrix4().compose(
    new Vector3(5, -3, 2),
    new Quaternion().setFromEuler(new Euler(0.4, 0.2, -0.9)),
    new Vector3(-1.5, 0.7, 1.2),
);
const DET = (m: Matrix4) => Math.abs(m.determinant());
const MAPS: [string, Matrix4][] = [['a flip in x', FLIP], ['a flip, an uneven scale, a rotation and a translation', HARD]];

/** Signed volume of the render soup (the compose converter's triangles). */
function soupVolume(mesh: HalfEdgeMesh): number {
    const g = halfEdgeToMeshGL(mesh, 0);
    const p = g.vertProperties, np = g.numProp, t = g.triVerts;
    let v = 0;
    for (let i = 0; i < t.length; i += 3) {
        const a = t[i] * np, b = t[i + 1] * np, c = t[i + 2] * np;
        v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
            - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
            + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    }
    return v;
}

interface Fixture { name: string; build: () => HalfEdgeMesh; volume: number; inscribed: boolean }

const FIXTURES: Fixture[] = [
    {
        name: 'a cuboid', inscribed: false, volume: 30,
        build: () => { const m = new HalfEdgeMesh(); addCuboidShell(m, { min: new Vector3(1, 2, 3), max: new Vector3(4, 4, 8) }); return m; },
    },
    {
        name: 'a pentagon prism', inscribed: false, volume: (4 * 3 + 0.5 * 4 * 2) * 2,
        build: () => {
            const m = new HalfEdgeMesh();
            addPolygonPrismShell(m, [new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4, 3, 0), new Vector3(2, 5, 0), new Vector3(0, 3, 0)], 2);
            return m;
        },
    },
    {
        name: 'a tilted off-origin cylinder (one wall, two caps)', inscribed: true, volume: Math.PI * 9 * 5,
        build: () => buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0.3, -0.5, 0.8).normalize(), radius: 3, height: 5 }).mesh,
    },
    {
        name: 'a frustum', inscribed: true, volume: (Math.PI * 5 / 3) * (9 + 5.4 + 3.24),
        build: () => buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0.3, -0.5, 0.8).normalize(), radius: 3, height: 5, scale: 0.6 }).mesh,
    },
    {
        name: 'a cylinder whose wall is two half-turn bands', inscribed: true, volume: Math.PI * 25 * 8,
        build: () => digonHost(5, 8).mesh,
    },
    {
        name: 'a box drilled through (faces with inner loops)', inscribed: false, volume: 64 - 4,
        build: () => {
            const a = new HalfEdgeMesh(); addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
            const b = new HalfEdgeMesh(); addCuboidShell(b, { min: new Vector3(1, 1, -1), max: new Vector3(2, 2, 5) });
            const r = meshDifference(a, b);
            if (!r.ok) throw new Error('fixture');
            return r.mesh;
        },
    },
];

describe('a mirrored mesh is the carry plus a re-winding (ADR-107 Q9)', () => {
    for (const [mapName, M] of MAPS) {
        for (const f of FIXTURES) {
            it(`${f.name} under ${mapName}: closed, outward, |det| times the volume`, () => {
                const src = f.build();
                expect(canMirror(src)).toBe(true);
                expect(reversesOrientation(M)).toBe(true);
                const placed = placeMeshForCompose(src, M);
                expect(validateMesh(placed, '+1', { expectClosed: true })).toEqual([]);
                expect(computeEulerPoincareCounts(placed)).toEqual(computeEulerPoincareCounts(src));

                const exact = DET(M) * f.volume;
                const v = computeSignedVolume(placed);
                const tol = f.inscribed ? 6e-3 : 1e-9;
                expect(v).toBeGreaterThan(0);
                expect(Math.abs(v - exact)).toBeLessThanOrEqual(tol * exact);
                // The soup encloses the same: no face is turned the wrong way.
                // (The volume is the faces' own surfaces; the soup's
                // triangles are inscribed, inside by their chords.)
                expect(Math.abs(soupVolume(placed) - v)).toBeLessThanOrEqual((f.inscribed ? 6e-3 : 1e-6) * exact);
                // The source is untouched.
                expect(computeSignedVolume(src)).toBeGreaterThan(0);
            });
        }
    }

    it('the analytic normal of a mirrored wall points OUT of the solid (the rails swap names)', () => {
        const center = new Vector3(1, 2, 3);
        const axis = new Vector3(0.3, -0.5, 0.8).normalize();
        for (const [, M] of MAPS) {
            const { mesh } = buildMonogonSolid({ center, axis, radius: 3, height: 5 });
            const placed = placeMeshForCompose(mesh, M);
            const wall = [...placed.faces.values()].find((f) => hasRails(f.surface) && f.surface.railA.curve.type !== 'line')!;
            if (!hasRails(wall.surface)) throw new Error('no wall');
            // The mirrored axis: the image of the source axis.
            const lin = M.clone().setPosition(0, 0, 0);
            const a0 = center.clone().applyMatrix4(M);
            const dir = axis.clone().applyMatrix4(lin).normalize();
            const flip = resolveRailBFlip(wall.surface.railA, wall.surface.railB);
            for (const u of [0.1, 0.35, 0.6, 0.9]) {
                for (const v of [0.2, 0.5, 0.8]) {
                    const pa = sampleHalfEdgeAtParameters(wall.surface.railA, [u])[0];
                    const pb = sampleHalfEdgeAtParameters(wall.surface.railB, [flip ? 1 - u : u])[0];
                    const q = pa.multiplyScalar(1 - v).addScaledVector(pb, v);
                    const off = q.clone().sub(a0);
                    off.addScaledVector(dir, -off.dot(dir));
                    expect(normalAt(placed, wall, u, v).dot(off)).toBeGreaterThan(0);
                }
            }
        }
    });

    it('mirroring twice gives the source back (a flip and a flip are a rotation)', () => {
        const src = FIXTURES[2].build();
        const twice = placeMeshForCompose(placeMeshForCompose(src, FLIP), FLIP);
        expect(validateMesh(twice, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(twice)).toBeCloseTo(computeSignedVolume(src), 9);
        const a = [...src.vertices.values()].map((v) => v.position.toArray());
        const b = [...twice.vertices.values()].map((v) => v.position.toArray());
        for (let i = 0; i < a.length; i++) for (let k = 0; k < 3; k++) expect(b[i][k]).toBeCloseTo(a[i][k], 9);
    });

    it('survives save and load (the rails are the same half-edges, swapped)', () => {
        const placed = placeMeshForCompose(FIXTURES[2].build(), HARD);
        const again = new HalfEdgeMesh();
        again.fromJSON(placed.toJSON());
        expect(validateMesh(again, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(again)).toBeCloseTo(computeSignedVolume(placed), 9);
    });
});

describe('a mirror turns over open pieces too', () => {
    it('a mesh with loose geometry or an open face can be mirrored, and places valid', () => {
        const open = new HalfEdgeMesh();
        addCuboidShell(open, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        open.deleteEntities(new Set([open.faces.keys().next().value!]));
        expect(canMirror(open)).toBe(true);
        const wire = new HalfEdgeMesh();
        addCuboidShell(wire, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        wire.makeFaceEdge(wire.addVertex(new Vector3(5, 5, 5)), wire.addVertex(new Vector3(6, 5, 5)));
        expect(canMirror(wire)).toBe(true);
        for (const [mesh, closed] of [[open, false], [wire, false]] as const) {
            const placed = placeMeshForCompose(mesh, HARD);
            expect(validateMesh(placed, '+1', { expectClosed: closed })).toEqual([]);
        }
    });

    it('a piece that is not whole is refused', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const face = mesh.faces.values().next().value!;
        expect(mirrorPieceRefusal(mesh, new Set(mesh.getFaceVertices(face).map((v) => v.id)))).toBe('partial');
        expect(mirrorPieceRefusal(mesh, new Set(mesh.vertices.keys()))).toBeNull();
    });
});
