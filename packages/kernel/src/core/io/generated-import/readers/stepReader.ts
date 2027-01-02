/**
 * ADR-131 — the STEP reader (AP203, AP214, AP242): a Part 21 file's
 * B-reps into the import IR, phases S1 to S4.
 *
 * - **Shapes and placements.** Every shape representation that holds a
 *   B-rep is a definition, named after its product. Shapes are joined by
 *   `SHAPE_REPRESENTATION_RELATIONSHIP` (the same shape) and placed by a
 *   `REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION` (an assembly
 *   occurrence, named by its `NEXT_ASSEMBLY_USAGE_OCCURRENCE`) or a
 *   `MAPPED_ITEM`; nested placements are flattened, as a `.3dm` file's
 *   blocks are. A representation given to a `PROPERTY_DEFINITION` repeats
 *   a part's bodies for its validation properties and is not a shape; no
 *   body is read twice.
 * - **Layers and colors** (S4). A `PRESENTATION_LAYER_ASSIGNMENT` that
 *   holds a body read is a layer (hidden under an `INVISIBILITY`), on
 *   every placement of that body's shape. Colors (`STYLED_ITEM`) are
 *   counted and ledgered: the kernel colors by tag.
 * - **Validation properties** (S4, D7). Each product's stated volume, area
 *   and centroid, in the IR's units, with the placements of the bodies
 *   they describe; host code measures the built parts against them.
 * - **Bodies.** A `MANIFOLD_SOLID_BREP`'s shell, a `BREP_WITH_VOIDS`'s
 *   shells and a `SHELL_BASED_SURFACE_MODEL`'s shells are each an
 *   `ImportShell`, assembled by the `.3dm` import's own shell assembly
 *   (`stepBrep.ts`, ADR-131 D2). Faces on a `PLANE`, `CYLINDRICAL_SURFACE`,
 *   `CONICAL_SURFACE`, `SPHERICAL_SURFACE` or `TOROIDAL_SURFACE`; edges on
 *   a `LINE`, `POLYLINE`, `CIRCLE`, `ELLIPSE` or B-spline. A
 *   `FACETED_BREP`'s polygons are faces. A body with a face on any other
 *   surface is not read yet (S3) and is counted by its surface type.
 * - **Tessellated geometry** (AP242, S5). A `TESSELLATED_SOLID` or
 *   `TESSELLATED_SHELL`, and a triangulated face or surface set standing
 *   alone, are triangles (strips and fans included). One that stands
 *   beside the B-rep it was made from (its `geometric_link` or
 *   `topological_link`) is left out when that B-rep was read, and stands
 *   in for it when the B-rep was refused.
 * - **Units and tolerance.** The length unit of the shape's context (an
 *   `SI_UNIT` with its prefix, or a conversion-based inch or foot), its
 *   plane angle unit (radian or degree), and its
 *   `UNCERTAINTY_MEASURE_WITH_UNIT`, which the oracle judges by.
 *
 * Loaded with the import, off first paint.
 * @internal
 */
import { bool, listOf, num, partArgs, readStepFile, refId, SI_PREFIX, str, type StepEntity, type StepFile, type StepValue } from '../../StepFile';
import { METERS_PER_UNIT, namedLengthUnit, type ImportDefinition, type ImportFace, type ImportIR, type ImportInstance, type ImportLayer, type ImportLengthUnit, type ImportShell, type Vec3 } from '../ImportIR';
import type { AdapterLedgerEntry } from '../ledger';
import { hairsOf, hairsOfAll } from './stepHairEdges';
import { StepBrep } from './stepBrep';
import { pointsDiagonal, StepGeometry, StepUnsupported, type Frame } from './stepGeometry';
import type { Writable } from '../../../math/Writable';
import { say, sentences } from '../../../messages/say';
import { sampledFallback } from '../sampledFallback';
import { stepFaceSources } from './stepFaceSources';
import { withInversions } from './stepTrimChains';

/**
 * The most body placements one file may expand to. A large real assembly
 * places tens of thousands; this bounds a hostile one's placement tree.
 * @internal
 */
export const MAX_PLACEMENTS = 1_000_000;

/** The most points one faceted shell reads (`facetedFaces`): a large scan mesh holds a few million. */
const MAX_SHELL_POINTS = 20_000_000;

/**
 * What the import ledger calls the source's objects when it counts a
 * STEP shell that came in as flat faces (`buildCheckedThreeDm`).
 * @internal
 */
export const STEP_OBJECTS = 'STEP bodies';

/**
 * What the reader found, by kind, for the ledger and the corpus.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StepStats {
    /** B-rep bodies read: closed shells (solids) and open ones (sheets). */
    readonly solids: number;
    /** B-rep bodies read as open shells (sheets). */
    readonly sheets: number;
    /** Faces read, and of them on a plane and on a cylinder, cone, sphere or torus. */
    readonly faces: number;
    /** Faces read on a plane. */
    readonly planarFaces: number;
    /** Faces read on a cylinder, cone, sphere or torus. */
    readonly curvedFaces: number;
    /** Of the curved faces, cylinder and cone walls built as the kernel's own ruled faces (ADR-131 D4). */
    readonly ruledFaces: number;
    /** ADR-134 S0: cylinder and cone faces by outcome (`StepBrep.cylinderCone`). */
    readonly cylinderCone: Record<string, number>;
    /** Cone points read as the kernel's cone tips (ADR-131 D4). */
    readonly coneTips: number;
    /** Shells read as a whole sphere or torus (ADR-131 D4). */
    readonly revolvedShells: number;
    /**
     * AP242 tessellated bodies (S5): read as triangles; of them, those
     * standing in for a B-rep that was refused; and those left out beside
     * the B-rep they were made from, which was read.
     */
    readonly tessellated: number;
    /** Tessellated bodies standing in for a B-rep that was refused. */
    readonly tessellatedStandIns: number;
    /** Tessellated bodies left out because the B-rep they were made from was read. */
    readonly tessellatedBesideBrep: number;
    /** Triangles read from tessellated bodies. */
    readonly triangles: number;
    /** Bodies not read, by the first entity that stopped each (`CYLINDRICAL_SURFACE`, …). */
    readonly refused: Record<string, number>;
    /** The first reason given for each kind of refusal. */
    readonly why: Record<string, string>;
    /**
     * Bodies the reader's caps refuse that came in as their
     * own facets instead, by the entity that stopped each, and the first
     * reason for each.
     */
    readonly facetedBodies: Record<string, number>;
    /** The first reason given for each entry of `facetedBodies`. */
    readonly facetedWhy: Record<string, string>;
    /** Placements written into the IR. */
    readonly placements: number;
    /** Bodies and faces the file colors (`STYLED_ITEM`), which the kernel does not carry (it colors by tag). */
    readonly coloredBodies: number;
    /** Faces the file colors. The kernel does not carry colors. */
    readonly coloredFaces: number;
}

/**
 * ADR-131 D7 — a product's geometric validation properties, as the file
 * states them: what the bodies placed by `placements` (the product's own,
 * and its components' for an assembly) measure, in the IR's units and the
 * product's frame.
 * @internal
 */
export interface StepValidation {
    /** The product's name. */
    of: string;
    placements: { definition: string; transform: number[] }[];
    volume?: number;
    area?: number;
    centroid?: Vec3;
}

/** @internal */
export interface StepRead {
    ir: ImportIR;
    /** The file's uncertainty, in the IR's unit; 0 when it states none. */
    absoluteTolerance: number;
    stats: StepStats;
    /** The file's own validation properties (D7), one per product that states any. */
    validation: StepValidation[];
}

/** Shape representation types whose items may hold B-reps. */
const REPRESENTATIONS = [
    'SHAPE_REPRESENTATION', 'ADVANCED_BREP_SHAPE_REPRESENTATION', 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
    'FACETED_BREP_SHAPE_REPRESENTATION', 'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION',
    'TESSELLATED_SHAPE_REPRESENTATION',
];

/** AP242 tessellated items read as triangles (S5). */
const TESSELLATED_BODIES = ['TESSELLATED_SOLID', 'TESSELLATED_SHELL'];
const TESSELLATED_FACES = ['TRIANGULATED_FACE', 'COMPLEX_TRIANGULATED_FACE', 'TRIANGULATED_SURFACE_SET', 'COMPLEX_TRIANGULATED_SURFACE_SET'];
/** The items of a shape representation read as bodies. */
const BODY_ITEMS = ['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'SHELL_BASED_SURFACE_MODEL', 'FACETED_BREP', ...TESSELLATED_BODIES, ...TESSELLATED_FACES];

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Column-major 4×4 of a frame. */
const frameMatrix = (f: Frame): number[] => [...f.x, 0, ...f.y, 0, ...f.z, 0, ...f.o, 1];

function multiply(a: number[], b: number[]): number[] {
    const out = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return out;
}

/** The inverse of a rigid frame's matrix. */
function inverseRigid(m: number[]): number[] {
    const R = [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[2], m[6], m[10]]];
    const t = [m[12], m[13], m[14]];
    const out = [...IDENTITY];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[c * 4 + r] = R[c][r];
    for (let r = 0; r < 3; r++) out[12 + r] = -(R[0][r] * t[0] + R[1][r] * t[1] + R[2][r] * t[2]);
    return out;
}


/** Meters per length unit of `u` (an `SI_UNIT` or a `CONVERSION_BASED_UNIT` over one), or null. */
function metersPer(file: StepFile, u: StepEntity, depth = 0): number | null {
    if (depth > 4 || !partArgs(u, 'LENGTH_UNIT')) return null;
    const si = partArgs(u, 'SI_UNIT');
    if (si) {
        const prefix = si[0]?.k === 'enum' ? SI_PREFIX[si[0].v] ?? 1 : 1;
        return si[1]?.k === 'enum' && si[1].v === 'METRE' ? prefix : null;
    }
    const conv = partArgs(u, 'CONVERSION_BASED_UNIT');
    if (conv) {
        const m = refId(conv[1]) !== null ? file.get(refId(conv[1])!) : undefined;
        if (!m) return null;
        // LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4), #mm)
        const v = m.args[0]?.k === 'typed' && m.args[0].args[0]?.k === 'num' ? m.args[0].args[0].v : m.args[0]?.k === 'num' ? m.args[0].v : null;
        const base = refId(m.args[1]) !== null ? file.get(refId(m.args[1])!) : undefined;
        const per = base ? metersPer(file, base, depth + 1) : null;
        return v !== null && per !== null ? v * per : null;
    }
    return null;
}

/** Radians per plane angle unit of `u` (an `SI_UNIT` radian or a `CONVERSION_BASED_UNIT` over one, such as degree), or null. */
function radiansPer(file: StepFile, u: StepEntity, depth = 0): number | null {
    if (depth > 4 || !partArgs(u, 'PLANE_ANGLE_UNIT')) return null;
    const si = partArgs(u, 'SI_UNIT');
    if (si) return si[1]?.k === 'enum' && si[1].v === 'RADIAN' ? (si[0]?.k === 'enum' ? SI_PREFIX[si[0].v] ?? 1 : 1) : null;
    const conv = partArgs(u, 'CONVERSION_BASED_UNIT');
    const m = conv && refId(conv[1]) !== null ? file.get(refId(conv[1])!) : undefined;
    if (!m) return null;
    const v = m.args[0]?.k === 'typed' && m.args[0].args[0]?.k === 'num' ? m.args[0].args[0].v : m.args[0]?.k === 'num' ? m.args[0].v : null;
    const base = refId(m.args[1]) !== null ? file.get(refId(m.args[1])!) : undefined;
    const per = base ? radiansPer(file, base, depth + 1) : null;
    return v !== null && per !== null ? v * per : null;
}

/** The file's length unit, plane angle unit and uncertainty, from its first geometric context that states them. */
function unitsOf(file: StepFile): { meters: number; radians: number; uncertainty: number; basis: string } {
    let meters: number | null = null, radians: number | null = null, uncertainty = 0, basis = 'STEP states no length unit; taken as millimeters, the usual default';
    for (const ctx of file.ofType('GLOBAL_UNIT_ASSIGNED_CONTEXT')) {
        const units = partArgs(ctx, 'GLOBAL_UNIT_ASSIGNED_CONTEXT')!;
        for (const u of listOf(units[0])) {
            const e = refId(u) !== null ? file.get(refId(u)!) : undefined;
            const m = e ? metersPer(file, e) : null;
            if (m !== null && meters === null) { meters = m; basis = `the file's length unit (${m} m)`; }
            const r = e ? radiansPer(file, e) : null;
            if (r !== null && radians === null) radians = r;
        }
        const v = uncertaintyOf(file, ctx);
        if (v > 0) uncertainty = v;
        if (meters !== null) break;
    }
    return { meters: meters ?? 0.001, radians: radians ?? 1, uncertainty, basis };
}

/** The uncertainty a representation context states (file units), 0 when it states none. */
function uncertaintyOf(file: StepFile, ctx: StepEntity): number {
    const unc = partArgs(ctx, 'GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT');
    for (const u of listOf(unc?.[0])) {
        const e = refId(u) !== null ? file.get(refId(u)!) : undefined;
        const a = e?.type === 'UNCERTAINTY_MEASURE_WITH_UNIT' ? e.args[0] : undefined;
        const v = a?.k === 'typed' && a.args[0]?.k === 'num' ? a.args[0].v : a?.k === 'num' ? a.v : 0;
        if (v > 0) return v;
    }
    return 0;
}

/** A faceted B-rep's polygons (`POLY_LOOP`s) as plain faces. */
/**
 * A B-rep body's shells, each read by its own {@link StepBrep} (a solid's
 * outer shell and voids by one), `lenient` as that takes it.
 */
function readBrep(g: StepGeometry, e: StepEntity, tol: number, radians: number, lenient: boolean, skip?: ReadonlySet<number>): { shells: ImportShell[]; readers: StepBrep[] } {
    const read = (reader: StepBrep, fv: StepValue, flip?: boolean): void => {
        const id = refId(fv);
        if (!(id !== null && (skip?.has(id) || reader.hairs.faces.has(id)))) reader.face(fv, flip);
    };
    if (e.type === 'SHELL_BASED_SURFACE_MODEL') {
        const readers = listOf(e.args[1]).map((sh) => {
            const shell = g.entity(sh, 'shell'), reader = new StepBrep(g, tol, radians, lenient), faces = listOf(shell.args[1]);
            reader.hairs = hairsOfAll(g, faces);
            reader.openShell = shell.type === 'OPEN_SHELL';
            for (const fv of faces) read(reader, fv);
            return reader;
        });
        return { shells: readers.map((r) => r.shell()), readers };
    }
    const reader = new StepBrep(g, tol, radians, lenient), shells = [e.args[1], ...(e.type === 'BREP_WITH_VOIDS' ? listOf(e.args[2]) : [])];
    reader.hairs = hairsOfAll(g, bodyFaces(g, e).map(([fv]) => fv));
    for (const sh of shells) {
        let shell = g.entity(sh, 'CLOSED_SHELL');
        let flip = false;
        if (shell.type === 'ORIENTED_CLOSED_SHELL') { flip = !bool(shell.args[3]); shell = g.entity(shell.args[2], 'CLOSED_SHELL'); }
        // A void's shell given turned over (as ISO 10303-42 has it, facing into the void): each face read turned.
        for (const fv of listOf(shell.args[1])) read(reader, fv, flip);
    }
    return { shells: [reader.shell()], readers: [reader] };
}

/** Up to this share of a body's faces may be laid as facets to read the rest exactly; past it the whole body is. */
const MAX_LEFT_OUT_SHARE = 0.5;
/** Re-reads of a body, each leaving out one more face an error names, before it is laid as facets whole: each re-read costs a whole body's read. */
const MAX_NAMED_ROUNDS = 8;

/** A body's faces, each with whether its shell is given turned over. */
function bodyFaces(g: StepGeometry, e: StepEntity): [StepValue, boolean][] {
    const faces: [StepValue, boolean][] = [];
    if (e.type === 'SHELL_BASED_SURFACE_MODEL') for (const sh of listOf(e.args[1])) for (const fv of listOf(g.entity(sh, 'shell').args[1])) faces.push([fv, false]);
    else for (const sh of [e.args[1], ...(e.type === 'BREP_WITH_VOIDS' ? listOf(e.args[2]) : [])]) {
        let shell = g.entity(sh, 'CLOSED_SHELL'), flip = false;
        if (shell.type === 'ORIENTED_CLOSED_SHELL') { flip = !bool(shell.args[3]); shell = g.entity(shell.args[2], 'CLOSED_SHELL'); }
        for (const fv of listOf(shell.args[1])) faces.push([fv, flip]);
    }
    return faces;
}

/**
 * A body whose strict read stops, read exactly but for the few faces that
 * stop it: each face is read alone, strictly and held to the body's size;
 * those that fail alone are left out of a strict read of the body and laid
 * as their own facets instead (`facesAlone`). The shells come back open
 * where those faces were, the facets beside them. `undefined` when more
 * than `MAX_LEFT_OUT_SHARE` of the faces fail, none does, or the body
 * still does not read without them: the caller lays the whole body as
 * facets then.
 */
function readBrepLeavingOut(g: StepGeometry, e: StepEntity, tol: number, radians: number, lost: { n: number; of: number }, named?: number): { shells: ImportShell[]; readers: StepBrep[]; facets: ImportFace[] } | undefined {
    const faces = bodyFaces(g, e);
    const bodySize = bodySizeOf(g, faces, tol, radians);
    const cap = Math.floor(MAX_LEFT_OUT_SHARE * faces.length);
    const skip = new Set<number>(), left: [StepValue, boolean][] = [];
    for (const [fv, flip] of faces) {
        const id = refId(fv);
        if (id === null) return undefined;
        const hairs = hairsOf(g, [fv]);
        if (hairs.faces.size) continue; // between two edges that are one: the body's read leaves it out
        try {
            const reader = new StepBrep(g, tol, radians, false, bodySize);
            reader.hairs = hairs;
            reader.face(fv, flip);
            reader.shell();
        } catch {
            skip.add(id);
            left.push([fv, flip]);
            if (skip.size > cap) return undefined;
        }
    }
    // The face the whole body's read stopped at, where that read named one and it reads alone.
    const first = named === undefined || skip.has(named) ? undefined : faces.find(([fv]) => refId(fv) === named);
    if (first) { skip.add(named!); left.push(first); }
    if (!skip.size || skip.size > cap) return undefined;
    // A face that reads alone may still fail beside the others (its edges split where they meet theirs): the
    // error names it, and it is left out too, until the rest reads or the share left out passes the cap.
    const byId = new Map(faces.map(([fv, flip]) => [refId(fv), [fv, flip] as [StepValue, boolean]]));
    for (let round = 0; ; round++) {
        try {
            const got = readBrep(g, e, tol, radians, false, skip);
            return { ...got, facets: laidAlone(g, left, tol, radians, bodySize, lost) };
        } catch (err) {
            const next = err instanceof StepUnsupported ? err.face : undefined;
            const face = next === undefined ? undefined : byId.get(next);
            if (!face || skip.has(next!) || skip.size >= cap || round >= MAX_NAMED_ROUNDS) return undefined;
            skip.add(next!);
            left.push(face);
        }
    }
}

/** The diagonal of the box of a body's faces' corners. */
function bodySizeOf(g: StepGeometry, faces: readonly [StepValue, boolean][], tol: number, radians: number): number {
    const corners: Vec3[] = [];
    for (const [fv, flip] of faces) {
        const reader = new StepBrep(g, tol, radians, true);
        try { reader.face(fv, flip); } catch { /* its corners read before it stopped still count */ }
        for (const p of reader.vertices) corners.push(p);
    }
    return pointsDiagonal(corners);
}

/** Each face read alone, leniently, as its facets; one that cannot be read even so is counted lost. */
function laidAlone(g: StepGeometry, faces: readonly [StepValue, boolean][], tol: number, radians: number, bodySize: number, lost: { n: number; of: number }): ImportFace[] {
    const out: ImportFace[] = [];
    for (const [fv, flip] of faces) {
        const hairs = hairsOf(g, [fv]);
        if (hairs.faces.size) continue; // no area to lay
        try {
            const reader = new StepBrep(g, tol, radians, true, bodySize);
            reader.hairs = hairs;
            reader.face(fv, flip);
            const h = reader.shell();
            for (const f of sampledFallback(h)) out.push(f);
            lost.n += unlaid(h);
            lost.of += h.faces.length;
        } catch {
            lost.n++;
            lost.of++;
        }
    }
    return out;
}

/**
 * A B-rep body (`MANIFOLD_SOLID_BREP`, `BREP_WITH_VOIDS` or
 * `SHELL_BASED_SURFACE_MODEL`) of `file` as exact shells, read strictly,
 * its lengths times `scale`: for a reader of a format whose B-reps are
 * STEP's under other names (IFC's advanced B-reps). Throws
 * `StepUnsupported` where a face is not read.
 * @internal
 */
export function readBrepShells(file: StepFile, e: StepEntity, scale: number, tol: number, radians: number): ImportShell[] {
    return readBrep(new StepGeometry(file, scale), e, tol, radians, false).shells;
}

/**
 * How many of a shell's faces its fallback lays no facet for (a curved face
 * read past the cap whose trims do not fit its surface: ABC 64791, ABC 0007
 * 72680). They are counted lost, so the import says so; a part left
 * enclosing nothing is refused when it is built (`buildFromImportIR`
 * withoutHollow).
 */
function unlaid(h: ImportShell): number {
    const laid = new Set(h.fallback.map((f) => f.shellFace));
    return h.faces.filter((_, i) => !laid.has(i)).length;
}

/**
 * A body whose faces do not assemble into a shell even read leniently:
 * each face read alone, as a sheet, and its facets kept,
 * which weld where the faces met when the part is built. A face that
 * cannot be read even alone is counted lost, as a face its fallback lays
 * no facet for is (`unlaid`): the caller refuses the body when most of its
 * faces are lost, and otherwise brings it in with the loss said.
 * @internal
 */
export function facesAlone(g: StepGeometry, e: StepEntity, tol: number, radians: number, lost = { n: 0, of: 0 }): ImportFace[] {
    // The body's size, from every face's corners: each face alone is judged against the body's tolerances, not its own.
    const faces = bodyFaces(g, e);
    return laidAlone(g, faces, tol, radians, bodySizeOf(g, faces, tol, radians), lost);
}

function facetedFaces(g: StepGeometry, shell: StepEntity): ImportFace[] {
    const out: ImportFace[] = [];
    // A face, loop or point named many times over is read each time: a few
    // kilobytes that share them can ask for billions of points, so the
    // points one shell reads are counted.
    let points = 0;
    for (const fv of listOf(shell.args[1])) {
        const f = g.entity(fv, 'face');
        const loops = listOf(f.args[1]).map((b) => {
            const bound = g.entity(b, 'bound');
            const loop = g.entity(bound.args[1], 'POLY_LOOP');
            if (loop.type !== 'POLY_LOOP') throw new StepUnsupported(loop.type, sentences(say('step-why.faceted-face-needs-poly-loops')));
            const refs = listOf(loop.args[1]);
            if ((points += refs.length) > MAX_SHELL_POINTS) throw new StepUnsupported('CLOSED_SHELL', sentences(say('step-why.too-many-shell-points', { max: MAX_SHELL_POINTS })));
            const pts = refs.map((p) => g.point(p));
            return { outer: bound.type === 'FACE_OUTER_BOUND', pts: bool(bound.args[2]) ? pts : pts.reverse() };
        });
        if (!loops.length) continue;
        const k = Math.max(0, loops.findIndex((l) => l.outer));
        out.push({ outer: loops[k].pts, ...(loops.length > 1 ? { holes: loops.filter((_, j) => j !== k).map((l) => l.pts) } : {}) });
    }
    return out;
}

/**
 * An AP242 triangulated face or surface set as triangles (each an
 * `ImportFace`), in the IR's units. Its points are its `COORDINATES_LIST`'s,
 * through its `pnindex` when it has one (1-based both ways); a strip's
 * triangles alternate in winding, a fan's share its first point; a
 * triangle with a repeated point is dropped.
 */
function triangulated(g: StepGeometry, e: StepEntity): Vec3[][] {
    const coords = g.entity(e.args[1], 'COORDINATES_LIST');
    if (coords.type !== 'COORDINATES_LIST') throw new StepUnsupported(coords.type, sentences(say('step-why.expected-coordinates-list')));
    const pts = listOf(coords.args[2]).map((p) => { const c = g.nums(p); return [c[0] * g.scale, c[1] * g.scale, c[2] * g.scale] as Vec3; });
    // A face carries a geometric link before its index; a surface set does not.
    const at = e.type.endsWith('_FACE') ? 5 : 4;
    const pnindex = g.nums(e.args[at]);
    const point = (k: number): Vec3 => {
        const i = pnindex.length ? pnindex[k - 1] : k;
        const p = pts[i - 1];
        if (!p) throw new StepUnsupported(e.type, sentences(say('step-why.index-past-coordinates')));
        return p;
    };
    const tris: [number, number, number][] = [];
    if (e.type.startsWith('COMPLEX_')) {
        for (const strip of listOf(e.args[at + 1]).map((x) => g.nums(x))) {
            for (let i = 0; i + 2 < strip.length; i++) tris.push(i % 2 ? [strip[i + 1], strip[i], strip[i + 2]] : [strip[i], strip[i + 1], strip[i + 2]]);
        }
        for (const fan of listOf(e.args[at + 2]).map((x) => g.nums(x))) {
            for (let i = 1; i + 1 < fan.length; i++) tris.push([fan[0], fan[i], fan[i + 1]]);
        }
    } else {
        for (const t of listOf(e.args[at + 1])) { const [a, b, c] = g.nums(t); tris.push([a, b, c]); }
    }
    return tris.filter(([a, b, c]) => a !== b && b !== c && a !== c).map((t) => t.map(point));
}

/** A tessellated body's or face's triangles. */
function tessellatedTriangles(g: StepGeometry, e: StepEntity): Vec3[][] {
    if (TESSELLATED_FACES.includes(e.type)) return triangulated(g, e);
    const out: Vec3[][] = [];
    for (const it of listOf(e.args[1])) {
        const f = g.entity(it, /* internal */ 'tessellated item');
        if (!TESSELLATED_FACES.includes(f.type)) throw new StepUnsupported(f.type, sentences(say('step-why.tessellated-item-not-read')));
        out.push(...triangulated(g, f));
    }
    return out;
}

/**
 * Read a STEP file's B-reps into the import IR (ADR-131 S1 to S4).
 * @internal
 */
export function readStep(bytes: Uint8Array, options: StepReadOptions = {}): StepRead {
    return withInversions(() => readStepFrom(bytes, options));
}

/**
 * How `readStep` reads.
 * @internal
 */
export interface StepReadOptions {
    /**
     * A body whose strict read stops comes back as a shell with no faces, in
     * its place among the shells, and is not read again face by face
     * (`readBrepLeavingOut`, `facesAlone`). For a caller that keeps only a
     * whole shell and has the body's own triangles to put in its place
     * (`readStl`): a body read with faces left out or laid as facets is no
     * use to it, and reading each face alone costs most of the read.
     */
    readonly wholeBodies?: boolean;
}

function readStepFrom(bytes: Uint8Array, options: StepReadOptions): StepRead {
    const file = readStepFile(new TextDecoder().decode(bytes));
    const { meters, radians, uncertainty, basis } = unitsOf(file);
    // Keep the file's unit when the IR has it; otherwise write meters.
    const named = namedLengthUnit(meters);
    const unit: ImportLengthUnit = named ?? 'm';
    const scale = named ? 1 : meters;
    const g = new StepGeometry(file, scale);
    // Where the file says a face's surface came from (the kernel's own writer adds it): kept on the built face.
    g.faceSources = stepFaceSources(file, meters / scale, (u) => metersPer(file, u));
    const tol = uncertainty * scale;
    const stats: Writable<StepStats> = {
        solids: 0, sheets: 0, faces: 0, planarFaces: 0, curvedFaces: 0, ruledFaces: 0, cylinderCone: {}, coneTips: 0, revolvedShells: 0, tessellated: 0, tessellatedStandIns: 0, tessellatedBesideBrep: 0, triangles: 0, refused: {}, why: {}, facetedBodies: {}, facetedWhy: {}, placements: 0, coloredBodies: 0, coloredFaces: 0,
    };
    const ref = (v: StepValue | undefined): StepEntity | undefined => (refId(v) !== null ? file.get(refId(v)!) : undefined);
    const refuse = (why: string) => { stats.refused[why] = (stats.refused[why] ?? 0) + 1; };

    // A representation given to a PROPERTY_DEFINITION (the "solid data
    // associated with" a part that its validation properties describe)
    // repeats the part's own bodies: it is not a shape of its own.
    const aside = new Set<number>();
    for (const sdr of file.ofType('SHAPE_DEFINITION_REPRESENTATION')) {
        const rep = refId(sdr.args[1]);
        if (rep !== null && ref(sdr.args[0])?.type === 'PROPERTY_DEFINITION') aside.add(rep);
    }
    // Shapes: representations joined by plain relationships are one shape (union-find).
    const reps = REPRESENTATIONS.flatMap((t) => file.ofType(t))
        .filter((e, i, a) => a.findIndex((x) => x.id === e.id) === i && !aside.has(e.id));
    const parent = new Map<number, number>(reps.map((r) => [r.id, r.id]));
    const find = (x: number): number => { let r = x; while (parent.get(r) !== r && parent.has(r)) r = parent.get(r)!; return r; };
    // An assembly occurrence's name, by the relationship that places it; left
    // out when every occurrence has the same one (a writer's boilerplate).
    const nauos = file.ofType('NEXT_ASSEMBLY_USAGE_OCCURRENCE');
    const nauoName = (n: StepEntity) => str(n.args[1]) || str(n.args[0]);
    const namesTell = new Set(nauos.map(nauoName)).size > 1 || nauos.length === 1;
    const occurrenceName = new Map<number, string>();
    for (const cdsr of file.ofType('CONTEXT_DEPENDENT_SHAPE_REPRESENTATION')) {
        const rel = refId(cdsr.args[0]);
        const nauo = ref(ref(cdsr.args[1])?.args[2]);
        if (rel !== null && namesTell && nauo?.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE' && nauoName(nauo)) occurrenceName.set(rel, nauoName(nauo));
    }
    const transformed: { child: number; parent: number; m: number[]; name?: string }[] = [];
    const relations = [...file.ofType('SHAPE_REPRESENTATION_RELATIONSHIP'), ...file.ofType('REPRESENTATION_RELATIONSHIP')]
        .filter((e, i, all) => all.findIndex((x) => x.id === e.id) === i); // a complex one is listed under both
    for (const rel of relations) {
        const base = partArgs(rel, 'REPRESENTATION_RELATIONSHIP') ?? partArgs(rel, 'SHAPE_REPRESENTATION_RELATIONSHIP');
        if (!base) continue;
        const r1 = refId(base[2]), r2 = refId(base[3]);
        if (r1 === null || r2 === null || !parent.has(r1) || !parent.has(r2)) continue;
        const withT = partArgs(rel, 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION');
        if (withT) {
            const idt = g.entity(withT[0], 'ITEM_DEFINED_TRANSFORMATION');
            if (idt.type !== 'ITEM_DEFINED_TRANSFORMATION') { refuse(idt.type); continue; }
            try {
                const m = multiply(frameMatrix(g.frame(idt.args[3])), inverseRigid(frameMatrix(g.frame(idt.args[2]))));
                transformed.push({ child: r1, parent: r2, m, name: occurrenceName.get(rel.id) });
            } catch (e) {
                refuse(e instanceof StepUnsupported ? e.entity : 'placement');
            }
        } else {
            parent.set(find(r1), find(r2));
        }
    }

    // Product names, by representation.
    const nameOf = new Map<number, string>();
    for (const sdr of file.ofType('SHAPE_DEFINITION_REPRESENTATION')) {
        const rep = refId(sdr.args[1]);
        const pds = refId(sdr.args[0]) !== null ? file.get(refId(sdr.args[0])!) : undefined;
        const pd = pds && refId(pds.args[2]) !== null ? file.get(refId(pds.args[2])!) : undefined;
        const pdf = pd && refId(pd.args[2]) !== null ? file.get(refId(pd.args[2])!) : undefined;
        const product = pdf && refId(pdf.args[2]) !== null ? file.get(refId(pdf.args[2])!) : undefined;
        if (rep !== null && product?.type === 'PRODUCT') nameOf.set(rep, str(product.args[1]) || str(product.args[0]));
    }

    // Each shape's bodies and mapped items.
    const definitions: ImportDefinition[] = [];
    const defOfShape = new Map<number, string>();
    /** A shape's surface models, built as a definition of their own beside its solids. */
    const sheetDefOfShape = new Map<number, string>();
    const mapped: { child: number; parent: number; m: number[]; name?: string }[] = [];
    /** The shape each body read is in, by the body's entity, and by each of its shells'. */
    const bodyShape = new Map<number, number>();
    const shapeReps = new Map<number, StepEntity[]>();
    for (const r of reps) {
        const s = find(r.id);
        shapeReps.set(s, [...(shapeReps.get(s) ?? []), r]);
    }
    /** Each shape's bodies read, and its tessellated items, read once every B-rep has been. */
    const read = new Map<number, { shells: ImportShell[]; sheets: ImportShell[]; faces: ImportFace[]; tessellated: StepEntity[] }>();
    const lostOf = new Map<number, number>(); // faces a faceted body's fallback could not lay, by shape
    const laidFaces = { count: 0, why: new Set<string>() }; // faces laid as facets beside an exact body (readBrepLeavingOut)
    /** B-reps (and their shells) read, and refused: what a tessellated body's link names. */
    const readBodies = new Set<number>(), refusedBodies = new Set<number>();
    /** Surface models read (and their shells): what a layer names when it holds a shape's surfaces apart from its solid. */
    const sheetBodies = new Set<number>();
    /** The B-reps (or shells) a tessellated item says it was made from: its triangles stand in for one refused. */
    const linkedFromTessellation = new Set<number>();
    for (const t of [...TESSELLATED_BODIES, ...TESSELLATED_FACES]) for (const e of file.ofType(t)) {
        const link = TESSELLATED_BODIES.includes(e.type) ? refId(e.args[2]) : refId(e.args[4]);
        if (link !== null) linkedFromTessellation.add(link);
    }
    for (const [shape, members] of shapeReps) {
        // A part's bodies are read at the uncertainty its own context states (a writer gives a tolerant
        // part a context of its own, ADR-126 D8), else the file's.
        const own = Math.max(0, ...members.map((r) => { const c = ref(r.args[2]); return c ? uncertaintyOf(file, c) * scale : 0; }));
        const shapeTol = own > 0 ? own : tol;
        // Where that is more than the file's, the shell carries it, as it carries what the reader measures.
        const withOwn = (h: ImportShell): ImportShell => (shapeTol > tol && !((h.tolerance ?? 0) >= shapeTol) ? { ...h, tolerance: shapeTol } : h);
        const shells: ImportShell[] = [];
        const sheets: ImportShell[] = [];
        const faces: ImportFace[] = [];
        const tessellated: StepEntity[] = [];
        read.set(shape, { shells, sheets, faces, tessellated });
        for (const r of members) {
            for (const item of listOf(r.args[1])) {
                const e = refId(item) !== null ? file.get(refId(item)!) : undefined;
                if (!e || bodyShape.has(e.id)) continue;
                // Only a body (or a placement of another shape) is read: a construction plane, a sketch or
                // an axis beside it is not, and is no body's, so a layer that holds it holds no body.
                if (e.type !== 'MAPPED_ITEM' && !BODY_ITEMS.includes(e.type)) continue;
                if (e.type !== 'MAPPED_ITEM') bodyShape.set(e.id, shape);
                if (TESSELLATED_BODIES.includes(e.type) || TESSELLATED_FACES.includes(e.type)) { tessellated.push(e); continue; }
                const body = [e.id, ...(e.type === 'MANIFOLD_SOLID_BREP' || e.type === 'BREP_WITH_VOIDS' ? [refId(e.args[1])] : e.type === 'SHELL_BASED_SURFACE_MODEL' ? listOf(e.args[1]).map(refId) : [])]
                    .filter((x): x is number => x !== null);
                // A layer or style may name a body's shell rather than the body: the shell is in the body's shape.
                for (const b of body) if (!bodyShape.has(b)) bodyShape.set(b, shape);
                try {
                    if (e.type === 'MANIFOLD_SOLID_BREP' || e.type === 'BREP_WITH_VOIDS' || e.type === 'SHELL_BASED_SURFACE_MODEL') {
                        let got: ReturnType<typeof readBrep>;
                        try {
                            got = readBrep(g, e, shapeTol, radians, false);
                        } catch (err) {
                            // A body the caps refuse comes in as its own facets, with the reason, unless the
                            // file's triangles stand in for it. Anything else that stops it (or stops this) refuses it.
                            if (!(err instanceof StepUnsupported) || body.some((b) => linkedFromTessellation.has(b))) throw err;
                            if (options.wholeBodies) {
                                (e.type === 'SHELL_BASED_SURFACE_MODEL' ? sheets : shells).push({ vertices: [], edges: [], faces: [], fallback: [] });
                                continue;
                            }
                            // Exact without the few faces that stop it, when that is all: the rest stays exact.
                            const lost = { n: 0, of: 0 };
                            const kept = readBrepLeavingOut(g, e, shapeTol, radians, lost, err.face);
                            if (kept) {
                                if (lost.n) lostOf.set(shape, (lostOf.get(shape) ?? 0) + lost.n);
                                shells.push(...kept.shells.map(withOwn));
                                for (const f of kept.facets) faces.push(f);
                                for (const b of body) readBodies.add(b);
                                stats.solids++;
                                laidFaces.count += lost.of - lost.n;
                                laidFaces.why.add(err.message);
                                continue;
                            }
                            let fallback: ImportFace[];
                            try {
                                const hs = readBrep(g, e, shapeTol, radians, true).shells;
                                fallback = hs.flatMap(sampledFallback);
                                for (const h of hs) { lost.n += unlaid(h); lost.of += h.faces.length; }
                            } catch { fallback = facesAlone(g, e, shapeTol, radians, lost); }
                            // Most of the body's faces not laid is not the part: refused. A few lost are counted and said.
                            if (2 * lost.n > lost.of) throw err;
                            if (lost.n) lostOf.set(shape, (lostOf.get(shape) ?? 0) + lost.n);
                            if (!fallback.length) throw err;
                            // One at a time: a finely faceted body's facets are more than a call's arguments may be.
                            for (const f of fallback) faces.push(f);
                            stats.facetedBodies[err.entity] = (stats.facetedBodies[err.entity] ?? 0) + 1;
                            stats.facetedWhy[err.entity] ??= err.message;
                            continue;
                        }
                        (e.type === 'SHELL_BASED_SURFACE_MODEL' ? sheets : shells).push(...got.shells.map(withOwn));
                        for (const b of e.type === 'SHELL_BASED_SURFACE_MODEL' ? listOf(e.args[1]).map(refId).filter((x): x is number => x !== null) : body) readBodies.add(b);
                        if (e.type === 'SHELL_BASED_SURFACE_MODEL') for (const b of body) sheetBodies.add(b);
                        for (const reader of got.readers) {
                            stats.ruledFaces += reader.ruledFaces;
                            for (const [k, n] of Object.entries(reader.cylinderCone)) stats.cylinderCone[k] = (stats.cylinderCone[k] ?? 0) + n;
                            stats.coneTips += reader.coneTips;
                            stats.revolvedShells += reader.revolvedShells;
                            stats.faces += reader.faceCount;
                            stats.planarFaces += reader.planar;
                            stats.curvedFaces += reader.curvedFaces;
                        }
                        if (e.type === 'SHELL_BASED_SURFACE_MODEL') stats.sheets += got.shells.length; else stats.solids++;
                    } else if (e.type === 'FACETED_BREP') {
                        const fs = facetedFaces(g, g.entity(e.args[1], 'CLOSED_SHELL'));
                        faces.push(...fs);
                        stats.solids++;
                        stats.faces += fs.length;
                        stats.planarFaces += fs.length;
                    } else if (e.type === 'MAPPED_ITEM') {
                        const map = g.entity(e.args[1], 'REPRESENTATION_MAP');
                        const child = refId(map.args[1]);
                        if (child === null || !parent.has(child)) continue;
                        const m = multiply(frameMatrix(g.frame(e.args[2])), inverseRigid(frameMatrix(g.frame(map.args[0]))));
                        mapped.push({ child, parent: r.id, m, ...(str(e.args[0]) ? { name: str(e.args[0]) } : {}) });
                    }
                } catch (err) {
                    for (const b of body) refusedBodies.add(b);
                    if (err instanceof StepUnsupported) { refuse(err.entity); stats.why[err.entity] ??= err.message; }
                    else refuse(`error: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
                }
            }
        }
    }
    // Tessellated bodies (AP242, S5): left out beside the B-rep they were made from when it was read.
    for (const { faces, tessellated } of read.values()) {
        for (const e of tessellated) {
            const link = TESSELLATED_BODIES.includes(e.type) ? refId(e.args[2]) : refId(e.args[4]);
            if (link !== null && readBodies.has(link)) { stats.tessellatedBesideBrep++; continue; }
            try {
                const tris = tessellatedTriangles(g, e);
                if (!tris.length) continue;
                faces.push(...tris.map((outer) => ({ outer })));
                stats.tessellated++;
                if (link !== null && refusedBodies.has(link)) stats.tessellatedStandIns++;
                stats.triangles += tris.length;
                stats.faces += tris.length;
                if (e.type === 'TESSELLATED_SOLID') stats.solids++; else stats.sheets++;
            } catch (err) {
                if (err instanceof StepUnsupported) { refuse(err.entity); stats.why[err.entity] ??= err.message; }
                else refuse(`error: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
            }
        }
    }
    // A surface model beside a solid in one shape (a datum or construction surface, as CAD writers
    // give them on their own layer) is a definition of its own: in the solid's, its faces would
    // overlap the solid's or stand open beside it, and the solid would not be closed.
    for (const [shape, members] of shapeReps) {
        const { shells, sheets, faces } = read.get(shape)!;
        const apart = sheets.length > 0 && (shells.length > 0 || faces.length > 0);
        const solids = apart ? shells : [...shells, ...sheets];
        const name = members.map((m) => nameOf.get(m.id)).find(Boolean);
        if (solids.length || faces.length) {
            const id = `s${definitions.length}`;
            definitions.push({ id, ...(name ? { name } : {}), faces, ...(solids.length ? { shells: solids } : {}), ...(lostOf.get(shape) ? { fallbackLostFaces: lostOf.get(shape) } : {}) });
            defOfShape.set(shape, id);
        }
        if (apart) {
            const id = `s${definitions.length}`;
            definitions.push({ id, name: `${name ?? 'Part'} surfaces`, faces: [], shells: sheets });
            sheetDefOfShape.set(shape, id);
        }
    }

    // Placements: from each root shape down the transformed relationships and mapped items.
    const children = new Map<number, { child: number; m: number[]; name?: string }[]>();
    const placedSomewhere = new Set<number>();
    for (const t of [...transformed, ...mapped]) {
        const p = find(t.parent), c = find(t.child);
        const list = children.get(p);
        if (list) list.push({ child: c, m: t.m, name: t.name });
        else children.set(p, [{ child: c, m: t.m, name: t.name }]);
        placedSomewhere.add(c);
    }
    /**
     * Every body placement under `shape`, `m` placing it. The tree is the
     * file's, so its size is bounded here: an assembly that names a
     * sub-assembly twice at each of 32 levels asks for 2^32 placements
     * from a few kilobytes, so past {@link MAX_PLACEMENTS} steps of the
     * walk (over the whole file) it is refused rather than expanded.
     */
    let visits = 0;
    const walk = (shape: number, m: number[], out: ImportInstance[], name?: string, depth = 0, withSheets = true): ImportInstance[] => {
        if (depth > 32) return out;
        if (++visits > MAX_PLACEMENTS) throw new StepUnsupported('NEXT_ASSEMBLY_USAGE_OCCURRENCE', sentences(say('step-why.too-many-placements', { max: MAX_PLACEMENTS })));
        for (const def of [defOfShape.get(shape), withSheets ? sheetDefOfShape.get(shape) : undefined]) {
            if (def) out.push({ definition: def, transform: m, ...(name ? { name } : {}) });
        }
        for (const c of children.get(shape) ?? []) walk(c.child, multiply(m, c.m), out, c.name, depth + 1, withSheets);
        return out;
    };
    const instances: ImportInstance[] = [];
    for (const shape of shapeReps.keys()) if (!placedSomewhere.has(shape)) walk(shape, IDENTITY, instances);
    stats.placements = instances.length;

    // Layers (D6): each becomes a tag on the placements of the shapes it holds.
    const shapeOfItem = (e: StepEntity | undefined, depth = 0): number | undefined => {
        if (!e || depth > 32) return undefined;
        if (e.type === 'STYLED_ITEM') return shapeOfItem(ref(e.args[2]), depth + 1);
        return bodyShape.get(e.id) ?? (parent.has(e.id) ? find(e.id) : undefined);
    };
    const hidden = new Set<number>();
    for (const inv of file.ofType('INVISIBILITY')) for (const it of listOf(inv.args[0])) if (refId(it) !== null) hidden.add(refId(it)!);
    // The definitions a layer's item is in: where a shape's surfaces stand apart from its solid,
    // a surface model is in the surfaces' definition only and a solid in the solid's only (a CAD
    // writer hides its construction surfaces on a layer of their own: CTC 04's 'Fill.1').
    const defsOfItem = (e: StepEntity | undefined): string[] => {
        const shape = shapeOfItem(e);
        if (shape === undefined) return [];
        const solid = defOfShape.get(shape), sheet = sheetDefOfShape.get(shape);
        const item = e?.type === 'STYLED_ITEM' ? undefined : e;
        if (item && solid !== undefined && sheet !== undefined && bodyShape.has(item.id)) return [sheetBodies.has(item.id) ? sheet : solid];
        return [solid, sheet].filter((d): d is string => d !== undefined);
    };
    const layers: ImportLayer[] = [];
    const layersOfDef = new Map<string, string[]>();
    for (const pla of file.ofType('PRESENTATION_LAYER_ASSIGNMENT')) {
        const defs = new Set(listOf(pla.args[2]).flatMap((it) => defsOfItem(ref(it))));
        if (!defs.size) continue;
        const name = str(pla.args[0]) || `Layer ${layers.length + 1}`;
        let layer = layers.find((l) => l.name === name);
        if (!layer) { layer = { id: `l${layers.length}`, name }; layers.push(layer); }
        if (hidden.has(pla.id)) layer.visible = false;
        for (const d of defs) if (!layersOfDef.get(d)?.includes(layer.id)) layersOfDef.set(d, [...(layersOfDef.get(d) ?? []), layer.id]);
    }
    for (const inst of instances) {
        const on = layersOfDef.get(inst.definition);
        if (on?.length) inst.layers = on;
    }

    // Colors (D6): the kernel colors by tag, not by body or face, so they are counted and ledgered.
    for (const si of file.ofType('STYLED_ITEM')) {
        const item = ref(si.args[2]);
        if (!item || !listOf(si.args[1]).length) continue;
        if (bodyShape.has(item.id)) stats.coloredBodies++;
        else if (item.type === 'ADVANCED_FACE' || item.type === 'FACE_SURFACE') stats.coloredFaces++;
    }
    const ledger: AdapterLedgerEntry[] = [];
    if (stats.coloredBodies + stats.coloredFaces) {
        const which = stats.coloredBodies && stats.coloredFaces ? 'both' : stats.coloredBodies ? 'bodies' : 'faces';
        ledger.push({ effect: 'lost', subject: 'colors', count: stats.coloredBodies + stats.coloredFaces, reversible: 'from-source',
            detail: sentences(say('ledger.read.step-colors', { which, bodies: stats.coloredBodies, faces: stats.coloredFaces })) });
    }
    // Tessellated bodies (S5): triangles, where a B-rep would have been exact.
    if (stats.tessellatedStandIns) {
        ledger.push({ effect: 'changed', subject: 'tessellated bodies', count: stats.tessellatedStandIns, reversible: 'from-source',
            detail: sentences(say('ledger.read.step-stand-ins', { count: stats.tessellatedStandIns })) });
    }
    // Bodies the caps refused, as their own facets.
    const facetedCount = Object.values(stats.facetedBodies).reduce((a, b) => a + b, 0);
    if (facetedCount) {
        const why = Object.values(stats.facetedWhy).join('; ');
        ledger.push({ effect: 'changed', subject: 'faceted bodies', count: facetedCount, reversible: 'from-source',
            detail: sentences(say('ledger.read.step-faceted', { count: facetedCount, why })) });
    }
    if (laidFaces.count) {
        ledger.push({ effect: 'changed', subject: 'faceted faces', count: laidFaces.count, reversible: 'from-source',
            detail: sentences(say('ledger.read.step-faces-faceted', { count: laidFaces.count, why: [...laidFaces.why].join('; ') })) });
    }
    if (stats.tessellatedBesideBrep) {
        ledger.push({ effect: 'kept', subject: 'tessellated bodies', count: stats.tessellatedBesideBrep, reversible: 'exact',
            detail: sentences(say('ledger.read.step-triangulations', { count: stats.tessellatedBesideBrep })) });
    }

    // Validation properties (D7): a product's own volume, area and centroid.
    const metersIr = named ? METERS_PER_UNIT[named] : 1;
    const shapeOfPds = (pds: StepEntity): number | undefined => {
        for (const sdr of file.ofType('SHAPE_DEFINITION_REPRESENTATION')) {
            if (refId(sdr.args[0]) !== pds.id) continue;
            const rep = refId(sdr.args[1]);
            if (rep !== null && parent.has(rep)) return find(rep);
        }
        return undefined;
    };
    /** A measure's value in the IR's units, by its unit's length exponent (`exp`: 3 volume, 2 area). */
    const inIr = (value: number, unit: StepEntity | undefined, exp: number): number => {
        const el = unit?.type === 'DERIVED_UNIT' ? ref(listOf(unit.args[0])[0]) : undefined;
        const base = el ? ref(el.args[0]) : undefined;
        const per = base ? metersPer(file, base) : null;
        const power = el && el.args[1]?.k === 'num' ? el.args[1].v : exp;
        return value * ((per ?? meters) / metersIr) ** power;
    };
    const byShape = new Map<number, StepValidation>();
    for (const pdr of file.ofType('PROPERTY_DEFINITION_REPRESENTATION')) {
        const prop = ref(pdr.args[0]);
        if (prop?.type !== 'PROPERTY_DEFINITION' || !/^geometric[ _]validation[ _]property$/i.test(str(prop.args[0]))) continue;
        let target = ref(prop.args[2]);
        if (target?.type === 'SHAPE_ASPECT') target = ref(target.args[2]);
        // A property of an occurrence (its centroid in the assembly) is not checked: the product's own is.
        if (target?.type !== 'PRODUCT_DEFINITION_SHAPE' || ref(target.args[2])?.type !== 'PRODUCT_DEFINITION') continue;
        const shape = shapeOfPds(target);
        if (shape === undefined) continue;
        let v = byShape.get(shape);
        if (!v) {
            const pd = ref(target.args[2]);
            const product = ref(ref(pd?.args[2])?.args[2]);
            // The product's solids: a surface model beside them is not part of what the file measured.
            v = { of: str(product?.args[1]) || str(product?.args[0]) || 'the model', placements: walk(shape, IDENTITY, [], undefined, 0, false) };
            byShape.set(shape, v);
        }
        for (const it of listOf(ref(pdr.args[1])?.args[1])) {
            const e = ref(it);
            if (e?.type === 'CARTESIAN_POINT') { v.centroid = g.point(it); continue; }
            if (e?.type !== 'MEASURE_REPRESENTATION_ITEM') continue;
            const x = num(e.args[1]);
            const kind = e.args[1]?.k === 'typed' ? e.args[1].type : '';
            if (x === null) continue;
            if (kind === 'VOLUME_MEASURE') v.volume = inIr(x, ref(e.args[2]), 3);
            else if (kind === 'AREA_MEASURE') v.area = inIr(x, ref(e.args[2]), 2);
        }
    }
    const validation = [...byShape.values()].filter((v) => v.placements.length && (v.volume !== undefined || v.area !== undefined || v.centroid));

    const refusedCount = Object.values(stats.refused).reduce((n, k) => n + k, 0);
    return {
        ir: {
            irVersion: 1,
            units: { unit, basis },
            format: `STEP ${file.schemas.join(', ')}`.trim(),
            definitions,
            instances,
            notLoaded: refusedCount
                ? Object.entries(stats.refused).map(([what, count]) => ({ what: `bodies on ${what} (not read yet)`, count }))
                : [],
            ...(layers.length ? { layers } : {}),
            ...(ledger.length ? { ledger } : {}),
        },
        absoluteTolerance: tol,
        stats,
        validation,
    };
}
