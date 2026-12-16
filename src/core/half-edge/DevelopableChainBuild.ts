/**
 * ADR-031 §6 — build a rail pair's chain (`math/DevelopableChain.ts`) as
 * adjacent faces sharing the ruling edges (decision, 2026-10-17:
 * "Chain of faces", no chain face kind).
 *
 * The chain is a free open strip, built from fresh vertices the way
 * `makeTangentDevelopableFaceBezier` builds its one face: every edge is
 * minted here, every face loop and the outside loop are threaded by hand,
 * and the vertex rings are written from that threading at the end. Rails
 * are cut at the ruling ends into their de Casteljau pieces, so each rail
 * edge carries its piece of the drawn curve exactly; shared rulings are
 * straight edges with a face on each side.
 *
 * Each face carries the kind its piece is exact on:
 *
 * - a strip: `planar`, `developable-bezier`, `tangent-developable` or
 *   `ruled` (`ChainStrip.kind`), its rails the loop's own two Bezier
 *   half-edges (rail A forward, rail B backward — ADR-002's ruled walk);
 * - a fan: the cone of lines from its apex, `trimmed-rail` with a point
 *   rail, or `planar` (`RevolvePoleFaces.poleFaceSurface`, the surface the
 *   exact Revolve's tips already carry and the command seam re-derives).
 *
 * Lazy: only the Developable Brush's chunk reaches this module.
 * @internal
 */
import { newEntityId } from './EntityId';
import type { BezierCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { FaceSurface } from './FaceSurface';
import { poleFaceSurface } from './RevolvePoleFaces';
import { writeRingAroundFaces } from './VertexRing';
import type { ChainDecomposition, ChainPiece } from '../math/DevelopableChain';
import { newFace } from './KernelJournal';

/**
 * What the Brush made: the faces in chain order, and each one's piece.
 * @internal
 */
export interface BuiltChain {
    faces: Face[];
    pieces: ChainPiece[];
}

/** One rail's junction vertices, by parameter, and the edges between them. */
interface RailCut {
    params: number[];
    vertices: Vertex[];
    /** `edges[i]` runs `vertices[i] → vertices[i + 1]` along the rail. */
    edges: HalfEdge[];
}

function sortedUnique(values: number[]): number[] {
    const out: number[] = [];
    for (const x of [...values].sort((a, b) => a - b)) if (out.length === 0 || x !== out[out.length - 1]) out.push(x);
    return out;
}

/**
 * Cut a rail at the chain's junctions: one vertex per junction (at the
 * piece's exact end point) and one Bezier edge per piece of rail.
 */
function cutRail(mesh: HalfEdgeMesh, params: number[], pieceAt: (a: number, b: number) => BezierCurve): RailCut {
    const curves: BezierCurve[] = [];
    for (let i = 0; i + 1 < params.length; i++) curves.push(pieceAt(params[i], params[i + 1]));
    const vertices: Vertex[] = [mesh.addVertex(curves[0].controls[0].clone())];
    for (const c of curves) vertices.push(mesh.addVertex(c.controls[3].clone()));
    const edges = curves.map((piece, i) => {
        // Adjacent pieces share their end point exactly (the decomposition
        // snaps them to one junction point), and so share the vertex.
        const [, c1, c2] = piece.controls;
        const c: BezierCurve = { ...piece, controls: [vertices[i].position.clone(), c1, c2, vertices[i + 1].position.clone()] };
        return mesh.createHalfEdgePair(vertices[i], vertices[i + 1], c).h1;
    });
    return { params, vertices, edges };
}

/** Thread `loop` as a closed cycle (every member's `next` / `prev`). */
function thread(loop: HalfEdge[], face: Face | null): void {
    for (let i = 0; i < loop.length; i++) {
        const h = loop[i];
        const n = loop[(i + 1) % loop.length];
        h.next = n;
        n.prev = h;
        h.face = face;
    }
}

/**
 * Build `chain` between two fresh rails drawn as `railA` / `railB`.
 * Returns `null`, after building nothing, for a chain of no pieces; throws
 * when a piece's face cannot carry its kind (a caller inside a snapshot
 * command rolls back).
 * @internal
 */
export function buildDevelopableChain(mesh: HalfEdgeMesh, chain: ChainDecomposition): BuiltChain | null {
    const pieces = chain.pieces;
    if (pieces.length === 0) return null;

    // The junctions on each rail, and which piece of rail lies between.
    const uParams: number[] = [];
    const wParams: number[] = [];
    const curveOnA = new Map<string, BezierCurve>();
    const curveOnB = new Map<string, BezierCurve>();
    const key = (a: number, b: number) => `${a}:${b}`;
    for (const p of pieces) {
        if (p.type === 'strip') {
            uParams.push(p.u0, p.u1);
            wParams.push(p.w0, p.w1);
            curveOnA.set(key(p.u0, p.u1), p.railA);
            curveOnB.set(key(p.w0, p.w1), p.railB);
        } else if (p.apexOn === 'B') {
            uParams.push(p.from, p.to);
            wParams.push(p.apex);
            curveOnA.set(key(p.from, p.to), p.base);
        } else {
            wParams.push(p.from, p.to);
            uParams.push(p.apex);
            curveOnB.set(key(p.from, p.to), p.base);
        }
    }
    const piece = (m: Map<string, BezierCurve>, rail: string) => (a: number, b: number): BezierCurve => {
        const c = m.get(key(a, b));
        if (!c) throw new Error(`buildDevelopableChain: no piece of rail ${rail} over [${a}, ${b}]`);
        return { type: 'bezier-cubic', controls: [c.controls[0].clone(), c.controls[1].clone(), c.controls[2].clone(), c.controls[3].clone()] };
    };
    const A = cutRail(mesh, sortedUnique(uParams), piece(curveOnA, 'A'));
    const B = cutRail(mesh, sortedUnique(wParams), piece(curveOnB, 'B'));
    const vA = (u: number) => A.vertices[A.params.indexOf(u)];
    const vB = (w: number) => B.vertices[B.params.indexOf(w)];
    const eA = (u: number) => A.edges[A.params.indexOf(u)];
    const eB = (w: number) => B.edges[B.params.indexOf(w)];

    // The rulings: the start ruling B(0) → A(0), then each piece's end
    // ruling, A side → B side; the next piece starts on its twin.
    const ruling = (from: Vertex, to: Vertex) => mesh.createHalfEdgePair(from, to).h1;
    const startRuling = ruling(B.vertices[0], A.vertices[0]);
    let start = startRuling;
    const faces: Face[] = [];
    let endRuling: HalfEdge = startRuling;
    for (const p of pieces) {
        let loop: HalfEdge[];
        if (p.type === 'strip') {
            endRuling = ruling(vA(p.u1), vB(p.w1));
            loop = [eA(p.u0), endRuling, eB(p.w0).twin!, start];
        } else if (p.apexOn === 'B') {
            endRuling = ruling(vA(p.to), vB(p.apex));
            loop = [eA(p.from), endRuling, start];
        } else {
            endRuling = ruling(vA(p.apex), vB(p.to));
            loop = [eB(p.from).twin!, start, endRuling];
        }
        const face: Face = newFace({ id: newEntityId(), outerLoop: loop[0], innerLoops: [], surface: { kind: 'planar' } });
        mesh.faces.set(face.id, face);
        thread(loop, face);
        faces.push(face);
        start = endRuling.twin!;
    }
    // The outside loop: the start ruling's twin, rail B forward, the end
    // ruling's twin, rail A backward.
    const outside: HalfEdge[] = [
        startRuling.twin!,
        ...B.edges,
        endRuling.twin!,
        ...A.edges.slice().reverse().map((h) => h.twin!),
    ];
    thread(outside, null);
    for (const h of [...A.edges, ...B.edges, startRuling]) {
        h.twin!.vertex.halfEdge ??= h;
    }
    for (const f of faces) for (const h of loopOf(f)) h.twin!.vertex.halfEdge ??= h;

    // Each face's surface, now that its loop is in place.
    faces.forEach((face, i) => {
        face.surface = surfaceOf(mesh, face, pieces[i]);
    });
    for (const f of faces) mesh.indexFace(f);
    writeRingAroundFaces(faces, mesh.loopWalkBound()); // ADR-109: the rings from the threading
    return { faces, pieces };
}

function loopOf(face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    const root = face.outerLoop;
    for (let h = root; h && out.length < 8; h = h.next) {
        out.push(h);
        if (h.next === root) break;
    }
    return out;
}

/** The surface a built piece's face carries. */
function surfaceOf(mesh: HalfEdgeMesh, face: Face, p: ChainPiece): FaceSurface {
    if (p.type === 'fan') {
        if (p.pieceClass === 'plane') return { kind: 'planar' };
        const s = poleFaceSurface(mesh, face);
        if (!s) throw new Error('buildDevelopableChain: a cone piece has no surface the kernel can carry');
        return s;
    }
    const [railA, , railBBack] = loopOf(face);
    switch (p.kind) {
        case 'planar': return { kind: 'planar' };
        case 'developable-bezier': return { kind: 'developable-bezier', railA, railB: railBBack };
        case 'ruled': return { kind: 'ruled', railA, railB: railBBack };
        case 'tangent-developable': {
            const td = p.tangent!;
            const c = td.directrix.controls;
            return {
                kind: 'tangent-developable',
                directrix: { type: 'bezier-cubic', controls: [c[0].clone(), c[1].clone(), c[2].clone(), c[3].clone()] },
                rulingRange: [td.sRange[0], td.sRange[1]],
            };
        }
    }
}
