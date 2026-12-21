/**
 * `halfEdgeToMeshGL` must emit a watertight soup (every directed edge
 * has its reverse) for any validator-clean closed solid; manifold-3d
 * rejects anything else, and a host that reads it then refuses the solid. Two
 * cracks found during ADR-026 slice 4c-8, both in the planar-cap paths:
 *
 * 1. **D / half-disk caps.** The arc-cap branch built its ring from
 *    edge samples only, so a straight cap edge the walls had not sampled
 *    (a D's diameter) added nothing — not even its origin corner. Each
 *    cap came out one triangle short (6 open directed edges on a D
 *    prism), and an Offset pocket into its curved wall was refused.
 *
 * 2. **Holed planar faces (G1 earcut-with-holes).** earcut fixes its own
 *    output winding in the projected plane, and the G1 path never
 *    oriented it to the face normal. The `(y, z)` / `(x, z)` / `(x, y)`
 *    projections agree with the outward normal on +X / −Y / +Z only, so a
 *    window on a cube's −X, +Y or bottom face came out inside-out (16
 *    open directed edges), and so did a holed cap such as an annulus
 *    bottom.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { imprintMonogon } from './ImprintMonogon';
import { differenceOf, expectReadsAsSolid, loadManifoldOracle } from './ManifoldOracle.testutil';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import { isArc, type ArcCurve } from './EdgeCurve';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

beforeAll(async () => {
    await Promise.all([loadManifoldOracle(), loadExactBooleanEngine()]);
});

/** Directed edges with no reverse partner (counted with multiplicity). */
function openDirectedEdges(triVerts: Uint32Array): number {
    const dir = new Map<string, number>();
    for (let t = 0; t < triVerts.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const key = `${triVerts[t + k]},${triVerts[t + (k + 1) % 3]}`;
            dir.set(key, (dir.get(key) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [key, c] of dir) {
        const [a, b] = key.split(',');
        open += Math.max(0, c - (dir.get(`${b},${a}`) ?? 0));
    }
    return open;
}

interface Frame { origin: Vector3; e1: Vector3; e2: Vector3; n: Vector3 }

const AXIS_FRAME: Frame = {
    origin: new Vector3(0, 0, 0),
    e1: new Vector3(1, 0, 0),
    e2: new Vector3(0, 1, 0),
    n: new Vector3(0, 0, 1),
};

/** Rotated about a skew axis and moved off the origin. */
const TILTED_FRAME: Frame = (() => {
    const m = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7);
    return {
        origin: new Vector3(40, -25, 12),
        e1: new Vector3(1, 0, 0).applyMatrix4(m),
        e2: new Vector3(0, 1, 0).applyMatrix4(m),
        n: new Vector3(0, 0, 1).applyMatrix4(m),
    };
})();

const FRAMES: [string, Frame][] = [['axis-aligned', AXIS_FRAME], ['tilted, off-origin', TILTED_FRAME]];

const at = (f: Frame, x: number, y: number, z: number): Vector3 =>
    f.origin.clone()
        .addScaledVector(f.e1, x)
        .addScaledVector(f.e2, y)
        .addScaledVector(f.n, z);

/** A cuboid (in frame-local coordinates) that `mesh` can be cut by. */
function cutterIn(f: Frame, min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const cut = new HalfEdgeMesh();
    addCuboidShell(cut, { min: new Vector3(...min), max: new Vector3(...max) });
    const m = new Matrix4().makeBasis(f.e1, f.e2, f.n).setPosition(f.origin);
    for (const v of cut.vertices.values()) v.position.applyMatrix4(m);
    return cut;
}

function onlyFace(mesh: HalfEdgeMesh): Face {
    expect(mesh.faces.size).toBe(1);
    return [...mesh.faces.values()][0];
}

/**
 * A circular segment of radius 5 in the frame's `(e1, e2)` plane, centered
 * on `+e2`, raised 8 along `n` and closed underneath.
 */
function segmentPrism(f: Frame, sweepDeg: number): HalfEdgeMesh {
    const R = 5;
    const sweep = (sweepDeg * Math.PI) / 180;
    const start = Math.PI / 2 - sweep / 2;
    const p1 = at(f, R * Math.cos(start), R * Math.sin(start), 0);
    const p2 = at(f, R * Math.cos(start + sweep), R * Math.sin(start + sweep), 0);
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(p1);
    const v2 = mesh.makeEdgeVertex(v1, p2).vertex;
    const arc: ArcCurve = {
        type: 'arc',
        center: f.origin.clone(),
        normal: f.n.clone(),
        radius: R,
        startAngle: 0,
        sweepAngle: sweep,
        refAxis: p1.clone().sub(f.origin).normalize(),
    };
    mesh.makeArcEdge(v1, v2, arc, false, true);
    const disk = onlyFace(mesh);
    const baseTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 8, {});
    closeBottomFromNullFaceLoop(mesh, baseTwin);
    return mesh;
}

describe('halfEdgeToMeshGL — D-shaped (arc + line) caps are watertight', () => {
    for (const [name, f] of FRAMES) {
        for (const sweepDeg of [180, 120]) {
            it(`${sweepDeg}° segment prism, ${name}`, () => {
                const mesh = segmentPrism(f, sweepDeg);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                expect(mesh.faces.size).toBe(4);
                const caps = [...mesh.faces.values()].filter((face) => {
                    const hes = mesh.getFaceHalfEdges(face);
                    return hes.length === 2 && hes.some((he) => isArc(he.curve)) && hes.some((he) => !isArc(he.curve));
                });
                expect(caps.length).toBe(2);

                expect(openDirectedEdges(halfEdgeToMeshGL(mesh, 0).triVerts)).toBe(0);
                // manifold-3d reads the prism as the solid (the composer
                // threw "manifold rejected the positive mesh as non-manifold").
                expectReadsAsSolid(mesh);

                // And the kernel's Boolean cuts it as a host.

                expect(validateMesh(differenceOf(mesh, [cutterIn(f, [-1, 3, 2], [1, 8, 4])]))).toEqual([]);
            });
        }
    }
});

describe('halfEdgeToMeshGL — a holed planar face faces outward on every axis', () => {
    const AXES = ['x', 'y', 'z'] as const;
    for (const [name, f] of FRAMES) {
        for (const axis of [0, 1, 2]) {
            for (const side of [0, 2]) {
                it(`window on the ${side ? '+' : '−'}${AXES[axis]} face, ${name}`, () => {
                    const mesh = new HalfEdgeMesh();
                    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
                    const a = (axis + 1) % 3;
                    const b = (axis + 2) % 3;
                    const corners = [[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5]].map(([s, t]) => {
                        const p: [number, number, number] = [0, 0, 0];
                        p[axis] = side;
                        p[a] = s;
                        p[b] = t;
                        return new Vector3(...p);
                    });
                    const vs = corners.map((p) => mesh.addVertex(p));
                    for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % 4]);
                    const m = new Matrix4().makeBasis(f.e1, f.e2, f.n).setPosition(f.origin);
                    for (const v of mesh.vertices.values()) v.position.applyMatrix4(m);

                    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                    const holed = [...mesh.faces.values()].filter((face) => face.innerLoops.length > 0);
                    expect(holed.length).toBe(1);

                    expect(openDirectedEdges(halfEdgeToMeshGL(mesh, 0).triVerts)).toBe(0);
                    expectReadsAsSolid(mesh);

                    // And the kernel's Boolean cuts it as a host.

                    expect(validateMesh(differenceOf(mesh, [cutterIn(f, [1.8, 1.8, 1.8], [3, 3, 3])]))).toEqual([]);
                });
            }
        }
    }
});

describe('halfEdgeToMeshGL — an extruded annulus (holed arc caps) is watertight', () => {
    // Hand-built: Offset does not sketch-cap a holed face today, so the
    // bottom's hole is punched here and its rim re-expressed about the
    // bottom's outward normal (`extrudeFace` leaves it about the top's),
    // which is what rule 8c / ADR-006 ask of a hole ring.
    for (const [name, f] of FRAMES) {
        it(name, () => {
            const mesh = new HalfEdgeMesh();
            const { face } = mesh.makeCircleEdge(f.origin.clone(), 5, f.n.clone());
            const r = 2;
            const rim = at(f, r, 0, 0);
            const { disc } = imprintMonogon(mesh, face, rim, {
                type: 'arc',
                center: f.origin.clone(),
                normal: f.n.clone(),
                radius: r,
                startAngle: 0,
                sweepAngle: 2 * Math.PI,
                refAxis: f.e1.clone(),
            }, { kind: 'planar' });
            mesh.deleteEntities(new Set([disc.id]));
            expect(face.innerLoops.length).toBe(1);

            const baseTwin = face.outerLoop!.twin!;
            const holeTwin = face.innerLoops[0].twin!;
            mesh.extrudeFace(face, 8, {});
            closeBottomFromNullFaceLoop(mesh, baseTwin);
            const bottom = baseTwin.face!;
            expect(bottom).toBeTruthy();
            expect(holeTwin.face).toBeNull();
            mesh.punchHole(bottom, holeTwin);
            const turned = (holeTwin.curve as ArcCurve).normal.dot(f.n) > 0;
            rewriteEdgeCurve<ArcCurve>(holeTwin, (c) => c.normal.copy(f.n).negate());
            // The curve is re-expressed by hand: where it now turns the other way, each half's stored walk (curve sense) turns with it.
            if (turned) for (const h of [holeTwin, holeTwin.twin!]) h.curveForward = !h.curveForward;

            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(openDirectedEdges(halfEdgeToMeshGL(mesh, 0).triVerts)).toBe(0);
            expectReadsAsSolid(mesh);

            // And the kernel's Boolean cuts it as a host.

            expect(validateMesh(differenceOf(mesh, [cutterIn(f, [-1, -6, 2], [1, 6, 4])]))).toEqual([]);
        });
    }
});
