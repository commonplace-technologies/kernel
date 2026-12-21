/**
 * A mirror turns every face kind inside out, each
 * with its parameter domain reflected in `v` (`MirrorPlacement`).
 *
 * Ground truth as in `MirrorPlacement.test.ts`: the mirrored solid
 * validates closed, has the source's Euler counts and `|det|` times its
 * volume on the positive side, and its render soup encloses the same
 * volume (a face turned the wrong way subtracts its share twice).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from '../math/linear';

import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import { buildMonogonSolid, attachDecal } from './DevelopedArcTrim.testutil';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { canMirror } from './MirrorPlacement';
import { meshDifference } from '../bsp/MeshBoolean';
import { bicubicDomeBox, nurbsDomeBox, tangentDevelopableBox, FRAMES } from '../bsp/GridSolids.testutil';
import { placeMeshForCompose } from '../scene/PlaceMesh';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { loadHostPatchImpl } from './HostPatchCore';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { cylinderWall, surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadHostPatchImpl(); });

const FLIP = new Matrix4().makeScale(-1, 1, 1);
/** A mirror that is a similarity: a flip, a rotation, a uniform scale and a translation. */
const SIMILAR = new Matrix4().compose(
    new Vector3(5, -3, 2),
    new Quaternion().setFromEuler(new Euler(0.4, 0.2, -0.9)),
    new Vector3(-1.3, 1.3, 1.3),
);
/** A mirror with an uneven scale. */
const HARD = new Matrix4().compose(
    new Vector3(5, -3, 2),
    new Quaternion().setFromEuler(new Euler(0.4, 0.2, -0.9)),
    new Vector3(-1.5, 0.7, 1.2),
);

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

/** The face kinds and edge curve types of `m`. */
const kinds = (m: HalfEdgeMesh): Set<string> => new Set([
    ...[...m.faces.values()].map((f) => f.surface.kind),
    ...[...m.halfEdges.values()].map((h) => h.curve.type),
]);

interface Fixture { name: string; kind: string; build: () => HalfEdgeMesh; maps: [string, Matrix4][] }

const ALL: [string, Matrix4][] = [['a flip in x', FLIP], ['a mirror similarity', SIMILAR], ['a mirror with an uneven scale', HARD]];
const SIMILARITIES: [string, Matrix4][] = [['a flip in x', FLIP], ['a mirror similarity', SIMILAR]];

const FIXTURES: Fixture[] = [
    { name: 'a box with a bicubic dome', kind: 'rational-bezier-bicubic-patch', build: () => bicubicDomeBox(FRAMES[0]).mesh, maps: ALL },
    { name: 'a box with a rational bicubic dome', kind: 'rational-bezier-bicubic-patch', build: () => bicubicDomeBox(FRAMES[0], true).mesh, maps: ALL },
    { name: 'a box with a NURBS dome', kind: 'nurbs-surface-bicubic', build: () => nurbsDomeBox(FRAMES[0]).mesh, maps: ALL },
    { name: 'a box with a tangent-developable top', kind: 'tangent-developable', build: () => tangentDevelopableBox(FRAMES[0]).mesh, maps: ALL },
    {
        name: 'a cylinder notched under the re-fit', kind: 'trimmed-rail', maps: ALL,
        build: () => {
            const a = buildMonogonSolid({ radius: 5, height: 8 }).mesh;
            const box = new HalfEdgeMesh();
            addCuboidShell(box, { min: new Vector3(-1, 3, 3), max: new Vector3(1, 7, 10) });
            const r = meshDifference(a, box, { refitCurvedFaces: true });
            if (!r.ok) throw new Error('fixture');
            return r.mesh;
        },
    },
    {
        name: 'a bicubic dome box notched under the re-fit', kind: 'trimmed-patch', maps: ALL,
        build: () => {
            const s = bicubicDomeBox(FRAMES[0]);
            const box = new HalfEdgeMesh();
            const c = s.map(new Vector3(0, 0, 0));
            addCuboidShell(box, { min: c.clone().add(new Vector3(-1, -1, -20)), max: c.clone().add(new Vector3(1, 1, 20)) });
            const r = meshDifference(s.mesh, box, { refitCurvedFaces: true });
            if (!r.ok) throw new Error('fixture');
            return r.mesh;
        },
    },
    {
        name: 'a cylinder with a circle drawn on its wall', kind: 'surface-trim', maps: SIMILARITIES,
        build: () => {
            const { mesh, wall } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0.3, -0.5, 0.8).normalize(), radius: 3, height: 5 });
            attachDecal(mesh, wall, { center: [0.3, 0.4], radius: 0.6 });
            return mesh;
        },
    },
    {
        name: 'a cylinder with a circle raised off its wall', kind: 'host-patch', maps: SIMILARITIES,
        build: () => {
            const { mesh, wall } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0.3, -0.5, 0.8).normalize(), radius: 3, height: 5 });
            const { disc } = imprintDevelopedCircle(mesh, wall, [0.3, 0.4], 0.6);
            const out: { topFace?: Face } = {};
            mesh.extrudeFace(disc, 0.4, out);
            return mesh;
        },
    },
    {
        name: 'a cylinder with a window pane drawn on its wall', kind: 'host-patch', maps: ALL,
        build: () => {
            // The Line tool's window: four crossings re-tagged `uv-line`, the pane a `host-patch`.
            const { mesh, host } = cylinderWall('m', 5, 8);
            const corners = [[0.125, 0.2], [0.375, 0.2], [0.375, 0.55], [0.125, 0.55]].map(([u, v]) => mesh.addVertex(surfaceAt(host, u, v)));
            const drawn: HalfEdge[] = [];
            for (let i = 0; i < 4; i++) {
                const segs = sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4]);
                for (const seg of segs) retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(host.id)!);
                drawn.push(...segs);
            }
            const pane = [...mesh.faces.values()].find((f) => f.id !== host.id
                && mesh.getFaceHalfEdges(f).some((h) => drawn.includes(h) || drawn.includes(h.twin!)))!;
            pane.surface = { kind: 'host-patch', hostFaceId: host.id, offset: 0 };
            return mesh;
        },
    },
];

describe('a mirror remaps every face kind', () => {
    for (const f of FIXTURES) {
        for (const [mapName, M] of f.maps) {
            it(`${f.name} under ${mapName}: closed, outward, |det| times the volume, the kind kept`, () => {
                const src = f.build();
                expect(kinds(src).has(f.kind)).toBe(true);
                expect(validateMesh(src, '+1', { expectClosed: true })).toEqual([]);
                expect(canMirror(src)).toBe(true);
                const placed = placeMeshForCompose(src, M);
                expect(kinds(placed).has(f.kind)).toBe(true);
                expect(validateMesh(placed, '+1', { expectClosed: true })).toEqual([]);
                expect(computeEulerPoincareCounts(placed)).toEqual(computeEulerPoincareCounts(src));
                const want = Math.abs(M.determinant()) * computeSignedVolume(src);
                const v = computeSignedVolume(placed);
                expect(v).toBeGreaterThan(0);
                expect(Math.abs(v - want)).toBeLessThanOrEqual(2e-3 * want);
                expect(Math.abs(soupVolume(placed) - v)).toBeLessThanOrEqual(2e-3 * want);
                // Survives save and load.
                const again = new HalfEdgeMesh();
                again.fromJSON(placed.toJSON());
                expect(validateMesh(again, '+1', { expectClosed: true })).toEqual([]);
            });
        }
    }

    it('a circle on a wall under a mirror that also stretches it is refused, the source untouched', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 3, height: 5 });
        attachDecal(mesh, wall, { center: [0.3, 0.4], radius: 0.6 });
        const before = JSON.stringify(mesh.toJSON());
        expect(() => placeMeshForCompose(mesh, HARD)).toThrow(/mirrored with a stretch/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
