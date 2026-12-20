/**
 * `duplicateEntities` builds its copy in place, on top of the source. Since
 * the ADR-006 H2 routing decision moved in front of face minting
 * (2026-09-24), each copied loop of a FREE (sheet) face was read as a loop
 * drawn inside that face and routed as its hole. The caller then moves the
 * copy away, leaving a hole outside its host: validator rule 8, and in the
 * app the W13 postcondition gate refused every Cmd/Ctrl copy of a drawn
 * rectangle or disc. A closed solid never showed it (its faces are not
 * hole hosts for their own copies), which is why the copy tests, all on
 * vertices and boxes, stayed green.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';

/** A planar polygon face through `points`, in order. */
function addPolygon(mesh: HalfEdgeMesh, points: Vector3[]): Set<string> {
    const verts = points.map((p) => mesh.addVertex(p.clone()));
    for (let i = 0; i < verts.length; i++) mesh.makeFaceEdge(verts[i], verts[(i + 1) % verts.length]);
    return new Set(verts.map((v) => v.id));
}

function newell(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const vs = mesh.getFaceVertices(face).map((v) => v.position);
    const n = new Vector3();
    for (let i = 0; i < vs.length; i++) {
        const a = vs[i];
        const b = vs[(i + 1) % vs.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.normalize();
}

const SQUARE = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, 0), new Vector3(0, 1, 0)];

/** The same square in a tilted plane, off the origin. */
function tilted(points: Vector3[]): Vector3[] {
    const axis = new Vector3(1, 2, 3).normalize();
    return points.map((p) => p.clone().applyAxisAngle(axis, 0.8).add(new Vector3(40, -25, 12)));
}

describe('duplicateEntities — a free face copies as a free face, not as a hole of its source', () => {
    for (const [label, points] of [
        ['a square on the ground', SQUARE],
        ['the same square drawn the other way round', [...SQUARE].reverse()],
        ['a tilted, off-origin square', tilted(SQUARE)],
        ['a concave L', [
            new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 1, 0),
            new Vector3(1, 1, 0), new Vector3(1, 2, 0), new Vector3(0, 2, 0),
        ]],
    ] as const) {
        it(`${label}: two faces, no inner loop, clean once moved, wound like the source`, () => {
            const mesh = new HalfEdgeMesh();
            const ids = addPolygon(mesh, [...points]);
            const [source] = [...mesh.faces.values()];
            const sourceNormal = newell(mesh, source);

            const map = mesh.duplicateEntitiesMapped(ids).vertices;
            expect(mesh.faces.size).toBe(2);
            for (const face of mesh.faces.values()) expect(face.innerLoops.length).toBe(0);
            // The flag is put back.
            expect(mesh.config.routeInscribedLoopsAsHoles).toBe(true);

            for (const id of map.values()) mesh.vertices.get(id)!.position.add(new Vector3(5, 3, 1));
            expect(validateMesh(mesh)).toEqual([]);

            const copy = [...mesh.faces.values()].find((f) => f !== source)!;
            expect(new Set(mesh.getFaceVertices(copy).map((v) => v.id))).toEqual(new Set(map.values()));
            expect(newell(mesh, copy).dot(sourceNormal)).toBeGreaterThan(0.999);

            // And it survives a save / load.
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(mesh.toJSON());
            expect(loaded.faces.size).toBe(2);
            expect(validateMesh(loaded)).toEqual([]);
        });
    }

    it('a caller that had hole routing off keeps it off', () => {
        const mesh = new HalfEdgeMesh();
        const ids = addPolygon(mesh, SQUARE);
        mesh.config.routeInscribedLoopsAsHoles = false;
        mesh.duplicateEntitiesMapped(ids);
        expect(mesh.config.routeInscribedLoopsAsHoles).toBe(false);
    });

    it('a closed solid still copies clean (control: it always did)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const map = mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys())).vertices;
        for (const id of map.values()) mesh.vertices.get(id)!.position.x += 5;
        expect(mesh.faces.size).toBe(12);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('duplicateEntities — the W13 gate accepts a copy of a free face', () => {
    afterEach(() => {
        setMeshPostconditionRefusalHandler(null);
        _resetMeshPostconditionGate();
    });

    it('duplicate, then move, as one command (the Move copy commit)', () => {
        const refusals: MeshPostconditionRefusal[] = [];
        setMeshPostconditionGate(true);
        setMeshPostconditionRefusalHandler((r) => { refusals.push(r); });
        const mesh = new HalfEdgeMesh();
        const cm = new MeshHistory();
        let ids = new Set<string>();
        cm.execute(new SnapshotCommand(mesh, () => { ids = addPolygon(mesh, SQUARE); }, 'Draw'));

        const committed = cm.execute(new SnapshotCommand(mesh, () => {
            const map = mesh.duplicateEntitiesMapped(ids).vertices;
            for (const id of map.values()) mesh.vertices.get(id)!.position.x += 5;
        }, 'Copy'));

        expect(refusals).toEqual([]);
        expect(committed).toBe(true);
        expect(mesh.faces.size).toBe(2);
        cm.undo();
        expect(mesh.faces.size).toBe(1);
    });
});
