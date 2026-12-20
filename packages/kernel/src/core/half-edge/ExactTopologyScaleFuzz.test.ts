/**
 * ADR-083 — the multi-scale exact-topology fuzz corpus.
 *
 * ADR-083 gated the removal of
 * the `useExactTopology` flag on "a fuzz-equivalence corpus at three scales
 * (the ADR-080 Phase-1 pattern)". This suite was that corpus: it replayed
 * every script with the flag OFF and ON and classified each divergence
 * against an analytic band model. The gate held, and the flag was removed
 * 2026-10-19 (ADR-083 Phase 2); the absolute-tolerance path is gone, so
 * there is nothing left to compare against. What remains is the ON half: a
 * validity corpus for the exact-topology path at every scale.
 *
 * Seeded gesture scripts — cuboid shell authoring, top-face draws through
 * the `makeFaceEdgeWithCrossings` cascade (the cutter weld + point-in-face
 * predicates), NEAR-COINCIDENT endpoint probes (the weld band) and
 * heal-erases — are replayed at five geometry scales (the off-plane corner
 * nudges went with the auto-fold, 2026-10-18):
 *
 *   S = 5e-4  — SUB-WATCH (~0.5 mm); broke until `computePathNormal`'s
 *               `|Newell|²` degeneracy floor was made scale-relative (an
 *               absolute `1e-12` handed `detectFace`'s outer-boundary
 *               rejection an un-normalized normal, which minted a second
 *               face on the back of the base loop — the coplanar nested-shell throw),
 *   S = 2e-3  — the ADR's ~2 mm WATCH extreme (the absolute `1e-10`
 *               degenerate-area floor rejected the base rectangle here),
 *   S = 1e-2  — small, where an absolute weld band over-welds,
 *   S = 1     — unit / room scale (the calibration anchor),
 *   S = 1e2   — the ~100 m "site" extreme.
 *
 * All authored coordinates (and every probe displacement) are multiplied by
 * S, so a script is the SAME model at every size. Each replay emulates the
 * host's tolerance auto-scale (ADR-083 decision B): before every step,
 * `toleranceContext.linear` is re-derived from the live mesh AABB diagonal
 * via `contextLinearTolerance` — the same per-commit re-derive the app uses.
 *
 * THE GATE, per (seed, scale): the cuboid authors, no step throws, and the
 * result is `validateMesh`-clean (`KNOWN_ON_INVALID_SEEDS` is the triage
 * escape hatch, empty). Every finding prints seed, scale, and the replaying
 * script.
 *
 * Corpus size: `FUZZ83_SCRIPTS` seeds (default 80, CI-sane — each seed
 * replays 5×, once per scale). `FUZZ83_SCRIPTS=300 npx vitest run
 * packages/kernel/src/core/half-edge/ExactTopologyScaleFuzz.test.ts` for the sweep;
 * `FUZZ83_TRACE=1` for per-seed tracing; `FUZZ83_SKIP_SEEDS=<n>,<n>` to
 * skip-list a hang without a code edit (the bounded-walk discipline);
 * `FUZZ83_ONLY_SEEDS=<n>,<n>` to replay only those seeds (each must still
 * be within `FUZZ83_SCRIPTS`, since the offset drives the generator).
 *
 * Relationship to prior art: this reuses the ADR-080 R3 harness pattern
 * (`packages/kernel/src/core/arrangement/ArrangementFuzz3D.test.ts`) — seeded
 * mulberry32 script model, pinned uuid counter for deterministic replay,
 * wall-clock caps. The ADR-018 geometric fuzzer alphabet was considered
 * and rejected for this corpus: its op gates carry ABSOLUTE skip tolerances
 * (e.g. the `COINCIDENT_VERTEX_TOL_SQ = 1e-2` guard), which at
 * watch scale would veto essentially every op and starve the corpus — a
 * scale-blind harness cannot referee scale-relative predicates.
 */
import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import { eraseEdges } from '../controller/EraseController';
import { getLinearRel } from './useExactTopology';
import { toleranceContext, DEFAULT_TOLERANCES } from '../ToleranceContext';
import { contextLinearTolerance } from '../math/ScaleRelativeTolerance';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

// Deterministic entity ids (the ADR-080 Phase-0 finding: the kernel cascade
// is uuid-order-sensitive; pinned ids make every replay of a script
// identical, across scales and across runs).
const uuidState = vi.hoisted(() => ({ n: 0 }));
// Mesh ids drew on this stream as `uuidv4()` until `randomUuid`; keep them on it so the ids interleave as before.
vi.mock('./EntityId', async (importOriginal) => {
    const v4 = () => `fuzz83-id-${(uuidState.n++).toString(36).padStart(10, '0')}`;
    return { ...await importOriginal<typeof import('./EntityId')>(), randomUuid: () => v4() };
});

// ---------------------------------------------------------------------------
// Script model + seeded PRNG (unit-space; scaled at replay)
// ---------------------------------------------------------------------------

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

type P3 = [number, number, number];

/**
 * The three weld-probe magnitudes, as FRACTIONS of the cuboid's unit-space
 * AABB diagonal (so the probe scales with the model — the probe itself must
 * not be scale-blind):
 *  - 1e-10  coincident-intent: inside the relative weld band, so it welds;
 *  - 1e-5   just outside `LINEAR_REL × diagonal`, so it stays distinct —
 *           the probe the old absolute 1e-4 band welded at unit and small
 *           scale (the decision-B tightening);
 *  - 1e-3   distinct-intent, which the old absolute band over-welded at
 *           S = 1e-2.
 */
const WELD_PROBE_G = [1e-10, 1e-5, 1e-3] as const;

type Step =
    | { op: 'draw'; a: P3; b: P3 }
    /** b = anchor + g·diagUnit·dir — the near-coincident weld probe. */
    | { op: 'nearDraw'; a: P3; anchor: P3; g: number; dir: [number, number] }
    | { op: 'erase'; draw: number };

interface Script83 {
    /** Unit-space cuboid: min corner (x0, y0, 0), dims (w, d, h). */
    cuboid: { min: [number, number]; dims: [number, number, number] };
    steps: Step[];
}

/** Unit-space AABB diagonal of the authored cuboid. */
function cuboidDiag(s: Script83): number {
    const [w, d, h] = s.cuboid.dims;
    return Math.hypot(w, d, h);
}

/**
 * Generate one script. All coordinates land on a 0.1 grid with dims chosen
 * so face extents sit near 1 at unit scale — the calibration anchor for
 * `LINEAR_REL`. A script is plain draws, near-coincident probes and
 * erases, all on the flat top face.
 */
function genScript(rand: () => number): Script83 {
    const g10 = (lo: number, hi: number): number =>
        Math.round((lo + rand() * (hi - lo)) * 10) / 10;
    const w = g10(0.6, 1.4);
    const d = g10(0.6, 1.4);
    const h = g10(0.5, 1.0);
    const x0 = g10(0, 0.3);
    const y0 = g10(0, 0.3);
    const script: Script83 = { cuboid: { min: [x0, y0], dims: [w, d, h] }, steps: [] };
    const top = h;

    const corners: P3[] = [
        [x0, y0, top],
        [x0 + w, y0, top],
        [x0 + w, y0 + d, top],
        [x0, y0 + d, top],
    ];
    /** Interior top-face grid point (0.1 grid, ≥0.1 clear of the boundary). */
    const interior = (): P3 => [
        x0 + 0.1 + Math.round(rand() * (w - 0.2) * 10) / 10,
        y0 + 0.1 + Math.round(rand() * (d - 0.2) * 10) / 10,
        top,
    ];
    const pick = (): P3 => (rand() < 0.3 ? corners[Math.floor(rand() * 4)] : interior());

    const liveDraws: number[] = [];
    const nDraws = 2 + Math.floor(rand() * 4); // 2–5 draw-phase steps
    for (let i = 0; i < nDraws; i++) {
        if (liveDraws.length > 0 && rand() < 0.2) {
            const k = Math.floor(rand() * liveDraws.length);
            script.steps.push({ op: 'erase', draw: liveDraws.splice(k, 1)[0] });
            continue;
        }
        if (rand() < 0.35) {
            // Near-coincident weld probe: aim at a corner or an interior
            // grid point from a distinct interior start.
            const anchor = rand() < 0.5 ? corners[Math.floor(rand() * 4)] : interior();
            let a = interior();
            for (let t = 0; t < 6 && a[0] === anchor[0] && a[1] === anchor[1]; t++) a = interior();
            if (a[0] === anchor[0] && a[1] === anchor[1]) continue;
            const g = WELD_PROBE_G[Math.floor(rand() * WELD_PROBE_G.length)];
            const ang = (Math.floor(rand() * 8) * Math.PI) / 4;
            script.steps.push({
                op: 'nearDraw',
                a,
                anchor,
                g,
                dir: [Math.cos(ang), Math.sin(ang)],
            });
            liveDraws.push(script.steps.length - 1);
            continue;
        }
        const a = pick();
        let b = pick();
        for (let t = 0; t < 6 && a[0] === b[0] && a[1] === b[1]; t++) b = pick();
        if (a[0] === b[0] && a[1] === b[1]) continue;
        // Reject segments lying along the outer boundary (degenerate
        // collinear-overlap family — out of this corpus's scope).
        if (
            (a[0] === b[0] && (a[0] === x0 || a[0] === x0 + w)) ||
            (a[1] === b[1] && (a[1] === y0 || a[1] === y0 + d))
        )
            continue;
        script.steps.push({ op: 'draw', a, b });
        liveDraws.push(script.steps.length - 1);
    }

    return script;
}

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------

const REPLAY_TIMEOUT_MS = 10_000;

interface RunResult {
    /** `V/E/F/H` signature after each executed step (index-aligned). */
    stepSigs: string[];
    /** Step index of a thrown exception, or null. Run stops there. */
    threwAt: number | null;
    threwMsg: string | null;
    timedOut: boolean;
    /** Final validateMesh errors. */
    validation: string[];
}

function holeCount(mesh: HalfEdgeMesh): number {
    let H = 0;
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    return H;
}

function sig(mesh: HalfEdgeMesh): string {
    return `${mesh.vertices.size}/${mesh.halfEdges.size / 2}/${mesh.faces.size}/${holeCount(mesh)}`;
}

function chi(mesh: HalfEdgeMesh): number {
    return mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size - holeCount(mesh);
}

/** All logical-edge ids lying on the (scaled) support of a→b. */
function edgesOnSegment(mesh: HalfEdgeMesh, A: Vector3, B: Vector3, tol: number): Set<string> {
    const ab = new Vector3().subVectors(B, A);
    const len2 = ab.lengthSq();
    if (len2 === 0) return new Set();
    const proj = new Vector3();
    const onSeg = (p: Vector3): boolean => {
        const t = new Vector3().subVectors(p, A).dot(ab) / len2;
        if (t < -1e-9 || t > 1 + 1e-9) return false;
        proj.copy(A).addScaledVector(ab, t);
        return p.distanceToSquared(proj) <= tol * tol;
    };
    const ids = new Set<string>();
    const seen = new Set<string>();
    for (const he of mesh.halfEdges.values()) {
        if (seen.has(he.id)) continue;
        seen.add(he.id);
        if (!he.twin) continue;
        seen.add(he.twin.id);
        if (onSeg(he.twin.vertex.position) && onSeg(he.vertex.position)) ids.add(he.id);
    }
    return ids;
}

/**
 * Replay a script at geometry scale S. Emulates the host's tolerance auto-scale
 * before every step (per-commit re-derive of `toleranceContext.linear` from
 * the live mesh AABB); toleranceContext is restored in `finally`.
 */
function runScript(script: Script83, S: number): RunResult {
    uuidState.n = 0;
    const result: RunResult = {
        stepSigs: [],
        threwAt: null,
        threwMsg: null,
        timedOut: false,
        validation: [],
    };
    const mesh = new HalfEdgeMesh();
    const [x0, y0] = script.cuboid.min;
    const [w, d, h] = script.cuboid.dims;
    const diagU = cuboidDiag(script);

    const refreshAutoTol = (): void => {
        // Emulates the host's tolerance auto-scale (decision B): the
        // user-facing coincidence band tracks the context's own extent.
        let min: Vector3 | null = null;
        let max: Vector3 | null = null;
        for (const v of mesh.vertices.values()) {
            if (!min || !max) {
                min = v.position.clone();
                max = v.position.clone();
            } else {
                min.min(v.position);
                max.max(v.position);
            }
        }
        const diagonal = min && max ? min.distanceTo(max) : 0;
        if (!(diagonal > 0)) {
            toleranceContext.resetLinear();
            return;
        }
        toleranceContext.update({
            linearTolerance: contextLinearTolerance(
                diagonal,
                DEFAULT_TOLERANCES.linearTolerance,
                getLinearRel(),
            ),
        });
    };

    const vec = (p: P3): Vector3 => new Vector3(p[0] * S, p[1] * S, p[2] * S);
    // Endpoint resolution through the weld surface: findVertexAt's default
    // tol is `activeWeldTolerance()` (Cutter.ts), toleranceContext.linear.
    const weldOrAdd = (pos: Vector3) => mesh.findVertexAt(pos) ?? mesh.addVertex(pos);

    const started = Date.now();
    try {
        try {
            addCuboidShell(mesh, {
                min: new Vector3(x0 * S, y0 * S, 0),
                max: new Vector3((x0 + w) * S, (y0 + d) * S, h * S),
            });
        } catch (e) {
            // Authoring itself rejected (the FaceDetection degenerate-area
            // gate family) — recorded as a step "-1" throw.
            result.threwAt = -1;
            result.threwMsg = e instanceof Error ? e.message : String(e);
        }

        for (let i = 0; result.threwAt === null && i < script.steps.length; i++) {
            if (Date.now() - started > REPLAY_TIMEOUT_MS) {
                result.timedOut = true;
                break;
            }
            const step = script.steps[i];
            refreshAutoTol();
            try {
                switch (step.op) {
                    case 'draw': {
                        const v1 = weldOrAdd(vec(step.a));
                        const v2 = weldOrAdd(vec(step.b));
                        if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
                        break;
                    }
                    case 'nearDraw': {
                        const b: P3 = [
                            step.anchor[0] + step.g * diagU * step.dir[0],
                            step.anchor[1] + step.g * diagU * step.dir[1],
                            step.anchor[2],
                        ];
                        const v1 = weldOrAdd(vec(step.a));
                        const v2 = weldOrAdd(vec(b));
                        if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
                        break;
                    }
                    case 'erase': {
                        const src = script.steps[step.draw];
                        if (src.op !== 'draw' && src.op !== 'nearDraw') break;
                        const bRaw: P3 =
                            src.op === 'draw'
                                ? src.b
                                : [
                                      src.anchor[0] + src.g * diagU * src.dir[0],
                                      src.anchor[1] + src.g * diagU * src.dir[1],
                                      src.anchor[2],
                                  ];
                        const ids = edgesOnSegment(mesh, vec(src.a), vec(bRaw), 1e-9 * diagU * S);
                        if (ids.size > 0) eraseEdges(mesh, ids);
                        break;
                    }
                }
            } catch (e) {
                result.threwAt = i;
                result.threwMsg = e instanceof Error ? e.message : String(e);
                break;
            }
            result.stepSigs.push(sig(mesh));
        }

        result.validation = validateMesh(mesh).map((v) => JSON.stringify(v));
    } finally {
        toleranceContext.resetLinear();
    }
    return result;
}

// ---------------------------------------------------------------------------
// The corpus
// ---------------------------------------------------------------------------

const SCRIPT_COUNT = Number(process.env.FUZZ83_SCRIPTS ?? 80);
const BASE_SEED = 0x83_2026;
const SCALES = [5e-4, 2e-3, 1e-2, 1, 1e2] as const;

/**
 * Seeds whose `validateMesh` failure is a KNOWN, triaged finding: reported
 * every run, but not a gate failure. Empty since 2026-10-04, when ADR-109
 * phase 4 un-pinned seed 8593607 (its history is in git).
 */
const KNOWN_ON_INVALID_SEEDS = new Set<number>();

const SKIP_SEEDS = new Set<number>();
for (const s of (process.env.FUZZ83_SKIP_SEEDS ?? '').split(',')) {
    const n = Number(s.trim());
    if (s.trim().length > 0 && Number.isFinite(n)) SKIP_SEEDS.add(n);
}

const ONLY_SEEDS = new Set<number>();
for (const s of (process.env.FUZZ83_ONLY_SEEDS ?? '').split(',')) {
    const n = Number(s.trim());
    if (s.trim().length > 0 && Number.isFinite(n)) ONLY_SEEDS.add(n);
}
const TARGETED = ONLY_SEEDS.size > 0;

/** Findings go to raw stdout — vitest's console interception hides console.log. */
function log(line: string): void {
    process.stdout.write(`${line}\n`);
}

describe('ADR-083 — multi-scale exact-topology fuzz corpus', () => {
    it('generator is deterministic per seed (repro contract)', () => {
        const a = genScript(mulberry32(BASE_SEED + 7));
        const b = genScript(mulberry32(BASE_SEED + 7));
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    });

    it('watch scale (2e-3): authors a clean shell (the absolute area floor rejected it)', () => {
        const mesh = new HalfEdgeMesh();
        expect(() =>
            addCuboidShell(mesh, {
                min: new Vector3(0, 0, 0),
                max: new Vector3(1.2 * 2e-3, 0.8 * 2e-3, 0.6 * 2e-3),
            }),
        ).not.toThrow();
        expect(sig(mesh)).toBe('8/12/6/0');
        expect(chi(mesh)).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });

    /**
     * Seed 8593607 (out of range of the default 80-seed
     * corpus, offset 161 from `BASE_SEED`). Its `g=1e-5` near-coincident
     * probe is kept distinct by the relative weld band; its step-2 erase
     * keeps the top face (six faces after it; five until 2026-10-02, when
     * the erase killed the face); and it finishes valid (until ADR-109
     * phase 4 the step-3 draw threaded a wire lying along the top face's
     * boundary edge into the side face's loop).
     */
    it('seed 8593607: the erase keeps the top face, and it finishes valid', () => {
        const script = genScript(mulberry32(8593607));
        // The near-coincident weld probe the finding named must still be
        // in this script — a generator change that dropped it would make
        // the rest of this test meaningless.
        const probe = script.steps.find((s) => s.op === 'nearDraw' && s.g === 1e-5);
        expect(probe, 'seed 8593607 no longer carries the g=1e-5 weld probe').toBeDefined();
        for (const S of [1, 1e2]) {
            const run = runScript(script, S);
            expect(run.threwAt, `S=${S}: authors + replays cleanly`).toBeNull();
            expect(Number(run.stepSigs[2].split('/')[2]), `S=${S}: faces after the erase`).toBe(6);
            expect(run.validation, `S=${S}: finishes valid`).toEqual([]);
        }
    });

    it(
        `replays ${SCRIPT_COUNT} seeded scripts × ${SCALES.length} scales`,
        () => {
            const authoringFailures: string[] = [];
            const stepThrows: string[] = [];
            const timeouts: string[] = [];
            const invalid: { seed: number; msg: string }[] = [];
            let runs = 0;
            let cleanRuns = 0;

            for (let s = 0; s < SCRIPT_COUNT; s++) {
                const seed = BASE_SEED + s;
                const script = genScript(mulberry32(seed));
                if (SKIP_SEEDS.has(seed)) continue;
                if (TARGETED && !ONLY_SEEDS.has(seed)) continue;
                for (const S of SCALES) {
                    if (process.env.FUZZ83_TRACE)
                        log(`[trace] seed=${seed} S=${S} ${JSON.stringify(script)}`);
                    const run = runScript(script, S);
                    runs++;
                    const repro = `repro=${JSON.stringify(script)}`;
                    if (run.timedOut) {
                        timeouts.push(`seed=${seed} S=${S}: replay timed out — skip-list via FUZZ83_SKIP_SEEDS`);
                        continue;
                    }
                    if (run.threwAt === -1) {
                        authoringFailures.push(`seed=${seed} S=${S}: ${run.threwMsg} ${repro}`);
                        continue;
                    }
                    if (run.threwAt !== null) {
                        stepThrows.push(`seed=${seed} S=${S} step=${run.threwAt}: ${run.threwMsg} ${repro}`);
                        continue;
                    }
                    if (run.validation.length > 0) {
                        invalid.push({
                            seed,
                            msg: `seed=${seed} S=${S}: ${run.validation.slice(0, 2).join('; ')} ${repro}`,
                        });
                        continue;
                    }
                    cleanRuns++;
                }
            }

            log(
                `\n[ADR-083 scale fuzz] scripts=${SCRIPT_COUNT} runs=${runs} clean=${cleanRuns} ` +
                    `authoring-failures=${authoringFailures.length} step-throws=${stepThrows.length} ` +
                    `timeouts=${timeouts.length} invalid=${invalid.length}`,
            );
            for (const k of timeouts.slice(0, 5)) log(`[ADR-083 scale fuzz] timeout: ${k}`);
            for (const k of invalid.slice(0, 5))
                log(`[ADR-083 scale fuzz] invalid${KNOWN_ON_INVALID_SEEDS.has(k.seed) ? ' (pinned)' : ''}: ${k.msg}`);

            // ---------------- THE GATE ----------------
            // 1. Every scale authors the cuboid — a rejection at 5e-4 or 2e-3
            //    is how a regression of the scale-relative degeneracy floors
            //    (`degenerateLoopAreaFloorSq`) presents.
            expect(authoringFailures, 'authoring rejected').toEqual([]);
            // 2. No step throws.
            expect(stepThrows.slice(0, 5), 'a step threw').toEqual([]);
            // 3. Every result is valid, except a pinned, triaged seed.
            const invalidNew = invalid.filter((e) => !KNOWN_ON_INVALID_SEEDS.has(e.seed));
            expect(
                invalidNew.length,
                `NEW invalid results:\n${invalidNew
                    .slice(0, 5)
                    .map((e) => e.msg)
                    .join('\n')}`,
            ).toBe(0);
        },
        600_000,
    );
});
