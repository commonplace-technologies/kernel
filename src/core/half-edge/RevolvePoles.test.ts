/**
 * ADR-028 R4 slice 2 — a profile that ends on its axis revolves to an
 * exact result. A straight profile edge from the pole sweeps a cone tip
 * (a `trimmed-rail` face whose rail B is the apex) or, square to the axis,
 * a flat disc sector (`planar`); the band beside it is exact through
 * slice 1.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { revolveOpenProfile } from './Revolve';
import { exactRevolutionWalls, poleFaceSurface, reconcilePoleFaces, revolveMeridianIsSimple, revolveStations } from './RevolveExact';
import { halfEdgeToMeshGL, type MeshGLSoup } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { isArc } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { railIsPoint } from '../math/RailPairSurface';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { raycastFace } from './RuledSurface';
import { faceFillTriangles } from './FaceFillTriangles';
import { addCuboidShell } from './CuboidBuilder';
import { meshDifference } from '../bsp/MeshBoolean';
import { recordRevolve } from './RecordRevolution';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { traceRuledIntersection } from '../math/RuledRuledIntersection';
import type { RailPairValue } from '../math/RailPairSurface';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;
beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

type Axis = { origin: Vector3; direction: Vector3 };
const AXIS: Axis = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };

/** A profile in `(r, z)` about `axis`: `r` along a direction square to it. */
function place(rz: ReadonlyArray<readonly [number, number]>, axis: Axis = AXIS): Vector3[] {
    const d = axis.direction.clone().normalize();
    const e = new Vector3(1, 0, 0).addScaledVector(d, -d.x);
    if (e.lengthSq() < 1e-6) e.set(0, 1, 0).addScaledVector(d, -d.y);
    e.normalize();
    return rz.map(([r, z]) => axis.origin.clone().addScaledVector(e, r).addScaledVector(d, z));
}

/** Solid of revolution of a profile closed along the axis, turned through `sweep`. */
function profileVolume(rz: ReadonlyArray<readonly [number, number]>, sweep: number): number {
    let v = 0;
    for (let i = 0; i + 1 < rz.length; i++) {
        const [r1, z1] = rz[i];
        const [r2, z2] = rz[i + 1];
        v += (z1 - z2) * (r1 * r1 + r1 * r2 + r2 * r2);
    }
    return Math.abs(v) * sweep / 6;
}

function revolve(rz: ReadonlyArray<readonly [number, number]>, sweep: number, axis: Axis = AXIS) {
    const mesh = new HalfEdgeMesh();
    const verts = place(rz, axis).map((p) => mesh.addVertex(p));
    const stations = revolveStations(sweep);
    const { sideFaces, capFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
    const arcs = exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations);
    return { mesh, sideFaces, capFaces, arcs, stations };
}

/** Edges of a soup used by other than exactly two triangles. */
function openEdges(soup: MeshGLSoup): number {
    const uses = new Map<string, number>();
    const t = soup.triVerts;
    for (let i = 0; i < t.length; i += 3) {
        for (let k = 0; k < 3; k++) {
            const a = t[i + k], b = t[i + (k + 1) % 3];
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            uses.set(key, (uses.get(key) ?? 0) + 1);
        }
    }
    return [...uses.values()].filter((n) => n !== 2).length;
}

function soupVolume(mesh: HalfEdgeMesh): { volume: number; open: number } {
    const soup = halfEdgeToMeshGL(mesh, 1);
    const { Manifold, Mesh } = wasm;
    // Unsigned: outside a command nothing orients the shell.
    return { volume: Math.abs(new Manifold(new Mesh(soup)).volume()), open: openEdges(soup) };
}

/**
 * The part of the cone `r = 3 (1 − z / 4)` above `z0` inside the square
 * column `|x|, |y| ≤ a`: each slice is a disc clipped by the square.
 */
function coneInBox(a: number, z0: number): number {
    const slice = (r: number): number => {
        if (r <= a) return Math.PI * r * r;
        if (r >= a * Math.SQRT2) return 4 * a * a;
        return Math.PI * r * r - 4 * (r * r * Math.acos(a / r) - a * Math.sqrt(r * r - a * a));
    };
    const n = 2000;
    let v = 0;
    for (let i = 0; i < n; i++) {
        const z = z0 + ((i + 0.5) / n) * (4 - z0);
        v += slice(3 * (1 - z / 4)) * ((4 - z0) / n);
    }
    return v;
}

const tips = (mesh: HalfEdgeMesh): Face[] => [...mesh.faces.values()].filter(
    (f) => f.surface.kind === 'trimmed-rail' && railIsPoint(f.surface.rails.railB));

const CONE: Array<[number, number]> = [[0, 4], [3, 0], [0, 0]];
/** A frustum on a cylinder, a flat disc at each end. */
const FRUSTUM_ON_CYLINDER: Array<[number, number]> = [[0, 6], [1.5, 6], [3, 4], [3, 0], [0, 0]];
/** A pointed dome of straight edges, closed by a flat disc at its base. */
const DOME: Array<[number, number]> = [[0, 5], [1.5, 4.5], [2.5, 3.5], [3, 2], [3, 0], [0, 0]];

describe('ADR-028 R4 slice 2 — a pole revolves exact', () => {
    it('a cone: tip faces on the cone, a flat disc, every rim an arc, volume πr²h/3', () => {
        const { mesh, arcs } = revolve(CONE, 2 * Math.PI);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        // One rim ring of 4 quarter arcs; 4 cone tips and 4 disc sectors.
        expect(arcs).toBe(4);
        expect(tips(mesh)).toHaveLength(4);
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'planar')).toHaveLength(4);
        for (const h of mesh.halfEdges.values()) {
            if (!isArc(h.curve)) continue;
            expect(Math.hypot(h.curve.center.x, h.curve.center.y)).toBeLessThan(1e-12);
            expect(Math.abs(h.curve.sweepAngle)).toBeLessThanOrEqual(Math.PI / 2 + 1e-9);
        }
        // Genus 0.
        expect(mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size).toBe(2);
        const { volume, open } = soupVolume(mesh);
        expect(open).toBe(0);
        const exact = Math.PI * 9 * 4 / 3;
        expect(Math.abs(volume - exact) / exact).toBeLessThan(5e-3);
    });

    for (const [label, rz] of [['a frustum on a cylinder', FRUSTUM_ON_CYLINDER], ['a pointed dome of straight edges', DOME]] as const) {
        it(`${label}: every band exact, closed, volume by Pappus`, () => {
            const { mesh, arcs, sideFaces } = revolve(rz, 2 * Math.PI);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            // Every off-axis profile corner is a ring of 4 arcs.
            expect(arcs).toBe(4 * (rz.length - 2));
            // Nothing stayed faceted: every wall is ruled, a tip, or a flat sector.
            for (const f of sideFaces) expect(['ruled', 'trimmed-rail', 'planar']).toContain(f.surface.kind);
            expect(sideFaces.filter((f) => f.surface.kind === 'planar').every(
                (f) => mesh.getFaceHalfEdges(f, 'outer').length === 3)).toBe(true);
            const { volume, open } = soupVolume(mesh);
            expect(open).toBe(0);
            const exact = profileVolume(rz, 2 * Math.PI);
            expect(Math.abs(volume - exact) / exact).toBeLessThan(5e-3);
        });
    }

    for (const [label, sweep] of [['90°', Math.PI / 2], ['270°', 1.5 * Math.PI]] as const) {
        it(`a partial sweep (${label}) of the dome: a closed wedge, volume by Pappus`, () => {
            const { mesh, capFaces, stations } = revolve(DOME, sweep);
            expect(capFaces).toHaveLength(2);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            expect(tips(mesh)).toHaveLength(stations);
            const { volume, open } = soupVolume(mesh);
            expect(open).toBe(0);
            const exact = profileVolume(DOME, sweep);
            expect(Math.abs(volume - exact) / exact).toBeLessThan(5e-3);
        });
    }

    it('in a skew, off-origin frame: valid, Pappus, and a save loads byte for byte', () => {
        const axis = { origin: new Vector3(37.1, -51.3, 80.7), direction: new Vector3(0.3, -0.5, 0.81) };
        const { mesh } = revolve(DOME, 2 * Math.PI, axis);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(tips(mesh)).toHaveLength(4);
        const { volume, open } = soupVolume(mesh);
        expect(open).toBe(0);
        const exact = profileVolume(DOME, 2 * Math.PI);
        expect(Math.abs(volume - exact) / exact).toBeLessThan(5e-3);
        const saved = JSON.stringify(meshToJSON(mesh));
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(saved));
        expect(JSON.stringify(meshToJSON(back))).toBe(saved);
        expect(validateMesh(back, undefined, { expectClosed: true })).toEqual([]);
        expect(tips(back)).toHaveLength(4);
    });

    it('a pick on a cone tip lands on the cone, and the viewport fill is the cone', () => {
        const { mesh } = revolve(CONE, 2 * Math.PI);
        // A ray in the plane z = 2, toward the axis: the cone is r = 1.5 there.
        const ray = new Ray(new Vector3(10, 0.3, 2), new Vector3(-1, 0, 0));
        const out = new Vector3();
        const hits: Vector3[] = [];
        for (const f of tips(mesh)) if (raycastFace(f, mesh.getFaceVertices(f), ray, out)) hits.push(out.clone());
        expect(hits.length).toBeGreaterThanOrEqual(1);
        const near = hits.sort((a, b) => b.x - a.x)[0];
        expect(near.x).toBeGreaterThan(0);
        // On the cone within the fill's chord sag.
        expect(Math.abs(Math.hypot(near.x, near.y) - 1.5)).toBeLessThan(0.02);
        // The fill: every tip covers its share of the lateral area.
        let area = 0;
        for (const f of tips(mesh)) {
            const t = faceFillTriangles(mesh, f);
            expect(t).not.toBeNull();
            for (let i = 0; i < t!.length; i += 9) {
                const a = new Vector3(t![i], t![i + 1], t![i + 2]);
                const b = new Vector3(t![i + 3], t![i + 4], t![i + 5]);
                const c = new Vector3(t![i + 6], t![i + 7], t![i + 8]);
                area += b.sub(a).cross(c.sub(a)).length() / 2;
            }
        }
        const lateral = Math.PI * 3 * 5;
        expect(Math.abs(area - lateral) / lateral).toBeLessThan(5e-3);
    });

    it('a box through the cone tip: the BSP difference is valid and closed', () => {
        const { mesh } = revolve(CONE, 2 * Math.PI);
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(-0.5, -0.5, 3), max: new Vector3(0.5, 0.5, 5) });
        for (const refit of [false, true]) {
            const r = meshDifference(mesh, box, refit ? { refitCurvedFaces: true } : undefined);
            expect(r.ok).toBe(true);
            if (!r.ok) continue;
            expect(validateMesh(r.mesh, undefined, { expectClosed: true })).toEqual([]);
            const { volume, open } = soupVolume(r.mesh);
            expect(open).toBe(0);
            const cone = Math.PI * 9 * 4 / 3;
            const exact = cone - coneInBox(0.5, 3);
            expect(Math.abs(volume - exact) / exact).toBeLessThan(5e-3);
        }
    });

    it('a profile vertex moved: the record re-fits, the tips follow their rims (band 4), undo and redo', () => {
        const mesh = new HalfEdgeMesh();
        const verts = place(CONE).map((p) => mesh.addVertex(p));
        const cmds = new MeshHistory();
        const sweep = 2 * Math.PI;
        const stations = revolveStations(sweep);
        cmds.execute(new SnapshotCommand(mesh, () => {
            const profile = verts.map((v) => v.position.clone());
            const { sideFaces } = revolveOpenProfile(mesh, verts, AXIS, stations, sweep);
            exactRevolutionWalls(mesh, sideFaces, AXIS, sweep / stations);
            expect(recordRevolve(mesh, profile, AXIS, stations, sweep)).not.toBeNull();
        }, 'Revolve'));
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const rec = [...mesh.records.revolutions.values()][0];
        const rim = mesh.vertices.get(rec.rings[0][1])!;
        cmds.execute(new SnapshotCommand(mesh, () => { rim.position.add(new Vector3(1, 0, 0.5)); }, 'Move'));
        expect(mesh.records.revolutions.size).toBe(1);
        // Moved up off the base disc's plane, the rim turns each flat base
        // sector into a shallow cone too: 4 tips + 4 sectors (4 before).
        const check = (poleFaces: number) => {
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            expect(tips(mesh)).toHaveLength(poleFaces);
            for (const h of mesh.halfEdges.values()) {
                if (!isArc(h.curve) || !h.twin) continue;
                const ends = [pointOnArc(h.curve, 0), pointOnArc(h.curve, 1)];
                const vs = [h.twin.vertex.position, h.vertex.position];
                const d = Math.min(
                    Math.max(ends[0].distanceTo(vs[0]), ends[1].distanceTo(vs[1])),
                    Math.max(ends[0].distanceTo(vs[1]), ends[1].distanceTo(vs[0])));
                expect(d).toBeLessThan(1e-6);
            }
            expect(reconcilePoleFaces(mesh)).toEqual([]);
        };
        check(8);
        // The rim is now r = 4 at z = 0.5.
        for (const f of tips(mesh)) {
            const s = f.surface;
            if (s.kind !== 'trimmed-rail' || !isArc(s.rails.railA as never)) continue;
            expect((s.rails.railA as { radius: number }).radius).toBeCloseTo(4, 9);
        }
        cmds.undo();
        check(4);
        cmds.redo();
        check(8);
    });

    it('a pole face turned round, or with its rim straightened, is re-derived from its boundary', () => {
        const { mesh } = revolve(CONE, 2 * Math.PI);
        const f = tips(mesh)[0];
        const rim = mesh.getFaceHalfEdges(f, 'outer').find((h) => isArc(h.curve))!;
        // Straightened: a flat triangle.
        rim.curve = { type: 'line' };
        rim.twin!.curve = rim.curve;
        expect(reconcilePoleFaces(mesh)).toEqual([f]);
        expect(f.surface.kind).toBe('planar');
        // The surface the builder gives is the one the reconcile keeps.
        const { mesh: m2 } = revolve(CONE, 2 * Math.PI);
        for (const t of tips(m2)) expect(poleFaceSurface(m2, t)).toEqual(t.surface);
        expect(reconcilePoleFaces(m2)).toEqual([]);
    });

    it('the faceted fallback: a pole fan the pass cannot make exact still validates', () => {
        // A step that is not the stations' leaves every edge straight.
        const mesh = new HalfEdgeMesh();
        const verts = place(DOME).map((p) => mesh.addVertex(p));
        const { sideFaces } = revolveOpenProfile(mesh, verts, AXIS, 24, 2 * Math.PI);
        expect(exactRevolutionWalls(mesh, sideFaces, AXIS, Math.PI / 2)).toBe(0);
        expect([...mesh.faces.values()].every((f) => f.surface.kind !== 'trimmed-rail')).toBe(true);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(soupVolume(mesh).open).toBe(0);
    });

    it('two cone tips on one apex share no traced curve, and say so at once', () => {
        // Every ruling of each passes through the apex, so the ruled ×
        // ruled residual vanishes everywhere; before the common-apex case
        // the trace chained noise over a 384² grid for minutes.
        const { mesh } = revolve(CONE, 2 * Math.PI);
        const tips = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
        const rails = tips.map((f) => (f.surface as { rails: RailPairValue }).rails);
        const t0 = performance.now();
        const r = traceRuledIntersection(rails[0], rails[1]);
        expect(r).toEqual({ kind: 'curves', branches: [], resolution: 0 });
        expect(performance.now() - t0).toBeLessThan(1000);
    });

    it('a simple meridian is proven free of self-crossings; a folded or skew one is not', () => {
        const pts = (rz: ReadonlyArray<readonly [number, number]>) => place(rz);
        // The cone's chain off the axis, ends on it; a closed ring off it.
        expect(revolveMeridianIsSimple(pts(CONE), AXIS, false)).toBe(true);
        expect(revolveMeridianIsSimple(pts([[2, 0], [4, 0], [3, 2], [2, 2]]), AXIS, true)).toBe(true);
        // Closed through the axis: two corners on it, not proven.
        expect(revolveMeridianIsSimple(pts(CONE), AXIS, true)).toBe(false);
        expect(revolveMeridianIsSimple(pts(DOME), AXIS, false)).toBe(true);
        // A pole in the middle of an open chain pinches the result.
        expect(revolveMeridianIsSimple(pts([[1, 0], [0, 1], [1, 2]]), AXIS, false)).toBe(false);
        // Two edges crossing in (r, h): the revolve crosses itself.
        expect(revolveMeridianIsSimple(pts([[1, 0], [3, 2], [3, 0], [1, 2]]), AXIS, false)).toBe(false);
        // Across the axis, and out of the axis's half-plane: not proven.
        expect(revolveMeridianIsSimple([new Vector3(1, 0, 0), new Vector3(-1, 0, 1)], AXIS, false)).toBe(false);
        expect(revolveMeridianIsSimple([new Vector3(1, 0, 0), new Vector3(1, 1, 1)], AXIS, false)).toBe(false);
        // A fold back along its own edge.
        expect(revolveMeridianIsSimple(pts([[1, 0], [2, 0], [1.5, 0]]), AXIS, false)).toBe(false);
    });
});
