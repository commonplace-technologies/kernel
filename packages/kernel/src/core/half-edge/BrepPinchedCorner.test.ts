/**
 * `splitPinchedCorners`: a corner a B-rep shell's faces meet at in more
 * than one fan is given a vertex per fan, so `buildBrepShell` builds the
 * shell instead of refusing it (ABC 00064333: one closed shell whose two
 * sides meet at one corner; ADR-034 proposition 5 keeps a pinched solid).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import { splitPinchedCorners } from './BrepPinchedCorner';
import { computeSignedVolume, validateMesh } from './MeshValidator';

/** A spec written vertex by vertex, its edges named by their ends. */
class Table {
    vertices: Vector3[] = [];
    edges: { from: number; to: number }[] = [];
    faces: { surface: { kind: 'planar' }; loops: BrepEdgeUse[][] }[] = [];
    v(x: number, y: number, z: number): number { return this.vertices.push(new Vector3(x, y, z)) - 1; }
    /** A face through the vertices in order, each side an edge (made the first time it is run). */
    face(...vs: number[]): void {
        const loop = vs.map((a, i) => {
            const b = vs[(i + 1) % vs.length];
            let e = this.edges.findIndex((x) => (x.from === a && x.to === b) || (x.from === b && x.to === a));
            if (e < 0) e = this.edges.push({ from: a, to: b }) - 1;
            return { edge: e, reversed: this.edges[e].from !== a };
        });
        this.faces.push({ surface: { kind: 'planar' }, loops: [loop] });
    }
    spec(): BrepShellSpec { return { vertices: this.vertices, edges: this.edges, faces: this.faces }; }
}

/** Two tetrahedra, one above the origin and one below, sharing their tip there: one shell, pinched. */
function hourglass(): BrepShellSpec {
    const t = new Table();
    const o = t.v(0, 0, 0);
    for (const z of [1, -1]) {
        const [a, b, c] = [t.v(1, 0, z), t.v(-0.5, 0.8, z), t.v(-0.5, -0.8, z)];
        if (z < 0) { t.face(o, a, b); t.face(o, b, c); t.face(o, c, a); t.face(a, c, b); } else { t.face(o, b, a); t.face(o, c, b); t.face(o, a, c); t.face(a, b, c); }
    }
    return t.spec();
}

describe('splitPinchedCorners', () => {
    it('gives each closed fan at a pinched corner its own vertex: the shell builds closed and valid', () => {
        const spec = hourglass();
        const refused = buildBrepShell(new HalfEdgeMesh(), spec);
        expect(isBrepShellRefusal(refused) && refused.reason).toBe('pinched-vertex');

        const { spec: split, split: n } = splitPinchedCorners(spec);
        expect(n).toBe(1);
        expect(split.vertices.length).toBe(spec.vertices.length + 1);
        const mesh = new HalfEdgeMesh();
        const r = buildBrepShell(mesh, split);
        expect(isBrepShellRefusal(r)).toBe(false);
        expect(!isBrepShellRefusal(r) && r.closed).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Both tetrahedra, each 1 × the base triangle's area / 3.
        const base = 0.5 * 1.5 * 1.6;
        expect(computeSignedVolume(mesh)).toBeCloseTo(2 * base / 3, 12);
        // Two vertices at the tip, one for each fan.
        expect([...mesh.vertices.values()].filter((v) => v.position.length() === 0)).toHaveLength(2);
    });

    it('gives each open fan where an opening passes through a corner twice its own vertex', () => {
        const t = new Table();
        const o = t.v(0, 0, 0), a = t.v(1, 0, 0), b = t.v(1, 1, 0), c = t.v(-1, 0, 0), d = t.v(-1, -1, 0);
        t.face(o, a, b);
        t.face(o, c, d);
        const refused = buildBrepShell(new HalfEdgeMesh(), t.spec());
        expect(isBrepShellRefusal(refused) && refused.reason).toBe('pinched-opening');

        const { spec, split } = splitPinchedCorners(t.spec());
        expect(split).toBe(1);
        const mesh = new HalfEdgeMesh();
        const r = buildBrepShell(mesh, spec);
        expect(!isBrepShellRefusal(r) && !r.closed).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
    });

    it('leaves a shell with no pinched corner as it is', () => {
        const t = new Table();
        const [o, a, b, c] = [t.v(0, 0, 0), t.v(1, 0, 0), t.v(0, 1, 0), t.v(0, 0, 1)];
        t.face(o, b, a); t.face(o, a, c); t.face(o, c, b); t.face(a, b, c);
        const spec = t.spec();
        expect(splitPinchedCorners(spec)).toEqual({ spec, split: 0 });
    });
});
