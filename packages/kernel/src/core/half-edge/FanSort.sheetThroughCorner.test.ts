/**
 * A floor split from a corner that a leaning sheet passes through
 * mid-side (tool soak 2026-11-25, the "face loop holds another face's
 * edges" class).
 *
 * A floor `c` and a sheet `j` share one vertex: a corner of `c`, a point
 * in the middle of a side of `j`. `j` leans through `c`'s plane there,
 * so the line where they cross runs from that vertex along both. The
 * imprint first cuts `j` along it (a wire in `j`), then splits `c` along
 * the same line. At the shared vertex the new chord, and the wire in `j`
 * beside it, each lie in both faces' wedges: the open-fan sort declined,
 * the tangent-plane sort put the chord in `j`'s sector, and each face's
 * loop ran through the other's half-edges (35 validator errors, `c` 5.5
 * off its plane). The sort is now told the face the chord splits, and a
 * wire already in the ring keeps the sector the ring had it in.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { LINE_CURVE } from './EdgeCurve';
import { faceOfWire } from './FaceRegion.testutil';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => {
    await loadKernel();
}, 30000);

const strict = (mesh: HalfEdgeMesh) => validateMesh(mesh, undefined, {
    checkLoopMembership: true, checkFaceLiveness: true, checkRotationClosure: true, checkPlanarFlatness: true,
});

// The soak's coordinates: floor c on z = 0; sheet j through c's corner
// (2.093, 1.071, 0), which lies on j's side from (3.739, -0.301, 1.576)
// to (-2.261, 4.699, -4.168).
const CORNER = new Vector3(2.092549505929962, 1.0714278133955757, 0);
const FLOOR = [new Vector3(0, 3.1163793103448247, 0), CORNER, new Vector3(-2.907450494070039, -4.044951496949247, 0), new Vector3(-5, -2, 0)];
const SHEET = [new Vector3(0, 0, 5.7435897435897445), new Vector3(3.73895793908496, -0.3005792142335897, 1.576049098404786), CORNER,
    new Vector3(-2.261042060915041, 4.699420785766412, -4.167540645184959), new Vector3(-6, 5, 0)];

function polygon(mesh: HalfEdgeMesh, at: Vector3[]): Vertex[] {
    const vs = at.map((p) => mesh.findVertexAt(p, 1e-9) ?? mesh.addVertex(p.clone()));
    for (let i = 0; i < vs.length; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % vs.length]);
    return vs;
}

const faceAt = (mesh: HalfEdgeMesh, v: Vertex): Face => {
    const f = [...mesh.faces.values()].find((x) => mesh.getFaceVertices(x).includes(v));
    if (!f) throw new Error('no face');
    return f;
};

/** Every half-edge in each face's loops is that face's. */
function loopsOwnTheirHalves(mesh: HalfEdgeMesh): string[] {
    const bad: string[] = [];
    for (const f of mesh.faces.values()) {
        for (const h of mesh.getFaceHalfEdges(f)) if (h.face !== f) bad.push(`${f.id}: ${h.id} is ${h.face?.id ?? 'faceless'}`);
    }
    return bad;
}

/**
 * The floor, the sheet, a wire in the floor from the shared corner (the
 * soak had one), and the sheet's wire along the line where the two cross.
 */
function scene() {
    const mesh = new HalfEdgeMesh();
    const floor = polygon(mesh, FLOOR);
    const sheet = polygon(mesh, SHEET);
    const corner = floor[1];
    expect(sheet[2]).toBe(corner);
    expect(mesh.faces.size).toBe(2);
    const c = faceAt(mesh, floor[0]);
    const j = faceAt(mesh, sheet[0]);
    const floorWire = mesh.makeFaceEdge(corner, mesh.addVertex(new Vector3(-1.5442358933827451, 0, 0)));
    // Where the sheet crosses the floor's far side, from 0 to 3's
    // neighbor (-5, -2): on the line from the corner to (-6, 5, 0).
    const cross = new Vector3().lerpVectors(FLOOR[0], FLOOR[3], 0.1364);
    const t = new Vector3().subVectors(SHEET[4], CORNER);
    const s = new Vector3().subVectors(cross, CORNER).dot(t) / t.lengthSq();
    const along = CORNER.clone().addScaledVector(t, s);
    const sheetWire = mesh.splitFaceAlongCurve(j, mesh.addVertex(along.clone()), corner, LINE_CURVE);
    expect(sheetWire.face).toBeNull();
    expect(strict(mesh)).toEqual([]);
    return { mesh, c, j, corner, floor, along, floorWire, sheetWire };
}

describe('a floor split along the line a leaning sheet crosses it, from their shared corner', () => {
    it('splits the floor, and each face keeps its own loop', () => {
        const { mesh, c, j, corner, floor, along, floorWire, sheetWire } = scene();
        const far = floor.find((v) => v.position.equals(FLOOR[0]))!;
        const edge = mesh.getFaceHalfEdges(c).find((h) => h.vertex === far || h.twin!.vertex === far && h.vertex.position.equals(FLOOR[3]))!;
        const onSide = mesh.splitEdge(edge, along);
        const chord: HalfEdge = mesh.splitFaceAlongCurve(c, onSide, corner, LINE_CURVE);

        expect(loopsOwnTheirHalves(mesh)).toEqual([]);
        expect(strict(mesh)).toEqual([]);
        // The floor is in two, both on its plane; the chord bounds them.
        expect(chord.face).not.toBeNull();
        expect(chord.twin!.face).not.toBeNull();
        expect(chord.face).not.toBe(chord.twin!.face);
        for (const f of [chord.face!, chord.twin!.face!]) {
            for (const v of mesh.getFaceVertices(f)) expect(Math.abs(v.position.z)).toBeLessThan(1e-9);
        }
        // The sheet is whole, and its wire is still in it; the floor's
        // wire is in one of the floor's parts.
        expect(mesh.faces.has(j.id)).toBe(true);
        expect(faceOfWire(mesh, sheetWire)).toBe(j);
        const host = faceOfWire(mesh, floorWire);
        expect([chord.face, chord.twin!.face]).toContain(host);
    });
});
