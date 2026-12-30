/**
 * A flat face pushed in past walls that a file gives as triangles (Thingi10K
 * 138253: a pierced arch, its top pushed down). Here an arch of flat strips,
 * its strips on the two sides ending a hair apart in height, with pockets cut
 * in them, every face but the top left in triangles. A push down takes all
 * that stands above the level it stops at, whose volume is read off the
 * part's own surface.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { composeAssemblySyncIfReady } from '../half-edge/LiveComposer';
import { halfEdgeToMeshGL, meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { planFaceExtend } from './OffsetPlanExecution';
import { frustumSolid, slideFrustum } from './OffsetPastEvent';

const TOP = 10;
/** Half the arch in `(x, z)`, from its top down. */
const SIDE: ReadonlyArray<readonly [number, number]> = [[2, TOP], [7, 9.5], [12, 8.5], [17, 7], [21, 5], [25, 2.5], [27, 0], [27, -3]];
/** A pocket's outline: its roof meets the strip from 5 to 2.5 at 3.5, and it goes on down past the next. */
const POCKET: ReadonlyArray<readonly [number, number]> = [[23.4, 3.5], [40, 3.5], [40, -1], [20, -1]];

/** The bore through the arch, along y. */
const BORE: ReadonlyArray<readonly [number, number]> = Array.from({ length: 12 }, (_, i) => [8 * Math.cos((i * Math.PI) / 6), -6 + 8 * Math.sin((i * Math.PI) / 6)] as const).filter(([, z]) => z > -3).concat([[-7, -4], [7, -4]]);

/** Turned about y and rounded to the five decimals of a file. */
const TURN = 0.58, UP = new Vector3(Math.sin(TURN), 0, Math.cos(TURN));
const filed = (x: number, y: number, z: number): number[] =>
    [x * Math.cos(TURN) + z * Math.sin(TURN), y, z * Math.cos(TURN) - x * Math.sin(TURN)].map((c) => Math.round(c * 1e5) / 1e5);

function prism(outline: ReadonlyArray<readonly [number, number]>, from: number, to: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, outline.map(([x, z]) => new Vector3(x, from, z)), to - from);
    return mesh;
}

/** The arch, 20 deep along y, its left strips `lift` higher than the right ones, `pockets` cut in from `a` to `b` along y, on the left where those are negative. */
function arch(lift: number, pockets: ReadonlyArray<readonly [number, number]>, bored = true): { mesh: HalfEdgeMesh; top: Face } {
    const left = SIDE.map(([x, z]) => [-x, z === TOP || z === -3 ? z : z + lift] as const);
    const block = prism([...SIDE, ...left.reverse()], 0, 20);
    const cut = composeAssemblySyncIfReady([block], [...(bored ? [{ mesh: prism(BORE, -1, 21) }] : []), ...pockets.map(([a, b]) => ({ mesh: prism(a < 0 ? POCKET.map(([x, z]) => [-x, z + lift] as const).reverse() : POCKET, Math.abs(a), Math.abs(b)) }))])!.mesh;
    const faces = [...cut.faces.values()];
    const soup = halfEdgeToMeshGL(cut, 1, undefined, new Map(faces.map((f, i) => [f.id, i])));
    // A strip with more than its own four corners stays in triangles.
    const whole = faces.map((f) => cut.getFaceVertices(f, 'outer').length === 4 || Math.abs(flatFaceNormal(cut, f)!.normalize().y) > 0.5);
    const groups = Uint32Array.from({ length: soup.triVerts.length / 3 }, (_, t) => (whole[soup.faceID![t]] ? soup.faceID![t] : faces.length + t));
    const at = Array.from({ length: soup.vertProperties.length / soup.numProp }, (_, k) => filed(soup.vertProperties[k * soup.numProp], soup.vertProperties[k * soup.numProp + 1], soup.vertProperties[k * soup.numProp + 2]));
    const mesh = meshGLToHalfEdge({ numProp: 3, vertProperties: new Float64Array(at.flat()), triVerts: soup.triVerts }, { mergeCoplanar: true, mergeWithin: groups });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.dot(UP) - TOP) < 1e-4))!;
    return { mesh, top };
}

/** How much of `mesh`, all its faces triangles or convex, stands above `level`: the height over it, summed over the surface. */
function volumeAbove(mesh: HalfEdgeMesh, level: number): number {
    let sum = 0;
    for (const face of mesh.faces.values()) {
        const ring = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
        const over: Vector3[] = ring.flatMap((p, i) => {
            const q = ring[(i + 1) % ring.length], [h, k] = [p, q].map((c) => c.dot(UP) - level);
            return [...(h >= 0 ? [p] : []), ...(h * k < 0 ? [p.clone().lerp(q, h / (h - k))] : [])];
        });
        for (let i = 1; i + 1 < over.length; i++) {
            const area = over[i].clone().sub(over[0]).cross(over[i + 1].clone().sub(over[0])).dot(UP) / 2;
            sum += area * (over[0].clone().add(over[i]).add(over[i + 1]).dot(UP) - 3 * level) / 3;
        }
    }
    return sum;
}

beforeAll(async () => { await loadKernel(); });

describe('a face pushed past walls in triangles', () => {
    // Under each strip's end, and at levels through the pockets.
    const depths = [0.3, 1, 2, 4, 5.5, 6.4, 6.6, 7, 7.4, 7.51, 7.6, 8.5, 9.9, 10.1, 10.9, 11.5];
    for (const [name, lift, pockets] of [
        ['level strips', 0, []],
        ['strips a hair apart', 2e-5, []],
        ['one pocket', 0, [[4, 7]]],
        ['two pockets, strips a hair apart', 2e-5, [[4, 7], [10, 13]]],
        ['pockets on both sides, strips a hair apart', 2e-5, [[4, 7], [10, 13], [-5, -9]]],
    ] as const) {
        it.each(depths)(`${name}: %s down`, async (depth) => {
            const { mesh, top } = arch(lift, pockets);
            const before = computeSignedVolume(mesh), removed = volumeAbove(mesh, TOP - depth);
            const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: top.id, distance: -depth });
            expect(r.ok ? 'built' : r.error.message).toBe('built');
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(Math.abs(before - computeSignedVolume(mesh) - removed)).toBeLessThan(1e-5 * before);
        });
        // The strips' planes go on over the mouths of the pockets: what the push sweeps is the arch without them.
        it.each(depths)(`${name}: what is swept %s down`, (depth) => {
            const { mesh, top } = arch(lift, pockets), swept = volumeAbove(arch(lift, [], false).mesh, TOP - depth);
            const frustum = slideFrustum(mesh, top, planFaceExtend(mesh, top), -depth);
            const solid = frustum && frustumSolid(frustum, -depth);
            expect(solid && Math.abs(Math.abs(computeSignedVolume(solid)) - swept) / computeSignedVolume(mesh)).toBeLessThan(1e-5);
        });
    }
});

describe('a rounded end of flat strips from a file, the strips either side of the pushed one ending a hair apart in height', () => {
    // The end of Thingi10K 99908 as the file has it: at 0.434669 and 0.434745 in, then 1.284935 and 1.285027.
    const END: ReadonlyArray<readonly [number, number]> = [[-50, -63.6073], [-66.3555, -63.6073], [-67.0274, -64.4081], [-68.0088, -66.2539], [-68.5851, -68.2635],
        [-68.7309, -70.349], [-68.4399, -72.4192], [-67.7249, -74.3837], [-66.6171, -76.1566], [-65.1649, -77.6604], [-50, -77.6604]];
    it.each([0.3, 0.43472, 0.6, 1.28498, 1.5, 2.2, 3, 8])('pushed in by %s', async (depth) => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, END.map(([x, y]) => new Vector3(x, y, 0)), 5);
        const [a, b] = [END[4], END[5]].map(([x, y]) => new Vector3(x, y, 0));
        const n = a.clone().sub(b).cross(new Vector3(0, 0, 1)).normalize().multiplyScalar(-1);
        const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.clone().sub(a).dot(n)) < 1e-6))!;
        // What lies above the level, seen along z.
        const over = END.flatMap((p, i) => {
            const q = END[(i + 1) % END.length], [u, v] = [p, q].map(([x, y]) => new Vector3(x, y, 0)), [h, k] = [u, v].map((c) => c.clone().sub(a).dot(n) + depth);
            return [...(h >= 0 ? [u] : []), ...(h * k < 0 ? [u.clone().lerp(v, h / (h - k))] : [])];
        });
        const area = Math.abs(over.reduce((s, p, i) => s + p.clone().cross(over[(i + 1) % over.length]).z, 0)) / 2, before = computeSignedVolume(mesh);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance: -depth });
        expect(r.ok ? 'built' : r.error.message).toBe('built');
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
        expect(Math.abs(before - computeSignedVolume(mesh) - 5 * area)).toBeLessThan(1e-3);
    });
});
