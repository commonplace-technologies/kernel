/**
 * Wires drawn into a flat face, met at a vertex where no face is yet
 * (DeepCAD 0096-00965930, two unions inside a push). With only wires at
 * the vertex, the vertex sort ordered them in the plane's canonical sense,
 * which can run against the face holding them. Once a later cut divided
 * the face, the ring put a wire in the sector of the wrong piece: the wire
 * lay in no piece's region, the face was not divided, and the imprinted
 * operand came out with half a hole (`imprint:invalid`), so the BSP engine
 * answered. The wires now take the sense of the flat face they are drawn
 * into.
 *
 * `prism` is the call the corpus refused. `hWires` is the other union of
 * that push, H-shaped wires on a prism's side, which a cut ending on a wire
 * (`ExactBoolean.cutEndsOnWire.test.ts`) turned invalid the same way before
 * this. `capRim` is DeepCAD 0090-00901884, a difference whose cap rim arc
 * was left loose in B (`sew:reverse-unsupported`).
 *
 * Each fixture is the exact Boolean as the corpus run asked it, by
 * `meshToJSON`: `op`, A and B.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(name: string): { op: 'union' | 'difference'; a: HalfEdgeMesh; b: HalfEdgeMesh } {
    const d = JSON.parse(readFileSync(new URL(`./ExactBoolean.wireFanInFace.${name}.fixture.json`, import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return { op: d.op, a, b };
}

const volume = (m: HalfEdgeMesh): number => computeMassProperties(m).volume!;

describe('wires drawn into a flat face take its sense (DeepCAD 0096-00965930, 0090-00901884)', () => {
    for (const name of ['prism', 'hWires', 'capRim']) {
        it(`${name}: exact, valid, and the volume the operands give`, () => {
            const { op, a, b } = operands(name);
            const va = volume(a), vb = volume(b);
            const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
            if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            const s = operands(name);
            const shared = withOperandWeld([s.a, s.b], () => exactBoolean(s.a, s.b, 'intersection'));
            if (shared.kind !== 'exact') throw new Error(`the intersection refused at ${shared.stage}: ${shared.reason}`);
            const vs = volume(shared.mesh);
            const want = op === 'union' ? va + vb - vs : va - vs;
            expect(Math.abs(volume(r.mesh) - want)).toBeLessThan(1e-9 * Math.max(va, vb));
        }, 120_000);
    }
});
