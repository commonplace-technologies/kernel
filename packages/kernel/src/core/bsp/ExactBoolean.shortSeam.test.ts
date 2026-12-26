/**
 * Short seam edges in the exact Boolean (NIST CTC 02 AP242-e2, the corpus
 * box subtract): the imprint left seam edges one to six weld bands long,
 * and `imprint:unpartnered` sent the Boolean to its BSP fallback.
 *
 * 1. Pairing. A seam is paired when each side's interior samples lie on
 *    the other's edge, but the on-edge test leaves out a band about each
 *    end, so on an edge a few bands long every sample fell in it. A box
 *    standing on a cube's top corner, its foot 3.5 to 6 bands below the
 *    top, has seams that short on the cube's sides; main refused all three
 *    operations. From 2 to 3.5 bands the foot's corner seam on the cube's
 *    side is under two bands long, and (3) dropped it as a point: the cut
 *    was left open and the sew refused. It links the cut, so it is kept.
 * 2. Ends in a tolerant edge's tube (`weldEndsInTubes`). Two curves ending
 *    on one imported edge each from its own surface land up to the edge's
 *    trim tolerance apart, and the edge is split twice. A line's end moves
 *    onto the curved curve's end where that end lies on the edge within
 *    the band, however near the two ends are.
 * 3. Points (`dropPointPieces`): a straight piece no longer than two bands
 *    cannot be found along a boundary or paired, and is dropped, unless
 *    it links the cut (each end on another piece's end or the face's loop).
 *    A curved piece whose every point lies within the band of its start
 *    is a point too, and is dropped.
 * 4. Runs in a tube (`trimTubeRuns`, NIST FTC 10 AP242-e2): one face's
 *    curve runs on along the imported edge, inside its tube, past the
 *    neighboring face's curve's end; it is cut back to that end.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { LINE_CURVE, type EdgeCurve } from '../half-edge/EdgeCurve';
import { imprint, type ImprintCurve } from '../half-edge/Imprint';
import { dropPointPieces, trimTubeRuns, weldEndsInTubes } from '../half-edge/ImprintTubes';
import { exactBoolean } from './ExactBoolean';
import { pointOnArc } from '../math/ArcMath';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

const cube = (min: Vector3, max: Vector3): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min, max });
    return m;
};

describe('exact Boolean: a box whose foot is a few bands below a cube top', () => {
    for (const k of [2, 2.5, 3, 3.5, 4, 6]) {
        for (const op of ['difference', 'union', 'intersection'] as const) {
            it(`${k} bands, ${op}`, () => {
                const a = cube(new Vector3(0, 0, 0), new Vector3(1, 1, 1));
                const band = withOperandWeld([a], () => activeWeldTolerance());
                const depth = k * band;
                const b = cube(new Vector3(0.5, 0.5, 1 - depth), new Vector3(1.5, 1.5, 2));
                const res = withOperandWeld([a, b], () => exactBoolean(a, b, op));
                if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
                expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
                const shared = 0.25 * depth;
                const want = op === 'difference' ? 1 - shared : op === 'union' ? 1 + computeSignedVolume(b) - shared : shared;
                expect(Math.abs(res.volume - want) / shared).toBeLessThan(1e-6);
            });
        }
    }
});

/** A cube whose bottom front edge (y = 0, z = 0) carries a trim tube. */
function tubedCube(tube: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = cube(new Vector3(0, 0, 0), new Vector3(1, 1, 1));
    const edge = [...mesh.halfEdges.values()].find((h) => {
        const p = h.vertex.position, q = h.twin!.vertex.position;
        return p.y === 0 && p.z === 0 && q.y === 0 && q.z === 0;
    })!;
    for (const h of [edge, edge.twin!] as HalfEdge[]) (h as unknown as { paramTrim: { tolerance: number } }).paramTrim = { tolerance: tube };
    return { mesh, face: [...mesh.faces.values()][0] };
}

/**
 * A stand-in for a curved curve: the weld reads only its kind and ends. Not
 * a conic, which a line's end may also cut back (`conicsBackToLines`).
 */
const CURVED = { type: 'bezier-cubic' } as unknown as EdgeCurve;

describe('weldEndsInTubes', () => {
    const tol = 1e-6;
    const tube = 3e-6;

    it('moves a line end onto a curved end lying on the edge', () => {
        const { mesh, face } = tubedCube(tube);
        const onEdge = new Vector3(0.5, 0, 0);
        const curvedEnd = new Vector3(0.5 + 2e-6, 0, 5e-7);
        const line: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0.5, 0.3, 0), end: onEdge.clone() };
        const arc: ImprintCurve = { curve: CURVED, start: curvedEnd.clone(), end: new Vector3(0.5, 0, 0.3) };
        const moved = weldEndsInTubes(mesh, new HalfEdgeMesh(), [new Map([[face, [line, arc]]])], tol);
        expect([...moved]).toEqual([line]);
        expect(line.end.equals(curvedEnd)).toBe(true);
        expect(arc.start.equals(curvedEnd)).toBe(true);
    });

    it('moves a line end onto a curved end within the band of it too', () => {
        // Left apart, the imprint cut both at the first vertex it made, and a
        // patch-intersection curve then missed its vertex by up to the band
        // (NIST CTC 02 AP242-e2: 2.9e-7 at a band of 1.2e-6, validator rule 28).
        const { mesh, face } = tubedCube(tube);
        const curvedEnd = new Vector3(0.5 + 3e-7, 0, 1e-7);
        const line: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0.5, 0.3, 0), end: new Vector3(0.5, 0, 0) };
        const arc: ImprintCurve = { curve: CURVED, start: curvedEnd.clone(), end: new Vector3(0.5, 0, 0.3) };
        const moved = weldEndsInTubes(mesh, new HalfEdgeMesh(), [new Map([[face, [line, arc]]])], tol);
        expect([...moved]).toEqual([line]);
        expect(line.end.equals(curvedEnd)).toBe(true);
    });

    it('leaves the ends where the curved end is off the edge by more than the band', () => {
        const { mesh, face } = tubedCube(tube);
        const line: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0.5, 0.3, 0), end: new Vector3(0.5, 0, 0) };
        const arc: ImprintCurve = { curve: CURVED, start: new Vector3(0.5, 0, 2e-6), end: new Vector3(0.5, 0, 0.3) };
        expect(weldEndsInTubes(mesh, new HalfEdgeMesh(), [new Map([[face, [line, arc]]])], tol).size).toBe(0);
        expect(line.end.equals(new Vector3(0.5, 0, 0))).toBe(true);
    });

    it('leaves ends on an edge with no tube', () => {
        const { mesh, face } = tubedCube(0);
        const line: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0.5, 0.3, 0), end: new Vector3(0.5, 0, 0) };
        const arc: ImprintCurve = { curve: CURVED, start: new Vector3(0.5 + 2e-6, 0, 0), end: new Vector3(0.5, 0, 0.3) };
        expect(weldEndsInTubes(mesh, new HalfEdgeMesh(), [new Map([[face, [line, arc]]])], tol).size).toBe(0);
    });

    it('joins two lines at the end nearer the edge', () => {
        const { mesh, face } = tubedCube(tube);
        const near = new Vector3(0.5, 0, 0);
        const l1: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0.5, 0.3, 0), end: new Vector3(0.5 + 2e-6, 0, 8e-7) };
        const l2: ImprintCurve = { curve: LINE_CURVE, start: near.clone(), end: new Vector3(0.5, 0, 0.3) };
        const moved = weldEndsInTubes(mesh, new HalfEdgeMesh(), [new Map([[face, [l1, l2]]])], tol);
        expect([...moved]).toEqual([l1]);
        expect(l1.end.equals(near)).toBe(true);
    });
});

describe('an end inside a tolerant edge\'s tube, short of the edge', () => {
    // NIST CTC 02 AP242-e2: a plane's line, solved on its face, stopped 3e-6
    // short of an imported edge whose tube is 2.9e-6 (band 1.2e-6); it never
    // crossed the edge, its end read as free, and the line stayed a wire:
    // a seam with no partner, or the cutter open at the sew. Here a short
    // line from the face's side stops 5 bands above its tubed bottom edge.
    const tol = 1e-6;
    const run = (gap: number, tube: number) => {
        const { mesh } = tubedCube(tube);
        const front = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.y === 0))!;
        const before = mesh.faces.size;
        const line: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0, 0, 0.005), end: new Vector3(0.005, 0, gap) };
        const r = imprint(mesh, [line], [front], { tol });
        return { mesh, before, r };
    };

    it('cuts the face across, the end on the edge', () => {
        const { mesh, before, r } = run(5e-6, 6e-6);
        expect(mesh.faces.size).toBe(before + 1);
        expect(r.faces[0].wires).toHaveLength(0);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('leaves the end free on an edge with no tube', () => {
        const { mesh, before, r } = run(5e-6, 0);
        expect(mesh.faces.size).toBe(before);
        expect(r.faces[0].wires).toHaveLength(1);
    });
});

describe('dropPointPieces', () => {
    it('drops a line no longer than two bands, keeps a longer one and any curve', () => {
        const tol = 1e-6;
        const face = {} as Face;
        const short: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0, 0, 0), end: new Vector3(1.9e-6, 0, 0) };
        const long: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0, 0, 0), end: new Vector3(2.1e-6, 0, 0) };
        const arc: ImprintCurve = { curve: CURVED, start: new Vector3(0, 0, 0), end: new Vector3(1.5e-6, 0, 0) };
        const lists = [new Map([[face, [short, long, arc]]])];
        expect(dropPointPieces(lists, new Set(), tol)).toBe(1);
        expect(lists[0].get(face)).toEqual([long, arc]);
    });

    it('keeps a short line linking two pieces of a cut, drops one lying along a piece', () => {
        const tol = 1e-6;
        const face = {} as Face;
        const line = (a: Vector3, b: Vector3): ImprintCurve => ({ curve: LINE_CURVE, start: a, end: b });
        // A cut turning a corner: in along x, a 1.5-band link down z, out along y.
        const p = new Vector3(0, 0, 0), q = new Vector3(0, 0, -1.5e-6);
        const into = line(new Vector3(-1, 0, 0), p), link = line(p, q), out = line(q, new Vector3(0, 1, -1.5e-6));
        // And a short line lying along a longer one: a stretch of it.
        const along = line(new Vector3(0.2, 1e-7, 0), new Vector3(0.2000015, 1e-7, 0)), host = line(new Vector3(0.1, 0, 0), new Vector3(0.5, 0, 0));
        const lists = [new Map([[face, [into, link, out, host, along]]])];
        expect(dropPointPieces(lists, new Set(), tol)).toBe(1);
        expect(lists[0].get(face)).toEqual([into, link, out, host]);
    });

    it('drops a curve whose ends the weld made one point', () => {
        const tol = 1e-6;
        const face = {} as Face;
        const arc: ImprintCurve = { curve: CURVED, start: new Vector3(0, 0, 0), end: new Vector3(5e-7, 0, 0) };
        const lists = [new Map([[face, [arc]]])];
        expect(dropPointPieces(lists, new Set([arc]), tol)).toBe(1);
        expect(lists[0].has(face)).toBe(false);
    });

    it('drops a curved piece that stays at one point, keeps a closed or nearly closed curve', () => {
        // ABC 00066670: a thread flank's crossing with a pushed slab's wall,
        // clipped to 7e-16 at the wall's corner, one copy on each solid.
        const tol = 1e-6;
        const face = {} as Face;
        const arc = (sweep: number): ImprintCurve => {
            const curve = { type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 1, startAngle: 0, sweepAngle: sweep, refAxis: new Vector3(1, 0, 0) } as const;
            return { curve, start: pointOnArc(curve, 0), end: pointOnArc(curve, 1) };
        };
        const point = arc(1e-15), circle = arc(2 * Math.PI), almost = arc(2 * Math.PI - 1e-7);
        const lists = [new Map([[face, [point, circle, almost]]])];
        expect(dropPointPieces(lists, new Set(), tol, [new HalfEdgeMesh()])).toBe(1);
        expect(lists[0].get(face)).toEqual([circle, almost]);
    });
});

describe('trimTubeRuns', () => {
    const tol = 1e-6;
    const tube = 3e-6;
    /** 18 degrees off the tubed edge (the x axis), as the cutter met the edge on FTC 10. */
    const dir = new Vector3(Math.cos(Math.PI / 10), 0, Math.sin(Math.PI / 10));
    const along = (s: number) => new Vector3(0.5, 0, 0).addScaledVector(dir, s);
    /** A face beside the tubed edge (`tubedCube`'s y = 0, z = 0 edge). */
    const besideEdge = (mesh: HalfEdgeMesh): Face => {
        const h = [...mesh.halfEdges.values()].find((e) => (e as unknown as { paramTrim?: unknown }).paramTrim)!;
        return h.face!;
    };

    it('cuts a run along the edge back to the neighbor curve\'s end lying on it', () => {
        const { mesh } = tubedCube(tube);
        const face = besideEdge(mesh);
        // The run: 5 bands from its free end on the edge to the neighbor's
        // end, 1.5 bands off the edge there, inside the tube.
        const run: ImprintCurve = { curve: LINE_CURVE, start: along(0), end: along(0.2) };
        const meet = along(5e-6);
        const neighbor: ImprintCurve = { curve: LINE_CURVE, start: meet.clone(), end: new Vector3(0.5, 0.3, 0) };
        const lists = [new Map([[face, [run, neighbor]]])];
        expect(trimTubeRuns(mesh, new HalfEdgeMesh(), lists, tol)).toBe(1);
        expect(run.start.distanceTo(meet)).toBeLessThan(1e-12);
        expect(run.end.equals(along(0.2))).toBe(true);
        expect(neighbor.start.equals(meet)).toBe(true);
    });

    it('leaves a run whose free end is another curve\'s end too', () => {
        const { mesh } = tubedCube(tube);
        const face = besideEdge(mesh);
        const run: ImprintCurve = { curve: LINE_CURVE, start: along(0), end: along(0.2) };
        const neighbor: ImprintCurve = { curve: LINE_CURVE, start: along(5e-6), end: new Vector3(0.5, 0.3, 0) };
        const other: ImprintCurve = { curve: LINE_CURVE, start: along(0), end: new Vector3(0.5, -0.3, 0) };
        expect(trimTubeRuns(mesh, new HalfEdgeMesh(), [new Map([[face, [run, neighbor, other]]])], tol)).toBe(0);
        expect(run.start.equals(along(0))).toBe(true);
    });

    it('leaves a run where the neighbor\'s end is off the curve by more than the band', () => {
        const { mesh } = tubedCube(tube);
        const face = besideEdge(mesh);
        const run: ImprintCurve = { curve: LINE_CURVE, start: along(0), end: along(0.2) };
        const neighbor: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0.5 + 5e-6, 0, 0), end: new Vector3(0.5, 0.3, 0) };
        expect(trimTubeRuns(mesh, new HalfEdgeMesh(), [new Map([[face, [run, neighbor]]])], tol)).toBe(0);
        expect(run.start.equals(along(0))).toBe(true);
    });

    it('leaves a run along an edge with no tube, and one that leaves the tube', () => {
        const flat = tubedCube(0);
        const r0: ImprintCurve = { curve: LINE_CURVE, start: along(0), end: along(0.2) };
        const n0: ImprintCurve = { curve: LINE_CURVE, start: along(2e-6), end: new Vector3(0.5, 0.3, 0) };
        expect(trimTubeRuns(flat.mesh, new HalfEdgeMesh(), [new Map([[flat.face, [r0, n0]]])], tol)).toBe(0);
        const { mesh } = tubedCube(tube);
        const face = besideEdge(mesh);
        // 20 bands on, the run is 6 bands off the edge: out of the tube.
        const r1: ImprintCurve = { curve: LINE_CURVE, start: along(0), end: along(0.2) };
        const n1: ImprintCurve = { curve: LINE_CURVE, start: along(2e-5), end: new Vector3(0.5, 0.3, 0) };
        expect(trimTubeRuns(mesh, new HalfEdgeMesh(), [new Map([[face, [r1, n1]]])], tol)).toBe(0);
    });

    it('leaves a curve lying along the edge the whole way (NIST FTC 08 RC push)', () => {
        // A cutter's face through the edge: its curve is in the tube end to
        // end, so there is no run off the edge to cut back, and a
        // neighbor's end near either end must not cut it to a point.
        const { mesh } = tubedCube(tube);
        const face = besideEdge(mesh);
        const a = new Vector3(0.3, 0, 0), b = new Vector3(0.7, 0, 0);
        const run: ImprintCurve = { curve: LINE_CURVE, start: a.clone(), end: b.clone() };
        const neighbor: ImprintCurve = { curve: LINE_CURVE, start: new Vector3(0.7 - 2e-6, 0, 0), end: new Vector3(0.7, 0.3, 0) };
        expect(trimTubeRuns(mesh, new HalfEdgeMesh(), [new Map([[face, [run, neighbor]]])], tol)).toBe(0);
        expect(run.start.equals(a) && run.end.equals(b)).toBe(true);
    });

    it('leaves a run on a face the tubed edge does not bound', () => {
        const { mesh } = tubedCube(tube);
        const edgeFaces = new Set([...mesh.halfEdges.values()].filter((e) => (e as unknown as { paramTrim?: unknown }).paramTrim).map((e) => e.face));
        const away = [...mesh.faces.values()].find((f) => !edgeFaces.has(f))!;
        const run: ImprintCurve = { curve: LINE_CURVE, start: along(0), end: along(0.2) };
        const neighbor: ImprintCurve = { curve: LINE_CURVE, start: along(5e-6), end: new Vector3(0.5, 0.3, 0) };
        expect(trimTubeRuns(mesh, new HalfEdgeMesh(), [new Map([[away, [run, neighbor]]])], tol)).toBe(0);
    });
});
