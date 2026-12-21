/**
 * ADR-004 Phase 3 — global grain rationalization.
 *
 * The energy on curved quad soups (a torus grid and a saddle are
 * balanced and solved by one min cut; a quad sphere is frustrated at its
 * eight corners) against brute force, then the mesh operation itself:
 * a scrambled grid comes back aligned with its pinned face, pins hold,
 * a second run flips nothing, a box (frustrated) reaches its optimum,
 * and the mesh stays valid.
 */
import { describe, it, expect } from 'vitest';
import { Box3, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { isRuledSurface } from './FaceSurface';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import {
    grainEnergyFromFrames,
    grainFramesFromMesh,
    grainFramesFromQuads,
    grainTractability,
    rationalizeGrain,
} from './RationalizeGrain';
import { evaluateBinaryEnergy, solveBinaryLabeling, type BinaryEnergy } from '../math/BinaryLabeling';
import { TOLERANCES } from '../math/KernelTolerances';
import { MeshHistory } from '../commands/MeshHistory';
import { StateChangeCommand } from '../commands/MeshCommands';
import { quadSphere, saddleGrid, torusGrid, type QuadSoup } from './GrainQuadMeshes.testutil';

const DEG = Math.PI / 180;

function bruteForce(energy: BinaryEnergy): number {
    const free: number[] = [];
    const labels = new Uint8Array(energy.nodeCount);
    for (let p = 0; p < energy.nodeCount; p++) {
        const f = energy.fixed ? energy.fixed[p] : -1;
        if (f >= 0) labels[p] = f; else free.push(p);
    }
    let best = evaluateBinaryEnergy(energy, labels);
    for (let s = 1; s < 1 << free.length; s++) {
        labels[free[31 - Math.clz32(s & -s)]] ^= 1;
        best = Math.min(best, evaluateBinaryEnergy(energy, labels));
    }
    return best;
}

function soupEnergy(soup: QuadSoup): BinaryEnergy {
    const pinned = new Uint8Array(soup.quads.length / 4);
    pinned[0] = 1;
    return grainEnergyFromFrames(grainFramesFromQuads(soup.positions, soup.quads, soup.railPair, pinned));
}

describe('grain energy — tractability and optimality on curved quad meshes', () => {
    it('a torus grid and a saddle are balanced: one min cut, exact', () => {
        for (const soup of [torusGrid(4, 4), saddleGrid(4, 5)]) {
            const energy = soupEnergy(soup);
            const n = soup.quads.length / 4;
            const report = grainTractability(grainFramesFromQuads(soup.positions, soup.quads, soup.railPair));
            expect(report.balanced).toBe(true);
            const result = solveBinaryLabeling(energy);
            expect(result.method).toBe('min-cut');
            expect(result.energy).toBeCloseTo(bruteForce(energy), 9);
            expect(evaluateBinaryEnergy(energy, new Uint8Array(n))).toBeGreaterThan(result.energy);
        }
    });

    it('a quad sphere is frustrated at its corners, and still reaches the brute-force optimum', () => {
        for (const soup of [quadSphere(1), quadSphere(2)]) {
            const energy = soupEnergy(soup);
            expect(grainTractability(grainFramesFromQuads(soup.positions, soup.quads, soup.railPair)).balanced).toBe(false);
            const result = solveBinaryLabeling(energy);
            expect(result.method).not.toBe('min-cut');
            // The same misalignment; the block moves may keep a few more
            // flips than the fewest that reach it (the tie-break penalty).
            const n = soup.quads.length / 4;
            const best = bruteForce(energy);
            expect(result.energy - best).toBeGreaterThanOrEqual(-1e-12);
            expect(result.energy - best).toBeLessThanOrEqual(n * TOLERANCES.grainFlipPenalty);
            expect(result.lowerBound).toBeLessThanOrEqual(result.energy + 1e-9);
        }
    }, 60_000);

    it('a 10k-quad torus comes back with its grain continuous everywhere', () => {
        const soup = torusGrid(125, 80);
        const energy = soupEnergy(soup);
        const result = solveBinaryLabeling(energy);
        expect(result.method).toBe('min-cut');
        expect(result.optimal).toBe(true);
        // 20 000 shared edges, under a degree of misalignment in all.
        expect(result.energy).toBeLessThan(1 * DEG);
    });
});

// ─── The mesh operation ──────────────────────────────────────────────

function makeGrid(n: number): { mesh: HalfEdgeMesh; faces: Face[] } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(n, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(n, n, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, n, 0));
    mesh.makeFaceEdge(v4, v1);
    const span = (f: Face, axis: 'x' | 'y'): [number, number] => {
        const cs = mesh.getFaceVertices(f).map(v => v.position[axis]);
        return [Math.min(...cs), Math.max(...cs)];
    };
    for (let x = 1; x < n; x++) {
        mesh.makeFaceEdge(resolveDrawVertex(mesh, new Vector3(x, 0, 0)), resolveDrawVertex(mesh, new Vector3(x, n, 0)));
    }
    for (let y = 1; y < n; y++) {
        for (const col of [...mesh.faces.values()].filter(f => span(f, 'y')[1] === n && span(f, 'y')[0] < y)) {
            const [xLo, xHi] = span(col, 'x');
            mesh.makeFaceEdge(resolveDrawVertex(mesh, new Vector3(xLo, y, 0)), resolveDrawVertex(mesh, new Vector3(xHi, y, 0)));
        }
    }
    const faces = [...mesh.faces.values()];
    expect(faces.length).toBe(n * n);
    return { mesh, faces };
}

/**
 * The face's loop from its bottom edge (the one along x at the lowest y), so
 * index 0 / 2 name the rails along x and 1 / 3 those along y whatever
 * half-edge the face's loop happens to start on.
 */
function loopFromBottom(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const loop = mesh.getFaceHalfEdges(face);
    const minY = Math.min(...loop.map(he => he.vertex.position.y));
    const at = loop.findIndex(he => Math.abs(he.vertex.position.y - minY) < 1e-9
        && Math.abs(he.twin!.vertex.position.y - minY) < 1e-9);
    return [...loop.slice(at), ...loop.slice(0, at)];
}

function setRails(mesh: HalfEdgeMesh, face: Face, idxA: number): void {
    const edges = loopFromBottom(mesh, face);
    face.surface = { kind: 'ruled', railA: edges[idxA], railB: edges[(idxA + 2) % 4] };
}

/** Unit ruling (rail midpoint to rail midpoint). */
function rulingOf(face: Face): Vector3 {
    if (!isRuledSurface(face.surface)) throw new Error('not ruled');
    const mid = (he: typeof face.surface.railA): Vector3 =>
        new Vector3().addVectors(he.twin!.vertex.position, he.vertex.position).multiplyScalar(0.5);
    return new Vector3().subVectors(mid(face.surface.railB), mid(face.surface.railA)).normalize();
}

describe('rationalizeGrain — the mesh operation', () => {
    it('a scrambled 4×4 grid follows its pinned face, and a second run flips nothing', () => {
        const { mesh, faces } = makeGrid(4);
        faces.forEach((f, i) => setRails(mesh, f, (i * 7 + 3) % 4));
        const pin = faces[5];
        const pinRuling = rulingOf(pin);

        const result = rationalizeGrain(mesh, { pinnedFaceIds: new Set([pin.id]) });
        expect(result.faceIds.length).toBe(16);
        expect(result.sharedEdgeCount).toBe(24);
        expect(result.optimal).toBe(true);
        expect(result.flippedFaceIds.has(pin.id)).toBe(false);
        expect(result.misalignmentAfter).toBeLessThan(1e-9);
        expect(result.misalignmentBefore).toBeGreaterThan(result.misalignmentAfter);
        for (const f of faces) expect(Math.abs(rulingOf(f).dot(pinRuling))).toBeCloseTo(1, 9);
        expect(validateMesh(mesh)).toEqual([]);

        const again = rationalizeGrain(mesh, { pinnedFaceIds: new Set([pin.id]) });
        expect(again.flippedFaceIds.size).toBe(0);
    });

    it('with nothing pinned, the faces as they are break the tie', () => {
        const { mesh, faces } = makeGrid(3);
        // Six of nine faces run along x; the labeling keeps that and flips three.
        faces.forEach((f, i) => setRails(mesh, f, i < 6 ? 0 : 1));
        const along = rulingOf(faces[0]);
        const result = rationalizeGrain(mesh);
        expect(result.flippedFaceIds.size).toBe(3);
        for (const f of faces) expect(Math.abs(rulingOf(f).dot(along))).toBeCloseTo(1, 9);
    });

    it('a pin holds against the majority', () => {
        const { mesh, faces } = makeGrid(3);
        faces.forEach(f => setRails(mesh, f, 0));
        setRails(mesh, faces[4], 1);
        const pinRuling = rulingOf(faces[4]);
        const result = rationalizeGrain(mesh, { pinnedFaceIds: new Set([faces[4].id]) });
        expect(result.pinnedFaceIds.has(faces[4].id)).toBe(true);
        expect(result.flippedFaceIds.size).toBe(8);
        for (const f of faces) expect(Math.abs(rulingOf(f).dot(pinRuling))).toBeCloseTo(1, 9);
    });

    it('a box (three faces at every corner: frustrated) reaches its brute-force optimum', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, new Box3(new Vector3(0, 0, 0), new Vector3(2, 3, 5)));
        faces.forEach((f, i) => setRails(mesh, f, i % 2));
        const { frames } = grainFramesFromMesh(mesh);
        expect(frames.faceCount).toBe(6);
        expect(frames.pairI.length).toBe(12);
        expect(grainTractability(frames).balanced).toBe(false);
        const best = bruteForce(grainEnergyFromFrames(frames));
        const result = rationalizeGrain(mesh);
        expect(result.optimal).toBe(true);
        expect(result.misalignmentAfter).toBeCloseTo(best - result.flippedFaceIds.size * 1e-6, 6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('is one undo step through a StateChangeCommand, as the Modify action pushes it', () => {
        const { mesh, faces } = makeGrid(3);
        faces.forEach((f, i) => setRails(mesh, f, i % 3 === 0 ? 1 : 0));
        const railsOf = (): string[] => [...mesh.faces.values()].map(f => {
            if (!isRuledSurface(f.surface)) throw new Error('not ruled');
            return `${f.id}:${f.surface.railA.id}`;
        }).sort();
        const before = railsOf();
        const beforeState = mesh.toJSON();
        const result = rationalizeGrain(mesh);
        expect(result.flippedFaceIds.size).toBe(3);
        const after = railsOf();
        const commands = new MeshHistory();
        commands.execute(new StateChangeCommand(mesh, beforeState, mesh.toJSON(), 'Rationalize Grain'));
        expect(railsOf()).toEqual(after);
        commands.undo();
        expect(railsOf()).toEqual(before);
        commands.redo();
        expect(railsOf()).toEqual(after);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('faces that are not ruled quads are left out', () => {
        const { mesh, faces } = makeGrid(2);
        faces.forEach(f => setRails(mesh, f, 1));
        faces[0].surface = { kind: 'planar' } as Face['surface'];
        const result = rationalizeGrain(mesh);
        expect(result.faceIds).not.toContain(faces[0].id);
        expect(result.faceIds.length).toBe(3);
    });
});
