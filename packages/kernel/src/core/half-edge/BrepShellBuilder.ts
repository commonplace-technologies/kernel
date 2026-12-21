/**
 * A shell built from a B-rep's own topology: its vertices, its edges
 * (each with its curve) and its faces (each with its surface and its
 * loops of edge uses). Faces that share an edge share its twin pair, so
 * a closed B-rep comes in closed (decision 2026-10-18, "Sew and
 * trim": the `.3dm` import's joined NURBS faces, ADR-035 Phase 5).
 *
 * This is the route a reader of a B-rep format takes when the file
 * states the topology (openNURBS, STEP, Parasolid): nothing is found by
 * distance, so nothing is sewn by guess. The caller says which edges
 * each face uses and in which direction; this builder checks that the
 * table describes an oriented 2-manifold with boundary before it touches
 * the mesh, then threads the face loops and the boundary loops and
 * writes the vertex rings from that threading (ADR-109,
 * `writeRingAroundFaces`).
 *
 * Refused, typed, with the mesh untouched:
 * - an index out of range, an edge from a vertex to itself that is not
 *   a whole circle or ellipse, an edge no face uses (a wire: not this
 *   builder's job);
 * - a half-edge used twice (two faces running an edge the same way, or
 *   one face twice): the table is not oriented, or more than two faces
 *   meet on an edge;
 * - a loop whose uses do not run end to end;
 * - an opening that passes through one vertex twice (its boundary loop
 *   is ambiguous there);
 * - a vertex whose faces form more than one fan (a pinch:
 *   ADR-110 ruling 5 keeps such parts apart, and the stored ring holds one fan,
 *   ADR-108 D8);
 * - a trim curve on a use whose face is not a `trimmed-patch`;
 * - a face asked to be ruled whose one loop is not two curved rails
 *   apart and two straight edges between them;
 * - a face asked to be a cone tip whose one loop is not one curved rim
 *   and two straight edges.
 *
 * A face may ask to be ruled (`ruled`, ADR-131 D4: a cylinder's or a
 * cone's wall from a STEP file): its surface is read off its loop once
 * the half-edges exist (`makeQuadRuledSurface`), as an extruded
 * circle's wall is. Its two straight uses may be one edge run both ways
 * (the closed band's seam), its rails whole circles on one vertex each.
 *
 * A face may ask to be a cone tip (`tip`, ADR-131 D4: a cone's point
 * from a STEP file): its loop is a rim and two straight edges to the
 * apex, which may be one seam run both ways round a whole circle, and its
 * surface is the cone of lines from the apex to the rim, read off the
 * threaded loop (`poleFaceSurface`), as a revolved cone's tip is.
 *
 * A `trimmed-patch` face (a region of a NURBS surface bounded by its
 * loops, "Sew and trim" part 2) may give each use its trim curve
 * (`BrepEdgeUse.paramTrim`, ADR-006 addendum); the half-edge of that use
 * carries it.
 *
 * What it does not check is geometry: that each curve ends at its
 * vertices, that a face's edges lie on its surface, that a planar face
 * is flat. The caller validates the result (`validateMesh`).
 * @internal
 */
import { newEntityId } from './EntityId';
import type { Vector3 } from '../math/linear';
import { LINE_CURVE, type EdgeCurve } from './EdgeCurve';
import { makeQuadRuledSurface, type FaceSurface } from './FaceSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import type { ParametricTrimCurve } from './ParametricTrim';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { writeRingAlongLoop, writeRingAroundFaces } from './VertexRing';
import { newFace } from './KernelJournal';
import { cloneRecognized, type RecognizedSurface } from './RecognizedSurface';
import { poleFaceSurface } from './RevolvePoleFaces';
import { setEdgeTolerance } from './ToleranceOps';
import { tightenEdges } from './ToleranceTighten';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { selfLoopSenseIsAnchored } from './EdgeTessellation';
import { storeSelfLoopSense, storeSenseAsRead } from './SelfLoopSense';
import type { FaceSource } from './FaceSource';

/**
 * One use of an edge in a face loop: the edge's index, and whether the
 * loop runs it from `to` to `from`.
 * @internal
 */
export interface BrepEdgeUse {
    edge: number;
    reversed: boolean;
    /**
     * The use's run along its face's surface, in the surface's own
     * `(u, v)`, running as the use does (ADR-006 addendum: openNURBS'
     * trim curve, OpenCascade's pcurve). Only on a `trimmed-patch` face.
     */
    paramTrim?: ParametricTrimCurve;
}

/**
 * The topology and geometry of a shell to build.
 * @internal
 */
export interface BrepShellSpec {
    vertices: readonly Vector3[];
    /**
     * Each edge runs `from` → `to`; its curve (a straight line when left
     * out) is shared by both halves. A whole circle or ellipse (`from` ===
     * `to`) is walked along its parameter by its `from` → `to` half, unless
     * a hole fixes its walk (`selfLoopSenseIsAnchored`). `tol`: an imported edge's tolerance
     * (ADR-126 D2), on both halves.
     */
    edges: readonly { from: number; to: number; curve?: EdgeCurve; tol?: number }[];
    /**
     * Each face's surface and loops, the outer loop first. A loop runs
     * counter-clockwise about the face's normal (an inner loop
     * clockwise), as every face loop in the kernel does.
     */
    faces: readonly {
        surface: FaceSurface;
        loops: readonly (readonly BrepEdgeUse[])[];
        /** Ruled between its loop's two curved edges (`surface` is then not read): see the module comment. */
        ruled?: boolean;
        /** A cone tip (`surface` is then not read): see the module comment. */
        tip?: boolean;
        /** ADR-134 D5: the cylinder or cone the source names as its surface, kept on the face. */
        recognized?: RecognizedSurface;
        /** Where the face's surface came from (`FaceSource.ts`), kept on the face; its gap in meters. */
        source?: FaceSource;
    }[];
}

/** A whole circle or ellipse: the one curve an edge from a vertex to itself may have. */
function closesOnItself(c: EdgeCurve | undefined): boolean {
    return !!c && (c.type === 'arc' || c.type === 'ellipse')
        && Math.abs(Math.abs(c.sweepAngle) - 2 * Math.PI) <= TOLERANCES.retagFullCircleSweep;
}

/** Straight: neither an arc, an ellipse nor a curve of any other kind. */
const isStraight = (c: EdgeCurve | undefined): boolean => !c || c.type === 'line';

/**
 * Why a shell was not built.
 * @internal
 */
export type BrepShellRefusalReason =
    | 'bad-index'
    | 'degenerate-edge'
    | 'unused-edge'
    | 'half-edge-used-twice'
    | 'loop-not-closed'
    | 'pinched-opening'
    | 'pinched-vertex'
    | 'trim-off-trimmed-face'
    | 'not-a-ruled-quad'
    | 'not-a-cone-tip';

/**
 * A refusal: the mesh is left as it was.
 * @internal
 */
export interface BrepShellRefusal {
    reason: BrepShellRefusalReason;
    detail: string;
}

/**
 * What was built.
 * @internal
 */
export interface BrepShellBuilt {
    faces: Face[];
    vertices: Vertex[];
    /** Every edge has a face on both sides. */
    closed: boolean;
}

/**
 * Build the shell `spec` describes into `mesh`, beside whatever the mesh
 * already holds (it shares nothing with it). See the module comment for
 * what is refused. O(edges + uses).
 * @internal
 */
export function buildBrepShell(mesh: HalfEdgeMesh, spec: BrepShellSpec): BrepShellBuilt | BrepShellRefusal {
    const nv = spec.vertices.length, ne = spec.edges.length;
    // Half-edge 2e runs from → to, 2e + 1 to → from.
    const origin = (h: number) => (h & 1 ? spec.edges[h >> 1].to : spec.edges[h >> 1].from);
    const dest = (h: number) => (h & 1 ? spec.edges[h >> 1].from : spec.edges[h >> 1].to);
    const twin = (h: number) => h ^ 1;

    for (let e = 0; e < ne; e++) {
        const { from, to } = spec.edges[e];
        if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to >= 0 && from < nv && to < nv)) {
            return { reason: 'bad-index', detail: /* internal */ `edge ${e} names a vertex that does not exist` };
        }
        if (from === to && !closesOnItself(spec.edges[e].curve)) return { reason: 'degenerate-edge', detail: /* internal */ `edge ${e} runs from a vertex to itself` };
    }

    // The face loops, as half-edge indices; each half-edge used at most once.
    const faceOf = new Int32Array(2 * ne).fill(-1);
    const next = new Int32Array(2 * ne).fill(-1);
    const trimOf = new Map<number, ParametricTrimCurve>();
    const loops: number[][][] = [];
    for (let f = 0; f < spec.faces.length; f++) {
        const face = spec.faces[f];
        if (face.loops.length === 0) return { reason: 'loop-not-closed', detail: /* internal */ `face ${f} has no loop` };
        const fl: number[][] = [];
        for (const loop of face.loops) {
            // One edge only when it closes on itself (a disc's circle).
            const single = loop.length === 1 && Number.isInteger(loop[0].edge) && loop[0].edge >= 0 && loop[0].edge < ne
                && spec.edges[loop[0].edge].from === spec.edges[loop[0].edge].to;
            if (loop.length < 2 && !single) return { reason: 'loop-not-closed', detail: /* internal */ `face ${f} has a loop of ${loop.length} edge` };
            const hs: number[] = [];
            for (const u of loop) {
                if (!(Number.isInteger(u.edge) && u.edge >= 0 && u.edge < ne)) return { reason: 'bad-index', detail: /* internal */ `face ${f} uses an edge that does not exist` };
                const h = 2 * u.edge + (u.reversed ? 1 : 0);
                if (faceOf[h] !== -1) return { reason: 'half-edge-used-twice', detail: /* internal */ `edge ${u.edge} is run the same way twice (faces ${faceOf[h]} and ${f})` };
                if (u.paramTrim && face.surface.kind !== 'trimmed-patch') return { reason: 'trim-off-trimmed-face', detail: /* internal */ `face ${f} gives a trim curve but is not a trimmed-patch` };
                faceOf[h] = f;
                if (u.paramTrim) trimOf.set(h, u.paramTrim);
                hs.push(h);
            }
            for (let i = 0; i < hs.length; i++) {
                const a = hs[i], b = hs[(i + 1) % hs.length];
                if (dest(a) !== origin(b)) return { reason: 'loop-not-closed', detail: /* internal */ `face ${f}: edge ${a >> 1} does not end where edge ${b >> 1} starts` };
                next[a] = b;
            }
            fl.push(hs);
        }
        if (face.ruled) {
            const l = face.loops[0];
            const curved = l.map((u) => !isStraight(spec.edges[u.edge].curve));
            const quad = face.loops.length === 1 && l.length === 4
                && ((curved[0] && curved[2] && !curved[1] && !curved[3]) || (curved[1] && curved[3] && !curved[0] && !curved[2]));
            if (!quad) return { reason: 'not-a-ruled-quad', detail: /* internal */ `face ${f} is to be ruled but its loop is not two rails and two straight edges` };
        }
        if (face.tip) {
            const l = face.loops[0];
            const tip = face.loops.length === 1 && l.length === 3 && l.filter((u) => !isStraight(spec.edges[u.edge].curve)).length === 1;
            if (!tip) return { reason: 'not-a-cone-tip', detail: /* internal */ `face ${f} is to be a cone tip but its loop is not a rim and two straight edges` };
        }
        loops.push(fl);
    }

    // The boundary loops: an unused half-edge goes on along the one unused half-edge leaving its end.
    const freeOut = new Map<number, number[]>();
    for (let h = 0; h < 2 * ne; h++) {
        if (faceOf[h] !== -1) continue;
        if (faceOf[twin(h)] === -1) return { reason: 'unused-edge', detail: /* internal */ `edge ${h >> 1} has no face on either side` };
        const v = origin(h);
        const list = freeOut.get(v);
        if (list) list.push(h); else freeOut.set(v, [h]);
    }
    for (const [v, out] of freeOut) {
        if (out.length > 1) return { reason: 'pinched-opening', detail: /* internal */ `an opening passes through vertex ${v} ${out.length} times` };
    }
    for (let h = 0; h < 2 * ne; h++) {
        if (faceOf[h] !== -1) continue;
        next[h] = freeOut.get(dest(h))![0];
    }

    // Each vertex's ring (h → next(twin h)) is one cycle through all its outgoing half-edges.
    const outgoing = new Map<number, number[]>();
    for (let h = 0; h < 2 * ne; h++) {
        const v = origin(h);
        const list = outgoing.get(v);
        if (list) list.push(h); else outgoing.set(v, [h]);
    }
    for (const [v, out] of outgoing) {
        let h = out[0], steps = 0;
        do { h = next[twin(h)]; steps++; } while (h !== out[0] && steps <= out.length);
        if (steps !== out.length) return { reason: 'pinched-vertex', detail: /* internal */ `the faces at vertex ${v} form more than one fan` };
    }

    // Build.
    // Only the vertices an edge reaches: a vertex on no edge is left out.
    const verts: Vertex[] = spec.vertices.map((p, i) => (outgoing.has(i) ? mesh.addVertex(p.clone()) : (null as unknown as Vertex)));
    const hes: HalfEdge[] = new Array(2 * ne);
    spec.edges.forEach((e, i) => {
        const { h1, h2 } = mesh.createHalfEdgePair(verts[e.from], verts[e.to], e.curve ?? LINE_CURVE);
        if (e.tol !== undefined) setEdgeTolerance(h1, e.tol);
        hes[2 * i] = h1;
        hes[2 * i + 1] = h2;
    });
    const faces: Face[] = spec.faces.map((f, fi) => {
        const face: Face = newFace({ id: newEntityId(), outerLoop: hes[loops[fi][0][0]], innerLoops: loops[fi].slice(1).map((l) => hes[l[0]]), surface: f.ruled || f.tip ? { kind: 'planar' } : f.surface, ...(f.recognized ? { recognized: cloneRecognized(f.recognized) } : {}), ...(f.source ? { source: { ...f.source } } : {}) });
        return face;
    });
    for (let h = 0; h < 2 * ne; h++) {
        const he = hes[h];
        he.next = hes[next[h]];
        hes[next[h]].prev = he;
        he.face = faceOf[h] === -1 ? null : faces[faceOf[h]];
        const trim = trimOf.get(h);
        if (trim) he.paramTrim = trim;
    }
    for (const [v, out] of outgoing) {
        // A face-bound outgoing half-edge, when there is one.
        verts[v].halfEdge = hes[out.find((h) => faceOf[h] !== -1) ?? out[0]];
    }
    // A whole circle's walk is the table's (its forward half walks its parameter), not the one its faces suggest; a rim topology anchors keeps the kernel's reading.
    spec.edges.forEach((e, i) => { const h = hes[2 * i]; if (e.from === e.to && (h.curve.type === 'arc' || h.curve.type === 'ellipse') && !selfLoopSenseIsAnchored(h)) storeSelfLoopSense(h, hes[2 * i + 1]); });
    // A ruled face's rails are its own half-edges: read once they are threaded.
    spec.faces.forEach((f, fi) => { if (f.ruled) faces[fi].surface = makeQuadRuledSurface(loops[fi][0].map((h) => hes[h])); });
    for (const face of faces) mesh.faces.set(face.id, face);
    const bound = mesh.loopWalkBound();
    writeRingAroundFaces(faces, bound);
    const seen = new Uint8Array(2 * ne);
    for (let h = 0; h < 2 * ne; h++) {
        if (faceOf[h] !== -1 || seen[h]) continue;
        for (let x = h; !seen[x]; x = next[x]) seen[x] = 1;
        writeRingAlongLoop(hes[h], bound);
    }
    // A cone tip's surface is read off its threaded rim and apex (left planar, for the validator's rule 24 to refuse, when it cannot be: the import's `trialShell` asks for it).
    spec.faces.forEach((f, fi) => { if (f.tip) faces[fi].surface = poleFaceSurface(mesh, faces[fi]) ?? faces[fi].surface; });
    for (const face of faces) mesh.indexFace(face);
    // ADR-126 D9 H2: an edge already on its faces, or whose ends are and
    // whose curve can be solved again between them, is exact (D5); the rest
    // stay tolerant. Keyed by the spec's edge: an import builds a shell twice.
    if (spec.edges.some((e) => e.tol !== undefined)) {
        tightenEdges(mesh, hes.filter((h, i) => i % 2 === 0 && h.tol !== undefined), scaleFor(spec.vertices), new Map(spec.edges.map((e, i) => [hes[2 * i], e])));
    }
    // Curve sense: each whole circle stores the walk it settled to (the table's, or the kernel's for an anchored rim).
    spec.edges.forEach((e, i) => { if (e.from === e.to) storeSenseAsRead(hes[2 * i]); });
    return { faces, vertices: verts.filter((v) => v !== null), closed: freeOut.size === 0 };
}

/**
 * Is the result a refusal?
 * @internal
 */
export function isBrepShellRefusal(r: BrepShellBuilt | BrepShellRefusal): r is BrepShellRefusal {
    return 'reason' in r;
}
