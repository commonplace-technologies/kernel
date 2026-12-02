/**
 * ADR-120 D5 — the inventory of callers that relied on a vertex sharing
 * its point with them, pinned (empty).
 *
 * Before ADR-120 P2, `addVertex(p)` kept `p` as the vertex's position: a
 * caller that changed `p` afterwards moved the vertex, behind the
 * journal's back. Since P2 a journaled vertex owns its point (D2):
 * `addVertex` copies `p`, and `vertex.position = p` copies `p` in. A
 * caller that changes `p` after handing it over no longer moves the
 * vertex.
 *
 * An audit found no such caller: every `addVertex` in `src` passes a
 * fresh vector (`new Vector3`, `.clone()`) or one it does not touch again,
 * and nothing in `src` assigns a vertex's `position`. This test keeps it
 * so. It reads every non-test file under `src/` for `addVertex(x)` where
 * `x` is a name (not a fresh vector), and fails when `x` is written in
 * place (`x.set(…)`, `x.add(…)`, `x.x = …`, …) within the 80 lines that
 * follow. Move the vertex instead (`vertex.position.copy(…)`), or, if
 * the write is to a vector the vertex no longer needs, list it here with
 * the reason.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SRC = join(__dirname, '..', '..');

/** `file:line` → why the write after `addVertex` is not a move of the vertex. */
const ALLOWED = new Map<string, string>([]);

const IN_PLACE = /\.(set|copy|add|sub|addScaledVector|multiplyScalar|divideScalar|applyMatrix3|applyMatrix4|applyQuaternion|applyAxisAngle|lerp|normalize|negate|setX|setY|setZ|setComponent|cross|projectOnPlane|projectOnVector|reflect)\(|\.[xyz]\s*[+\-*/]?=(?!=)/;

function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) sourceFiles(p, out);
        else if (/\.tsx?$/.test(name) && !/\.test\.|\.testutil\./.test(name)) out.push(p);
    }
    return out;
}

function escape(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

describe('ADR-120 D5 — no caller moves a vertex through the vector it handed to addVertex', () => {
    it('finds no in-place write to a vector after it was handed to addVertex', () => {
        const found: string[] = [];
        for (const file of sourceFiles(SRC)) {
            const lines = readFileSync(file, 'utf8').split('\n');
            lines.forEach((line, i) => {
                const m = /addVertex\(([A-Za-z_][\w.[\]]*)\s*[,)]/.exec(line);
                if (!m || /addVertex\(\w+:/.test(line)) return;
                const written = new RegExp(escape(m[1]) + IN_PLACE.source);
                const after = lines.slice(i + 1, i + 81);
                const at = after.findIndex((l) => written.test(l));
                if (at < 0) return;
                const key = `${relative(SRC, file).split(sep).join('/')}:${i + 1}`;
                if (!ALLOWED.has(key)) found.push(`${key} → line ${i + at + 2}: ${after[at].trim()}`);
            });
        }
        expect(found).toEqual([]);
    });
});
