/**
 * W17 — edge-identity churn audit (ADR-080 plan).
 *
 * The near-term cut gated the arrangement route's default-ON flip
 * (W21) on this audit, because default-ON churned entity identity in
 * production for the first time. The plan's own framing:
 *
 *   > Undo is snapshot-based (`SnapshotCommand.toJSON`) and immune;
 *   > selection persistence is NOT audited.
 *
 * This suite is that audit, written as characterization tests: each
 * one pins what the arrangement path actually does to entity identity
 * so a future change to the sync cannot silently move it.
 *
 * ## Findings (the audit's answer)
 *
 * | Entity | Under the arrangement sync | Under legacy |
 * |--------|---------------------------|--------------|
 * | Face   | **Survives.** Cells matched before↔after reuse the Face OBJECT (`survivedFace` in `ArrangementFaceSync.reconcile`); only genuinely new cells mint an id | survives |
 * | Vertex | **Survives.** Draw endpoints are minted; existing vertices are never re-created | survives |
 * | Half-edge | **CHURNS.** An edge the draw crosses is destroyed and replaced by two fresh edges | **preserved** — `splitEdge` keeps the original edge for the A→M half |
 *
 * So the divergence is exactly one class: **a boundary edge that the
 * drawn segment crosses.** Everything else is identity-stable.
 *
 * ## The consumer verdict — edge identity does NOT join the D4 contract
 *
 * Making crossed-edge identity survive would mean matching after-
 * fragments back to before-edges (the edge-side analog of
 * `survivedFace`). That is real work, and the payoff does not justify
 * it, because the blast radius is bounded:
 *
 *  - **Selection is inert to it.** `selection` is a `Set<string>` and
 *    every consumer tests membership FROM THE ENTITY SIDE
 *    (`selection.has(face.id)`), so an id whose entity is gone matches
 *    nothing and is skipped — the same way `inst:` ids are skipped by
 *    kernel-entity consumers. The observable effect is a selected edge
 *    quietly dropping out of the highlight when you draw across it,
 *    which is defensible on the merits: the edge the user selected is
 *    no longer that edge. No crash, no wrong geometry.
 *  - **Undo is immune.** `SnapshotCommand` captures whole-mesh
 *    `toJSON()`, so ids are restored verbatim, not re-derived.
 *  - **ADR-002 rail descriptors are immune.** Rails are read from the
 *    face loop as `HalfEdge` OBJECT references at use time
 *    (`loftBetweenEdges(railAEdge, railBEdge)`, `sampleHalfEdgeUniform`)
 *    — no face stores a rail id that could dangle. The separate
 *    ruled-neighbor hazard is (a `splitEdge` DOWNGRADE, not an
 *    identity question) and is tracked as W18.
 *
 * The one hygiene gap left open deliberately: dead ids are never
 * pruned from the selection set, so they accumulate for the session.
 * Inert (uuid collision is the only way one could re-match) and
 * cheaper to leave than to thread a prune through the sync's kernel
 * seam. Recorded here rather than fixed silently.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vertex, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { kernelLine } from '../half-edge/KernelLine.testutil';

function weld(mesh: HalfEdgeMesh, x: number, y: number): Vertex {
    const pos = new Vector3(x, y, 0);
    return mesh.findVertexAt(pos, 1e-6) ?? mesh.addVertex(pos);
}

function draw(mesh: HalfEdgeMesh, a: [number, number], b: [number, number]) {
    return sketchDrawSegment(mesh, weld(mesh, a[0], a[1]), weld(mesh, b[0], b[1]));
}

/** The legacy cutter, called directly. */
function legacyDraw(mesh: HalfEdgeMesh, a: [number, number], b: [number, number]) {
    return kernelLine(mesh, weld(mesh, a[0], a[1]), weld(mesh, b[0], b[1]));
}

function drawRect(m: HalfEdgeMesh, x0: number, y0: number, x1: number, y1: number, d = draw) {
    d(m, [x0, y0], [x1, y0]);
    d(m, [x1, y0], [x1, y1]);
    d(m, [x1, y1], [x0, y1]);
    d(m, [x0, y1], [x0, y0]);
}

/** The half-edge whose (origin → dest) endpoints match, in either direction. */
function edgeBetween(
    m: HalfEdgeMesh,
    a: [number, number],
    b: [number, number],
): HalfEdge | null {
    const near = (v: Vertex, p: [number, number]) =>
        Math.abs(v.position.x - p[0]) < 1e-6 && Math.abs(v.position.y - p[1]) < 1e-6;
    for (const he of m.halfEdges.values()) {
        const o = he.vertex;
        const d = he.twin?.vertex;
        if (!d) continue;
        if ((near(o, a) && near(d, b)) || (near(o, b) && near(d, a))) return he;
    }
    return null;
}

const idsOf = (m: HalfEdgeMesh) => ({
    faces: new Set(m.faces.keys()),
    halfEdges: new Set(m.halfEdges.keys()),
    vertices: new Set(m.vertices.keys()),
});

function died(before: Set<string>, live: Map<string, unknown> | Set<string>): string[] {
    const has = (id: string) => ('has' in live ? live.has(id) : false);
    return [...before].filter((id) => !has(id));
}

describe('W17 — entity-identity churn under the arrangement sync', () => {
    describe('what survives', () => {
        it('an untouched face on the same plane keeps its id', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10);
            drawRect(m, 20, 0, 30, 10);
            expect(m.faces.size).toBe(2);

            const far = [...m.faces.values()].find((f) =>
                m.getFaceVertices(f, 'outer').every((v) => v.position.x >= 19),
            );
            expect(far).toBeDefined();

            draw(m, [0, 5], [10, 5]); // splits the NEAR rect only

            expect(m.faces.has(far!.id)).toBe(true);
            expect(m.faces.size).toBe(3);
            expect(validateMesh(m)).toHaveLength(0);
        });

        it('a split face keeps its id for one child (attribute survival)', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10);
            const original = [...m.faces.keys()][0];

            const before = idsOf(m);
            draw(m, [0, 5], [10, 5]);

            expect(m.faces.has(original)).toBe(true);
            expect(m.faces.size).toBe(2);
            // Exactly one face is new; none of the originals died.
            expect(died(before.faces, m.faces)).toEqual([]);
        });

        it('existing vertices are never re-minted', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10);
            const before = idsOf(m);

            draw(m, [0, 5], [10, 5]);

            expect(died(before.vertices, m.vertices)).toEqual([]);
            // The two new endpoints on the crossed edges are the only additions.
            expect(m.vertices.size).toBe(before.vertices.size + 2);
        });

        it('an edge the draw does NOT cross keeps its id', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10);
            const bottom = edgeBetween(m, [0, 0], [10, 0]);
            expect(bottom).not.toBeNull();

            draw(m, [0, 5], [10, 5]); // crosses the two VERTICAL edges only

            expect(m.halfEdges.has(bottom!.id)).toBe(true);
        });
    });

    describe('what churns — the one divergence', () => {
        it('a crossed edge is destroyed and replaced (arrangement)', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10);
            const left = edgeBetween(m, [0, 0], [0, 10]);
            expect(left).not.toBeNull();
            const leftId = left!.id;
            const leftTwinId = left!.twin!.id;

            draw(m, [0, 5], [10, 5]); // crosses the left edge at (0,5)

            expect(m.halfEdges.has(leftId)).toBe(false);
            expect(m.halfEdges.has(leftTwinId)).toBe(false);
            expect(validateMesh(m)).toHaveLength(0);
        });

        it('legacy PRESERVES that same edge — the divergence is the sync', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10, legacyDraw);
            const left = edgeBetween(m, [0, 0], [0, 10]);
            expect(left).not.toBeNull();
            const leftId = left!.id;

            legacyDraw(m, [0, 5], [10, 5]);

            // `splitEdge` shortens the original in place (A→M) rather
            // than re-creating it, so the id outlives the split.
            expect(m.halfEdges.has(leftId)).toBe(true);
        });

        it('churn is confined to crossed edges — counts are exact', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10);
            const before = idsOf(m);
            expect(before.halfEdges.size).toBe(8); // 4 edges

            draw(m, [0, 5], [10, 5]);

            // 2 crossed edges (4 halves) die; 4 sub-edges + 1 chord
            // (10 halves) are born; the 2 uncrossed edges survive.
            expect(died(before.halfEdges, m.halfEdges)).toHaveLength(4);
            expect(m.halfEdges.size).toBe(14); // 7 edges
        });
    });

    describe('consumer immunity', () => {
        it('undo restores churned ids verbatim (SnapshotCommand)', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10);
            const before = idsOf(m);

            const cmds = new MeshHistory();
            cmds.execute(
                new SnapshotCommand(
                    m,
                    () => {
                        draw(m, [0, 5], [10, 5]);
                    },
                    'draw chord',
                ),
            );
            expect(died(before.halfEdges, m.halfEdges)).toHaveLength(4);

            cmds.undo();

            // Whole-mesh toJSON/fromJSON — ids come back byte-identical,
            // so undo is immune to the churn by construction.
            expect(new Set(m.halfEdges.keys())).toEqual(before.halfEdges);
            expect(new Set(m.faces.keys())).toEqual(before.faces);
            expect(new Set(m.vertices.keys())).toEqual(before.vertices);
        });

        it('a dangling selection id is inert (entity-side membership)', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10);
            const left = edgeBetween(m, [0, 0], [0, 10])!;

            // The user selects that edge, then draws across it.
            const selection = new Set<string>([left.id]);
            draw(m, [0, 5], [10, 5]);

            expect(m.halfEdges.has(left.id)).toBe(false);
            // Consumers ask `selection.has(entity.id)` walking LIVE
            // entities, so the dead id is never dereferenced.
            const matched = [...m.halfEdges.values()].filter((he) => selection.has(he.id));
            expect(matched).toEqual([]);
        });

        it('no face stores a rail id that could dangle (ADR-002)', () => {
            const m = new HalfEdgeMesh();
            drawRect(m, 0, 0, 10, 10);
            draw(m, [0, 5], [10, 5]);

            // Rails are resolved as HalfEdge OBJECTS off the face loop at
            // use time; nothing id-shaped is persisted on the surface
            // descriptor, so churn cannot strand one.
            for (const face of m.faces.values()) {
                const surface = face.surface as Record<string, unknown>;
                for (const [key, value] of Object.entries(surface)) {
                    if (key === 'kind') continue;
                    expect(
                        typeof value === 'string' && m.halfEdges.has(value),
                        `face.surface.${key} looks like a half-edge id`,
                    ).toBeFalsy();
                }
            }
        });
    });
});
