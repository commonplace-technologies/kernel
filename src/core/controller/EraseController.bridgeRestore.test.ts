/**
 * R3 accepted-set finding fixes (ADR-080; corpus seeds 63971458 +
 * 63971592, two earlier arrangement-route divergence candidates).
 *
 * Root causes (both LEGACY-eraser bugs reached through arrangement declines,
 * not sync bugs):
 *
 *  1. `isEffectivelyPlanar` fit its reference plane from `verts[0..2]`
 *     blindly; a flat quad whose first three corners are collinear (two
 *     boundary edges from a split slit chain on one supporting line)
 *     read as "curved", so the eraser's coplanar-merge gate fell through
 *     to FACE-KILL and silently deleted both top faces (seed 63971592,
 *     validator-clean silent sheet-hole). Fixed with the ADR-083
 *     pattern: `selectNonDegenerateTriple`.
 *
 *  2. The eraser's same-face branch ran the simple wire splice on
 *     BRIDGES — edges whose two halves sit on the same threaded loop
 *     with a whole cycle between them (the residue of a hole-consuming
 *     bridge draw, H −1). The splice detaches the two cycles but
 *     registers neither, stranding `face.outerLoop` on a cycle that
 *     never closes through it (seed 63971458's runaway loop, 37
 *     validator errors, silent until the next armed op). Fixed by
 *     classifying: spur / labeled slit → wire splice (unchanged);
 *     clean bridge → KEMR ring-restore (the true inverse, H +1) with
 *     containment-corrected orientation; exotic bridge (pinched cycle,
 *     asymmetric labels) → the honest destructive face-kill, never a
 *     silent corruption.
 */
import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { eraseEdges, legacyEraseEdges } from './EraseController';
import { MEKR } from '../half-edge/EulerOperators';
import { effectiveH } from '../half-edge/FaceRegion.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

// Deterministic ids so replays are exact (the corpus's repro contract).
const uuidState = vi.hoisted(() => ({ n: 0 }));
// Mesh ids drew on this stream as `uuidv4()` until `randomUuid`; keep them on it so the ids interleave as before.
vi.mock('../half-edge/EntityId', async (importOriginal) => {
    const v4 = () => `fix-id-${(uuidState.n++).toString(36).padStart(10, '0')}`;
    return { ...await importOriginal<typeof import('../half-edge/EntityId')>(), randomUuid: () => v4() };
});

type P3 = [number, number, number];
const TOL = 1e-6;

function weld(mesh: HalfEdgeMesh, p: P3): Vertex {
    const v = new Vector3(p[0], p[1], p[2]);
    return mesh.findVertexAt(v, TOL) ?? mesh.addVertex(v);
}

function edgesOnSegment3D(mesh: HalfEdgeMesh, a: P3, b: P3): Set<string> {
    const A = new Vector3(...a);
    const B = new Vector3(...b);
    const AB = new Vector3().subVectors(B, A);
    const len2 = AB.lengthSq();
    const onSeg = (p: Vector3): boolean => {
        const AP = new Vector3().subVectors(p, A);
        const t = AP.dot(AB) / len2;
        if (t < -TOL || t > 1 + TOL) return false;
        const closest = new Vector3().copy(A).addScaledVector(AB, Math.max(0, Math.min(1, t)));
        return closest.distanceTo(p) < TOL;
    };
    const ids = new Set<string>();
    for (const he of mesh.halfEdges.values()) {
        if (!he.twin || he.id > he.twin.id) continue;
        if (onSeg(he.twin.vertex.position) && onSeg(he.vertex.position)) ids.add(he.id);
    }
    return ids;
}

/**
 * `H` by the 2026-10-04 ruling (ADR-109 D5): an inner loop a wire
 * joins to the outline is not counted.
 */
function holeCount(mesh: HalfEdgeMesh): number {
    return effectiveH(mesh);
}

function innerLoopCount(mesh: HalfEdgeMesh): number {
    let n = 0;
    for (const f of mesh.faces.values()) n += f.innerLoops.length;
    return n;
}

function chi(mesh: HalfEdgeMesh): number {
    return mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size - holeCount(mesh);
}

// ---------------------------------------------------------------------------
// Fix 1 — isEffectivelyPlanar with a collinear leading corner triple
// ---------------------------------------------------------------------------

describe('isEffectivelyPlanar — collinear leading triple (seed 63971592 root cause)', () => {
    it('a flat quad whose first three corners are collinear is still effectively planar', () => {
        // The seed's exact face shape: (2,3)(1,2)(0,1) collinear on
        // y = x + 1, fourth corner (3,1) off the line — all on z = 2.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(2, 3, 2));
        const { vertex: v2, edge: e1 } = mesh.makeEdgeVertex(v1, new Vector3(1, 2, 2));
        const { vertex: v3, edge: e2 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 2));
        const { vertex: v4, edge: e3 } = mesh.makeEdgeVertex(v3, new Vector3(3, 1, 2));
        const e4 = mesh.makeFaceEdge(v4, v1);
        const face = e4.face ?? e4.twin!.face!;
        expect(face).toBeTruthy();

        // Give it the ADR-003 quad-ruled descriptor (all quads are ruled;
        // planar is the degenerate case) — the shape the seed's face
        // carried when the eraser misread it.
        face.surface = makeQuadRuledSurface([e1, e2, e3, e4]);
        if (face.surface.kind === 'ruled') {
            expect(isEffectivelyPlanar(mesh, face)).toBe(true);
        } else {
            // makeQuadRuledSurface may legitimately return planar for
            // this boundary — then there is nothing to misread and the
            // regression is vacuous; guard so a future change re-runs it.
            expect(face.surface.kind).toBe('planar');
        }
    });

    it('a genuinely folded quad still reads as curved', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2, edge: e1 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3, edge: e2 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
        const { vertex: v4, edge: e3 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 1)); // out of plane
        const e4 = mesh.makeFaceEdge(v4, v1);
        const face = e4.face ?? e4.twin!.face!;
        face.surface = makeQuadRuledSurface([e1, e2, e3, e4]);
        if (face.surface.kind === 'ruled') {
            expect(isEffectivelyPlanar(mesh, face)).toBe(false);
        }
    });
});

// ---------------------------------------------------------------------------
// Fix 2 — bridge erase restores the ring (KEMR), never corrupts
// ---------------------------------------------------------------------------

describe('bridge erase — ring restore (seed 63971458 root-cause family)', () => {
    /** Legacy-authored tunnel-less holed top: cuboid + rect on top. */
    function buildHoledTop() {
        uuidState.n = 0;
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 1, 0), max: new Vector3(5, 5, 1) });
        const r: P3[] = [
            [1, 2, 1],
            [3, 2, 1],
            [3, 3, 1],
            [1, 3, 1],
        ];
        for (let k = 0; k < 4; k++) {
            sketchDrawSegment(mesh, weld(mesh, r[k]), weld(mesh, r[(k + 1) % 4]));
        }
        expect(holeCount(mesh)).toBe(1);
        expect(chi(mesh)).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
        return mesh;
    }

    it('MEKR-authored bridge (H 1→0) then erase → the ring is RESTORED (H 0→1), exact round-trip', () => {
        // The clean two-traversal bridge threading is MEKR's documented
        // splice — the exact state whose inverse the eraser's KEMR route
        // implements. (The legacy DRAW cannot author it: a rim-bridge
        // chord corrupts instead — that is the rim-bridge bug itself — and the
        // arrangement sync threads its pinches as spur/labeled pairs, so
        // the canonical operator is the honest producer.)
        const mesh = buildHoledTop();
        const holed = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
        expect(holed).toBeTruthy();
        const stateBefore = {
            V: mesh.vertices.size,
            E: mesh.halfEdges.size / 2,
            F: mesh.faces.size,
            H: holeCount(mesh),
        };

        const outerV = weld(mesh, [5, 1, 1]); // top outer corner
        const innerV = weld(mesh, [3, 2, 1]); // hole-rim corner
        const { edge: bridge } = MEKR(mesh, outerV.id, innerV.id, holed.id, true);
        // ADR-109: the bridge is a detached wire and the ring stays an inner
        // loop; H skips a ring a wire joins to the outline.
        expect(holeCount(mesh)).toBe(0);
        expect(innerLoopCount(mesh)).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);

        // Erase the bridge — pre-fix this ran the simple wire splice and
        // left the ring orphaned (seed 63971458's runaway-loop family).
        const result = legacyEraseEdges(mesh, new Set([bridge.id]));

        expect(result.edgesErased).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        // Exact round-trip: MEKR then erase = identity on the counts.
        expect(holeCount(mesh)).toBe(stateBefore.H);
        expect(mesh.vertices.size).toBe(stateBefore.V);
        expect(mesh.halfEdges.size / 2).toBe(stateBefore.E);
        expect(mesh.faces.size).toBe(stateBefore.F);
        expect(chi(mesh)).toBe(2);
        // And the restored ring is REGISTERED (not an orphaned cycle):
        // the holed face carries exactly one inner loop again.
        const restored = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1);
        expect(restored).toBeTruthy();
    });

    it('a plain slit spur erase still takes the wire splice (unchanged behavior)', () => {
        const mesh = buildHoledTop();
        // A free interior wire on the top (both endpoints interior).
        sketchDrawSegment(mesh, weld(mesh, [4, 4, 1]), weld(mesh, [4.5, 4.5, 1]));
        const before = validateMesh(mesh).length;

        const ids = edgesOnSegment3D(mesh, [4, 4, 1], [4.5, 4.5, 1]);
        expect(ids.size).toBeGreaterThan(0);
        legacyEraseEdges(mesh, ids);

        expect(validateMesh(mesh).length).toBe(before);
        expect(holeCount(mesh)).toBe(1); // untouched
        expect(chi(mesh)).toBe(2);
    });
});

// ---------------------------------------------------------------------------
// The two corpus seeds, replayed deterministically end-to-end (synced)
// ---------------------------------------------------------------------------

describe('R3 seed replays — arrangement-route pipelines finish validator-clean', () => {
    function replaySynced(
        cuboid: { min: [number, number]; dims: [number, number, number] },
        run: (mesh: HalfEdgeMesh, h: number) => void,
    ): HalfEdgeMesh {
        uuidState.n = 0;
        const mesh = new HalfEdgeMesh();
        const [x0, y0] = cuboid.min;
        const [w, d, h] = cuboid.dims;
        addCuboidShell(mesh, {
            min: new Vector3(x0, y0, 0),
            max: new Vector3(x0 + w, y0 + d, h),
        });
        run(mesh, h);
        return mesh;
    }

    it('seed 63971458: the erase no longer corrupts; the follow-up draw completes clean', () => {
        const mesh = replaySynced({ min: [0, 1], dims: [5, 4, 1] }, (m, h) => {
            const rect: P3[] = [[1, 2, h], [3, 2, h], [3, 3, h], [1, 3, h]];
            for (let k = 0; k < 4; k++) {
                sketchDrawSegment(m, weld(m, rect[k]), weld(m, rect[(k + 1) % 4]));
            }
            sketchDrawSegment(m, weld(m, [3, 2, h]), weld(m, [5, 1, h]));
            sketchDrawSegment(m, weld(m, [3, 4, h]), weld(m, [1, 4, h]));
            sketchDrawSegment(m, weld(m, [2, 4, h]), weld(m, [5, 1, h]));
            eraseEdges(m, edgesOnSegment3D(m, [3, 2, h], [5, 1, h]));
            // Pre-fix: the state was already silently corrupt here and
            // THIS draw threw the postcondition failure.
            sketchDrawSegment(m, weld(m, [4, 1, 0]), weld(m, [5, 1, h]));
        });
        // Clean since `resolveSplitArrivalsBySector` (2026-10-02). Between rule 17 landing and that fix this
        // replay carried exactly one error, a discontinuous link left by
        // the third free-form draw ([2,4,h] → [5,1,h]) BEFORE the erase:
        // its second sub-segment split the top at two wire-bearing
        // vertices and `splitFace` spliced after the wrong arrival.
        // (Validator rule 36 once read the end state as the top laid on the
        // rectangle [1, 3] × [2, 3]: the cluster draw anchored the top's
        // outline on the bridged island; retired 2026-11-17.)
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('seed 63971592: the top face survives the slit-chain erase', () => {
        const mesh = replaySynced({ min: [0, 1], dims: [3, 5, 2] }, (m, h) => {
            sketchDrawSegment(m, weld(m, [0, 1, h]), weld(m, [2, 3, h]));
            sketchDrawSegment(m, weld(m, [2, 3, h]), weld(m, [3, 1, h]));
            sketchDrawSegment(m, weld(m, [2, 5, h]), weld(m, [1, 2, h]));
            eraseEdges(m, edgesOnSegment3D(m, [0, 1, h], [2, 3, h]));
            // Pre-fix: BOTH top faces were face-killed by the erase
            // (F 7→5, validator-clean silent sheet-hole). Now the
            // coplanar merge fires and the top survives:
            const topFaces = [...m.faces.values()].filter((f) =>
                m.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - h) < 1e-9),
            );
            expect(topFaces.length).toBeGreaterThan(0);
            sketchDrawSegment(m, weld(m, [2, 3, h]), weld(m, [1, 5, h]));
            const rect: P3[] = [[1, 3, h], [2, 3, h], [2, 4, h], [1, 4, h]];
            for (let k = 0; k < 4; k++) {
                sketchDrawSegment(m, weld(m, rect[k]), weld(m, rect[(k + 1) % 4]));
            }
            sketchDrawSegment(m, weld(m, [3, 1, h]), weld(m, [2, 1, h - 1]));
        });
        expect(validateMesh(mesh)).toEqual([]);
        // The top is still surfaced (never the F=5 bare-walls state).
        const h = 2;
        const topFaces = [...mesh.faces.values()].filter((f) =>
            mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - h) < 1e-9),
        );
        expect(topFaces.length).toBeGreaterThan(0);
    });
});
