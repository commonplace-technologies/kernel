/**
 * A wall on a sheet of developable pieces joined along their edges (a
 * Developable Brush chain, the courses Fit Courses lays): Thicken for
 * paper, when the paper is in several pieces.
 *
 * Each piece offsets EXACTLY along its own normals: `S + d·N` is again a
 * developable, the piece's rows lifted by `d` (`offsetRailPair`, ADR-108
 * K4 `trim-rim` rails, by value). Where two pieces meet smoothly (the
 * Brush's pieces share a ruling, with one tangent plane along it) their
 * normals agree along the edge, so the two offsets meet along one edge
 * too, and the copy is the sheet's own topology: one copy vertex per
 * vertex, one copy edge per edge, one copy face per piece.
 *
 * Except at the apex of a cone piece (a fan of rulings from one point of
 * a rail): the normals there turn with the rulings, so the apex lifted is
 * a curve, `P + d·N(u)` (the cone's apex row lifted). The copy of the
 * apex is a run of such curves, one per cone piece, and over each the
 * wall is the cone of normals from the apex, `P + t·N(u)`, `t ∈ [0, d]`:
 * a three-sided face, by value. On the cone's inner side the offset folds
 * over itself next to the apex at any thickness: refused, saying so.
 *
 * The wall over a boundary edge is as on a lone sheet: over a rail edge
 * the rail pair between the edge's row and the same row lifted, over a
 * ruling the flat quad between the ruling and its copy.
 *
 * The originals stay where they are and keep their ids (ADR-101 D4); a
 * curved piece is held by value afterwards (`trimmed-rail`, ADR-043), as
 * on a lone sheet. Refused, saying why: two pieces meeting at a crease
 * (their offsets would need a miter), a cone's apex inside the sheet, a
 * piece the kernel does not hold as a rail pair, an edge that is not on a
 * row or a ruling, and a wall past the tightest bend.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { reverseFaceWindingByComponent } from './FaceWinding';
import { makeQuadRuledSurface } from './FaceSurface';
import { newEntityId } from './EntityId';
import { newFace } from './KernelJournal';
import { setOutgoing, threadLoops } from './LinkSplice';
import { edgeStoresRadialRing } from './RadialRingCore';
import { writeRingAroundFaces } from './VertexRing';
import { developableRailsOf, railRowOf, railsFacingLoop, railValue } from './DevelopableSheetOffset';
import { sliceRowEdge } from './RowEdge';
import { TOLERANCES } from '../math/KernelTolerances';
import {
    cloneRailPair, offsetRailPairOrRefusal, projectToRailPair, railIsPoint, railPairNormal, railPairPoint,
    railPairScale, railPoint, type RailPairValue, type RailTrimRim,
} from '../math/RailPairSurface';
import type { PlaneMoveVertex } from './PlaneResolve';

/**
 * Why a wall on joined developable pieces is refused: the short sentence
 * for the footer, and what a person reads after `Offset: `.
 * @internal
 */
export class JoinedSheetWallRefusal extends Error {
    readonly short: string;
    constructor(short: string, message: string) {
        super(message);
        this.short = short;
        this.name = 'JoinedSheetWallRefusal';
    }
}

/** One selected piece: its surface facing its loop, and how its edges lie on it. */
interface Piece {
    face: Face;
    rails: RailPairValue;
    /** Per outer-loop half-edge, in walk order. */
    edges: PieceEdge[];
}

/** A half-edge of a piece: its ends' `(u, v)`, and the row it runs on (`null`: a ruling). */
interface PieceEdge {
    h: HalfEdge;
    start: [number, number];
    end: [number, number];
    row: 0 | 1 | null;
}

/** Which rail of `rails` is one point (a cone's apex), if any. */
function apexRow(rails: RailPairValue): 0 | 1 | null {
    return railIsPoint(rails.railA) ? 0 : railIsPoint(rails.railB) ? 1 : null;
}

/** The size of a piece, for its bands. */
const scaleOf = (rails: RailPairValue): number => railPairScale(rails);

/**
 * The surface of a piece by value, facing its outer loop: a developable
 * held by its edges or a directrix, a `trimmed-rail` piece's own, or a
 * flat or ruled piece read off its loop (two rail edges with a ruling at
 * each end, or one rail edge and two rulings to an apex). `null` when it
 * is none of these.
 */
function pieceRails(mesh: HalfEdgeMesh, face: Face): RailPairValue | null {
    const s = face.surface;
    if (face.innerLoops.length > 0) return null;
    if (s.kind === 'developable-bezier' || s.kind === 'tangent-developable') return developableRailsOf(mesh, face);
    if (s.kind === 'trimmed-rail') return railsFacingLoop(mesh, face, cloneRailPair(s.rails));
    if (s.kind !== 'planar' && s.kind !== 'ruled') return null;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (loop.some((h) => !h.twin)) return null;
    const line = (h: HalfEdge) => h.curve.type === 'line';
    /** `h`'s curve walked from its start to its end. */
    const along = (h: HalfEdge) => {
        const c = railValue(h.curve, false);
        if (!c) return null;
        const start = h.twin!.vertex.position;
        return railPoint(c, 0).distanceTo(start) <= railPoint(c, 1).distanceTo(start) ? c : railValue(h.curve, true);
    };
    if (loop.length === 4) {
        const k = loop.findIndex((h, i) => !line(h) && line(loop[(i + 1) % 4]) && !line(loop[(i + 2) % 4]) && line(loop[(i + 3) % 4]));
        if (k < 0) return null;
        const railA = along(loop[k]);
        // Rail B is walked back by the loop: taken from its end, so its
        // `u = 0` pairs with rail A's.
        const b = loop[(k + 2) % 4];
        const back = along(b.twin!);
        return railA && back ? railsFacingLoop(mesh, face, { railA, railB: back }) : null;
    }
    if (loop.length === 3) {
        const k = loop.findIndex((h, i) => !line(h) && line(loop[(i + 1) % 3]) && line(loop[(i + 2) % 3]));
        if (k < 0) return null;
        const railA = along(loop[k]);
        const apex = loop[(k + 1) % 3].vertex.position;
        return railA ? railsFacingLoop(mesh, face, { railA, railB: { type: 'segment', a: apex.clone(), b: apex.clone() } }) : null;
    }
    return null;
}

/** The band two points of one sheet are one point within. */
function bandOf(rails: RailPairValue): number {
    return 100 * TOLERANCES.railSurfaceIncidenceRel * scaleOf(rails);
}

/**
 * How `face`'s edges lie on `rails`: each end's `(u, v)` and each edge's
 * row, an apex end taking its ruling's `u`. `null` when an edge is on
 * neither a row nor a ruling.
 */
function pieceEdges(mesh: HalfEdgeMesh, face: Face, rails: RailPairValue): PieceEdge[] | null {
    const apex = apexRow(rails);
    const band = bandOf(rails);
    const apexPoint = apex === null ? null : railPoint(apex === 0 ? rails.railA : rails.railB, 0);
    const at = (p: Vector3): [number, number] | 'apex' => {
        if (apexPoint && p.distanceTo(apexPoint) <= band) return 'apex';
        const q = projectToRailPair(rails, p);
        return [q.u, q.v];
    };
    const out: PieceEdge[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        const a = at(h.twin!.vertex.position), b = at(h.vertex.position);
        if (h.curve.type === 'line') {
            // A ruling: both ends at one `u`, an apex end at its other end's.
            if (a === 'apex' && b === 'apex') return null;
            const start: [number, number] = a === 'apex' ? [(b as [number, number])[0], apex!] : a;
            const end: [number, number] = b === 'apex' ? [start[0], apex!] : b;
            // Along the ruling at its start's `u` (a chord across the piece
            // is not: its copy would not be straight).
            if (railPairPoint(rails, start[0], end[1]).distanceTo(h.vertex.position) > band) return null;
            out.push({ h, start, end, row: null });
            continue;
        }
        const row = railRowOf(mesh, h, rails);
        if (row === null || a === 'apex' || b === 'apex') return null;
        out.push({ h, start: [a[0], row], end: [b[0], row], row });
    }
    return out;
}

/** The selected faces in groups joined along edges (each a sheet of pieces). */
function joinedGroups(faces: readonly Face[]): Face[][] {
    const selected = new Set(faces);
    const seen = new Set<Face>();
    const groups: Face[][] = [];
    for (const f of faces) {
        if (seen.has(f)) continue;
        const group: Face[] = [];
        const stack = [f];
        seen.add(f);
        while (stack.length > 0) {
            const g = stack.pop()!;
            group.push(g);
            let h = g.outerLoop;
            for (let i = 0; h && i < 1 << 16; i++) {
                const across = h.twin?.face;
                if (across && selected.has(across) && !seen.has(across)) { seen.add(across); stack.push(across); }
                h = h.next;
                if (h === g.outerLoop) break;
            }
        }
        groups.push(group);
    }
    return groups;
}

/**
 * The checks a wall on joined developable pieces makes before any
 * thickness is known: every face a piece, every edge either free or
 * between two selected pieces, and the pieces meeting smoothly. Returns
 * the pieces; throws {@link JoinedSheetWallRefusal}.
 * @internal
 */
export function planJoinedSheetWall(mesh: HalfEdgeMesh, faces: readonly Face[]): { pieces: Piece[]; moves: PlaneMoveVertex[] } {
    const selected = new Set(faces);
    const pieces: Piece[] = [];
    for (const face of faces) {
        for (const h of mesh.getFaceHalfEdges(face, 'all')) {
            if (!h.twin || edgeStoresRadialRing(h) || (h.twin.face && !selected.has(h.twin.face))) {
                throw new JoinedSheetWallRefusal('Joined to unselected faces.',
                    'a sheet of curved paper pieces takes a wall when the whole sheet is selected: select every piece of it.');
            }
        }
        const rails = pieceRails(mesh, face);
        const edges = rails ? pieceEdges(mesh, face, rails) : null;
        if (!rails || !edges) {
            throw new JoinedSheetWallRefusal('A piece is not paper the wall can follow.',
                'every piece of the sheet must be a curved paper piece (or a flat one between its rails) whose edges run '
                + 'along its rails and rulings; one of these is not.');
        }
        // Paper: a twisted piece has no exact offset (its normal turns along its rulings).
        const probe = TOLERANCES.flatPatternProbeRel * scaleOf(rails);
        if (offsetRailPairOrRefusal(rails, probe, TOLERANCES.railSurfaceIncidenceRel * scaleOf(rails), { throughApex: true }) === 'not-developable') {
            throw new JoinedSheetWallRefusal('A piece is twisted.',
                'a piece of the sheet is twisted, not paper: its normal turns along its lines, so it has no exact offset to make a wall of.');
        }
        pieces.push({ face, rails, edges });
    }
    // Each corner's copy moves along its normal (for the preview).
    const moved = new Set<Vertex>();
    const moves: PlaneMoveVertex[] = [];
    for (const p of pieces) {
        for (const e of p.edges) {
            for (const [v, uv] of [[e.h.twin!.vertex, e.start], [e.h.vertex, e.end]] as const) {
                if (moved.has(v)) continue;
                moved.add(v);
                moves.push({ vertex: v, origin: v.position.clone(), rate: normalAt(p.rails, uv[0], uv[1]) });
            }
        }
    }
    // Smooth where the pieces meet: one normal at each end of a shared edge.
    for (const p of pieces) {
        for (const e of p.edges) {
            const across = e.h.twin!.face;
            if (!across) continue;
            const q = pieces.find((x) => x.face === across)!;
            const other = q.edges.find((x) => x.h === e.h.twin)!;
            // The twin runs the other way: its end is this edge's start.
            const pairs: Array<[[number, number], [number, number], RailPairValue, RailPairValue]> = [
                [e.start, other.end, p.rails, q.rails], [e.end, other.start, p.rails, q.rails],
            ];
            for (const [a, b, ra, rb] of pairs) {
                const na = normalAt(ra, a[0], a[1]), nb = normalAt(rb, b[0], b[1]);
                if (na.dot(nb) < 1 - TOLERANCES.normalParallelism) {
                    throw new JoinedSheetWallRefusal('Pieces meet at a crease.',
                        'two pieces of the sheet meet at a crease, not smoothly, so their offsets would have to be mitered '
                        + 'along it; a wall follows pieces that meet smoothly, as a Developable Brush builds them.');
                }
            }
        }
    }
    return { pieces, moves };
}

/** The normal of `rails` at `(u, v)`; at an apex, its ruling's. */
function normalAt(rails: RailPairValue, u: number, v: number): Vector3 {
    const n = railPairNormal(rails, u, v);
    return n.lengthSq() > 0 ? n : railPairNormal(rails, u, 0.5);
}

/** A row of `rails` (`0`: rail A) at offset `d`, by value. */
function row(rails: RailPairValue, v: 0 | 1, d: number): RailTrimRim {
    return { type: 'trim-rim', host: cloneRailPair(rails), uvCurve: { type: 'uv-line', start: [0, v], end: [1, v] }, offset: d };
}

/** The piece's offset at `d`, or the reason there is none. */
function liftPiece(p: Piece, d: number): RailPairValue {
    const tol = TOLERANCES.railSurfaceIncidenceRel * scaleOf(p.rails);
    const r = offsetRailPairOrRefusal(p.rails, d, tol, { throughApex: true });
    if (typeof r !== 'string' && r.railA.type === 'trim-rim' && r.railB.type === 'trim-rim') return r;
    if (r === 'past-focal' && apexRow(p.rails) !== null) {
        throw new JoinedSheetWallRefusal('The wall would fold at a cone\'s point.',
            'on this side of the sheet a cone piece\'s offset folds over itself next to the point its rulings meet at, '
            + 'at any thickness. Make the wall on the other side of the sheet.');
    }
    if (r === 'past-focal') {
        throw new JoinedSheetWallRefusal('The wall is too thick.',
            `the wall is too thick: at ${Math.abs(d)} its far side would fold over itself where the sheet bends tightest.`);
    }
    throw new JoinedSheetWallRefusal('A piece cannot be offset.', `a piece of the sheet cannot be offset exactly (${typeof r === 'string' ? r : 'not rows'}).`);
}

/** A copy point of an original vertex, as one piece sees it. */
interface CopyPoint {
    at: Vector3;
    vertex?: Vertex;
}

/**
 * Build the wall of joined pieces at `distance`: the pieces where they
 * are (their ids kept), the copy at `distance` along their normals, and
 * the walls round the sheet's boundary. Every check runs before the mesh
 * changes. Returns the copies (in the order of `faces`) and the walls.
 * @throws {JoinedSheetWallRefusal}
 * @internal
 */
export function buildJoinedSheetWall(mesh: HalfEdgeMesh, faces: readonly Face[], distance: number): { copies: Face[]; rims: Face[] } {
    const copyOf = new Map<Face, Face>();
    const rims: Face[] = [];
    for (const group of joinedGroups(faces)) {
        const built = buildGroup(mesh, group, distance);
        group.forEach((f, i) => copyOf.set(f, built.copies[i]));
        rims.push(...built.rims);
    }
    return { copies: faces.map((f) => copyOf.get(f)!), rims };
}

function buildGroup(mesh: HalfEdgeMesh, group: Face[], d: number): { copies: Face[]; rims: Face[] } {
    const { pieces } = planJoinedSheetWall(mesh, group);
    const lifted = pieces.map((p) => liftPiece(p, d));

    // ── Where everything goes (nothing changes yet) ─────────────────
    // Each piece's copy point at each end of each edge; points of one
    // original vertex within the band are one copy vertex.
    const points = new Map<Vertex, CopyPoint[]>();
    const band = Math.max(...pieces.map((p) => bandOf(p.rails)));
    const pointOf = (v: Vertex, at: Vector3): CopyPoint => {
        const list = points.get(v) ?? [];
        points.set(v, list);
        const hit = list.find((c) => c.at.distanceTo(at) <= band);
        if (hit) return hit;
        const c: CopyPoint = { at };
        list.push(c);
        return c;
    };
    const ends = pieces.map((p, i) => p.edges.map((e) => ({
        start: pointOf(e.h.twin!.vertex, railPairPoint(lifted[i], e.start[0], e.start[1])),
        end: pointOf(e.h.vertex, railPairPoint(lifted[i], e.end[0], e.end[1])),
    })));
    const apexes = new Set<Vertex>();
    for (const [v, list] of points) {
        if (list.length === 1) continue;
        const onApex = pieces.some((p) => {
            const a = apexRow(p.rails);
            return a !== null && railPoint(a === 0 ? p.rails.railA : p.rails.railB, 0).distanceTo(v.position) <= bandOf(p.rails);
        });
        if (!onApex) {
            throw new JoinedSheetWallRefusal('Pieces meet at a crease.',
                'two pieces of the sheet meet at a crease, not smoothly, so their offsets would have to be mitered along it.');
        }
        apexes.add(v);
    }
    // The sheet's boundary: one free edge in and one out at each of its vertices.
    const inOut = new Map<Vertex, { into: number; out: number }>();
    for (const p of pieces) for (const e of p.edges) {
        if (e.h.twin!.face) continue;
        const a = inOut.get(e.h.vertex) ?? { into: 0, out: 0 };
        a.into++;
        inOut.set(e.h.vertex, a);
        const b = inOut.get(e.h.twin!.vertex) ?? { into: 0, out: 0 };
        b.out++;
        inOut.set(e.h.twin!.vertex, b);
    }
    for (const c of inOut.values()) {
        if (c.into !== 1 || c.out !== 1) {
            throw new JoinedSheetWallRefusal('The sheet touches itself at a corner.',
                'the sheet meets itself at a corner, so the wall there has no one side to follow.');
        }
    }
    for (const v of apexes) {
        if (!inOut.has(v)) {
            throw new JoinedSheetWallRefusal('A cone\'s point is inside the sheet.',
                'the point a cone piece\'s rulings meet at is inside the sheet, not on its edge; its offset would be a ring with no wall to close it.');
        }
    }

    // ── Build ───────────────────────────────────────────────────────
    const vertexOf = (c: CopyPoint): Vertex => (c.vertex ??= mesh.addVertex(c.at.clone()));
    const pairs = new Map<string, HalfEdge>();
    /** The half-edge `x → y`, made with `curve` (running `x → y`) if there is none. */
    const link = (x: Vertex, y: Vertex, curve: () => EdgeCurve | undefined): HalfEdge => {
        const there = pairs.get(`${x.id}|${y.id}`);
        if (there) return there;
        const back = pairs.get(`${y.id}|${x.id}`);
        if (back) return back.twin!;
        const c = curve();
        const { h1 } = c ? mesh.createHalfEdgePair(x, y, c) : mesh.createHalfEdgePair(x, y);
        pairs.set(`${x.id}|${y.id}`, h1);
        return h1;
    };
    const slice = (rail: RailTrimRim, u0: number, u1: number): RailTrimRim => {
        const s = sliceRowEdge(rail, u0, u1);
        if (!s) throw new JoinedSheetWallRefusal('A piece cannot be offset.', 'a row of a piece could not be cut.');
        return s;
    };
    const liftedRow = (i: number, v: 0 | 1): RailTrimRim => (v === 0 ? lifted[i].railA : lifted[i].railB) as RailTrimRim;
    const newFaces: Face[] = [];
    const copyLoops: HalfEdge[][] = [];
    /** Each piece of an apex's lifted run, walked as its piece's loop walks it. */
    const apexRuns: Array<{ apex: Vertex; edge: HalfEdge }> = [];
    pieces.forEach((p, i) => {
        // The copy walked as the piece is (then turned below).
        const walk: HalfEdge[] = [];
        p.edges.forEach((e, k) => {
            const at = ends[i][k];
            const x = vertexOf(at.start), y = vertexOf(at.end);
            walk.push(link(x, y, () => e.row === null ? undefined : slice(liftedRow(i, e.row), e.start[0], e.end[0])));
            // At an apex the next edge's copy starts elsewhere on the apex's lifted row.
            const nk = (k + 1) % p.edges.length;
            const next = ends[i][nk].start;
            if (next !== at.end) {
                const a = apexRow(p.rails)!;
                const u0 = e.end[0], u1 = p.edges[nk].start[0];
                const h = link(y, vertexOf(next), () => slice(liftedRow(i, a), u0, u1));
                walk.push(h);
                apexRuns.push({ apex: e.h.vertex, edge: h });
            }
        });
        copyLoops.push(walk.slice().reverse().map((h) => h.twin!));
    });
    const copies: Face[] = pieces.map((p, i) => {
        const copy = newFace({
            id: newEntityId(),
            outerLoop: copyLoops[i][0],
            innerLoops: [],
            surface: { kind: 'planar' },
            ...(p.face.semanticType !== undefined ? { semanticType: p.face.semanticType } : {}),
            ...(p.face.color !== undefined ? { color: p.face.color } : {}),
            ...(p.face.kind !== undefined ? { kind: p.face.kind } : {}),
        });
        mesh.faces.set(copy.id, copy);
        threadLoops([copyLoops[i]], copy);
        return copy;
    });
    newFaces.push(...copies);

    // The walls: over each free edge `a → b`, the loop `b → a`, `a → a′`,
    // `a′ → b′`, `b′ → b` (the copy uses `b′ → a′`).
    const rims: Face[] = [];
    const rimSurface = new Map<Face, RailPairValue | null>();
    pieces.forEach((p, i) => p.edges.forEach((e, k) => {
        if (e.h.twin!.face) return;
        const a = e.h.twin!.vertex, b = e.h.vertex;
        const a1 = vertexOf(ends[i][k].start), b1 = vertexOf(ends[i][k].end);
        const loop = [e.h.twin!, link(a, a1, () => undefined), link(a1, b1, () => undefined), link(b1, b, () => undefined)];
        const rim = newFace({ id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: { kind: 'planar' } });
        mesh.faces.set(rim.id, rim);
        threadLoops([loop], rim);
        rims.push(rim);
        rimSurface.set(rim, e.row === null ? null : {
            railA: slice(row(p.rails, e.row, 0), e.start[0], e.end[0]),
            railB: slice(liftedRow(i, e.row), e.start[0], e.end[0]),
        });
    }));
    // Over each piece of an apex's lifted run `c → c′`: the cone of normals
    // from the apex, `c → c′`, `c′ → P`, `P → c`.
    for (const { apex, edge } of apexRuns) {
        const c = edge.twin!.vertex, c1 = edge.vertex;
        const loop = [edge, link(c1, apex, () => undefined), link(apex, c, () => undefined)];
        const tri = newFace({ id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: { kind: 'planar' } });
        mesh.faces.set(tri.id, tri);
        threadLoops([loop], tri);
        rims.push(tri);
        rimSurface.set(tri, { railA: { ...(edge.curve as RailTrimRim) }, railB: { type: 'segment', a: apex.position.clone(), b: apex.position.clone() } });
    }
    newFaces.push(...rims);
    const all = [...group, ...newFaces];
    for (const f of all) for (const h of mesh.getFaceHalfEdges(f, 'outer')) setOutgoing(h.twin!.vertex, h);

    // Built so far the pieces face away from the copy; in front of them
    // (`d > 0`) the wall is on their near side, so the whole shell turns.
    if (d > 0) reverseFaceWindingByComponent(all);

    // ── Surfaces, each facing its loop ──────────────────────────────
    const facing = (f: Face, rails: RailPairValue): RailPairValue => {
        const r = railsFacingLoop(mesh, f, rails);
        if (!r) throw new JoinedSheetWallRefusal('The wall could not be built.', 'a face of the wall has no side to face.');
        return r;
    };
    pieces.forEach((p, i) => {
        const flat = p.face.surface.kind === 'planar';
        if (!flat) p.face.surface = { kind: 'trimmed-rail', rails: facing(p.face, p.rails), sourceKind: sourceKindOf(p.face) };
        copies[i].surface = flat ? { kind: 'planar' }
            : { kind: 'trimmed-rail', rails: facing(copies[i], lifted[i]), sourceKind: sourceKindOf(p.face) };
    });
    for (const rim of rims) {
        const rails = rimSurface.get(rim);
        rim.surface = rails ? { kind: 'trimmed-rail', rails: facing(rim, rails), sourceKind: 'ruled' }
            : makeQuadRuledSurface(mesh.getFaceEdges(rim, 'outer'));
    }
    for (const f of newFaces) mesh.indexFace(f);
    for (const f of group) mesh.reindexFace(f);
    writeRingAroundFaces(all, mesh.loopWalkBound());
    return { copies, rims };
}

/** What a curved piece held by value records it was made as. */
function sourceKindOf(face: Face): 'ruled' | 'developable-bezier' {
    const s = face.surface;
    return s.kind === 'trimmed-rail' ? s.sourceKind : s.kind === 'ruled' ? 'ruled' : 'developable-bezier';
}
