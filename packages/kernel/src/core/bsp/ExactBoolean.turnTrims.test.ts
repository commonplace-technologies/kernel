/**
 * A difference turns its second operand inside out (`turnInsideOut`); a
 * solid carrying a `surface-trim` edge (a circle drawn on a cylinder's
 * wall) or a `host-patch` face (a window pane drawn on it) is turned too, each trim reflected in `v` with its host and its
 * lift negated, so the exact engine takes it instead of skipping it.
 *
 * Ground truth: turned over, the solid validates closed the other way
 * round and encloses minus its volume, in its exact measure and in its
 * render soup (a trim reflected wrongly moves the soup off the surface);
 * turned twice, it is as it was. Subtracted from a box, the result is the
 * difference with the same cylinder bare: what is drawn on the wall
 * holds no volume.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { halfEdgeToMeshGL } from '../half-edge/MeshGLConverter';
import { attachDecal, buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { turnInsideOut } from '../half-edge/MirrorPlacement';
import { cylinderWall, surfaceAt } from './TessellationGateway.hostPatch.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from '../half-edge/MeshSurfaceTrimEdges';
import { exactBooleanSkipReason } from './ExactBoolean';
import { loadExactBooleanEngine, meshDifference } from './MeshBoolean';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
    await loadExactBooleanEngine();
}, 120_000);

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

const kinds = (m: HalfEdgeMesh): Set<string> => new Set([
    ...[...m.faces.values()].map((f) => f.surface.kind),
    ...[...m.halfEdges.values()].map((h) => h.curve.type),
]);

/** A cylinder of radius 3 and height 5 about z through the origin. */
const AXIS = { center: new Vector3(0, 0, 0), axis: new Vector3(0, 0, 1), radius: 3, height: 5 };

const FIXTURES: { name: string; kind: string; build: () => HalfEdgeMesh }[] = [
    {
        name: 'a cylinder with a circle drawn on its wall', kind: 'surface-trim',
        build: () => {
            const { mesh, wall } = buildMonogonSolid(AXIS);
            attachDecal(mesh, wall, { center: [0.3, 0.4], radius: 0.6 });
            return mesh;
        },
    },
    {
        name: 'a cylinder with a window pane drawn on its wall', kind: 'host-patch',
        build: () => {
            const { mesh, host } = cylinderWall('m', 3, 5);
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

describe('turned inside out, a solid with what is drawn on its curved wall', () => {
    for (const f of FIXTURES) {
        it(`${f.name}: closed the other way round, minus its volume, and back again`, () => {
            const m = f.build();
            expect(kinds(m).has(f.kind)).toBe(true);
            const v = computeSignedVolume(m), soup = soupVolume(m);
            expect(v).toBeGreaterThan(0);
            expect(turnInsideOut(m)).toBeNull();
            expect(validateMesh(m, '-1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(m)).toBeCloseTo(-v, 9);
            expect(Math.abs(soupVolume(m) + soup)).toBeLessThanOrEqual(1e-9 * v);
            expect(turnInsideOut(m)).toBeNull();
            expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(m)).toBeCloseTo(v, 9);
            expect(Math.abs(soupVolume(m) - soup)).toBeLessThanOrEqual(1e-9 * v);
        });
    }
});

describe('a circle raised off a curved wall (an Offset bump)', () => {
    // Its side runs between two trims and keeps its rails as it turns: there is no convention yet for turning it.
    const raised = (): HalfEdgeMesh => {
        const { mesh, wall } = buildMonogonSolid(AXIS);
        const { disc } = imprintDevelopedCircle(mesh, wall, [0.3, 0.4], 0.6);
        const out: { topFace?: Face } = {};
        mesh.extrudeFace(disc, 0.4, out);
        return mesh;
    };
    it('is not turned inside out, the solid untouched', () => {
        const m = raised();
        const before = JSON.stringify(m.toJSON());
        expect(turnInsideOut(m)).toBe('surface-trim');
        expect(JSON.stringify(m.toJSON())).toBe(before);
    });
    it('subtracted, skips the exact engine by name', () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(-1, -1, 1), max: new Vector3(5, 5, 4) });
        expect(exactBooleanSkipReason(box, raised(), 'difference')).toBe('reverse-unsupported');
        expect(exactBooleanSkipReason(box, raised(), 'union')).toBeNull();
    });
});

describe('subtracted from a box, a solid with what is drawn on its curved wall', () => {
    // The box holds the part of the wall past y = 1.5, the drawing with it; the box's faces cut the wall clear of the drawing.
    const box = (): HalfEdgeMesh => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(-5, 1.5, -1), max: new Vector3(5, 5, 6) });
        return m;
    };
    for (const f of FIXTURES) {
        it(`${f.name}: taken by the exact engine, as the bare cylinder is`, () => {
            const b = f.build();
            expect(exactBooleanSkipReason(box(), b, 'difference')).toBeNull();
            const r = meshDifference(box(), b, { exactFirst: true });
            const bare = meshDifference(box(), buildMonogonSolid(AXIS).mesh, { exactFirst: true });
            expect(bare.ok && bare.engine?.used).toBe('exact');
            expect(r.ok && r.engine?.used).toBe('exact');
            if (!r.ok || !bare.ok) return;
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(r.mesh)).toBeCloseTo(computeSignedVolume(bare.mesh), 9);
            // The drawing is kept on the hollow the cylinder leaves.
            expect(kinds(r.mesh).has(f.kind)).toBe(true);
        }, 120_000);
    }
});
