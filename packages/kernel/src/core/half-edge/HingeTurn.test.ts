/**
 * A face of a solid turned round one of its own edges joins the wedge it
 * sweeps to the solid (the hinge).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Box3, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell, addCurvedPolygonPrismShell, addPolygonPrismShell } from './CuboidBuilder';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { findSolidShells } from './DisjointShells';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { faceHasNeighbor, HingeTurnRejection, hingeTurnRefusal, revolveFaceWithHoles, turnSolidFaceOnEdge } from './HingeTurn';
import { FRAMES, P, Z, type Frame } from './PlaneResolve.testutil';
import { bulgedBox, holedBox } from './BendResolve.testutil';
import { circle, cuboid, startOf } from './ImprintMonogon.testutil';
import { subRegionOffset } from './SubRegionExtrude';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { loadRailSweep, railSweepOrNull } from '../scene/railSweepLoader';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** A 2 × 1 × 1 box and its top face. */
function box(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, new Box3(new Vector3(0, 0, 0), new Vector3(2, 1, 1)));
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 1 - 1e-9))!;
    return { mesh, top };
}

// The top's edge at y = 1; turned about −x the face swings up and over the back.
const A = new Vector3(0, 1, 1);
const B = new Vector3(2, 1, 1);
const ENDS = { vertex: { position: A }, twin: { vertex: { position: B } } };
const OUT = { origin: A, direction: A.clone().sub(B) };
const IN = { origin: A, direction: B.clone().sub(A) };

describe('a face of a sheet turned round its free edge', () => {
    // Two unit squares side by side on the ground; the right one turns
    // round its far edge x = 2 (found by the tool fuzzer: the turn counted
    // that edge as one to weld, and refused every such turn).
    function sheet(): { mesh: HalfEdgeMesh; right: Face } {
        const mesh = new HalfEdgeMesh();
        const p = (x: number, y: number) => new Vector3(x, y, 0);
        const a = mesh.addVertex(p(0, 0));
        const b = mesh.makeEdgeVertex(a, p(1, 0)).vertex;
        const c = mesh.makeEdgeVertex(b, p(2, 0)).vertex;
        const d = mesh.makeEdgeVertex(c, p(2, 1)).vertex;
        const e = mesh.makeEdgeVertex(d, p(1, 1)).vertex;
        const f = mesh.makeEdgeVertex(e, p(0, 1)).vertex;
        mesh.makeFaceEdge(f, a);
        mesh.makeFaceEdge(b, e);
        const right = [...mesh.faces.values()].find((x) => mesh.getFaceVertices(x).some((v) => v.position.x > 1.5))!;
        return { mesh, right };
    }

    it('the wedge joins the other square along their shared edge; nothing is left loose', () => {
        const { mesh, right } = sheet();
        expect(mesh.faces.size).toBe(2);
        const a = new Vector3(2, 0, 0);
        const b = new Vector3(2, 1, 0);
        const ends = { vertex: { position: b }, twin: { vertex: { position: a } } };
        turnSolidFaceOnEdge(mesh, right, ends, { origin: a, direction: b.clone().sub(a) }, Math.PI / 2, 8);
        expect(validateMesh(mesh)).toEqual([]);
        const loose = [...mesh.halfEdges.values()].filter((h) => h.face === null && h.twin?.face === null);
        expect(loose).toEqual([]);
        // The left square is still there, sharing its edge x = 1 with the wedge.
        const shared = [...mesh.halfEdges.values()].filter((h) =>
            Math.abs(h.vertex.position.x - 1) < 1e-9 && Math.abs(h.twin!.vertex.position.x - 1) < 1e-9
            && h.vertex.position.z === 0 && h.twin!.vertex.position.z === 0);
        expect(shared.every((h) => h.face !== null)).toBe(true);
    });
});

describe('a face reaching past its hinge edge\'s line', () => {
    // An L-shaped face of a sheet, beside a square, turned round the edge
    // x = 2 at its inner corner: its foot reaches past that line (found by
    // the tool fuzzer, seed 28: the wedge's start cap came out in pieces
    // and the turn threw "the wedge has no face on the turned face").
    function sheet(): { mesh: HalfEdgeMesh; ell: Face } {
        const mesh = new HalfEdgeMesh();
        const p = (x: number, y: number) => new Vector3(x, y, 0);
        const a = mesh.addVertex(p(0, 0));
        const b = mesh.makeEdgeVertex(a, p(1, 0)).vertex;
        const c = mesh.makeEdgeVertex(b, p(3, 0)).vertex;
        const d = mesh.makeEdgeVertex(c, p(3, 1)).vertex;
        const e = mesh.makeEdgeVertex(d, p(2, 1)).vertex;
        const f = mesh.makeEdgeVertex(e, p(2, 2)).vertex;
        const g = mesh.makeEdgeVertex(f, p(1, 2)).vertex;
        const h = mesh.makeEdgeVertex(g, p(0, 2)).vertex;
        mesh.makeFaceEdge(h, a);
        mesh.makeFaceEdge(b, g);
        const ell = [...mesh.faces.values()].find((x) => mesh.getFaceVertices(x).some((v) => v.position.x > 2.5))!;
        return { mesh, ell };
    }

    it('turns rigidly: the foot sinks as the rest rises, one turned face, its walls swept', () => {
        const { mesh, ell } = sheet();
        expect(faceHasNeighbor(mesh, ell)).toBe(true);
        const a = new Vector3(2, 1, 0), b = new Vector3(2, 2, 0);
        const axis = { origin: a, direction: b.clone().sub(a) };
        expect(hingeTurnRefusal(mesh, ell, axis, Math.PI / 2)).toBeNull();
        turnSolidFaceOnEdge(mesh, ell, { vertex: { position: b }, twin: { vertex: { position: a } } }, axis, Math.PI / 2, 8);
        expect(validateMesh(mesh)).toEqual([]);
        // The L turned a quarter round x = 2: one face in that plane, the
        // part beside the hinge above the ground, its foot below.
        const turned = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.x - 2) < 1e-9));
        expect(turned).toHaveLength(1);
        const zs = mesh.getFaceVertices(turned[0]).map((v) => v.position.z);
        expect(Math.max(...zs)).toBeCloseTo(1, 9);
        expect(Math.min(...zs)).toBeCloseTo(-1, 9);
        const loose = [...mesh.halfEdges.values()].filter((h) => h.face === null && h.twin?.face === null);
        expect(loose).toEqual([]);
    });

    it('turned the other way, the part beside the hinge would sink: refused, the model unchanged', () => {
        const { mesh, ell } = sheet();
        const a = new Vector3(2, 2, 0), b = new Vector3(2, 1, 0);
        const axis = { origin: a, direction: b.clone().sub(a) };
        expect(hingeTurnRefusal(mesh, ell, axis, Math.PI / 2)).toMatch(/turns outward/);
        const before = JSON.stringify(mesh.toJSON());
        expect(() => turnSolidFaceOnEdge(mesh, ell, { vertex: { position: b }, twin: { vertex: { position: a } } }, axis, Math.PI / 2, 8)).toThrow(/turns outward/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('a sheet stops short of the half turn', () => {
        const { mesh, ell } = sheet();
        const a = new Vector3(2, 1, 0), b = new Vector3(2, 2, 0);
        expect(hingeTurnRefusal(mesh, ell, { origin: a, direction: b.clone().sub(a) }, Math.PI * 1.1)).toMatch(/up to 180°/);
        // Refused, it says how far it goes. A sheet stops just short of the
        // half turn, where the part that rose would lie on the sheet itself.
        const ends = { vertex: { position: b }, twin: { vertex: { position: a } } };
        try {
            turnSolidFaceOnEdge(mesh, ell, ends, { origin: a, direction: b.clone().sub(a) }, Math.PI * 1.1, 8);
            expect.unreachable();
        } catch (e) {
            const stop = (e as HingeTurnRejection).stops![0];
            expect(stop).toBeLessThan(Math.PI);
            expect(stop).toBeGreaterThan(Math.PI - 1e-5);
        }
    });

    it('the tool soak\'s pentagon (seed 28): turned, valid', () => {
        // A sheet pentagon in z = 0 turned round its edge on x = −1; its
        // corner (0, −2.38) lies across that line. A triangle beside it
        // makes it a face of a sheet.
        const mesh = new HalfEdgeMesh();
        const p = (x: number, y: number) => new Vector3(x, y, 0);
        const c0 = mesh.addVertex(p(0, -2.38));
        const c1 = mesh.makeEdgeVertex(c0, p(-5.61, 1.09)).vertex;
        const c2 = mesh.makeEdgeVertex(c1, p(-7.51, -1.97)).vertex;
        const c3 = mesh.makeEdgeVertex(c2, p(-1, -3.32)).vertex;
        const c4 = mesh.makeEdgeVertex(c3, p(-1, -2.38)).vertex;
        mesh.makeFaceEdge(c4, c0);
        const q = mesh.makeEdgeVertex(c1, p(-8, 1)).vertex;
        mesh.makeFaceEdge(q, c2);
        const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).length === 5)!;
        const a = p(-1, -3.32), b = p(-1, -2.38);
        turnSolidFaceOnEdge(mesh, face, { vertex: { position: b }, twin: { vertex: { position: a } } }, { origin: a, direction: b.clone().sub(a) }, Math.PI / 3, 8);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('a face of a solid reaching past its hinge edge\'s line', () => {
    beforeAll(async () => { await loadRailSweep(); });
    const carver = () => railSweepOrNull() ?? 'loading' as const;
    // An L-shaped block 1 high; its top turned round the edge x = 2,
    // y in [1, 2] at its inner corner. The foot x in [2, 3], y in [0, 1]
    // reaches past that line.
    const L = [[1, 0], [3, 0], [3, 1], [2, 1], [2, 2], [1, 2]];
    const A1 = new Vector3(2, 1, 1), B1 = new Vector3(2, 2, 1);
    const AXIS = { origin: A1, direction: B1.clone().sub(A1) };
    const ENDS1 = { vertex: { position: B1 }, twin: { vertex: { position: A1 } } };
    const topOfL = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;

    it('a wedge added beside the hinge, a wedge cut under the foot (open through the walls it lies on)', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
        const sweep = Math.PI / 4;
        turnSolidFaceOnEdge(mesh, topOfL(mesh), ENDS1, AXIS, sweep, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Pappus: the part x in [1, 2] (2 × 1, centroid ½ from the line)
        // adds sweep · 1; the foot (1 × 1, centroid ½) takes sweep · ½.
        expect(computeSignedVolume(mesh)).toBeCloseTo(3 + sweep - sweep / 2, 9);
        // The top is one face again, turned.
        const turned = [...mesh.faces.values()].filter((f) => f.surface.kind === 'planar'
            && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.clone().sub(A1).dot(new Vector3(Math.sin(sweep), 0, Math.cos(sweep)))) < 1e-9));
        expect(turned).toHaveLength(1);
    });

    it('the half turn builds: the top folds over onto the plane where the foot was', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
        turnSolidFaceOnEdge(mesh, topOfL(mesh), ENDS1, AXIS, Math.PI, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Pappus: the half cylinder the part x in [1, 2] sweeps adds π · 1;
        // the foot's takes π · ½.
        expect(computeSignedVolume(mesh)).toBeCloseTo(3 + Math.PI / 2, 9);
        // One flat face lies in the plane z = 1 (the top, folded over onto
        // where the foot was), facing down: no sliver, no edge across it.
        const flat = [...mesh.faces.values()].filter((f) => f.surface.kind === 'planar'
            && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9));
        expect(flat).toHaveLength(1);
    });

    // Past the half turn it goes on (decision 2027-01-02), as the half turn
    // and then the rest: where the top passed last decides, solid behind
    // it, space ahead. Round the hinge both parts reach 1, so across the
    // foot's slab the half disc behind the top is solid (area π/2, as
    // before the turn) and across the other slab the part sweeps a sector
    // of the turn: 3 + θ/2 in all. It stops where the top lands on the wall
    // under the hinge, at 270°.
    // Where the two parts reach alike, the half turn's raised half cylinder
    // touches the rim of the one it cut, along the wall past the line: the
    // turn is made at once, not from there.
    for (const deg of [185, 200, 225, 240, 250, 265, 270]) {
        it(`past the half turn, ${deg}°: as a half turn and then the rest`, () => {
            const sweep = (deg * Math.PI) / 180;
            const mesh = new HalfEdgeMesh();
            addPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
            turnSolidFaceOnEdge(mesh, topOfL(mesh), ENDS1, AXIS, sweep, 8, carver);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(mesh)).toBeCloseTo(3 + sweep / 2, 9);
            // From the half turn the exact Boolean builds the rest only at some sweeps.
            if (![225, 240, 270].includes(deg)) return;
            const twice = new HalfEdgeMesh();
            addPolygonPrismShell(twice, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
            turnSolidFaceOnEdge(twice, topOfL(twice), ENDS1, AXIS, Math.PI, 8, carver);
            const folded = [...twice.faces.values()].find((f) => f.surface.kind === 'planar'
                && twice.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9))!;
            turnSolidFaceOnEdge(twice, folded, ENDS1, AXIS, sweep - Math.PI, 8, carver);
            expect(computeSignedVolume(twice)).toBeCloseTo(computeSignedVolume(mesh), 9);
        });
    }

    // Where the part beside the hinge reaches less far (½) than the foot
    // (1), the half turn leaves the top as two faces, one on each side of
    // the line, and both go on: the part beside the hinge raises a sector
    // of radius ½ across both slabs, the foot cuts one back through the half
    // disc the first half raised across its own slab. Past the half turn
    // the volume grows by (½ · ¼ · 2 − ½ · ¼) per radian.
    for (const deg of [200, 230, 260, 269]) {
        it(`past the half turn, ${deg}°, the part beside the hinge shorter than the foot: both parts go on`, () => {
            const sweep = (deg * Math.PI) / 180;
            const mesh = new HalfEdgeMesh();
            addPolygonPrismShell(mesh, [[1.5, 0], [3, 0], [3, 1], [2, 1], [2, 2], [1.5, 2]].map(([x, y]) => new Vector3(x, y, 0)), 1);
            turnSolidFaceOnEdge(mesh, topOfL(mesh), ENDS1, AXIS, sweep, 8, carver);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // The corner the foot's cut leaves beyond the hinge stands apart
            // (it meets the rest only where the cut touches the bottom).
            expect(findSolidShells(mesh).solids).toHaveLength(2);
            // At the half turn: the block (2), the half disc raised across
            // both slabs (π/4), less the half disc the foot cut, as far as
            // the block reaches (x ≥ 1.5: π/2 less half the segment past ½).
            const half = 2 + Math.PI / 4 - (Math.PI / 2 - (Math.acos(0.5) - 0.5 * Math.sqrt(0.75)) / 2);
            expect(computeSignedVolume(mesh)).toBeCloseTo(half + (sweep - Math.PI) / 8, 9);
        });
    }

    // Where the part beside the hinge reaches farther (1½) than the foot,
    // the half turn lays it over the foot's cut: the same as the half turn
    // and then the rest.
    for (const deg of [200, 245]) {
        it(`past the half turn, ${deg}°, the part beside the hinge longer than the foot: as a half turn and then the rest`, () => {
            const sweep = (deg * Math.PI) / 180;
            const longL = [[0.5, 0], [3, 0], [3, 1], [2, 1], [2, 2], [0.5, 2]].map(([x, y]) => new Vector3(x, y, 0));
            const mesh = new HalfEdgeMesh();
            addPolygonPrismShell(mesh, longL, 1);
            turnSolidFaceOnEdge(mesh, topOfL(mesh), ENDS1, AXIS, sweep, 8, carver);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const twice = new HalfEdgeMesh();
            addPolygonPrismShell(twice, longL, 1);
            turnSolidFaceOnEdge(twice, topOfL(twice), ENDS1, AXIS, Math.PI, 8, carver);
            const folded = [...twice.faces.values()].find((f) => f.surface.kind === 'planar'
                && twice.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9))!;
            turnSolidFaceOnEdge(twice, folded, ENDS1, AXIS, sweep - Math.PI, 8, carver);
            expect(validateMesh(twice, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(mesh)).toBeCloseTo(computeSignedVolume(twice), 9);
        });
    }

    it('past the wall under the hinge (270°) it is refused at 270°, the model unchanged', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
        const before = JSON.stringify(mesh.toJSON());
        for (const deg of [271, 300]) {
            try {
                turnSolidFaceOnEdge(mesh, topOfL(mesh), ENDS1, AXIS, (deg * Math.PI) / 180, 8, carver);
                expect.unreachable();
            } catch (e) {
                expect((e as HingeTurnRejection).message).toMatch(/up to 270°/);
                expect((e as HingeTurnRejection).stops).toEqual([1.5 * Math.PI]);
            }
        }
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('with an arc across the line', () => {
        // The bottom edge an arc of radius √2 about (2, 1), through (2, 1 − √2).
        const mesh = new HalfEdgeMesh();
        const ref = new Vector3(-1, -1, 0).normalize().toArray();
        const curves = [
            { type: 'arc', center: [2, 1, 0], normal: [0, 0, 1], radius: Math.SQRT2, refAxis: ref, startAngle: 0, sweepAngle: Math.PI / 2 },
            { type: 'line' }, { type: 'line' }, { type: 'line' }, { type: 'line' }, { type: 'line' },
        ] as Parameters<typeof addCurvedPolygonPrismShell>[2];
        addCurvedPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), curves, 1);
        const before = computeSignedVolume(mesh);
        const sweep = Math.PI / 4;
        turnSolidFaceOnEdge(mesh, topOfL(mesh), ENDS1, AXIS, sweep, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The arc's two halves mirror each other across the line: they add and take the same.
        expect(computeSignedVolume(mesh)).toBeCloseTo(before + sweep / 2, 6);
    });

    it('with an ellipse across the line, past the half turn', () => {
        // The bottom edge a quarter ellipse about (2, 1) (semi-axes 1.2 and 1): curves of every kind turn with the part before it sweeps.
        const mesh = new HalfEdgeMesh();
        const curves = [
            { type: 'ellipse', center: [2, 1, 0], axisU: [1.2, 0, 0], axisV: [0, 1, 0], startAngle: -Math.PI / 2, sweepAngle: Math.PI / 2 },
            { type: 'line' }, { type: 'line' }, { type: 'line' }, { type: 'line' }, { type: 'line' },
        ] as Parameters<typeof addCurvedPolygonPrismShell>[2];
        addCurvedPolygonPrismShell(mesh, [[2, 0], [3.2, 1], [2, 1], [2, 2], [1, 2], [1, 0]].map(([x, y]) => new Vector3(x, y, 0)), curves, 1);
        const vol = (deg: number) => {
            const m = mesh.clone();
            turnSolidFaceOnEdge(m, topOfL(m), ENDS1, AXIS, (deg * Math.PI) / 180, 8, carver);
            expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
            return computeSignedVolume(m);
        };
        // Past the half turn the part beside the hinge raises more (over both slabs) than the foot cuts back (over one).
        const [half, past] = [180, 210].map(vol);
        expect(past).toBeGreaterThan(half);
    }, 120_000); // a turned ellipse is carved exactly: slow on a busy runner

    it('without the exact Boolean it is refused', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
        expect(hingeTurnRefusal(mesh, topOfL(mesh), AXIS, Math.PI / 4)).toMatch(/one side/);
    });

    it('a square drawn on the foot stays where it is: what it sweeps is not cut', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
        const sq = [[2.3, 0.3], [2.7, 0.3], [2.7, 0.7], [2.3, 0.7]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 1)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, sq[i], sq[(i + 1) % 4]);
        const top = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
        const sweep = Math.PI / 4;
        expect(hingeTurnRefusal(mesh, top, AXIS, sweep, carver)).toBeNull();
        turnSolidFaceOnEdge(mesh, top, ENDS1, AXIS, sweep, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Pappus: the foot takes sweep · ½ less the square's 0.16 · ½.
        expect(computeSignedVolume(mesh)).toBeCloseTo(3 + sweep - sweep * (0.5 - 0.08), 9);
        // The square is still on the old top.
        const square = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).length === 4
            && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9 && v.position.x > 2.29 && v.position.y < 0.71));
        expect(square).toHaveLength(1);
    });

    it('a square pocket in the foot: the pocket keeps its walls; the wedge is cut round it', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
        const sq = [[2.3, 0.3], [2.7, 0.3], [2.7, 0.7], [2.3, 0.7]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 1)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, sq[i], sq[(i + 1) % 4]);
        const top = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
        subRegionOffset(mesh, top, top.innerLoops[0], -0.2);
        expect(computeSignedVolume(mesh)).toBeCloseTo(3 - 0.032, 9);
        const before = computeSignedVolume(mesh);
        const sweep = Math.PI / 9;
        turnSolidFaceOnEdge(mesh, top, ENDS1, AXIS, sweep, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Pappus as for the drawn square, less what the foot beyond the
        // pocket sweeps through it on its way under (empty already): in
        // the plane across the hinge, radius above 0.7, x below 0.7, depth
        // below 0.2, 0.4 long.
        const a1 = Math.atan(2 / 7), a2 = Math.asin(0.2 / 0.7);
        const inPocket = 0.4 * 0.5 * (0.49 * (Math.tan(a1) - a1) + 0.04 * (1 / Math.tan(a1) - 1 / Math.tan(a2)) - 0.49 * (a2 - a1));
        expect(computeSignedVolume(mesh)).toBeCloseTo(before + sweep - sweep * (0.5 - 0.08) + inPocket, 9);
    });

    it('a sheet: the foot with a hole sinks with its hole', () => {
        const mesh = new HalfEdgeMesh();
        const vs = [mesh.addVertex(new Vector3(L[0][0], L[0][1], 1))];
        for (let i = 1; i < L.length; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], new Vector3(L[i][0], L[i][1], 1)).vertex);
        mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
        const sq = [[2.3, 0.3], [2.7, 0.3], [2.7, 0.7], [2.3, 0.7]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 1)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, sq[i], sq[(i + 1) % 4]);
        const island = [...mesh.faces.values()].find((f) => f.innerLoops.length === 0 && mesh.getFaceVertices(f).length === 4)!;
        mesh.deleteEntities(new Set([island.id]));
        const face = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
        const sweep = Math.PI / 4;
        turnSolidFaceOnEdge(mesh, face, ENDS1, AXIS, sweep, 8, carver);
        expect(validateMesh(mesh)).toEqual([]);
        // The turned L keeps its hole.
        const n = new Vector3(Math.sin(sweep), 0, Math.cos(sweep));
        const turned = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.clone().sub(A1).dot(n)) < 1e-9));
        expect(turned.map((f) => f.innerLoops.length)).toEqual([1]);
    });

    it('a comb: the part beside the hinge meets the line three times; two teeth sink', () => {
        // Its middle tooth ends on the hinge line, the outer two reach past it.
        const mesh = new HalfEdgeMesh();
        const comb = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 2], [2, 2], [2, 3], [1, 3], [1, 4], [3, 4], [3, 5], [0, 5]];
        addPolygonPrismShell(mesh, comb.map(([x, y]) => new Vector3(x, y, 0)), 1);
        const before = computeSignedVolume(mesh);
        const a = new Vector3(2, 2, 1), b = new Vector3(2, 3, 1);
        const sweep = Math.PI / 4;
        turnSolidFaceOnEdge(mesh, topOfL(mesh), { vertex: { position: b }, twin: { vertex: { position: a } } }, { origin: a, direction: b.clone().sub(a) }, sweep, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Pappus: beside the hinge ∫ r dA = 5 · 1.5 + 3 · ½; the two teeth past it 2 · ½.
        expect(computeSignedVolume(mesh)).toBeCloseTo(before + sweep * 9 - sweep * 1, 9);
    });
});

describe('a face of a solid turned down into it (inward)', () => {
    beforeAll(async () => { await loadRailSweep(); });
    const carver = () => railSweepOrNull() ?? 'loading' as const;
    // A 3 × 2 × h block; its top turned down round its back edge y = 2.
    function block(h: number): { mesh: HalfEdgeMesh; top: Face; ends: typeof ENDS; axis: { origin: Vector3; direction: Vector3 } } {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, new Box3(new Vector3(0, 0, 0), new Vector3(3, 2, h)));
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > h - 1e-9))!;
        const a = new Vector3(0, 2, h), b = new Vector3(3, 2, h);
        return { mesh, top, ends: { vertex: { position: a }, twin: { vertex: { position: b } } }, axis: { origin: a, direction: b.clone().sub(a) } };
    }

    const topOf1 = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 1 - 1e-9))!;

    it('cuts away the wedge the top sweeps: one solid, the turned top a face of it', () => {
        const { mesh, top, ends, axis } = block(2);
        const sweep = Math.PI / 6;
        expect(hingeTurnRefusal(mesh, top, axis, sweep, carver)).toBeNull();
        turnSolidFaceOnEdge(mesh, top, ends, axis, sweep, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The wedge: a sector of radius 2 and angle 30°, 3 long.
        expect(computeSignedVolume(mesh)).toBeCloseTo(12 - sweep * 2 * 3, 9);
        const n = new Vector3(0, -Math.sin(sweep), Math.cos(sweep));
        const turned = [...mesh.faces.values()].filter((f) => f.surface.kind === 'planar'
            && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.clone().sub(axis.origin).dot(n)) < 1e-9));
        expect(turned).toHaveLength(1);
    });

    it('a turn that comes out through the bottom cuts through: what the top sweeps is removed, as a push past a back removes it', () => {
        const { mesh, top, ends, axis } = block(1);
        const sweep = Math.PI / 3;
        turnSolidFaceOnEdge(mesh, top, ends, axis, sweep, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Across the block (y, z), the top's sweep is a sector of radius 2
        // about the hinge, 60° wide: to 30° it is the circle's sector, past
        // it the bottom 1 below cuts it to a triangle. What is left is the
        // wedge under the hinge, above the turned top, and the curved sliver
        // past the arc in the front corner, standing apart: two solids. The
        // sector is 4·(π/6)/2 = π/3, the triangle ½(cot 30° − cot 60°) = 1/√3.
        expect(computeSignedVolume(mesh)).toBeCloseTo(6 - 3 * (Math.PI / 3 + 1 / Math.sqrt(3)), 2);
        expect(findSolidShells(mesh).solids).toHaveLength(2);
    });

    it('without the exact Boolean it is refused as before; while it loads, it says so', () => {
        const { mesh, top, axis } = block(2);
        expect(hingeTurnRefusal(mesh, top, axis, Math.PI / 6)).toMatch(/turns outward/);
        expect(hingeTurnRefusal(mesh, top, axis, Math.PI / 6, () => 'loading')).toMatch(/loading/);
    });

    it('a face reaching past its hinge line, turned the other way: the part beside the hinge sinks, the foot rises', () => {
        const L = [[1, 0], [3, 0], [3, 1], [2, 1], [2, 2], [1, 2]];
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, L.map(([x, y]) => new Vector3(x, y, 0)), 1);
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
        const a = new Vector3(2, 2, 1), b = new Vector3(2, 1, 1);
        const sweep = Math.PI / 4;
        turnSolidFaceOnEdge(mesh, top, { vertex: { position: b }, twin: { vertex: { position: a } } }, { origin: a, direction: b.clone().sub(a) }, sweep, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Pappus: the part beside the hinge (2 × 1, centroid ½ off) takes sweep · 1; the foot adds sweep · ½.
        expect(computeSignedVolume(mesh)).toBeCloseTo(3 - sweep + sweep / 2, 9);
    });
});

describe('a face meeting its hinge line along two stretches (a U whose prongs end on it)', () => {
    beforeAll(async () => { await loadRailSweep(); });
    const carver = () => railSweepOrNull() ?? 'loading' as const;
    const U = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [2, 2], [2, 3], [0, 3]];
    const sweep = Math.PI / 4;

    it('on a solid: the wedge is the outline\'s less the notch\'s, joined on', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, U.map(([x, y]) => new Vector3(x, y, 0)), 1);
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
        const a = new Vector3(2, 2, 1), b = new Vector3(2, 3, 1);
        const axis = { origin: a, direction: b.clone().sub(a) };
        // Without the exact Boolean the wedge cannot be put together.
        expect(hingeTurnRefusal(mesh, top, axis, sweep)).toMatch(/loading/);
        turnSolidFaceOnEdge(mesh, top, { vertex: { position: b }, twin: { vertex: { position: a } } }, axis, sweep, 8, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Pappus: ∫ r dA = 6 · 1 − 1 · ½.
        expect(computeSignedVolume(mesh)).toBeCloseTo(5 + sweep * 5.5, 9);
    });

    it('on a sheet: the turned U and its swept walls', () => {
        const mesh = new HalfEdgeMesh();
        const vs = [mesh.addVertex(new Vector3(U[0][0], U[0][1], 0))];
        for (let i = 1; i < U.length; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], new Vector3(U[i][0], U[i][1], 0)).vertex);
        mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
        const a = new Vector3(2, 2, 0), b = new Vector3(2, 3, 0);
        turnSolidFaceOnEdge(mesh, [...mesh.faces.values()][0], { vertex: { position: b }, twin: { vertex: { position: a } } }, { origin: a, direction: b.clone().sub(a) }, sweep, 8, carver);
        expect(validateMesh(mesh)).toEqual([]);
        // One face is the U turned: eight corners off the ground.
        const n = new Vector3(Math.sin(sweep), 0, Math.cos(sweep));
        const turned = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.clone().sub(a).dot(n)) < 1e-9));
        expect(turned.map((f) => mesh.getFaceVertices(f).length)).toEqual([8]);
    });
});

describe('a face of a solid turned round its edge', () => {
    it('is a face with a neighbor', () => {
        const { mesh, top } = box();
        expect(faceHasNeighbor(mesh, top)).toBe(true);
    });

    for (const deg of [30, 90, 180, 260]) {
        it(`outward ${deg}°: one valid solid, the box and the wedge`, () => {
            const { mesh, top } = box();
            const sweep = (deg * Math.PI) / 180;
            turnSolidFaceOnEdge(mesh, top, ENDS, OUT, sweep, 12);
            expect(validateMesh(mesh)).toEqual([]);
            // The wedge is a sector of radius 1, 2 long: its volume is the sweep.
            expect(computeSignedVolume(mesh)).toBeCloseTo(2 + sweep, 1);
        });
    }

    it('inward is refused', () => {
        const { mesh, top } = box();
        expect(hingeTurnRefusal(mesh, top, IN, Math.PI / 4)).toMatch(/turns outward/);
    });

    it('back into the solid is refused (past 270° on a box)', () => {
        const { mesh, top } = box();
        expect(hingeTurnRefusal(mesh, top, OUT, (275 * Math.PI) / 180)).toMatch(/up to 270°/);
        expect(hingeTurnRefusal(mesh, top, OUT, (265 * Math.PI) / 180)).toBeNull();
    });

    it('turned onto the face beside it (270° on a box) it builds, by the exact Boolean; past it is refused at 270°', async () => {
        await loadRailSweep();
        const carver = () => railSweepOrNull() ?? 'loading' as const;
        const { mesh, top } = box();
        const back = 1.5 * Math.PI;
        try {
            turnSolidFaceOnEdge(mesh, top, ENDS, OUT, back + 0.05, 12, carver);
            expect.unreachable();
        } catch (e) {
            expect((e as HingeTurnRejection).stops).toEqual([back]);
        }
        turnSolidFaceOnEdge(mesh, top, ENDS, OUT, back, 12, carver);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(2 + back, 9);
    });

    it('round a line that is not one of its edges is refused', () => {
        const { mesh, top } = box();
        const off = { origin: new Vector3(0, 2, 1), direction: new Vector3(-1, 0, 0) };
        expect(hingeTurnRefusal(mesh, top, off, Math.PI / 2)).toMatch(/its own straight edges/);
    });
});

/** The face of `mesh` lying in local z = 1 of frame `f` with the most corners (the top, not a face drawn on it). */
function topOf(mesh: HalfEdgeMesh, f: Frame): Face {
    const n = Z.clone().transformDirection(f.m);
    const on = (face: Face) => mesh.getFaceVertices(face).every((v) => Math.abs(v.position.clone().sub(P(f, 0, 0, 1)).dot(n)) < 1e-6 * f.s);
    return [...mesh.faces.values()].filter(on).sort((a, b) => mesh.getFaceVertices(b).length - mesh.getFaceVertices(a).length)[0];
}

/** Turn the top of frame `f`'s block a quarter outward round its edge y = 1. */
function quarterRoundBack(mesh: HalfEdgeMesh, f: Frame): void {
    const a = P(f, -1, 1, 1), b = P(f, 1, 1, 1);
    turnSolidFaceOnEdge(mesh, topOf(mesh, f), { vertex: { position: a }, twin: { vertex: { position: b } } }, { origin: a, direction: a.clone().sub(b) }, Math.PI / 2, 6);
}

describe('a face of a solid with a hole turned round its edge (a tunnel through the wedge)', () => {
    for (const f of FRAMES) {
        it(`a square drawn on the top stays; the wedge has a tunnel over it (${f.name})`, () => {
            const mesh = holedBox(f);
            quarterRoundBack(mesh, f);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // The block, a quarter cylinder of radius 2 and length 2, less the
            // tunnel the 1 × 1 square sweeps between radii 0.5 and 1.5.
            const want = 4 + Math.PI * 2 - (Math.PI / 4) * (1.5 ** 2 - 0.5 ** 2);
            expect(computeSignedVolume(mesh) / f.s ** 3 / want).toBeCloseTo(1, 2);
        });

        it(`a square pocket opens into the tunnel (${f.name})`, () => {
            const mesh = holedBox(f);
            const top = topOf(mesh, f);
            subRegionOffset(mesh, top, top.innerLoops[0], -0.5 * f.s);
            quarterRoundBack(mesh, f);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const want = 4 - 0.5 + Math.PI * 2 - (Math.PI / 4) * (1.5 ** 2 - 0.5 ** 2);
            expect(computeSignedVolume(mesh) / f.s ** 3 / want).toBeCloseTo(1, 2);
        });
    }

    // A 4 × 4 × 2 block, top at z = 0, a circle of radius 1 on it; the top
    // turned a quarter round its edge y = 2.
    const A2 = new Vector3(-2, 2, 0);
    const B2 = new Vector3(2, 2, 0);
    const turnTop = (mesh: HalfEdgeMesh, top: Face) => turnSolidFaceOnEdge(
        mesh, top, { vertex: { position: A2 }, twin: { vertex: { position: B2 } } }, { origin: A2, direction: A2.clone().sub(B2) }, Math.PI / 2, 6);
    // The wedge: a quarter cylinder of radius 4, length 4; the tunnel: the
    // unit disc swept a quarter round at distance 2 (Pappus).
    const wedge = 16 * Math.PI - (Math.PI / 2) * 2 * Math.PI;

    it('a round hole with its disc drawn in it: the disc stays at the tunnel\'s mouth', () => {
        const { mesh, top } = cuboid();
        const arc = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        mesh.imprintMonogon(top, startOf(arc), arc, { kind: 'planar' });
        turnTop(mesh, top);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh) / (32 + wedge)).toBeCloseTo(1, 2);
    });

    it('a round pocket: its wall is cut down its rulings where the tunnel\'s pieces meet it', () => {
        const { mesh, top } = cuboid();
        const arc = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        mesh.imprintMonogon(top, startOf(arc), arc, { kind: 'planar' });
        subRegionOffset(mesh, top, top.innerLoops[0], -0.5);
        turnTop(mesh, top);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh) / (32 - Math.PI / 2 + wedge)).toBeCloseTo(1, 2);
        // The pocket's wall is ruled pieces, none a trimmed-rail stand-in.
        expect([...mesh.faces.values()].some((f) => f.surface.kind === 'trimmed-rail')).toBe(false);
    });

    it('a hole the hinge line runs through is refused', () => {
        // An L, its inner corner at (1, 1); the line of the edge y = 1 runs
        // on through the L's upright, where a square is drawn across it.
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [[0, 0], [1, 0], [1, 3], [4, 3], [4, 4], [0, 4]].map(([x, y]) => new Vector3(x, y, 0)), 1);
        const sq = [[0.25, 2.75], [0.75, 2.75], [0.75, 3.25], [0.25, 3.25]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 1)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, sq[i], sq[(i + 1) % 4]);
        const top = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
        const axis = { origin: new Vector3(4, 3, 1), direction: new Vector3(1, 0, 0) };
        expect(hingeTurnRefusal(mesh, top, axis, Math.PI / 2)).toMatch(/clear of them/);
    });
});

describe('a face of a solid with a curved edge turned round a straight one', () => {
    for (const f of FRAMES) {
        it(`the top of a block bulged into a half cylinder (${f.name})`, () => {
            const mesh = bulgedBox(f);
            const a = P(f, -1, 1, 1), b = P(f, -1, -1, 1);
            turnSolidFaceOnEdge(mesh, topOf(mesh, f), { vertex: { position: a }, twin: { vertex: { position: b } } }, { origin: a, direction: b.clone().sub(a) }, Math.PI / 2, 6);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // The block and its bulge, and the quarter turn of the top round
            // x = −1 (Pappus: the square's centroid 1 away, the half disc's
            // 2 + 4/(3π)).
            const base = 4 + Math.PI / 2;
            const turned = (Math.PI / 2) * (4 * 1 + (Math.PI / 2) * (2 + 4 / (3 * Math.PI)));
            expect(computeSignedVolume(mesh) / f.s ** 3 / (base + turned)).toBeCloseTo(1, 2);
            // The half cylinder's wall is cut down its ruling into two ruled quads.
            expect([...mesh.faces.values()].some((g) => g.surface.kind === 'trimmed-rail')).toBe(false);
        });
    }
});

describe('a loose face with a hole turned round an edge', () => {
    it('sweeps a closed solid with a tunnel through it; the face is consumed', () => {
        const mesh = new HalfEdgeMesh();
        const outer = [[0, 0], [2, 0], [2, 2], [0, 2]].map(([x, y]) => new Vector3(x, y, 0));
        const vs = [mesh.addVertex(outer[0])];
        for (let i = 1; i < 4; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], outer[i]).vertex);
        mesh.makeFaceEdge(vs[3], vs[0]);
        const inner = [[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, inner[i], inner[(i + 1) % 4]);
        const face = [...mesh.faces.values()].find((g) => g.innerLoops.length === 1)!;
        const island = [...mesh.faces.values()].find((g) => g !== face)!;
        // A face drawn in the hole is refused; taken out, the hole is empty.
        const a = new Vector3(0, 0, 0), b = new Vector3(2, 0, 0);
        const ends = { vertex: { position: b }, twin: { vertex: { position: a } } };
        const axis = { origin: a, direction: b.clone().sub(a) };
        expect(() => revolveFaceWithHoles(mesh, face, ends, axis, Math.PI / 2, 6)).toThrow(/nothing is drawn/);
        mesh.deleteEntities(new Set([island.id]));
        revolveFaceWithHoles(mesh, face, ends, axis, Math.PI / 2, 6);
        expect(mesh.faces.has(face.id)).toBe(false);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        // A quarter cylinder of radius 2 and length 2, less the tunnel.
        const want = Math.PI * 2 - (Math.PI / 4) * (1.5 ** 2 - 0.5 ** 2);
        expect(Math.abs(computeSignedVolume(mesh)) / want).toBeCloseTo(1, 2);
    });
});
