/**
 * ADR-110 phase 3 — the five hand-built non-manifold fixtures
 * (`RadialFixtures.testutil.ts`), each in three frames, joined with
 * `addEdgeUse`: every one validates with rules 1–30, D5's closed-form
 * counts hold (the complex and the cover), the closed shells read closed
 * with the sheets carried (D7), and save / load and an undo snapshot
 * round-trip the radial ring byte for byte.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import {
    computeEulerPoincareCounts, computeSignedVolume, isMeshClosed, validateMesh,
} from './MeshValidator';
import { collectRadialRing, collectVertexFans, radialEdgeOpsOrNull } from './RadialRingCore';
import { RADIAL_FIXTURES, RADIAL_FRAMES } from './RadialFixtures.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { eraseEdges } from '../controller/EraseController';

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

const ops = () => radialEdgeOpsOrNull()!;

for (const [fixture, build] of Object.entries(RADIAL_FIXTURES)) {
    describe(fixture, () => {
        for (const [frame, f] of Object.entries(RADIAL_FRAMES)) {
            describe(frame, () => {
                it('validates with rules 1–30', () => {
                    const { mesh } = build(f);
                    expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
                    expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
                });

                it("ADR-110 D5's closed-form counts hold, for the complex and the cover", () => {
                    const { mesh, expected } = build(f);
                    const c = ops().radialCounts(mesh);
                    expect({ V: c.V, E: c.E, F: c.F, H: c.H, b0: c.b0, b2: c.b2 })
                        .toEqual({ V: expected.V, E: expected.E, F: expected.F, H: expected.H, b0: expected.b0, b2: expected.b2 });
                    expect(c.chi).toBe(expected.V - expected.E + expected.F - expected.H);
                    expect(c.b1).toBe(0);
                    expect({ coverV: c.coverV, coverE: c.coverE, extraFans: c.extraFans, extraUses: c.extraUses })
                        .toEqual({
                            coverV: expected.coverV, coverE: expected.coverE,
                            extraFans: expected.extraFans, extraUses: expected.extraUses,
                        });
                    expect(c.chi).toBe(c.coverV - c.coverE + c.F - c.H - c.extraFans + c.extraUses);
                    expect(c.orphanHalfEdges).toBe(0);
                });

                it('every edge with more than one use stores its ring, and each end has a fan per use', () => {
                    const { mesh, shared } = build(f);
                    const bound = mesh.loopWalkBound();
                    for (const h of shared) {
                        const ring = collectRadialRing(h, bound, 'test');
                        expect(ring.length).toBeGreaterThanOrEqual(3);
                        expect(ring.every((m) => m.radialNext)).toBe(true);
                        for (const v of new Set([h.vertex, h.twin!.vertex])) {
                            expect(collectVertexFans(v, bound, 'test').length).toBeGreaterThanOrEqual(2);
                        }
                    }
                });

                it('reads closed with its sheets carried (D7): rule 14 on the closed shells, rule 10 on their volume', () => {
                    const { mesh, sheets } = build(f);
                    expect(isMeshClosed(mesh)).toBe(true);
                    const counts = computeEulerPoincareCounts(mesh);
                    expect(counts.G).toBe(0);
                    expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
                    const shellFaces = ops().closedShellFaces(mesh);
                    for (const s of sheets) expect(shellFaces.has(s)).toBe(false);
                    expect(shellFaces.size).toBe(mesh.faces.size - sheets.length);
                });

                it('through the command manager: an erase of the shared edge commits, and undo / redo put the ring back byte for byte', () => {
                    const { mesh, shared } = build(f);
                    const before = JSON.stringify(mesh.toJSON());
                    const cm = new MeshHistory();
                    const ok = cm.execute(new SnapshotCommand(mesh, () => { eraseEdges(mesh, new Set([shared[0].id])); }, 'Erase'));
                    expect(ok).toBe(true);
                    const after = JSON.stringify(mesh.toJSON());
                    expect(after).not.toBe(before);
                    cm.undo();
                    expect(JSON.stringify(mesh.toJSON())).toBe(before);
                    expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
                    cm.redo();
                    expect(JSON.stringify(mesh.toJSON())).toBe(after);
                });

                it('save and load round-trip the ring byte for byte; so does an undo snapshot', () => {
                    const { mesh } = build(f);
                    const saved = mesh.toJSON();
                    const text = JSON.stringify(saved);
                    expect(text).toContain('radialNext');
                    const keyed = (saved.halfEdges as Array<Record<string, unknown>>).filter((h) => 'radialNext' in h);
                    // Only the members of a stored ring carry the key (ADR-110 ruling 7).
                    const stored = [...mesh.halfEdges.values()].filter((h) => h.radialNext);
                    expect(new Set(keyed.map((h) => h.id))).toEqual(new Set(stored.map((h) => h.id)));
                    const loaded = new HalfEdgeMesh();
                    loaded.fromJSON(saved);
                    expect(JSON.stringify(loaded.toJSON())).toBe(text);
                    expect(validateMesh(loaded, undefined, EVERY_RULE)).toEqual([]);
                    // The snapshot the command manager takes and restores.
                    const snap = JSON.parse(text);
                    mesh.deleteEntities(new Set([...mesh.faces.keys()].slice(0, 1)));
                    mesh.fromJSON(snap);
                    expect(JSON.stringify(mesh.toJSON())).toBe(text);
                });
            });
        }
    });
}
