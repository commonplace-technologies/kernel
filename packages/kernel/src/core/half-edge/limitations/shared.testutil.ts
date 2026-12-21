/**
 * Helpers and fixtures shared by more than one regression in this folder.
 * Each regression lives in its own file (one per limitation) so two PRs that
 * add or retire different limitations never edit the same lines.
 */
import { Matrix4, Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from '../MeshValidator';
import { arcFromThreePoints } from '../../math/ArcMath';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { tessellateMeshForBsp } from '../../bsp/TessellationGateway';
import { meshDifference } from '../../bsp/MeshBoolean';
import { recombine } from '../../bsp/Recombine';
import { buildBspTree } from '../../bsp/BspTree';
import { surfaceAt, cuboidAround, type Wall } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import '../CurvedSurfaceBuilders';
import { addCuboidShell } from '../CuboidBuilder';
import { subRegionOffset } from '../SubRegionExtrude';
import { eraseEdges } from '../../controller/EraseController';

// ─────────────────────────────────────────────────────────────────────
// Two further defects in the circle-across-a-quad-
// edge gesture, found while fixing the stale ruled descriptor. Same fixture: rectangle
// [-2,1]×[-1,1] via `sketchDrawSegment`, circle r = 0.5 as three arcs
// through `makeArcEdgeWithCrossings`, vertices at phase + (−90°, 30°, 150°).

/**
 * Rectangle + a three-arc circle; returns the mesh.
 * @internal
 */
export function circleAcrossQuadEdge(cx: number, cy: number, phaseDeg: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const rect = [[-2, -1], [1, -1], [1, 1], [-2, 1]]
        .map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, rect[i], rect[(i + 1) % 4]);
    const at = (deg: number) => {
        const t = ((deg + phaseDeg) * Math.PI) / 180;
        return new Vector3(cx + 0.5 * Math.cos(t), cy + 0.5 * Math.sin(t), 0);
    };
    const starts = [-90, 30, 150];
    const vs = starts.map((d) => mesh.addVertex(at(d)));
    for (let k = 0; k < 3; k++) {
        const arc = arcFromThreePoints(at(starts[k]), at(starts[k] + 60), at(starts[k] + 120));
        if (!arc) throw new Error('degenerate arc fixture');
        mesh.makeArcEdgeWithCrossings(vs[k], vs[(k + 1) % 3], arc, true);
    }
    return mesh;
}

// ---------------------------------------------------------------------------
// Hand-drawn solids: the two residuals that are NOT the
// fan sort. An earlier change made every free 3D wire corner's rotation a function of
// geometry and of the faces already built (`WireCornerOrientation.test.ts`);
// these two mechanisms still make a hand-drawn shell's face census depend on
// draw order, and they reproduce identically in every frame.
// ---------------------------------------------------------------------------

/**
 * Draw `order` over `pts` (mapped through `frame`) with the line tool op; return the face census.
 * @internal
 */
export function drawSolidCensus(
    pts: readonly (readonly [number, number, number])[],
    order: readonly (readonly [number, number])[],
    frame: Matrix4,
): { mesh: HalfEdgeMesh; census: string[] } {
    const mesh = new HalfEdgeMesh();
    const vs = pts.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2]).applyMatrix4(frame)));
    const index = new Map(vs.map((v, i) => [v.id, i]));
    for (const [a, b] of order) sketchDrawSegment(mesh, vs[a], vs[b]);
    const census = [...mesh.faces.values()]
        .map((f) => mesh.getFaceVertices(f, 'outer').map((v) => index.get(v.id)!).sort((x, y) => x - y).join(''))
        .sort();
    return { mesh, census };
}

/** @internal */
export const ROTATED_OFF_ORIGIN = new Matrix4()
    .makeRotationAxis(new Vector3(0.3, -0.5, 0.81).normalize(), 1.1)
    .setPosition(7.3, -4.1, 2.9);

// ─── A Boolean on a decal-bearing wall: what the placement sweep left ──
//
// Found 2026-10-01 by sweeping the decal and the cutter round the wall
// (`packages/kernel/src/core/bsp/DecalPlacementSweep.test.ts`). About one placement in
// five failed. Earlier assembly fixes left 5 in 1280; three more
// fixes closed those on 2026-10-02, two of them pinned below at the
// placements that showed them (the third, the collinear pass leaving a
// face of two edges, is pinned by the sweep's digon band).

/**
 * A decal of radius 0.8 at `(u, ½)` and a cuboid of half-size `half` centered `off` outside it.
 * @internal
 */
export function decalPlacement(w: Wall, u: number, off: number, half: number, axis: Vector3, center: Vector3) {
    imprintDevelopedCircle(w.mesh, w.host, [u, 0.5], 0.8);
    const on = surfaceAt(w.host, u, 0.5);
    // Outward: radial from the wall's axis.
    const out = on.clone().sub(center);
    out.addScaledVector(axis, -out.dot(axis)).normalize();
    return { wall: w.mesh, cutter: cuboidAround(on.clone().addScaledVector(out, off), half) };
}

/** @internal */
export function differencesToCleanSolid({ wall, cutter }: { wall: HalfEdgeMesh; cutter: HalfEdgeMesh }): boolean {
    const r = meshDifference(wall, cutter);
    if (!r.ok) return false;
    const { C, G } = computeEulerPoincareCounts(r.mesh);
    return C === 1 && G === 0 && validateMesh(r.mesh, '+1', { expectClosed: true }).length === 0;
}

/** @internal */
export function recombinedDifference({ wall, cutter }: { wall: HalfEdgeMesh; cutter: HalfEdgeMesh }) {
    const A = tessellateMeshForBsp(wall, 'A');
    const B = tessellateMeshForBsp(cutter, 'B');
    return recombine(A, B, buildBspTree(A)!, buildBspTree(B)!, 'difference');
}

// ─────────────────────────────────────────────────────────────────────
// ADR-080 R3 3D corpus (`ArrangementFuzz3D.test.ts`) scripts, replayed
// step by step on the routes the corpus's synced side takes: a box, then
// lines drawn on its top (`sketchDrawSegment`), rectangles of four lines,
// a rectangle punched through as a tunnel (`subRegionOffset`), a pane
// deleted, and a line erased (`eraseEdges`). Points weld to a vertex
// within 1e-6, as the corpus's do.

type P3 = [number, number, number];
/**
 * One step of a 3D corpus script (`ArrangementFuzz3D.test.ts`'s `Step`).
 * @internal
 */
export type Fuzz3DStep =
    | { op: 'draw'; a: P3; b: P3 }
    | { op: 'rect'; r: [number, number, number, number] }
    | { op: 'erase'; draw: number }
    | { op: 'punch'; rect: number }
    | { op: 'delpane'; rect: number };

const FUZZ3D_WELD = 1e-6;

/**
 * The edges (one half-edge each) lying on the segment a → b.
 * @internal
 */
function fuzz3DEdgesOn(mesh: HalfEdgeMesh, a: P3, b: P3): Set<string> {
    const A = new Vector3(...a);
    const ab = new Vector3(...b).sub(A);
    const on = (p: Vector3) => {
        const t = p.clone().sub(A).dot(ab) / ab.lengthSq();
        return t > -1e-9 && t < 1 + 1e-9 && p.distanceTo(A.clone().addScaledVector(ab, t)) <= FUZZ3D_WELD;
    };
    const ids = new Set<string>();
    for (const h of mesh.halfEdges.values()) {
        if (h.twin && !ids.has(h.twin.id) && on(h.vertex.position) && on(h.twin.vertex.position)) ids.add(h.id);
    }
    return ids;
}

function fuzz3DRectMatches(vs: readonly { position: Vector3 }[], r: readonly number[], top: number): boolean {
    if (vs.length !== 4) return false;
    const cs = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
    return cs.every(([x, y]) => vs.some((v) => v.position.distanceTo(new Vector3(x, y, top)) < FUZZ3D_WELD));
}

/**
 * Replay `steps` on the box `min` × `dims` (its top at z = dims[2]).
 * `beforeStep(i)` runs before step i (arm a validator for the last one).
 * @internal
 */
export function replayFuzz3D(
    min: [number, number],
    dims: [number, number, number],
    steps: readonly Fuzz3DStep[],
    beforeStep: (i: number) => void = () => undefined,
): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const h = dims[2];
    addCuboidShell(m, { min: new Vector3(min[0], min[1], 0), max: new Vector3(min[0] + dims[0], min[1] + dims[1], h) });
    const at = (p: P3) => m.findVertexAt(new Vector3(...p), FUZZ3D_WELD) ?? m.addVertex(new Vector3(...p));
    const draw = (a: P3, b: P3) => {
        const va = at(a);
        const vb = at(b);
        if (va !== vb) sketchDrawSegment(m, va, vb);
    };
    steps.forEach((step, i) => {
        beforeStep(i);
        if (step.op === 'draw') draw(step.a, step.b);
        else if (step.op === 'rect') {
            const [x0, y0, x1, y1] = step.r;
            const cs: P3[] = [[x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h]];
            for (let k = 0; k < 4; k++) draw(cs[k], cs[(k + 1) % 4]);
        } else if (step.op === 'erase') {
            const src = steps[step.draw];
            if (src.op === 'draw') {
                const ids = fuzz3DEdgesOn(m, src.a, src.b);
                if (ids.size > 0) eraseEdges(m, ids);
            }
        } else {
            const src = steps[step.rect];
            if (src.op !== 'rect') return;
            const pane = [...m.faces.values()].find(
                (f) => f.innerLoops.length === 0 && fuzz3DRectMatches(m.getFaceVertices(f, 'outer'), src.r, h),
            );
            if (step.op === 'delpane') {
                if (pane) m.deleteEntities(new Set([pane.id]));
                return;
            }
            for (const f of m.faces.values()) {
                const k = f.innerLoops.findIndex((_, j) => fuzz3DRectMatches(m.getFaceVertices(f, j), src.r, h));
                if (k < 0 || !pane) continue;
                let inner = f.innerLoops[k];
                for (let n = 0; n < 8 && inner.face !== f; n++) inner = inner.next!;
                subRegionOffset(m, f, inner, -(h + 0.5));
                return;
            }
        }
    });
    return m;
}
