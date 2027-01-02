/**
 * `splitDisjointShells` — find disjoint face shells in a HalfEdgeMesh
 * and return one standalone mesh per shell. Bug-bash (interactive
 * intersection lines): the assembly composer needs each shell as its
 * own positive contributor so `Manifold.union` can insert intersection
 * edges between overlapping shells.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { closedShellOf, findDisjointFaceShells, findSolidShells, shellsHaveAnyOverlap, solidShellsKeepingIds, splitDisjointShells } from './DisjointShells';
import { loadKernel } from '../kernelLoad';
import { meshDifference } from '../bsp/MeshBoolean';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

beforeAll(async () => {
    // splitDisjointShells round-trips through halfEdgeToMeshGL and
    // meshGLToHalfEdge, neither of which need the bridge — but warming
    // here keeps these tests robust if the implementation evolves.
    await loadKernel();
});

describe('findDisjointFaceShells', () => {
    it('a solid with a hole right through it is one shell, wherever the walk starts', () => {
        // Both caps are annular: each is joined to the tunnel's walls only
        // through its inner loop. Walking outer loops alone, the six box
        // faces never reached the four walls.
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
        const shaft = new HalfEdgeMesh();
        addCuboidShell(shaft, { min: new Vector3(1, 1, -1), max: new Vector3(2, 2, 5) });
        const result = meshDifference(box, shaft);
        if (!result.ok) throw new Error(result.detail);
        const m = result.mesh;
        const { F, H, C, G } = computeEulerPoincareCounts(m);
        expect({ F, H, C, G }).toEqual({ F: 10, H: 2, C: 1, G: 1 });

        const components = findDisjointFaceShells(m);
        expect(components.length).toBe(1);
        expect(components[0].size).toBe(10);
        for (const start of m.faces.keys()) {
            const reached = [...m.getConnectedComponent(start)].filter((id) => m.faces.has(id));
            expect(reached.length).toBe(10);
        }
        expect(shellsHaveAnyOverlap(m)).toBe(false);
        expect(splitDisjointShells(m)).toEqual([m]);
    });

    it('a face inscribed in another face\'s hole is the same shell, from every start face', () => {
        // The pane meets its wall only across the wall's INNER loop. The
        // walk used to read a face's outer loop only, so from the pane it
        // reached the wall and from the wall it never reached the pane:
        // one shell came back as two overlapping "components", depending
        // on which face the map happened to yield first.
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
        const corners = [[1, 1], [3, 1], [3, 3], [1, 3]].map(([x, y]) => m.addVertex(new Vector3(x, y, 4)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(m, corners[i], corners[(i + 1) % 4]);
        expect(m.faces.size).toBe(7);
        const holed = [...m.faces.values()].filter((f) => f.innerLoops.length === 1);
        expect(holed.length).toBe(1);

        const every = new Set(m.faces.keys());
        for (const f of m.faces.values()) {
            const reached = [...m.getConnectedComponent(f.id)].filter((id) => m.faces.has(id));
            expect(new Set(reached)).toEqual(every);
        }
        const components = findDisjointFaceShells(m);
        expect(components.length).toBe(1);
        expect(components[0].size).toBe(7);
    });

    it('returns a single component for a single closed cube', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });

        const components = findDisjointFaceShells(m);
        expect(components.length).toBe(1);
        expect(components[0].size).toBe(6);
    });

    it('returns N components for N disjoint cubes in the same mesh', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(m, { min: new Vector3(5, 0, 0), max: new Vector3(6, 1, 1) });
        addCuboidShell(m, { min: new Vector3(0, 5, 0), max: new Vector3(1, 6, 1) });

        const components = findDisjointFaceShells(m);
        expect(components.length).toBe(3);
        for (const c of components) expect(c.size).toBe(6);
    });

    it('skips free vertices and edges (no face)', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        // Add some free vertices — Lines drawn over a solid leave these.
        m.addVertex(new Vector3(2, 0, 0));
        m.addVertex(new Vector3(3, 0, 0));

        const components = findDisjointFaceShells(m);
        // Free vertices aren't part of any face component.
        expect(components.length).toBe(1);
        expect(components[0].size).toBe(6);
    });

    it('returns [] for an empty mesh', () => {
        const m = new HalfEdgeMesh();
        expect(findDisjointFaceShells(m)).toEqual([]);
    });
});

describe('splitDisjointShells', () => {
    it('returns the input unchanged for a single-shell mesh (zero-allocation fast path)', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });

        const shells = splitDisjointShells(m);
        expect(shells.length).toBe(1);
        expect(shells[0]).toBe(m); // identity — no clone
    });

    it('returns N independent meshes for N-disjoint-shell input', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(m, { min: new Vector3(5, 0, 0), max: new Vector3(6, 1, 1) });

        const shells = splitDisjointShells(m);
        expect(shells.length).toBe(2);
        // Each shell has 6 faces (a closed cube).
        for (const shell of shells) {
            expect(shell.faces.size).toBe(6);
            // 8 vertices per cube.
            expect(shell.vertices.size).toBe(8);
        }
        // The output meshes are distinct from each other and from the input.
        expect(shells[0]).not.toBe(m);
        expect(shells[1]).not.toBe(m);
        expect(shells[0]).not.toBe(shells[1]);
    });

    it('preserves the source mesh (no mutation)', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(m, { min: new Vector3(5, 0, 0), max: new Vector3(6, 1, 1) });
        const beforeFaces = m.faces.size;
        const beforeVerts = m.vertices.size;

        splitDisjointShells(m);

        expect(m.faces.size).toBe(beforeFaces);
        expect(m.vertices.size).toBe(beforeVerts);
    });
});

describe('solidShellsKeepingIds', () => {
    it('two overlapping boxes and a wire: one valid mesh per box, every id the source mesh\'s own', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
        addCuboidShell(mesh, { min: new Vector3(1.5, 0.5, 0.2), max: new Vector3(3, 1.5, 0.8) });
        mesh.makeEdgeVertex(mesh.addVertex(new Vector3(5, 5, 0)), new Vector3(6, 5, 0));
        const split = findSolidShells(mesh);
        expect(split.solids).toHaveLength(2);
        expect(split.hasSketch).toBe(true);
        const shells = solidShellsKeepingIds(mesh, split.solids);
        expect(shells).toHaveLength(2);
        shells.forEach((shell, i) => {
            expect(new Set(shell.faces.keys())).toEqual(split.solids[i]);
            expect(shell.vertices.size).toBe(8);
            expect(shell.halfEdges.size).toBe(24);
            for (const id of shell.vertices.keys()) expect(mesh.vertices.get(id)!.position.equals(shell.vertices.get(id)!.position)).toBe(true);
            for (const id of shell.halfEdges.keys()) expect(mesh.halfEdges.has(id)).toBe(true);
            expect(validateMesh(shell)).toEqual([]);
        });
    });
});

describe('shellsHaveAnyOverlap', () => {
    it('returns false for an empty mesh', () => {
        const m = new HalfEdgeMesh();
        expect(shellsHaveAnyOverlap(m)).toBe(false);
    });

    it('returns false for a single-shell mesh', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(shellsHaveAnyOverlap(m)).toBe(false);
    });

    it('returns false for two AABB-disjoint shells', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(m, { min: new Vector3(5, 0, 0), max: new Vector3(6, 1, 1) });
        expect(shellsHaveAnyOverlap(m)).toBe(false);
    });

    it('returns true when one shell sits entirely inside another shell\'s AABB', () => {
        // A small cube whose AABB is entirely inside the big cube's AABB
        // overlaps even if the cubes don't actually intersect — AABB
        // overlap is the conservative test for "manifold-3d's union
        // could insert intersection edges between these."
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 10) });
        addCuboidShell(m, { min: new Vector3(2, 2, 2), max: new Vector3(4, 4, 4) });
        expect(shellsHaveAnyOverlap(m)).toBe(true);
    });

    it('returns true for two shells whose AABBs cross-intersect', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(5, 1, 1) });
        addCuboidShell(m, { min: new Vector3(2, -2, 0), max: new Vector3(3, 2, 1) });
        expect(shellsHaveAnyOverlap(m)).toBe(true);
    });

    it('treats touching AABBs (shared boundary) as overlapping', () => {
        // `aabbOverlap` is inclusive within tolerance, matching the
        // composer's "two shells coplanar with each other still get
        // unioned" intent.
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(m, { min: new Vector3(1, 0, 0), max: new Vector3(2, 1, 1) });
        expect(shellsHaveAnyOverlap(m)).toBe(true);
    });

    it('returns true if any pair overlaps among three shells', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });   // A
        addCuboidShell(m, { min: new Vector3(10, 0, 0), max: new Vector3(11, 1, 1) }); // B disjoint from A
        addCuboidShell(m, { min: new Vector3(0.5, 0.5, 0), max: new Vector3(2, 2, 1) }); // C overlaps A
        expect(shellsHaveAnyOverlap(m)).toBe(true);
    });
});

/**
 * A cylinder raised from a circle: one wall, two caps, TWO vertices, both
 * on the seam. `axis` need not be vertical.
 */
function addCylinder(m: HalfEdgeMesh, center: Vector3, radius: number, height: number, axis = new Vector3(0, 0, 1)): void {
    const { face: disk } = m.makeCircleEdge(center, radius, axis.clone().normalize());
    const baseOuterTwin = disk.outerLoop!.twin!;
    m.extrudeFace(disk, height, {});
    closeBottomFromNullFaceLoop(m, baseOuterTwin);
}

describe('shellsHaveAnyOverlap — curved shells are bounded by their edges, not their vertices', () => {
    it('two cylinders pushed into each other overlap (their four vertices are nowhere near each other)', () => {
        const m = new HalfEdgeMesh();
        addCylinder(m, new Vector3(0, 0, 0), 2, 3);
        addCylinder(m, new Vector3(3, 0, 0), 2, 2);
        expect(m.vertices.size).toBe(4);
        expect(findDisjointFaceShells(m).length).toBe(2);
        expect(shellsHaveAnyOverlap(m)).toBe(true);
    });

    it('the same on a tilted axis, off the origin, at building scale', () => {
        const axis = new Vector3(1, 2, 3);
        const side = new Vector3(2, -1, 0).normalize(); // perpendicular to the axis
        const origin = new Vector3(140, -75, 30);
        const m = new HalfEdgeMesh();
        addCylinder(m, origin, 12, 20, axis);
        addCylinder(m, origin.clone().addScaledVector(side, 18), 12, 15, axis);
        expect(findDisjointFaceShells(m).length).toBe(2);
        expect(shellsHaveAnyOverlap(m)).toBe(true);
    });

    it('two cylinders standing apart do not overlap', () => {
        const m = new HalfEdgeMesh();
        addCylinder(m, new Vector3(0, 0, 0), 2, 3);
        addCylinder(m, new Vector3(9, 0, 0), 2, 2);
        expect(shellsHaveAnyOverlap(m)).toBe(false);
    });

    it('a cylinder standing clear of a box does not overlap it; pushed in, it does', () => {
        const apart = new HalfEdgeMesh();
        addCuboidShell(apart, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
        addCylinder(apart, new Vector3(8, 2, 0), 2, 3);
        expect(shellsHaveAnyOverlap(apart)).toBe(false);

        // The cylinder's seam vertices sit at x = 7, outside the box; only
        // its body reaches in.
        const together = new HalfEdgeMesh();
        addCuboidShell(together, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
        addCylinder(together, new Vector3(5, 2, 0), 2, 3);
        expect(shellsHaveAnyOverlap(together)).toBe(true);
    });
});

describe('closedShellOf', () => {
    it('gives the shell findSolidShells gives, in its order, and null for an open one', () => {
        const m = new HalfEdgeMesh();
        for (let k = 0; k < 5; k++) addCuboidShell(m, { min: new Vector3(3 * k, 0, 0), max: new Vector3(3 * k + 2, 1, 2) });
        // A loose square drawn off the boxes: an open sheet of one face.
        const corners = [[0, 5], [1, 5], [1, 6], [0, 6]].map(([x, y]) => m.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(m, corners[i], corners[(i + 1) % 4]);
        // A box with a square drawn on its top: the top's face holds an inner face, still one closed shell.
        addCuboidShell(m, { min: new Vector3(0, 10, 0), max: new Vector3(4, 14, 4) });
        const onTop = [[1, 11], [3, 11], [3, 13], [1, 13]].map(([x, y]) => m.addVertex(new Vector3(x, y, 4)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(m, onTop[i], onTop[(i + 1) % 4]);
        const whole = findSolidShells(m).solids;
        expect(whole).toHaveLength(6);
        const inSolid = new Set(whole.flatMap((s) => [...s]));
        for (const s of whole) {
            for (const id of s) expect([...closedShellOf(m, m.faces.get(id)!)!]).toEqual([...s]);
        }
        const loose = [...m.faces.values()].filter((f) => !inSolid.has(f.id));
        expect(loose).toHaveLength(1);
        expect(closedShellOf(m, loose[0])).toBeNull();
    });
});
