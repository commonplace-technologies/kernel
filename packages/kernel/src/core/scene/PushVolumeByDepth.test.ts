/**
 * One face pushed to several depths: the volume follows from the shape at
 * every one of them, past each event of the slide as before it. Each part here
 * is the plain form of one where it jumped (ABC 00068728, Thingi10K 58877).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCuboidShell, addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Box3, Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { arcJSON } from './RoundPart';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

const LINE: EdgeCurveJSON = { type: 'line' };
const UP = new Vector3(0, 0, 1);

/** The prism `high` on an outline of corners, each with the center and turn of the arc to the next, if it is one. */
function prism(outline: readonly (readonly [number, number, (readonly [x: number, y: number, turn: 1 | -1])?])[], high: number, from = 0): HalfEdgeMesh {
    const at = outline.map(([x, y]) => new Vector3(x, y, from)), mesh = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(mesh, at, outline.map(([, , arc], i) => (arc ? arcJSON(new Vector3(arc[0], arc[1], from), UP, at[i], at[(i + 1) % at.length], arc[2]) : LINE)), high);
    return mesh;
}

function subtract(a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh {
    const cut = exactBoolean(a, b, 'difference');
    if (cut.kind !== 'exact') throw new Error(`subtract: ${cut.stage} ${cut.reason}`);
    return cut.mesh;
}

const only = (mesh: HalfEdgeMesh, is: (f: Face) => boolean): Face => {
    const found = [...mesh.faces.values()].filter(is);
    if (found.length !== 1) throw new Error(`${found.length} such faces`);
    return found[0];
};
const round = (mesh: HalfEdgeMesh) => only(mesh, (f) => !flatFaceNormal(mesh, f));
const facing = (mesh: HalfEdgeMesh, n: Vector3, at: number) => only(mesh, (f) => (flatFaceNormal(mesh, f)?.normalize().dot(n) ?? 0) > 1 - 1e-12
    && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.dot(n) - at) < 1e-9));

async function pushed(mesh: HalfEdgeMesh, face: Face, distance: number): Promise<number> {
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance });
    expect(r.ok ? null : r.error).toBeNull();
    expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
    return computeSignedVolume(mesh);
}

describe('a round wall whose two rims are not quite on one axis, as read off triangles', () => {
    it.each([[-0.5], [0.5]])('pushed by %s moves both rims', async (d) => {
        const { mesh } = buildMonogonSolid({ center: new Vector3(), radius: 5, height: 4 });
        const corner = [...mesh.vertices.values()].find((v) => v.position.z > 2)!, aside = corner.position.clone().setZ(0).normalize().cross(UP).multiplyScalar(3e-8);
        const moved = new Set<HalfEdge>();
        for (const h of mesh.halfEdges.values()) {
            if (h.vertex !== corner || h.curve.type !== 'arc') continue;
            moved.add(h);
            // The circle still starts at its corner.
            const center = h.curve.center.clone().add(aside), refAxis = corner.position.clone().sub(center), radius = refAxis.length();
            h.curve = { ...h.curve, center, radius, refAxis: refAxis.divideScalar(radius), startAngle: 0 };
        }
        expect(moved.size).toBeGreaterThan(0);
        expect(await pushed(mesh, round(mesh), d)).toBeCloseTo(Math.PI * (5 + d) ** 2 * 4, 5);
    });
});

describe('a groove\'s floor pushed through the bottom', () => {
    /** A block 12 × 12 × 5 with a groove round an island 6 × 6, its floor at z = 2; `r` rounds the groove's outer corners. */
    function grooved(r: number): HalfEdgeMesh {
        const outline = r === 0 ? [[-5, -5], [5, -5], [5, 5], [-5, 5]] as const
            : [[-5 + r, -5], [5 - r, -5, [5 - r, -5 + r, 1]], [5, -5 + r], [5, 5 - r, [5 - r, 5 - r, 1]], [5 - r, 5], [-5 + r, 5, [-5 + r, 5 - r, 1]], [-5, 5 - r], [-5, -5 + r, [-5 + r, -5 + r, 1]]] as const;
        const island = new HalfEdgeMesh();
        addCuboidShell(island, new Box3(new Vector3(-3, -3, 1), new Vector3(3, 3, 7)));
        return subtract(prism([[-6, -6], [6, -6], [6, 6], [-6, 6]], 5), subtract(prism(outline, 4, 2), island));
    }
    it.each([[0, -1], [0, -2.5], [0, -4], [1, -1], [1, -2.5], [1, -4]])('its corners rounded by %s, by %s: the island keeps the ground under it', async (r, d) => {
        const mesh = grooved(r), floor = facing(mesh, UP, 2), area = 100 - (4 - Math.PI) * r * r - 36;
        expect(computeSignedVolume(mesh)).toBeCloseTo(720 - 3 * area, 6);
        expect(await pushed(mesh, floor, d)).toBeCloseTo(720 - (3 + Math.min(2, -d)) * area, 6);
    });
});
