/**
 * ADR-080 Phase 0 — fuzz-equivalence harness.
 *
 * Replays randomized planar sketch scripts (draw + erase on z=0, endpoints
 * snapped to a coarse grid to force coincidences) against BOTH substrates:
 *
 *   (a) the standalone `Arrangement2D` (faces DERIVED as bounded 2-cells);
 *   (b) the legacy kernel path — `HalfEdgeMesh.makeFaceEdgeWithCrossings`
 *       for draws, `legacyEraseEdges` (EraseController) for
 *       erases
 *
 * and compares bounded-face COUNT and the multiset of net face AREAS
 * (relative tolerance 1e-6). Divergences do NOT fail the suite — they are
 * the spike's findings: each one is collected, classified, and printed
 * with its reproducing script. What DOES gate: the arrangement's own
 * ORDER-INVARIANCE (same segment set, shuffled insertion order ⇒ identical
 * cells) — the acceptance bar the event cascade cannot meet. The kernel's
 * order-invariance is RECORDED, never asserted.
 *
 * Seeded PRNG (mulberry32) throughout — every failure reproduces from the
 * printed script.
 *
 * PHASE 1 ADDITION (the ADR-080 open-question-5 flag-removal gate): the
 * same corpus ALSO replays against the kernel on the arrangement route —
 * draws via `sketchDrawSegment`, erases via `eraseEdges` (which routes
 * through the D4 sync) — and there the equivalence IS asserted:
 * exact face-count + area-multiset agreement with the arrangement on
 * every script, with the per-op validator armed so every sync
 * postcondition is `validateMesh`-clean. Legacy-route kernel divergences
 * remain recorded findings, never failures.
 *
 * NOTE: since Phase 1 the sync (`ArrangementFaceSync.ts`) also bridges
 * the two substrates by design; this file plus the sync are the
 * arrangement files that import the half-edge kernel.
 */
import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { eraseEdges, legacyEraseEdges } from '../controller/EraseController';
import {
    enableEdgeConstructionValidation,
    disableEdgeConstructionValidation,
} from '../half-edge/DevEdgeConstructionValidation';
import { Arrangement2D, type SegmentId } from './Arrangement2D';
import { sketchDrawSegment } from './ArrangementFaceSync';
import type { Pt } from './predicates';

/**
 * FINDING (recorded 2026-07-04, triage of the first fuzz run): the kernel
 * draw path is UUID-NONDETERMINISTIC — the identical 3-segment script
 *   draw (1,0)→(6,6); draw (4,0)→(6,6); draw (5,0)→(2,5)
 * produced F=0 in 10 of 12 in-process replays and the correct F=1
 * triangle in the other 2. Entity ids are `uuidv4()`; some id-ordered
 * traversal in the splitEdgesBySegment → detectFace cascade flips the
 * outcome. (One long-tail replay also non-terminated — killed after
 * ~9 min of pegged CPU.) To keep THIS harness reproducible, the uuid
 * module is pinned to a seeded counter, reset per replay — with pinned
 * ids every replay of a script is identical, so every divergence below
 * reproduces from its printed script.
 */
const uuidState = vi.hoisted(() => ({ n: 0 }));
// Mesh ids drew on this stream as `uuidv4()` until `randomUuid`; keep them on it so the ids interleave as before.
vi.mock('../half-edge/EntityId', async (importOriginal) => {
    const v4 = () => `fuzz-id-${(uuidState.n++).toString(36).padStart(10, '0')}`;
    return { ...await importOriginal<typeof import('../half-edge/EntityId')>(), randomUuid: () => v4() };
});

// ---------------------------------------------------------------------------
// Script model + seeded PRNG
// ---------------------------------------------------------------------------

type Step =
    | { op: 'draw'; a: [number, number]; b: [number, number] }
    | { op: 'erase'; draw: number }; // index of a prior draw step

type Script = Step[];

/** mulberry32 — small, seeded, good-enough PRNG for reproducible fuzz. */
function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const GRID = 6; // coarse grid 0..6 forces crossings / T-junctions / re-draws

function genScript(rand: () => number, steps: number): Script {
    const script: Script = [];
    const liveDraws: number[] = [];
    for (let i = 0; i < steps; i++) {
        const canErase = liveDraws.length > 0 && rand() < 0.22;
        if (canErase) {
            const k = Math.floor(rand() * liveDraws.length);
            const drawIdx = liveDraws.splice(k, 1)[0];
            script.push({ op: 'erase', draw: drawIdx });
            continue;
        }
        const gp = (): [number, number] => [
            Math.floor(rand() * (GRID + 1)),
            Math.floor(rand() * (GRID + 1)),
        ];
        const a = gp();
        let b = gp();
        let guard = 0;
        while (b[0] === a[0] && b[1] === a[1] && guard++ < 20) b = gp();
        if (b[0] === a[0] && b[1] === a[1]) continue;
        liveDraws.push(script.length);
        script.push({ op: 'draw', a, b });
    }
    return script;
}

// ---------------------------------------------------------------------------
// Replay: arrangement substrate
// ---------------------------------------------------------------------------

interface FaceSummary {
    count: number;
    /** Sorted net areas (outer − holes). */
    areas: number[];
}

function replayArrangement(script: Script): FaceSummary {
    const arr = new Arrangement2D();
    const ids = new Map<number, SegmentId>();
    script.forEach((step, i) => {
        if (step.op === 'draw') {
            ids.set(i, arr.insertSegment({ x: step.a[0], y: step.a[1] }, { x: step.b[0], y: step.b[1] }));
        } else {
            const sid = ids.get(step.draw);
            if (sid !== undefined) arr.removeSegment(sid);
        }
    });
    const areas = arr
        .cells()
        .map((c) => c.area)
        .sort((x, y) => x - y);
    return { count: areas.length, areas };
}

// ---------------------------------------------------------------------------
// Replay: kernel substrate
// ---------------------------------------------------------------------------

const KERNEL_TOL = 1e-6;

function kernelWeld(mesh: HalfEdgeMesh, p: [number, number]) {
    const pos = new Vector3(p[0], p[1], 0);
    return mesh.findVertexAt(pos, KERNEL_TOL) ?? mesh.addVertex(pos);
}

/** All half-edge ids (one per pair) lying on the support of segment a→b. */
function kernelEdgesOnSegment(mesh: HalfEdgeMesh, a: [number, number], b: [number, number]): Set<string> {
    const A: Pt = { x: a[0], y: a[1] };
    const B: Pt = { x: b[0], y: b[1] };
    const abx = B.x - A.x;
    const aby = B.y - A.y;
    const len2 = abx * abx + aby * aby;
    const onSeg = (x: number, y: number): boolean => {
        const t = ((x - A.x) * abx + (y - A.y) * aby) / len2;
        if (t < -1e-9 || t > 1 + 1e-9) return false;
        const px = A.x + t * abx;
        const py = A.y + t * aby;
        return (x - px) * (x - px) + (y - py) * (y - py) <= KERNEL_TOL * KERNEL_TOL;
    };
    const ids = new Set<string>();
    const seen = new Set<string>();
    for (const he of mesh.halfEdges.values()) {
        if (seen.has(he.id)) continue;
        seen.add(he.id);
        if (he.twin) seen.add(he.twin.id);
        const p = he.twin ? he.twin.vertex.position : null;
        const q = he.vertex.position;
        if (!p) continue;
        if (Math.abs(p.z) > KERNEL_TOL || Math.abs(q.z) > KERNEL_TOL) continue;
        if (onSeg(p.x, p.y) && onSeg(q.x, q.y)) ids.add(he.id);
    }
    return ids;
}

function shoelace2(pts: Array<{ x: number; y: number }>): number {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        s += p.x * q.y - p.y * q.x;
    }
    return s;
}

function kernelFaceSummary(mesh: HalfEdgeMesh): FaceSummary {
    const areas: number[] = [];
    for (const face of mesh.faces.values()) {
        const outer = mesh.getFaceVertices(face, 'outer').map((v) => ({ x: v.position.x, y: v.position.y }));
        let net = Math.abs(shoelace2(outer)) / 2;
        for (let i = 0; i < face.innerLoops.length; i++) {
            const hole = mesh.getFaceVertices(face, i).map((v) => ({ x: v.position.x, y: v.position.y }));
            net -= Math.abs(shoelace2(hole)) / 2;
        }
        areas.push(net);
    }
    areas.sort((x, y) => x - y);
    return { count: areas.length, areas };
}

function replayKernel(script: Script): { summary: FaceSummary; threw: string | null } {
    uuidState.n = 0; // identical ids per replay → deterministic kernel behavior
    const mesh = new HalfEdgeMesh();
    try {
        for (const step of script) {
            if (step.op === 'draw') {
                const v1 = kernelWeld(mesh, step.a);
                const v2 = kernelWeld(mesh, step.b);
                if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
            } else {
                const src = script[step.draw];
                if (src.op !== 'draw') continue;
                const ids = kernelEdgesOnSegment(mesh, src.a, src.b);
                if (ids.size > 0) legacyEraseEdges(mesh, ids);
            }
        }
        return { summary: kernelFaceSummary(mesh), threw: null };
    } catch (e) {
        return { summary: kernelFaceSummary(mesh), threw: e instanceof Error ? e.message : String(e) };
    }
}

/**
 * Phase 1 — replay through the ROUTED kernel path (the arrangement
 * route): draws via `sketchDrawSegment`, erases via `eraseEdges` (both
 * route through the D4 sync on the pure z=0 plane). The caller owns the
 * validator setup; entity ids stay pinned via the uuid
 * mock, so failures reproduce from the printed script.
 */
function replayKernelSynced(script: Script): { summary: FaceSummary; threw: string | null } {
    uuidState.n = 0;
    const mesh = new HalfEdgeMesh();
    try {
        for (const step of script) {
            if (step.op === 'draw') {
                const v1 = kernelWeld(mesh, step.a);
                const v2 = kernelWeld(mesh, step.b);
                if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
            } else {
                const src = script[step.draw];
                if (src.op !== 'draw') continue;
                const ids = kernelEdgesOnSegment(mesh, src.a, src.b);
                if (ids.size > 0) eraseEdges(mesh, ids);
            }
        }
        return { summary: kernelFaceSummary(mesh), threw: null };
    } catch (e) {
        return { summary: kernelFaceSummary(mesh), threw: e instanceof Error ? e.message : String(e) };
    }
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

function areasMatch(a: number[], b: number[], relTol = 1e-6): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (Math.abs(a[i] - b[i]) > relTol * Math.max(1, Math.abs(a[i]), Math.abs(b[i]))) return false;
    }
    return true;
}

interface Divergence {
    seed: number;
    kind: 'kernel-exception' | 'face-count' | 'face-areas';
    detail: string;
    script: Script;
}

function classify(seed: number, script: Script, arr: FaceSummary, kernel: { summary: FaceSummary; threw: string | null }): Divergence | null {
    if (kernel.threw) {
        return { seed, kind: 'kernel-exception', detail: kernel.threw, script };
    }
    if (arr.count !== kernel.summary.count) {
        return {
            seed,
            kind: 'face-count',
            detail: `arrangement=${arr.count} kernel=${kernel.summary.count} (arrAreas=[${arr.areas.map((x) => x.toFixed(3))}] kernelAreas=[${kernel.summary.areas.map((x) => x.toFixed(3))}])`,
            script,
        };
    }
    if (!areasMatch(arr.areas, kernel.summary.areas)) {
        return {
            seed,
            kind: 'face-areas',
            detail: `arrAreas=[${arr.areas.map((x) => x.toFixed(6))}] kernelAreas=[${kernel.summary.areas.map((x) => x.toFixed(6))}]`,
            script,
        };
    }
    return null;
}

/**
 * Shrink a diverging script: greedily drop steps while the divergence
 * persists. Kernel replays are expensive (the full detectFace cascade per
 * drawn sub-edge), so the shrink runs on a bounded replay budget — a
 * partially-shrunk repro is still a repro.
 */
function shrink(seed: number, script: Script, budget = 80): Script {
    let current = script;
    let improved = true;
    let replays = 0;
    const diverges = (s: Script): boolean => {
        replays++;
        if (process.env.FUZZ_TRACE) process.stdout.write(`[shrink-cand] seed=${seed} ${JSON.stringify(s)}\n`);
        const arr = replayArrangement(s);
        const kernel = replayKernel(s);
        return classify(seed, s, arr, kernel) !== null;
    };
    while (improved && replays < budget) {
        improved = false;
        for (let i = current.length - 1; i >= 0 && replays < budget; i--) {
            const referenced = current.some((st, j) => st.op === 'erase' && st.draw === i && j !== i);
            if (referenced) continue;
            const candidate = current
                .filter((_, j) => j !== i)
                .map((st) => (st.op === 'erase' && st.draw > i ? { ...st, draw: st.draw - 1 } : st));
            if (diverges(candidate)) {
                current = candidate;
                improved = true;
                break;
            }
        }
    }
    return current;
}

// ---------------------------------------------------------------------------
// The harness
// ---------------------------------------------------------------------------

/** Env-tunable for local triage: `FUZZ_SCRIPTS=20 npx vitest run …`. */
const SCRIPT_COUNT = Number(process.env.FUZZ_SCRIPTS ?? 200);
const BASE_SEED = 0x080_2026;

/** Findings go to raw stdout — vitest's console interception hides `console.log` summaries. */
function log(line: string): void {
    process.stdout.write(`${line}\n`);
}

describe('ADR-080 fuzz-equivalence: Arrangement2D vs kernel detectFace/eraseEdges', () => {
    it(`replays ${SCRIPT_COUNT} random sketch scripts and reports divergences (findings, not failures)`, () => {
        const divergences: Divergence[] = [];
        let clean = 0;
        for (let s = 0; s < SCRIPT_COUNT; s++) {
            if (s % 20 === 0) process.stdout.write(`[ADR-080 fuzz] …script ${s}/${SCRIPT_COUNT}\n`);
            const seed = BASE_SEED + s;
            const rand = mulberry32(seed);
            const script = genScript(rand, 6 + Math.floor(rand() * 9)); // 6–14 steps
            const arr = replayArrangement(script);
            const kernel = replayKernel(script);
            const d = classify(seed, script, arr, kernel);
            if (d) divergences.push(d);
            else clean++;
        }
        // Shrink a bounded sample per class (kernel replays are expensive).
        const shrunkPerKind = new Map<string, number>();
        for (const d of divergences) {
            const n = shrunkPerKind.get(d.kind) ?? 0;
            if (n >= 3) continue;
            shrunkPerKind.set(d.kind, n + 1);
            d.script = shrink(d.seed, d.script);
        }

        const byKind = new Map<string, Divergence[]>();
        for (const d of divergences) {
            (byKind.get(d.kind) ?? byKind.set(d.kind, []).get(d.kind)!).push(d);
        }
        log(`\n[ADR-080 fuzz] scripts=${SCRIPT_COUNT} clean=${clean} divergent=${divergences.length}`);
        for (const [kind, list] of byKind) {
            log(`\n[ADR-080 fuzz] divergence class '${kind}': ${list.length} scripts`);
            for (const d of list.slice(0, 3)) {
                log(`  seed=${d.seed} ${d.detail}`);
                log(`  repro (shrunk): ${JSON.stringify(d.script)}`);
            }
            if (list.length > 3) log(`  … and ${list.length - 3} more`);
        }

        // The suite gates on the HARNESS functioning, not on kernel
        // equivalence: divergences are the spike's findings. But if the
        // arrangement disagrees with the kernel on EVERY script, the
        // arrangement itself is broken — sanity-gate on a majority match.
        expect(clean).toBeGreaterThan(SCRIPT_COUNT / 2);
    }, 120_000);

    it(
        `flag-removal gate (ADR-080 Phase 1): ${SCRIPT_COUNT} scripts on the arrangement route match the arrangement EXACTLY`,
        () => {
            enableEdgeConstructionValidation(); // every sync postcondition validateMesh-clean
            let checked = 0;
            try {
                for (let s = 0; s < SCRIPT_COUNT; s++) {
                    if (s % 20 === 0) process.stdout.write(`[ADR-080 fuzz arrangement route] …script ${s}/${SCRIPT_COUNT}\n`);
                    const seed = BASE_SEED + s;
                    const rand = mulberry32(seed);
                    const script = genScript(rand, 6 + Math.floor(rand() * 9));
                    const arr = replayArrangement(script);
                    const kernel = replayKernelSynced(script);
                    const label = `seed=${seed} script=${JSON.stringify(script)}`;
                    expect(kernel.threw, `kernel threw: ${kernel.threw} — ${label}`).toBeNull();
                    expect(
                        kernel.summary.count,
                        `face count (arrAreas=[${arr.areas.map((x) => x.toFixed(6))}] kernelAreas=[${kernel.summary.areas.map((x) => x.toFixed(6))}]) — ${label}`,
                    ).toBe(arr.count);
                    expect(
                        areasMatch(arr.areas, kernel.summary.areas),
                        `area multiset (arrAreas=[${arr.areas.map((x) => x.toFixed(9))}] kernelAreas=[${kernel.summary.areas.map((x) => x.toFixed(9))}]) — ${label}`,
                    ).toBe(true);
                    checked++;
                }
            } finally {
                disableEdgeConstructionValidation();
            }
            log(`\n[ADR-080 fuzz] arrangement-route equivalence: ${checked}/${SCRIPT_COUNT} scripts exact (count + area multiset)`);
        },
        240_000,
    );

    it('order-invariance: the arrangement is a function of the segment SET (asserted); the kernel is recorded', () => {
        const N_SETS = 30;
        const N_SHUFFLES = 5;
        let kernelInvariant = 0;
        let kernelVariant = 0;
        const kernelVariantExamples: string[] = [];

        for (let s = 0; s < N_SETS; s++) {
            const seed = BASE_SEED ^ (s * 2654435761);
            const rand = mulberry32(seed);
            const script = genScript(rand, 5 + Math.floor(rand() * 6)).filter(
                (st): st is Extract<Step, { op: 'draw' }> => st.op === 'draw',
            );
            if (script.length < 3) continue;

            const arrSignatures = new Set<string>();
            const kernelSignatures = new Set<string>();
            for (let k = 0; k < N_SHUFFLES; k++) {
                const shuffled = [...script];
                for (let i = shuffled.length - 1; i > 0; i--) {
                    const j = Math.floor(rand() * (i + 1));
                    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
                }
                const arr = replayArrangement(shuffled);
                arrSignatures.add(`${arr.count}|${arr.areas.map((x) => x.toFixed(9)).join(',')}`);
                const kr = replayKernel(shuffled);
                kernelSignatures.add(
                    kr.threw
                        ? `THREW:${kr.threw}`
                        : `${kr.summary.count}|${kr.summary.areas.map((x) => x.toFixed(6)).join(',')}`,
                );
            }

            // THE spike acceptance bar: the arrangement must be order-invariant.
            expect(
                arrSignatures.size,
                `arrangement order-variance on seed=${seed} set=${JSON.stringify(script)} → ${[...arrSignatures].join(' vs ')}`,
            ).toBe(1);

            // The kernel's verdict is a FINDING (recorded, never asserted).
            if (kernelSignatures.size === 1) kernelInvariant++;
            else {
                kernelVariant++;
                if (kernelVariantExamples.length < 3) {
                    kernelVariantExamples.push(
                        `seed=${seed} signatures=${JSON.stringify([...kernelSignatures])} set=${JSON.stringify(script)}`,
                    );
                }
            }
        }

        log(
            `\n[ADR-080 fuzz] kernel order-invariance: invariant=${kernelInvariant} variant=${kernelVariant} (of ${kernelInvariant + kernelVariant} sets × ${N_SHUFFLES} shuffles)`,
        );
        for (const ex of kernelVariantExamples) log(`  kernel order-variant: ${ex}`);
    }, 120_000);
});
