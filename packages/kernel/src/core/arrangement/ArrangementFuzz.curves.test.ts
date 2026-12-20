/**
 * ADR-108 K6 — the ADR-080 Phase 0 / Phase 1 fuzz-equivalence corpus,
 * with curved draws.
 *
 * Seeded scripts on the z = 0 sketch plane: straight draws and circular
 * arc draws between points of a coarse grid (the arc through a bulge
 * point either side of its chord), and erases of earlier strokes. Each
 * script is replayed three ways:
 *
 *   (a) the standalone `Arrangement2D` (`insertSegment` / `insertCurve`):
 *       the oracle — faces derived as bounded 2-cells;
 *   (b) the legacy kernel, called directly: `makeFaceEdgeWithCrossings`,
 *       `makeArcEdgeWithCrossings`, `legacyEraseEdges`;
 *   (c) the routed kernel (the per-op validator armed):
 *       `sketchDrawSegment`, `sketchDrawCurve`, `eraseEdges` — measured
 *       twice: with the arrangement taking curves (K6) and without (the
 *       state before K6, where every arc and every later draw on its plane
 *       declined to legacy).
 *
 * Face count and the multiset of face areas (read on the curves) are
 * compared with the oracle. (b) and "before K6" are findings, printed;
 * (c) with K6 is asserted: every script exact.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { eraseEdges, legacyEraseEdges } from '../controller/EraseController';
import {
    enableEdgeConstructionValidation,
    disableEdgeConstructionValidation,
} from '../half-edge/DevEdgeConstructionValidation';
import { densifyLoop, newellNormal } from '../half-edge/ShortCurvedLoop';
import { arcFromThreePoints } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { Arrangement2D, type SegmentId } from './Arrangement2D';
import { sketchDrawCurve, sketchDrawSegment } from './ArrangementFaceSync';
import { curveTo2D, SKETCH_FRAME } from './CurveFrame';
import { setCurvedArrangementEnabledForTest } from './Curve2D';

const uuidState = vi.hoisted(() => ({ n: 0 }));
// Mesh ids drew on this stream as `uuidv4()` until `randomUuid`; keep them on it so the ids interleave as before.
vi.mock('../half-edge/EntityId', async (importOriginal) => {
    const v4 = () => `fuzzc-id-${(uuidState.n++).toString(36).padStart(10, '0')}`;
    return { ...await importOriginal<typeof import('../half-edge/EntityId')>(), randomUuid: () => v4() };
});

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

type Step =
    | { op: 'line'; a: [number, number]; b: [number, number] }
    | { op: 'arc'; a: [number, number]; b: [number, number]; bulge: number }
    | { op: 'erase'; draw: number };
type Script = Step[];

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

const GRID = 6;

function genScript(rand: () => number, steps: number): Script {
    const script: Script = [];
    const live: number[] = [];
    for (let i = 0; i < steps; i++) {
        if (live.length > 0 && rand() < 0.2) {
            const k = Math.floor(rand() * live.length);
            script.push({ op: 'erase', draw: live.splice(k, 1)[0] });
            continue;
        }
        const gp = (): [number, number] => [Math.floor(rand() * (GRID + 1)), Math.floor(rand() * (GRID + 1))];
        const a = gp();
        let b = gp();
        let guard = 0;
        while (b[0] === a[0] && b[1] === a[1] && guard++ < 20) b = gp();
        if (b[0] === a[0] && b[1] === a[1]) continue;
        live.push(script.length);
        if (rand() < 0.45) {
            // Bulge: the sagitta as a fraction of the half-chord, either side.
            const mag = 0.25 + Math.floor(rand() * 4) * 0.25; // 0.25 … 1 (1 = half circle)
            script.push({ op: 'arc', a, b, bulge: rand() < 0.5 ? mag : -mag });
        } else {
            script.push({ op: 'line', a, b });
        }
    }
    return script;
}

function arcOf(step: Extract<Step, { op: 'arc' }>): ArcCurve {
    const A = new Vector3(step.a[0], step.a[1], 0);
    const B = new Vector3(step.b[0], step.b[1], 0);
    const mid = A.clone().add(B).multiplyScalar(0.5);
    const d = B.clone().sub(A);
    const n = new Vector3(-d.y, d.x, 0).normalize();
    const M = mid.addScaledVector(n, (step.bulge * d.length()) / 2);
    const arc = arcFromThreePoints(A, M, B);
    if (!arc) throw new Error('degenerate arc');
    return arc;
}

interface Summary {
    count: number;
    areas: number[];
}

function replayArrangement(script: Script): Summary {
    const arr = new Arrangement2D();
    const ids = new Map<number, SegmentId>();
    script.forEach((st, i) => {
        if (st.op === 'line') ids.set(i, arr.insertSegment({ x: st.a[0], y: st.a[1] }, { x: st.b[0], y: st.b[1] }));
        else if (st.op === 'arc') {
            const c = curveTo2D(arcOf(st), new Vector3(st.a[0], st.a[1], 0), new Vector3(st.b[0], st.b[1], 0), SKETCH_FRAME, 1e-9)!;
            ids.set(i, arr.insertCurve(c, [{ x: st.a[0], y: st.a[1] }, { x: st.b[0], y: st.b[1] }]));
        } else {
            const sid = ids.get(st.draw);
            if (sid !== undefined) arr.removeSegment(sid);
        }
    });
    const areas = arr.cells().map((c) => c.area).sort((x, y) => x - y);
    return { count: areas.length, areas };
}

const KTOL = 1e-6;

function weld(mesh: HalfEdgeMesh, p: [number, number]) {
    const pos = new Vector3(p[0], p[1], 0);
    return mesh.findVertexAt(pos, KTOL) ?? mesh.addVertex(pos);
}

/** Every mesh edge lying on stroke `st` (a line on its segment; an arc piece on its arc). */
function edgesOnStroke(mesh: HalfEdgeMesh, st: Extract<Step, { op: 'line' | 'arc' }>): Set<string> {
    const ids = new Set<string>();
    const seen = new Set<string>();
    const arc = st.op === 'arc' ? arcOf(st) : null;
    const onStroke = (p: Vector3): boolean => {
        if (arc) {
            if (Math.abs(p.distanceTo(arc.center) - arc.radius) > 1e-6) return false;
            const ref = arc.refAxis;
            const bin = new Vector3().crossVectors(arc.normal, ref);
            const q = p.clone().sub(arc.center);
            let th = Math.atan2(q.dot(bin), q.dot(ref)) - arc.startAngle;
            const s = arc.sweepAngle;
            const twoPi = 2 * Math.PI;
            th = s > 0 ? ((th % twoPi) + twoPi) % twoPi : -((((-th) % twoPi) + twoPi) % twoPi);
            const t = th / s;
            return t >= -1e-6 && t <= 1 + 1e-6;
        }
        const A = new Vector3(st.a[0], st.a[1], 0);
        const B = new Vector3(st.b[0], st.b[1], 0);
        const ab = B.clone().sub(A);
        const t = p.clone().sub(A).dot(ab) / ab.lengthSq();
        if (t < -1e-9 || t > 1 + 1e-9) return false;
        return A.clone().addScaledVector(ab, t).distanceTo(p) <= KTOL;
    };
    for (const he of mesh.halfEdges.values()) {
        if (seen.has(he.id) || !he.twin) continue;
        seen.add(he.id);
        seen.add(he.twin.id);
        if (arc ? he.curve.type !== 'arc' : he.curve.type !== 'line') continue;
        if (arc && he.curve.type === 'arc') {
            if (he.curve.center.distanceTo(arc.center) > 1e-6 || Math.abs(he.curve.radius - arc.radius) > 1e-6) continue;
            const mid = densifyLoop([he], 1e-3);
            if (!mid.every(onStroke)) continue;
        }
        if (onStroke(he.twin.vertex.position) && onStroke(he.vertex.position)) ids.add(he.id);
    }
    return ids;
}

function kernelSummary(mesh: HalfEdgeMesh): Summary {
    const areas: number[] = [];
    for (const face of mesh.faces.values()) {
        let net = newellNormal(densifyLoop(mesh.getFaceHalfEdges(face, 'outer') as HalfEdge[], 1e-7)).length() / 2;
        for (let i = 0; i < face.innerLoops.length; i++) {
            net -= newellNormal(densifyLoop(mesh.getFaceHalfEdges(face, i) as HalfEdge[], 1e-7)).length() / 2;
        }
        areas.push(net);
    }
    areas.sort((x, y) => x - y);
    return { count: areas.length, areas };
}

function replayKernel(script: Script, routed: boolean): { s: Summary; threw: string | null; declinedArcs: number } {
    uuidState.n = 0;
    const mesh = new HalfEdgeMesh();
    const spy = vi.spyOn(HalfEdgeMesh.prototype, 'makeArcEdgeWithCrossings');
    try {
        for (const st of script) {
            if (st.op === 'line') {
                const v1 = weld(mesh, st.a);
                const v2 = weld(mesh, st.b);
                if (v1 !== v2 && routed) sketchDrawSegment(mesh, v1, v2);
                else if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
            } else if (st.op === 'arc') {
                const v1 = weld(mesh, st.a);
                const v2 = weld(mesh, st.b);
                const arc = arcOf(st);
                if (v1 !== v2 && routed) sketchDrawCurve(mesh, v1, v2, arc, true);
                else if (v1 !== v2) mesh.makeArcEdgeWithCrossings(v1, v2, arc, true);
            } else {
                const src = script[st.draw];
                if (src.op === 'erase') continue;
                const ids = edgesOnStroke(mesh, src);
                if (ids.size > 0) (routed ? eraseEdges : legacyEraseEdges)(mesh, ids);
            }
        }
        return { s: kernelSummary(mesh), threw: null, declinedArcs: spy.mock.calls.length };
    } catch (e) {
        return { s: kernelSummary(mesh), threw: e instanceof Error ? e.message : String(e), declinedArcs: spy.mock.calls.length };
    } finally {
        spy.mockRestore();
    }
}

function same(a: Summary, b: Summary): boolean {
    if (a.count !== b.count) return false;
    for (let i = 0; i < a.areas.length; i++) {
        if (Math.abs(a.areas[i] - b.areas[i]) > 1e-5 * Math.max(1, Math.abs(a.areas[i]))) return false;
    }
    return true;
}

const SCRIPT_COUNT = Number(process.env.FUZZ_CURVE_SCRIPTS ?? 120);
const BASE_SEED = 0x108_0006;

function log(line: string): void {
    process.stdout.write(`${line}\n`);
}

describe('ADR-108 K6 — curved fuzz-equivalence corpus (ADR-080 harness with arcs)', () => {
    it(`${SCRIPT_COUNT} scripts: the routed kernel matches the arrangement exactly; legacy and pre-K6 are recorded`, () => {
        let legacyClean = 0;
        let beforeClean = 0;
        let afterClean = 0;
        let arcsDrawn = 0;
        let beforeDeclined = 0;
        let afterDeclined = 0;
        const afterFailures: string[] = [];
        const legacyExamples: string[] = [];
        for (let k = 0; k < SCRIPT_COUNT; k++) {
            const seed = BASE_SEED + k;
            const rand = mulberry32(seed);
            const script = genScript(rand, 5 + Math.floor(rand() * 8));
            arcsDrawn += script.filter((s) => s.op === 'arc').length;
            const oracle = replayArrangement(script);

            const legacy = replayKernel(script, false);
            if (!legacy.threw && same(oracle, legacy.s)) legacyClean++;
            else if (legacyExamples.length < 3) legacyExamples.push(`seed=${seed} oracle=${oracle.count} legacy=${legacy.s.count}${legacy.threw ? ` threw=${legacy.threw}` : ''} ${JSON.stringify(script)}`);

            enableEdgeConstructionValidation();
            try {
                setCurvedArrangementEnabledForTest(false);
                const before = replayKernel(script, true);
                beforeDeclined += before.declinedArcs;
                if (!before.threw && same(oracle, before.s)) beforeClean++;
                setCurvedArrangementEnabledForTest(true);
                const after = replayKernel(script, true);
                afterDeclined += after.declinedArcs;
                if (!after.threw && same(oracle, after.s)) afterClean++;
                else afterFailures.push(
                    `seed=${seed} oracle=[${oracle.areas.map((x) => x.toFixed(6))}] routed=[${after.s.areas.map((x) => x.toFixed(6))}]${after.threw ? ` threw=${after.threw}` : ''} ${JSON.stringify(script)}`,
                );
            } finally {
                setCurvedArrangementEnabledForTest(true);
                disableEdgeConstructionValidation();
            }
        }
        log(`\n[ADR-108 K6 curved fuzz] scripts=${SCRIPT_COUNT} arcs drawn=${arcsDrawn}`);
        log(`[ADR-108 K6 curved fuzz] legacy matches oracle: ${legacyClean}/${SCRIPT_COUNT}`);
        log(`[ADR-108 K6 curved fuzz] routed before K6: ${beforeClean}/${SCRIPT_COUNT} exact, ${beforeDeclined} arc draws declined to legacy`);
        log(`[ADR-108 K6 curved fuzz] routed with K6:    ${afterClean}/${SCRIPT_COUNT} exact, ${afterDeclined} arc draws declined to legacy`);
        for (const ex of legacyExamples) log(`  legacy divergence: ${ex}`);
        for (const f of afterFailures.slice(0, 5)) log(`  ROUTED DIVERGENCE: ${f}`);
        expect(afterFailures, afterFailures.slice(0, 3).join('\n')).toEqual([]);
    }, 600_000);

    it('order-invariance with curves: the arrangement is a function of the stroke SET', () => {
        for (let k = 0; k < 60; k++) {
            const seed = (BASE_SEED ^ (k * 2654435761)) >>> 0;
            const rand = mulberry32(seed);
            const strokes = genScript(rand, 4 + Math.floor(rand() * 6)).filter(
                (s): s is Extract<Step, { op: 'line' | 'arc' }> => s.op !== 'erase',
            );
            if (strokes.length < 3) continue;
            const sigs = new Set<string>();
            for (let r = 0; r < 4; r++) {
                const shuffled = [...strokes];
                for (let i = shuffled.length - 1; i > 0; i--) {
                    const j = Math.floor(rand() * (i + 1));
                    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
                }
                const o = replayArrangement(shuffled);
                sigs.add(`${o.count}|${o.areas.map((x) => x.toFixed(9)).join(',')}`);
            }
            expect(sigs.size, `seed=${seed} ${JSON.stringify(strokes)} → ${[...sigs].join(' vs ')}`).toBe(1);
        }
    });
});
