/**
 * The `dxf` suite's checks (test-models/corpus/README.md): DXF drawings
 * from other programs read with `kernel-dxf`, held against ezdxf's reading
 * of the same file (test-models/corpus/dxf/reference.json, written by
 * scripts/corpus/dxf-reference.py), drawn into a model with the kernel's
 * drawing verbs, and written back out and read again.
 */
import { validate } from '@commonplace-technologies/kernel';
import { drawDxf, readDxf, writeDxf, type DxfDrawing, type DxfEntity, type DxfPoint, type DxfReadResult } from '@commonplace-technologies/kernel-dxf';
import type { StepOutcome } from './measure';
import { meshVerbContext } from '../../packages/kernel/src/core/kernelApi';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

type Read = Extract<DxfReadResult, { ok: true }>;

/** ezdxf's reading of one file: the entities of each kind the reader reads, text left out, and their box. */
export interface DxfReference {
    counts: Partial<Record<Exclude<DxfEntity['kind'], 'text'>, number>>;
    box: [number, number, number, number] | null;
}

/** What a case keeps of its file: its read. */
export interface DxfCase {
    read: Read;
}

/**
 * How far a side of the box may miss ezdxf's, as a fraction of the box's
 * diagonal. Both boxes follow the curves (ezdxf's exactly, this one at 64
 * points a Bézier piece), so a curve read wrong misses by far more.
 */
export const DXF_BOX_REL = 1e-4;

/** How long the draw step may take; a drawing past it is drawn in part and the step is `timeout`. */
export const DXF_DRAW_SECONDS = Number(process.env.CORPUS_DXF_DRAW_SECONDS) || 300;

/** Entities drawn in one call: the step stops between calls when its time is up. */
const DRAW_BATCH = 1;

const TURN = 2 * Math.PI;

/** The file read, or why it was not. */
export async function readDxfCase(bytes: Uint8Array): Promise<DxfCase | StepOutcome> {
    const read = await readDxf(bytes);
    if (!read.ok) return { status: 'read-failed', detail: `${read.error.code}: ${read.error.message}` };
    return { read };
}

/** Points along a clamped NURBS curve (de Boor's algorithm), `n` a span. */
function splinePoints(e: Extract<DxfEntity, { kind: 'spline' }>, n: number): DxfPoint[] {
    const { degree: p, knots: U, controls: P } = e;
    const w = e.weights ?? P.map(() => 1);
    const out: DxfPoint[] = [];
    for (let span = p; span < U.length - p - 1; span++) {
        if (!(U[span + 1] > U[span])) continue;
        for (let s = 0; s <= n; s++) {
            const t = U[span] + ((U[span + 1] - U[span]) * s) / n;
            const d = Array.from({ length: p + 1 }, (_, j) => {
                const i = span - p + j;
                return [P[i][0] * w[i], P[i][1] * w[i], w[i]];
            });
            for (let r = 1; r <= p; r++) {
                for (let j = p; j >= r; j--) {
                    const i = span - p + j;
                    const den = U[i + p - r + 1] - U[i];
                    const a = den > 0 ? (t - U[i]) / den : 0;
                    for (let c = 0; c < 3; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
                }
            }
            out.push([d[p][0] / d[p][2], d[p][1] / d[p][2]]);
        }
    }
    return out;
}

/** Points along an arc of the circle about `c` of radius `r`, from `a0` through `sweep`. */
function arcPoints(c: DxfPoint, r: number, a0: number, sweep: number): DxfPoint[] {
    const out: DxfPoint[] = [];
    // The quarter turns inside the arc hold its box's sides.
    const n = Math.max(2, Math.ceil(Math.abs(sweep) / TURN * 256));
    for (let i = 0; i <= n; i++) {
        const a = a0 + (sweep * i) / n;
        out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
    }
    for (let q = Math.ceil(Math.min(a0, a0 + sweep) / (TURN / 4)); q * (TURN / 4) <= Math.max(a0, a0 + sweep); q++) {
        const a = q * (TURN / 4);
        out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
    }
    return out;
}

/** Points along an entity, enough to give its box to {@link DXF_BOX_REL}. */
function entityPoints(e: DxfEntity): DxfPoint[] {
    switch (e.kind) {
        case 'line': return [e.from, e.to];
        case 'circle': return arcPoints(e.center, e.radius, 0, TURN);
        case 'arc': {
            let sweep = ((e.endDegrees - e.startDegrees) / 180 * Math.PI % TURN + TURN) % TURN;
            if (sweep === 0) sweep = TURN;
            return arcPoints(e.center, e.radius, e.startDegrees / 180 * Math.PI, sweep);
        }
        case 'ellipse': {
            const minor: DxfPoint = [-e.majorAxis[1] * e.ratio, e.majorAxis[0] * e.ratio];
            let sweep = e.endParam - e.startParam;
            if (Math.abs(sweep) < TURN) sweep = ((sweep % TURN) + TURN) % TURN || TURN;
            const n = 1024;
            return Array.from({ length: n + 1 }, (_, i) => {
                const t = e.startParam + (sweep * i) / n;
                return [e.center[0] + Math.cos(t) * e.majorAxis[0] + Math.sin(t) * minor[0], e.center[1] + Math.cos(t) * e.majorAxis[1] + Math.sin(t) * minor[1]] as DxfPoint;
            });
        }
        case 'spline': return splinePoints(e, 64);
        case 'polyline': {
            const out: DxfPoint[] = [...e.points];
            const n = e.closed ? e.points.length : e.points.length - 1;
            for (let i = 0; i < n; i++) {
                const b = e.bulges?.[i] ?? 0;
                if (b === 0) continue;
                const p = e.points[i], q = e.points[(i + 1) % e.points.length];
                const chord = Math.hypot(q[0] - p[0], q[1] - p[1]);
                if (chord === 0) continue;
                const sweep = 4 * Math.atan(b);
                const r = chord / (2 * Math.abs(Math.sin(sweep / 2)));
                // The center lies off the chord's midpoint, to the left for a counterclockwise arc.
                const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
                const h = (r * Math.cos(sweep / 2)) * Math.sign(b);
                const ux = -(q[1] - p[1]) / chord, uy = (q[0] - p[0]) / chord;
                const c: DxfPoint = [mx + ux * h, my + uy * h];
                out.push(...arcPoints(c, r, Math.atan2(p[1] - c[1], p[0] - c[0]), sweep));
            }
            return out;
        }
        case 'text': return [];
    }
}

/** The box of the drawing's entities other than text. */
export function drawingBox(d: DxfDrawing): [number, number, number, number] | null {
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const e of d.entities) {
        for (const p of entityPoints(e)) {
            box[0] = Math.min(box[0], p[0]); box[1] = Math.min(box[1], p[1]);
            box[2] = Math.max(box[2], p[0]); box[3] = Math.max(box[3], p[1]);
        }
    }
    return box[0] <= box[2] ? box : null;
}

/** The entities of each kind, text left out. */
export function kindCounts(d: DxfDrawing): DxfReference['counts'] {
    const out: DxfReference['counts'] = {};
    for (const e of d.entities) if (e.kind !== 'text') out[e.kind] = (out[e.kind] ?? 0) + 1;
    return out;
}

const listCounts = (c: DxfReference['counts']) => Object.entries(c).sort().map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing';

/** How far `box` misses `ref`, as a fraction of `ref`'s diagonal (0 when both are empty, Infinity when one is). */
function boxMiss(box: DxfReference['box'], ref: DxfReference['box']): number {
    if (!box || !ref) return box === ref ? 0 : Infinity;
    const diag = Math.hypot(ref[2] - ref[0], ref[3] - ref[1]);
    const miss = Math.max(...box.map((v, i) => Math.abs(v - ref[i])));
    return diag > 0 ? miss / diag : miss;
}

/**
 * The read against ezdxf's: `ok` when it reads as many entities of each
 * kind (blocks placed, text left out) and their box agrees to
 * {@link DXF_BOX_REL}; `wrong` otherwise; `unchecked` when ezdxf could not
 * read the file, or when its reading is set aside (`setAside`, the reason:
 * test-models/corpus/dxf/reference-set-aside.json). The detail counts what was read and what was left out.
 */
export function dxfImportStep(c: DxfCase, ref: DxfReference | undefined, setAside?: string): StepOutcome {
    const counts = kindCounts(c.read.drawing);
    const skipped = c.read.ledger.map((e) => [e.subject, e.count ?? 0] as const).sort().map(([k, v]) => `${v} ${k}`).join(', ');
    const detail = `${c.read.version}, ${c.read.drawing.units}: ${listCounts(counts)}${skipped ? `; left out ${skipped}` : ''}`;
    if (!ref) return { status: 'unchecked', detail: `${detail}; ezdxf did not read the file` };
    if (setAside) return { status: 'unchecked', detail: `${detail}; ezdxf reads ${listCounts(ref.counts)}, set aside: ${setAside}` };
    const kinds = new Set([...Object.keys(counts), ...Object.keys(ref.counts)]) as Set<keyof DxfReference['counts']>;
    const differ = [...kinds].filter((k) => (counts[k] ?? 0) !== (ref.counts[k] ?? 0));
    if (differ.length) return { status: 'wrong', detail: `${detail}; ezdxf reads ${listCounts(ref.counts)}` };
    const miss = boxMiss(drawingBox(c.read.drawing), ref.box);
    if (miss > DXF_BOX_REL) return { status: 'wrong', detail: `${detail}; box ${Number.isFinite(miss) ? miss.toExponential(1) : 'wholly'} off ezdxf's` };
    return { status: 'ok', detail };
}

/**
 * Draw the drawing into a fresh model: `ok` when every entity is drawn
 * exactly and the model passes the validator; `refused` when an entity
 * could not be drawn exactly or a drawing verb refused one (the first
 * reason given); `wrong` on a validator problem; `timeout` when it takes
 * longer than {@link DXF_DRAW_SECONDS}, with how far it got.
 */
export async function dxfDrawStep(c: DxfCase): Promise<StepOutcome> {
    const all = c.read.drawing.entities.filter((e) => e.kind !== 'text');
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const start = performance.now();
    const notDrawn: Record<string, number> = {};
    const refusals: string[] = [];
    let done = 0;
    for (; done < all.length; done += DRAW_BATCH) {
        if (performance.now() - start > DXF_DRAW_SECONDS * 1000) {
            return { status: 'timeout', detail: `drew ${done} of ${all.length} entities in ${DXF_DRAW_SECONDS} s (${mesh.faces.size} faces)` };
        }
        const r = await drawDxf(ctx, { ...c.read.drawing, entities: all.slice(done, done + DRAW_BATCH) });
        for (const [k, v] of Object.entries(r.notDrawn)) notDrawn[k] = (notDrawn[k] ?? 0) + v;
        for (const f of r.refusals) refusals.push(f.message);
    }
    const seconds = ((performance.now() - start) / 1000).toFixed(1);
    const drew = `${all.length} entities, ${mesh.faces.size} faces, ${seconds} s`;
    const problems = validate(mesh).problems;
    if (problems.length) return { status: 'wrong', detail: `${drew}; validator: ${problems[0].message}` };
    const left = Object.entries(notDrawn).sort().map(([k, v]) => `${v} ${k}`);
    if (left.length || refusals.length) {
        const why = [...(left.length ? [`not drawn exactly: ${left.join(', ')}`] : []), ...(refusals.length ? [`${refusals.length} refused (${refusals[0]})`] : [])];
        return { status: 'refused', detail: `${drew}; ${why.join('; ')}` };
    }
    return { status: 'ok', detail: drew };
}

/** Whether two numbers agree to `tol` of their size (or of 1, near 0). */
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

/** The first difference between two entities, or null. Angles are compared as directions. */
function entityDiff(a: DxfEntity, b: DxfEntity, tol: number): string | null {
    if (a.kind !== b.kind) return `a ${a.kind} came back a ${b.kind}`;
    if (a.layer !== b.layer) return `layer "${a.layer}" came back "${b.layer}"`;
    const angle = (x: number, y: number) => near(Math.cos(x), Math.cos(y), tol) && near(Math.sin(x), Math.sin(y), tol);
    const walk = (x: unknown, y: unknown, key: string): string | null => {
        if (typeof x === 'number' && typeof y === 'number') {
            const ok = /angle|param/i.test(key) ? angle(x, y) : near(x, y, tol);
            return ok ? null : `${key} ${x} came back ${y}`;
        }
        if (Array.isArray(x) && Array.isArray(y)) {
            if (x.length !== y.length) return `${key} has ${x.length} values, came back with ${y.length}`;
            for (let i = 0; i < x.length; i++) { const d = walk(x[i], y[i], key); if (d) return d; }
            return null;
        }
        if (x && y && typeof x === 'object' && typeof y === 'object') {
            const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
            for (const k of keys) {
                // A spline's weights all 1 may be left out either way.
                if (k === 'weights') {
                    const wx = (x as Record<string, number[] | undefined>)[k], wy = (y as Record<string, number[] | undefined>)[k];
                    if ((wx ?? []).every((v) => v === 1) && (wy ?? []).every((v) => v === 1)) continue;
                }
                if (k === 'bulges') {
                    const bx = (x as Record<string, number[] | undefined>)[k] ?? [], by = (y as Record<string, number[] | undefined>)[k] ?? [];
                    const n = Math.max(bx.length, by.length);
                    for (let i = 0; i < n; i++) if (!near(bx[i] ?? 0, by[i] ?? 0, tol)) return `bulge ${i} ${bx[i] ?? 0} came back ${by[i] ?? 0}`;
                    continue;
                }
                const d = walk((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], k);
                if (d) return d;
            }
            return null;
        }
        return x === y ? null : `${key} ${JSON.stringify(x)} came back ${JSON.stringify(y)}`;
    };
    return walk(a, b, a.kind);
}

/**
 * Write the drawing with `writeDxf` and read the file again: `ok` when
 * every entity comes back the same, in the same order, its numbers to
 * 1e-12 of their size; `wrong` with the first that does not.
 */
export async function dxfWriteStep(c: DxfCase): Promise<StepOutcome> {
    const d = c.read.drawing;
    const written = writeDxf(d);
    if (!written.ok) return { status: 'wrong', detail: `the drawing read does not write: ${written.error.message}` };
    const back = await readDxf(written.text);
    if (!back.ok) return { status: 'wrong', detail: `the written file does not read: ${back.error.message}` };
    const e = back.drawing.entities;
    if (e.length !== d.entities.length) return { status: 'wrong', detail: `${d.entities.length} entities written, ${e.length} read back` };
    if (back.drawing.units !== d.units) return { status: 'wrong', detail: `units ${d.units} came back ${back.drawing.units}` };
    for (let i = 0; i < e.length; i++) {
        const diff = entityDiff(d.entities[i], e[i], 1e-12);
        if (diff) return { status: 'wrong', detail: `entity ${i}: ${diff}` };
    }
    return { status: 'ok', detail: `${e.length} entities` };
}
