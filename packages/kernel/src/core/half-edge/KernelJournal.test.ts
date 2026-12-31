import { describe, expect, it } from 'vitest';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { JournaledFace, JournaledHalfEdge, JournaledPosition, JournalMap, KernelJournal, JournaledVertex } from './KernelJournal';
import { LINE_CURVE } from './EdgeCurve';

const vertex = (id: string): Vertex => ({ id, position: new Vector3(), halfEdge: null });

function half(id: string, to: Vertex): JournaledHalfEdge {
    return new JournaledHalfEdge({
        id, vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: LINE_CURVE,
    });
}

function setup() {
    const journal = new KernelJournal();
    const map = new JournalMap<HalfEdge>(journal);
    const a = half('a', vertex('v1'));
    const b = half('b', vertex('v2'));
    map.set(a.id, a);
    map.set(b.id, b);
    return { journal, map, a, b };
}

describe('KernelJournal (ADR-120)', () => {
    it('records nothing while no reader listens', () => {
        const { journal, a } = setup();
        a.next = a;
        expect(journal.armed).toBe(false);
        const reader = journal.listen();
        expect(reader.read().untracked).toBe(true); // a new reader has seen nothing
        expect(reader.read()).toEqual({ untracked: false, entities: [] });
    });

    it('hands a reader each written half-edge once, then nothing', () => {
        const { journal, a, b } = setup();
        const reader = journal.listen();
        reader.read();
        a.next = b;
        a.prev = b;
        b.twin = a;
        a.isSoft = true;
        expect(reader.read()).toEqual({ untracked: false, entities: [a, b] });
        expect(reader.read().entities).toEqual([]);
        a.curve = LINE_CURVE;
        expect(reader.read().entities).toEqual([a]);
    });

    it('reads the same value back through every field', () => {
        const { a, b } = setup();
        a.twin = b; a.next = b; a.prev = b; a.rotationNext = b; a.radialNext = b;
        a.isSoft = true; a.attachedToEdgeId = 'x';
        expect([a.twin, a.next, a.prev, a.rotationNext, a.radialNext]).toEqual([b, b, b, b, b]);
        expect(a.isSoft).toBe(true);
        expect(a.attachedToEdgeId).toBe('x');
        a.isSoft = undefined;
        expect(a.isSoft).toBeUndefined();
    });

    it('gives two readers each their own view', () => {
        const { journal, a, b } = setup();
        const r1 = journal.listen();
        const r2 = journal.listen();
        r1.read(); r2.read();
        a.next = b;
        expect(r1.read().entities).toEqual([a]);
        b.next = a;
        expect(r1.read().entities).toEqual([b]);
        expect(r2.read().entities).toEqual([a, b]);
        r1.close(); r2.close();
        expect(journal.armed).toBe(false);
    });

    it('records entries and removals', () => {
        const { journal, map, a } = setup();
        const reader = journal.listen();
        reader.read();
        const c = half('c', vertex('v3'));
        map.set(c.id, c);
        map.delete(a.id);
        expect(reader.read().entities).toEqual([c, a]);
        a.next = a; // no longer in the mesh: not recorded
        expect(reader.read().entities).toEqual([]);
    });

    it('turns untracked for good when a plain object enters the mesh', () => {
        const { journal, map } = setup();
        const reader = journal.listen();
        reader.read();
        const plain: HalfEdge = {
            id: 'p', vertex: vertex('v4'), twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: LINE_CURVE,
        };
        map.set(plain.id, plain);
        expect(reader.read().untracked).toBe(true);
        expect(reader.read().untracked).toBe(true);
    });

    it('moves a half-edge put in a second mesh: the mesh it left turns untracked', () => {
        const { journal, a, b } = setup();
        const other = new KernelJournal();
        const r1 = journal.listen(), r2 = other.listen();
        r1.read(); r2.read();
        new JournalMap<HalfEdge>(other).set(a.id, a);
        expect(r1.read().untracked).toBe(true);
        expect(r2.read()).toEqual({ untracked: false, entities: [a] });
        a.next = b;
        b.next = a; // still held by the first mesh's journal
        expect(r2.read().entities).toEqual([a]);
        expect(r1.read().untracked).toBe(true);
    });

    it('journals faces and vertices', () => {
        const journal = new KernelJournal();
        const faces = new JournalMap<Face>(journal);
        const vertices = new JournalMap<Vertex>(journal);
        const f = new JournaledFace({ id: 'f', outerLoop: null, innerLoops: [], surface: { kind: 'planar' } });
        const v = new JournaledVertex({ id: 'v', position: new Vector3(), halfEdge: null });
        faces.set(f.id, f);
        vertices.set(v.id, v);
        const reader = journal.listen();
        reader.read();
        f.color = '#ff0000';
        f.kind = 'exterior';
        v.position = new Vector3(1, 2, 3);
        v.isPoint = true;
        expect(reader.read().entities).toEqual([f, v]);
        expect([f.color, f.kind, v.position.x, v.isPoint]).toEqual(['#ff0000', 'exterior', 1, true]);
        f.isSimpleCache = true; // a cache, not a change
        expect(reader.read().entities).toEqual([]);
    });

    it("gives a face its own list of inner loops, made by its constructor: the caller's array keeps Array's prototype", () => {
        const journal = new KernelJournal();
        const faces = new JournalMap<Face>(journal);
        const h = half('h', vertex('v'));
        const given: HalfEdge[] = [h];
        const f = new JournaledFace({ id: 'f', outerLoop: null, innerLoops: given, surface: { kind: 'planar' } });
        faces.set(f.id, f);
        expect(Object.getPrototypeOf(given)).toBe(Array.prototype);
        expect(f.innerLoops).not.toBe(given);
        expect(f.innerLoops).toEqual([h]);
        expect(Object.keys(f.innerLoops)).toEqual(['0']);
        // Under vitest the caller's array is frozen: a caller still changing
        // it, expecting the face to see the change, throws where it does.
        if (KERNEL_SELF_CHECKS) expect(() => given.push(h)).toThrow(TypeError);

        const reader = journal.listen();
        reader.read();
        f.innerLoops.push(h);
        expect(reader.read().entities).toEqual([f]);
        const reassigned = [h];
        f.innerLoops = reassigned;
        expect(Object.getPrototypeOf(reassigned)).toBe(Array.prototype);
        expect(reader.read().entities).toEqual([f]);
        expect(f.innerLoops.slice()).toEqual([h]);
        expect(Object.getPrototypeOf(f.innerLoops.slice())).toBe(Array.prototype);
        f.innerLoops.splice(0, 1);
        expect(reader.read().entities).toEqual([f]);
        expect(f.innerLoops).toEqual([]);
    });

    it('tells a reader to read everything after a clear', () => {
        const { journal, map } = setup();
        const reader = journal.listen();
        reader.read();
        map.clear();
        expect(reader.read().untracked).toBe(true);
        expect(reader.read().untracked).toBe(false);
    });

    it('owns a vertex\'s point: copies it in, journals writes into it, clones it plain', () => {
        const journal = new KernelJournal();
        const vertices = new JournalMap<Vertex>(journal);
        const given = new Vector3(1, 2, 3);
        const v = new JournaledVertex({ id: 'v', position: given, halfEdge: null });
        vertices.set(v.id, v);
        expect(v.position).not.toBe(given);
        given.x = 9; // the caller's vector is no longer the vertex's
        expect(v.position.toArray()).toEqual([1, 2, 3]);
        const reader = journal.listen();
        reader.read();
        v.position.z += 1;
        expect(reader.read().entities).toEqual([v]);
        v.position.set(4, 5, 6);
        expect(reader.read().entities).toEqual([v]);
        const held = v.position;
        v.position = new Vector3(7, 8, 9);
        expect(v.position).toBe(held);
        expect(held.toArray()).toEqual([7, 8, 9]);
        expect(reader.read().entities).toEqual([v]);
        const copy = v.position.clone();
        expect(copy).not.toBeInstanceOf(JournaledPosition);
        copy.x = 0;
        expect(reader.read().entities).toEqual([]);
        expect(v.position.distanceTo(new Vector3(7, 8, 10))).toBe(1);
    });
});
