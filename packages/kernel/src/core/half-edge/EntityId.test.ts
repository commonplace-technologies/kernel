/**
 * ADR-122 D4 — new kernel entity ids are counted (`EntityId.ts`).
 *
 * Ids are short and unique, every builder mints them through
 * `newEntityId` (a `uuidv4()` call in the kernel's code fails the guard
 * below, outside the mesh's own id and an operation stamp), a document's
 * ids survive a save and load unchanged, UUIDs included. That the fuzz
 * harnesses' failure signatures take counted ids out is pinned beside them.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { Vector3 } from '../math/linear';
import './CurvedSurfaceBuilders';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { ENTITY_ID_PATTERN, entityIdTag, newEntityId, randomUuid } from './EntityId';

const ROOT = join(__dirname, '..', '..', '..', '..', '..');
const KERNEL_DIRS = ['packages/kernel/src/core/half-edge', 'packages/kernel/src/core/bsp', 'packages/kernel/src/core/arrangement'];
/** The mesh's own id and an operation stamp are not entity ids; `randomUuid` mints them. */
const ALLOWED = new Set([
    'packages/kernel/src/core/half-edge/EntityId.ts:export function randomUuid(): string {',
    "packages/kernel/src/core/half-edge/HalfEdgeMesh.ts:/** The mesh's id. */ id: string = randomUuid();",
    'packages/kernel/src/core/half-edge/TracedTopologyStamp.ts:operationId: randomUuid(),',
]);

function sources(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) out.push(...sources(p));
        else if (/\.ts$/.test(name) && !/\.test\.ts$|testutil\.ts$/.test(name)) out.push(p);
    }
    return out;
}

function box(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
    return m;
}

describe('counted entity ids', () => {
    it('are short, unique and one word', () => {
        const ids = Array.from({ length: 5000 }, newEntityId);
        expect(new Set(ids).size).toBe(ids.length);
        for (const id of ids) {
            expect(id).toMatch(/^[0-9a-z]{8}_[0-9a-z]+$/);
            // Under half a UUID's 36 characters. Not a fixed 12: the counter is
            // per process, and in vitest's shared pool the files before this one
            // may already have drawn past 36^3 ids (a 4-digit suffix, 13 chars).
            expect(id.length).toBeLessThanOrEqual(16);
        }
        expect('x ' + ids[4321] + ' y').toMatch(ENTITY_ID_PATTERN);
    });

    it('name every entity a builder makes', () => {
        const m = box();
        const all = [...m.vertices.keys(), ...m.halfEdges.keys(), ...m.faces.keys()];
        expect(all.length).toBeGreaterThan(0);
        for (const id of all) expect(id).toMatch(/^[0-9a-z]{8}_[0-9a-z]+$/);
    });

    it('survive a save and load, and so do UUIDs from an older document', () => {
        const m = box();
        const json = m.toJSON();
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(json);
        expect([...loaded.halfEdges.keys()]).toEqual([...m.halfEdges.keys()]);
        expect(loaded.toJSON()).toEqual(json);

        const old = JSON.parse(JSON.stringify(json).replace(ENTITY_ID_PATTERN, (id) => `${id.padEnd(12, '0').slice(0, 8)}-0000-4000-8000-${id.slice(9).padStart(12, '0')}`));
        const reloaded = new HalfEdgeMesh();
        reloaded.fromJSON(old);
        expect(reloaded.toJSON()).toEqual(old);
    });

    it('a document from an earlier session that drew this tag never meets a new id', () => {
        // The earlier session drew this process's tag and counted far past
        // where this process stands; ids drawn after the load skip them all.
        const tag = entityIdTag();
        const ahead = (i: number) => `${tag}_${(parseInt(newEntityId().split('_')[1], 36) + 100_000 + i).toString(36)}`;
        const renamed = new Map<string, string>();
        const rename = (id: string) => renamed.get(id) ?? (renamed.set(id, ahead(renamed.size)), renamed.get(id)!);
        const json = JSON.parse(JSON.stringify(box().toJSON()).replace(ENTITY_ID_PATTERN, rename));
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(json);
        const held = new Set([...loaded.vertices.keys(), ...loaded.halfEdges.keys(), ...loaded.faces.keys()]);
        expect(held.size).toBeGreaterThan(0);
        const fresh = Array.from({ length: 200_000 }, newEntityId);
        expect(fresh.filter((id) => held.has(id))).toEqual([]);
        // And an edit on the loaded mesh adds entities, never overwrites one.
        const before = loaded.vertices.size;
        addCuboidShell(loaded, { min: new Vector3(5, 0, 0), max: new Vector3(6, 1, 1) });
        expect(loaded.vertices.size).toBe(before + 8);
    });

    it('are the only ids the kernel mints', () => {
        const found: string[] = [];
        for (const dir of KERNEL_DIRS) {
            for (const file of sources(join(ROOT, dir))) {
                const rel = relative(ROOT, file).split(sep).join('/');
                for (const line of readFileSync(file, 'utf8').split('\n')) {
                    const t = line.trim();
                    if (t.startsWith('*') || t.startsWith('//') || !/uuidv4\(\)|randomUUID\(|randomUuid\(\)/.test(t)) continue;
                    if (!ALLOWED.has(`${rel}:${t}`)) found.push(`${rel}: ${t}`);
                }
            }
        }
        expect(found).toEqual([]);
    });

    it('a mesh id is a version-4 UUID, minted without the uuid package', () => {
        const ids = new Set(Array.from({ length: 64 }, () => randomUuid()));
        expect(ids.size).toBe(64);
        for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(new HalfEdgeMesh().id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    });
});
