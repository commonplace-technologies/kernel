/**
 * ADR-078 — `planOffset` classifier tests.
 *
 * Pins the single source of truth for offset dispatch:
 *  - cube top: inward-within-thickness → `translate`; inward-past-wall
 *    → `through-cut`; outward → `grow`; degenerate distance → `reject`.
 *  - standalone 2D quad → `sketch-cap` (both directions).
 *  - inscribed face of a host hole → `sub-region-bump` with the host /
 *    inner-loop ids the executor needs.
 *  - **regression (ADR-078):** a merely coplanar-adjacent face (loose
 *    `isSubRegionFace` = true, strict `detectSubRegionDispatch` = false)
 *    no longer takes a sub-region path — it gets a plain named plan, so
 *    the legacy "accept the live drag topology as-is" branch is gone.
 *  - `maxInwardOffset` measures the cube's thickness from the top face.
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { planOffset, maxInwardOffset } from './OffsetPlan';

function makeCube(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
    return mesh;
}

function findTopFace(mesh: HalfEdgeMesh): Face {
    let best: Face | null = null;
    let bestZ = -Infinity;
    for (const face of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(face);
        const cz = verts.reduce((s, v) => s + v.position.z, 0) / verts.length;
        if (cz > bestZ) { bestZ = cz; best = face; }
    }
    return best!;
}

/** A free 2D quad: every outer-loop twin borders no face. */
function makeStandaloneQuad(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(1, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 1, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v3, v0);
    return { mesh, face: [...mesh.faces.values()][0] };
}

/**
 * Two coplanar unit squares sharing the edge at x=1 (z=0, +Z normals).
 * Face A shares one outer edge with the coplanar Face B → loose
 * `isSubRegionFace` is true, but there is NO inner-loop topology so
 * strict `detectSubRegionDispatch` is false.
 */
function makeCoplanarPair(): { mesh: HalfEdgeMesh; faceA: Face } {
    const mesh = new HalfEdgeMesh();
    const v00 = mesh.addVertex(new Vector3(0, 0, 0));
    const v10 = mesh.addVertex(new Vector3(1, 0, 0));
    const v20 = mesh.addVertex(new Vector3(2, 0, 0));
    const v01 = mesh.addVertex(new Vector3(0, 1, 0));
    const v11 = mesh.addVertex(new Vector3(1, 1, 0));
    const v21 = mesh.addVertex(new Vector3(2, 1, 0));
    mesh.makeFaceEdge(v00, v10);
    mesh.makeFaceEdge(v10, v11);
    mesh.makeFaceEdge(v11, v01);
    mesh.makeFaceEdge(v01, v00);
    mesh.makeFaceEdge(v10, v20);
    mesh.makeFaceEdge(v20, v21);
    mesh.makeFaceEdge(v21, v11);
    let faceA: Face | null = null;
    for (const f of mesh.faces.values()) {
        const xs = mesh.getFaceVertices(f).map((v) => v.position.x);
        if (Math.max(...xs) <= 1.5) faceA = f;
    }
    return { mesh, faceA: faceA! };
}

/** Host quad with an inner loop + its inscribed face (the "hole" case). */
function makeInscribed(): { mesh: HalfEdgeMesh; host: Face; inscribed: Face } {
    const mesh = new HalfEdgeMesh();
    const a0 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: a1 } = mesh.makeEdgeVertex(a0, new Vector3(4, 0, 0));
    const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(4, 4, 0));
    const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(0, 4, 0));
    mesh.makeFaceEdge(a3, a0);
    const b0 = mesh.addVertex(new Vector3(1, 1, 0));
    const { vertex: b1 } = mesh.makeEdgeVertex(b0, new Vector3(3, 1, 0));
    const { vertex: b2 } = mesh.makeEdgeVertex(b1, new Vector3(3, 3, 0));
    const { vertex: b3 } = mesh.makeEdgeVertex(b2, new Vector3(1, 3, 0));
    mesh.makeFaceEdge(b3, b0);
    let host: Face | null = null;
    let inscribed: Face | null = null;
    for (const f of mesh.faces.values()) {
        const maxX = Math.max(...mesh.getFaceVertices(f).map((v) => v.position.x));
        if (maxX >= 3.5) host = f; else inscribed = f;
    }
    let innerLoopHE: import('./HalfEdgeMesh').HalfEdge = b0.halfEdge!;
    if (innerLoopHE.face !== inscribed) innerLoopHE = innerLoopHE.twin!;
    mesh.punchHole(host!, innerLoopHE.twin!);
    return { mesh, host: host!, inscribed: inscribed! };
}

describe('planOffset — cube (3D solid) top face', () => {
    it('inward within thickness → translate', () => {
        const mesh = makeCube();
        const plan = planOffset(mesh, findTopFace(mesh), -0.5);
        expect(plan.kind).toBe('translate');
    });

    it('inward at/past the opposing wall → through-cut with measured depth', () => {
        const mesh = makeCube();
        const plan = planOffset(mesh, findTopFace(mesh), -2.5);
        expect(plan.kind).toBe('through-cut');
        if (plan.kind === 'through-cut') expect(plan.depth).toBeCloseTo(2, 3);
    });

    it('outward → grow', () => {
        const mesh = makeCube();
        const plan = planOffset(mesh, findTopFace(mesh), 0.5);
        expect(plan.kind).toBe('grow');
    });

    it('degenerate distance → reject', () => {
        const mesh = makeCube();
        const plan = planOffset(mesh, findTopFace(mesh), 0);
        expect(plan.kind).toBe('reject');
        if (plan.kind === 'reject') expect(plan.code).toBe('degenerate-distance');
    });
});

describe('maxInwardOffset', () => {
    it('measures the cube thickness from the top face', () => {
        const mesh = makeCube();
        const top = findTopFace(mesh);
        const verts = mesh.getFaceVertices(top, 'outer');
        const normal = mesh.computePathNormal(verts);
        expect(maxInwardOffset(mesh, top, normal)).toBeCloseTo(2, 3);
    });
});

describe('planOffset — 2D sketch', () => {
    it('standalone quad → sketch-cap (outward)', () => {
        const { mesh, face } = makeStandaloneQuad();
        expect(planOffset(mesh, face, 0.5).kind).toBe('sketch-cap');
    });
    it('standalone quad → sketch-cap (inward)', () => {
        const { mesh, face } = makeStandaloneQuad();
        expect(planOffset(mesh, face, -0.5).kind).toBe('sketch-cap');
    });
});

describe('planOffset — inscribed sub-region', () => {
    it('inscribed face of a host hole → sub-region-bump with host + inner-loop ids', () => {
        const { mesh, host, inscribed } = makeInscribed();
        const plan = planOffset(mesh, inscribed, 0.5);
        expect(plan.kind).toBe('sub-region-bump');
        if (plan.kind === 'sub-region-bump') {
            expect(plan.hostFaceId).toBe(host.id);
            const he = mesh.halfEdges.get(plan.innerLoopHalfEdgeId);
            expect(he?.face?.id).toBe(host.id);
        }
    });
});

describe('planOffset — inscribed sub-region on a solid: bump vs through-cut', () => {
    /** A 4 × 4 × 2 cuboid (top at z = 0) with a 2 × 2 square drawn on its top. */
    function squareOnCuboidTop(): { mesh: HalfEdgeMesh; inscribed: Face } {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-2, -2, -2), max: new Vector3(2, 2, 0) });
        const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new Vector3(x, y, 0));
        const v0 = mesh.addVertex(P[0]);
        const v1 = mesh.makeEdgeVertex(v0, P[1]).vertex;
        const v2 = mesh.makeEdgeVertex(v1, P[2]).vertex;
        const v3 = mesh.makeEdgeVertex(v2, P[3]).vertex;
        mesh.makeFaceEdge(v3, v0);
        const inscribed = [...mesh.faces.values()].find((f) =>
            mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 0 && Math.abs(v.position.x) === 1))!;
        return { mesh, inscribed };
    }

    it('a shallow inward push stays a sub-region-bump', () => {
        const { mesh, inscribed } = squareOnCuboidTop();
        expect(planOffset(mesh, inscribed, -1).kind).toBe('sub-region-bump');
        expect(planOffset(mesh, inscribed, 1).kind).toBe('sub-region-bump');
    });

    it('an inward push that reaches the far wall is a through-cut, not a bump onto (or past) the floor', () => {
        const { mesh, inscribed } = squareOnCuboidTop();
        for (const d of [-2, -3]) {
            const plan = planOffset(mesh, inscribed, d);
            expect(plan.kind).toBe('through-cut');
            if (plan.kind === 'through-cut') expect(plan.depth).toBeCloseTo(2, 9);
        }
    });
});

describe('planOffset — ADR-078 regression: loose-but-not-strict sub-region', () => {
    it('a coplanar-adjacent face does NOT take a sub-region path (no frozen live drag)', () => {
        // Loose isSubRegionFace=true, strict detectSubRegionDispatch=false.
        // The legacy code would "accept the live drag topology as-is";
        // planOffset returns a plain named plan instead.
        const { mesh, faceA } = makeCoplanarPair();
        const plan = planOffset(mesh, faceA, 0.5);
        expect(plan.kind).not.toBe('sub-region-bump');
        expect(plan.kind).toBe('grow');
    });
});

/**
 * A closed monogon cylinder, radius 2, z ∈ [0, 5]: a monogon top cap, a
 * monogon bottom cap, and one ruled wall whose rails are the two circles.
 */
function makeMonogonCylinder(): { mesh: HalfEdgeMesh; top: Face; bottom: Face; wall: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 2, new Vector3(0, 0, 1));
    const baseTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 5);
    closeBottomFromNullFaceLoop(mesh, baseTwin);
    let top: Face | null = null;
    let bottom: Face | null = null;
    let wall: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (f.surface.kind === 'ruled') { wall = f; continue; }
        const z = mesh.getFaceVertices(f)[0].position.z;
        if (z > 2.5) top = f; else bottom = f;
    }
    return { mesh, top: top!, bottom: bottom!, wall: wall! };
}

/** A D-shaped prism (three lines + one semicircular arc), z ∈ [0, 5]. */
function makeDPrism(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(-2, -1, 0));
    const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(2, -1, 0));
    const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(2, 1, 0));
    const d = mesh.addVertex(new Vector3(-2, 1, 0));
    mesh.makeArcEdge(c, d, {
        type: 'arc',
        center: new Vector3(0, 1, 0),
        normal: new Vector3(0, 0, 1),
        radius: 2,
        startAngle: 0,
        sweepAngle: Math.PI,
        refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeFaceEdge(d, a);
    const disk = [...mesh.faces.values()][0];
    const baseTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 5);
    closeBottomFromNullFaceLoop(mesh, baseTwin);
    return { mesh, top: findTopFace(mesh) };
}

describe('planOffset — planar faces with curved boundary edges', () => {
    it('a monogon cylinder cap pushed inward within the wall → translate (not composer-carve)', () => {
        const { mesh, top, bottom } = makeMonogonCylinder();
        expect(planOffset(mesh, top, -2)).toEqual({ kind: 'translate', distance: -2 });
        expect(planOffset(mesh, bottom, -2)).toEqual({ kind: 'translate', distance: -2 });
    });

    it('a monogon cap pushed to/past the far cap → through-cut at the measured depth', () => {
        const { mesh, top } = makeMonogonCylinder();
        const plan = planOffset(mesh, top, -6);
        expect(plan.kind).toBe('through-cut');
        if (plan.kind === 'through-cut') expect(plan.depth).toBeCloseTo(5, 6);
    });

    it('an arc-edged face with ≥ 3 corners pushed inward → translate', () => {
        const { mesh, top } = makeDPrism();
        expect(planOffset(mesh, top, -2)).toEqual({ kind: 'translate', distance: -2 });
    });

    it('the curved WALL (not one plane) still routes to the composer', () => {
        const { mesh, wall } = makeMonogonCylinder();
        expect(planOffset(mesh, wall, -0.5).kind).toBe('composer-carve');
    });
});

describe('maxInwardOffset — monogon opposing walls', () => {
    it('sees the cylinder\'s monogon bottom cap as the wall under its top cap', () => {
        const { mesh, top } = makeMonogonCylinder();
        expect(maxInwardOffset(mesh, top, new Vector3(0, 0, 1))).toBeCloseTo(5, 6);
    });

    it('measures a flared frustum from its monogon top cap (only the bottom cap can answer)', () => {
        // Wall flares from r = 2 at z = 0 to r = 3 at z = 5, so a ray
        // down from the top rim runs OUTSIDE the solid and meets nothing:
        // the only opposing wall is the monogon bottom cap under the cap's
        // interior. A corner-only measure (one rim vertex) that skips
        // < 3-corner faces reports Infinity — no wall, unclamped dent.
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 2, new Vector3(0, 0, 1));
        const baseTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 5, undefined, 1.5);
        closeBottomFromNullFaceLoop(mesh, baseTwin);
        const top = findTopFace(mesh);
        expect(maxInwardOffset(mesh, top, new Vector3(0, 0, 1))).toBeCloseTo(5, 6);
    });

    it('ignores the curved wall its own rim samples run along (no grazing hits)', () => {
        // Rim samples of the D-prism's arc cast straight down the ruled
        // wall under the arc; only the bottom cap may answer.
        const { mesh, top } = makeDPrism();
        expect(maxInwardOffset(mesh, top, new Vector3(0, 0, 1))).toBeCloseTo(5, 6);
    });
});
