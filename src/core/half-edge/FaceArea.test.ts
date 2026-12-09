/**
 * `computeFaceSurfaceArea` — the true area of a face, against closed forms
 * that do not go through the function's own quadrature.
 *
 * The Inspector's Selection card (and the Analyze tool) used to take the
 * Newell area of the face's CORNERS: 0 for a monogon cylinder wall and a
 * decal disc (one corner per loop), the chord polygon for an arc-bounded
 * face, holes never subtracted. Every "curved" assertion below failed that
 * way (it read 0 or the corner polygon); the planar controls are kept to
 * show the straight-edged answer is unchanged.
 *
 * Closed forms: a cylinder wall is `2πRH`; a frustum wall `π(R₁ + R₂)·s`
 * (slant `s`); a decal of on-surface radius `r` is `πr²` (its ring is a
 * circle in the host's isometric development); a window whose `(u, v)`
 * rectangle is `Δu × Δv` on a cylinder is `2πR·Δu × H·Δv`; an Offset cap on
 * a cylinder is `πr²(1 + d/R)` (checked independently by unrolling the rim
 * on the coaxial cylinder `R + d`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { computeFaceSurfaceArea } from './FaceArea';
import { loadHostPatchImpl } from './HostPatchCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { tessellateHalfEdge } from './EdgeTessellation';
import {
    TILT_AXIS,
    TILT_CENTER,
    cylinderWall,
    digonBand,
    frustumWall,
    surfaceAt,
    type Wall,
} from '../bsp/TessellationGateway.hostPatch.testutil';
import { HOSTS, bump, imprint, unrolledRingArea } from './DevelopedDiscBump.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

beforeAll(async () => { await loadHostPatchImpl(); });

const REL = 1e-9;
const expectRel = (got: number, exact: number, rel = REL) => {
    expect(Math.abs(got - exact) / exact).toBeLessThan(rel);
};

interface Cyl { name: string; make: () => Wall; R: number; H: number }
const CYLINDERS: Cyl[] = [
    { name: 'monogon cylinder', make: () => cylinderWall('c', 5, 8), R: 5, H: 8 },
    { name: 'monogon cylinder, rotated + tilted + off-origin', make: () => cylinderWall('t', 5, 8, TILT_CENTER.clone(), TILT_AXIS.clone()), R: 5, H: 8 },
    { name: 'monogon cylinder, building scale off-origin', make: () => cylinderWall('b', 20, 40, new Vector3(250, -130, 12)), R: 20, H: 40 },
];

/** The window as the Line tool draws it on a curved wall (ADR-026 Q8): the
 * pane is tagged `host-patch`. Returns the pane. */
function drawWindow(wall: Wall, u0: number, u1: number, v0: number, v1: number): Face {
    const { mesh, host } = wall;
    const c = [surfaceAt(host, u0, v0), surfaceAt(host, u1, v0), surfaceAt(host, u1, v1), surfaceAt(host, u0, v1)];
    const verts = c.map((p) => mesh.addVertex(p));
    const before = new Set(mesh.faces.keys());
    for (let i = 0; i < 4; i++) {
        for (const s of sketchDrawSegment(mesh, verts[i], verts[(i + 1) % 4])) {
            retagEdgeAsSurfaceTrim(mesh, s, mesh.faces.get(host.id)!);
        }
    }
    const fresh = [...mesh.faces.values()].filter((f) => !before.has(f.id));
    expect(fresh.length).toBe(1);
    tagWindowPanesAsHostPatch(mesh, host, fresh);
    expect(validateMesh(mesh)).toEqual([]);
    return mesh.faces.get(fresh[0].id)!;
}

describe('computeFaceSurfaceArea — curved rail-pair walls', () => {
    for (const c of CYLINDERS) {
        it(`${c.name}: the wall is 2πRH (the corner Newell area is 0)`, () => {
            const w = c.make();
            expectRel(computeFaceSurfaceArea(w.mesh, w.host), 2 * Math.PI * c.R * c.H);
        });

        it(`${c.name}: a decal disc is πr², the wall less it is 2πRH − πr²`, () => {
            const w = c.make();
            const r = c.R * 0.3;
            const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], r);
            const wall = w.mesh.faces.get(w.host.id)!;
            expect(wall.innerLoops.length).toBe(1);
            expectRel(computeFaceSurfaceArea(w.mesh, disc), Math.PI * r * r);
            expectRel(computeFaceSurfaceArea(w.mesh, wall), 2 * Math.PI * c.R * c.H - Math.PI * r * r);
        });

        it(`${c.name}: a drawn window (pane and holed wall) is 2πR·Δu × H·Δv`, () => {
            const w = c.make();
            const pane = drawWindow(w, 0.3, 0.42, 0.25, 0.7);
            const win = 2 * Math.PI * c.R * 0.12 * c.H * 0.45;
            expect(pane.surface.kind).toBe('host-patch');
            expectRel(computeFaceSurfaceArea(w.mesh, pane), win, 1e-7);
            expectRel(computeFaceSurfaceArea(w.mesh, w.mesh.faces.get(w.host.id)!), 2 * Math.PI * c.R * c.H - win, 1e-7);
        });
    }

    it('a window straddling the monogon seam, its pane erased: the wall less the opening', () => {
        const w = cylinderWall('c', 5, 6);
        const pane = drawWindow(w, 0.93, 0.07, 0.3, 0.7);
        w.mesh.deleteEntities(new Set([pane.id]));
        expect(validateMesh(w.mesh)).toEqual([]);
        const wall = w.mesh.faces.get(w.host.id)!;
        expect(wall.innerLoops.length).toBe(1);
        expectRel(computeFaceSurfaceArea(w.mesh, wall), 2 * Math.PI * 5 * 6 * (1 - 0.14 * 0.4), 1e-7);
    });

    it('a frustum wall is π(R₁ + R₂)·slant; with a decal, the wall plus the disc still sum to it', () => {
        const R1 = 5, R2 = 3, H = 8;
        const slant = Math.hypot(H, R1 - R2);
        const w = frustumWall(R1, H, R2 / R1);
        const lateral = Math.PI * (R1 + R2) * slant;
        expectRel(computeFaceSurfaceArea(w.mesh, w.host), lateral);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.2);
        const wall = w.mesh.faces.get(w.host.id)!;
        expectRel(computeFaceSurfaceArea(w.mesh, disc), Math.PI * 1.2 * 1.2);
        expectRel(computeFaceSurfaceArea(w.mesh, wall) + computeFaceSurfaceArea(w.mesh, disc), lateral);
    });

    it('a digon band is half the lateral area, πRH', () => {
        const w = digonBand(5, 8);
        expectRel(computeFaceSurfaceArea(w.mesh, w.host), Math.PI * 5 * 8);
    });

    it('the circular caps are πR² (the corner Newell area is 0)', () => {
        const w = cylinderWall('t', 5, 8, TILT_CENTER.clone(), TILT_AXIS.clone());
        const caps = [...w.mesh.faces.values()].filter((f) => f !== w.host);
        expect(caps.length).toBe(2);
        for (const cap of caps) expectRel(computeFaceSurfaceArea(w.mesh, cap), Math.PI * 25);
    });
});

describe('computeFaceSurfaceArea — Offset caps (host-patch at offset ≠ 0)', () => {
    for (const c of HOSTS.filter((h) => h.make().slope === 0)) {
        for (const sign of [1, -1] as const) {
            const d = sign * c.d;
            it(`${c.make().name}, d = ${d}: the cap is πr²(1 + d/R)`, () => {
                const w = c.make();
                const { disc } = imprint(w, c.center, c.r);
                const { cap } = bump(w.mesh, disc, d);
                const R = w.rAt(0);
                const exact = Math.PI * c.r * c.r * (1 + d / R);
                // Independent check of the closed form: unroll the cap's own
                // rim on the coaxial cylinder R + d.
                const ring = tessellateHalfEdge(cap.outerLoop!, 1e-9 * w.scale, w.mesh);
                expectRel(unrolledRingArea(w, ring, R + d), exact, 1e-7);
                // The rim's pre-image is traced, not read off the descriptor
                // (measured ≈ 1e-8 after the Richardson step).
                expectRel(computeFaceSurfaceArea(w.mesh, cap), exact, 1e-7);
            });
        }
    }
});

describe('computeFaceSurfaceArea — planar controls', () => {
    it('a cuboid face is its rectangle; a rotated one too', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(1, 2, 3), max: new Vector3(4, 7, 5) });
        const areas = [...mesh.faces.values()].map((f) => computeFaceSurfaceArea(mesh, f)).sort((a, b) => a - b);
        const want = [6, 6, 10, 10, 15, 15];
        areas.forEach((a, i) => expectRel(a, want[i], 1e-12));
    });

    it('a cuboid side with a drawn window: the window is subtracted', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(6, 4, 3) });
        const host = [...mesh.faces.values()].find((f) =>
            mesh.getFaceVertices(f).every((v) => Math.abs(v.position.y) < 1e-9))!;
        const verts = [new Vector3(2, 0, 1), new Vector3(4, 0, 1), new Vector3(4, 0, 2), new Vector3(2, 0, 2)].map((p) => mesh.addVertex(p));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, verts[i], verts[(i + 1) % 4]);
        const live = mesh.faces.get(host.id)!;
        expect(live.innerLoops.length).toBe(1);
        expectRel(computeFaceSurfaceArea(mesh, live), 18 - 2, 1e-12);
    });

    it('a free circle on a tilted plane is πR²', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(TILT_CENTER.clone(), 2.5, TILT_AXIS.clone());
        expectRel(computeFaceSurfaceArea(mesh, face), Math.PI * 2.5 * 2.5);
    });
});
