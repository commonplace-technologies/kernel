/**
 * ADR-110 phase 1 — every fixture document saves as it did before the
 * radial ring existed (ADR-110 D9, decision: no format bump).
 *
 * Every fixture document there is (`*.json` and `*.cpt` under `src/`,
 * `tests/` and `docs/contracts/`, every mesh payload in each, as
 * `SlitLoadMigration.fixtures.test.ts` finds them) is loaded and saved.
 * Per payload:
 *
 * - the document carries no `radialNext` key, and every loaded half-edge
 *   has `radialNext === null` (each edge has one use);
 * - the save writes no `radialNext` key, and every half-edge record has
 *   only the keys the save wrote before ADR-110, in the same order, so
 *   the bytes are the ones the earlier save wrote;
 * - rule 29 reports nothing, and a second load saves byte-identically.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { checkRadialRings } from './RadialRing';

type Rec = Record<string, unknown> & { id: string };
type Payload = { vertices: unknown[]; halfEdges: Rec[]; faces?: Rec[] };

const REPO = join(__dirname, '..', '..', '..', '..', '..');
// A root the tree does not have (the kernel repository has no src/ or docs/contracts/) is skipped.
const ROOTS = ['packages', 'src', 'tests', join('docs', 'contracts')].filter((r) => existsSync(join(REPO, r)));

function documents(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        // A package's manifest and TypeScript project are configuration, not documents.
        if (name === 'node_modules' || name === 'package.json' || name === 'tsconfig.json') continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) documents(p, out);
        else if (name.endsWith('.json') || name.endsWith('.cpt')) out.push(p);
    }
    return out;
}

function payloads(o: unknown, out: Payload[] = []): Payload[] {
    if (Array.isArray(o)) {
        for (const x of o) payloads(x, out);
    } else if (o && typeof o === 'object') {
        const r = o as Record<string, unknown>;
        if (Array.isArray(r.halfEdges) && Array.isArray(r.vertices)) out.push(r as unknown as Payload);
        for (const v of Object.values(r)) payloads(v, out);
    }
    return out;
}

/** The half-edge keys the save wrote before ADR-110, in the order it wrote them. */
const PRE_ADR110_KEYS = [
    'id', 'vertex', 'twin', 'next', 'prev', 'face', 'isSoft', 'curve', 'lineage', 'attachedToEdgeId', 'curveForward', 'rotationNext',
];

describe('ADR-110 phase 1 — every fixture document saves byte for byte as before', () => {
    const docs = ROOTS.flatMap((r) => documents(join(REPO, r)))
        .map((p) => ({ path: relative(REPO, p), payloads: payloads(JSON.parse(readFileSync(p, 'utf8'))) }))
        .filter((d) => d.payloads.length > 0);

    it('finds the fixture documents', () => {
        // A floor (seventeen when ADR-109's migration test was written), so
        // a moved fixture directory is noticed.
        expect(docs.length).toBeGreaterThanOrEqual(17);
    });

    for (const { path, payloads: ps } of docs) {
        it(path, () => {
            for (const p of ps) {
                expect(JSON.stringify(p)).not.toContain('radialNext');
                const mesh = new HalfEdgeMesh();
                mesh.fromJSON(p as unknown as Parameters<HalfEdgeMesh['fromJSON']>[0]);
                for (const h of mesh.halfEdges.values()) expect(h.radialNext).toBeNull();
                expect(checkRadialRings(mesh)).toEqual([]);

                const saved = mesh.toJSON();
                const text = JSON.stringify(saved);
                expect(text).not.toContain('radialNext');
                for (const r of saved.halfEdges as Rec[]) {
                    const keys = Object.keys(r);
                    const order = keys.map((k) => PRE_ADR110_KEYS.indexOf(k));
                    expect(order.every((i) => i >= 0), `${r.id}: ${keys.join(', ')}`).toBe(true);
                    expect([...order].sort((x, y) => x - y)).toEqual(order);
                }
                const again = new HalfEdgeMesh();
                again.fromJSON(JSON.parse(text));
                expect(JSON.stringify(again.toJSON())).toBe(text);
            }
        });
    }
});
