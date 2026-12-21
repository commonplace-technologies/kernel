/**
 * Decision 2026-12-21 (option A): a wall on part of an open sheet. The
 * selected faces become a closed slab; the faces beside them stay joined
 * along its edge. Where the slab grows away from a neighbor the neighbor
 * stands on the edge it shared; where it grows into the fold a neighbor
 * makes, the neighbor's strip on the rim goes and the rest of it stands
 * on the copy's edge.
 *
 * Three frames per case (axis-aligned; rotated, tilted, off-origin;
 * building scale). Volumes are closed-form.
 */
import { describe, it, expect } from 'vitest';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';
import { validateMesh, computeSignedVolume } from './MeshValidator';
import { isPlaneResolveRejection, type PlaneResolveRejectionReason } from './PlaneResolve';
import { offsetWall, planOffsetWall } from './OffsetWall';
import { facesAroundEdge } from './RadialRingCore';
import { FRAMES, P, X, Y, Z, neg, pick, toLocal, type Frame } from './PlaneResolve.testutil';
import { Vector3 } from '../math/linear';

const snapshot = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

function reasonOf(run: () => unknown): PlaneResolveRejectionReason | 'did-not-throw' | 'other-error' {
    try { run(); } catch (e) { return isPlaneResolveRejection(e) ? e.reason : 'other-error'; }
    return 'did-not-throw';
}

/** A prism over `profile` (local XY), 2 high, with every face but the ones facing `keep` removed: an open sheet. */
function sheetOf(f: Frame, profile: [number, number][], keep: Vector3[]): { m: HalfEdgeMesh; faces: Face[] } {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, profile.map(([x, y]) => P(f, x, y, 0)), 2 * f.s);
    const faces = keep.map((n) => pick(m, f, n));
    const kept = new Set(faces);
    const edges = new Set(faces.flatMap((x) => m.getFaceHalfEdges(x, 'all')).flatMap((he) => [he, he.twin!]));
    const corners = new Set([...edges].map((he) => he.vertex));
    m.deleteEntities(new Set([
        ...[...m.faces.values()].filter((x) => !kept.has(x)).map((x) => x.id),
        ...[...m.halfEdges.values()].filter((he) => !edges.has(he)).map((he) => he.id),
        ...[...m.vertices.values()].filter((v) => !corners.has(v)).map((v) => v.id),
    ]));
    return { m, faces };
}
const SQUARE: [number, number][] = [[0, 0], [3, 0], [3, 3], [0, 3]];

/** The local box of `face`'s corners (local units: the frame's scale divided out). */
function extent(m: HalfEdgeMesh, f: Frame, face: Face): { min: Vector3; max: Vector3 } {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of m.getFaceVertices(face)) { const p = toLocal(f, v.position); min.min(p); max.max(p); }
    return { min, max };
}

/**
 * Whether the neighbor `id` stands on an edge of one of the slab's faces
 * (`slab`, by id: the wall rebuilds the mesh, so faces are read by id).
 */
function standsOnSlab(m: HalfEdgeMesh, id: string, slab: readonly Face[]): boolean {
    const ids = new Set(slab.map((g) => g.id));
    const neighbor = m.faces.get(id)!;
    return m.getFaceHalfEdges(neighbor, 'all').some((h) => facesAroundEdge(h).some((g) => g !== neighbor && ids.has(g.id)));
}
const faceOf = (m: HalfEdgeMesh, face: Face): Face => m.faces.get(face.id)!;

/** A valid mesh whose closed part is the slab, of the given volume (local units). */
function expectSlab(m: HalfEdgeMesh, f: Frame, volume: number): void {
    expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
    expect(computeSignedVolume(m) / f.s ** 3).toBeCloseTo(volume, 7);
}

describe.each(FRAMES)('wall on part of an open sheet — $name', (f) => {
    const t = 0.2 * f.s;
    const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 7); // local units

    it('the plan says so, and reads its range off the selection alone', () => {
        const { m, faces } = sheetOf(f, SQUARE, [neg(Z), neg(X), X]);
        const pristine = snapshot(m);
        const plan = planOffsetWall(m, [faces[0]]);
        expect(plan.part).toBeDefined();
        expect(plan.faces).toEqual([faces[0]]);
        expect(snapshot(m)).toBe(pristine);
    });

    describe('a fold: a 3 × 2 face and its neighbor at a right angle', () => {
        // The selected face faces −Y (it lies in y = 0); its neighbor lies in x = 0, along +Y.
        it('pulled away from the fold: the neighbor stands on the edge it shared, unchanged', () => {
            const { m, faces: [face, wall] } = sheetOf(f, SQUARE, [neg(Y), neg(X)]);
            offsetWall(m, [face], t);
            expectSlab(m, f, 3 * 2 * 0.2);
            expect(m.faces.has(face.id)).toBe(true); // the faces keep their ids
            const e = extent(m, f, faceOf(m, wall));
            close(e.min.y, 0);
            close(e.max.y, 3);
            expect(standsOnSlab(m, wall.id, [face])).toBe(true);
        });

        it('pushed into the fold: the strip of the neighbor on the rim goes, the rest stands on the copy\'s edge', () => {
            const { m, faces: [face, wall] } = sheetOf(f, SQUARE, [neg(Y), neg(X)]);
            const r = offsetWall(m, [face], -t);
            expectSlab(m, f, 3 * 2 * 0.2);
            expect(m.faces.has(face.id)).toBe(true);
            const rest = faceOf(m, wall);
            expect(m.getFaceVertices(rest)).toHaveLength(4);
            const e = extent(m, f, rest);
            close(e.min.y, 0.2);
            close(e.max.y, 3);
            close(e.min.z, 0);
            close(e.max.z, 2);
            expect(standsOnSlab(m, wall.id, r.copies)).toBe(true);
            // The rim along the old edge is the slab's side there, in the neighbor's plane.
            expect(m.faces.size).toBe(7);
        });
    });

    describe('a floor between two walls (a U)', () => {
        for (const [d, name] of [[t, 'below the floor'], [-t, 'between the walls']] as const) {
            it(`${name}: both walls joined, the slab exact`, () => {
                const { m, faces: [floor, a, b] } = sheetOf(f, SQUARE, [neg(Z), neg(X), X]);
                const r = offsetWall(m, [floor], d);
                expectSlab(m, f, 3 * 3 * 0.2);
                for (const wall of [a, b]) {
                    const rest = m.faces.get(wall.id)!;
                    const e = extent(m, f, rest);
                    close(e.min.z, d > 0 ? 0 : 0.2);
                    close(e.max.z, 2);
                    expect(standsOnSlab(m, wall.id, d > 0 ? [floor] : r.copies)).toBe(true);
                }
            });
        }

        it('thicker than the walls are high: refused, the mesh unchanged', () => {
            const { m, faces: [floor] } = sheetOf(f, SQUARE, [neg(Z), neg(X), X]);
            const pristine = snapshot(m);
            expect(reasonOf(() => offsetWall(m, [floor], -2.5 * f.s))).toBe('neighbor-overlap');
            expect(snapshot(m)).toBe(pristine);
        });
    });

    describe('a floor in a corner of two walls', () => {
        for (const d of [t, -t]) {
            it(`${d > 0 ? 'below' : 'above'} the floor: both walls joined, and still joined to each other`, () => {
                const { m, faces: [floor, a, b] } = sheetOf(f, SQUARE, [neg(Z), neg(X), neg(Y)]);
                offsetWall(m, [floor], d);
                expectSlab(m, f, 3 * 3 * 0.2);
                const ra = m.faces.get(a.id)!;
                const rb = m.faces.get(b.id)!;
                expect(m.getFaceHalfEdges(ra, 'all').some((h) => h.twin?.face === rb)).toBe(true);
                close(extent(m, f, ra).min.z, d > 0 ? 0 : 0.2);
                close(extent(m, f, rb).min.z, d > 0 ? 0 : 0.2);
            });
        }
    });

    it('a wall leaning over the selection is cut along its own plane', () => {
        // A triangle prism: the face in y = 0 is selected; the face from
        // (0, 0) to (1, 2) leans over it at about 63°.
        const { m, faces: [face, lean] } = sheetOf(f, [[0, 0], [3, 0], [1, 2]], [neg(Y), new Vector3(-2, 1, 0).normalize()]);
        const r = offsetWall(m, [face], -t);
        // The slab's side at the fold lies in the leaning wall: a trapezoid profile, 3 at the base, 3 − 0.1 at 0.2.
        expectSlab(m, f, 0.2 * (3 + 3 - 0.1) / 2 * 2);
        const rest = m.faces.get(lean.id)!;
        expect(standsOnSlab(m, lean.id, r.copies)).toBe(true);
        close(extent(m, f, rest).min.y, 0.2);
    });

    it('a neighbor in the same plane: it stays on the slab\'s edge, either way', () => {
        for (const d of [t, -t]) {
            const { m, faces: [floor] } = sheetOf(f, SQUARE, [neg(Z)]);
            // Cut the square in two along x = 1.
            const edges = m.getFaceHalfEdges(floor, 'outer');
            const at = (y: number) => edges.find((h) => Math.abs(toLocal(f, h.vertex.position).y - toLocal(f, h.twin!.vertex.position).y) < 1e-9 * f.s
                && Math.abs(toLocal(f, h.vertex.position).y - y) < 1e-9 * f.s)!;
            const v0 = m.splitEdge(at(0), P(f, 1, 0, 0));
            const v1 = m.splitEdge(at(3), P(f, 1, 3, 0));
            m.splitFace(floor, v0, v1);
            const [one, two] = [...m.faces.values()];
            const small = extent(m, f, one).max.x < 1.5 ? one : two;
            const other = small === one ? two : one;
            const pristine = extent(m, f, other);
            offsetWall(m, [small], d);
            expectSlab(m, f, 1 * 3 * 0.2);
            const e = extent(m, f, m.faces.get(other.id)!);
            expect(e.min.distanceTo(pristine.min)).toBeLessThan(1e-9);
            expect(e.max.distanceTo(pristine.max)).toBeLessThan(1e-9);
            expect(standsOnSlab(m, other.id, [small])).toBe(true);
        }
    });
});
