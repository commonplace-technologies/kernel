/**
 * `validateMesh` rule 36 — coincident faces within one shell
 * (`CoincidentFaces.ts`).
 *
 * The old pull of a closed band (ABC 00060671 and 00067046)
 * copied the band's loop vertex by vertex: the walls swept from the
 * seam's two halves lay on each other, and each closed rim's copy ran
 * between two vertices at one point. Every other rule passed the result.
 *
 * Pinned in the XY plane and in a rotated, off-origin frame at building
 * scale: two faces on one loop are reported, a closed curve split at a
 * doubled vertex is reported, and only within one shell (two boxes on
 * each other are two shells, ADR-034 row 4); no report on a box, a
 * closed cylinder, or with the rule switched off.
 *
 * Rule 36c (`checkFlatOverlap`, off by default), flat faces overlapping
 * in one plane: a box standing beside
 * another's wall, its bottom extruded down (the push's grow fallback,
 * 2026-11-17), lays the new wall on the wall it stands beside, facing it.
 * The stepped solid before the extrude, whose faces in that plane only
 * share an edge, passes.
 *
 * A sheet folded shut (ADR-123, a crease at ±180°) lays its panels on
 * each other by design: folded in half, as an accordion, or with panels
 * of different sizes, it passes 36b and 36c. A strip rolled round until
 * its last panel lies on its first, with no fold shut between them, is
 * still reported, unless Fold rolled it (its creases carry fold steps):
 * then it is paper rolled onto itself.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { setVertexTolerance } from './ToleranceOps';
import { composeAssemblySyncIfReady, loadBooleanComposer } from '../bsp/BooleanComposer.testutil';
import type { Face, Vertex } from './HalfEdgeMesh';
import { reindexMovedVertices } from './ReindexMovedVertices';
import { DegenerateFaceNormal } from './DegeneracyErrors';

type Frame = { name: string; m: Matrix4; s: number };
const FRAMES: Frame[] = [
    { name: 'XY plane', m: new Matrix4(), s: 1 },
    {
        name: 'rotated, off-origin, building scale',
        m: new Matrix4().compose(
            new Vector3(1375, -622.5, 417.5),
            new Quaternion().setFromAxisAngle(new Vector3(0.9, 0.1, -0.4).normalize(), 0.83),
            new Vector3(1, 1, 1),
        ),
        s: 30,
    },
];
const P = (f: Frame, x: number, y: number, z = 0): Vector3 =>
    new Vector3(x * f.s, y * f.s, z * f.s).applyMatrix4(f.m);
const normalOf = (f: Frame): Vector3 => new Vector3(0, 0, 1).transformDirection(f.m);
const rule36 = (mesh: HalfEdgeMesh): string[] => validateMesh(mesh).filter((e) => e.includes('[rule36]'));

/** A closed cylinder raised from a circle (one wall, closed round by its seam). */
function cylinder(f: Frame): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(P(f, 0, 0), 2 * f.s, normalOf(f));
    const base = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 5 * f.s);
    closeBottomFromNullFaceLoop(mesh, base);
    return mesh;
}

describe('validateMesh rule 36 — coincident faces within one shell', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('reports two faces on one loop (a sheet closed on itself), and not with the rule off', () => {
                const mesh = new HalfEdgeMesh();
                const vs = [[0, 0], [3, 0], [3, 2], [0, 2]].map(([x, y]) => mesh.addVertex(P(f, x, y)));
                for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
                const sheet = [...mesh.faces.values()][0];
                expect(validateMesh(mesh)).toEqual([]);
                closeBottomFromNullFaceLoop(mesh, sheet.outerLoop!.twin!);
                // Rule 36, and rule 20 (on by default since 2026-11-26): the
                // two faces lie in one plane across their edges, wound apart.
                const errors = validateMesh(mesh, undefined, { checkCoplanarFold: false });
                expect(errors).toHaveLength(1);
                expect(errors[0]).toMatch(/^Faces \S+ and \S+: \[rule36\] coincident in one shell/);
                expect(validateMesh(mesh).some((e) => e.includes('zero-dihedral fold'))).toBe(true);
                expect(validateMesh(mesh, undefined, { checkCoincidentFaces: false, checkCoplanarFold: false })).toEqual([]);
            });

            it('reports a closed curve split at a doubled vertex: a closed band\'s wall copied vertex by vertex', () => {
                const mesh = cylinder(f);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                const wall = [...mesh.faces.values()].find((x) => x.surface.kind !== 'planar')!;
                // What the grow fallback did before the fix: each rim's copy
                // runs between two vertices at one point. The broken copy
                // leaves the rims' stored senses against what the faces
                // round them say, so they are taken off first.
                for (const h of mesh.halfEdges.values()) h.curveForward = undefined;
                mesh.extrudeFace(wall, 0.3 * f.s);
                const errors = rule36(mesh);
                expect(errors).toHaveLength(2);
                for (const e of errors) expect(e).toMatch(/a curved edge \(arc\) runs between two vertices at one point/);
            });

            it('passes a curved edge shorter than its vertices\' tolerance: short, not closed (ABC 00064735)', () => {
                const mesh = new HalfEdgeMesh();
                const e = 2e-6 * f.s;
                const a = mesh.addVertex(P(f, 0, 0));
                const b = mesh.addVertex(P(f, 2e-6, 0));
                for (const v of [a, b]) setVertexTolerance(v, 1e-5 * f.s);
                mesh.makeBezierEdge(a, b, {
                    type: 'bezier-cubic',
                    controls: [P(f, 0, 0), P(f, 0.5e-6, 1e-6), P(f, 1.5e-6, 1e-6), P(f, 2e-6, 0)],
                });
                expect(a.position.distanceTo(b.position)).toBeCloseTo(e, 12);
                expect(rule36(mesh)).toEqual([]);
            });

            it('passes a box and a closed cylinder', () => {
                const box = new HalfEdgeMesh();
                addCuboidShell(box, { min: P(f, 0, 0, 0), max: P(f, 0, 0, 0).add(new Vector3(f.s, 2 * f.s, 3 * f.s)) });
                expect(rule36(box)).toEqual([]);
                expect(rule36(cylinder(f))).toEqual([]);
            });

            it('passes faces thin on purpose: a 1e-12 slab; a wall of it, with no width, is not extruded (the fuzzer\'s soak)', () => {
                const mesh = new HalfEdgeMesh();
                addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(0.5, 0.5, 0.5) });
                // The soak's shrunk counterexample, face picks as its op makes them.
                const faces = () => [...mesh.faces.values()];
                mesh.extrudeFace(faces()[0], -1.0000001e-12);
                expect(rule36(mesh)).toEqual([]);
                // The slab's side wall is a strip 1e-12 wide: it has no direction to
                // extrude along, and extruding it any distance laid its two long walls
                // 1e-12 apart (fuzz hunt bucket 557c95a16b). It is refused unchanged.
                expect(() => mesh.extrudeFace(faces()[595 % faces().length], 2.0002e-12)).toThrow(DegenerateFaceNormal);
                expect(rule36(mesh)).toEqual([]);
            });

            it('passes two boxes placed on each other: two shells, not one (ADR-034 row 4)', () => {
                const mesh = new HalfEdgeMesh();
                const lo = new Vector3(-1, 2, 0.5).multiplyScalar(f.s);
                const hi = lo.clone().add(new Vector3(f.s, f.s, f.s));
                addCuboidShell(mesh, { min: lo, max: hi });
                addCuboidShell(mesh, { min: lo, max: hi });
                addCuboidShell(mesh, { min: lo.clone().setZ(hi.z), max: hi.clone().setZ(hi.z + f.s) });
                expect(rule36(mesh)).toEqual([]);
            });

            it('passes two boxes placed on each other with a line drawn from one to the other: a wire joins no shells (tool soak 2026-12-20)', () => {
                const mesh = new HalfEdgeMesh();
                const lo = new Vector3(-1, 2, 0.5).multiplyScalar(f.s);
                const hi = lo.clone().add(new Vector3(f.s, f.s, f.s));
                const cornerOf = (faces: Face[], p: Vector3): Vertex =>
                    faces.flatMap((x) => mesh.getFaceVertices(x)).find((v) => v.position.distanceTo(p) < 1e-9 * f.s)!;
                const first = addCuboidShell(mesh, { min: lo, max: hi });
                const second = addCuboidShell(mesh, { min: lo, max: hi });
                // Two wires out of the boxes and back: from the first box's
                // low corner to a point below them, and on to the second
                // box's high corner.
                const below = mesh.addVertex(lo.clone().sub(new Vector3(f.s, f.s, f.s)));
                mesh.makeFaceEdge(cornerOf(first, lo), below, true);
                mesh.makeFaceEdge(below, cornerOf(second, hi), true);
                expect(validateMesh(mesh)).toEqual([]);
            });
        });
    }
});

describe('validateMesh rule 36c — flat faces overlapping in one plane, in one shell', () => {
    beforeAll(async () => {
        await loadBooleanComposer();
    }, 30_000);

    const OFFSETS: { name: string; o: Vector3; s: number }[] = [
        { name: 'at the origin', o: new Vector3(), s: 1 },
        { name: 'off-origin, building scale', o: new Vector3(1375, -622.5, 417.5), s: 30 },
    ];
    for (const { name, o, s } of OFFSETS) {
        const at = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z).multiplyScalar(s).add(o);
        const box = (lo: Vector3, hi: Vector3): HalfEdgeMesh => {
            const m = new HalfEdgeMesh();
            addCuboidShell(m, { min: lo, max: hi });
            return m;
        };
        /** A's wall x = 2 spans z 0.5 to 1.5; B stands beside it from z = 1 to 2. */
        const stepped = (): HalfEdgeMesh => composeAssemblySyncIfReady(
            [box(at(0, 0, 0.5), at(2, 2, 1.5)), box(at(2, 0.5, 1), at(3, 1, 2))], [], { analyticRetag: false },
        )!.mesh;
        const bottomOfB = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((face) =>
            mesh.getFaceVertices(face).every((v) => Math.abs(v.position.z - at(0, 0, 1).z) < 1e-9 * s && v.position.x > at(2, 0, 0).x - 1e-9 * s))!;

        const rule36c = (mesh: HalfEdgeMesh): string[] =>
            validateMesh(mesh, undefined, { checkFlatOverlap: true }).filter((e) => e.includes('[rule36]'));

        describe(name, () => {
            it('passes the stepped solid: its faces in the wall\'s plane share an edge, not area', () => {
                const mesh = stepped();
                expect(validateMesh(mesh, '+1', { expectClosed: true, checkFlatOverlap: true })).toEqual([]);
            });

            it('reports a wall extruded onto the wall beside it, facing it (the grow fallback)', () => {
                const mesh = stepped();
                mesh.extrudeFace(bottomOfB(mesh), 0.4 * s);
                const errors = rule36c(mesh);
                expect(errors).toHaveLength(1);
                expect(errors[0]).toMatch(/^Faces \S+ and \S+: \[rule36\] overlap in one plane in one shell, facing each other/);
                // The new wall, x = 2 over y 0.5..1 and z 0.6..1, lies wholly on A's wall.
                const shared = Number(/shared area (\S+) of/.exec(errors[0])![1]);
                expect(shared / (s * s)).toBeCloseTo(0.5 * 0.4, 9);
                // Rule 36c is off by default (`checkFlatOverlap`); rule 20, on
                // by default, reads the same wall as a fold where it shares an
                // edge with the wall it lies on.
                expect(validateMesh(mesh, '+1', { expectClosed: true, checkCoplanarFold: false })).toEqual([]);
                expect(validateMesh(mesh, '+1', { expectClosed: true }).some((e) => e.includes('zero-dihedral fold'))).toBe(true);
            });

            it('passes a flat face split in two by a line: two faces in one plane on one edge', () => {
                const mesh = box(at(0, 0, 0), at(2, 2, 1));
                const top = [...mesh.faces.values()].find((face) =>
                    mesh.getFaceVertices(face).every((v) => Math.abs(v.position.z - at(0, 0, 1).z) < 1e-9 * s))!;
                const corners = mesh.getFaceVertices(top);
                mesh.makeFaceEdge(corners[0], corners[2]);
                expect(mesh.faces.size).toBe(7);
                expect(rule36c(mesh)).toEqual([]);
            });
        });
    }
});

describe('validateMesh rule 36 — a sheet folded shut', () => {
    /**
     * A strip of panels, one unit wide, its creases across it at `xs`
     * (the strip's two ends are `xs[0]` and the last), flat in z = 0; then
     * every vertex moved to `to(x, y)`, as Fold moves them.
     */
    function foldedStrip(f: Frame, xs: number[], to: (x: number, y: number) => [number, number, number]): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        const bottom: Vertex[] = xs.map((x) => mesh.addVertex(P(f, x, 0)));
        const top: Vertex[] = xs.map((x) => mesh.addVertex(P(f, x, 1)));
        const outline = [...bottom, ...[...top].reverse()];
        outline.forEach((v, k) => mesh.makeFaceEdge(v, outline[(k + 1) % outline.length]));
        for (let i = 1; i < xs.length - 1; i++) mesh.makeFaceEdge(bottom[i], top[i]);
        expect(mesh.faces.size).toBe(xs.length - 1);
        const moved = new Set<string>();
        xs.forEach((x, i) => {
            for (const [v, y] of [[bottom[i], 0], [top[i], 1]] as const) {
                v.position.copy(P(f, ...to(x, y)));
                mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
                moved.add(v.id);
            }
        });
        reindexMovedVertices(mesh, moved);
        return mesh;
    }
    const rule36All = (mesh: HalfEdgeMesh): string[] =>
        validateMesh(mesh, undefined, { checkFlatOverlap: true }).filter((e) => e.includes('[rule36]'));

    for (const f of FRAMES) {
        describe(f.name, () => {
            it('passes a sheet folded in half: two panels on one boundary (36b)', () => {
                const mesh = foldedStrip(f, [-1, 0, 1], (x, y) => [Math.abs(x), y, 0]);
                expect(validateMesh(mesh, undefined, { checkFlatOverlap: true })).toEqual([]);
            });

            it('passes a crease folded shut under rule 20 (coplanar fold) too', () => {
                const half = foldedStrip(f, [-1, 0, 1], (x, y) => [Math.abs(x), y, 0]);
                expect(validateMesh(half, undefined, { checkCoplanarFold: true, checkFlatOverlap: true })).toEqual([]);
                const zig = (x: number): number => (x <= 1 ? x : x <= 2 ? 2 - x : x - 2);
                const accordion = foldedStrip(f, [0, 1, 2, 3], (x, y) => [zig(x), y, 0]);
                expect(validateMesh(accordion, undefined, { checkCoplanarFold: true, checkFlatOverlap: true })).toEqual([]);
            });

            it('passes an accordion folded shut: three panels on each other', () => {
                const zig = (x: number): number => (x <= 1 ? x : x <= 2 ? 2 - x : x - 2);
                const mesh = foldedStrip(f, [0, 1, 2, 3], (x, y) => [zig(x), y, 0]);
                expect(validateMesh(mesh, undefined, { checkFlatOverlap: true })).toEqual([]);
            });

            it('passes panels of different sizes folded shut, facing each other (36c)', () => {
                const mesh = foldedStrip(f, [-1, 0, 2], (x, y) => [Math.abs(x), y, 0]);
                expect(validateMesh(mesh, undefined, { checkFlatOverlap: true })).toEqual([]);
            });

            it('passes a sheet folded in half whose panels are crossed by flat creases (a FOLD file\'s F edges)', () => {
                // Rabbit Ear's triangle-strip-2: the layers of the stack are
                // joined through creases left flat as well as the ones shut.
                const mesh = foldedStrip(f, [-1, -0.5, 0, 0.5, 1], (x, y) => [Math.abs(x), y, 0]);
                expect(validateMesh(mesh, undefined, { checkCoplanarFold: true, checkFlatOverlap: true })).toEqual([]);
            });

            it('reports a strip rolled round onto itself: its last panel on its first, with no fold shut between', () => {
                const roll: Record<number, [number, number]> = { 0: [0, 0], 1: [1, 0], 2: [1, 1], 3: [0, 1], 4: [0, 0], 5: [1, 0] };
                const mesh = foldedStrip(f, [0, 1, 2, 3, 4, 5], (x, y) => [roll[x][0], y, roll[x][1]]);
                const errors = rule36All(mesh);
                expect(errors).toHaveLength(1);
                expect(errors[0]).toMatch(/^Faces \S+ and \S+: \[rule36\] coincident in one shell/);
            });

            it('passes the same strip when Fold rolled it: its creases carry fold steps', () => {
                const roll: Record<number, [number, number]> = { 0: [0, 0], 1: [1, 0], 2: [1, 1], 3: [0, 1], 4: [0, 0], 5: [1, 0] };
                const mesh = foldedStrip(f, [0, 1, 2, 3, 4, 5], (x, y) => [roll[x][0], y, roll[x][1]]);
                for (const h of mesh.halfEdges.values()) if (h.face && h.twin?.face) h.foldSteps = [90];
                expect(rule36All(mesh)).toEqual([]);
            });

            it('reports a rolled strip whose panels are crossed by flat creases: a flat crease alone stacks nothing', () => {
                const roll = (x: number): [number, number] =>
                    x <= 1 ? [x, 0] : x <= 2 ? [1, x - 1] : x <= 3 ? [3 - x, 1] : x <= 4 ? [0, 4 - x] : [x - 4, 0];
                const mesh = foldedStrip(f, [0, 0.5, 1, 2, 3, 4, 4.5, 5], (x, y) => [roll(x)[0], y, roll(x)[1]]);
                const errors = rule36All(mesh);
                expect(errors.length).toBeGreaterThan(0);
                expect(errors.every((e) => e.includes('[rule36]'))).toBe(true);
            });
        });
    }
});
