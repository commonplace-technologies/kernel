/**
 * ADR-007 Phase 4b — a soup's flat faces built in one step
 * (`FlatRegionMerge.ts`, flag `useGroupedRebuild`) come out as the
 * triangle-at-a-time merge leaves them: the same faces, the same holes,
 * the same corners, a valid mesh.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import type { HalfEdgeMesh, Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL, meshGLToHalfEdge, type MeshGLSoupInput } from './MeshGLConverter';
import { groupedRebuildEnabled, setUseGroupedRebuild } from './useGroupedRebuild';
import { cylinderWall } from '../bsp/TessellationGateway.hostPatch.testutil';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;
beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
});
const was = groupedRebuildEnabled();
afterEach(() => setUseGroupedRebuild(was));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function soupOf(m: any): MeshGLSoupInput {
    const g = m.getMesh();
    const soup = { numProp: g.numProp, vertProperties: g.vertProperties, triVerts: g.triVerts };
    m.delete();
    return soup;
}

/** A wall `w × 0.3 × h` with `k × k` openings: through (`depth` ≥ 0.3) or recessed. */
function facade(k: number, depth: number, offset = new Vector3()): MeshGLSoupInput {
    const { Manifold } = wasm;
    const w = 2 * k + 1;
    const wall = Manifold.cube([w, 0.3, w]);
    const cutters = [];
    for (let i = 0; i < k; i++) {
        for (let j = 0; j < k; j++) {
            cutters.push(Manifold.cube([1, depth + 0.1, 1]).translate([1 + 2 * i, -0.1, 1 + 2 * j]));
        }
    }
    const cut = Manifold.difference([wall, ...cutters]);
    const placed = cut.translate([offset.x, offset.y, offset.z]);
    wall.delete();
    for (const c of cutters) c.delete();
    cut.delete();
    return soupOf(placed);
}

function loopVector(root: Face['outerLoop']): Vector3 {
    const a = new Vector3();
    let h = root!;
    do {
        a.add(new Vector3().crossVectors(h.prev!.vertex.position, h.vertex.position));
        h = h.next!;
    } while (h !== root);
    return a.multiplyScalar(0.5);
}

function faceArea(f: Face): number {
    const outer = loopVector(f.outerLoop);
    const n = outer.clone().normalize();
    let total = outer.length();
    for (const r of f.innerLoops) total -= Math.abs(loopVector(r).dot(n));
    return total;
}

/** Each face as (holes, corners, area), sorted: what two rebuilds must share. */
function signature(mesh: HalfEdgeMesh): string[] {
    const rows: string[] = [];
    for (const f of mesh.faces.values()) {
        rows.push(`${f.innerLoops.length}|${mesh.getFaceVertices(f).length}|${faceArea(f).toFixed(4)}`);
    }
    return rows.sort();
}

function bothWays(soup: MeshGLSoupInput): { off: HalfEdgeMesh; on: HalfEdgeMesh } {
    setUseGroupedRebuild(false);
    const off = meshGLToHalfEdge(soup, { mergeCoplanar: true });
    setUseGroupedRebuild(true);
    const on = meshGLToHalfEdge(soup, { mergeCoplanar: true });
    return { off, on };
}

describe('a soup rebuilt with flat faces built in one step (ADR-007 4b)', () => {
    it('a wall with one opening through it: one face with a hole each side', () => {
        const { off, on } = bothWays(facade(1, 0.3));
        expect(validateMesh(on)).toEqual([]);
        expect(signature(on)).toEqual(signature(off));
        const holed = [...on.faces.values()].filter((f) => f.innerLoops.length === 1);
        expect(holed.length).toBe(2);
    });

    it('a facade of 6 × 6 recesses: the same faces as the merge', () => {
        const { off, on } = bothWays(facade(6, 0.15));
        expect(validateMesh(on)).toEqual([]);
        expect(signature(on)).toEqual(signature(off));
        const front = [...on.faces.values()].filter((f) => f.innerLoops.length === 36);
        expect(front.length).toBe(1);
    });

    it('far off the origin, where a float soup carries rounding', () => {
        const { off, on } = bothWays(facade(4, 0.3, new Vector3(31_000, -12_500, 400)));
        expect(validateMesh(on)).toEqual([]);
        expect(signature(on)).toEqual(signature(off));
    });

    it('a cylinder wall: its facets are left to the merge', () => {
        const { mesh } = cylinderWall('cyl', 2, 3);
        const { off, on } = bothWays(halfEdgeToMeshGL(mesh, 1));
        expect(validateMesh(on)).toEqual([]);
        expect(signature(on)).toEqual(signature(off));
    });

    it('records each absorbed triangle against the face it joined', () => {
        setUseGroupedRebuild(true);
        const soup = facade(2, 0.3);
        const triFace = new Uint32Array(soup.triVerts.length / 3).map((_, t) => t);
        const map = new Map<string, Set<number>>();
        const mesh = meshGLToHalfEdge({ ...soup, faceID: triFace }, { mergeCoplanar: true, composedFaceToInputFaceIds: map });
        let covered = 0;
        for (const [faceId, tris] of map) {
            expect(mesh.faces.has(faceId)).toBe(true);
            covered += tris.size;
        }
        expect(covered).toBe(triFace.length);
    });
});
