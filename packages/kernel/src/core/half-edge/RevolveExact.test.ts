import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import { exactRevolutionWalls, revolveStations } from './RevolveExact';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { pointOnArc } from '../math/ArcMath';
import { isArc } from './EdgeCurve';
import { recordRevolve } from './RecordRevolution';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;
beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
});

const AXIS = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };

function profileFace(mesh: HalfEdgeMesh, pts: Vector3[]): Face {
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    const closing = mesh.makeFaceEdge(prev, v0);
    if (!closing.face) throw new Error('profileFace: no face');
    return closing.face;
}

/** A trapezoid in XZ: inner side a cylinder, top a ring, outer side a cone. */
const TRAPEZOID = [
    new Vector3(2, 0, 0),
    new Vector3(4, 0, 0),
    new Vector3(3, 0, 2),
    new Vector3(2, 0, 2),
];
/** Its volume turned through `sweep`: Pappus, area × the centroid's path. */
function trapezoidVolume(sweep: number): number {
    // Split: rectangle [2,3]×[0,2] (area 2, centroid r 2.5) + triangle
    // (3,0),(4,0),(3,2) (area 1, centroid r 10/3).
    return sweep * (2 * 2.5 + 1 * (10 / 3));
}

function revolveExact(sweep: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const face = profileFace(mesh, TRAPEZOID);
    const { sideFaces } = revolveProfileFaceted(mesh, face, AXIS, revolveStations(sweep), sweep);
    exactRevolutionWalls(mesh, sideFaces, AXIS, sweep / revolveStations(sweep));
    return mesh;
}

function volume(mesh: HalfEdgeMesh): number {
    const soup = halfEdgeToMeshGL(mesh, 1);
    const { Manifold, Mesh } = wasm;
    // Unsigned: outside a command nothing orients the shell (the
    // command manager seam does), and this profile winds it inward.
    return Math.abs(new Manifold(new Mesh(soup)).volume());
}

describe('ADR-028 R4 slice 1 — a revolve of straight edges has exact walls', () => {
    it('stations keep every arc within a quarter-turn', () => {
        expect(revolveStations(2 * Math.PI)).toBe(4);
        expect(revolveStations(Math.PI)).toBe(3);
        expect(revolveStations(Math.PI / 2)).toBe(3);
        expect(revolveStations(1.5 * Math.PI)).toBe(3);
        expect(revolveStations(1.6 * Math.PI)).toBe(4);
    });

    for (const [label, sweep] of [['90°', Math.PI / 2], ['270°', 1.5 * Math.PI], ['360°', 2 * Math.PI]] as const) {
        it(`${label}: valid, closed, every round edge on its circle, volume by Pappus`, () => {
            const mesh = revolveExact(sweep);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            let arcs = 0;
            for (const h of mesh.halfEdges.values()) {
                if (!isArc(h.curve)) continue;
                arcs++;
                for (const t of [0, 0.25, 0.5, 0.75, 1]) {
                    const p = pointOnArc(h.curve, t);
                    expect(Math.hypot(p.x, p.y)).toBeCloseTo(h.curve.radius, 9);
                }
                expect(Math.abs(h.curve.sweepAngle)).toBeLessThanOrEqual(Math.PI / 2 + 1e-9);
            }
            // 4 profile corners × (stations) round edges, two halves each.
            const stations = revolveStations(sweep);
            expect(arcs).toBe(2 * 4 * stations);
            for (const f of mesh.faces.values()) {
                if (mesh.getFaceHalfEdges(f, 'outer').some((h) => isArc(h.curve))) {
                    expect(['ruled', 'planar']).toContain(f.surface?.kind);
                }
            }
            const v = volume(mesh);
            expect(Math.abs(v - trapezoidVolume(sweep)) / trapezoidVolume(sweep)).toBeLessThan(5e-3);
        });
    }

    it('a full turn is a torus (χ = 0) whose faceted twin is visibly smaller', () => {
        const mesh = revolveExact(2 * Math.PI);
        const V = mesh.vertices.size;
        const E = mesh.halfEdges.size / 2;
        const F = mesh.faces.size;
        expect(V - E + F).toBe(0);
        const faceted = new HalfEdgeMesh();
        revolveProfileFaceted(faceted, profileFace(faceted, TRAPEZOID), AXIS, 4, 2 * Math.PI);
        expect(volume(faceted)).toBeLessThan(0.7 * trapezoidVolume(2 * Math.PI));
    });

    it('saves and loads with its arcs', () => {
        const mesh = revolveExact(2 * Math.PI);
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(JSON.stringify(meshToJSON(mesh))));
        expect(validateMesh(back, undefined, { expectClosed: true })).toEqual([]);
        const arcs = [...back.halfEdges.values()].filter((h) => isArc(h.curve)).length;
        expect(arcs).toBe(32);
        expect(Math.abs(volume(back) - trapezoidVolume(2 * Math.PI)) / trapezoidVolume(2 * Math.PI)).toBeLessThan(5e-3);
    });

    it('in a skew frame a save loads byte for byte (the arcs are on the basis a load gives them)', () => {
        const mesh = new HalfEdgeMesh();
        const axis = { origin: new Vector3(37.1, -51.3, 80.7), direction: new Vector3(0.3, -0.5, 0.81) };
        const pts = [new Vector3(1, 0, 0), new Vector3(3, 0, 2), new Vector3(3, 0, 0), new Vector3(0, 1, 2)]
            .map((p) => p.applyAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7).add(axis.origin));
        const verts = pts.map((p) => mesh.addVertex(p));
        const { sideFaces } = revolveOpenProfile(mesh, verts, axis, 4, 2 * Math.PI);
        expect(exactRevolutionWalls(mesh, sideFaces, axis, Math.PI / 2)).toBeGreaterThan(0);
        const saved = JSON.stringify(meshToJSON(mesh));
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(saved));
        expect(JSON.stringify(meshToJSON(back))).toBe(saved);
    });

    it('an open profile without poles: a cylinder wall and a cone wall', () => {
        const mesh = new HalfEdgeMesh();
        const pts = [new Vector3(2, 0, 0), new Vector3(2, 0, 2), new Vector3(3, 0, 3)];
        const verts = pts.map((p) => mesh.addVertex(p));
        const { sideFaces } = revolveOpenProfile(mesh, verts, AXIS, revolveStations(2 * Math.PI), 2 * Math.PI);
        expect(exactRevolutionWalls(mesh, sideFaces, AXIS, Math.PI / 2)).toBe(3 * 4);
        expect(validateMesh(mesh)).toEqual([]);
        expect(sideFaces.every((f) => f.surface?.kind === 'ruled')).toBe(true);
    });

    it('a pole fan is exact since slice 2: the cone tip and the band beside it (it stayed faceted in slice 1)', async () => {
        await loadDevelopedArcEvaluator();
        const mesh = new HalfEdgeMesh();
        const pts = [new Vector3(0, 0, 2), new Vector3(2, 0, 1), new Vector3(2, 0, 0)];
        const verts = pts.map((p) => mesh.addVertex(p));
        const { sideFaces } = revolveOpenProfile(mesh, verts, AXIS, 8, 2 * Math.PI);
        // Two rings of 8 arcs: the cone's rim and the cylinder's foot.
        expect(exactRevolutionWalls(mesh, sideFaces, AXIS, Math.PI / 4)).toBe(16);
        expect(sideFaces.map((f) => f.surface.kind).sort()).toEqual([...Array(8).fill('ruled'), ...Array(8).fill('trimmed-rail')]);
        expect(validateMesh(mesh)).toEqual([]);
    });

    /** Every arc's ends on it, and every arc about the axis. */
    function arcsTrue(mesh: HalfEdgeMesh): boolean {
        for (const h of mesh.halfEdges.values()) {
            if (!isArc(h.curve) || !h.twin) continue;
            const ends = [pointOnArc(h.curve, 0), pointOnArc(h.curve, 1)];
            const vs = [h.twin.vertex.position, h.vertex.position];
            const hit = (ends[0].distanceTo(vs[0]) < 1e-6 && ends[1].distanceTo(vs[1]) < 1e-6)
                || (ends[0].distanceTo(vs[1]) < 1e-6 && ends[1].distanceTo(vs[0]) < 1e-6);
            if (!hit) return false;
            if (Math.hypot(h.curve.center.x, h.curve.center.y) > 1e-6) return false;
        }
        return true;
    }

    for (const [label, delta] of [['outward', new Vector3(1, 0, 0)], ['up and in', new Vector3(-0.5, 0, 0.5)]] as const) {
        it(`a profile vertex moved ${label}: the rings follow and every arc stays on them (band 4)`, () => {
            const mesh = new HalfEdgeMesh();
            const face = profileFace(mesh, TRAPEZOID);
            const cmds = new MeshHistory();
            const sweep = 2 * Math.PI;
            const stations = revolveStations(sweep);
            cmds.execute(new SnapshotCommand(mesh, () => {
                const profile = mesh.getFaceVertices(face).map((v) => v.position.clone());
                const { sideFaces } = revolveProfileFaceted(mesh, face, AXIS, stations, sweep);
                exactRevolutionWalls(mesh, sideFaces, AXIS, sweep / stations);
                expect(recordRevolve(mesh, profile, AXIS, stations, sweep)).not.toBeNull();
            }, 'Revolve'));
            const rec = [...mesh.records.revolutions.values()][0];
            const v = mesh.vertices.get(rec.rings[0][2])!;
            cmds.execute(new SnapshotCommand(mesh, () => { v.position.add(delta); }, 'Move'));
            expect(mesh.records.revolutions.size).toBe(1);
            expect([...mesh.halfEdges.values()].filter((h) => isArc(h.curve))).toHaveLength(32);
            expect(arcsTrue(mesh)).toBe(true);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            cmds.undo();
            expect(arcsTrue(mesh)).toBe(true);
            cmds.redo();
            expect(arcsTrue(mesh)).toBe(true);
        });
    }
});
