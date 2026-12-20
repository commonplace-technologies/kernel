/**
 * ADR-006 H2 — a closed loop drawn inside a face is wound like its HOST,
 * whichever direction it was drawn in.
 *
 * `detectFace` used to put the new pane on the side of the loop it
 * happened to walk first, i.e. on the DRAW direction. Drawn one way the
 * pane faced like its host and the host's inner loop wound against it
 * (ADR-006); drawn the other way the pane faced backwards and the host's
 * inner loop wound WITH its outer loop:
 *
 *  - on a flat face (every face of a cuboid, half the draw orders) and on
 *    a digon band: `innerLoops[0] winding is same-direction as outer`;
 *  - on a monogon cylinder wall: nothing — the wall's corner normal is
 *    zero, so the validator cannot compare, and the pane was silently
 *    inside-out.
 *
 * A curved host is judged in its (u, v), which lives in the lazy
 * developed-arc chunk; the curved cases load it first.
 *
 * Every case here draws the same loop in BOTH orders and checks the pane's
 * facing against geometry computed independently of the kernel (the
 * solid's centroid for a box, the radial direction for a cylinder), plus
 * `validateMesh`.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import type { ArcCurve } from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { isEffectivelyPlanar } from './RuledSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import {
    addCuboidShell,
    addOrientedCuboidShell,
    closeBottomFromNullFaceLoop,
} from './CuboidBuilder';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

const ORDERS = [[0, 1, 2, 3], [0, 3, 2, 1]] as const;

/** Draw a closed loop through `corners` the way the line tool does. */
function drawLoop(mesh: HalfEdgeMesh, corners: readonly Vector3[]): Vertex[] {
    const vs = corners.map((p) => mesh.addVertex(p.clone()));
    for (let i = 0; i < vs.length; i++) {
        sketchDrawSegment(mesh, vs[i], vs[(i + 1) % vs.length]);
    }
    return vs;
}

/** The face whose outer loop is exactly `vs`. */
function paneOf(mesh: HalfEdgeMesh, vs: readonly Vertex[]): Face {
    const want = new Set(vs);
    for (const f of mesh.faces.values()) {
        const loop = mesh.getFaceVertices(f, 'outer');
        if (loop.length === want.size && loop.every((v) => want.has(v))) return f;
    }
    throw new Error('no pane face on the drawn loop');
}

/** Newell normal of a face's corner loop, straight from the positions. */
function cornerNormal(mesh: HalfEdgeMesh, f: Face): Vector3 {
    const ps = mesh.getFaceVertices(f, 'outer').map((v) => v.position);
    const n = new Vector3();
    for (let i = 0; i < ps.length; i++) {
        const a = ps[i], b = ps[(i + 1) % ps.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.normalize();
}

function centroid(ps: readonly Vector3[]): Vector3 {
    return ps.reduce((s, p) => s.add(p), new Vector3()).multiplyScalar(1 / ps.length);
}

/**
 * For every face of a box: draw a square inside it in both orders and
 * check the pane faces out of the solid and the mesh validates.
 */
function checkEveryBoxFace(build: (mesh: HalfEdgeMesh) => void): void {
    const probe = new HalfEdgeMesh();
    build(probe);
    const faceCount = probe.faces.size;
    expect(faceCount).toBe(6);

    for (let k = 0; k < faceCount; k++) {
        for (const order of ORDERS) {
            const mesh = new HalfEdgeMesh();
            build(mesh);
            const solidCenter = centroid([...mesh.vertices.values()].map((v) => v.position));
            const host = [...mesh.faces.values()][k];
            const hostCorners = mesh.getFaceVertices(host, 'outer').map((v) => v.position.clone());
            const c = centroid(hostCorners);
            const outward = c.clone().sub(solidCenter).normalize();
            const e1 = hostCorners[1].clone().sub(hostCorners[0]).normalize();
            const e2 = outward.clone().cross(e1).normalize();
            const a = 0.25;
            const sq = [
                c.clone().addScaledVector(e1, -a).addScaledVector(e2, -a),
                c.clone().addScaledVector(e1, a).addScaledVector(e2, -a),
                c.clone().addScaledVector(e1, a).addScaledVector(e2, a),
                c.clone().addScaledVector(e1, -a).addScaledVector(e2, a),
            ];
            const vs = drawLoop(mesh, order.map((i) => sq[i]));
            const label = `face ${k}, order ${order.join('')}`;

            expect(validateMesh(mesh), label).toEqual([]);
            expect(mesh.faces.size, label).toBe(7);
            expect(mesh.faces.get(host.id)?.innerLoops.length, label).toBe(1);
            const pane = paneOf(mesh, vs);
            expect(cornerNormal(mesh, pane).dot(outward), label).toBeGreaterThan(0.999);
        }
    }
}

describe('ADR-006 H2 — an inscribed pane is wound like its host, not like its draw order', () => {
    it('every face of an axis-aligned cuboid, both draw orders', () => {
        checkEveryBoxFace((mesh) => {
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 3, 5) });
        });
    });

    it('every face of a rotated, tilted, off-origin box, both draw orders', () => {
        // A frame with no axis-aligned direction (see the axis-aligned
        // fixture blind spot): base rectangle in a tilted plane far from
        // the origin, extruded along its normal.
        const o = new Vector3(137.5, -62.25, 41.75);
        const u = new Vector3(0.62, 0.71, 0.33).normalize();
        const w = new Vector3(-0.4, 0.2, 0.9);
        const n = u.clone().cross(w).normalize();
        const v = n.clone().cross(u).normalize();
        const corners: [Vector3, Vector3, Vector3, Vector3] = [
            o.clone(),
            o.clone().addScaledVector(u, 4),
            o.clone().addScaledVector(u, 4).addScaledVector(v, 3),
            o.clone().addScaledVector(v, 3),
        ];
        checkEveryBoxFace((mesh) => { addOrientedCuboidShell(mesh, corners, 5); });
    });

    it('a free sketch face: the pane faces like its host in both orders', () => {
        for (const order of ORDERS) {
            const mesh = new HalfEdgeMesh();
            const host = drawLoop(mesh, [
                new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4, 4, 0), new Vector3(0, 4, 0),
            ]);
            const hostFace = paneOf(mesh, host);
            const hostNormal = cornerNormal(mesh, hostFace);
            const sq = [new Vector3(1, 1, 0), new Vector3(2, 1, 0), new Vector3(2, 2, 0), new Vector3(1, 2, 0)];
            const vs = drawLoop(mesh, order.map((i) => sq[i]));
            expect(validateMesh(mesh)).toEqual([]);
            expect(hostFace.innerLoops.length).toBe(1);
            expect(cornerNormal(mesh, paneOf(mesh, vs)).dot(hostNormal)).toBeGreaterThan(0.999);
        }
    });
});

// ---------------------------------------------------------------------------
// Curved rail hosts. A cylinder about +Z; outward at angle θ is radial.

const R = 3;
const H = 4;
const onWall = (theta: number, z: number) => new Vector3(R * Math.cos(theta), R * Math.sin(theta), z);
const radial = (theta: number) => new Vector3(Math.cos(theta), Math.sin(theta), 0);

function monogonCylinder(): { mesh: HalfEdgeMesh; wall: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), R, new Vector3(0, 0, 1));
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, H);
    closeBottomFromNullFaceLoop(mesh, bottom);
    const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled');
    if (!wall || !hasRails(wall.surface)) throw new Error('no monogon wall');
    return { mesh, wall };
}

/** A cylinder of two half-circle bands; returns the +y band. */
function digonCylinder(): { mesh: HalfEdgeMesh; wall: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(R, 0, H));
    const v2 = mesh.addVertex(new Vector3(-R, 0, H));
    const arc = (st: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, H), normal: new Vector3(0, 0, 1),
        radius: R, startAngle: st, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(v1, v2, arc(0));
    mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = [...mesh.faces.values()][0];
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -H);
    closeBottomFromNullFaceLoop(mesh, bottom);
    const wall = [...mesh.faces.values()].find((f) =>
        hasRails(f.surface) && !isEffectivelyPlanar(mesh, f)
        && sampleHalfEdgeAtParameters(f.surface.railA, [0.5])[0].y > 0);
    if (!wall) throw new Error('no +y digon band');
    return { mesh, wall };
}

describe('ADR-006 H2 — a pane drawn on a curved wall faces out of the wall in both draw orders', () => {
    // The curved-host orientation rides in the lazy developed-arc chunk
    // (first-paint budget); the Line tool starts that load when a gesture
    // lands on a rail host, long before the loop closes.
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });
    const cases: Array<{ name: string; build: () => { mesh: HalfEdgeMesh; wall: Face }; t0: number; t1: number }> = [
        { name: 'monogon cylinder wall', build: monogonCylinder, t0: Math.PI / 4, t1: (3 * Math.PI) / 4 },
        { name: 'monogon cylinder wall, window across the seam', build: monogonCylinder, t0: -Math.PI / 8, t1: Math.PI / 8 },
        { name: 'digon band', build: digonCylinder, t0: Math.PI / 3, t1: (2 * Math.PI) / 3 },
    ];
    for (const c of cases) {
        it(c.name, () => {
            for (const order of ORDERS) {
                const { mesh, wall } = c.build();
                const sq = [onWall(c.t0, 1), onWall(c.t1, 1), onWall(c.t1, 3), onWall(c.t0, 3)];
                const vs = drawLoop(mesh, order.map((i) => sq[i]));
                const label = `${c.name}, order ${order.join('')}`;
                expect(validateMesh(mesh), label).toEqual([]);
                expect(mesh.faces.get(wall.id)?.innerLoops.length, label).toBe(1);
                const out = radial((c.t0 + c.t1) / 2);
                expect(cornerNormal(mesh, paneOf(mesh, vs)).dot(out), label).toBeGreaterThan(0.9);
            }
        });
    }
});
