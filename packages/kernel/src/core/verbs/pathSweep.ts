/**
 * ADR-029 Phase S1 — "Sweep along path" path sweep: operand resolution and the
 * one-step commit, store-free. Moved here from
 * a host component, which re-exports it and keeps the
 * app's imprint-on-commit wrapper. The core verb (`pathSweepVerb.ts`), the
 * "pick the profile" state and the Offset tool's face turn all commit
 * through {@link sweepPathStep}.
 *
 * The merged kernel op `sweepProfileAlongPath` (ADR-029 S1) is the
 * geometry; this module owns no geometry math. Sweep along path is a selection-driven invocation, not a palette
 * tool and not a transform modifier.
 * @internal
 */

import { say, sentences } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import type { HalfEdge, HalfEdgeMesh, Face, Vertex } from '../half-edge/HalfEdgeMesh';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { SweepPlacement } from '../half-edge/SweepExact';
import type { CornerFill } from '../half-edge/SweepShortRuns';
import { kernelPart } from '../kernelPart';
import { edgeOf } from '../half-edge/RadialRingCore';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadMadeShellUnion, madeShellUnion } from './madeShellUnion';

/**
 * ADR-108 Layer 4 — what to change when a sweep crosses itself (the path
 * turns or doubles back closer than the profile is wide).
 * @internal
 */
export const SWEEP_SELF_CROSSING_HINT = sentencesAtLoad(say('self-crossing.hint#sweep'));

/**
 * The undo entry's name, in the app and headlessly.
 * @internal
 */
export const PATH_SWEEP_NAME = sentencesAtLoad(say('step.sweep-along-path'));

/**
 * The sweep kernel is off first paint. Every entry point awaits
 * {@link loadPathSweep} before it commits.
 */
let sweepKernel: typeof import('../half-edge/Sweep') | null = null;

/**
 * Load the sweep kernel (once). Resolves immediately after the first time.
 * @internal
 */
export const loadPathSweep = kernelPart('path-sweep', () => {
    // The self-crossing check and the imprint on commit (ADR-108) start
    // loading too, but the sweep does not wait for them: a commit made
    // before they land is checked when they do (imprint on commit).
    void loadCommitImprint().catch(() => undefined);
    // A sweep past a turn tighter than its profile is built in pieces and
    // united by the exact Boolean engine before it commits.
    return Promise.all([import('../half-edge/Sweep'), loadMadeShellUnion()]).then(([m]) => { sweepKernel = m; });
});

/**
 * The resolved Sweep along path operands: the profile face and the ORDERED path
 * half-edge chain (head-to-tail, each edge's destination is the next edge's
 * origin) that {@link sweepProfileAlongPath} consumes.
 * @internal
 */
export interface PathSweepOperands {
    profileFace: Face;
    /** Ordered forward path half-edges (head-to-tail). */
    pathHalfEdges: HalfEdge[];
    /** Half-edge ids of the source path wire, BOTH twins — for cleanup. */
    pathEdgeIds: string[];
    /**
     * Vertex ids of the source path wire (the walk vertices). After the sweep
     * consumes the path EDGES, any of these left isolated (degree-0) are
     * cleaned up too, so no orphan "dust" vertices remain in the model — see
     * {@link sweepPathStep}.
     */
    pathVertexIds: string[];
}

/**
 * Resolve the ambient selection to a single open wire chain, returning the
 * profile vertices in walk order plus the ordered forward path half-edges.
 *
 * **Lifted from the revolve tool**
 * (ADR-028 R2, a host tool) — the same open-wire-chain
 * recognition (free edges, exactly two degree-1 endpoints, every interior
 * vertex degree-2, connected, deterministic lower-id start), but it also
 * returns the ORDERED path HALF-EDGES (`findHalfEdge(walk[i], walk[i+1])`)
 * because `sweepProfileAlongPath` consumes a directed path chain, not a vertex
 * list. The wire edges must be FREE (no face on either side) — a face-bounded
 * edge in the selection disqualifies it (the profile face's own boundary edges
 * are face-bound, so they never get mistaken for the path).
 *
 * @returns the path chain (ordered half-edges + both-twin ids for cleanup) or
 *   `null` when the selection isn't a single open wire chain.
 * @internal
 */
export function resolveOpenPathChainFromSelection(
    mesh: HalfEdgeMesh,
    selection: Set<string>,
): { pathHalfEdges: HalfEdge[]; pathEdgeIds: string[]; pathVertexIds: string[] } | null {
    if (selection.size === 0) return null;

    // 1. Collect the selected wire edges as undirected edges, keyed by the
    //    canonical (lower-id) half-edge so a twin-id and a direct-id selection
    //    of the same edge don't double-count. Records both endpoints + BOTH
    //    half-edge ids (cleanup needs every leftover wire half-edge gone).
    const edges = new Map<string, { a: Vertex; b: Vertex }>();
    const edgeIds = new Set<string>();
    for (const id of selection) {
        const he = mesh.halfEdges.get(id);
        if (!he) continue; // a face / vertex / inst:<id> id — not a wire edge
        const twin = he.twin;
        // A face-bounded edge is NOT part of the free path wire.
        if (he.face !== null || (twin && twin.face !== null)) continue;
        const origin = twin ? twin.vertex : null;
        const dest = he.vertex;
        if (!origin) continue; // wire edges always have a twin
        const key = edgeOf(he).id; // one key per edge (ADR-110 phase 2)
        if (!edges.has(key)) edges.set(key, { a: origin, b: dest });
        edgeIds.add(he.id);
        if (twin) edgeIds.add(twin.id);
    }
    if (edges.size === 0) return null;

    // 2. Build vertex → incident-edge adjacency over just these edges.
    const adjacency = new Map<string, { vert: Vertex; neighbors: Vertex[] }>();
    const note = (v: Vertex, other: Vertex) => {
        let entry = adjacency.get(v.id);
        if (!entry) {
            entry = { vert: v, neighbors: [] };
            adjacency.set(v.id, entry);
        }
        entry.neighbors.push(other);
    };
    for (const { a, b } of edges.values()) {
        if (a.id === b.id) return null; // degenerate self-edge
        note(a, b);
        note(b, a);
    }

    // 3. A simple open polyline has edges = vertices − 1, exactly two degree-1
    //    endpoints, and every other vertex degree-2. Rejects loops, branches,
    //    and multi-chain selections before the walk.
    if (edges.size !== adjacency.size - 1) return null;
    const endpoints: Vertex[] = [];
    for (const entry of adjacency.values()) {
        const deg = entry.neighbors.length;
        if (deg === 1) endpoints.push(entry.vert);
        else if (deg !== 2) return null; // a fork — not a simple chain
    }
    if (endpoints.length !== 2) return null;

    // 4. Walk end-to-end from the lower-id endpoint (deterministic), following
    //    the unique unvisited neighbor each step.
    const walk: Vertex[] = [];
    const visited = new Set<string>();
    let current: Vertex =
        endpoints[0].id < endpoints[1].id ? endpoints[0] : endpoints[1];
    let prevId: string | null = null;
    for (let guard = 0; guard <= adjacency.size; guard++) {
        if (visited.has(current.id)) return null; // cycle — not simple
        visited.add(current.id);
        walk.push(current);
        const entry = adjacency.get(current.id);
        if (!entry) return null;
        const next = entry.neighbors.find((n) => n.id !== prevId);
        if (!next || (next.id === prevId && entry.neighbors.length === 1)) break;
        if (next.id === prevId) return null; // parallel edges — not simple
        prevId = current.id;
        current = next;
    }
    if (walk.length !== adjacency.size) return null; // disconnected

    // 5. Resolve the ORDERED forward path half-edges from the walk.
    //    `findHalfEdge(from, to)` returns the half-edge directed from→to, so
    //    `findHalfEdge(walk[i], walk[i+1])` is exactly the i-th forward path
    //    edge (head-to-tail). Any gap means the walk and the topology
    //    disagree — bail rather than feed a broken chain to the kernel.
    const pathHalfEdges: HalfEdge[] = [];
    for (let i = 0; i < walk.length - 1; i++) {
        const he = mesh.findHalfEdge(walk[i], walk[i + 1]);
        if (!he) return null;
        pathHalfEdges.push(he);
    }
    if (pathHalfEdges.length === 0) return null;

    return {
        pathHalfEdges,
        pathEdgeIds: [...edgeIds],
        pathVertexIds: walk.map((v) => v.id),
    };
}

/**
 * Resolve the full Sweep along path operand pair — a profile FACE plus the ordered
 * path wire — from the ambient selection.
 *
 * The selection must contain **exactly one face** (the profile) AND an open
 * wire chain (the path), per {@link resolveOpenPathChainFromSelection}. The
 * face's own boundary edges are face-bound, so they are never mistaken for the
 * path wire (the path resolver only accepts FREE edges). A selection with no
 * face, more than one face, or no path wire returns `null` — the caller then
 * surfaces a discoverability hint rather than guessing.
 *
 * @returns the `{ profileFace, pathHalfEdges, pathEdgeIds }` operands, or
 *   `null` when the selection isn't a clean (one profile face + one open path)
 *   pair.
 * @internal
 */
export function resolvePathSweepOperands(
    mesh: HalfEdgeMesh,
    selection: Set<string>,
): PathSweepOperands | null {
    // Exactly one selected face is the profile.
    let profileFace: Face | null = null;
    for (const id of selection) {
        const face = mesh.faces.get(id);
        if (!face) continue;
        if (profileFace) return null; // more than one face — ambiguous profile
        profileFace = face;
    }
    if (!profileFace) return null;

    const path = resolveOpenPathChainFromSelection(mesh, selection);
    if (!path) return null;

    return {
        profileFace,
        pathHalfEdges: path.pathHalfEdges,
        pathEdgeIds: path.pathEdgeIds,
        pathVertexIds: path.pathVertexIds,
    };
}

/**
 * The closed run of loose edges `run` (half-edge ids, both halves of each
 * edge) as an ordered loop, head to tail, or null when it does not close
 * into one loop.
 * @internal
 */
export function closedLooseRun(mesh: HalfEdgeMesh, run: readonly string[]): HalfEdge[] | null {
    const ids = new Set(run);
    const first = run.map((id) => mesh.halfEdges.get(id)).find((h): h is HalfEdge => !!h && isLooseEdge(h));
    if (!first) return null;
    const loop: HalfEdge[] = [first];
    const used = new Set([first.id, first.twin!.id]);
    let at = first;
    for (let guard = 0; guard < ids.size; guard++) {
        const v = at.vertex;
        if (v === first.twin!.vertex && loop.length > 1) break;
        const on = [...ids].map((id) => mesh.halfEdges.get(id)).find(
            (h): h is HalfEdge => !!h && !used.has(h.id) && h.twin!.vertex === v,
        );
        if (!on) return null;
        used.add(on.id);
        used.add(on.twin!.id);
        loop.push(on);
        at = on;
    }
    const closes = loop[loop.length - 1].vertex === first.twin!.vertex;
    return closes && used.size === ids.size ? loop : null;
}

/** Is `h` a loose edge: no face on either side? */
function isLooseEdge(h: HalfEdge): boolean {
    return h.face === null && !!h.twin && h.twin.face === null;
}

/**
 * One face and a run of loose edges, open or closed, selected together
 * (either half of each edge, corners allowed): the face and the run (both
 * halves of each edge) — what Sweep sweeps the face along with the path
 * already picked. `null` for anything else.
 * @internal
 */
export function facePathSelection(
    mesh: HalfEdgeMesh,
    selection: ReadonlySet<string>,
): { face: Face; run: string[] } | null {
    let face: Face | null = null;
    const run = new Set<string>();
    for (const id of selection) {
        const f = mesh.faces.get(id);
        if (f) {
            if (face) return null;
            face = f;
            continue;
        }
        const h = mesh.halfEdges.get(id);
        if (h && isLooseEdge(h)) {
            run.add(h.id);
            run.add(h.twin!.id);
            continue;
        }
        if (!mesh.vertices.has(id)) return null;
    }
    if (!face || run.size === 0) return null;
    const ids = [...run];
    if (!resolveOpenPathChainFromSelection(mesh, run) && !closedLooseRun(mesh, ids)) return null;
    return { face, run: ids };
}

/**
 * What {@link sweepPathStep} did.
 * @internal
 */
export interface PathSweepStepResult {
    /** `true` if the sweep committed; `false` if it was rejected (mesh unchanged). */
    committed: boolean;
    /** The sweep was built in pieces and made one solid by the exact union, so it crosses nothing of its own. */
    united?: boolean;
    /** The undo step, when it committed (the imprint's subject). */
    command?: SnapshotCommand;
    /**
     * Why it did not commit: the kernel's rejection message, or a generic
     * line when the step was refused for another reason (the gate).
     */
    error?: string;
}

/**
 * Unite the closed shells a sweep made (`before`: the face ids before
 * it), when it made more than one; throws, refusing the sweep, where the
 * union cannot be made exactly.
 */
function uniteSweptPieces(mesh: HalfEdgeMesh, before: ReadonlySet<string>, fills: readonly CornerFill[] = []): boolean {
    const ops = madeShellUnion();
    const made = new Set([...mesh.faces.keys()].filter((id) => !before.has(id)));
    const shells = ops.madeClosedShells(mesh, made);
    if (shells.length < 2) return false;
    const united = ops.uniteMadeShells(mesh, shells, fills);
    if (united.ok) return true;
    throw Object.assign(new Error(sentences(say('sweep.self-crossing-not-united'))), {
        reason: 'unsupported-geometry',
        cause: united.detail,
    });
}

/**
 * Commit a Sweep along path sweep as ONE {@link SnapshotCommand}: run
 * `sweepProfileAlongPath`, then consume the source path wire, so undo
 * restores the path and a rejected sweep rolls everything back.
 *
 * The source path wire is CONSUMED (inside the same command, right after the
 * sweep reads it), echoing how the revolve tool
 * consumes its profile wire: the kernel builds the swept solid from the
 * profile's positions and never touches the path's topology, so the original
 * path edges would otherwise survive as orphan free wires threaded through the
 * model. Any path vertex left isolated by that edge deletion is cleaned up too
 * (no orphan "dust").
 *
 * No imprint runs here: the caller runs the imprint-on-commit post-step
 * (the verb through `runVerb`'s `imprint`, the app through
 * imprint on commit) with {@link SWEEP_SELF_CROSSING_HINT}. The kernel must
 * be loaded ({@link loadPathSweep}).
 * @internal
 */
export function sweepPathStep(
    mesh: HalfEdgeMesh,
    operands: PathSweepOperands,
    commandManager: CommandExecutor,
    options?: { frameMode?: 'translation'; placed?: SweepPlacement | 'as-drawn' },
): PathSweepStepResult {
    const { profileFace, pathHalfEdges, pathEdgeIds, pathVertexIds } = operands;
    const kernel = sweepKernel;
    if (!kernel) return { committed: false, error: 'the sweep is still loading — try again.' };

    // `sweepProfileAlongPath` reads the live path half-edges' positions +
    // tangents synchronously during its call and never mutates the path's
    // topology, so the sweep runs FIRST and the source path wire is deleted
    // AFTER it returns, both inside the one command.
    let kernelError: string | null = null;
    let united = false;
    const command = new SnapshotCommand(
        mesh,
        () => {
            try {
                // ADR-108 Layer 4 — a path tighter than the profile is swept, not
                // refused: the result is checked exactly for crossing itself
                // after the commit, and the footer says where it does.
                const before = new Set(mesh.faces.keys());
                const swept = kernel.sweepProfileAlongPath(mesh, profileFace, pathHalfEdges, { tightPath: 'keep', frameMode: options?.frameMode, placed: options?.placed });
                // A path exactly as tight as the profile folds a wall flat:
                // refused here, typed, rather than by the commit's check.
                kernel.assertSweptWallsDoNotFoldFlat(mesh, [...mesh.faces.values()].filter((f) => !before.has(f.id)));
                // Past a turn tighter than the profile the sweep is built
                // as closed shells that overlap (`SweepTightTurn.ts`):
                // united here into the one solid they stand for, or the
                // sweep is refused, so its volume never counts an overlap
                // twice.
                // Along a run too short to miter, each run carried past a corner is
                // cut to the miter's wedge first (`SweepShortRuns.ts`).
                united = uniteSweptPieces(mesh, before, swept.cornerFills);
                if (pathEdgeIds.length > 0) {
                    mesh.deleteEntities(new Set(pathEdgeIds));
                }
                // Clean up any path vertex left ISOLATED (degree-0) by the
                // edge deletion — otherwise the path's endpoints survive as
                // orphan "dust" vertices (they inflate the Euler χ). A path
                // vertex shared by surviving geometry keeps a `halfEdge`.
                const isolated = new Set<string>();
                for (const vid of pathVertexIds) {
                    const v = mesh.vertices.get(vid);
                    if (v && v.halfEdge === null) isolated.add(vid);
                }
                if (isolated.size > 0) mesh.deleteEntities(isolated);
            } catch (err) {
                kernelError = err instanceof Error ? err.message : String(err);
                throw err; // let SnapshotCommand roll the mesh back
            }
        },
        PATH_SWEEP_NAME,
    );
    // `execute` swallows a throw (the SnapshotCommand rolls the mesh back)
    // and says whether the step committed.
    if (!commandManager.execute(command)) {
        return { committed: false, error: kernelError ?? 'the sweep was rejected.' };
    }
    return { committed: true, command, united };
}
