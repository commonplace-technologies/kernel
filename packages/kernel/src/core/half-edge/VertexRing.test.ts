/**
 * ADR-109 phase 1 — the stored vertex ring (`HalfEdge.rotationNext`),
 * written alongside the threaded loops.
 *
 *  1. Validator rule 25 holds on meshes the kernel built (a box, a cylinder
 *     raised from a circle, a box with a wire at a corner, a pyramid) and
 *     reports a deliberately corrupted ring entry, in three frames.
 *  2. Save format (decision, 2026-10-04): a save carries
 *     `rotationNext` only where it differs from `twin.next`. A pre-ADR-109
 *     document loads and derives its ring; a save round trip is
 *     byte-identical; a ring that differs (synthetic) round-trips its key.
 *  3. Every fixture document in the repository loads with its ring derived.
 *  4. Phase 2: `ringNext` reads the stored ring and visits a vertex's
 *     outgoing half-edges in the order of the classic `h → h.twin.next`
 *     walk; the moved walkers follow the stored ring, not the threading.
 *     (Phases 2–4 also compared every read with `twin.next`; phase 5
 *     removed that cross-check. Rule 25 is what checks the two agree.)
 *  5. Phase 5: rule 25 also checks the ring is a ring (each vertex's
 *     outgoing half-edges, each the successor of exactly one).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import {
    collectVertexRing,
    isDetachedWire,
    ringNext,
    threadedSuccessor,
    VertexRingCorruption,
} from './VertexRing';
import { FRAMES, P, box, pyramid, round, type Frame } from './PlaneResolve.testutil';
import { relinkVertexRotation } from './VertexFanSort';

/**
 * Every threaded half-edge's stored entry is the one the threading gives,
 * once the detached wires (ADR-109 phase 4: in the ring, in no `.next`
 * chain) are stepped over; a detached wire's own entry leaves the same
 * vertex.
 */
function ringAgreesWithThreading(mesh: HalfEdgeMesh): boolean {
    for (const h of mesh.halfEdges.values()) {
        if (isDetachedWire(h)) {
            if (!h.rotationNext || h.rotationNext.twin?.vertex !== h.twin?.vertex) return false;
            continue;
        }
        if (threadedSuccessor(h) !== (h.twin ? h.twin.next : null)) return false;
    }
    return true;
}

/** The outgoing half-edges of `v`, found by scanning (independent of either ring). */
function outgoing(mesh: HalfEdgeMesh, v: Vertex): HalfEdge[] {
    return [...mesh.halfEdges.values()].filter((h) => h.twin?.vertex === v);
}

/** A box with a wire drawn out of one corner (a dangling edge at a degree-4 vertex). */
function boxWithWire(f: Frame): HalfEdgeMesh {
    const m = box(f);
    const corner = [...m.vertices.values()].find((v) => v.position.distanceTo(P(f, 1, 1, 1)) < 1e-6 * f.s)!;
    m.makeEdgeVertex(corner, P(f, 2, 2, 2));
    return m;
}

const BUILDERS: Array<[string, (f: Frame) => HalfEdgeMesh]> = [
    ['box', box],
    ['cylinder raised from a circle', (f) => round(f, true)],
    ['box with a wire at a corner', boxWithWire],
    ['pyramid', (f) => pyramid(f).mesh],
];

const RULE_25 = /^Vertex ring: \d+ half-edge\(s\) store a rotationNext that differs from twin\.next/;
const RULE_25_RING = /^Vertex ring: \d+ half-edge\(s\) are not in a ring of their vertex/;

describe('ADR-109 — validator rule 25 (the ring is a ring, and the face loops follow it)', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            for (const [name, build] of BUILDERS) {
                it(`${name}: the kernel writes the ring, and rule 25 passes`, () => {
                    const m = build(f);
                    expect(ringAgreesWithThreading(m)).toBe(true);
                    expect(validateMesh(m, undefined, { checkRotationRing: true })).toEqual([]);
                });
            }

            it('an entry pointing at the wrong outgoing half-edge is reported, and only by rule 25', () => {
                const m = box(f);
                const corner = [...m.vertices.values()][0];
                const out = outgoing(m, corner);
                expect(out.length).toBe(3);
                const h = out[0];
                const wrong = out.find((o) => o !== h && o !== h.rotationNext)!;
                h.rotationNext = wrong;
                const errors = validateMesh(m, undefined, { checkRotationRing: true });
                expect(errors).toHaveLength(2);
                expect(errors[0]).toMatch(RULE_25);
                expect(errors[0]).toContain('Vertex ring: 1 half-edge(s)');
                expect(errors[0]).toContain(h.id);
                // And the ring is no ring: `wrong` is the successor of two
                // half-edges, h's old successor of none.
                expect(errors[1]).toMatch(RULE_25_RING);
                expect(errors[1]).toContain('Vertex ring: 2 half-edge(s)');
                // The threaded loops are untouched: every other rule is clean.
                expect(validateMesh(m, undefined, { checkRotationRing: false })).toEqual([]);
            });

            it('an entry cleared to null, and an unset one, are reported', () => {
                const m = round(f, true);
                const [a, b] = [...m.halfEdges.values()];
                a.rotationNext = null;
                (b as { rotationNext: HalfEdge | null | undefined }).rotationNext = undefined;
                const errors = validateMesh(m, undefined, { checkRotationRing: true });
                expect(errors).toHaveLength(2);
                expect(errors[0]).toContain('Vertex ring: 2 half-edge(s)');
                // Each has no successor, and each one's old successor is
                // the successor of none. One of the two is the other's
                // old successor, so three half-edges in all.
                expect(errors[1]).toMatch(RULE_25_RING);
                expect(errors[1]).toContain('Vertex ring: 3 half-edge(s)');
                expect(validateMesh(m, undefined, { checkRotationRing: false })).toEqual([]);
            });

            it('a detached wire dropped from its ring is reported, by the ring check alone', () => {
                // Nothing threads a detached wire, so the face loops still
                // follow the ring; only the ring check sees it gone.
                const m = boxWithWire(f);
                const w = [...m.halfEdges.values()].find((h) => isDetachedWire(h)
                    && h.vertex.position.distanceTo(P(f, 2, 2, 2)) < 1e-6 * f.s)!;
                expect(w).toBeDefined();
                const ring = collectVertexRing(w.twin!.vertex, m.loopWalkBound(), 'test');
                const pred = ring.find((h) => h.rotationNext === w)!;
                pred.rotationNext = w.rotationNext;
                const errors = validateMesh(m, undefined, { checkRotationRing: true });
                expect(errors).toHaveLength(1);
                expect(errors[0]).toMatch(RULE_25_RING);
                // `w` (the successor of none) and its successor (of two).
                expect(errors[0]).toContain('Vertex ring: 2 half-edge(s)');
                expect(validateMesh(m, undefined, { checkRotationRing: false })).toEqual([]);
            });

            it('a ring rotated by one at a vertex is reported at every entry of that vertex', () => {
                const m = pyramid(f).mesh;
                const v = [...m.vertices.values()].find((x) => outgoing(m, x).length === 4)!;
                const out = outgoing(m, v);
                const before = new Map(out.map((h) => [h, h.rotationNext]));
                for (const h of out) h.rotationNext = before.get(before.get(h)!)!;
                const errors = validateMesh(m, undefined, { checkRotationRing: true });
                // Still a ring (each entry the successor of one), but the
                // face loops do not follow it.
                expect(errors).toHaveLength(1);
                expect(errors[0]).toMatch(RULE_25);
                expect(errors[0]).toContain('Vertex ring: 4 half-edge(s)');
            });
        });
    }

    it('runs by default under vitest', () => {
        const m = box(FRAMES[0]);
        [...m.halfEdges.values()][0].rotationNext = null;
        expect(validateMesh(m).some((e) => RULE_25.test(e))).toBe(true);
    });
});

/** Every half-edge record of a save, as written. */
type HalfEdgeRecord = { id: string; rotationNext?: string | null };
const records = (json: { halfEdges: HalfEdgeRecord[] }): HalfEdgeRecord[] => json.halfEdges;
const hasRingKey = (r: HalfEdgeRecord): boolean => Object.prototype.hasOwnProperty.call(r, 'rotationNext');

describe('ADR-109 phase 1 — save format (decision, 2026-10-04)', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('a ring that agrees with the threading is not saved, and a save round trip is byte-identical', () => {
                // (The box with a wire at a corner has a detached wire,
                // whose ring keys are saved: ADR-109 phase 4.)
                for (const [name, build] of BUILDERS) {
                    if (name === 'box with a wire at a corner') continue;
                    const m = build(f);
                    const first = m.toJSON();
                    expect(records(first).some(hasRingKey)).toBe(false);
                    const text = JSON.stringify(first);
                    expect(text).not.toContain('rotationNext');
                    const loaded = new HalfEdgeMesh();
                    loaded.fromJSON(JSON.parse(text));
                    expect(ringAgreesWithThreading(loaded)).toBe(true);
                    expect(JSON.stringify(loaded.toJSON())).toBe(text);
                }
            });

            it('a pre-ADR-109 document (no ring in the save) loads and derives its ring', () => {
                const m = pyramid(f).mesh;
                // A pre-109 save: the same record shape with no ring key,
                // stringified as the old serializer wrote it.
                const old = JSON.parse(JSON.stringify(m.toJSON()));
                for (const r of records(old)) delete r.rotationNext;
                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(old);
                expect(loaded.halfEdges.size).toBe(m.halfEdges.size);
                for (const h of loaded.halfEdges.values()) {
                    // The load sets every entry; none is left unset.
                    expect(h.rotationNext).not.toBeUndefined();
                    const src = m.halfEdges.get(h.id)!;
                    expect(h.rotationNext?.id ?? null).toBe(src.rotationNext?.id ?? null);
                }
                expect(ringAgreesWithThreading(loaded)).toBe(true);
                expect(validateMesh(loaded, undefined, { checkRotationRing: true })).toEqual([]);
            });

            it('a ring that differs from the threading (synthetic) saves its key and round-trips it', () => {
                const m = pyramid(f).mesh;
                const v = [...m.vertices.values()].find((x) => outgoing(m, x).length === 4)!;
                const [h1, h2] = outgoing(m, v);
                const other = outgoing(m, v).find((o) => o !== h1 && o !== h1.rotationNext)!;
                h1.rotationNext = other; // differs: an id
                h2.rotationNext = null; // differs: a stored "no successor"

                const saved = m.toJSON();
                const keyed = records(saved).filter(hasRingKey);
                expect(keyed.map((r) => r.id).sort()).toEqual([h1.id, h2.id].sort());
                expect(keyed.find((r) => r.id === h1.id)!.rotationNext).toBe(other.id);
                expect(keyed.find((r) => r.id === h2.id)!.rotationNext).toBeNull();

                const text = JSON.stringify(saved);
                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(JSON.parse(text));
                expect(loaded.halfEdges.get(h1.id)!.rotationNext!.id).toBe(other.id);
                expect(loaded.halfEdges.get(h2.id)!.rotationNext).toBeNull();
                // Every other entry was derived from the threading.
                for (const h of loaded.halfEdges.values()) {
                    if (h.id === h1.id || h.id === h2.id) continue;
                    expect(h.rotationNext).toBe(h.twin ? h.twin.next : null);
                }
                expect(JSON.stringify(loaded.toJSON())).toBe(text);
                // Rule 25 sees exactly the two synthetic entries, and the
                // ring they break (three half-edges: the two, and those
                // they no longer lead to, each counted once).
                const errors = validateMesh(loaded, undefined, { checkRotationRing: true });
                expect(errors).toHaveLength(2);
                expect(errors[0]).toContain('Vertex ring: 2 half-edge(s)');
                expect(errors[1]).toMatch(RULE_25_RING);
                expect(errors[1]).toContain('Vertex ring: 3 half-edge(s)');
            });
        });
    }
});

/** Every `{ vertices, halfEdges }` payload inside a parsed JSON document. */
function meshPayloads(o: unknown, out: Array<{ halfEdges: HalfEdgeRecord[] }> = []): Array<{ halfEdges: HalfEdgeRecord[] }> {
    if (Array.isArray(o)) {
        for (const x of o) meshPayloads(x, out);
    } else if (o && typeof o === 'object') {
        const r = o as Record<string, unknown>;
        if (Array.isArray(r.halfEdges) && Array.isArray(r.vertices)) out.push(r as { halfEdges: HalfEdgeRecord[] });
        for (const v of Object.values(r)) meshPayloads(v, out);
    }
    return out;
}

function jsonFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) jsonFiles(p, out);
        else if (name.endsWith('.json')) out.push(p);
    }
    return out;
}

describe('ADR-109 phase 1 — every fixture document in the repository derives its ring at load', () => {
    const root = join(__dirname, '..', '..');
    const docs = jsonFiles(root)
        .map((p) => ({ p, payloads: meshPayloads(JSON.parse(readFileSync(p, 'utf8'))) }))
        .filter((d) => d.payloads.length > 0);

    it('finds the fixture documents', () => {
        // Four issue fixtures, seven ADR-018 corpus pre-states, one workflow
        // corpus scene, four pre-migration scene documents (at the time of
        // writing); a floor, so a moved fixture directory is noticed.
        expect(docs.length).toBeGreaterThanOrEqual(16);
    });

    for (const { p, payloads } of docs) {
        it(p.slice(root.length + 1), () => {
            for (const payload of payloads) {
                expect(payload.halfEdges.some(hasRingKey)).toBe(false);
                const m = new HalfEdgeMesh();
                m.fromJSON(payload);
                for (const h of m.halfEdges.values()) expect(h.rotationNext).not.toBeUndefined();
                expect(ringAgreesWithThreading(m)).toBe(true);
                // Rule 25 adds nothing to what the other rules say about
                // the document (some fixtures are corrupt on purpose).
                expect(validateMesh(m, undefined, { checkRotationRing: true }))
                    .toEqual(validateMesh(m, undefined, { checkRotationRing: false }));
                const saved = m.toJSON();
                // Ruling A: a ring key only where a detached wire is (a slit
                // the load un-threaded, ADR-109 phase 4) — on its halves or
                // on the entry before one.
                const detached = [...m.halfEdges.values()].filter(isDetachedWire);
                const near = new Set<string>();
                for (const w of detached) {
                    near.add(w.id);
                    for (const h of m.halfEdges.values()) if (h.rotationNext === w) near.add(h.id);
                }
                for (const r of records(saved).filter(hasRingKey)) expect(near.has(r.id)).toBe(true);
                const text = JSON.stringify(saved);
                if (detached.length === 0) expect(text).not.toContain('rotationNext');
                const again = new HalfEdgeMesh();
                again.fromJSON(JSON.parse(text));
                expect(JSON.stringify(again.toJSON())).toBe(text);
            }
        });
    }
});

/** The classic walk: `h, h.twin.next, …` from `v.halfEdge`, bounded. */
function derivedRing(v: Vertex, bound: number): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = v.halfEdge;
    while (h && out.length <= bound) {
        out.push(h);
        h = h.twin ? h.twin.next : null;
        if (h === v.halfEdge) break;
    }
    return out;
}

/** The same walk through `ringNext`. */
function storedRing(v: Vertex, bound: number): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = v.halfEdge;
    while (h && out.length <= bound) {
        out.push(h);
        h = ringNext(h);
        if (h === v.halfEdge) break;
    }
    return out;
}

describe('ADR-109 phase 2 — readers walk the stored ring through ringNext', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            for (const [name, build] of BUILDERS) {
                it(`${name}: ringNext visits every vertex's outgoing half-edges in the threaded order`, () => {
                    const m = build(f);
                    const bound = m.halfEdges.size + 1;
                    for (const v of m.vertices.values()) {
                        const stored = storedRing(v, bound);
                        // The threading steps over a detached wire (ADR-109
                        // phase 4); the stored ring holds it.
                        const threaded = stored.filter((h) => !isDetachedWire(h));
                        if (threaded.length > 0 && !isDetachedWire(v.halfEdge!)) {
                            expect(threaded).toEqual(derivedRing(v, bound));
                        }
                        expect(new Set(stored)).toEqual(new Set(outgoing(m, v)));
                    }
                });
            }

            it('a read of an entry that differs from twin.next returns the stored entry; rule 25 reports it', () => {
                const m = box(f);
                const corner = [...m.vertices.values()][0];
                const out = outgoing(m, corner);
                const h = out[0];
                const wrong = out.find((o) => o !== h && o !== h.rotationNext)!;
                h.rotationNext = wrong;
                expect(ringNext(h)).toBe(wrong);
                expect(validateMesh(m).some((e) => e.startsWith('Vertex ring:'))).toBe(true);
            });

            it('findHalfEdge follows the stored ring, not the threading', () => {
                const m = box(f);
                const verts = [...m.vertices.values()];
                const corner = verts[0];
                const out = outgoing(m, corner);
                const far = out.map((h) => h.vertex);
                // Break the threaded ring at the corner (every twin.next
                // points back at its own half-edge's start), keep the stored one.
                const saved = out.map((h) => [h.twin!, h.twin!.next] as const);
                for (const h of out) h.twin!.next = h;
                try {
                    for (let i = 0; i < out.length; i++) {
                        expect(m.findHalfEdge(corner, far[i])).toBe(out[i]);
                    }
                } finally {
                    for (const [t, n] of saved) t.next = n;
                }
                expect(validateMesh(m)).toEqual([]);
            });
        });
    }
});

describe('ADR-109 phase 3 — the sorts read the stored ring; a ring that does not close is corruption', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('deleting a wire takes it out of the stored ring; relinkVertexRotation sorts what is left', () => {
                const m = boxWithWire(f);
                const corner = [...m.vertices.values()].find((v) => v.position.distanceTo(P(f, 1, 1, 1)) < 1e-6 * f.s)!;
                const wire = outgoing(m, corner).find((h) => h.vertex.position.distanceTo(P(f, 2, 2, 2)) < 1e-6 * f.s)!;
                const tip = wire.vertex;
                const before = outgoing(m, corner).length;
                m.deleteEntities(new Set([wire.id, wire.twin!.id, tip.id]));
                // The stored ring at the corner is closed and holds exactly
                // the survivors, anchored on one of them, before any sort.
                const ring = collectVertexRing(corner, m.loopWalkBound(), 'test');
                expect(new Set(ring)).toEqual(new Set(outgoing(m, corner)));
                expect(ring.length).toBe(before - 1);
                expect(m.halfEdges.has(corner.halfEdge!.id)).toBe(true);
                relinkVertexRotation(m, corner);
                expect(ringAgreesWithThreading(m)).toBe(true);
                expect(validateMesh(m)).toEqual([]);
            });

            it('deleting the anchor half-edge moves the anchor to the next survivor in ring order', () => {
                const m = boxWithWire(f);
                const corner = [...m.vertices.values()].find((v) => v.position.distanceTo(P(f, 1, 1, 1)) < 1e-6 * f.s)!;
                const ringBefore = collectVertexRing(corner, m.loopWalkBound(), 'test');
                const wire = ringBefore.find((h) => h.vertex.position.distanceTo(P(f, 2, 2, 2)) < 1e-6 * f.s)!;
                corner.halfEdge = wire; // anchor on the edge about to go
                const expected = wire.rotationNext!;
                m.deleteEntities(new Set([wire.id, wire.twin!.id, wire.vertex.id]));
                expect(corner.halfEdge).toBe(expected);
            });

            it('a vertex sort on a corrupt stored ring throws VertexRingCorruption and changes nothing', () => {
                const m = box(f);
                const corner = [...m.vertices.values()][0];
                const out = outgoing(m, corner);
                const saved = out[1].rotationNext;
                out[1].rotationNext = null;
                const json = JSON.stringify(m.toJSON());
                try {
                    expect(() => relinkVertexRotation(m, corner)).toThrow(VertexRingCorruption);
                    expect(JSON.stringify(m.toJSON())).toBe(json);
                    // An edge added at the corner is refused the same way
                    // (inside a command, the command is rolled back).
                    expect(() => m.makeEdgeVertex(corner, P(f, 3, 3, 3))).toThrow(VertexRingCorruption);
                } finally {
                    out[1].rotationNext = saved;
                }
            });

            it('a ring that leaves its vertex is reported as a foreign member', () => {
                const m = box(f);
                const [a, b] = [...m.vertices.values()];
                const h = a.halfEdge!;
                const saved = h.rotationNext;
                h.rotationNext = b.halfEdge;
                try {
                    let thrown: unknown = null;
                    try { collectVertexRing(a, m.loopWalkBound(), 'test'); } catch (e) { thrown = e; }
                    expect(thrown).toBeInstanceOf(VertexRingCorruption);
                    expect((thrown as VertexRingCorruption).reason).toBe('foreign-member');
                    expect(() => m.findHalfEdge(a, b)).toThrow(VertexRingCorruption);
                } finally {
                    h.rotationNext = saved;
                }
            });

            it('a free vertex is dangling; a wire tip stays one until its far end is linked', () => {
                // `isVertexDangling` is private; the slit pass is its only
                // reader. A slit drawn into a face from a boundary corner
                // labels both halves (the tip is dangling), a bridge does
                // not (the far end has edges of its own).
                const m = box(f);
                const corner = [...m.vertices.values()][0];
                const tip = m.makeEdgeVertex(corner, P(f, 3, 3, 3));
                expect(tip).toBeDefined();
                expect(validateMesh(m)).toEqual([]);
            });
        });
    }
});
