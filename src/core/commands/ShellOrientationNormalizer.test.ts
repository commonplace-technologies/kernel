/**
 * Shell orientation normalized at the command boundary.
 *
 * The kernel used to close a hand-drawn shell inside out; this repaired
 * it one layer up, at the command manager. Since 2026-10-15 the draw
 * that closes a polyhedral shell turns it right side out itself
 * (`ShellClosure.ts`), so the suite pins that, and exercises the
 * normalizer on a shell left inside out by anything else: the house
 * drawn, then turned over whole (`drawInvertedHouseInto`).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vertex, Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import { addCuboidShell, reverseFaceWindingByComponent } from '../half-edge/CuboidBuilder';
import { StrictMeshHistory } from './MeshHistory.testutil';
import { SnapshotCommand } from './MeshCommands';
import {
    normalizeShellOrientation,
    isOnePiece,
    setShellSignResolver,
    setShellOrientationFixHandler,
} from './ShellOrientationNormalizer';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

const P: readonly [number, number, number][] = [
    [0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0],
    [0, 0, 2], [2, 0, 2], [2, 2, 2], [0, 2, 2],
    [1, 0, 3], [1, 2, 3],
];
const N: readonly [number, number][] = [
    [0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 5], [2, 6], [3, 7],
    [4, 7], [5, 6], [4, 8], [8, 5], [7, 9], [9, 6], [8, 9],
];

/** Draw the golden-path house directly into `mesh` (no command). */
function drawHouseInto(mesh: HalfEdgeMesh): void {
    const v = P.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2])));
    for (const [a, b] of N) sketchDrawSegment(mesh, v[a], v[b]);
}

/** The house, then turned over whole: a shell an operation left inside out. */
function drawInvertedHouseInto(mesh: HalfEdgeMesh): void {
    drawHouseInto(mesh);
    reverseFaceWindingByComponent([...mesh.faces.values()]);
}

afterEach(() => {
    setShellSignResolver(null);
    setShellOrientationFixHandler(null);
});

describe('shell orientation at the command boundary', () => {
    it('the kernel now closes the drawn house right side out; the fixture turns it over', () => {
        const drawn = new HalfEdgeMesh();
        drawHouseInto(drawn);
        expect(validateMesh(drawn, '+1')).toEqual([]);
        const mesh = new HalfEdgeMesh();
        drawInvertedHouseInto(mesh);
        expect(validateMesh(mesh, '+1')).toEqual([
            "Mesh: signed volume is -10.000000 (expected positive for sign='+1') — likely full-shell inversion",
        ]);
    });

    it('the same gesture through a command closes right-side-out', () => {
        const mesh = new HalfEdgeMesh();
        const cmds = new StrictMeshHistory();
        cmds.execute(new SnapshotCommand(mesh, () => drawInvertedHouseInto(mesh), 'draw house'));

        expect(validateMesh(mesh, '+1')).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(7);
        expect(mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size).toBe(2);
    });

    it('redo restores the NORMALIZED mesh, not the inverted one', () => {
        const mesh = new HalfEdgeMesh();
        const cmds = new StrictMeshHistory();
        cmds.execute(new SnapshotCommand(mesh, () => drawInvertedHouseInto(mesh), 'draw house'));
        expect(validateMesh(mesh, '+1')).toEqual([]);

        cmds.undo();
        expect(mesh.faces.size).toBe(0);

        cmds.redo();
        // Without `refreshAfterState`, redo would replay the pre-flip
        // snapshot and the house would come back inside-out.
        expect(validateMesh(mesh, '+1')).toEqual([]);
        expect(mesh.faces.size).toBe(7);
    });

    it('a correctly-wound builder solid is left completely alone', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        const before = JSON.stringify(mesh.toJSON());

        expect(normalizeShellOrientation(mesh)).toBeNull();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('honors a -1 sign from the injected resolver', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        expect(validateMesh(mesh, '+1')).toEqual([]);

        setShellSignResolver(() => '-1');
        const fix = normalizeShellOrientation(mesh);

        expect(fix?.expectedSign).toBe('-1');
        expect(validateMesh(mesh, '-1')).toEqual([]);
    });

    it('skips open geometry (no enclosed volume)', () => {
        const mesh = new HalfEdgeMesh();
        const v = [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]].map((p) =>
            mesh.addVertex(new Vector3(p[0], p[1], p[2])));
        sketchDrawSegment(mesh, v[0], v[1]);
        sketchDrawSegment(mesh, v[1], v[2]);
        sketchDrawSegment(mesh, v[2], v[3]);
        sketchDrawSegment(mesh, v[3], v[0]);

        expect(mesh.faces.size).toBe(1);
        expect(normalizeShellOrientation(mesh)).toBeNull();
    });

    it('skips a multi-shell mesh (opposite windings are correct there)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        addCuboidShell(mesh, { min: new Vector3(5, 0, 0), max: new Vector3(7, 2, 2) });
        const before = JSON.stringify(mesh.toJSON());

        expect(normalizeShellOrientation(mesh)).toBeNull();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('reports the fix to the injected handler', () => {
        const seen: unknown[] = [];
        setShellOrientationFixHandler((f) => seen.push(f));

        const mesh = new HalfEdgeMesh();
        drawInvertedHouseInto(mesh);
        normalizeShellOrientation(mesh);

        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ expectedSign: '+1', faceCount: 7 });
    });

    it('THE POINT — a window now cuts on a hand-drawn house', () => {
        const mesh = new HalfEdgeMesh();
        const cmds = new StrictMeshHistory();
        cmds.execute(new SnapshotCommand(mesh, () => drawInvertedHouseInto(mesh), 'draw house'));

        // Inscribe a window on the y=0 gable, through a command too.
        cmds.execute(new SnapshotCommand(mesh, () => {
            const at = (x: number, z: number): Vertex => {
                const p = new Vector3(x, 0, z);
                return mesh.findVertexAt(p, 1e-6) ?? mesh.addVertex(p);
            };
            const w = [at(0.5, 0.5), at(1.5, 0.5), at(1.5, 1.5), at(0.5, 1.5)];
            sketchDrawSegment(mesh, w[0], w[1]);
            sketchDrawSegment(mesh, w[1], w[2]);
            sketchDrawSegment(mesh, w[2], w[3]);
            sketchDrawSegment(mesh, w[3], w[0]);
        }, 'draw window'));

        // Previously: innerLoops[0] winding same-direction as outer.
        expect(validateMesh(mesh)).toEqual([]);

        const host = [...mesh.faces.values()].find(
            (f: Face) => f.innerLoops.length > 0,
        );
        expect(host, 'a face carrying the window as an inner loop').toBeDefined();

        const outerN = mesh.computePathNormal(
            mesh.getFaceVertices(host!, 'outer')).normalize();
        const innerN = mesh.computePathNormal(
            mesh.getFaceVertices(host!, 0)).normalize();
        // ADR-006: an inner loop winds AGAINST its outer loop. Before
        // the normalizer this read dot = +1.000 and `validateMesh`
        // flagged it; that is the defect this fix closes.
        expect(outerN.dot(innerN)).toBeLessThan(-0.9);

        // NOT asserted here: whether `subRegionOffset` reports
        // `carved: true`. The carve routes through
        // `composePolyhedralSyncIfReady`, and the manifold-3d WASM is
        // not initialized under vitest — a KNOWN-GOOD builder cuboid
        // returns `carved: false` in this environment too. So `carved`
        // carries no signal in a node test, either way. Whether the
        // window actually cuts belongs to a browser-context test.
    });
});

describe('isOnePiece answers as the full component count does', () => {
    const box = (mesh: HalfEdgeMesh, x: number, y = 0) =>
        addCuboidShell(mesh, { min: new Vector3(x, y, 0), max: new Vector3(x + 1, y + 1, 1) });
    const agrees = (mesh: HalfEdgeMesh) => {
        const C = computeEulerPoincareCounts(mesh).C;
        const fast = isOnePiece(mesh);
        if (fast !== undefined) expect(fast).toBe(C === 1);
        return fast;
    };

    it('one box is one piece', () => {
        const mesh = new HalfEdgeMesh();
        box(mesh, 0);
        expect(agrees(mesh)).toBe(true);
    });

    it('two boxes apart are two, whichever the walk starts from', () => {
        const mesh = new HalfEdgeMesh();
        box(mesh, 0);
        box(mesh, 5);
        expect(agrees(mesh)).toBe(false);
    });

    it('a box beside a plotted point is still one piece', () => {
        const mesh = new HalfEdgeMesh();
        mesh.addVertex(new Vector3(-3, 0, 0));
        box(mesh, 0);
        expect(agrees(mesh)).toBe(true);
    });

    it('a box with a loose line beside it is two', () => {
        const mesh = new HalfEdgeMesh();
        box(mesh, 0);
        const a = mesh.addVertex(new Vector3(4, 0, 0));
        mesh.makeEdgeVertex(a, new Vector3(5, 0, 0));
        expect(agrees(mesh)).toBe(false);
    });

    it('a field of boxes, each walk start', () => {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < 20; i++) box(mesh, (i % 5) * 3, Math.floor(i / 5) * 3);
        expect(agrees(mesh)).toBe(false);
    });
});
