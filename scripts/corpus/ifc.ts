/**
 * The `ifc` suite's element checks (scripts/corpus/worker.ts): each
 * element's volume as read, against IfcOpenShell's measure of the same
 * element or against the net volume the file's own quantity sets give.
 */
import type { IfcReadResult } from '@commonplace-technologies/kernel-ifc';
import type { StepOutcome } from './measure';
import { computeMassProperties, kernelTessellation } from '../../packages/kernel/src/core/kernelApi';
import { kernelQuery } from '../../packages/kernel/src/core/half-edge/KernelQuery';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';

type Vec = [number, number, number];
type Box = { min: Vec; max: Vec };

/** An IFC model's elements as read: each one's class, its volume (null where a body is open) and its box where it stands, in meters. */
export interface IfcRead {
    elements: Map<string, { ifcClass: string; volume: number | null; box: Box | null }>;
    /** The classes the reader leaves out by design (openings, spaces, annotations …). */
    skipped: Set<string>;
    summary: string;
}

/** One element in a reference file (scripts/corpus/ifc-reference.py). */
interface ReferenceElement {
    class: string;
    volume?: number;
    netVolume?: number;
    min?: Vec;
    max?: Vec;
}

/** A body's box where it stands: its vertices and its faces' triangles (a disc's rim bulges past its vertices), each through the body's column-major matrix. */
function addBox(box: Box | null, body: Extract<IfcReadResult, { ok: true }>['elements'][number]['bodies'][number]): Box {
    const out: Box = box ?? { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    const m = body.matrix;
    const add = (x: number, y: number, z: number) => {
        for (let i = 0; i < 3; i++) {
            const w = m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i];
            if (w < out.min[i]) out.min[i] = w;
            if (w > out.max[i]) out.max[i] = w;
        }
    };
    const q = kernelQuery(meshOf(body.model));
    for (const id of q.vertexIds()) add(...q.position(id)!);
    const tris = kernelTessellation(meshOf(body.model)).selectedFaceTriangles(new Set(q.faceIds()));
    if (tris) for (let i = 0; i + 2 < tris.length; i += 3) add(tris[i], tris[i + 1], tris[i + 2]);
    return out;
}

export function ifcElementsOf(read: Extract<IfcReadResult, { ok: true }>): IfcRead {
    const elements = new Map<string, { ifcClass: string; volume: number | null; box: Box | null }>();
    // An element with no body (its reasons are in `refused`) has nothing to measure: the `document` step accounts for it.
    for (const e of read.elements.filter((x) => x.bodies.length)) {
        let volume: number | null = 0;
        let box: Box | null = null;
        for (const b of e.bodies) {
            box = addBox(box, b);
            const v = b.open ? null : computeMassProperties(meshOf(b.model)).volume;
            volume = volume === null || v === null || v === undefined ? null : volume + Math.abs(v);
        }
        elements.set(e.globalId, { ifcClass: e.ifcClass, volume, box });
    }
    const refused = Object.values(read.stats.refused).reduce((a, b) => a + b, 0);
    const cutsRefused = Object.values(read.cuts.refused).reduce((a, b) => a + b, 0);
    // Breaks of buildingSMART's rules the reader met (packages/kernel-ifc/src/ifcRules.ts), by code.
    const rules = Object.entries(read.stats.rules).map(([code, n]) => `${code}×${n}`).join(' ');
    const summary = `${read.schema}, ${read.elements.filter((x) => x.bodies.length).length} elements, ${refused} body items not read, ${read.cuts.made} cuts made, ${cutsRefused} refused, ${read.cuts.bsp} by the BSP engine${rules ? `; rules broken: ${rules}` : ''}`;
    return { elements, skipped: new Set(Object.keys(read.stats.skipped)), summary };
}

/** How far a volume may miss: IfcOpenShell's curved faces are chords no more than 2 degrees of arc each, which loses up to about 2e-4 of a cylinder. */
const TOLERANCE = {
    volume: { ok: 1e-3, near: 1e-2 },
    // An authoring tool's own net volume follows its own rules at joins and layers: a looser match.
    netVolume: { ok: 1e-2, near: 5e-2 },
} as const;
/** Volumes below this many cubic meters are compared absolutely (a 1 cm cube is 1e-6). */
const TINY = 1e-9;
/** A box side may miss by 1 mm plus this share of the box's diagonal (comparePlacement). */
const PLACEMENT_ABS = 1e-3;
const PLACEMENT_REL = 1e-3;

function agreesWith(got: number, want: number, tol: number): boolean {
    return Math.abs(got - want) <= Math.max(tol * Math.abs(want), TINY);
}

export function compareElements(read: IfcRead, reference: { elements: Record<string, ReferenceElement> }, key: 'volume' | 'netVolume', setAside: Record<string, string> = {}): StepOutcome {
    const tol = TOLERANCE[key];
    let agree = 0, compared = 0, notRead = 0, open = 0, aside = 0, fileDiffers = 0;
    const near: string[] = [], wrong: { text: string; miss: number }[] = [];
    for (const [id, ref] of Object.entries(reference.elements)) {
        const want = ref[key];
        if (key === 'netVolume' && want === undefined) continue;
        const ifcClass = ref.class;
        if (read.skipped.has(ifcClass)) continue;
        const got = read.elements.get(id);
        if (!got) {
            if (key === 'volume') notRead++;
            continue;
        }
        if (want === undefined) continue;
        if (key === 'volume' && id in setAside) { aside++; continue; }
        if (got.volume === null) { open++; continue; }
        compared++;
        const miss = Math.abs(got.volume - want) / Math.max(Math.abs(want), TINY);
        if (miss <= tol.ok || Math.abs(got.volume - want) <= TINY) agree++;
        else if (key === 'netVolume' && ref.volume !== undefined && agreesWith(got.volume, ref.volume, TOLERANCE.volume.ok)) {
            // Two independent readings of the geometry agree, so the
            // file's own figure is what departs from its geometry.
            compared--;
            fileDiffers++;
        } else if (miss <= tol.near) near.push(id);
        else wrong.push({ text: `${ifcClass} ${id} ${got.volume.toPrecision(6)} for ${want.toPrecision(6)}`, miss });
    }
    if (key === 'netVolume' && compared === 0 && fileDiffers === 0) return { status: 'unchecked', detail: 'the file gives no net volumes for the elements read' };
    if (key === 'volume' && compared === 0 && notRead === 0) return { status: 'unchecked', detail: 'no element with a body in either reading' };
    wrong.sort((a, b) => b.miss - a.miss);
    const parts = [`${agree} of ${compared} agree`];
    if (near.length) parts.push(`${near.length} near`);
    if (wrong.length) parts.push(`${wrong.length} wrong (worst ${wrong[0].text})`);
    if (open) parts.push(`${open} read open`);
    if (notRead) parts.push(`${notRead} not read`);
    if (fileDiffers) parts.push(`${fileDiffers} where the file's own figure departs from its geometry, both readings of which agree`);
    if (aside) parts.push(`${aside} set aside (reference-set-aside.json)`);
    const detail = parts.join(', ');
    const status = wrong.length ? 'wrong' : notRead ? 'refused' : near.length ? 'near' : compared === 0 ? 'unchecked' : 'ok';
    return { status, detail, agree };
}

/**
 * Where each element stands: its box as read against IfcOpenShell's box of
 * the same element. Each side may miss by 1 mm plus 1e-3 of the box's
 * diagonal (both readers' curved faces are chords, inside the true box):
 * a misplacement (a wrong axis, a lost parent placement, a unit read
 * wrong) misses by far more.
 */
export function comparePlacement(read: IfcRead, reference: { elements: Record<string, ReferenceElement> }, setAside: Record<string, string> = {}): StepOutcome {
    let agree = 0, compared = 0, aside = 0;
    const wrong: { text: string; miss: number }[] = [];
    for (const [id, ref] of Object.entries(reference.elements)) {
        const got = read.elements.get(id);
        if (!got?.box || !ref.min || !ref.max || read.skipped.has(ref.class)) continue;
        if (id in setAside) { aside++; continue; }
        compared++;
        const diagonal = Math.hypot(ref.max[0] - ref.min[0], ref.max[1] - ref.min[1], ref.max[2] - ref.min[2]);
        const allowed = PLACEMENT_ABS + PLACEMENT_REL * diagonal;
        let miss = 0;
        for (let i = 0; i < 3; i++) miss = Math.max(miss, Math.abs(got.box.min[i] - ref.min[i]), Math.abs(got.box.max[i] - ref.max[i]));
        if (miss <= allowed) agree++;
        else wrong.push({ text: `${ref.class} ${id} off by ${miss.toPrecision(3)} m`, miss });
    }
    if (compared === 0) return { status: 'unchecked', detail: 'no element with a box in both readings' };
    wrong.sort((a, b) => b.miss - a.miss);
    const parts = [`${agree} of ${compared} in place`];
    if (wrong.length) parts.push(`${wrong.length} misplaced (worst ${wrong[0].text})`);
    if (aside) parts.push(`${aside} set aside (placement-set-aside.json)`);
    return { status: wrong.length ? 'wrong' : 'ok', detail: parts.join(', '), agree };
}
