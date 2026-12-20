/**
 * ADR-080 R3 — the 3D fuzz-equivalence corpus (W10 + W11).
 *
 * THE DECIDING VARIABLE for the Phase-3 call at the 2026-08-07 quarterly
 * (plan 080, rows R3 / W10 / W11): seeded scripts over the FULL 3D gesture space —
 * solids (cuboid shells on a coarse grid), planar clusters (draws on top
 * and side faces), voids (inscribed rectangles offset through via the
 * composer, plus sheet holes via pane deletion), boundary T-splits (raw
 * endpoints landing mid-boundary-edge), rim bridges, void chords, and
 * heal-erases — replayed against BOTH substrates:
 *
 *   (a) legacy — the legacy `makeFaceEdgeWithCrossings` /
 *       `legacyEraseEdges` cascade, called directly;
 *   (b) routed — `sketchDrawSegment` + the D4 cluster sync routes, with
 *       the per-op validator ARMED so every accepted sync op is
 *       `validateMesh`-clean by construction (a violation throws).
 *
 * There is no standalone 3D oracle (Arrangement2D covers z=0 only), so the
 * routed acceptance bar is: (1) per-op validator cleanliness, (2) an
 * Euler–Poincaré ledger (χ = V − E + F − H must step exactly on punches /
 * pane deletions and stay inside a narrow window on draws / erases), and
 * (3) face-count + hole-count + area-multiset agreement with the legacy
 * result — WHERE the legacy result is itself validator-clean. When
 * legacy corrupts (throws, or finishes invalid — the family), that
 * is a FINDING AGAINST LEGACY, not a divergence.
 *
 * Dispositions per script (headline metric printed at the end):
 *   - clean          — both substrates agree, both valid.
 *   - M (accepted-set divergence) — the routed path threw on a ROUTED op,
 *     finished invalid, capped a void legacy preserved, or (on a script
 *     with no known-benign delta) disagrees structurally with a CLEAN
 *     legacy result. Per the ruling, any confirmed M inside the
 *     accepted set stops Phase 3 short of default-ON. The corpus's found
 *     M seeds are PINNED in `KNOWN_ACCEPTED_SET_FINDINGS` pending
 *     triage (KnownLimitations discipline); the suite fails only on a
 *     NEW, unpinned M.
 *   - K (legacy finding)   — legacy threw / finished invalid / capped a
 *     void the routed path correctly preserved, or a DECLINED (fallback)
 *     op corrupted under the armed validator. Phase 0's precedent: every
 *     divergence resolved against the kernel.
 *   - T (known behavior delta) — the script contains a raw mid-boundary
 *     T-split or an inner-loop rim gesture, where Phase 2 DELIBERATELY
 *     changed the primary-path outcome (slice 3: legacy leaves a
 *     disconnected free vertex where the routed path pair-splits the
 *     boundary; slice 2: rim bridges route as the
 *     kill-hole-by-bridge pinch legacy never performs). Structural
 *     disagreement on those scripts is the documented Phase-2 behavior
 *     change, recorded but not counted as a divergence.
 *   - D (declines)   — routed gestures the sync gate-DECLINED to legacy.
 *     A valid disposition while the valve exists, counted per gesture
 *     kind. (Reason-keyed telemetry is W1a and does not exist yet — the
 *     sync exposes no decline reason, so the key here is gesture kind.)
 *
 * Every divergence prints its reproducing script; the uuid module is
 * pinned to a seeded counter (reset per replay) so replays are
 * deterministic — the Phase-0 discipline. Replays are wall-clock capped
 * between steps (a non-terminating cascade walk is
 * recorded as a finding, never allowed to hang the suite).
 *
 * Corpus size: `FUZZ3D_SCRIPTS` (default 200, CI-sane; e.g.
 * `FUZZ3D_SCRIPTS=500 npx vitest run packages/kernel/src/core/arrangement/ArrangementFuzz3D.test.ts`
 * for the quarterly-scale run).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import {
    enableEdgeConstructionValidation,
    disableEdgeConstructionValidation,
} from '../half-edge/DevEdgeConstructionValidation';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { loadKernel } from '../kernelLoad';
import { subRegionOffset } from '../half-edge/SubRegionExtrude';
import { eraseEdges, legacyEraseEdges } from '../controller/EraseController';
import { sketchDrawSegment, legacyRoute } from './ArrangementFaceSync';

// Deterministic entity ids (the Phase-0 finding: the kernel cascade is
// uuid-order-sensitive; pinned ids make every replay of a script identical).
const uuidState = vi.hoisted(() => ({ n: 0 }));
// Mesh ids drew on this stream as `uuidv4()` until `randomUuid`; keep them on it so the ids interleave as before.
vi.mock('../half-edge/EntityId', async (importOriginal) => {
    const v4 = () => `fuzz3d-id-${(uuidState.n++).toString(36).padStart(10, '0')}`;
    return { ...await importOriginal<typeof import('../half-edge/EntityId')>(), randomUuid: () => v4() };
});

// The through-cut (void) steps route through the polyhedral composer.
beforeAll(async () => {
    await loadKernel();
}, 30_000);

// ---------------------------------------------------------------------------
// Script model + seeded PRNG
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
 * Gesture kind, decided at generation time (drives the decline histogram
 * and the T-classification):
 *  - 'tsplit'      any endpoint lands mid-span on an outer boundary edge
 *                  (top or side face) — the raw slice-3 T-split gesture;
 *  - 'rim'         an endpoint is an inscribed-rectangle corner (rim
 *                  bridges / rim-to-rim chords once the rect is a void);
 *  - 'corner'      an endpoint is a solid corner (corner diagonals);
 *  - 'side'        a draw on the south side face (the second cluster);
 *  - 'interior'    everything else on the top face;
 *  - 'rect-stroke' one of the four inscribed-rectangle authoring strokes.
 */
type Kind = 'interior' | 'corner' | 'tsplit' | 'rim' | 'side' | 'rect-stroke';

type Step =
    | { op: 'draw'; kind: Kind; a: P3; b: P3 }
    | { op: 'erase'; draw: number } // step index of a prior 'draw'
    | { op: 'rect'; r: [number, number, number, number] } // x0,y0,x1,y1 on top
    | { op: 'punch'; rect: number } // step index of a prior 'rect' → through-cut
    | { op: 'delpane'; rect: number }; // step index of a prior 'rect' → sheet hole

interface CuboidSpec {
    min: [number, number];
    dims: [number, number, number]; // w, d, h — top plane at z = h
}

interface Script3D {
    cuboid: CuboidSpec;
    steps: Step[];
}

/**
 * Gesture families where Phase 2 DELIBERATELY changed the primary-path
 * outcome, so structural disagreement with legacy is the documented
 * behavior, not a divergence:
 *  - 'tsplit' (slice 3): the routed path pair-splits the boundary; legacy
 *    leaves a disconnected free vertex on the boundary edge.
 *  - 'rim' (slice 2): a bridge to an inner-loop rim
 *    corner routes as the kill-hole-by-bridge pinch; legacy either
 *    corrupts (the family — caught separately as K) or produces a
 *    different, non-pinched topology.
 * A script is fully comparable against legacy only when it contains
 * neither family.
 */
function deltaFamilies(script: Script3D): string[] {
    const fams = new Set<string>();
    for (const s of script.steps) {
        if (s.op === 'draw' && (s.kind === 'tsplit' || s.kind === 'rim')) fams.add(s.kind);
    }
    return [...fams];
}
function isComparable(script: Script3D): boolean {
    return deltaFamilies(script).length === 0;
}

function genScript(rand: () => number): Script3D {
    const x0 = Math.floor(rand() * 2);
    const y0 = Math.floor(rand() * 2);
    const w = 3 + Math.floor(rand() * 3);
    const d = 3 + Math.floor(rand() * 3);
    const h = 1 + Math.floor(rand() * 2);
    const top = h;
    const cuboid: CuboidSpec = { min: [x0, y0], dims: [w, d, h] };

    const steps: Step[] = [];
    const liveDraws: number[] = [];
    /** step index → resolved? for authored rectangles */
    const rects: Array<{ step: number; r: [number, number, number, number]; resolved: boolean }> = [];

    const corners: P3[] = [
        [x0, y0, top],
        [x0 + w, y0, top],
        [x0 + w, y0 + d, top],
        [x0, y0 + d, top],
    ];

    /** Interior grid point (never on the outer boundary). */
    const gridTopInterior = (): P3 => [
        x0 + 1 + Math.floor(rand() * (w - 1)),
        y0 + 1 + Math.floor(rand() * (d - 1)),
        top,
    ];
    /** Non-corner point on the outer boundary — the raw T-split endpoint. */
    const gridTopBoundary = (): P3 => {
        const side = Math.floor(rand() * 4);
        const ix = x0 + 1 + Math.floor(rand() * (w - 1));
        const iy = y0 + 1 + Math.floor(rand() * (d - 1));
        if (side === 0) return [ix, y0, top];
        if (side === 1) return [ix, y0 + d, top];
        if (side === 2) return [x0, iy, top];
        return [x0 + w, iy, top];
    };

    const onTopBoundary = (p: P3): boolean =>
        p[0] === x0 || p[0] === x0 + w || p[1] === y0 || p[1] === y0 + d;
    const isCorner = (p: P3): boolean =>
        corners.some((c) => c[0] === p[0] && c[1] === p[1] && c[2] === p[2]);
    const rectCorners = (): P3[] =>
        rects.flatMap(({ r }) => [
            [r[0], r[1], top],
            [r[2], r[1], top],
            [r[2], r[3], top],
            [r[0], r[3], top],
        ] as P3[]);
    const isRectCorner = (p: P3): boolean =>
        rectCorners().some((c) => c[0] === p[0] && c[1] === p[1] && c[2] === p[2]);

    /** Reject segments lying wholly along one outer boundary line (the
     * degenerate collinear-overlap family — E3a territory, excluded to
     * keep the corpus signal on the routed gesture space). */
    const alongTopBoundary = (a: P3, b: P3): boolean =>
        (a[0] === b[0] && (a[0] === x0 || a[0] === x0 + w)) ||
        (a[1] === b[1] && (a[1] === y0 || a[1] === y0 + d));

    const makeTopDraw = (): Step | null => {
        // Raw T-splits are a DELIBERATE, low-rate injection (their scripts
        // leave the comparable set — see isComparable): one boundary
        // midpoint endpoint on ~8% of top draws.
        const injectTsplit = rand() < 0.08;
        for (let attempt = 0; attempt < 8; attempt++) {
            const pick = (): P3 => {
                const r = rand();
                if (r < 0.22) return corners[Math.floor(rand() * 4)];
                // Rim endpoints are kept rare: legacy corrupts on nearly
                // every rim bridge (the family), and at a high pick
                // rate those K findings swamp the equivalence signal.
                const rc = rectCorners();
                if (r < 0.3 && rc.length > 0) return rc[Math.floor(rand() * rc.length)];
                return gridTopInterior();
            };
            const a = injectTsplit ? gridTopBoundary() : pick();
            const b = pick();
            if (a[0] === b[0] && a[1] === b[1]) continue;
            if (alongTopBoundary(a, b)) continue;
            // Draws whose support crosses an inscribed rectangle's region
            // are kept at a REDUCED rate (~25%): they are the highest-value
            // adversarial family (rim crossings / void chords → the
            // legacy-corruption findings), but unweighted they swamp the
            // corpus and starve the equivalence signal.
            const crossesRect = rects.some(({ r }) => {
                const [rx0, ry0, rx1, ry1] = r;
                // Conservative 2D segment-vs-box overlap: sample the segment.
                for (let t = 0; t <= 1; t += 0.05) {
                    const px = a[0] + (b[0] - a[0]) * t;
                    const py = a[1] + (b[1] - a[1]) * t;
                    if (px > rx0 + 1e-9 && px < rx1 - 1e-9 && py > ry0 + 1e-9 && py < ry1 - 1e-9)
                        return true;
                }
                return false;
            });
            if (crossesRect && rand() >= 0.25) continue;
            const kindOf = (p: P3): Kind => {
                if (onTopBoundary(p) && !isCorner(p)) return 'tsplit';
                if (isRectCorner(p)) return 'rim';
                if (isCorner(p)) return 'corner';
                return 'interior';
            };
            const ka = kindOf(a);
            const kb = kindOf(b);
            const rankOrder: Kind[] = ['tsplit', 'rim', 'corner', 'interior'];
            const kind = rankOrder[Math.min(rankOrder.indexOf(ka), rankOrder.indexOf(kb))];
            return { op: 'draw', kind, a, b };
        }
        return null;
    };

    const makeSideDraw = (): Step | null => {
        // South face: y = y0, x ∈ [x0, x0+w], z ∈ [0, h]. Comparable side
        // gestures are corner-to-corner diagonals and (h=2 only) draws
        // through the mid-height interior line; a low-rate injection lands
        // a raw boundary midpoint (T-split of a shared solid edge).
        const sideCorners: P3[] = [
            [x0, y0, 0],
            [x0 + w, y0, 0],
            [x0 + w, y0, h],
            [x0, y0, h],
        ];
        const interior = (): P3 | null =>
            h > 1 ? [x0 + 1 + Math.floor(rand() * (w - 1)), y0, 1] : null;
        const boundaryMid = (): P3 => {
            const ix = x0 + 1 + Math.floor(rand() * (w - 1));
            return rand() < 0.5 ? [ix, y0, 0] : [ix, y0, h];
        };
        const injectTsplit = rand() < 0.1;
        for (let attempt = 0; attempt < 8; attempt++) {
            const pick = (): P3 => {
                const p = rand() < 0.4 ? interior() : null;
                return p ?? sideCorners[Math.floor(rand() * 4)];
            };
            const a = injectTsplit ? boundaryMid() : pick();
            const b = pick();
            if (a[0] === b[0] && a[2] === b[2]) continue;
            const onBoundaryLine = (p: P3): boolean =>
                p[0] === x0 || p[0] === x0 + w || p[2] === 0 || p[2] === h;
            const isSideCorner = (p: P3): boolean =>
                (p[0] === x0 || p[0] === x0 + w) && (p[2] === 0 || p[2] === h);
            // Reject boundary-collinear segments.
            if (
                (a[0] === b[0] && (a[0] === x0 || a[0] === x0 + w)) ||
                (a[2] === b[2] && (a[2] === 0 || a[2] === h))
            )
                continue;
            const tsplit =
                (onBoundaryLine(a) && !isSideCorner(a)) || (onBoundaryLine(b) && !isSideCorner(b));
            return { op: 'draw', kind: tsplit ? 'tsplit' : 'side', a, b };
        }
        return null;
    };

    const makeRect = (): Step | null => {
        for (let attempt = 0; attempt < 6; attempt++) {
            const rx0 = x0 + 1 + Math.floor(rand() * (w - 2));
            const rx1 = rx0 + 1 + Math.floor(rand() * Math.max(1, x0 + w - 1 - (rx0 + 1) + 1));
            const ry0 = y0 + 1 + Math.floor(rand() * (d - 2));
            const ry1 = ry0 + 1 + Math.floor(rand() * Math.max(1, y0 + d - 1 - (ry0 + 1) + 1));
            if (rx1 > x0 + w - 1 || ry1 > y0 + d - 1) continue;
            // No overlap/contact with an existing rect.
            const clashes = rects.some(
                ({ r }) => rx0 <= r[2] && rx1 >= r[0] && ry0 <= r[3] && ry1 >= r[1],
            );
            if (clashes) continue;
            return { op: 'rect', r: [rx0, ry0, rx1, ry1] };
        }
        return null;
    };

    const budget = 6 + Math.floor(rand() * 7); // 6–12 gesture steps
    for (let i = 0; i < budget; i++) {
        const unresolved = rects.find((r) => !r.resolved);
        if (unresolved && rand() < 0.65) {
            if (rand() < 0.7) steps.push({ op: 'punch', rect: unresolved.step });
            else steps.push({ op: 'delpane', rect: unresolved.step });
            unresolved.resolved = true;
            continue;
        }
        if (rects.length < 2 && rand() < (rects.length === 0 ? 0.35 : 0.15) && budget - i >= 2) {
            const rect = makeRect();
            if (rect && rect.op === 'rect') {
                rects.push({ step: steps.length, r: rect.r, resolved: false });
                steps.push(rect);
                continue;
            }
        }
        if (liveDraws.length > 0 && rand() < 0.22) {
            const k = Math.floor(rand() * liveDraws.length);
            const drawIdx = liveDraws.splice(k, 1)[0];
            steps.push({ op: 'erase', draw: drawIdx });
            continue;
        }
        const step = rand() < 0.15 ? makeSideDraw() : makeTopDraw();
        if (!step) continue;
        liveDraws.push(steps.length);
        steps.push(step);
    }
    return { cuboid, steps };
}

// ---------------------------------------------------------------------------
// Replay (both substrates share the executor; only the draw primitive and
// the validator arming differ)
// ---------------------------------------------------------------------------

const TOL = 1e-6;
const REPLAY_TIMEOUT_MS = 15_000;

function weld(mesh: HalfEdgeMesh, p: P3) {
    const pos = new Vector3(p[0], p[1], p[2]);
    return mesh.findVertexAt(pos, TOL) ?? mesh.addVertex(pos);
}

/** All half-edge ids (one per logical edge) lying on the support of a→b. */
function edgesOnSegment3D(mesh: HalfEdgeMesh, a: P3, b: P3): Set<string> {
    const A = new Vector3(a[0], a[1], a[2]);
    const B = new Vector3(b[0], b[1], b[2]);
    const ab = new Vector3().subVectors(B, A);
    const len2 = ab.lengthSq();
    const onSeg = (p: Vector3): boolean => {
        const t = new Vector3().subVectors(p, A).dot(ab) / len2;
        if (t < -1e-9 || t > 1 + 1e-9) return false;
        const proj = new Vector3().copy(A).addScaledVector(ab, t);
        return p.distanceToSquared(proj) <= TOL * TOL;
    };
    const ids = new Set<string>();
    const seen = new Set<string>();
    for (const he of mesh.halfEdges.values()) {
        if (seen.has(he.id)) continue;
        seen.add(he.id);
        if (he.twin) seen.add(he.twin.id);
        if (!he.twin) continue;
        if (onSeg(he.twin.vertex.position) && onSeg(he.vertex.position)) ids.add(he.id);
    }
    return ids;
}

/** Net 3D face area (Newell outer − holes). */
function faceArea3D(mesh: HalfEdgeMesh, face: Face): number {
    const newellArea = (vs: ReturnType<HalfEdgeMesh['getFaceVertices']>): number => {
        const n = new Vector3();
        for (let i = 0; i < vs.length; i++) {
            const p = vs[i].position;
            const q = vs[(i + 1) % vs.length].position;
            n.x += (p.y - q.y) * (p.z + q.z);
            n.y += (p.z - q.z) * (p.x + q.x);
            n.z += (p.x - q.x) * (p.y + q.y);
        }
        return n.length() / 2;
    };
    let net = newellArea(mesh.getFaceVertices(face, 'outer'));
    for (let i = 0; i < face.innerLoops.length; i++) {
        net -= newellArea(mesh.getFaceVertices(face, i));
    }
    return net;
}

function holeCount(mesh: HalfEdgeMesh): number {
    let H = 0;
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    return H;
}

/** Euler–Poincaré χ = V − E + F − H (E = logical edges, H = inner loops). */
function chi(mesh: HalfEdgeMesh): number {
    return mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size - holeCount(mesh);
}

interface FinalState {
    V: number;
    E: number;
    F: number;
    H: number;
    chi: number;
    areas: string;
}

function finalState(mesh: HalfEdgeMesh): FinalState {
    const areas = [...mesh.faces.values()]
        .map((f) => faceArea3D(mesh, f).toFixed(6))
        .sort()
        .join(',');
    return {
        V: mesh.vertices.size,
        E: mesh.halfEdges.size / 2,
        F: mesh.faces.size,
        H: holeCount(mesh),
        chi: chi(mesh),
        areas,
    };
}

/** The M-comparison signature: face count + hole count + area multiset
 * (vertex/edge counts are compared separately as soft drift). */
function faceSignature(s: FinalState): string {
    return `F=${s.F}|H=${s.H}|A=[${s.areas}]`;
}
function fullSignature(s: FinalState): string {
    return `${s.V}/${s.E}/${s.F}/${s.H}|${s.areas}`;
}

interface RunResult {
    /** null unless the replay aborted on an exception. */
    aborted: { stepIndex: number; op: string; routed: boolean | null; message: string } | null;
    timedOut: boolean;
    final: FinalState;
    /** Final validateMesh errors (belt + braces even when the per-op validator was armed). */
    validation: string[];
    /** Euler-ledger violations (recorded; the tripwire, not the verdict). */
    chiFindings: string[];
    /** routed only: declined draw gestures per kind. */
    declines: Partial<Record<Kind, { declined: number; total: number }>>;
    /** per punch/delpane step: applied or skipped (topology-dependent). */
    voidsApplied: string[];
}

function findPaneFace(
    mesh: HalfEdgeMesh,
    r: [number, number, number, number],
    top: number,
): Face | null {
    const cs: P3[] = [
        [r[0], r[1], top],
        [r[2], r[1], top],
        [r[2], r[3], top],
        [r[0], r[3], top],
    ];
    for (const f of mesh.faces.values()) {
        if (f.innerLoops.length !== 0) continue;
        const vs = mesh.getFaceVertices(f, 'outer');
        if (vs.length !== 4) continue;
        const match = cs.every((c) =>
            vs.some(
                (v) =>
                    Math.abs(v.position.x - c[0]) < TOL &&
                    Math.abs(v.position.y - c[1]) < TOL &&
                    Math.abs(v.position.z - c[2]) < TOL,
            ),
        );
        if (match) return f;
    }
    return null;
}

function findHoledHost(
    mesh: HalfEdgeMesh,
    r: [number, number, number, number],
    top: number,
): { face: Face; loopIndex: number } | null {
    const cs: P3[] = [
        [r[0], r[1], top],
        [r[2], r[1], top],
        [r[2], r[3], top],
        [r[0], r[3], top],
    ];
    for (const f of mesh.faces.values()) {
        for (let i = 0; i < f.innerLoops.length; i++) {
            const vs = mesh.getFaceVertices(f, i);
            if (vs.length !== 4) continue;
            const match = cs.every((c) =>
                vs.some(
                    (v) =>
                        Math.abs(v.position.x - c[0]) < TOL &&
                        Math.abs(v.position.y - c[1]) < TOL &&
                        Math.abs(v.position.z - c[2]) < TOL,
                ),
            );
            if (match) return { face: f, loopIndex: i };
        }
    }
    return null;
}

function runScript(script: Script3D, mode: 'legacy' | 'synced'): RunResult {
    uuidState.n = 0; // identical ids per replay → deterministic behavior
    const [x0, y0] = script.cuboid.min;
    const [w, d, h] = script.cuboid.dims;
    const result: RunResult = {
        aborted: null,
        timedOut: false,
        final: { V: 0, E: 0, F: 0, H: 0, chi: 0, areas: '' },
        validation: [],
        chiFindings: [],
        declines: {},
        voidsApplied: [],
    };
    const mesh = new HalfEdgeMesh();
    if (mode === 'synced') enableEdgeConstructionValidation();
    const spy =
        mode === 'synced' ? vi.spyOn(legacyRoute, 'draw') : null;
    let lastRouted: boolean | null = null;

    const noteChi = (label: string, delta: number, lo: number, hi: number, routed: boolean | null) => {
        if (delta < lo || delta > hi) {
            result.chiFindings.push(
                `${label}: Δχ=${delta} outside [${lo},${hi}]${routed === null ? '' : routed ? ' (routed)' : ' (declined→legacy)'}`,
            );
        }
    };

    const drawPrimitive = (a: P3, b: P3): boolean | null => {
        // Returns routed? (true/false) in synced mode, null in legacy mode.
        // The routed verdict is computed in a `finally` so an exception
        // thrown INSIDE the legacy fallback (the armed validator catching a
        // declined gesture corrupting) still reports routed=false — that is
        // what separates K-declined-corruption from a genuine M.
        const v1 = weld(mesh, a);
        const v2 = weld(mesh, b);
        if (v1 === v2) return null;
        if (mode === 'legacy') {
            sketchDrawSegment(mesh, v1, v2);
            return null;
        }
        const before = spy!.mock.calls.length;
        try {
            sketchDrawSegment(mesh, v1, v2);
        } finally {
            lastRouted = spy!.mock.calls.length === before;
        }
        return lastRouted;
    };

    const noteDecline = (kind: Kind, routed: boolean | null) => {
        if (routed === null) return;
        const rec = (result.declines[kind] ??= { declined: 0, total: 0 });
        rec.total++;
        if (!routed) rec.declined++;
    };

    const started = Date.now();
    try {
        addCuboidShell(mesh, {
            min: new Vector3(x0, y0, 0),
            max: new Vector3(x0 + w, y0 + d, h),
        });
        if (chi(mesh) !== 2) result.chiFindings.push(`cuboid: χ=${chi(mesh)} ≠ 2`);

        for (let i = 0; i < script.steps.length; i++) {
            if (Date.now() - started > REPLAY_TIMEOUT_MS) {
                result.timedOut = true;
                break;
            }
            const step = script.steps[i];
            const chiBefore = chi(mesh);
            lastRouted = null;
            switch (step.op) {
                case 'draw': {
                    lastRouted = drawPrimitive(step.a, step.b);
                    noteDecline(step.kind, lastRouted);
                    noteChi(`step ${i} draw(${step.kind})`, chi(mesh) - chiBefore, -1, 1, lastRouted);
                    break;
                }
                case 'rect': {
                    const [rx0, ry0, rx1, ry1] = step.r;
                    const top = h;
                    const pts: P3[] = [
                        [rx0, ry0, top],
                        [rx1, ry0, top],
                        [rx1, ry1, top],
                        [rx0, ry1, top],
                    ];
                    for (let k = 0; k < 4; k++) {
                        const cb = chi(mesh);
                        lastRouted = drawPrimitive(pts[k], pts[(k + 1) % 4]);
                        noteDecline('rect-stroke', lastRouted);
                        noteChi(`step ${i} rect-stroke ${k}`, chi(mesh) - cb, -1, 1, lastRouted);
                    }
                    break;
                }
                case 'erase': {
                    const src = script.steps[step.draw];
                    if (src.op !== 'draw') break;
                    const ids = edgesOnSegment3D(mesh, src.a, src.b);
                    if (ids.size > 0) (mode === 'legacy' ? legacyEraseEdges : eraseEdges)(mesh, ids);
                    noteChi(`step ${i} erase`, chi(mesh) - chiBefore, -2, 1, null);
                    break;
                }
                case 'punch': {
                    const src = script.steps[step.rect];
                    if (src.op !== 'rect') break;
                    const host = findHoledHost(mesh, src.r, h);
                    const pane = host ? findPaneFace(mesh, src.r, h) : null;
                    if (!host || !pane) {
                        result.voidsApplied.push(`punch@${i}:skipped`);
                        break;
                    }
                    let innerHE: HalfEdge = host.face.innerLoops[host.loopIndex];
                    for (let k = 0; k < 8 && innerHE.face !== host.face; k++) innerHE = innerHE.next!;
                    const r = subRegionOffset(mesh, host.face, innerHE, -(h + 0.5));
                    result.voidsApplied.push(`punch@${i}:${r.path}`);
                    noteChi(`step ${i} punch`, chi(mesh) - chiBefore, -2, -2, null);
                    break;
                }
                case 'delpane': {
                    const src = script.steps[step.rect];
                    if (src.op !== 'rect') break;
                    const pane = findPaneFace(mesh, src.r, h);
                    if (!pane) {
                        result.voidsApplied.push(`delpane@${i}:skipped`);
                        break;
                    }
                    mesh.deleteEntities(new Set([pane.id]));
                    result.voidsApplied.push(`delpane@${i}:applied`);
                    noteChi(`step ${i} delpane`, chi(mesh) - chiBefore, -1, -1, null);
                    break;
                }
            }
        }
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        result.aborted = {
            stepIndex: -1,
            op: 'unknown',
            routed: lastRouted,
            message: msg.length > 300 ? `${msg.slice(0, 300)}…` : msg,
        };
    } finally {
        spy?.mockRestore();
        if (mode === 'synced') disableEdgeConstructionValidation();
    }
    result.final = finalState(mesh);
    result.validation = validateMesh(mesh).map((v) => JSON.stringify(v));
    return result;
}

// The abort catch above loses the step index; re-run wrapping per-step to
// recover it is wasteful — instead runScript tags the step inline:
function runScriptTagged(script: Script3D, mode: 'legacy' | 'synced'): RunResult {
    // Wrap each step by bisecting on prefixes only when an abort happened.
    const full = runScript(script, mode);
    if (!full.aborted) return full;
    // Find the first failing prefix (deterministic replays make this exact).
    let lo = 0;
    let hi = script.steps.length;
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const prefix: Script3D = { cuboid: script.cuboid, steps: script.steps.slice(0, mid + 1) };
        const r = runScript(pruneDanglingRefs(prefix), mode);
        if (r.aborted) hi = mid;
        else lo = mid + 1;
    }
    const failingStep = script.steps[Math.min(lo, script.steps.length - 1)];
    full.aborted.stepIndex = lo;
    full.aborted.op = failingStep ? failingStep.op : 'unknown';
    return full;
}

/** Drop erase/punch/delpane steps whose referenced step fell outside a
 * prefix/shrink selection, remapping indices. */
function pruneDanglingRefs(script: Script3D): Script3D {
    const steps = script.steps;
    const keep = steps.map((s, i) => {
        if (s.op === 'erase') return s.draw < i && steps[s.draw]?.op === 'draw';
        if (s.op === 'punch' || s.op === 'delpane')
            return s.rect < i && steps[s.rect]?.op === 'rect';
        return true;
    });
    const remap = new Map<number, number>();
    let n = 0;
    steps.forEach((_, i) => {
        if (keep[i]) remap.set(i, n++);
    });
    const out: Step[] = [];
    steps.forEach((s, i) => {
        if (!keep[i]) return;
        if (s.op === 'erase') out.push({ ...s, draw: remap.get(s.draw)! });
        else if (s.op === 'punch' || s.op === 'delpane') out.push({ ...s, rect: remap.get(s.rect)! });
        else out.push(s);
    });
    return { cuboid: script.cuboid, steps: out };
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

type Disposition =
    | 'clean'
    | 'M-synced-exception' // routed path threw on a routed op / non-draw step
    | 'M-synced-invalid' // routed path finished with validateMesh errors
    | 'M-synced-void-cap' // routed path capped a real void legacy preserved
    | 'M-synced-degenerate-face' // routed path minted a zero-area face legacy did not
    | 'M-synced-nonconserving' // routed path broke surface-area conservation; legacy held it
    | 'M-structural-mismatch' // both clean, comparable script, signatures differ
    | 'M-timeout-synced'
    | 'K-shared-exception' // BOTH substrates threw at the same step (substrate-independent kernel/composer limit)
    | 'K-composer-reject' // composer refused a validator-clean synced state on a known-delta script
    | 'K-declined-corruption' // a DECLINED op corrupted under the armed validator
    | 'K-legacy-invalid' // legacy threw or finished validateMesh-unclean
    | 'K-legacy-void-cap' // legacy capped a real void the routed path preserved
    | 'K-legacy-degenerate-face' // legacy minted a zero-area face the routed path did not
    | 'K-legacy-nonconserving' // legacy broke surface-area conservation; the routed path held it
    | 'K-timeout-legacy'
    | 'K-legacy-nontermination' // skip-listed seed: the legacy replay pegs the CPU and never returns
    | 'T-known-behavior-delta'; // tsplit/rim script: the documented Phase-2 behavior change

interface Verdict {
    seed: number;
    disposition: Disposition;
    detail: string;
    script: Script3D;
    /** soft findings: Euler-ledger trips + V/E drift (recorded, not dispositive) */
    soft: string[];
}

function classify(seed: number, script: Script3D, legacy: RunResult, synced: RunResult): Verdict {
    const soft = [
        ...synced.chiFindings.map((f) => `synced ${f}`),
        ...legacy.chiFindings.map((f) => `legacy ${f}`),
    ];
    const mk = (disposition: Disposition, detail: string): Verdict => ({
        seed,
        disposition,
        detail,
        script,
        soft,
    });

    if (synced.timedOut) return mk('M-timeout-synced', 'routed replay exceeded the wall-clock cap');
    if (legacy.timedOut) return mk('K-timeout-legacy', 'legacy replay exceeded the wall-clock cap');

    if (synced.aborted) {
        const a = synced.aborted;
        const where = `step ${a.stepIndex} (${a.op}): ${a.message}`;
        if (legacy.aborted && legacy.aborted.stepIndex === a.stepIndex && legacy.aborted.op === a.op) {
            // Both substrates threw at the same step — a substrate-
            // independent kernel/composer limitation, not a sync divergence.
            return mk('K-shared-exception', `${where} | legacy: ${legacy.aborted.message}`);
        }
        if ((a.op === 'draw' || a.op === 'rect') && a.routed === false) {
            // The armed validator caught a DECLINED gesture corrupting
            // on the legacy fallback — a finding against legacy, not the sync.
            return mk('K-declined-corruption', where);
        }
        if (
            (a.op === 'punch' || a.op === 'delpane') &&
            !isComparable(script) &&
            /composer|manifold/i.test(a.message)
        ) {
            // The polyhedral composer REFUSED (threw, did not corrupt) a
            // synced state that every prior routed op left validator-clean,
            // on a script whose upstream tsplit/rim family already
            // legitimately diverged the two substrates' states (legacy
            // typically never built the slit/T-split structure the composer
            // is choking on). A refusal of a valid wire-carrying host is a
            // substrate-independent composer limitation — a kernel finding,
            // not an accepted-set divergence. On a COMPARABLE script the
            // same asymmetry stays M (identical states must punch alike).
            return mk(
                'K-composer-reject',
                `${where} | legacy punch disposition: ${legacy.aborted ? `threw: ${legacy.aborted.message}` : legacy.voidsApplied.join(',') || 'n/a'}`,
            );
        }
        return mk('M-synced-exception', where);
    }
    if (synced.validation.length > 0) {
        return mk('M-synced-invalid', `validateMesh: ${synced.validation.slice(0, 3).join('; ')}`);
    }

    const legacyClean = !legacy.aborted && legacy.validation.length === 0;
    if (!legacyClean) {
        const why = legacy.aborted
            ? `threw at step ${legacy.aborted.stepIndex} (${legacy.aborted.op}): ${legacy.aborted.message}`
            : `validateMesh: ${legacy.validation.slice(0, 3).join('; ')}`;
        return mk('K-legacy-invalid', why);
    }

    const sSig = faceSignature(synced.final);
    const lSig = faceSignature(legacy.final);
    if (sSig !== lSig) {
        const detail = `synced ${sSig} vs legacy ${lSig} (voids: synced=[${synced.voidsApplied}] legacy=[${legacy.voidsApplied}])`;
        // A zero-area face is an objective defect `validateMesh` does not
        // flag (degenerate sliver / overlapping-loop symptom) — dispositive
        // against whichever substrate minted it.
        const hasZeroArea = (r: RunResult): boolean =>
            r.final.areas.split(',').some((a) => Math.abs(Number(a)) < 1e-9);
        const lZero = hasZeroArea(legacy);
        const sZero = hasZeroArea(synced);
        if (lZero && !sZero) return mk('K-legacy-degenerate-face', detail);
        if (sZero && !lZero) return mk('M-synced-degenerate-face', detail);
        if (isComparable(script)) {
            // Hole-count asymmetry when a REAL void exists (an applied
            // through-cut or pane deletion) is dispositive: capping a void
            // is a watertightness break,
            // whichever substrate did it. Without a real void, an
            // inner loop is a pane rim and H-asymmetry is just structure.
            const realVoid = (r: RunResult): boolean =>
                r.voidsApplied.some((v) => v.includes(':through-cut') || v.includes(':applied'));
            if (realVoid(legacy) || realVoid(synced)) {
                if (legacy.final.H < synced.final.H) return mk('K-legacy-void-cap', detail);
                if (synced.final.H < legacy.final.H) return mk('M-synced-void-cap', detail);
            }
            // Surface-area conservation oracle (triage of the 2026-07-25
            // pinned M set): with no applied void, draws / erases / rects
            // only ever RE-PARTITION the closed shell, so the total face
            // area must equal the analytic cuboid surface 2(wd+wh+dh). A
            // substrate that breaks conservation while the other holds it
            // is dispositively wrong — a double-cover (overlapping loops)
            // or dropped coverage (silent sheet-hole). When BOTH break it
            // the verdict stays M-structural: slit-threaded faces can
            // confound the simple-outer area walk, so a two-sided
            // violation is a measurement question, not a ruling.
            const [w, d, hh] = script.cuboid.dims;
            const expected = 2 * (w * d + w * hh + d * hh);
            const total = (r: RunResult): number =>
                r.final.areas.split(',').reduce((s, a) => s + Number(a), 0);
            const AREA_TOL = 1e-3;
            const lOff = Math.abs(total(legacy) - expected) > AREA_TOL;
            const sOff = Math.abs(total(synced) - expected) > AREA_TOL;
            if (lOff && !sOff) {
                return mk(
                    'K-legacy-nonconserving',
                    `${detail} | legacy total ${total(legacy).toFixed(3)} ≠ ${expected} (synced conserves)`,
                );
            }
            if (sOff && !lOff) {
                return mk(
                    'M-synced-nonconserving',
                    `${detail} | synced total ${total(synced).toFixed(3)} ≠ ${expected} (legacy conserves)`,
                );
            }
            return mk('M-structural-mismatch', detail);
        }
        return mk('T-known-behavior-delta', `families=[${deltaFamilies(script)}] ${detail}`);
    }
    if (fullSignature(synced.final) !== fullSignature(legacy.final)) {
        soft.push(
            `V/E drift: synced ${fullSignature(synced.final)} vs legacy ${fullSignature(legacy.final)}`,
        );
        if (!isComparable(script))
            return mk('T-known-behavior-delta', `families=[${deltaFamilies(script)}] faces agree; V/E drift only`);
    }
    return mk('clean', '');
}

// ---------------------------------------------------------------------------
// Shrinking (dependency-aware, budget-bounded — a partial shrink is still
// a repro; 3D replays are expensive, punches especially)
// ---------------------------------------------------------------------------

function shrink(verdict: Verdict, budget = 24): Script3D {
    let current = verdict.script;
    let replays = 0;
    const sameClass = (s: Script3D): boolean => {
        replays++;
        const legacy = runScriptTagged(s, 'legacy');
        const synced = runScriptTagged(s, 'synced');
        return classify(verdict.seed, s, legacy, synced).disposition === verdict.disposition;
    };
    let improved = true;
    while (improved && replays < budget) {
        improved = false;
        for (let i = current.steps.length - 1; i >= 0 && replays < budget; i--) {
            const referenced = current.steps.some(
                (st, j) =>
                    j !== i &&
                    ((st.op === 'erase' && st.draw === i) ||
                        ((st.op === 'punch' || st.op === 'delpane') && st.rect === i)),
            );
            if (referenced) continue;
            const candidate = pruneDanglingRefs({
                cuboid: current.cuboid,
                steps: current.steps
                    .filter((_, j) => j !== i)
                    .map((st) => {
                        if (st.op === 'erase' && st.draw > i) return { ...st, draw: st.draw - 1 };
                        if ((st.op === 'punch' || st.op === 'delpane') && st.rect > i)
                            return { ...st, rect: st.rect - 1 };
                        return st;
                    }),
            });
            if (sameClass(candidate)) {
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

/** Env-tunable: `FUZZ3D_SCRIPTS=500 npx vitest run …` for the full run. */
const SCRIPT_COUNT = Number(process.env.FUZZ3D_SCRIPTS ?? 200);
const BASE_SEED = 0x3d0_2026;

/**
 * FINDING (recorded 2026-07-25, R3 corpus construction): the LEGACY replay of THREE scripts NON-TERMINATES — CPU
 * pegged for minutes inside a single synchronous cascade/erase call.
 * All three share a shape: rim-adjacent draws + erases around an inner
 * loop (tunnel or sheet hole) on the top face. Phase 0 recorded the same
 * failure mode once on the z=0 plane. A synchronous kernel call cannot
 * be preempted in-process, so the between-step wall-clock cap never
 * fires; the two seeds of the SHIPPED generator that reproduce it are
 * hardcoded below — they are counted + printed as
 * `K-legacy-nontermination` findings with their reproducing scripts,
 * never replayed. The third script (captured under an earlier generator
 * tuning; no shipped seed regenerates it) is preserved verbatim:
 *
 *   {"cuboid":{"min":[1,1],"dims":[3,3,1]},"steps":[
 *     {"op":"draw","kind":"side","a":[4,1,0],"b":[1,1,1]},
 *     {"op":"draw","kind":"corner","a":[4,1,1],"b":[3,2,1]},
 *     {"op":"rect","r":[2,2,3,3]},{"op":"punch","rect":2},
 *     {"op":"erase","draw":0},
 *     {"op":"draw","kind":"rim","a":[3,3,1],"b":[3,2,1]},
 *     {"op":"draw","kind":"side","a":[1,1,0],"b":[4,1,1]},
 *     {"op":"draw","kind":"rim","a":[1,4,1],"b":[2,3,1]},
 *     {"op":"draw","kind":"rim","a":[4,4,1],"b":[2,3,1]},
 *     {"op":"draw","kind":"rim","a":[2,2,1],"b":[3,2,1]},
 *     {"op":"erase","draw":8}]}
 *
 * If a larger corpus run (FUZZ3D_SCRIPTS=1000+) hits a new hang, the
 * offending seed can be skip-listed without a code edit:
 * `FUZZ3D_SKIP_SEEDS=<seed>,<seed> FUZZ3D_SCRIPTS=1000 npx vitest run …`
 */
const KNOWN_NONTERMINATING_SEEDS = new Set<number>([
    63971600, // script 234: tsplit + rect + delpane + rim draws, hangs on a trailing erase
    63971631, // script 265: rect + rim draws + delpane, hangs on a trailing erase
    // script 23: rect + rim draws + punch, hangs on the step-8 erase. Surfaced
    // 2026-09-24 by the fan-orientation fix, which CORRECTED step 3:
    // the rim-corner fan used to be sorted about −z, threading the wire
    // (2,1)→(4,2) into the PANE as a slit lying outside it (validator-clean);
    // it now lands in the host. Legacy then corrupts on the later rim draws
    // (the family) and the erase stops terminating — the same shape as
    // the two seeds above. Corpus headline across the fix: M 0 → 0, K 124 →
    // 120 (K-declined-corruption 66 → 61).
    63971389,
]);
for (const s of (process.env.FUZZ3D_SKIP_SEEDS ?? '').split(',')) {
    const n = Number(s.trim());
    if (s.trim().length > 0 && Number.isFinite(n)) KNOWN_NONTERMINATING_SEEDS.add(n);
}

/**
 * R3 FINDINGS — accepted-set divergence candidates, PINNED pending
 * triage (the KnownLimitations discipline applied to the corpus): each
 * seed below produced an M-class verdict at corpus construction
 * (2026-07-25, FUZZ3D_SCRIPTS=500). They are REPORTED — printed with
 * reproducing scripts on every run and carried with full triage notes in
 * the change body — not asserted away: the suite stays green on exactly this
 * pinned set so CI catches any NEW accepted-set divergence, while the
 * 2026-08-07 quarterly rules on the pinned ones (per the plan's row R3,
 * a CONFIRMED accepted-set divergence stops Phase 3 short of
 * default-ON). Retire seeds from this list as triage resolves them; a
 * larger corpus run that surfaces a new M fails until the new seed is
 * triaged and either fixed or pinned here.
 */
/**
 * Triage record (2026-07-25). The surface-area conservation
 * oracle in `classify` now rules most of the original pinned set:
 *
 *  - 63971458 — RETIRED (fixed by an earlier fix to the eraser's bridge classification;
 *    the "routed postcondition failure" was mis-attribution of a
 *    declined-legacy erase's corruption to the next routed draw).
 *  - 63971431, 63971545, 63971655 — RECLASSIFIED K-legacy-nonconserving
 *    by the oracle (legacy totals 28.5/38, 50/64, … vs exact synced
 *    conservation): resolved AGAINST legacy per the Phase-0 precedent;
 *    no longer accepted-set divergences, so no longer pinned here.
 *  - 63971430, 63971592 — RETIRED 2026-11-12: both replay clean
 *    on an earlier build at FUZZ3D_SCRIPTS=500 (no M, no K); the slit webs
 *    are drawn by the arrangement on both routes since ADR-080 W23.
 */
const KNOWN_ACCEPTED_SET_FINDINGS = new Set<number>([
    63971421, // M-structural-mismatch: LEGACY loses the top face (F=5, validateMesh-clean) on a 3-draw corner/interior web — same class as the retired 63971655 family. Surfaced 2026-07-25 by the extrudeFace spatial-index fix (ADR-083 scale-fuzz PR): h=2 cuboid cap corners were previously stale-indexed at z=0, so this script's corner draw used to weld against a phantom DUPLICATE corner vertex and the divergence was masked; with the index fixed the draw reaches the real corner and the pre-existing legacy top-face loss shows.
    63971431, // M-structural-mismatch, a LEGACY defect unmasked by ADR-109 phase 4 (before: K-legacy-invalid, a face loop threading another face's half-edge). Step 3 draws (1,4)→(1,3) along the wire (1,4)→(1,2) from its tip; the corpus welds (1,3) as a free vertex, and the legacy cutter does not split the wire there, so the stroke goes in as a second edge laid over the wire. The rectangle drawn next keeps (1,4)→(1,2) whole as its side, and erasing draw 3 removes only the overlapping stroke, so legacy keeps the rectangle (F=9). The synced route splits the wire, the erase opens the rectangle's side and it merges into the top (F=8, the right result). The tools weld a click on an edge to the edge (`resolveDrawVertex`), so they do not reach this state.
    63971393, // M-structural-mismatch, a LEGACY defect unmasked when a straight edge drawn again became the draw itself (ADR-080 Phase 3, 2026-10-19). Draw 1 is (3,5)→(5,5); draw 2 starts at (4,5), which the corpus welds as a free vertex, so the edge is not split there. The rectangle's stroke (5,5)→(3,5) is then a redraw of that edge: legacy lays two more edges over it, (5,5)→(4,5) and (4,5)→(3,5), and the faces use them (F=8, areas 24/0.5/0.5). The synced route keeps the one edge as the side of the rectangle (areas 23/1.5/0.5, both conserve 25). The tools weld a click on an edge to the edge (`resolveDrawVertex`), so they do not reach this state.
    63971545, // M-structural-mismatch on the LEGACY side, since the kernel draws fill from the arrangement (ADR-080 W23, 2026-10-25). Before, K-legacy-nonconserving (legacy lost area). A hole a new ring joins at a corner is now listed once (`punchJoined`, retiring `the-legacy-route-lists-two-holes-meeting-at-a-corner-twice`, which predicted this seed): legacy now conserves area (64) but keeps one top face of 15.33 whole where the synced route divides it (F=8 against 11). W19/W20 retire the legacy cutter's planar detection.
    63971718, // M-synced-exception (2026-11-12, found at FUZZ3D_SCRIPTS=500): erasing a line that bounds a pane in a tunnel's mouth (three faces on the rim edges, ADR-110) kills the pane first and leaves the top beside it threaded through half-edges of no face. Live limitation `erasing-a-line-that-bounds-a-pane-in-a-tunnel-s-mouth-breaks-the-face-beside-it`.
]);

/** Findings go to raw stdout — vitest's console interception hides `console.log`. */
function log(line: string): void {
    process.stdout.write(`${line}\n`);
}

describe('ADR-080 R3 — 3D fuzz-equivalence corpus (routed vs legacy over solids/clusters/voids/T-splits/heals)', () => {
    it('generator is deterministic per seed (repro contract)', () => {
        const a = genScript(mulberry32(BASE_SEED + 7));
        const b = genScript(mulberry32(BASE_SEED + 7));
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    });

    it('seeds 63971430 and 63971592 (past the CI corpus) replay clean on both routes', () => {
        for (const seed of [63971430, 63971592]) {
            const script = genScript(mulberry32(seed));
            const v = classify(seed, script, runScriptTagged(script, 'legacy'), runScriptTagged(script, 'synced'));
            expect(v.disposition, `${seed}: ${v.detail}`).toBe('clean');
        }
    });

    it(
        `replays ${SCRIPT_COUNT} seeded 3D gesture scripts on both substrates and prints the quarterly headline`,
        () => {
            const verdicts: Verdict[] = [];
            const declineTotals: Partial<Record<Kind, { declined: number; total: number }>> = {};
            for (let s = 0; s < SCRIPT_COUNT; s++) {
                if (s % 10 === 0) process.stdout.write(`[ADR-080 R3] …script ${s}/${SCRIPT_COUNT}\n`);
                const seed = BASE_SEED + s;
                const script = genScript(mulberry32(seed));
                if (KNOWN_NONTERMINATING_SEEDS.has(seed)) {
                    verdicts.push({
                        seed,
                        disposition: 'K-legacy-nontermination',
                        detail: 'skip-listed: legacy replay pegs the CPU and never returns (see KNOWN_NONTERMINATING_SEEDS)',
                        script,
                        soft: [],
                    });
                    continue;
                }
                if (process.env.FUZZ3D_TRACE)
                    process.stdout.write(`[trace] seed=${seed} legacy ${JSON.stringify(script)}\n`);
                const legacy = runScriptTagged(script, 'legacy');
                if (process.env.FUZZ3D_TRACE) process.stdout.write(`[trace] seed=${seed} synced\n`);
                const synced = runScriptTagged(script, 'synced');
                for (const [kind, rec] of Object.entries(synced.declines)) {
                    const agg = (declineTotals[kind as Kind] ??= { declined: 0, total: 0 });
                    agg.declined += rec.declined;
                    agg.total += rec.total;
                }
                verdicts.push(classify(seed, script, legacy, synced));
            }

            // Shrink a bounded sample per non-clean class (replays are expensive).
            const shrunkPerClass = new Map<string, number>();
            for (const v of verdicts) {
                if (v.disposition === 'clean') continue;
                // Never replay a skip-listed script — shrinking it would hang.
                if (v.disposition === 'K-legacy-nontermination') continue;
                const n = shrunkPerClass.get(v.disposition) ?? 0;
                if (n >= 2) continue;
                shrunkPerClass.set(v.disposition, n + 1);
                v.script = shrink(v);
            }

            const byClass = new Map<Disposition, Verdict[]>();
            for (const v of verdicts) {
                (byClass.get(v.disposition) ?? byClass.set(v.disposition, []).get(v.disposition)!).push(v);
            }
            const count = (pred: (d: Disposition) => boolean): number =>
                verdicts.filter((v) => pred(v.disposition)).length;
            const clean = count((d) => d === 'clean');
            const M = count((d) => d.startsWith('M-'));
            const K = count((d) => d.startsWith('K-'));
            const T = count((d) => d.startsWith('T-'));
            const mVerdicts = verdicts.filter((v) => v.disposition.startsWith('M-'));
            const mNew = mVerdicts.filter((v) => !KNOWN_ACCEPTED_SET_FINDINGS.has(v.seed));
            const declined = Object.values(declineTotals).reduce((s, r) => s + r.declined, 0);
            const gestures = Object.values(declineTotals).reduce((s, r) => s + r.total, 0);

            // THE HEADLINE for the 2026-08-07 quarterly.
            log(
                `\n[ADR-080 R3 3D fuzz] scripts=${SCRIPT_COUNT} clean=${clean} ` +
                    `accepted-set divergences (M)=${M} (pinned=${M - mNew.length} NEW=${mNew.length}) ` +
                    `legacy findings (K)=${K} ` +
                    `known behavior deltas (T)=${T} ` +
                    `declines (D)=${declined}/${gestures} draw gestures`,
            );
            log(
                `[ADR-080 R3 3D fuzz] decline rate by gesture kind (W1a reason-keys not built — kind is the proxy): ` +
                    Object.entries(declineTotals)
                        .map(([k, r]) => `${k}=${r.declined}/${r.total}`)
                        .join(' '),
            );
            for (const [cls, list] of byClass) {
                if (cls === 'clean') continue;
                log(`\n[ADR-080 R3 3D fuzz] class '${cls}': ${list.length} scripts`);
                // M-class entries are the deciding variable — print them ALL.
                const cap = cls.startsWith('M-') ? list.length : 3;
                for (const v of list.slice(0, cap)) {
                    log(`  seed=${v.seed} ${v.detail}`);
                    for (const soft of v.soft.slice(0, 4)) log(`    soft: ${soft}`);
                    log(`  repro: ${JSON.stringify(v.script)}`);
                }
                if (list.length > cap) log(`  … and ${list.length - cap} more`);
            }
            const softOnly = verdicts.filter((v) => v.disposition === 'clean' && v.soft.length > 0);
            if (softOnly.length > 0) {
                log(`\n[ADR-080 R3 3D fuzz] soft findings on otherwise-clean scripts: ${softOnly.length}`);
                for (const v of softOnly.slice(0, 3)) {
                    log(`  seed=${v.seed}: ${v.soft.slice(0, 3).join('; ')}`);
                }
            }

            // THE GATE (the quarterly bar, per the plan's row R3): an
            // accepted-set divergence is the stop-the-line signal. The
            // pinned findings above are already surfaced and awaiting a decision
            // triage — the suite fails only on a NEW (unpinned) one, so CI
            // catches regressions without re-litigating the known set every
            // run. Legacy findings (K) and known behavior deltas (T) are
            // recorded findings — the Phase-0 precedent resolves them
            // against the kernel; they never fail the suite.
            const mExamples = mNew
                .slice(0, 3)
                .map((v) => `seed=${v.seed} [${v.disposition}] ${v.detail} repro=${JSON.stringify(v.script)}`)
                .join('\n');
            expect(mNew.length, `NEW accepted-set divergences found:\n${mExamples}`).toBe(0);
            // Sanity gates — the corpus must FUNCTION, not flatter legacy.
            // K findings are expected to be numerous (legacy corrupts on
            // nearly every inner-loop-adjacent gesture — the family;
            // Phase 0's precedent says a corpus that finds nothing is too
            // weak), so the gates assert coverage, not a clean majority:
            // every routed op in EVERY script already ran under the armed
            // validator, which is the accepted-set correctness bar.
            expect(gestures - declined).toBeGreaterThan(SCRIPT_COUNT * 3); // routed draws
            expect(clean).toBeGreaterThanOrEqual(SCRIPT_COUNT / 8); // fully-equivalent subset exists
        },
        600_000,
    );
});
