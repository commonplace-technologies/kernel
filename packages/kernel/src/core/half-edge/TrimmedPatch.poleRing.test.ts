/**
 * Rule 27(d) reads a trimmed patch's loop in (u, v) with its collapsed
 * side opened, as the tessellator does (`openGridPole`). NIST FTC 10
 * AP242-e2, the corpus box subtract: face `bgj` is a corner patch whose
 * `v = 0` side is a pole. Its two straight edges reach the pole at
 * `u = 0` and leave it at `u = 1`, each read as two samples, so the loop
 * read without the pole closed with a chord straight across the domain,
 * from `(0, 1)` to `(1, 0)`. Cut by the cutter's plane, the face's new edge
 * bulges over that chord, and the face was refused as self-intersecting
 * in (u, v) though it is simple. The fixture is the face as the imprint
 * left it (`test-models/kernel/nist-ftc10-pole-corner-face.json`).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshFromJSON } from './HalfEdgeMeshIO';
import { validateMesh } from './MeshValidator';

const FIXTURE = join(__dirname, '..', '..', '..', '..', '..', 'test-models', 'kernel', 'nist-ftc10-pole-corner-face.json');

describe('rule 27(d): a trimmed patch through a pole', () => {
    it('reads the loop with the collapsed side opened: no self-intersection', () => {
        const mesh = new HalfEdgeMesh();
        meshFromJSON(mesh, JSON.parse(readFileSync(FIXTURE, 'utf8')));
        const errs = validateMesh(mesh).map(String);
        expect(errs.filter((e) => e.startsWith('Face 2t67n619_bgj'))).toEqual([]);
        expect(errs.filter((e) => e.includes('trimmed-patch'))).toEqual([]);
    });
});
