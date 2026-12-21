/**
 * ADR-026 Phase 4c, slice 4c-3a — the `host-patch` face kind.
 *
 * Every fixture here is the EXISTING Phase 4 window: a rectangle drawn on
 * a curved wall through the kernel calls the Line tool makes
 * (`makeFaceEdgeWithCrossings` + `retagEdgeAsSurfaceTrim`), which leaves
 * a pane bounded by two `uv-line` trims and two straight rulings. The bare
 * kernel calls still mark that pane `planar`; the Q8 retro-apply is the
 * Line tool's hook (`WindowPaneHostPatch.tagWindowPanesAsHostPatch`,
 * covered in a host test). These tests
 * re-tag it to `host-patch` by hand and check what the kind
 * buys: validator rule 18, the render path on the host's own grid, JSON,
 * undo/redo, the delete cascade, and picking.
 *
 * Hosts: a monogon cylinder (one full-circle ruled wall — the seam case),
 * a digon band (half a cylinder), and a frustum (a digon cone band). The
 * monogon also runs in a rotated + tilted + off-origin frame (the
 * axis-aligned-fixture blind spot) and at building scale.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { isSurfaceTrim, type SurfaceTrim } from './EdgeCurve';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { isEffectivelyPlanar, raycastFace } from './RuledSurface';
import {
    sampleHalfEdgeAtParameters,
} from './EdgeTessellation';
import {
    faceSurfaceFromJSON,
    faceSurfaceToJSON,
    hasRails,
    resolveRailHost,
    type FaceSurface,
} from './FaceSurface';
import { StrictMeshHistory } from '../commands/MeshHistory.testutil';
import { SnapshotCommand } from '../commands/MeshCommands';
import { tessellateMeshForBsp, BooleanTessellationRejection } from '../bsp/TessellationGateway';
import { assembleBrep } from '../bsp/AssembleBrep';
import { analyzeEditOnFace } from './FaceKindInvariantPolicy';
import { loadHostPatchImpl } from './HostPatchCore';
import { deviationOfSurface } from './RenderDeviation';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

// The implementation is lazy (first-paint budget); load it as an async
// caller would. `HostPatchCore` covers the not-yet-loaded fallbacks.
beforeAll(async () => { await loadHostPatchImpl(); });

// ─── Fixtures ────────────────────────────────────────────────────────

interface Frame {
    name: string;
    center: Vector3;
    axis: Vector3;
}

const AXIS_FRAME: Frame = { name: 'axis-aligned', center: new Vector3(0, 0, 0), axis: new Vector3(0, 0, 1) };
const TILTED_FRAME: Frame = {
    name: 'rotated+tilted+off-origin',
    center: new Vector3(13.7, -4.2, 6.9),
    axis: new Vector3(0.31, -0.52, 0.79).normalize(),
};

interface Wall {
    mesh: HalfEdgeMesh;
    host: Face;
    /** Distance of `p` from the host surface (world units). */
    offSurface: (p: Vector3) => number;
    /** Closed-form area of the host region `[u0,u1] × [v0,v1]`. */
    exactArea: (u0: number, u1: number, v0: number, v1: number) => number;
}

/** `S(u, v) = (1 − v)·A(u) + v·B(1 − u)` — the SurfaceTrim convention. */
function surfaceAt(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) throw new Error('not a rail host');
    const [a] = sampleHalfEdgeAtParameters(host.surface.railA, [u]);
    const [b] = sampleHalfEdgeAtParameters(host.surface.railB, [1 - u]);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

/** A monogon cylinder: `makeCircleEdge` + `extrudeFace`, one ruled wall. */
function monogonCylinder(R: number, H: number, frame: Frame = AXIS_FRAME): Wall {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(frame.center.clone(), R, frame.axis.clone());
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, H);
    closeBottomFromNullFaceLoop(mesh, bottom);
    const host = [...mesh.faces.values()].find(
        (f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f),
    );
    if (!host) throw new Error('fixture: no curved wall');
    const axisDir = frame.axis.clone().normalize();
    const radial = (p: Vector3) => {
        const d = p.clone().sub(frame.center);
        return d.sub(axisDir.clone().multiplyScalar(d.dot(axisDir))).length();
    };
    return {
        mesh,
        host,
        offSurface: (p) => Math.abs(radial(p) - R),
        exactArea: (u0, u1, v0, v1) => R * 2 * Math.PI * (u1 - u0) * H * (v1 - v0),
    };
}

/**
 * A digon (two half-circle arcs) extruded down by `H` with `scale` — a
 * cylinder at `scale = 1`, a frustum otherwise. Returns the band whose
 * rails bulge toward +y.
 */
function digonBand(R: number, H: number, scale: number): Wall {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(R, 0, H));
    const v2 = mesh.addVertex(new Vector3(-R, 0, H));
    const arc = (s: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, H), normal: new Vector3(0, 0, 1),
        radius: R, startAngle: s, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(v1, v2, arc(0));
    mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = [...mesh.faces.values()][0];
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -H, undefined, scale);
    closeBottomFromNullFaceLoop(mesh, bot);
    const host = [...mesh.faces.values()].find((f) => {
        if (f.surface.kind !== 'ruled' || isEffectivelyPlanar(mesh, f)) return false;
        return sampleHalfEdgeAtParameters((f.surface as { railA: HalfEdge }).railA, [0.5])[0].y > 0;
    });
    if (!host) throw new Error('fixture: no curved band');
    // Radius as a function of height (the band is coaxial about z).
    const rBottom = R * scale;
    const rAt = (z: number) => rBottom + (R - rBottom) * (z / H);
    const slant = Math.hypot(H, R - rBottom);
    // Rail radii in the trim convention, read off the surface itself.
    const rA = Math.hypot(surfaceAt(host, 0.5, 0).x, surfaceAt(host, 0.5, 0).y);
    const rB = Math.hypot(surfaceAt(host, 0.5, 1).x, surfaceAt(host, 0.5, 1).y);
    return {
        mesh,
        host,
        offSurface: (p) => Math.abs(Math.hypot(p.x, p.y) - rAt(p.z)) * (H / slant),
        // A cone band: area element Θ·r(v)·L du dv with r linear in v.
        exactArea: (u0, u1, v0, v1) =>
            Math.PI * (u1 - u0) * slant * (rA * (v1 - v0) + (rB - rA) * (v1 * v1 - v0 * v0) / 2),
    };
}

/** The window's `(u, v)` rectangle on its host. */
interface Win { u0: number; u1: number; v0: number; v1: number }

/**
 * Author the window exactly as the Line tool does, and return the pane
 * face (the face bounded by the new trims). Authoring leaves it `planar`.
 */
function drawWindow(wall: Wall, w: Win, opts: { skipRetag?: number } = {}): Face {
    const { mesh, host } = wall;
    const corners = [
        surfaceAt(host, w.u0, w.v0), surfaceAt(host, w.u1, w.v0),
        surfaceAt(host, w.u1, w.v1), surfaceAt(host, w.u0, w.v1),
    ];
    const verts = corners.map((p) => mesh.addVertex(p));
    const drawn: HalfEdge[] = [];
    for (let i = 0; i < 4; i++) {
        const segs = sketchDrawSegment(mesh, verts[i], verts[(i + 1) % 4]);
        const live = mesh.faces.get(host.id)!;
        if (opts.skipRetag !== i) for (const s of segs) retagEdgeAsSurfaceTrim(mesh, s, live);
        drawn.push(...segs);
    }
    const pane = [...mesh.faces.values()].find(
        (f) => f !== mesh.faces.get(host.id) && mesh.getFaceHalfEdges(f).some((h) => drawn.includes(h) || drawn.includes(h.twin!)),
    );
    if (!pane) throw new Error('fixture: no pane');
    return pane;
}

function toHostPatch(pane: Face, host: Face): void {
    pane.surface = { kind: 'host-patch', hostFaceId: host.id, offset: 0 };
}

// ─── Render-soup measurement ─────────────────────────────────────────

interface Soup {
    positions: Float32Array;
    tris: Uint32Array;
    faceOf: Uint32Array;
    ids: Map<string, number>;
}

function render(mesh: HalfEdgeMesh): Soup {
    const ids = new Map<string, number>();
    let k = 1;
    for (const f of mesh.faces.values()) ids.set(f.id, k++);
    const gl = halfEdgeToMeshGL(mesh, 0, undefined, ids);
    return { positions: gl.vertProperties, tris: gl.triVerts, faceOf: gl.faceID!, ids };
}

function pt(s: Soup, i: number): Vector3 {
    return new Vector3(s.positions[3 * i], s.positions[3 * i + 1], s.positions[3 * i + 2]);
}

/** Every directed edge must have its reverse (watertight, consistently
 * wound). On an index soup a T-junction leaves an unmatched edge, so 0
 * here also means T-junction-free. */
function openDirectedEdges(tri: Uint32Array): number {
    const seen = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (const [a, b] of [[tri[i], tri[i + 1]], [tri[i + 1], tri[i + 2]], [tri[i + 2], tri[i]]]) {
            const key = `${a}|${b}`, rev = `${b}|${a}`;
            if (seen.get(rev)) seen.set(rev, seen.get(rev)! - 1);
            else seen.set(key, (seen.get(key) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const n of seen.values()) open += Math.abs(n);
    return open;
}

interface FaceStats { tris: number; area: number; maxOff: number; verts: Set<number>; boundary: Set<number> }

function faceStats(s: Soup, face: Face, off: (p: Vector3) => number): FaceStats {
    const id = s.ids.get(face.id)!;
    let area = 0, maxOff = 0, n = 0;
    const verts = new Set<number>();
    const edgeUse = new Map<string, number>();
    for (let t = 0; t < s.tris.length / 3; t++) {
        if (s.faceOf[t] !== id) continue;
        n++;
        const idx = [s.tris[3 * t], s.tris[3 * t + 1], s.tris[3 * t + 2]];
        const [a, b, c] = idx.map((i) => pt(s, i));
        area += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
        const cen = a.clone().add(b).add(c).divideScalar(3);
        maxOff = Math.max(maxOff, off(cen));
        for (let e = 0; e < 3; e++) {
            verts.add(idx[e]);
            const lo = Math.min(idx[e], idx[(e + 1) % 3]), hi = Math.max(idx[e], idx[(e + 1) % 3]);
            edgeUse.set(`${lo}|${hi}`, (edgeUse.get(`${lo}|${hi}`) ?? 0) + 1);
        }
    }
    const boundary = new Set<number>();
    for (const [k, c] of edgeUse) if (c === 1) for (const i of k.split('|')) boundary.add(Number(i));
    return { tris: n, area, maxOff, verts, boundary };
}

// ─── The matrix ──────────────────────────────────────────────────────

interface Case {
    name: string;
    build: () => Wall;
    win: Win;
}

const CASES: Case[] = [
    { name: 'monogon cylinder', build: () => monogonCylinder(5, 8), win: { u0: 0.125, u1: 0.375, v0: 0.2, v1: 0.55 } },
    { name: 'monogon cylinder, P frame', build: () => monogonCylinder(5, 8, TILTED_FRAME), win: { u0: 0.3, u1: 0.45, v0: 0.3, v1: 0.7 } },
    { name: 'digon band', build: () => digonBand(5, 8, 1), win: { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 } },
    { name: 'frustum', build: () => digonBand(5, 8, 0.6), win: { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 } },
    { name: 'monogon cylinder, building scale, P frame', build: () => monogonCylinder(40, 30, TILTED_FRAME), win: { u0: 0.55, u1: 0.62, v0: 0.1, v1: 0.45 } },
];

describe('ADR-026 4c-3a — a Phase 4 pane re-tagged to host-patch', () => {
    for (const c of CASES) {
        describe(c.name, () => {
            it('the bare kernel calls still mark the pane planar (Q8 re-tags it in the Line tool)', () => {
                const wall = c.build();
                const pane = drawWindow(wall, c.win);
                expect(pane.surface.kind).toBe('planar');
                const kinds = wall.mesh.getFaceHalfEdges(pane).map((h) => h.curve.type).sort();
                expect(kinds).toEqual(['line', 'line', 'surface-trim', 'surface-trim']);
            });

            it('V: the validator is clean with rule 18 engaged', () => {
                const wall = c.build();
                const pane = drawWindow(wall, c.win);
                toHostPatch(pane, wall.host);
                expect(validateMesh(wall.mesh)).toEqual([]);
            });

            it('A + W: the patch is the host region inside the window, the soup is watertight and the rim is shared', () => {
                const plain = c.build();
                const plainHost = faceStats(render(plain.mesh), plain.host, plain.offSurface);

                const wall = c.build();
                const pane = drawWindow(wall, c.win);
                toHostPatch(pane, wall.host);
                const soup = render(wall.mesh);
                expect(openDirectedEdges(soup.tris)).toBe(0);

                const host = faceStats(soup, wall.mesh.faces.get(wall.host.id)!, wall.offSurface);
                const patch = faceStats(soup, pane, wall.offSurface);
                expect(patch.tris).toBeGreaterThan(4);
                // The patch is exactly what the trimmed host gave up: same
                // grid, same cells, so the areas add back up to the
                // unholed wall to rounding.
                expect(Math.abs(host.area + patch.area - plainHost.area) / plainHost.area).toBeLessThan(1e-6);
                // …and that is the closed-form area of the window region,
                // to the render chord budget.
                const exact = wall.exactArea(c.win.u0, c.win.u1, c.win.v0, c.win.v1);
                expect(Math.abs(patch.area - exact) / exact).toBeLessThan(2e-3);
                // Rim coherence: every patch rim vertex is a host vertex —
                // the same INDEX, not merely a nearby point.
                expect(patch.boundary.size).toBeGreaterThan(8);
                for (const i of patch.boundary) expect(host.verts.has(i)).toBe(true);
            });

            it('the pane-sag control: planar-marked sags off the wall, host-patch stays on it', () => {
                const wall = c.build();
                const pane = drawWindow(wall, c.win);
                const planar = faceStats(render(wall.mesh), pane, wall.offSurface);
                toHostPatch(pane, wall.host);
                const patch = faceStats(render(wall.mesh), pane, wall.offSurface);
                // The patch hugs the wall within the render chord budget
                // (sagitta of one grid column)…
                expect(patch.maxOff).toBeLessThanOrEqual(deviationOfSurface(wall.host) * 1.05);
                // …where the planar lie sits many budgets off it.
                expect(planar.maxOff).toBeGreaterThan(10 * CHORD_5MM);
            });

            it('save / load keeps the patch exact', () => {
                const wall = c.build();
                const pane = drawWindow(wall, c.win);
                toHostPatch(pane, wall.host);
                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(wall.mesh.toJSON());
                expect(validateMesh(loaded)).toEqual([]);
                const lp = loaded.faces.get(pane.id)!;
                expect(lp.surface).toEqual({ kind: 'host-patch', hostFaceId: wall.host.id, offset: 0 });
                const before = faceStats(render(wall.mesh), pane, wall.offSurface);
                const after = faceStats(render(loaded), lp, wall.offSurface);
                expect(after.area).toBeCloseTo(before.area, 9);
                expect(after.maxOff).toBeLessThanOrEqual(deviationOfSurface(wall.host) * 1.05);
                // R: the trims still evaluate onto the wall after load.
                for (const h of loaded.getFaceHalfEdges(lp)) {
                    if (!isSurfaceTrim(h.curve)) continue;
                    expect(wall.offSurface(h.vertex.position)).toBeLessThan(1e-9 * 100);
                }
            });
        });
    }
});

describe('ADR-026 4c-3a — seam straddle on a monogon wall (S)', () => {
    /**
     * A window centered on the seam ruling (θ = 0, u = 0). Authoring stores
     * each horizontal trim continuous across the seam (`|Δu| ≤ ½`, the
     * ADR's S-b reading, fixed with Q8); the fixture shifts
     * every endpoint into `(−½, ½]` so the ring genuinely straddles
     * `u = 0` whichever way each trim was drawn.
     */
    function straddlingPane(): { wall: Wall; pane: Face } {
        const wall = monogonCylinder(5, 8);
        const pane = drawWindow(wall, { u0: 11 / 12, u1: 1 / 12, v0: 0.2, v1: 0.55 });
        for (const h of wall.mesh.halfEdges.values()) {
            if (!isSurfaceTrim(h.curve) || h.curve.uvCurve.type !== 'uv-line') continue;
            const c = { ...h.curve.uvCurve };
            if (c.start[0] > 0.5) c.start = [c.start[0] - 1, c.start[1]];
            if (c.end[0] > 0.5) c.end = [c.end[0] - 1, c.end[1]];
            if (c.start !== h.curve.uvCurve.start || c.end !== h.curve.uvCurve.end) rewriteEdgeCurve<SurfaceTrim>(h, (t) => { t.uvCurve = c; });
        }
        // A pane on a curved wall is a host-patch (the Line tool tags it so).
        toHostPatch(pane, wall.host);
        return { wall, pane };
    }

    it('the straddling trims evaluate the short way (on the wall, across the seam)', () => {
        const { wall } = straddlingPane();
        expect(validateMesh(wall.mesh)).toEqual([]);
    });

    it('host and patch share one seam shift: watertight, rim shared, area exact, no sag', () => {
        const plain = monogonCylinder(5, 8);
        const plainHost = faceStats(render(plain.mesh), plain.host, plain.offSurface);
        const { wall, pane } = straddlingPane();
        toHostPatch(pane, wall.host);
        expect(validateMesh(wall.mesh)).toEqual([]);
        const soup = render(wall.mesh);
        expect(openDirectedEdges(soup.tris)).toBe(0);
        const host = faceStats(soup, wall.mesh.faces.get(wall.host.id)!, wall.offSurface);
        const patch = faceStats(soup, pane, wall.offSurface);
        expect(Math.abs(host.area + patch.area - plainHost.area) / plainHost.area).toBeLessThan(1e-6);
        const exact = wall.exactArea(0, 2 / 12, 0.2, 0.55);
        expect(Math.abs(patch.area - exact) / exact).toBeLessThan(2e-3);
        for (const i of patch.boundary) expect(host.verts.has(i)).toBe(true);
        expect(patch.maxOff).toBeLessThanOrEqual(deviationOfSurface(wall.host) * 1.05);
    });
});

describe('ADR-026 4c-3a — nested patch resolves to the same rail host', () => {
    it('a pane inside a pane: both name the wall, the outer is an annulus', () => {
        const plain = monogonCylinder(5, 8);
        const plainHost = faceStats(render(plain.mesh), plain.host, plain.offSurface);
        const wall = monogonCylinder(5, 8);
        const outer = drawWindow(wall, { u0: 0.1, u1: 0.4, v0: 0.15, v1: 0.75 });
        toHostPatch(outer, wall.host);
        // The Line tool's host lookup: a patch resolves to its rail host.
        expect(resolveRailHost(outer, wall.mesh.faces)).toBe(wall.mesh.faces.get(wall.host.id));
        const inner = drawWindow(wall, { u0: 0.2, u1: 0.3, v0: 0.3, v1: 0.5 });
        // Line-tool authoring does not route a loop drawn on a curved pane
        // as that pane's hole (its containment test is planar); the 4c-3b
        // imprint op builds nesting directly, with `punchHole`. Do the
        // same here: the far side of the inner pane's loop becomes the
        // outer pane's inner loop.
        const outerLive = wall.mesh.faces.get(outer.id)!;
        if (outerLive.innerLoops.length === 0) wall.mesh.punchHole(outerLive, inner.outerLoop!.twin!);
        expect(outerLive.innerLoops.length).toBe(1);
        toHostPatch(inner, wall.host);
        expect(validateMesh(wall.mesh)).toEqual([]);

        const soup = render(wall.mesh);
        expect(openDirectedEdges(soup.tris)).toBe(0);
        const host = faceStats(soup, wall.mesh.faces.get(wall.host.id)!, wall.offSurface);
        const o = faceStats(soup, wall.mesh.faces.get(outer.id)!, wall.offSurface);
        const i = faceStats(soup, inner, wall.offSurface);
        expect(Math.abs(host.area + o.area + i.area - plainHost.area) / plainHost.area).toBeLessThan(1e-6);
        const annulus = wall.exactArea(0.1, 0.4, 0.15, 0.75) - wall.exactArea(0.2, 0.3, 0.3, 0.5);
        expect(Math.abs(o.area - annulus) / annulus).toBeLessThan(2e-3);
        for (const v of i.boundary) expect(o.verts.has(v)).toBe(true);
    });
});

describe('ADR-026 4c-3a — validator rule 18', () => {
    function fixture() {
        const wall = digonBand(5, 8, 1);
        const pane = drawWindow(wall, { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 });
        toHostPatch(pane, wall.host);
        return { wall, pane };
    }
    const rule18 = (mesh: HalfEdgeMesh) => validateMesh(mesh).filter((e) => e.includes('host-patch'));

    it('positive: the re-tagged pane is clean', () => {
        expect(rule18(fixture().wall.mesh)).toEqual([]);
    });

    it('(a) a dangling host id', () => {
        const { wall, pane } = fixture();
        pane.surface = { kind: 'host-patch', hostFaceId: 'no-such-face', offset: 0 };
        expect(rule18(wall.mesh).join('\n')).toMatch(/does not resolve/);
    });

    it('(a) a patch naming itself', () => {
        const { wall, pane } = fixture();
        pane.surface = { kind: 'host-patch', hostFaceId: pane.id, offset: 0 };
        expect(rule18(wall.mesh).join('\n')).toMatch(/names the patch itself/);
    });

    it('(b) a chain — the host is itself a host-patch', () => {
        const { wall, pane } = fixture();
        const other = [...wall.mesh.faces.values()].find(
            (f) => f !== pane && f.surface.kind === 'planar',
        )!;
        other.surface = { kind: 'host-patch', hostFaceId: wall.host.id, offset: 0 };
        pane.surface = { kind: 'host-patch', hostFaceId: other.id, offset: 0 };
        expect(rule18(wall.mesh).join('\n')).toMatch(/no chains/);
    });

    it('(c) a host with no rail pair', () => {
        const { wall, pane } = fixture();
        const cap = [...wall.mesh.faces.values()].find((f) => f !== pane && f.surface.kind === 'planar')!;
        pane.surface = { kind: 'host-patch', hostFaceId: cap.id, offset: 0 };
        expect(rule18(wall.mesh).join('\n')).toMatch(/exposes no rail pair/);
    });

    it('(d) a non-finite offset', () => {
        const { wall, pane } = fixture();
        pane.surface = { kind: 'host-patch', hostFaceId: wall.host.id, offset: Number.NaN };
        expect(rule18(wall.mesh).join('\n')).toMatch(/not finite/);
    });

    it('(e) trims on a different rail host', () => {
        const { wall, pane } = fixture();
        const otherBand = [...wall.mesh.faces.values()].find(
            (f) => f.id !== wall.host.id && f.surface.kind === 'ruled' && !isEffectivelyPlanar(wall.mesh, f),
        )!;
        pane.surface = { kind: 'host-patch', hostFaceId: otherBand.id, offset: 0 };
        expect(rule18(wall.mesh).join('\n')).toMatch(/not the patch's host/);
    });

    it('(e) an offset patch whose trims are at offset 0', () => {
        const { wall, pane } = fixture();
        pane.surface = { kind: 'host-patch', hostFaceId: wall.host.id, offset: 0.25 };
        const errs = rule18(wall.mesh).join('\n');
        expect(errs).toMatch(/trim offset 0 != patch offset 0.25/);
        expect(errs).toMatch(/at offset 0.25/);
    });

    it('(e) a straight edge that is a chord, not a ruling', () => {
        const wall = digonBand(5, 8, 1);
        // Leave the bottom (curving) edge a plain line: its chord cuts
        // under the wall by the sagitta.
        const pane = drawWindow(wall, { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 }, { skipRetag: 0 });
        toHostPatch(pane, wall.host);
        expect(rule18(wall.mesh).join('\n')).toMatch(/must be a ruling of the host/);
    });
});

describe('ADR-026 4c-3a — lifecycle', () => {
    it('undo / redo restore byte-identical JSON', () => {
        const wall = monogonCylinder(5, 8);
        const pane = drawWindow(wall, { u0: 0.125, u1: 0.375, v0: 0.2, v1: 0.55 });
        const cm = new StrictMeshHistory();
        const before = JSON.stringify(wall.mesh.toJSON());
        cm.execute(new SnapshotCommand(wall.mesh, () => {
            const live = wall.mesh.faces.get(pane.id)!;
            toHostPatch(live, wall.host);
        }, 'retag pane'));
        const after = JSON.stringify(wall.mesh.toJSON());
        expect(after).not.toBe(before);
        expect(after).toContain('"host-patch"');
        cm.undo();
        expect(JSON.stringify(wall.mesh.toJSON())).toBe(before);
        cm.redo();
        expect(JSON.stringify(wall.mesh.toJSON())).toBe(after);
        expect(validateMesh(wall.mesh)).toEqual([]);
    });

    it('deleting the host cascades the trims AND the patch — no dangling id', () => {
        const wall = digonBand(5, 8, 1);
        const pane = drawWindow(wall, { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 });
        toHostPatch(pane, wall.host);
        wall.mesh.deleteEntities(new Set([wall.host.id]));
        expect(wall.mesh.faces.has(wall.host.id)).toBe(false);
        expect(wall.mesh.faces.has(pane.id)).toBe(false);
        for (const f of wall.mesh.faces.values()) {
            if (f.surface.kind === 'host-patch') expect(wall.mesh.faces.has(f.surface.hostFaceId)).toBe(true);
        }
        for (const h of wall.mesh.halfEdges.values()) {
            if (isSurfaceTrim(h.curve)) expect(wall.mesh.faces.has(h.curve.hostFaceId)).toBe(true);
        }
        const dangling = validateMesh(wall.mesh).filter((e) => /dangling|host-patch|surface-trim/.test(e));
        expect(dangling).toEqual([]);
    });

    it('deleting only the patch leaves the host and its trims alone', () => {
        const wall = digonBand(5, 8, 1);
        const pane = drawWindow(wall, { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 });
        toHostPatch(pane, wall.host);
        const trims = [...wall.mesh.halfEdges.values()].filter((h) => isSurfaceTrim(h.curve)).length;
        wall.mesh.deleteEntities(new Set([pane.id]));
        expect(wall.mesh.faces.has(wall.host.id)).toBe(true);
        expect([...wall.mesh.halfEdges.values()].filter((h) => isSurfaceTrim(h.curve)).length).toBe(trims);
    });
});

describe('ADR-026 4c-5 — a host-patch pane picks ON the wall (4c-3a pinned the planar pick; 4c-5 supersedes it)', () => {
    // 4c-3a asserted re-tagging a pane to `host-patch` left its pick
    // unchanged (the planar-pane answer, sagging behind the wall). Slice
    // 4c-5 gives `host-patch` its own branch: the pane is picked on its
    // host's strip, inside its ring, so its hit now lies ON the wall; the
    // wall itself is trimmed by the window; beside the window nothing
    // changes.
    for (const c of CASES) {
        it(`${c.name}: the pane's hit is on the wall, the wall is trimmed, beside it is unchanged`, () => {
            const wall = c.build();
            const pane = drawWindow(wall, c.win);
            const mid = surfaceAt(wall.host, (c.win.u0 + c.win.u1) / 2, (c.win.v0 + c.win.v1) / 2);
            const other = surfaceAt(wall.host, (c.win.u0 + c.win.u1) / 2 + 0.2, (c.win.v0 + c.win.v1) / 2);
            const rays = [mid, other].map((target) => {
                const away = target.clone().sub(surfaceAt(wall.host, (c.win.u0 + c.win.u1) / 2 + 0.5, 0.5));
                const origin = target.clone().addScaledVector(away.normalize(), 20);
                return new Ray(origin, target.clone().sub(origin).normalize());
            });
            const pick = (f: Face) => rays.map((r) => {
                const out = new Vector3();
                return raycastFace(f, wall.mesh.getFaceVertices(f), r, out) ? out : null;
            });
            const hostBefore = pick(wall.mesh.faces.get(wall.host.id)!);
            toHostPatch(pane, wall.host);
            const [paneMid, paneOther] = pick(pane);
            const scale = mid.distanceTo(surfaceAt(wall.host, 0, 0)) + 1;
            expect(paneMid).not.toBeNull();
            expect(wall.offSurface(paneMid!)).toBeLessThan(2e-3 * scale);
            expect(paneMid!.distanceTo(mid)).toBeLessThan(2e-3 * scale);
            expect(paneOther).toBeNull();
            const [hostMid, hostOther] = pick(wall.mesh.faces.get(wall.host.id)!);
            // Through the window the wall is trimmed: no hit at the window.
            expect(hostMid === null || hostMid.distanceTo(mid) > 1e-2 * scale).toBe(true);
            expect(hostOther?.toArray()).toEqual(hostBefore[1]?.toArray());
        });
    }
});

describe('ADR-026 4c-4 — the BSP gateway emits a host-patch pane on its host\'s frame', () => {
    // 4c-3a refused every host-patch here (`host-patch-unsupported`); 4c-4
    // emits an on-wall pane and keeps the refusal only for a pane lifted
    // off the wall (the 4c-7 Offset cap, which no producer makes yet).
    it('an offset-0 pane tessellates on the wall and the soup closes', () => {
        const wall = digonBand(5, 8, 1);
        const win = { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 };
        const pane = drawWindow(wall, win);
        toHostPatch(pane, wall.host);
        const polys = tessellateMeshForBsp(wall.mesh, 'A');
        const panePolys = polys.filter((p) => p.sourceFace?.faceId === pane.id);
        expect(panePolys.length).toBeGreaterThan(8);
        let area = 0;
        let worst = 0;
        for (const p of panePolys) {
            const [a, b, c] = p.vertices;
            area += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
            for (const v of p.vertices) worst = Math.max(worst, wall.offSurface(v));
        }
        // On the wall (vertices ON the surface, not a flat pane's sag) and
        // the inscribed-strip area of the region, within the chord budget.
        expect(worst).toBeLessThan(1e-9);
        const exact = wall.exactArea(win.u0, win.u1, win.v0, win.v1);
        expect(area).toBeLessThan(exact);
        expect(area).toBeGreaterThan(exact * 0.999);
        const brep = assembleBrep(polys);
        expect(validateMesh(brep, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a pane lifted off the wall (offset ≠ 0) is still refused with host-patch-unsupported', () => {
        const wall = digonBand(5, 8, 1);
        const pane = drawWindow(wall, { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 });
        pane.surface = { kind: 'host-patch', hostFaceId: wall.host.id, offset: 0.25 };
        let caught: unknown = null;
        try { tessellateMeshForBsp(wall.mesh, 'A'); } catch (e) { caught = e; }
        expect(caught).toBeInstanceOf(BooleanTessellationRejection);
        expect((caught as BooleanTessellationRejection).reason).toBe('host-patch-unsupported');
        expect((caught as BooleanTessellationRejection).faceId).toBe(pane.id);
    });
});

describe('ADR-026 4c-3a — FaceSurface JSON', () => {
    it('round-trips, including a non-zero offset', () => {
        for (const s of [
            { kind: 'host-patch', hostFaceId: 'wall-1', offset: 0 },
            { kind: 'host-patch', hostFaceId: 'wall-1', offset: -0.375 },
        ] as FaceSurface[]) {
            const json = faceSurfaceToJSON(s);
            expect(json).toEqual(s);
            expect(faceSurfaceFromJSON(JSON.parse(JSON.stringify(json)), new Map())).toEqual(s);
        }
    });

    it('a missing offset reads as 0; the id is resolved at use (rule 18), not at load', () => {
        expect(faceSurfaceFromJSON({ kind: 'host-patch', hostFaceId: 'w' } as never, new Map()))
            .toEqual({ kind: 'host-patch', hostFaceId: 'w', offset: 0 });
    });
});

describe('ADR-026 4c-3a — converter fixes on the render path the patch shares', () => {
    it('a holed wall at building scale converts (the trimmed grid no longer spreads into push)', () => {
        // Pre-fix: `tris.push(...trimmed)` — the spread-argument
        // crash, surviving on the holed branch. Any window on a monogon
        // wall past R ≈ 20 threw RangeError out of the converter.
        const wall = monogonCylinder(40, 30);
        drawWindow(wall, { u0: 0.1, u1: 0.2, v0: 0.2, v1: 0.5 });
        expect(() => halfEdgeToMeshGL(wall.mesh, 0)).not.toThrow();
        expect(openDirectedEdges(halfEdgeToMeshGL(wall.mesh, 0).triVerts)).toBe(0);
    });

    it('a window whose sill sits exactly on a grid row stays watertight (collinear border points)', () => {
        // The digon band's grid has N = 37, so v = 0.25 is row 9: the sill
        // is collinear with the dense border samples (0, 0.25) / (1, 0.25),
        // and earcut spanned a border edge across them (75 open directed
        // edges down the far ruling). Stage 1.5 now repairs outer-ring
        // points too. The pane stays `planar` here — this is the host.
        const wall = digonBand(5, 8, 1);
        drawWindow(wall, { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 });
        expect(openDirectedEdges(halfEdgeToMeshGL(wall.mesh, 0).triVerts)).toBe(0);
    });
});

describe('ADR-026 4c-3a — ADR-043 host-patch policy', () => {
    function fixture() {
        const wall = digonBand(5, 8, 1);
        const pane = drawWindow(wall, { u0: 0.3, u1: 0.62, v0: 0.25, v1: 0.6 });
        toHostPatch(pane, wall.host);
        return { wall, pane };
    }

    it('refuses to move a pane vertex, edge or the pane itself off the wall', () => {
        const { wall, pane } = fixture();
        const v = wall.mesh.getFaceVertices(pane)[0];
        const e = wall.mesh.getFaceHalfEdges(pane)[0];
        const d = new Vector3(0, 0.1, 0);
        for (const edit of [
            { kind: 'translate-vertex', vertex: v, delta: d },
            { kind: 'translate-edge', edge: e, delta: d },
            { kind: 'translate-face', face: pane, delta: d },
            { kind: 'rotate-face', face: pane, axis: new Vector3(0, 0, 1), pivot: new Vector3(), angle: 0.1 },
            { kind: 'collapse-edge', edge: e },
        ] as const) {
            const a = analyzeEditOnFace(pane, edit, wall.mesh);
            expect(a.permitted).toBe('reject');
            expect(a.brokenInvariants[0].invariant).toBe('host-surface-incidence');
        }
    });

    it('permits zero moves, unrelated vertices, nested openings, and healing into the wall', () => {
        const { wall, pane } = fixture();
        const v = wall.mesh.getFaceVertices(pane)[0];
        const far = [...wall.mesh.vertices.values()].find((x) => !wall.mesh.getFaceVertices(pane).includes(x))!;
        expect(analyzeEditOnFace(pane, { kind: 'translate-vertex', vertex: v, delta: new Vector3() }, wall.mesh).permitted).toBe('permit');
        expect(analyzeEditOnFace(pane, { kind: 'translate-vertex', vertex: far, delta: new Vector3(1, 0, 0) }, wall.mesh).permitted).toBe('permit');
        expect(analyzeEditOnFace(pane, { kind: 'split-face-by-loop', face: pane, innerLoopVertices: [] }, wall.mesh).permitted).toBe('permit');
        const rim = wall.mesh.getFaceHalfEdges(pane)[0];
        const heal = analyzeEditOnFace(pane, { kind: 'merge-faces-across-edge', edge: rim }, wall.mesh);
        expect(heal.permitted).toBe('permit');
        expect(heal.resultKind).toBe('ruled');
    });

    it('confirms a straight split and rejects a merge into a different surface', () => {
        const { wall, pane } = fixture();
        const [a, , c] = wall.mesh.getFaceVertices(pane);
        expect(analyzeEditOnFace(pane, { kind: 'split-face-by-edge', face: pane, fromV: a, toV: c }, wall.mesh).permitted).toBe('confirm');
        const rim = wall.mesh.getFaceHalfEdges(pane)[0];
        const host = wall.mesh.faces.get(wall.host.id)!;
        host.surface = { kind: 'planar' };
        expect(analyzeEditOnFace(pane, { kind: 'merge-faces-across-edge', edge: rim }, wall.mesh).permitted).toBe('reject');
    });
});
