/**
 * NIST CTC 05's holed plates: the flat fill faces the way the outer loop
 * runs.
 *
 * Two of the part's flat faces have seven corners round a loop of arcs
 * and five holes. The corner polygon (the chords between the seven
 * corners) winds against the loop itself, because the arcs outweigh the
 * chords, so Newell on the corners gave the plane's other side and both
 * the viewport (`emitViewportFaceFill`) and `faceFillTriangles` wound the
 * plate's triangles, and shaded them, from behind. The side is now the
 * dense outer loop's (`flatFillNormal`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Vector3 } from '../math/linear';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import './CurvedSurfaceBuilders';
import { faceFillTriangles } from './FaceFillTriangles';
import { tessellateFaceBoundaryAllLoops } from './EdgeTessellation';
import { emitViewportFaceFill, resolveHostPatchViewportFill, type FaceColorContext } from './ViewportFill';
import { meshOf } from './ModelTable';

/** The corpus files kept in the repository (`test-models/cases/files`). */
const REPO_FILES = 'test-models/cases/files';

/** Vector area of a closed polyline. */
function loopArea(pts: readonly Vector3[]): Vector3 {
    const v = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        v.x += a.y * b.z - a.z * b.y;
        v.y += a.z * b.x - a.x * b.z;
        v.z += a.x * b.y - a.y * b.x;
    }
    return v.multiplyScalar(0.5);
}

/** Vector area of flat triangles, three numbers a corner. */
function fillArea(tris: readonly number[]): Vector3 {
    const v = new Vector3();
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let i = 0; i + 8 < tris.length; i += 9) {
        a.fromArray(tris, i); b.fromArray(tris, i + 3).sub(a); c.fromArray(tris, i + 6).sub(a);
        v.add(b.cross(c).multiplyScalar(0.5));
    }
    return v;
}

/** The viewport's fill, face id → its triangles and their normals. */
function viewport(mesh: HalfEdgeMesh): Map<string, { positions: number[]; normals: number[] }> {
    const sinks = {
        facePositions: [] as number[],
        faceNormals: [] as number[],
        colorContexts: [] as FaceColorContext[],
        rulingPositions: [] as Vector3[],
        idToIndex: new Map(),
    };
    emitViewportFaceFill(mesh, {
        isCurvatureOn: false,
        isFaceDebugOn: false,
        smoothNormalByFaceVertex: new Map(),
        hostPatchFill: resolveHostPatchViewportFill(mesh).fill,
    }, sinks);
    const faces = new Map<string, { positions: number[]; normals: number[] }>();
    let at = 0;
    for (const c of sinks.colorContexts) {
        const span = [3 * at, 3 * (at + c.triangleVertexCount)] as const;
        faces.set(c.face.id, { positions: sinks.facePositions.slice(...span), normals: sinks.faceNormals.slice(...span) });
        at += c.triangleVertexCount;
    }
    return faces;
}

/** Each holed flat face of the file's meshes, with its mesh. */
let holedFlat: { mesh: HalfEdgeMesh; face: Face }[];

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]);
    const file = 'public/nist/nist_ctc_05_asme1_rd.stp';
    const r = await readStepBodies(new Uint8Array(readFileSync(`${REPO_FILES}/${file}`)));
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    const meshes = r.bodies.map((b) => meshOf(b.model));
    holedFlat = meshes.flatMap((mesh) => [...mesh.faces.values()]
        .filter((face) => face.surface.kind === 'planar' && face.innerLoops.length > 0)
        .map((face) => ({ mesh, face })));
}, 300_000);

describe('NIST CTC 05 holed flat faces', () => {
    it('include the two seven-corner plates with five holes whose corner polygon winds against the loop', () => {
        const plates = holedFlat.filter(({ face }) => face.innerLoops.length === 5);
        expect(plates.length).toBe(2);
        for (const { mesh, face } of plates) {
            expect(mesh.getFaceVertices(face).length).toBe(7);
            const outer = loopArea(tessellateFaceBoundaryAllLoops(mesh, face).outer.points);
            expect(mesh.computePathNormal(mesh.getFaceVertices(face)).dot(outer)).toBeLessThan(0);
        }
    });

    it('faceFillTriangles fills each one facing the way its outer loop runs', () => {
        const back: string[] = [];
        for (const { mesh, face: f } of holedFlat) {
            const tris = faceFillTriangles(mesh, f);
            expect(tris, f.id).not.toBeNull();
            const outer = loopArea(tessellateFaceBoundaryAllLoops(mesh, f).outer.points);
            if (fillArea(tris!).dot(outer) <= 0) back.push(`${f.id} (${f.innerLoops.length} holes)`);
        }
        expect(back).toEqual([]);
    });

    it('the viewport fills and shades each one facing the way its outer loop runs', () => {
        const fills = new Map<HalfEdgeMesh, ReturnType<typeof viewport>>();
        const back: string[] = [];
        for (const { mesh, face: f } of holedFlat) {
            if (!fills.has(mesh)) fills.set(mesh, viewport(mesh));
            const fill = fills.get(mesh)!.get(f.id);
            expect(fill, f.id).toBeDefined();
            const outer = loopArea(tessellateFaceBoundaryAllLoops(mesh, f).outer.points);
            const n = new Vector3();
            for (let i = 0; i + 2 < fill!.normals.length; i += 3) n.add(new Vector3().fromArray(fill!.normals, i));
            if (fillArea(fill!.positions).dot(outer) <= 0 || n.dot(outer) <= 0) back.push(`${f.id} (${f.innerLoops.length} holes)`);
        }
        expect(back).toEqual([]);
    });
});
