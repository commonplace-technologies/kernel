/**
 * ImportIR → kernel geometry, by kernel code only.
 *
 * The generated adapter's output never becomes geometry directly
 * (ADR-102 D2's reasons hold for code as for plans): each definition's
 * polygons are triangulated, welded, oriented consistently, and handed to
 * `meshGLToHalfEdge` with the coplanar merge, which rebuilds the n-gon
 * faces; `validateMesh` then has the last word. Coordinates are written in
 * meters (ADR-102 D9: the only unit the viewport honors for now).
 *
 * What it refuses, typed (ADR-102 D8): an open shell, an edge shared by
 * more than two faces, a shell that cannot be oriented, a face that does
 * not triangulate. A refusal is a result, not an exception — the report
 * lists it beside what was built.
 *
 * A definition's exact surfaces (`ImportSurfaceFace`, ADR-035 Phase 5)
 * become `nurbs-surface-bicubic` faces through the kernel's own builder,
 * each standing free in the definition's mesh, beside what its polygons
 * built. They are open sheets, so only `allowOpen` builds them.
 *
 * A definition's shells (`ImportShell`, decision 2026-10-18) are
 * built from their own topology (`buildBrepShell`): each first on its
 * own, validated (closed and outward when it closes; turned over when it
 * came in inside out), then beside the rest. One the kernel or the
 * validator refuses comes in as its fallback faces with the polygons, so
 * a shell is built whole or not at all. Without `allowOpen` every shell
 * comes in as its fallback.
 * @internal
 */

import { Vector3 } from '../../math/linear';
import { meshGLToHalfEdge, OpenBoundaryRejection, orientSoupPositive } from '../../half-edge/MeshGLConverter';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from '../../half-edge/HalfEdgeMesh';
import { collectVertexFans } from '../../half-edge/RadialRingCore';
import { storeFoldSteps } from './storeFoldSteps';
import { validateMesh } from '../../half-edge/MeshValidator';
import { buildBrepShell, isBrepShellRefusal } from '../../half-edge/BrepShellBuilder';
import { METERS_PER_UNIT, type ImportDefinition, type ImportIR, type ImportSurfaceFace, type Vec3 } from './ImportIR';
import { newellNormal, projectionAxes } from './oracle';
import { IMPORT_SEAM_REL, IMPORT_WELD_REL, IO_LENGTH_FLOOR } from '../../math/tolerances/io';
import { closeSeams } from './soupSeams';
import { validateImportShells, withoutHollow } from './importShellMeasure';
import { joinSourcePoints } from './weld';
import { twiceStatedFaces } from './twiceStatedFaces';
import { wedgePairs } from './wedgePairs';
import { mendFoldedEdges, unfoldFlatPatches } from './foldedTriangles';
import { triangulateRings } from './ringTriangulation';
import { buildRevolvedShell } from '../../half-edge/RevolvedShell';
import { twinGridSurfaces } from '../../half-edge/GridSurfaceTwins';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../../half-edge/CurvedSurfaceBuilders';
import { hypot3 } from '../../math/hypot';
import { facetTracker, fallbackLost, sampledFallback } from './sampledFallback';
import { trialRevolution, trialShell, type TriedShell } from './trialShell';
export { fallbackLost } from './sampledFallback';

/** @internal */
export type RefusalReason =
    | 'empty'
    | 'triangulation-failed'
    | 'open-shell'
    | 'non-manifold-edge'
    | 'non-orientable'
    | 'pinched-opening'
    | 'encloses-nothing'
    | 'validator';

/** @internal */
export interface BuiltDefinition {
    id: string;
    name: string;
    status: 'built' | 'refused';
    reason?: RefusalReason;
    detail?: string;
    mesh?: HalfEdgeMesh;
    sourceFaces: number;
    builtFaces?: number;
    /** Source faces turned over so the shell winds one way. */
    flippedFaces?: number;
    /** Whether the whole shell was turned outward. */
    shellInverted?: boolean;
    /** Built with an open sheet in it (`allowOpen`). */
    open?: boolean;
    /** `allowOpen`: how many pieces the definition was cut into, and why some were not built. */
    pieces?: number;
    refusedPieces?: RefusedPiece[];
    /** `allowOpen`: edges shared by more than two faces, where it was cut. */
    cutEdges?: number;
    /** `allowOpen`: edges shared by four or six faces where solids touch, kept apart along them (`wedgePairs.ts`). */
    touchingEdges?: number;
    /** Faces of a shell left out in pairs that lay on each other and bounded only each other (`emptyFacePairs`). */
    emptyFaces?: number;
    /** Corners where parts touched, or a shell's faces met in more than one fan (`splitPinchedCorners`), each given a vertex. */
    splitCorners?: number;
    /** `allowOpen`: source faces left out as a second statement of a region (`twiceStatedFaces.ts`): read once, not refused. */
    twiceStated?: number;
    /** Flat patches where triangles folded onto each other, triangulated again from their outline (`foldedTriangles.ts`). */
    unfolded?: number;
    /** Exact surfaces built as NURBS faces. */
    nurbsFaces?: number;
    /** Exact surfaces the kernel's NURBS face builder or the validator refused, left out. */
    refusedSurfaces?: number;
    /** Shells built from their own topology, and the NURBS faces in them (counted in `nurbsFaces` too). */
    shells?: number;
    shellNurbsFaces?: number;
    /** Shells built as the kernel's own revolved sphere or torus (ADR-131 D4), counted in `shells` too. */
    revolvedShells?: number;
    /** Shells the kernel or the validator refused, built from their fallback faces instead. */
    facetedShells?: number;
    /** Faces of shells the model checker refused, built from their fallback faces instead, the rest of the shell exact (`withoutNamedFaces`). */
    facetedFaces?: number;
    /** Shells the oracle refused before the build, built from their fallback faces (`ImportDefinition.oracleFacetedShells`). */
    oracleFacetedShells?: number;
    /**
     * Faces of shells built as their fallback (here, or before the build:
     * `ImportDefinition.fallbackLostFaces`) that the fallback holds nothing
     * for (`fallbackLost`): read, but not built.
     */
    lostFaces?: number;
    /** Corners of an open sheet's seams joined or put on a side, closing seams within the linear tolerance (`closeSeams`). */
    closedSeams?: number;
    /** The band its points were welded at, in meters, and how many distinct points were welded onto another. */
    weldBand?: number;
    weldedPoints?: number;
    /** Source smooth edges built as soft edges (`ImportDefinition.softEdges`). */
    softEdges?: number;
    /** Source creases built as crease marks (`ImportDefinition.creases`). */
    creases?: number;
    validatorErrors: string[];
}

interface Soup {
    positions: number[];
    tris: number[];
    triFace: number[];
    triPlane: number[];
    /** The definition's faces marked `sampled` (by index), when any are. */
    sampled?: ReadonlySet<number>;
}

/**
 * Triangulate one definition's faces into a welded soup, in meters: points
 * within `weldTol` of each other are one, transitively (`weldPoints`).
 */
function toSoup(def: ImportDefinition, scale: number, weldTol: number): Soup & { welded: number; weldedAt: Map<string, string> } | { fail: string } {
    const positions: number[] = [];
    // Each face's normal, and every point of the faces that have one, in the order they are triangulated.
    const normals = def.faces.map((f) => newellNormal(f.outer));
    const raw: number[] = [];
    def.faces.forEach((f, fi) => {
        const n = normals[fi];
        if (hypot3(n[0], n[1], n[2]) === 0) return;
        for (const l of [f.outer, ...(f.holes ?? [])]) for (const p of l) raw.push(p[0] * scale, p[1] * scale, p[2] * scale);
    });
    const { rep, moved } = joinSourcePoints(def, normals, raw, weldTol);
    // Each source point's welded point, both keyed by exact position, for the soft edges.
    const weldedAt = new Map<string, string>();
    if (def.softEdges?.length || def.creases?.length) {
        for (let i = 0; i < rep.length; i++) weldedAt.set(pointKey(raw[i * 3], raw[i * 3 + 1], raw[i * 3 + 2]), pointKey(raw[rep[i] * 3], raw[rep[i] * 3 + 1], raw[rep[i] * 3 + 2]));
    }
    const slot = new Int32Array(rep.length).fill(-1);
    let next = 0;
    const weld = () => {
        const r = rep[next++];
        if (slot[r] < 0) {
            slot[r] = positions.length / 3;
            positions.push(raw[r * 3], raw[r * 3 + 1], raw[r * 3 + 2]);
        }
        return slot[r];
    };
    const tris: number[] = [], triFace: number[] = [], triPlane: number[] = [];

    def.faces.forEach((f, fi) => {
        const loops = [f.outer, ...(f.holes ?? [])];
        const n = normals[fi];
        const nl = hypot3(n[0], n[1], n[2]);
        if (nl === 0) return;
        const u: Vec3 = [n[0] / nl, n[1] / nl, n[2] / nl];
        const [ax, ay] = projectionAxes(n);
        const flat: number[] = [], holeIdx: number[] = [], ids: number[] = [];
        for (let li = 0; li < loops.length; li++) {
            if (li > 0) holeIdx.push(flat.length / 2);
            for (const p of loops[li]) { flat.push(p[ax], p[ay]); ids.push(weld()); }
        }
        const t = triangulateRings(flat, holeIdx);
        const p0 = f.outer[0];
        const offset = (u[0] * p0[0] + u[1] * p0[1] + u[2] * p0[2]) * scale;
        // Earcut winds every triangle of a face one way: wind them all with
        // the face's outer loop, decided by the face as a whole. A sliver
        // (three points nearly in line) has no direction of its own.
        const kept: [number, number, number][] = [];
        let along = 0;
        for (let k = 0; k < t.length; k += 3) {
            const a = ids[t[k]], b = ids[t[k + 1]], c = ids[t[k + 2]];
            if (a === b || b === c || c === a) continue;
            const tn = newellNormal([
                [positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2]],
                [positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2]],
                [positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2]],
            ]);
            along += tn[0] * u[0] + tn[1] * u[1] + tn[2] * u[2];
            kept.push([a, b, c]);
        }
        for (const [a, b0, c0] of kept) {
            const [b, c] = along < 0 ? [c0, b0] : [b0, c0];
            tris.push(a, b, c);
            triFace.push(fi);
            triPlane.push(u[0], u[1], u[2], offset);
        }
    });
    if (tris.length === 0) return { fail: 'no triangles' };
    return { positions, tris, triFace, triPlane, welded: moved, weldedAt };
}

/** A point's key, by its exact coordinates. */
function pointKey(x: number, y: number, z: number): string {
    return `${x},${y},${z}`;
}

/**
 * Plan 102 S1 — mark the source's smooth edges soft. Each end point is
 * found by its welded position; an edge the coplanar merge removed has
 * nothing to mark. Returns how many edges were marked.
 */
function markSoftEdges(mesh: HalfEdgeMesh, def: ImportDefinition, scale: number, weldedAt: ReadonlyMap<string, string>): number {
    if (!def.softEdges?.length) return 0;
    const find = vertexFinder(mesh, scale, weldedAt);
    let marked = 0;
    for (const [a, b] of def.softEdges) {
        for (const va of find(a)) for (const vb of find(b)) {
            const h = mesh.findHalfEdge(va, vb);
            if (!h || h.isSoft) continue;
            h.isSoft = true;
            if (h.twin) h.twin.isSoft = true;
            marked++;
        }
    }
    return marked;
}

/**
 * ADR-123 — mark the source's creases, found as the soft edges are. An
 * edge with a face on one side only is no crease, and is left unmarked.
 * Returns how many edges were marked.
 */
function markCreases(mesh: HalfEdgeMesh, def: ImportDefinition, scale: number, weldedAt: ReadonlyMap<string, string>): number {
    if (!def.creases?.length) return 0;
    const find = vertexFinder(mesh, scale, weldedAt);
    let marked = 0;
    for (const { ends: [a, b], kind, angle } of def.creases) {
        // Each vertex at a walks its own ring for one at b: not every pair
        // of the two (a face repeated n times holds n of each, n² pairs).
        const atB = new Set(find(b));
        if (atB.size === 0) continue;
        for (const va of find(a)) for (const h of ringAt(mesh, va)) {
            if (!atB.has(h.vertex) || !h.face || !h.twin?.face || h.crease) continue;
            h.crease = angle === undefined ? { kind } : { kind, angle };
            h.twin.crease = angle === undefined ? { kind } : { kind, angle };
            marked++;
        }
    }
    return marked;
}

/** The half-edges leaving `v`, every fan of it. */
function ringAt(mesh: HalfEdgeMesh, v: Vertex): HalfEdge[] {
    return v.halfEdge ? collectVertexFans(v, mesh.loopWalkBound(), 'markCreases').flat() : [];
}

/** The mesh's vertices at a source point, found by its welded position. */
function vertexFinder(mesh: HalfEdgeMesh, scale: number, weldedAt: ReadonlyMap<string, string>): (p: Vec3) => Vertex[] {
    const at = new Map<string, Vertex[]>();
    for (const v of mesh.vertices.values()) {
        const k = pointKey(v.position.x, v.position.y, v.position.z);
        const list = at.get(k);
        if (list) list.push(v); else at.set(k, [v]);
    }
    return (p: Vec3) => at.get(weldedAt.get(pointKey(p[0] * scale, p[1] * scale, p[2] * scale)) ?? '') ?? [];
}

/**
 * Make every source face wind consistently with its neighbors by flipping
 * whole faces. Returns a refusal when an edge is open or shared by more
 * than two triangles, or when no consistent orientation exists.
 */
function orientConsistently(
    s: Soup,
    opts: { allowOpen?: boolean } = {},
): { reason: RefusalReason; detail: string } | { flipped: number; open: boolean } {
    const triCount = s.tris.length / 3;
    const edgeUses = new Map<string, { tri: number; forward: boolean }[]>();
    for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) {
        const a = s.tris[t * 3 + k], b = s.tris[t * 3 + ((k + 1) % 3)];
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        let uses = edgeUses.get(key);
        if (!uses) edgeUses.set(key, (uses = []));
        uses.push({ tri: t, forward: a < b });
    }
    let open = 0;
    for (const uses of edgeUses.values()) {
        if (uses.length > 2) return { reason: 'non-manifold-edge', detail: /* internal */ `an edge is shared by ${uses.length} triangles` };
        if (uses.length === 1) open++;
    }
    if (open && !opts.allowOpen) return { reason: 'open-shell', detail: /* internal */ `${open} boundary edges` };

    // Flip parity per source face, solved by BFS over the face adjacency.
    // The faces are numbered densely, in source order: a piece of a large
    // soup holds few of its faces, and a soup in thousands of pieces read
    // every source face once per piece (ABC 00069097).
    const sourceFaces = [...new Set(s.triFace)].sort((a, b) => a - b);
    const local = new Map(sourceFaces.map((f, i) => [f, i]));
    const faceOf = s.triFace.map((f) => local.get(f)!);
    const faceCount = sourceFaces.length;
    const adj: { other: number; same: boolean }[][] = Array.from({ length: faceCount }, () => []);
    for (const uses of edgeUses.values()) {
        if (uses.length < 2) continue;
        const [a, b] = uses;
        const fa = faceOf[a.tri], fb = faceOf[b.tri];
        // Consistent neighbors traverse a shared edge in opposite directions.
        const mustFlipRelative = a.forward === b.forward;
        if (fa === fb) {
            if (mustFlipRelative) return { reason: 'non-orientable', detail: /* internal */ 'a face disagrees with itself across an inner edge' };
            continue;
        }
        adj[fa].push({ other: fb, same: !mustFlipRelative });
        adj[fb].push({ other: fa, same: !mustFlipRelative });
    }
    const flip = new Array<number>(faceCount).fill(-1);
    for (let start = 0; start < faceCount; start++) {
        if (flip[start] !== -1) continue;
        flip[start] = 0;
        const queue = [start];
        while (queue.length) {
            const f = queue.pop()!;
            for (const { other, same } of adj[f]) {
                const want = same ? flip[f] : 1 - flip[f];
                if (flip[other] === -1) { flip[other] = want; queue.push(other); }
                else if (flip[other] !== want) return { reason: 'non-orientable', detail: /* internal */ 'no consistent winding exists' };
            }
        }
    }
    const flipped = flip.filter((f) => f === 1).length;
    for (let t = 0; t < triCount; t++) {
        if (flip[faceOf[t]] !== 1) continue;
        const b = s.tris[t * 3 + 1];
        s.tris[t * 3 + 1] = s.tris[t * 3 + 2];
        s.tris[t * 3 + 2] = b;
        for (let k = 0; k < 4; k++) s.triPlane[t * 4 + k] = -s.triPlane[t * 4 + k];
    }
    return { flipped, open: open > 0 };
}

/**
 * Triangles of a soup, grouped into pieces joined only across edges two triangles share. At an edge more share,
 * they pair off where solids touch there, read to `pair` ({@link wedgePairs}); `null` cuts every such edge.
 */
function splitAtSharedEdges(s: Soup, pair: number | null): { pieces: number[][]; cutEdges: number; touchingEdges: number } {
    const triCount = s.tris.length / 3;
    const edgeTris = new Map<string, number[]>();
    for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) {
        const a = s.tris[t * 3 + k], b = s.tris[t * 3 + ((k + 1) % 3)];
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        let ts = edgeTris.get(key);
        if (!ts) edgeTris.set(key, (ts = []));
        ts.push(t);
    }
    // Union-find over triangles; the triangles of one source face stay together.
    const parent = Array.from({ length: triCount }, (_, i) => i);
    const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const unite = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
    const firstOfFace = new Map<number, number>();
    for (let t = 0; t < triCount; t++) {
        const f = s.triFace[t];
        const first = firstOfFace.get(f);
        if (first === undefined) firstOfFace.set(f, t); else unite(first, t);
    }
    let cutEdges = 0, touchingEdges = 0;
    for (const [key, ts] of edgeTris) {
        if (ts.length === 2) unite(ts[0], ts[1]);
        else if (ts.length > 2) {
            // Solids touching along the edge: each one's wedge stays whole ({@link wedgePairs}).
            const [a, b] = key.split('|').map(Number);
            const pairs = pair === null ? null : wedgePairs(s.positions, s.tris, ts, a, b, pair);
            if (pairs) { for (const [t, u] of pairs) unite(t, u); touchingEdges++; } else cutEdges++;
        }
    }
    const byRoot = new Map<number, number[]>();
    for (let t = 0; t < triCount; t++) {
        const r = find(t);
        let p = byRoot.get(r);
        if (!p) byRoot.set(r, (p = []));
        p.push(t);
    }
    return { pieces: [...byRoot.values()], cutEdges, touchingEdges };
}

/** One piece as its own soup, with its own copy of every vertex it uses. */
function pieceSoup(s: Soup, tris: number[]): Soup {
    const remap = new Map<number, number>();
    const positions: number[] = [];
    const out: Soup = { positions, tris: [], triFace: [], triPlane: [] };
    const at = (v: number) => {
        let i = remap.get(v);
        if (i === undefined) {
            i = positions.length / 3;
            positions.push(s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]);
            remap.set(v, i);
        }
        return i;
    };
    for (const t of tris) {
        out.tris.push(at(s.tris[t * 3]), at(s.tris[t * 3 + 1]), at(s.tris[t * 3 + 2]));
        out.triFace.push(s.triFace[t]);
        for (let k = 0; k < 4; k++) out.triPlane.push(s.triPlane[t * 4 + k]);
    }
    return out;
}

/**
 * Give each fan of triangles round a vertex its own copy of the vertex.
 * A fan is the triangles at a vertex joined, one to the next, across
 * edges exactly two triangles share. Two sheets that touch at a corner,
 * or meet only along an edge more than two faces share, come apart there.
 * Returns how many vertex copies were made.
 */
function splitVertexFans(s: Soup, pair: number | null): number {
    const triCount = s.tris.length / 3;
    const uses = new Map<string, number>();
    const key = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) {
        const e = key(s.tris[t * 3 + k], s.tris[t * 3 + ((k + 1) % 3)]);
        uses.set(e, (uses.get(e) ?? 0) + 1);
    }
    // Triangles at an edge more than two use, paired where solids touch along it ({@link wedgePairs}).
    const edgeTris = new Map<string, number[]>();
    for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) {
        const e = key(s.tris[t * 3 + k], s.tris[t * 3 + ((k + 1) % 3)]);
        if ((uses.get(e) ?? 0) <= 2) continue;
        let ts = edgeTris.get(e);
        if (!ts) edgeTris.set(e, (ts = []));
        ts.push(t);
    }
    const paired = new Map<string, Map<number, number>>();
    for (const [e, ts] of edgeTris) {
        const [a, b] = e.split('|').map(Number);
        const pairs = pair === null ? null : wedgePairs(s.positions, s.tris, ts, a, b, pair);
        if (pairs) paired.set(e, pairs);
    }
    const around = new Map<number, number[]>();
    for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) {
        const v = s.tris[t * 3 + k];
        let ts = around.get(v);
        if (!ts) around.set(v, (ts = []));
        ts.push(t);
    }
    // Fans are read from the triangles as they came in: a copy made at one
    // vertex renames an edge the next vertex's fans are joined across.
    const tris = s.tris.slice();
    let copies = 0;
    for (const [v, ts] of around) {
        if (ts.length < 2) continue;
        // Union the triangles at v across the edges (v, w) two of them share.
        const byOther = new Map<number, number[]>();
        for (const t of ts) for (let k = 0; k < 3; k++) {
            const w = tris[t * 3 + k];
            if (w === v) continue;
            if (uses.get(key(v, w)) !== 2) continue;
            let list = byOther.get(w);
            if (!list) byOther.set(w, (list = []));
            list.push(t);
        }
        const parent = new Map<number, number>(ts.map((t) => [t, t]));
        const find = (x: number): number => { while (parent.get(x) !== x) x = parent.get(x)!; return x; };
        for (const list of byOther.values()) if (list.length === 2) parent.set(find(list[0]), find(list[1]));
        for (const t of ts) for (let k = 0; k < 3; k++) {
            const w = tris[t * 3 + k];
            const u = w === v ? undefined : paired.get(key(v, w))?.get(t);
            if (u !== undefined && parent.has(u)) parent.set(find(t), find(u));
        }
        const fans = new Map<number, number[]>();
        for (const t of ts) {
            const r = find(t);
            let f = fans.get(r);
            if (!f) fans.set(r, (f = []));
            f.push(t);
        }
        if (fans.size < 2) continue;
        let first = true;
        for (const fan of fans.values()) {
            if (first) { first = false; continue; }
            const copy = s.positions.length / 3;
            s.positions.push(s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]);
            copies++;
            for (const t of fan) for (let k = 0; k < 3; k++) if (s.tris[t * 3 + k] === v) s.tris[t * 3 + k] = copy;
        }
    }
    return copies;
}

/** Whether an edge of the soup is used by one triangle only. */
function hasBorder(s: Soup): boolean {
    const uses = new Map<string, number>();
    for (let t = 0; t < s.tris.length; t += 3) for (let k = 0; k < 3; k++) {
        const a = s.tris[t + k], b = s.tris[t + ((k + 1) % 3)];
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        uses.set(key, (uses.get(key) ?? 0) + 1);
    }
    for (const n of uses.values()) if (n === 1) return true;
    return false;
}

/** Whether an opening of an open piece passes through one vertex twice. */
function openingPinched(s: Soup): boolean {
    const directed = new Set<string>();
    for (let t = 0; t < s.tris.length; t += 3) for (let k = 0; k < 3; k++) {
        directed.add(`${s.tris[t + k]}|${s.tris[t + ((k + 1) % 3)]}`);
    }
    const outsideFrom = new Map<number, number>();
    for (const key of directed) {
        const [a, b] = key.split('|');
        if (directed.has(`${b}|${a}`)) continue;
        // The outside half runs b→a: one may leave each vertex.
        const n = (outsideFrom.get(Number(b)) ?? 0) + 1;
        if (n > 1) return true;
        outsideFrom.set(Number(b), n);
    }
    return false;
}

function append(into: Soup, from: Soup): void {
    const base = into.positions.length / 3;
    // Not `push(...xs)`: a large piece overflows the call stack.
    for (const x of from.positions) into.positions.push(x);
    for (const v of from.tris) into.tris.push(v + base);
    for (const f of from.triFace) into.triFace.push(f);
    for (const x of from.triPlane) into.triPlane.push(x);
}

/**
 * A piece of a definition that could not be built, and why.
 * @internal
 */
export interface RefusedPiece {
    reason: RefusalReason;
    detail: string;
    /** Source faces in it. */
    faces: number;
}

/**
 * Build every definition in the IR. Never throws on bad geometry.
 *
 * By default only closed, manifold shells are built: a generated adapter
 * that drops holes is caught because the shell is left open. With
 * `allowOpen` (a reviewed reader, such as the `.3dm` one), open sheets are built
 * as sheets, and a definition is cut at every edge shared by more than
 * two faces; each piece is built on its own, and a piece that still
 * cannot be is refused alone, beside the pieces that were built.
 *
 * A definition's points are welded at the band the oracle judged by:
 * `sourceTolerance` (the source's own absolute tolerance, in the IR's
 * units, as the oracle was given it), or {@link IMPORT_WELD_REL} of the
 * definition's diagonal where that is larger (`weldBand`).
 * @internal
 */
export function buildDefinitions(ir: ImportIR, opts: BuildDefinitionsOptions = {}): BuiltDefinition[] {
    return withoutHollow(ir.definitions.map((input) => buildDefinition(input, opts, METERS_PER_UNIT[ir.units.unit])));
}

/**
 * How {@link buildDefinitions} builds.
 * @internal
 */
export type BuildDefinitionsOptions = { sourceTolerance?: number; allowOpen?: boolean; keepSourceFaces?: boolean; built?: (input: ImportDefinition) => void };

/**
 * One definition of {@link buildDefinitions}, before the thin-part check; `scale` takes the IR's units to meters.
 * @internal
 */
export function buildDefinition(input: ImportDefinition, opts: BuildDefinitionsOptions, scale: number): BuiltDefinition {
    const b = ((): BuiltDefinition => { try { // `built` may let the faces go: a large file's are not all held beside all its meshes
        const surfaces = input.surfaces ?? [];
        // Each shell tried on its own first; one that does not build joins the polygons as its fallback.
        const shells: TriedShell[] = [];
        let facetedShells = 0, facetedFaces = 0;
        let lostFaces = input.fallbackLostFaces ?? 0;
        let nothing = 0; // faces of shells that enclose nothing (`trialShell`)
        const fallback: ImportDefinition['faces'] = [];
        for (const h of input.shells ?? []) {
            const ok = !opts.allowOpen ? null : (h.revolution ? trialRevolution(h.revolution, scale) : null) ?? trialShell(h, scale);
            if (ok && 'nothing' in ok) nothing += ok.nothing;
            else if (ok) {
                shells.push(ok);
                const left = 'spec' in ok ? ok.left : undefined;
                if (!left) continue;
                const laid = sampledFallback(h).filter((f) => f.shellFace !== undefined && left.has(f.shellFace));
                for (const f of laid) fallback.push(f);
                const built = new Set(laid.map((f) => f.shellFace)).size;
                facetedFaces += built;
                lostFaces += left.size - built;
            }
            else { facetedShells++; lostFaces += fallbackLost(h); for (const f of sampledFallback(h)) fallback.push(f); }
        }
        const def: ImportDefinition = fallback.length ? { ...input, faces: [...input.faces, ...fallback] } : input;
        const weldTol = Math.max((opts.sourceTolerance ?? 0) * scale, IMPORT_WELD_REL * diagonal(def) * scale, IO_LENGTH_FLOOR);
        const shellFaces = (input.shells ?? []).reduce((n, h) => n + h.faces.length, 0);
        const base = { id: def.id, name: def.name ?? def.id, sourceFaces: input.faces.length + surfaces.length + shellFaces, validatorErrors: [] as string[], ...(lostFaces ? { lostFaces } : {}), ...(facetedFaces ? { facetedFaces } : {}), ...(input.oracleFacetedShells ? { oracleFacetedShells: input.oracleFacetedShells } : {}) };
        if (def.faces.length === 0 && surfaces.length === 0 && shells.length === 0) return { ...base, status: 'refused', reason: nothing ? 'encloses-nothing' : 'empty' };
        if (surfaces.length && !opts.allowOpen) {
            return { ...base, status: 'refused', reason: 'open-shell', detail: /* internal */ `${surfaces.length} NURBS faces stand free` };
        }
        const finish = (b: BuiltDefinition, done = withSurfaces(withShells(b, shells, facetedShells), surfaces, scale)) =>
            (nothing && done.status === 'built' ? { ...done, emptyFaces: (done.emptyFaces ?? 0) + nothing } : done);
        if (def.faces.length === 0) return finish({ ...base, status: 'built', mesh: new HalfEdgeMesh(), builtFaces: 0, open: false });
        const soup = toSoup(def, scale, weldTol);
        if ('fail' in soup) return { ...base, status: 'refused', reason: 'triangulation-failed', detail: soup.fail };
        // An open sheet's seams within the linear tolerance are closed: its sides are one side by the kernel's
        // measure. The soup as welded is kept, for where a piece so closed is refused and was not before.
        // A source that names its corners (`ImportFace.ids`: FOLD) says which are one: its cuts stay open.
        const named = def.faces.every((f) => f.ids !== undefined);
        const asWelded = opts.allowOpen && !named ? { ...soup, tris: [...soup.tris], triFace: [...soup.triFace], triPlane: [...soup.triPlane] } : null;
        const seamTol = Math.max(weldTol, IMPORT_SEAM_REL * diagonal(def) * scale);
        const closed = asWelded ? closeSeams(soup, seamTol) : 0;
        if (def.faces.some((f) => f.sampled)) soup.sampled = new Set(def.faces.flatMap((f, k) => (f.sampled ? [k] : [])));
        const weld = { weldBand: weldTol, weldedPoints: soup.welded };
        const soft = (b: BuiltDefinition): BuiltDefinition => {
            const n = b.mesh ? markSoftEdges(b.mesh, def, scale, soup.weldedAt) : 0;
            const c = b.mesh ? markCreases(b.mesh, def, scale, soup.weldedAt) : 0;
            if (b.mesh && def.foldSteps?.length) storeFoldSteps(def.foldSteps, vertexFinder(b.mesh, scale, soup.weldedAt), b.mesh);
            return { ...b, ...(n ? { softEdges: n } : {}), ...(c ? { creases: c } : {}) };
        };
        // A shell's fallback faces each stand for one face of the B-rep: the coplanar merge keeps each
        // apart (it joins a flat face with near-flat facets of a curved neighbor otherwise, and the
        // merged face's loops can cross: NIST CTC 02). The source's other faces merge as before.
        // Faces the source groups (ImportFace.mergeGroup) merge within their group only.
        const from = input.faces.length;
        const tagged = input.faces.some((f) => f.mergeGroup !== undefined);
        const groupOf = (f: number) => (f >= from ? f + 1 : input.faces[f].mergeGroup === undefined ? 0 : def.faces.length + 1 + input.faces[f].mergeGroup!);
        const groups: MergeGroups = opts.keepSourceFaces === true
            ? (triFace) => new Uint32Array(triFace)
            : fallback.length || tagged ? (triFace) => Uint32Array.from(triFace, groupOf) : null;
        if (!opts.allowOpen) return { ...soft(buildClosed(base, soup, weldTol, groups)), ...weld, ...(facetedShells ? { facetedShells } : {}) };
        // Where solids touching along edges were paired ({@link wedgePairs}) and the build so leaves out
        // more faces than with those edges cut (a part stated in pieces that share inner faces), it is cut.
        const build = (s: Soup) => {
            const paired = buildPieces(base, s, weldTol, groups, seamTol);
            if (!paired.touchingEdges) return paired;
            const cut = buildPieces(base, s, weldTol, groups, null);
            return facesNotBuilt(cut) < facesNotBuilt(paired) ? cut : paired;
        };
        const pieces = build(soup);
        const unclosed = closed && asWelded && refusedFaces(pieces) > 0 ? build(asWelded) : null;
        const kept = unclosed && refusedFaces(unclosed) < refusedFaces(pieces) ? unclosed : pieces;
        return { ...finish(soft(kept)), ...weld, ...(kept === pieces && closed ? { closedSeams: closed } : {}) };
    } finally { opts.built?.(input); } })();
    if (b.mesh) b.mesh.fitSpatialIndex(); // built edit by edit, its index has its first cells
    return b;
}


/** The faces of the pieces a build refused. */
function refusedFaces(b: BuiltDefinition): number {
    return (b.refusedPieces ?? []).reduce((n, p) => n + p.faces, 0);
}

/** The source faces a build did not build: refused, or left out as a region stated twice. */
function facesNotBuilt(b: BuiltDefinition): number {
    return refusedFaces(b) + (b.twiceStated ?? 0);
}

/** The diagonal of a definition's faces' box, in the IR's units. */
function diagonal(d: ImportDefinition): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const f of d.faces) for (const l of [f.outer, ...(f.holes ?? [])]) for (const p of l) for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]);
    }
    return Number.isFinite(lo[0]) ? hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
}

/** Add a definition's shells to what its polygons and surfaces built. */
function withShells(b: BuiltDefinition, shells: TriedShell[], facetedShells: number): BuiltDefinition {
    const note = facetedShells ? { facetedShells } : {};
    if (!shells.length || b.status !== 'built' || !b.mesh) return { ...b, ...note };
    let open = !!b.open;
    for (const s of shells) {
        if ('revolved' in s) { buildRevolvedShell(b.mesh, s.revolved, s.reverse); continue; }
        const r = buildBrepShell(b.mesh, s.spec);
        if (isBrepShellRefusal(r)) throw new Error(`a shell that built alone was refused beside the rest: ${r.detail}`);
        if (!r.closed) open = true;
    }
    // Each edge piece carries its two surfaces by value: one set of arrays per surface, as a load holds them.
    twinGridSurfaces(b.mesh);
    const shellNurbsFaces = shells.reduce((n, s) => n + s.nurbs, 0);
    const revolvedShells = shells.filter((s) => 'revolved' in s).length;
    const out: BuiltDefinition = {
        ...b, ...note, shells: shells.length, shellNurbsFaces, ...(revolvedShells ? { revolvedShells } : {}), nurbsFaces: (b.nurbsFaces ?? 0) + shellNurbsFaces,
        builtFaces: b.mesh.faces.size, open,
    };
    // The corners a shell's fans were given apart are said as the soup's are; the faces left out as empty pairs, as a count.
    for (const s of shells) if (!('revolved' in s)) { if (s.split) out.splitCorners = (out.splitCorners ?? 0) + s.split; if (s.emptyFaces) out.emptyFaces = (out.emptyFaces ?? 0) + s.emptyFaces; }
    const errors = validateImportShells(b.mesh, !open);
    if (errors.length) {
        return { ...out, status: 'refused', reason: 'validator', detail: errors[0], validatorErrors: errors.slice(0, 20), mesh: undefined };
    }
    return out;
}

/**
 * Add a definition's exact surfaces to what its polygons built, each a
 * free-standing NURBS face. Each is built and checked on its own first,
 * and one the kernel refuses is left out alone.
 */
function withSurfaces(b: BuiltDefinition, surfaces: ImportSurfaceFace[], scale: number): BuiltDefinition {
    if (!surfaces.length || b.status !== 'built' || !b.mesh) return b;
    const toKernel = (f: ImportSurfaceFace) => ({
        degreeU: 3 as const, degreeV: 3 as const, uCount: f.nurbs.countU, vCount: f.nurbs.countV,
        controls: f.nurbs.controls.map((c) => new Vector3(c[0] * scale, c[1] * scale, c[2] * scale)),
        weights: [...f.nurbs.weights], knotsU: [...f.nurbs.knotsU], knotsV: [...f.nurbs.knotsV],
    });
    let built = 0, refused = 0;
    for (const f of surfaces) {
        if (f.nurbs.degreeU !== 3 || f.nurbs.degreeV !== 3) { refused++; continue; }
        const alone = new HalfEdgeMesh();
        if (!alone.makeNurbsSurfaceBicubicFace(toKernel(f)) || validateMesh(alone, '+1', { expectClosed: false }).length) { refused++; continue; }
        b.mesh.makeNurbsSurfaceBicubicFace(toKernel(f));
        built++;
    }
    const out: BuiltDefinition = { ...b, nurbsFaces: built, ...(refused ? { refusedSurfaces: refused } : {}) };
    if (!built) {
        if (b.mesh.faces.size) return out;
        return { ...out, status: 'refused', reason: 'validator', detail: /* internal */ 'the kernel refused every NURBS face', mesh: undefined };
    }
    const errors = validateMesh(b.mesh, '+1', { expectClosed: false });
    if (errors.length) {
        return { ...out, status: 'refused', reason: 'validator', detail: errors[0], validatorErrors: errors.slice(0, 20), mesh: undefined };
    }
    return { ...out, builtFaces: b.mesh.faces.size, open: true };
}

type Base = Pick<BuiltDefinition, 'id' | 'name' | 'sourceFaces' | 'validatorErrors'>;

/**
 * The coplanar merge's groups, from each triangle's source face: only
 * triangles of one group merge (0 merges with any other 0). With
 * `keepSourceFaces` (plan 102 S2) each source face is its own group, so
 * an edge dividing two coplanar faces in the file stays.
 */
type MergeGroups = ((triFace: readonly number[]) => Uint32Array) | null;

function buildClosed(base: Base, soup: Soup, weldTol: number, groups: MergeGroups): BuiltDefinition {
    const oriented = orientConsistently(soup);
    if ('reason' in oriented) return { ...base, status: 'refused', ...oriented };
    const unfolded = unfoldFlatPatches(soup, triangulateRings, weldTol * 10, groups?.(soup.triFace));
    mendFoldedEdges(soup, weldTol * 10, groups?.(soup.triFace));

    const vertProperties = new Float64Array(soup.positions);
    const triVerts = new Uint32Array(soup.tris);
    const triPlane = new Float64Array(soup.triPlane);
    const before = triVerts.slice();
    orientSoupPositive({ numProp: 3, vertProperties, triVerts });
    const shellInverted = triVerts[1] !== before[1] || triVerts[2] !== before[2];
    if (shellInverted) {
        // Whole shell flipped inside-out → outward; the planes follow.
        for (let k = 0; k < triPlane.length; k++) triPlane[k] = -triPlane[k];
    }
    const facets = facetTracker(soup.sampled, soup.triFace);
    const mesh = meshGLToHalfEdge(
        { numProp: 3, vertProperties, triVerts, triPlane, triPlaneTolerance: weldTol * 10, ...facets?.input },
        { mergeCoplanar: true, ...(groups ? { mergeWithin: groups(soup.triFace) } : {}), ...facets?.options },
    );
    facets?.mark(mesh);
    const errors = validateMesh(mesh, '+1', { expectClosed: true });
    if (errors.length) {
        return { ...base, status: 'refused', reason: 'validator', detail: errors[0], validatorErrors: errors.slice(0, 20) };
    }
    return { ...base, status: 'built', mesh, builtFaces: mesh.faces.size, flippedFaces: oriented.flipped, shellInverted, ...(unfolded ? { unfolded } : {}) };
}

/**
 * How many times a piece is rebuilt with faces left out: faces the
 * validator still refuses once unmerged, or a region the soup states twice.
 * Rounds that only track or unmerge faces are not counted: the set of
 * unmerged triangles only grows between two leave-outs, so they end.
 */
const LOCAL_LEAVE_OUTS = 3;

function buildPieces(base: Base, soup: Soup, weldTol: number, mergeGroups: MergeGroups, pair: number | null): BuiltDefinition {
    const { pieces, cutEdges, touchingEdges } = splitAtSharedEdges(soup, pair);
    let kept: Soup = { positions: [], tris: [], triFace: [], triPlane: [] };
    const refusedPieces: RefusedPiece[] = [];
    let flippedFaces = 0, inverted = 0, open = false, keptPieces = 0, splitCorners = 0, twiceStated = 0;
    const facesIn = (p: Soup) => new Set(p.triFace).size;
    for (const tris of pieces) {
        const p = pieceSoup(soup, tris);
        splitCorners += splitVertexFans(p, pair);
        const oriented = orientConsistently(p, { allowOpen: true });
        if ('reason' in oriented) { refusedPieces.push({ ...oriented, faces: facesIn(p) }); continue; }
        if (oriented.open) {
            // An open piece has no inside: keep the winding most of its
            // source faces already had.
            const faces = facesIn(p);
            if (oriented.flipped * 2 > faces) {
                for (let t = 0; t < p.tris.length; t += 3) [p.tris[t + 1], p.tris[t + 2]] = [p.tris[t + 2], p.tris[t + 1]];
                for (let k = 0; k < p.triPlane.length; k++) p.triPlane[k] = -p.triPlane[k];
                flippedFaces += faces - oriented.flipped;
            } else flippedFaces += oriented.flipped;
            if (openingPinched(p)) {
                refusedPieces.push({ reason: 'pinched-opening', detail: /* internal */ 'an opening passes through one corner twice', faces });
                continue;
            }
            open = true;
        } else {
            flippedFaces += oriented.flipped;
            const vp = new Float64Array(p.positions), tv = new Uint32Array(p.tris);
            const before = tv.slice();
            orientSoupPositive({ numProp: 3, vertProperties: vp, triVerts: tv });
            if (tv[1] !== before[1] || tv[2] !== before[2]) {
                inverted++;
                p.tris = [...tv];
                for (let k = 0; k < p.triPlane.length; k++) p.triPlane[k] = -p.triPlane[k];
            }
        }
        append(kept, p);
        keptPieces++;
    }
    let unfolded = 0;
    const pieceInfo = () => ({ pieces: pieces.length, refusedPieces, cutEdges, ...(touchingEdges ? { touchingEdges } : {}), splitCorners, ...(twiceStated ? { twiceStated } : {}), ...(unfolded ? { unfolded } : {}) });
    if (keptPieces === 0) {
        const first = refusedPieces[0];
        return { ...base, ...pieceInfo(), status: 'refused', reason: first.reason, detail: first.detail };
    }
    unfolded = unfoldFlatPatches(kept, triangulateRings, weldTol * 10, mergeGroups?.(kept.triFace));
    mendFoldedEdges(kept, weldTol * 10, mergeGroups?.(kept.triFace));
    // A corner the unfolded triangles held two sheets together at comes apart, as at a left-out face below.
    if (open && openingPinched(kept)) splitCorners += splitVertexFans(kept, pair);
    // A face the validator refuses is refused alone: its triangles are
    // first built unmerged, then left out, and the rest of the piece is
    // built without them. Which triangles made which face is tracked
    // only once a build has been refused.
    let unmerged = new Set<number>();
    let errors: string[] = [];
    let mesh: HalfEdgeMesh | undefined;
    let track = false;
    let leaveOuts = 0;
    for (;;) {
        const given = mergeGroups ? mergeGroups(kept.triFace) : undefined;
        const groups = given || unmerged.size ? new Uint32Array(kept.tris.length / 3) : undefined;
        if (groups) {
            let fresh = 1;
            if (given) for (const g of given) fresh = Math.max(fresh, g + 1);
            for (let t = 0; t < groups.length; t++) groups[t] = unmerged.has(t) ? fresh++ : given ? given[t] : 0;
        }
        const trisOf = new Map<string, Set<number>>(), facets = facetTracker(soup.sampled, kept.triFace);
        try {
            mesh = meshGLToHalfEdge(
                {
                    numProp: 3,
                    vertProperties: new Float64Array(kept.positions),
                    triVerts: new Uint32Array(kept.tris),
                    triPlane: new Float64Array(kept.triPlane),
                    triPlaneTolerance: weldTol * 10,
                    ...(track ? { faceID: Uint32Array.from({ length: kept.tris.length / 3 }, (_, t) => t) } : facets?.input),
                },
                {
                    mergeCoplanar: true, openBoundary: open,
                    ...(track ? { composedFaceToInputFaceIds: trisOf } : facets?.options),
                    ...(groups ? { mergeWithin: groups } : {}),
                },
            );
        } catch (e) {
            if (!(e instanceof OpenBoundaryRejection)) throw e;
            return { ...base, ...pieceInfo(), status: 'refused', reason: 'pinched-opening', detail: e.message };
        }
        errors = validateMesh(mesh, '+1', { expectClosed: !open });
        if (!errors.length) { facets?.mark(mesh, track ? trisOf : undefined); break; }
        if (!track) { track = true; continue; }
        // A region the soup states twice is read once, not refused: those faces' triangles are left out first.
        const twice = new Set<number>();
        for (const id of twiceStatedFaces(mesh, errors)) for (const t of trisOf.get(id) ?? []) twice.add(t);
        if (twice.size && twice.size < kept.tris.length / 3 && leaveOuts < LOCAL_LEAVE_OUTS) {
            leaveOuts++;
            twiceStated += new Set([...twice].map((t) => kept.triFace[t])).size;
            const left: number[] = [];
            for (let t = 0; t < kept.tris.length / 3; t++) if (!twice.has(t)) left.push(t);
            kept = pieceSoup(kept, left);
            splitCorners += splitVertexFans(kept, pair);
            // One side kept of a sheet written both sides is open.
            open ||= hasBorder(kept);
            unmerged = new Set();
            continue;
        }
        // The faces the errors name, by their triangles: one (`Face a: …`), or a pair found against each other (`Faces a and b: …`).
        const bad = new Set<number>();
        for (const m of errors.map((err) => /^Faces? (\S+?)(?: and (\S+?))?:/.exec(err))) {
            for (const id of [m?.[1], m?.[2]]) for (const t of (id && trisOf.get(id)) || []) bad.add(t);
        }
        if (!bad.size) break;
        const merged = [...bad].filter((t) => !unmerged.has(t));
        if (merged.length) { unmerged = new Set([...unmerged, ...merged]); continue; }
        // Already unmerged and still refused: leave those triangles out.
        const rest = kept.tris.length / 3 - bad.size;
        if (rest === 0 || leaveOuts === LOCAL_LEAVE_OUTS) break;
        leaveOuts++;
        refusedPieces.push({ reason: 'validator', detail: errors[0], faces: new Set([...bad].map((t) => kept.triFace[t])).size });
        const left: number[] = [];
        for (let t = 0; t < kept.tris.length / 3; t++) if (!bad.has(t)) left.push(t);
        kept = pieceSoup(kept, left);
        // A corner the left-out triangles held two sheets together at comes apart; what is left around them is open.
        splitCorners += splitVertexFans(kept, pair);
        open ||= hasBorder(kept);
        unmerged = new Set();
    }
    if (!mesh || errors.length) {
        return { ...base, ...pieceInfo(), status: 'refused', reason: 'validator', detail: errors[0], validatorErrors: errors.slice(0, 20) };
    }
    return {
        ...base, ...pieceInfo(), status: 'built', mesh, builtFaces: mesh.faces.size,
        flippedFaces, shellInverted: inverted > 0, open,
    };
}
