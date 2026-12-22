/**
 * ADR-123 D3 — a sheet read for folding: its panels, its creases, and the
 * creases around each interior vertex in ring order, as flat arrays the
 * solver works on for the length of a gesture.
 *
 * A **sheet** is a set of flat faces, connected across shared edges, that
 * is a topological disk, or a disk with holes: a panel
 * may have a hole in it, and panels may stand round a hole in the sheet. Every edge with a sheet face on both sides is a
 * **crease**; every other edge of a panel is on the sheet's boundary. An
 * **interior vertex** is one whose every edge (wires aside) is a crease:
 * the panels around it close up, and that closure is the constraint the
 * solver keeps (Tachi 2009, §2). A vertex on the boundary constrains
 * nothing. Round a hole in the sheet the panels must close up too, as a
 * rigid motion: turn and place ({@link FoldHoleLoop}).
 *
 * It reads the model through `kernelQuery()` only (the kernel-query boundary),
 * once, when the gesture starts. Positions are those at that moment: the
 * solver's angles are measured from them.
 *
 * @module
 */
import type { CreaseMark } from './CreaseMark';
import type { FaceRecord, KernelQuery } from '../half-edge/KernelQuery';
import { FOLD_PANEL_FLAT_REL, FOLD_SCALE_FLOOR } from '../math/tolerances/folding';
import { hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * The sign of a mountain's fold angle (see {@link FoldCrease.out}).
 * @internal
 */
export const MOUNTAIN_SIGN = 1;

/**
 * Why a set of faces is not a sheet the solver can fold.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldSheetRefusal =
    | 'empty'
    | 'unknown-face'
    | 'not-flat'
    | 'not-connected'
    | 'not-a-disk'
    | 'branching-edge'
    | 'curved-edge'
    | 'corrupt-ring';

/**
 * A crease: an edge with a panel on each side.
 * @internal
 */
export interface FoldCrease {
    /** The edge's canonical id. */
    readonly edgeId: string;
    /** Index of the vertex the edge starts at, and of the one it ends at. */
    readonly start: number;
    readonly end: number;
    /**
     * Panel on the edge's own side (`out`) and on its twin's side (`in`).
     * A crease's fold angle is the rotation of `in` relative to `out`
     * about the edge, start to end, right-handed. A face's loop runs
     * counter-clockwise about its normal, so `in` lies on the right of the
     * edge, start to end, seen from the front: a positive angle turns it
     * away from the front, which is a **mountain**, and a negative angle
     * is a valley ({@link MOUNTAIN_SIGN}).
     */
    readonly out: number;
    readonly in: number;
    /** The fold angle at read time, radians, signed as above. */
    readonly angle0: number;
    readonly mark?: CreaseMark;
    /**
     * ADR-123 phase 3: a diagonal of a bending panel, a crease to the
     * solver and no edge of the model (`BendPanels.ts`). Its `edgeId` is
     * {@link virtualCreaseId}'s, never an edge's.
     */
    readonly virtual?: true;
}

/**
 * One crease met at an interior vertex.
 * @internal
 */
export interface FoldRingEntry {
    readonly crease: number;
    /** +1 when the crease leaves the vertex start to end, −1 when end to start. */
    readonly dir: 1 | -1;
    /** The panel after this crease, going round the ring. */
    readonly after: number;
}

/**
 * The creases crossed going once round a hole in the
 * sheet, panel to panel. Crossing them in turn must bring the first panel
 * back onto itself, in turn and in place: six equations where a vertex's
 * loop has three, since the creases round a hole do not meet in a point
 * (Tachi's loop constraint).
 * @internal
 */
export interface FoldHoleLoop {
    /** The crossings in order; `dir` is +1 crossing from the crease's `out` panel to its `in`. */
    readonly entries: readonly FoldRingEntry[];
    /** A point of the loop at rest (where its placement is measured), 3 numbers. */
    readonly ref: readonly [number, number, number];
}

/**
 * One ring of a panel with a curved side, at rest: its points, 3 numbers
 * each, and for each point the sheet vertex it is (−1 for a point
 * sampled along a curved side).
 * @internal
 */
export interface PanelRing {
    readonly points: Float64Array;
    readonly vertex: Int32Array;
}

/**
 * A sheet, ready for the solver.
 * @internal
 */
export interface FoldSheet {
    readonly vertexIds: readonly string[];
    /** Rest positions, 3 per vertex. */
    readonly positions: Float64Array;
    readonly panelIds: readonly string[];
    /** Each panel's outline, as vertex indices. */
    readonly panelVertices: readonly (readonly number[])[];
    /** Each panel's holes, as vertex indices (most panels have none). */
    readonly panelHoles: readonly (readonly (readonly number[])[])[];
    /**
     * Each panel's curved sides (edge ids): a panel turns
     * rigidly, so each turns with it, its curve carried by the panel's motion.
     */
    readonly panelCurvedEdges: readonly (readonly string[])[];
    /**
     * A panel with a curved side as triangles at rest (9 numbers each, the
     * viewport's, `KernelQuery.faceTriangles`), for contact: its corners
     * alone do not give its shape. Null for a straight-sided panel.
     */
    readonly panelFill: readonly (Float64Array | null)[];
    /**
     * A panel with a curved side as its outline and holes with each
     * curved side sampled (`KernelQuery.edgePolyline`) at rest, for its
     * plate (`DenseSheet.ts`): outline first, then each hole. Null for a
     * straight-sided panel; absent from sheets made with no curved sides.
     */
    readonly panelRings?: readonly (readonly PanelRing[] | null)[];
    /** Each panel's unit normal at read time, 3 per panel. */
    readonly panelNormals: Float64Array;
    readonly creases: readonly FoldCrease[];
    /** Crease index by edge id. */
    readonly creaseByEdge: ReadonlyMap<string, number>;
    /** The interior vertices, as vertex indices. */
    readonly interior: readonly number[];
    /** For each interior vertex, its creases in ring order. */
    readonly rings: readonly (readonly FoldRingEntry[])[];
    /** The loops round the sheet's holes (holes inside one panel need none). */
    readonly holeLoops: readonly FoldHoleLoop[];
    /**
     * Size of the sheet: the length used to scale tolerances. The
     * diagonal of a square of the panels' area, which folding keeps: a
     * folded sheet's tolerances are those it had flat. (Its box shrinks
     * as it folds; read from that, a fold stopped where a contact
     * check's band ended read through it once the sheet was read back.)
     */
    readonly scale: number;
}

/**
 * The result of {@link readFoldSheet}.
 * @internal
 */
export type FoldSheetRead =
    | { ok: true; sheet: FoldSheet }
    | { ok: false; reason: FoldSheetRefusal; detail?: string };

const refuse = (reason: FoldSheetRefusal, detail?: string): FoldSheetRead => ({ ok: false, reason, detail });

/**
 * Read the sheet the faces `faceIds` make, or say why they are not one.
 * @internal
 */
export function readFoldSheet(q: KernelQuery, faceIds: readonly string[]): FoldSheetRead {
    const panelIds = [...new Set(faceIds)];
    if (panelIds.length === 0) return refuse('empty');
    const panelIndex = new Map<string, number>();
    panelIds.forEach((id, i) => panelIndex.set(id, i));

    const vertexIds: string[] = [];
    const vertexIndex = new Map<string, number>();
    const at = (id: string): number => {
        let i = vertexIndex.get(id);
        if (i === undefined) {
            i = vertexIds.length;
            vertexIndex.set(id, i);
            vertexIds.push(id);
        }
        return i;
    };

    const panelVertices: number[][] = [];
    const panelHoles: number[][][] = [];
    const panelNormals = new Float64Array(panelIds.length * 3);
    const edgeIds = new Set<string>();
    for (let p = 0; p < panelIds.length; p++) {
        const face = q.face(panelIds[p]);
        if (!face) return refuse('unknown-face', panelIds[p]);
        if (!face.normal || !(face.flat || ruledInPlane(q, face))) return refuse('not-flat', face.id);
        panelVertices.push(face.outline.map(at));
        panelHoles.push(face.holes.map((h) => h.map(at)));
        panelNormals.set(face.normal, p * 3);
        for (const e of face.edgeIds) edgeIds.add(e);
    }

    const positions = new Float64Array(vertexIds.length * 3);
    for (let i = 0; i < vertexIds.length; i++) {
        const p = q.position(vertexIds[i]);
        if (!p) return refuse('unknown-face', vertexIds[i]);
        positions.set(p, i * 3);
    }

    // Creases, and the edge graph between panels.
    const creases: FoldCrease[] = [];
    const creaseByEdge = new Map<string, number>();
    const adjacency: number[][] = panelIds.map(() => []);
    const boundary: { start: string; end: string; edgeId: string; panel: number }[] = [];
    const panelCurvedEdges: string[][] = panelIds.map(() => []);
    for (const edgeId of edgeIds) {
        const edge = q.edge(edgeId);
        if (!edge || edge.start === null) continue;
        const inSheet = edge.faceIds.filter((f) => panelIndex.has(f));
        if (edge.faceIds.length > 2) return refuse('branching-edge', edgeId);
        if (inSheet.length < 2) {
            // A side of the sheet, straight or curved: a
            // curved side turns with its panel.
            const panel = panelIndex.get(inSheet[0])!;
            boundary.push({ start: edge.start, end: edge.end, edgeId: edge.id, panel });
            if (edge.curve !== 'line') panelCurvedEdges[panel].push(edge.id);
            continue;
        }
        // A panel turns rigidly about a straight crease; a curved crease
        // bends the paper (curved-crease folding is not built).
        if (edge.curve !== 'line') return refuse('curved-edge', edgeId);
        const out = panelIndex.get(edge.faceIds[0])!;
        const inn = panelIndex.get(edge.faceIds[1])!;
        const start = vertexIndex.get(edge.start);
        const end = vertexIndex.get(edge.end);
        if (start === undefined || end === undefined) continue;
        const index = creases.length;
        creases.push({
            edgeId: edge.id,
            start,
            end,
            out,
            in: inn,
            angle0: foldAngleOf(positions, panelNormals, out, inn, start, end),
            ...(edge.crease ? { mark: edge.crease.degrees === undefined ? { kind: edge.crease.kind } : { kind: edge.crease.kind, angle: edge.crease.degrees } } : {}),
        });
        creaseByEdge.set(edge.id, index);
        adjacency[out].push(index);
        adjacency[inn].push(index);
    }

    // Connected, and a disk with holes: V − E + F − H = 2 − B for the
    // panels' own counts, H the holes inside panels (each panel with one
    // is a ring, not a disk) and B the boundary's cycles (one, a disk, and
    // one per hole).
    const seen = new Uint8Array(panelIds.length);
    const stack = [0];
    seen[0] = 1;
    let reached = 1;
    while (stack.length > 0) {
        const p = stack.pop()!;
        for (const c of adjacency[p]) {
            const other = creases[c].out === p ? creases[c].in : creases[c].out;
            if (seen[other]) continue;
            seen[other] = 1;
            reached++;
            stack.push(other);
        }
    }
    if (reached !== panelIds.length) return refuse('not-connected');
    const sides: BoundarySide[] = [];
    for (const b of boundary) {
        const a = vertexIndex.get(b.start), e = vertexIndex.get(b.end);
        if (a === undefined || e === undefined) continue;
        // Run each side as its panel's loop does: the panel on its left.
        const member = q.vertexRing(b.start)?.find((m) => m.edgeId === b.edgeId && m.to === b.end && (m.face === panelIds[b.panel] || m.twinFace === panelIds[b.panel]));
        const along = !member || member.face === panelIds[b.panel];
        sides.push(along ? { a, b: e, panel: b.panel } : { a: e, b: a, panel: b.panel });
    }
    const cycles = boundaryCycles(sides);
    if (!cycles) return refuse('not-a-disk', /* internal */ 'the sheet touches itself at a corner of its boundary');
    if (cycles.length === 0) return refuse('not-a-disk', /* internal */ 'a closed shell has no edge to fold from');
    const ringed = panelHoles.reduce((n, h) => n + h.length, 0);
    if (vertexIds.length - edgeIds.size + panelIds.length - ringed !== 2 - cycles.length) return refuse('not-a-disk');

    // Interior vertices: every edge a crease. Their creases in ring order.
    const interior: number[] = [];
    const rings: FoldRingEntry[][] = [];
    for (let v = 0; v < vertexIds.length; v++) {
        const ring = q.vertexRing(vertexIds[v]);
        if (!ring) return refuse('corrupt-ring', vertexIds[v]);
        const members = ring.filter((m) => !m.wire);
        if (members.length === 0 || !members.every((m) => creaseByEdge.has(m.edgeId))) continue;
        const entries: FoldRingEntry[] = [];
        for (let k = 0; k < members.length; k++) {
            const m = members[k];
            const next = members[(k + 1) % members.length];
            if (m.twinFace === null || m.twinFace !== next.face) return refuse('corrupt-ring', vertexIds[v]);
            const c = creaseByEdge.get(m.edgeId)!;
            entries.push({
                crease: c,
                dir: creases[c].start === v ? 1 : -1,
                after: panelIndex.get(m.twinFace)!,
            });
        }
        interior.push(v);
        rings.push(entries);
    }

    const holeLoops = loopsRoundHoles(cycles, creases, positions);
    if (!holeLoops) return refuse('not-a-disk', /* internal */ 'a hole\'s panels do not join round it');

    const panelFill = panelCurvedEdges.map((e, p) => (e.length ? q.faceTriangles(panelIds[p]) : null));
    const panelRings = panelCurvedEdges.map((e, p) => (e.length ? ringsOf(q, panelIds[p], e, positions, at) : null));
    return {
        ok: true,
        sheet: {
            vertexIds,
            positions,
            panelIds,
            panelVertices,
            panelHoles,
            panelCurvedEdges,
            panelFill,
            panelRings,
            panelNormals,
            creases,
            creaseByEdge,
            interior,
            rings,
            holeLoops,
            scale: sizeOf(positions, panelVertices, panelHoles, panelFill),
        },
    };
}

/** One side of the sheet's boundary, as its panel's loop runs: from `a` to `b`, on `panel`. */
interface BoundarySide { readonly a: number; readonly b: number; readonly panel: number }

/**
 * The cycles of the sheet's boundary, each in loop order; null when the
 * boundary passes a vertex twice (the sheet touches itself there).
 */
function boundaryCycles(sides: readonly BoundarySide[]): BoundarySide[][] | null {
    const from = new Map<number, BoundarySide>();
    for (const side of sides) {
        if (from.has(side.a)) return null;
        from.set(side.a, side);
    }
    const cycles: BoundarySide[][] = [];
    const done = new Set<number>();
    for (const start of from.keys()) {
        if (done.has(start)) continue;
        const cycle: BoundarySide[] = [];
        let v = start;
        while (!done.has(v)) {
            const side = from.get(v);
            if (!side) return null;
            done.add(v);
            cycle.push(side);
            v = side.b;
        }
        if (v !== start) return null;
        cycles.push(cycle);
    }
    return cycles;
}

/**
 * Panel `faceId`'s outline and holes with each of its `curved` sides
 * sampled at rest. A side is the edge between a loop's two vertices (one
 * vertex, for a closed curve), each edge used once.
 */
function ringsOf(q: KernelQuery, faceId: string, curved: readonly string[], positions: Float64Array, at: (id: string) => number): PanelRing[] {
    const face = q.face(faceId)!;
    const unused = new Set(curved);
    return [face.outline, ...face.holes].map((loop) => {
        const pts: number[] = [];
        const vertex: number[] = [];
        loop.forEach((a, k) => {
            const b = loop[(k + 1) % loop.length];
            const i = at(a);
            pts.push(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]);
            vertex.push(i);
            for (const id of unused) {
                const e = q.edge(id);
                if (!e) continue;
                const forward = e.start === a && e.end === b;
                if (!forward && !(e.start === b && e.end === a)) continue;
                const line = q.edgePolyline(id);
                if (!line) continue;
                unused.delete(id);
                const inner = line.slice(1, -1);
                for (const p of forward ? inner : inner.reverse()) { pts.push(p[0], p[1], p[2]); vertex.push(-1); }
                break;
            }
        });
        return { points: Float64Array.from(pts), vertex: Int32Array.from(vertex) };
    });
}

/**
 * The loops round the sheet's holes: going round each boundary cycle, the
 * creases crossed where the boundary passes from one panel to the next
 * (through the fan of panels at that vertex). Cycles that stay on one
 * panel (a hole in a panel, or a sheet of one panel) cross nothing and
 * need no loop; of the others, one is left out, since together they
 * bound the sheet and their loops add up to nothing. Null when a fan does
 * not join the two panels.
 */
function loopsRoundHoles(cycles: readonly BoundarySide[][], creases: readonly FoldCrease[], positions: Float64Array): FoldHoleLoop[] | null {
    const atVertex = new Map<number, number[]>();
    creases.forEach((c, i) => {
        for (const v of [c.start, c.end]) {
            const list = atVertex.get(v);
            if (list) list.push(i);
            else atVertex.set(v, [i]);
        }
    });
    const loops: { entries: FoldRingEntry[]; ref: [number, number, number]; low: number }[] = [];
    for (const cycle of cycles) {
        const entries: FoldRingEntry[] = [];
        let low = Infinity;
        for (let k = 0; k < cycle.length; k++) {
            const here = cycle[k], next = cycle[(k + 1) % cycle.length];
            low = Math.min(low, positions[here.a * 3]);
            if (here.panel === next.panel) continue;
            const path = fanPath(atVertex.get(here.b) ?? [], creases, here.panel, next.panel);
            if (!path) return null;
            entries.push(...path);
        }
        if (entries.length === 0) continue;
        const ref: [number, number, number] = [0, 0, 0];
        for (const e of entries) for (let a = 0; a < 3; a++) ref[a] += positions[creases[e.crease].start * 3 + a] / entries.length;
        loops.push({ entries, ref, low });
    }
    // Leave out the cycle reaching furthest (lowest x): the outline, on a
    // flat sheet.
    let outer = -1;
    loops.forEach((l, i) => { if (outer < 0 || l.low < loops[outer].low) outer = i; });
    return loops.filter((_, i) => i !== outer).map(({ entries, ref }) => ({ entries, ref }));
}

/** The creases crossed from panel `from` to panel `to` across the creases `at` one vertex (a fan): breadth first. */
function fanPath(at: readonly number[], creases: readonly FoldCrease[], from: number, to: number): FoldRingEntry[] | null {
    const via = new Map<number, { crease: number; prev: number }>();
    via.set(from, { crease: -1, prev: -1 });
    const queue = [from];
    while (queue.length) {
        const p = queue.shift()!;
        if (p === to) break;
        for (const i of at) {
            const c = creases[i];
            const q = c.out === p ? c.in : c.in === p ? c.out : -1;
            if (q < 0 || via.has(q)) continue;
            via.set(q, { crease: i, prev: p });
            queue.push(q);
        }
    }
    if (!via.has(to)) return null;
    const path: FoldRingEntry[] = [];
    for (let p = to; p !== from;) {
        const { crease, prev } = via.get(p)!;
        path.push({ crease, dir: creases[crease].out === prev ? 1 : -1, after: p });
        p = prev;
    }
    return path.reverse();
}

/**
 * Whether a `ruled` face with a curved side is flat
 * all the same: a ruled surface is swept between its two rails, so when
 * every edge of its boundary lies in the plane of its outline (within
 * {@link FOLD_PANEL_FLAT_REL} of its size) the surface does too. The
 * kernel reads such a face as curved (`isEffectivelyPlanar` asks for
 * straight rails).
 */
function ruledInPlane(q: KernelQuery, face: FaceRecord): boolean {
    if (face.surface !== 'ruled' || !face.normal) return false;
    const n = face.normal;
    const points: (readonly number[])[] = [];
    for (const e of face.edgeIds) {
        const line = q.edgePolyline(e);
        if (!line) return false;
        points.push(...line);
    }
    if (points.length === 0) return false;
    const o = points[0];
    let size = 0, off = 0;
    for (const p of points) {
        size = Math.max(size, hypot3(p[0] - o[0], p[1] - o[1], p[2] - o[2]));
        off = Math.max(off, Math.abs(n[0] * (p[0] - o[0]) + n[1] * (p[1] - o[1]) + n[2] * (p[2] - o[2])));
    }
    return off <= FOLD_PANEL_FLAT_REL * Math.max(size, FOLD_SCALE_FLOOR);
}

/** The diagonal of the positions' bounding box (at least `FOLD_SCALE_FLOOR`). */
function sizeOf(
    positions: Float64Array,
    panelVertices: readonly (readonly number[])[],
    panelHoles: readonly (readonly (readonly number[])[])[],
    panelFill: readonly (Float64Array | null)[],
): number {
    let area = 0;
    panelVertices.forEach((loop, k) => {
        const fill = panelFill[k];
        if (fill) {
            for (let i = 0; i + 9 <= fill.length; i += 9) area += triangleArea(fill, i);
            return;
        }
        area += loopArea(positions, loop);
        for (const hole of panelHoles[k] ?? []) area -= loopArea(positions, hole);
    });
    return Math.max(Math.sqrt(2 * Math.max(area, 0)), FOLD_SCALE_FLOOR);
}

/** The area a flat loop of vertex indices encloses (Newell's method). */
function loopArea(positions: Float64Array, loop: readonly number[]): number {
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < loop.length; i++) {
        const a = loop[i] * 3, b = loop[(i + 1) % loop.length] * 3;
        x += (positions[a + 1] - positions[b + 1]) * (positions[a + 2] + positions[b + 2]);
        y += (positions[a + 2] - positions[b + 2]) * (positions[a] + positions[b]);
        z += (positions[a] - positions[b]) * (positions[a + 1] + positions[b + 1]);
    }
    return hypot3(x, y, z) / 2;
}

/** The area of the triangle at `i` of `t` (9 numbers). */
function triangleArea(t: Float64Array, i: number): number {
    const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2];
    const vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
    return hypot3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

/** Unit direction from vertex `a` to vertex `b`. */
function direction(positions: Float64Array, a: number, b: number): [number, number, number] {
    const x = positions[b * 3] - positions[a * 3];
    const y = positions[b * 3 + 1] - positions[a * 3 + 1];
    const z = positions[b * 3 + 2] - positions[a * 3 + 2];
    const l = hypot3(x, y, z) || 1;
    return [x / l, y / l, z / l];
}

/**
 * The signed fold angle at a crease: the rotation taking `out`'s normal to
 * `in`'s about the edge, start to end. Exact for a rigid fold, since
 * `in`'s normal turns with it about that axis.
 */
function foldAngleOf(positions: Float64Array, normals: Float64Array, out: number, inn: number, start: number, end: number): number {
    const [ax, ay, az] = direction(positions, start, end);
    const ox = normals[out * 3], oy = normals[out * 3 + 1], oz = normals[out * 3 + 2];
    const ix = normals[inn * 3], iy = normals[inn * 3 + 1], iz = normals[inn * 3 + 2];
    const cx = oy * iz - oz * iy, cy = oz * ix - ox * iz, cz = ox * iy - oy * ix;
    return libm.atan2(ax * cx + ay * cy + az * cz, ox * ix + oy * iy + oz * iz);
}
