/**
 * ADR-309: one Boolean, one answer, however its operands are offered.
 * Kernel issue https://github.com/commonplace-technologies/kernel/issues/652 asks that the exact Boolean's coincidence decisions be
 * tested under the changes that should not change them:
 *
 * - **operand swap**: A ∪ B and B ∪ A, A ∩ B and B ∩ A, and A − B read
 *   from the swapped imprint; each operand's pieces classify the same
 *   (in, out, on with the same or the opposed sense) whichever side it is;
 * - **rigid motion**: both operands turned and moved off the origin by
 *   ten diagonals, by one seeded motion;
 * - **scale**: the cases built at 1/100 and 100 times their size, within
 *   the band the kernel scales to its operands (ADR-083, ADR-133);
 * - and the volumes keep inclusion–exclusion, as the metamorphic check
 *   reads them (an empty intersection counts as 0).
 *
 * What is compared is what the Boolean decided, not its ids: the imprint's
 * classification of each operand's pieces (counts by side and sense), each
 * result's outcome (a solid, or the refusal's stage and reason), its
 * volume and area, and its faces counted by surface kind. The cases are
 * the OpenCASCADE primitives the metamorphic check found frame-dependent
 * (pull request 108; `ExactBoolean.rigidMotion.test.ts`), and coincident
 * boxes and a rod in a block, where the decisions are coincidences.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { prepareExactBoolean, sewExactBoolean, type PieceSide } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { meshOf } from '../half-edge/ModelTable';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 300_000;
/** Volumes and areas agree within this share of the operands' own (the metamorphic check's `MM_REL`). */
const REL = 1e-6;

type Op = 'union' | 'intersection' | 'difference';
const OPS: readonly Op[] = ['union', 'intersection', 'difference'];

interface Answer { outcome: string; volume?: number; area?: number; kinds?: string }
interface Reading { prepared: string; sideA?: string; sideB?: string; answers: Partial<Record<Op, Answer>> }

/** Pieces counted by side and sense: `in 3, on/same 1, out 5`. */
function tally(sides: ReadonlyMap<string, PieceSide>): string {
    const n = new Map<string, number>();
    for (const s of sides.values()) { const k = s.side === 'on' ? `on/${s.sense ?? '?'}` : s.side; n.set(k, (n.get(k) ?? 0) + 1); }
    return [...n.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([k, c]) => `${k} ${c}`).join(', ');
}

/** The imprint's classification and each Boolean's answer for `a` and `b`. */
function read(a: HalfEdgeMesh, b: HalfEdgeMesh, ops: readonly Op[] = OPS): Reading {
    return withOperandWeld([a, b], () => {
        const p = prepareExactBoolean(a, b);
        if ('kind' in p) return { prepared: `refused ${p.stage}:${p.reason}`, answers: {} };
        const answers: Partial<Record<Op, Answer>> = {};
        for (const op of ops) {
            const r = sewExactBoolean(p, op);
            if (r.kind !== 'exact') { answers[op] = { outcome: r.kind === 'refused' ? `refused ${r.stage}:${r.reason}` : r.kind }; continue; }
            let area = 0;
            const kinds = new Map<string, number>();
            for (const f of r.mesh.faces.values()) {
                area += computeFaceSurfaceArea(r.mesh, f);
                kinds.set(f.surface.kind, (kinds.get(f.surface.kind) ?? 0) + 1);
            }
            answers[op] = {
                outcome: 'solid',
                volume: computeSignedVolume(r.mesh),
                area,
                kinds: [...kinds.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([k, c]) => `${k} ${c}`).join(', '),
            };
        }
        return { prepared: 'imprinted', sideA: tally(p.sideA), sideB: tally(p.sideB), answers };
    });
}

/** Every way `got` reads `want` differently: volumes scaled by `s`³, areas by `s`². */
function differences(want: Reading, got: Reading, size: { volume: number; area: number }, s = 1): string[] {
    const out: string[] = [];
    if (want.prepared !== got.prepared) return [`imprint: ${want.prepared} / ${got.prepared}`];
    if (want.sideA !== got.sideA) out.push(`A's pieces: ${want.sideA} / ${got.sideA}`);
    if (want.sideB !== got.sideB) out.push(`B's pieces: ${want.sideB} / ${got.sideB}`);
    for (const op of Object.keys(want.answers) as Op[]) {
        const w = want.answers[op]!, g = got.answers[op];
        if (!g) continue;
        if (w.outcome !== g.outcome) { out.push(`${op}: ${w.outcome} / ${g.outcome}`); continue; }
        if (w.outcome !== 'solid') continue;
        if (Math.abs(w.volume! - g.volume! / s ** 3) > REL * size.volume) out.push(`${op} volume ${w.volume} / ${g.volume! / s ** 3}`);
        if (Math.abs(w.area! - g.area! / s ** 2) > REL * size.area) out.push(`${op} area ${w.area} / ${g.area! / s ** 2}`);
        if (w.kinds !== g.kinds) out.push(`${op} faces: ${w.kinds} / ${g.kinds}`);
    }
    return out;
}

/** The operands' own volume and area, the scale the agreement is read at. */
function sizeOf(a: HalfEdgeMesh, b: HalfEdgeMesh): { volume: number; area: number } {
    let area = 0;
    for (const m of [a, b]) for (const f of m.faces.values()) area += computeFaceSurfaceArea(m, f);
    return { volume: Math.abs(computeSignedVolume(a)) + Math.abs(computeSignedVolume(b)), area };
}

/** A seeded generator (mulberry32), so a motion replays. */
function seeded(seed: number): () => number {
    let t0 = seed >>> 0;
    return () => {
        t0 = (t0 + 0x6d2b79f5) >>> 0;
        let t = t0;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** One rigid motion of the pair: a seeded turn about its center, then a shift of ten diagonals. */
function motionOf(a: HalfEdgeMesh, b: HalfEdgeMesh, seed: number): Matrix4 {
    const r = seeded(seed);
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const m of [a, b]) for (const v of m.vertices.values()) { lo.min(v.position); hi.max(v.position); }
    const c = lo.clone().add(hi).multiplyScalar(0.5);
    const shift = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar(10 * hi.distanceTo(lo));
    const q = new Quaternion(r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5).normalize();
    return new Matrix4().makeTranslation(c.x + shift.x, c.y + shift.y, c.z + shift.z)
        .multiply(new Matrix4().makeRotationFromQuaternion(q))
        .multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
}

/** A case's two operands, made afresh at scale `s` (1 for a file's). */
type Make = (s: number) => Promise<[HalfEdgeMesh, HalfEdgeMesh]>;

const box = (s: number, min: [number, number, number], max: [number, number, number]): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min).multiplyScalar(s), max: new Vector3(...max).multiplyScalar(s) });
    return m;
};

/** OpenCASCADE's primitives (`ExactBoolean.rigidMotion.*.step`, `ExactBoolean.wallHole.*.step`): read, not built, so not scaled. */
function stepCase(file: string): Make {
    return async () => {
        const read = await readStepBodies(new Uint8Array(readFileSync(join(__dirname, `ExactBoolean.${file}.step`))));
        if (!read.ok) throw new Error(`the file did not read: ${read.error.code}`);
        const solids = read.bodies.filter((x) => !x.open).map((x) => meshOf(x.model));
        if (solids.length !== 2) throw new Error(`${solids.length} solids`);
        return [solids[0], solids[1]];
    };
}

const CASES: ReadonlyArray<{ name: string; make: Make; scales: boolean }> = [
    { name: 'two boxes sharing part of a face (coplanar top and side)', scales: true, make: async (s) => [box(s, [0, 0, 0], [2, 2, 1]), box(s, [1, 1, 0], [3, 3, 1])] },
    { name: 'a box on a box, touching along a face', scales: true, make: async (s) => [box(s, [0, 0, 0], [2, 2, 1]), box(s, [0.5, 0.5, 1], [1.5, 1.5, 2])] },
    { name: 'two boxes whose tops lie 3e-8 apart (within the band)', scales: true, make: async (s) => [box(s, [0, 0, 0], [2, 2, 1]), box(s, [1, 1, 3e-8], [3, 3, 1 + 3e-8])] },
    {
        name: 'a rod through a block',
        scales: true,
        make: async (s) => {
            const { mesh: rod } = buildMonogonSolid({ center: new Vector3(0.3, -0.2, -1).multiplyScalar(s), axis: new Vector3(0, 0, 1), radius: 0.7 * s, height: 5 * s });
            return [box(s, [-2, -2, 0], [2, 2, 3]), rod];
        },
    },
    { name: 'OCCT ZE7: cylinders, axes square, touching at a point', scales: false, make: stepCase('rigidMotion.ze7') },
    { name: 'OCCT ZE8: cylinders touching at a point', scales: false, make: stepCase('rigidMotion.ze8') },
    { name: 'OCCT ZF1: a cut ending on a seam line', scales: false, make: stepCase('rigidMotion.zf1') },
    { name: 'OCCT ZL3: a torus whose tube centers on a cylinder\'s wall', scales: false, make: stepCase('rigidMotion.zl3') },
    { name: 'OCCT ZI5: a cylinder\'s top on a sphere\'s equator', scales: false, make: stepCase('rigidMotion.zi5') },
    { name: 'OCCT J1: a cylinder inside another, touching along a line', scales: false, make: stepCase('rigidMotion.j1') },
];

describe('exact Boolean: one answer under operand swap, rigid motion and scale (ADR-309)', () => {
    for (const { name, make, scales } of CASES) {
        describe(name, () => {
            it('operand swap: the same classifications and answers', async () => {
                const [a, b] = await make(1);
                const want = read(a, b);
                const got = read(b, a);
                const swapped: Reading = { prepared: got.prepared, sideA: got.sideB, sideB: got.sideA, answers: { union: got.answers.union, intersection: got.answers.intersection } };
                expect(differences(want, swapped, sizeOf(a, b))).toEqual([]);
            }, T);

            it('inclusion–exclusion: V(A ∪ B) + V(A ∩ B) = V(A) + V(B), V(A − B) = V(A) − V(A ∩ B)', async () => {
                const [a, b] = await make(1);
                const r = read(a, b);
                const size = sizeOf(a, b);
                const [va, vb] = [Math.abs(computeSignedVolume(a)), Math.abs(computeSignedVolume(b))];
                const v = (op: Op): number | undefined => {
                    const x = r.answers[op];
                    if (!x) return undefined;
                    if (x.outcome === 'solid') return x.volume;
                    return x.outcome === 'refused select:empty-result' ? 0 : undefined;
                };
                const [u, i, d] = [v('union'), v('intersection'), v('difference')];
                if (u !== undefined && i !== undefined) expect(Math.abs(u + i - va - vb)).toBeLessThan(REL * size.volume);
                if (d !== undefined && i !== undefined) expect(Math.abs(d - (va - i))).toBeLessThan(REL * size.volume);
            }, T);

            it('rigid motion: the same classifications and answers', async () => {
                const [a, b] = await make(1);
                const want = read(a, b);
                const m = motionOf(a, b, 652);
                for (const x of [a, b]) bakeRigidTransform(x, m);
                expect(differences(want, read(a, b), sizeOf(a, b))).toEqual([]);
            }, T);

            if (scales) {
                for (const s of [1e-2, 1e2]) {
                    it(`scale ${s}: the same classifications, volumes by s³, areas by s²`, async () => {
                        const [a, b] = await make(1);
                        const want = read(a, b);
                        const [x, y] = await make(s);
                        expect(differences(want, read(x, y), sizeOf(a, b), s)).toEqual([]);
                    }, T);
                }
            }
        });
    }
});
