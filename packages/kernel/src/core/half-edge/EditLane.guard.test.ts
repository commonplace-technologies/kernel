/**
 * The edit lane stays off a host's first paint (`EditLane.ts`, issue 763).
 *
 * A host that loads the lane lazily keeps `HalfEdgeMesh` and the face
 * drawing on its first paint. A bundler places a module by static
 * reachability, so one static value import from those modules of a
 * module `EditLaneImpl.ts` re-exports puts that module, and what it
 * imports, back on every host's first paint. This walks the static value
 * imports (`import type` erases and is skipped) and fails with the chain.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const core = resolve(here, '..');

/** The modules a host draws an empty document with. */
const ROOTS = ['half-edge/HalfEdgeMesh.ts', 'half-edge/FaceDetection.ts', 'half-edge/KernelTessellation.ts'];

function resolveImport(from: string, spec: string): string | null {
    if (!spec.startsWith('.')) return null;
    const base = resolve(dirname(from), spec);
    for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
        if (existsSync(c) && c.match(/\.tsx?$/)) return c;
    }
    return null;
}

/** Static value imports and re-exports of `file`. */
function valueImports(file: string): string[] {
    const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const out: string[] = [];
    const re = /^\s*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm;
    for (let m = re.exec(src); m; m = re.exec(src)) {
        if (m[5]) { out.push(m[5]); continue; }
        if (m[2]) continue;
        const clause = m[3];
        const braces = clause.match(/\{([\s\S]*)\}/);
        const outside = clause.replace(/\{[\s\S]*\}/, '').replace(/[,\s]/g, '');
        const named = braces ? braces[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
        if (!outside && named.length > 0 && named.every((n) => n.startsWith('type '))) continue;
        out.push(m[4]);
    }
    return out;
}

function laneMembers(): Set<string> {
    const impl = join(here, 'EditLaneImpl.ts');
    const out = new Set<string>();
    for (const spec of valueImports(impl)) {
        const f = resolveImport(impl, spec);
        if (f) out.add(f);
    }
    return out;
}

describe('the edit lane stays off first paint', () => {
    it('no first-paint module reaches a module EditLaneImpl re-exports through a static import', () => {
        const members = laneMembers();
        expect(members.size).toBeGreaterThan(40);
        const parent = new Map<string, string | null>();
        const queue: string[] = [];
        for (const r of ROOTS) { const f = join(core, r); parent.set(f, null); queue.push(f); }
        const hits: string[] = [];
        while (queue.length > 0) {
            const f = queue.shift()!;
            for (const spec of valueImports(f)) {
                const t = resolveImport(f, spec);
                if (!t || parent.has(t) || t.endsWith('EditLaneImpl.ts')) continue;
                parent.set(t, f);
                if (members.has(t)) {
                    const chain: string[] = [];
                    for (let c: string | null = t; c; c = parent.get(c) ?? null) chain.unshift(relative(core, c));
                    hits.push(chain.join(' -> '));
                    continue;
                }
                queue.push(t);
            }
        }
        expect(hits).toEqual([]);
    });
});
