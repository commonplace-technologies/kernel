/**
 * The verb fuzzer: random sequences of the kernel's modeling verbs (the
 * Booleans `unite` / `subtract` / `intersect` and rigid `move`, `offset`
 * push and pull and its `move` / `wall` / `inset` modes, `skin`, `imprint`,
 * `fold`, `revolve`, `sweep` along a path, `loft` with straight and
 * circular profiles, the net round trip, and the volumes that make their
 * operands), through the public API (`src/kernel/`), on a document of
 * several meshes that share one `MeshHistory`, with the postcondition
 * gate on. The kernel fuzzer (`../fuzz.test.ts`) drives Euler operators
 * and builders on one mesh; this one drives what a person does to solids.
 *
 * Each step is one verb on a document that holds solids two ways: each in a
 * mesh of its own (a Context, in an application's terms), and as loose
 * shells in the root mesh, where a push or a new volume meets the shells
 * beside it.
 * Operands are drawn on a coarse grid on purpose, so faces, edges and
 * corners of different solids coincide often, plus a small offset from the
 * grid (`JITTER`) so that they sometimes nearly coincide.
 *
 * A step fails when:
 *   - the verb threw (`threw`), or the gate caught a result the kernel was
 *     about to commit invalid (`postcondition-refused`);
 *   - it committed, and the validator finds a problem in a mesh it did not
 *     have before (`invalid`);
 *   - it committed a volume that cannot be right (`volume`): a union
 *     smaller than its larger operand, a difference larger than its first,
 *     a pull that lost volume, a push that gained it, a rigid move or an
 *     imprint that changed it, a fold whose unfolded sheet changed area;
 *   - it committed a face that is not paper (its developability
 *     certificate neither `constructed` nor `recognized`) where there was
 *     none, or turned a paper face into one, and did not say so with its
 *     loss warning (`paper`; `paperLosses.ts`). A
 *     piece of a face that already was not paper (inside its box, or in
 *     the mesh it was removed from) is not a new loss;
 *   - it refused and still changed the document (`refusal-changed-model`);
 *   - undo does not give back the document as it was just before the verb,
 *     or redo as it was after (`undo` / `redo`); an undo step's redo and
 *     undo again likewise. A step that draws its profiles first (revolve,
 *     sweep, loft, fold) is held to the document after them: each is an
 *     undo step of its own.
 * Every other refusal is an answer (a typed refusal is how the kernel says
 * an edit has no valid result), counted by its code.
 * @internal
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import {
    draw,
    fold,
    foldUpNet,
    imprint,
    intersect as combineIntersect,
    layOutNet,
    loft,
    meshVerbContext,
    MeshHistory,
    move as combineMove,
    offset,
    revolve,
    skin,
    subtract as combineSubtract,
    sweep,
    unite as combineUnite,
    type MeshVerbContext,
    type VerbResult,
} from '../../../../kernel';
import { unfoldFaces, type Point2 } from '../../../analysis/Unfolding';
import { HalfEdgeMesh, type Face } from '../../../half-edge/HalfEdgeMesh';
import { findSolidShells, solidPartOf } from '../../../half-edge/DisjointShells';
import { computeFaceSurfaceArea } from '../../../half-edge/FaceArea';
import { computeSignedVolume, validateMesh } from '../../../half-edge/MeshValidator';
import { halfEdgeToMeshGL, type MeshGLGridReport } from '../../../half-edge/MeshGLConverter';
import type { DeviationRule } from '../../../half-edge/RenderDeviation';
import { sortInMeshOrder } from '../../../half-edge/LocalReach';
import { isCurvedFaceDescription } from '../../../scene/IntersectionOverlay';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { normalizeMessage as norm } from './signature';
import { KNOWN_VERB_BUGS } from './knownVerbBugs';
import { LOSS_CODES, paperByFace, paperLosses, type PaperMap } from './paperLosses';

type P3 = [number, number, number];

/** The grid every operand is drawn on, in model units. */
const GRID = 0.5;

/**
 * Offsets from the grid: none, below the weld, about the weld, well
 * above it. Index 0 is the most likely (the args shrink toward it).
 * @internal
 */
export const JITTER = [0, 1e-12, 1e-9, 1e-6, 1e-3] as const;

/**
 * How far a committed volume may stray past a bound, relative to the
 * larger volume in the comparison: a curved face's volume is measured on
 * its tessellation, so a cut through it moves the measure by the sag.
 */
const VOLUME_REL = 1e-3;

/**
 * How far the kernel's volume of a solid may stray from its triangles'
 * (`measureDisagrees`): the soup is chorded at a hundredth of the render
 * sag (`FINE_SOUP`), well under this, so a larger gap is a wrong measure or a surface that is
 * not the face its edges bound.
 */
const MEASURE_REL = 2e-3;

/** The measures' absolute floor, relative to the cube of the solid's box diagonal. */
const MEASURE_FLOOR_REL = 1e-6;

/** Chords at a hundredth of each surface's render sag: the soup's volume within about 1e-4 of the surface's (a solid about as thick as its curves are big). */
const FINE_SOUP = { cap: Infinity, fraction: 0.01 } as const;

/**
 * Chords at a tenth, then a hundredth, of {@link FINE_SOUP}'s sag, for a
 * second look when the soup and the kernel disagree. A chord's sag is
 * relative to its curve's size, not the solid's: a sliver a thousandth of
 * its curve's radius thick (an intersection of two cylinders that barely
 * overlap, verb soak seed 8) stays a percent short at {@link FINE_SOUP}.
 */
const FINER_SOUPS = [{ cap: Infinity, fraction: 0.001 }, { cap: Infinity, fraction: 0.0001 }] as const;

/** A box's own net, laid out or folded back up, refused: always a defect. */
const NET_REFUSED = 'net.round-trip-refused';

/**
 * Refusal codes that are not an answer about the operands but the kernel
 * saying its own result went wrong: a Boolean's arithmetic failed, a push
 * built a result its own check rejected. On solids drawn on a grid, each
 * is a defect behind a typed refusal.
 */
const SUSPECT_CODES = new Set(['numerical-failure', 'offset.invalid-result', NET_REFUSED]);

/**
 * One step of a verb sequence.
 * @internal
 */
export type VerbStep =
    /**
     * `nudge` (model units) moves the base off the grid point, and `twist`
     * (radians) turns it further about z: the tolerance-straddling cases
     * (`straddle.ts`) place a feature an exact multiple of a tolerance away.
     */
    | { op: 'box'; root: boolean; at: P3; size: P3; turn: number; jitter: number; nudge?: P3; twist?: number }
    /** `nudge` as a box's; `grow` (model units) is added to the radius. */
    | { op: 'cylinder'; root: boolean; at: P3; radius: number; height: number; axis: number; wedge: number; jitter: number; nudge?: P3; grow?: number }
    /**
     * `root` revolves in the root's mesh, beside its loose shells, about a
     * z axis through `at` (grid x, y); else in a mesh of its own, about z.
     */
    | { op: 'revolve'; inner: number; width: number; height: number; degrees: number; circle?: boolean; root?: boolean; at?: [number, number] }
    | { op: 'sweep'; size: number; path: P3[]; circle?: boolean }
    | { op: 'loft'; size: P3; top: P3; turn: number; circle?: boolean }
    | { op: 'combine'; kind: 'unite' | 'subtract' | 'intersect'; a: number; b: number }
    | { op: 'move'; solid: number; turn: number; by: P3; scale: boolean }
    /** `near` picks `face` among the faces next to a revolve's (`revolveNeighborhood`), not the document's. */
    /**
     * `facing` picks `face` among the flat faces whose normal points that
     * way, and `extra` (model units) is added to the distance.
     */
    | { op: 'push'; face: number; steps: number; reach: number; near?: boolean; facing?: P3; extra?: number }
    | { op: 'offset'; mode: 'move' | 'wall' | 'inset'; face: number; steps: number; reach: number; near?: boolean; facing?: P3; extra?: number }
    | { op: 'skin'; a: number; b: number }
    | { op: 'imprint'; a: number; b: number }
    | { op: 'fold'; size: P3; crease: number; degrees: number }
    | { op: 'net'; size: P3; turn: number }
    | { op: 'undo' };

/**
 * Why a step failed.
 * @internal
 */
export type VerbFailureKind =
    | 'threw'
    | 'postcondition-refused'
    | 'invalid'
    | 'volume'
    | 'measure'
    | 'paper'
    | 'suspect-refusal'
    | 'refusal-changed-model'
    | 'undo'
    | 'redo'
    | 'frame';

/**
 * A failed step.
 * @internal
 */
export interface VerbFailure {
    index: number;
    step: VerbStep;
    kind: VerbFailureKind;
    /** The class of the failure: the step, the kind, the first message without its ids and numbers. */
    signature: string;
    messages: string[];
}

/**
 * What a sequence did.
 * @internal
 */
export interface VerbRun {
    failure: VerbFailure | null;
    /** Verb outcomes by `<op>/<code>` (`<op>/ok` for a commit). */
    outcomes: Map<string, number>;
}

/** A solid an op can take: a mesh of its own, whole, or a closed loose shell of the root's. */
interface Solid {
    mesh: HalfEdgeMesh;
    faces: Face[];
    /** The path a verb edits it at: `[id]` for a mesh of its own, `[]` for the root. */
    path: string[];
}

const p = (x: number, y: number, z: number): P3 => [x, y, z];
const add = (a: P3, b: P3): P3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** The faces of `mesh` in edge-connected shells, each in the mesh's order (never id order). */
function shells(mesh: HalfEdgeMesh): Face[][] {
    const seen = new Set<Face>();
    const out: Face[][] = [];
    for (const start of mesh.faces.values()) {
        if (seen.has(start)) continue;
        const shell: Face[] = [];
        const queue = [start];
        seen.add(start);
        while (queue.length) {
            const f = queue.pop()!;
            shell.push(f);
            // Every loop: a stub standing out of a hole in a wall joins the wall's shell through its inner loop.
            for (const h of mesh.getFaceHalfEdges(f, 'all')) {
                const g = h.twin?.face;
                if (g && !seen.has(g)) { seen.add(g); queue.push(g); }
            }
        }
        out.push(sortInMeshOrder(mesh.faces, shell));
    }
    return out;
}

const closedShell = (mesh: HalfEdgeMesh, faces: readonly Face[]) =>
    faces.length > 1 && faces.every((f) => mesh.getFaceHalfEdges(f, 'all').every((h) => !!h.twin?.face));

/** `mesh`'s closed shells alone: open geometry beside them bounds nothing. `null` when it holds none. */
function closedPart(mesh: HalfEdgeMesh): HalfEdgeMesh | null {
    if (mesh.faces.size === 0) return null;
    const split = findSolidShells(mesh);
    if (split.solids.length === 0) return null;
    return split.hasSketch ? solidPartOf(mesh, split.solids) : mesh;
}

/**
 * The volume a closed mesh bounds, summed over its surface's triangles
 * (the composer's soup, which follows every curve to the render sag): a
 * measure independent of the kernel's own (`computeSignedVolume`, which
 * reads a polyhedral shell's corners and a curved one's face moments).
 * Summed on the soup's float64 positions (the converter's report), about
 * the center of their box: the soup's own float32 copy rounds a corner
 * by up to 2⁻²⁴ of its distance from the origin, which on a wall a few
 * millionths thick is a few percent of its volume (a soak find, November 2026).
 */
function soupVolume(mesh: HalfEdgeMesh, deviation: DeviationRule = FINE_SOUP): number {
    const report: MeshGLGridReport = { gridFaceIds: new Set() };
    const g = halfEdgeToMeshGL(mesh, 0, undefined, undefined, report, deviation);
    const P = report.positions ?? Array.from(g.vertProperties);
    const T = g.triVerts;
    const n = report.positions ? 3 : g.numProp;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 2 < P.length; i += n) {
        for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i + k]); hi[k] = Math.max(hi[k], P[i + k]); }
    }
    const [ox, oy, oz] = lo.map((l, k) => (l + hi[k]) / 2);
    let v6 = 0;
    for (let i = 0; i < T.length; i += 3) {
        const a = T[i] * n, b = T[i + 1] * n, c = T[i + 2] * n;
        const ax = P[a] - ox, ay = P[a + 1] - oy, az = P[a + 2] - oz;
        const bx = P[b] - ox, by = P[b + 1] - oy, bz = P[b + 2] - oz;
        const cx = P[c] - ox, cy = P[c + 1] - oy, cz = P[c + 2] - oz;
        v6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    }
    return v6 / 6;
}

/** The volume each of `mesh`'s closed shells bounds, by the soup measure. */
function closedShellVolumes(mesh: HalfEdgeMesh): number[] {
    if (mesh.faces.size === 0) return [];
    return findSolidShells(mesh).solids.map((faces) => soupVolume(solidPartOf(mesh, [faces])));
}

/** The volume `mesh`'s closed shells bound, by the soup measure. */
function closedVolume(mesh: HalfEdgeMesh): number {
    const part = closedPart(mesh);
    return part ? soupVolume(part) : 0;
}

/**
 * The kernel's volume of `mesh`'s closed shells against the soup's, when
 * they disagree by more than the render sag can account for (`MEASURE_REL`).
 */
function measureDisagrees(mesh: HalfEdgeMesh): string | null {
    const part = closedPart(mesh);
    if (!part) return null;
    const kernel = computeSignedVolume(part);
    const soup = soupVolume(part);
    // A slab below the weld (the grid's 1e-12 and 1e-9 offsets make them)
    // is welded shut in the soup: the floor is the volume of the model's
    // box at the weld's relative size.
    let lo = new Vector3(Infinity, Infinity, Infinity);
    let hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of part.vertices.values()) { lo = lo.min(v.position); hi = hi.max(v.position); }
    const floor = MEASURE_FLOOR_REL * hi.distanceTo(lo) ** 3;
    if (Math.abs(kernel - soup) <= Math.max(floor, MEASURE_REL * Math.max(Math.abs(kernel), Math.abs(soup)))) return null;
    let coarse = soup;
    for (const deviation of FINER_SOUPS) {
        const finer = soupVolume(part, deviation);
        const verdict = chordGap(kernel, coarse, finer, floor);
        if (verdict === 'agrees') return null;
        if (verdict === 'diverges') break;
        coarse = finer;
    }
    return `kernel volume ${kernel} but the surface encloses ${soup}`;
}

/**
 * What the soup at a tenth of the sag (`finer`) says of the gap between
 * the kernel's volume and the soup's at the coarser sag (`coarse`). The
 * gap must at least halve (a chord's error falls with its sag, about
 * tenfold here) or it is not the chords': a surface that is not the face
 * its edges bound converges to its own volume, not the kernel's
 * (`'diverges'`). Having halved, `'agrees'` when it is within
 * {@link MEASURE_REL} (or `floor`), else `'closing'`.
 * @internal
 */
export function chordGap(kernel: number, coarse: number, finer: number, floor = 0): 'agrees' | 'closing' | 'diverges' {
    const left = Math.abs(kernel - finer);
    if (left > Math.abs(kernel - coarse) / 2) return 'diverges';
    return left <= Math.max(floor, MEASURE_REL * Math.max(Math.abs(kernel), Math.abs(finer))) ? 'agrees' : 'closing';
}

/** The validator's problems in `mesh`, by signature; checked as closed when every half-edge has a face. */
function problemsOf(mesh: HalfEdgeMesh): Set<string> {
    let closed = mesh.faces.size > 0;
    for (const h of mesh.halfEdges.values()) if (!h.face) { closed = false; break; }
    return new Set(validateMesh(mesh, '+1', { expectClosed: closed }).map(problemSignature));
}

/** A validator problem without its ids and numbers, its rule tag (`[rule36]`) kept whole in front. */
function problemSignature(problem: string): string {
    const rule = problem.match(/\[rule\s*(\d+[a-z]?)\]/i);
    return rule ? `[rule${rule[1]}] ${norm(problem.replace(rule[0], ''))}` : norm(problem);
}

/**
 * One document under the fuzzer: its meshes, their one history, and what
 * the steps need to find their operands. Exported for the history stress.
 *
 * The root mesh holds loose shells side by side; each other mesh (a
 * Context, to an application) holds what one step built apart from the
 * rest, in the order the steps made them. Every mesh's verbs go through
 * the one `MeshHistory`, so undo and redo walk the document's steps in
 * order, as an application's history does. A mesh, once made, stays in
 * the document (an undo empties it), as a Context does.
 * @internal
 */
export class FuzzDocument {
    readonly cm = new MeshHistory();
    readonly root = new HalfEdgeMesh();
    /** The meshes of their own, in the order the steps made them. */
    readonly placedMeshes: { id: string; mesh: HalfEdgeMesh }[] = [];
    /** The document just before the step's verb ran, after any profiles it drew first (`markVerb`). */
    verbBase: string | null = null;

    /**
     * Run each Boolean a second time on copies of its operands moved by one
     * rigid motion, and (unite, intersect) with the operands swapped: the
     * outcome must not change (`frameChecks`).
     */
    frames = false;
    /** The seed of the next Boolean's motion. */
    frameSeed = 1;

    /** Run once just before the next step's verb, after its operands are read (the history stress arms a fault here). */
    beforeVerb: (() => void) | null = null;

    /** Called just before a step's verb: what a refusal must leave and its undo give back. */
    markVerb(): void {
        this.verbBase = this.saved();
        const hook = this.beforeVerb;
        this.beforeVerb = null;
        hook?.();
    }
    /**
     * Meshes holding a solid a verb committed crossing itself, with a
     * warning (ADR-108 Layer 4: the kernel keeps it and says so). What such
     * a shell bounds is not a volume, so no volume check reads them.
     */
    readonly crossing = new Set<HalfEdgeMesh>();
    /** The last step's operands include a solid that crosses itself: its refusals are answers. */
    operandsCross = false;
    /** The mesh the last step edited or made. */
    lastMesh: HalfEdgeMesh | null = null;
    /** Meshes a revolve committed into: where `near` pushes look. */
    readonly revolved = new Set<HalfEdgeMesh>();

    /** The mesh at `path`: the root for `[]`. */
    meshAt(path: readonly string[]): HalfEdgeMesh {
        return path.length === 0 ? this.root : this.placedMeshes.find((p) => p.id === path[0])?.mesh ?? this.root;
    }

    /** The public verb context of the mesh at `path`, on the document's history. */
    ctx(path: readonly string[] = []): MeshVerbContext {
        const mesh = this.meshAt(path);
        this.lastMesh = mesh;
        return meshVerbContext(mesh, this.cm);
    }

    /** A new, empty mesh of its own: where a step builds a solid apart from the rest. */
    newContext(name: string): string[] {
        const id = `${name}-${this.placedMeshes.length}`;
        this.placedMeshes.push({ id, mesh: new HalfEdgeMesh() });
        return [id];
    }

    /** Every mesh in the document, by id: the root, then the others in the order they were made. */
    meshes(): Map<string, HalfEdgeMesh> {
        const out = new Map<string, HalfEdgeMesh>([['root', this.root]]);
        for (const { id, mesh } of this.placedMeshes) out.set(id, mesh);
        return out;
    }

    /** The solids, in document order: meshes of their own that are one closed solid, then the root's closed loose shells. */
    solids(): Solid[] {
        const out: Solid[] = [];
        for (const { id, mesh } of this.placedMeshes) {
            if (mesh.faces.size === 0) continue;
            const faces = [...mesh.faces.values()];
            if (!shells(mesh).every((s) => closedShell(mesh, s))) continue;
            if ([...mesh.halfEdges.values()].some((h) => !h.face)) continue;
            out.push({ mesh, faces, path: [id] });
        }
        for (const faces of shells(this.root)) {
            if (closedShell(this.root, faces)) out.push({ mesh: this.root, faces, path: [] });
        }
        return out;
    }

    /** Every mesh a Move can take, with its path: the meshes of their own, then the root. */
    placed(): { mesh: HalfEdgeMesh; path: string[] }[] {
        const out: { mesh: HalfEdgeMesh; path: string[] }[] = [];
        for (const { id, mesh } of this.placedMeshes) if (mesh.faces.size > 0) out.push({ mesh, path: [id] });
        if (this.root.faces.size > 0) out.push({ mesh: this.root, path: [] });
        return out;
    }

    /** Every face a push can take, with the path of its mesh. */
    faces(): { face: Face; mesh: HalfEdgeMesh; path: string[] }[] {
        const out: { face: Face; mesh: HalfEdgeMesh; path: string[] }[] = [];
        for (const { id, mesh } of this.placedMeshes) for (const face of mesh.faces.values()) out.push({ face, mesh, path: [id] });
        for (const face of this.root.faces.values()) out.push({ face, mesh: this.root, path: [] });
        return out;
    }

    /** Every edge (one half of each) a skin can take, with its mesh and path, in mesh order. */
    edges(): { id: string; mesh: HalfEdgeMesh; path: string[] }[] {
        const out: { id: string; mesh: HalfEdgeMesh; path: string[] }[] = [];
        const add = (mesh: HalfEdgeMesh, path: string[]) => {
            const seen = new Set<string>();
            for (const h of mesh.halfEdges.values()) {
                if (seen.has(h.id)) continue;
                seen.add(h.id);
                if (h.twin) seen.add(h.twin.id);
                out.push({ id: h.id, mesh, path });
            }
        };
        for (const { id, mesh } of this.placedMeshes) add(mesh, [id]);
        add(this.root, []);
        return out;
    }

    /** The whole document, as its meshes save it. */
    saved(): string {
        return JSON.stringify([...this.meshes()].map(([id, mesh]) => [id, mesh.toJSON()]));
    }
}

/** A grid point, offset from the grid by `JITTER[jitter]` along a fixed skew direction, then by `nudge`. */
function onGrid(at: P3, jitter: number, nudge?: P3): Vector3 {
    const j = JITTER[jitter] ?? 0;
    const [nx, ny, nz] = nudge ?? [0, 0, 0];
    return new Vector3(at[0] * GRID + j + nx, at[1] * GRID + 0.7 * j + ny, at[2] * GRID + 0.3 * j + nz);
}

/** Whether `face`'s outward normal (its outline's, for a curved face) points along `dir`, to within a thousandth of a radian. */
function facesAlong(mesh: HalfEdgeMesh, face: Face, dir: P3): boolean {
    const n = kernelQuery(mesh)?.face(face.id)?.normal;
    if (!n) return false;
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    return (n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2]) / len > 1 - 5e-7;
}

/** The turns a box's base can take about z: none, 30°, 45°, a hair. */
const TURNS = [0, Math.PI / 6, Math.PI / 4, 1e-7] as const;

/**
 * The step's verb, run on `doc`. `null` when the step has no operands in this document (skipped).
 * @internal
 */
export async function runStep(doc: FuzzDocument, step: VerbStep): Promise<{ result: VerbResult<unknown>; check?: () => string[]; frames?: FrameOutcome[] } | null> {
    switch (step.op) {
        case 'box': {
            const o = onGrid(step.at, step.jitter, step.nudge);
            const t = TURNS[step.turn % TURNS.length] + (step.twist ?? 0);
            const ax = new Vector3(Math.cos(t), Math.sin(t), 0).multiplyScalar(step.size[0] * GRID);
            const ay = new Vector3(-Math.sin(t), Math.cos(t), 0).multiplyScalar(step.size[1] * GRID);
            const c = [o, o.clone().add(ax), o.clone().add(ax).add(ay), o.clone().add(ay)].map((v) => v.toArray() as P3);
            const path = step.root ? [] : doc.newContext('Box');
            doc.markVerb();
            const result = await draw.cuboid(doc.ctx(path), {
                base: { shape: 'rectangle', corners: [c[0], c[1], c[2], c[3]] },
                height: step.size[2] * GRID,
            });
            return { result };
        }
        case 'cylinder': {
            const c = onGrid(step.at, step.jitter, step.nudge);
            const axis = [p(0, 0, 1), p(1, 0, 0), p(0, 1, 0)][step.axis % 3];
            const across = [p(1, 0, 0), p(0, 1, 0), p(0, 0, 1)][step.axis % 3];
            const r = step.radius * GRID / 2 + (step.grow ?? 0);
            const rim = add(c.toArray() as P3, [across[0] * r, across[1] * r, across[2] * r]);
            const sweep = [2 * Math.PI, Math.PI, Math.PI / 2, 1.5 * Math.PI][step.wedge % 4];
            const path = step.root ? [] : doc.newContext('Cylinder');
            doc.markVerb();
            const result = await draw.cuboid(doc.ctx(path), {
                base: { shape: 'sector', center: c.toArray() as P3, rim, normal: axis, sweep },
                height: step.height * GRID,
            });
            return { result };
        }
        case 'revolve': {
            // A rectangle, or the circle in it, in the plane y = cy, `inner`
            // from the z axis through (cx, cy) (0: on it), turned about it.
            const path = step.root ? [] : doc.newContext('Revolve');
            const [cx, cy] = step.root && step.at ? [step.at[0] * GRID, step.at[1] * GRID] : [0, 0];
            const x0 = cx + step.inner * GRID;
            const x1 = x0 + step.width * GRID;
            const h = step.height * GRID;
            const ctx = doc.ctx(path);
            const drawn = step.circle
                ? await draw.circle(ctx, { center: p((x0 + x1) / 2, cy, h / 2), radius: Math.min(x1 - x0, h) / 2, normal: p(0, 1, 0) })
                : await draw.rectangle(ctx, { corners: [p(x0, cy, 0), p(x1, cy, 0), p(x1, cy, h), p(x0, cy, h)] });
            const faceId = drawn.created.faces[0];
            if (!drawn.ok || !faceId) return { result: drawn };
            const mesh = doc.lastMesh;
            doc.markVerb();
            const result = await revolve(ctx, {
                profile: { kind: 'face', faceId },
                axis: { from: p(cx, cy, 0), to: p(cx, cy, 1) },
                degrees: step.degrees,
            });
            if (result.ok && mesh) doc.revolved.add(mesh);
            return { result };
        }
        case 'sweep': {
            // A square or a circle in z = 0 about the origin, and a path wire above it.
            const path = doc.newContext('Sweep');
            const ctx = doc.ctx(path);
            const s = (step.size * GRID) / 2;
            const drawn = step.circle
                ? await draw.circle(ctx, { center: p(0, 0, 0), radius: s, normal: p(0, 0, 1) })
                : await draw.rectangle(ctx, { corners: [p(-s, -s, 0), p(s, -s, 0), p(s, s, 0), p(-s, s, 0)] });
            const faceId = drawn.created.faces[0];
            if (!drawn.ok || !faceId) return { result: drawn };
            const points: P3[] = [p(0, 0, 2 * GRID)];
            for (const d of step.path) points.push(add(points[points.length - 1], [d[0] * GRID, d[1] * GRID, d[2] * GRID]));
            const wire = await draw.line(ctx, { points });
            if (!wire.ok) return { result: wire };
            doc.markVerb();
            const result = await sweep(ctx, { profileFaceId: faceId, pathEdgeIds: wire.created.halfEdges });
            return { result };
        }
        case 'loft': {
            const path = doc.newContext('Loft');
            const ctx = doc.ctx(path);
            const [w, d, h] = step.size.map((v) => v * GRID);
            // A circle lofts to a circle: a straight outline to a curved one is refused (`curved-unpaired`).
            const bottom = step.circle
                ? await draw.circle(ctx, { center: p(w / 2, w / 2, 0), radius: w / 2, normal: p(0, 0, 1) })
                : await draw.rectangle(ctx, { corners: [p(0, 0, 0), p(w, 0, 0), p(w, d, 0), p(0, d, 0)] });
            const source = bottom.created.faces[0];
            if (!bottom.ok || !source) return { result: bottom };
            const t = TURNS[step.turn % TURNS.length];
            const o = p(step.top[0] * GRID, step.top[1] * GRID, h);
            const width = Math.max(GRID, step.top[2] * GRID);
            const top = step.circle
                ? await draw.circle(ctx, { center: add(o, [width / 2, width / 2, 0]), radius: width / 2, normal: p(0, 0, 1) })
                : await draw.rectangle(ctx, {
                    origin: o,
                    xAxis: p(Math.cos(t), Math.sin(t), 0),
                    normal: p(0, 0, 1),
                    width,
                    depth: Math.max(GRID, (step.top[2] + 1) * GRID),
                });
            const target = top.created.faces[0];
            if (!top.ok || !target) return { result: top };
            doc.markVerb();
            const result = await loft(ctx, { sourceFaceId: source, targetFaceIds: [target] });
            return { result };
        }
        case 'combine': {
            // The edited solid is a mesh of its own, whole; the other, any other solid.
            const solids = doc.solids();
            const placed = solids.filter((s) => s.path.length > 0);
            if (placed.length === 0 || solids.length < 2) return null;
            const a = placed[step.a % placed.length];
            const others = solids.filter((s) => s.mesh !== a.mesh);
            if (others.length === 0) return null;
            const b = others[step.b % others.length];
            const other = b.faces.length === b.mesh.faces.size ? b.mesh : solidPartOf(b.mesh, [new Set(b.faces.map((f) => f.id))]);
            doc.operandsCross = doc.crossing.has(a.mesh) || doc.crossing.has(b.mesh);
            if (doc.operandsCross) doc.crossing.add(a.mesh);
            const va = solidVolume(a);
            const vb = solidVolume(b);
            const verb = { unite: combineUnite, subtract: combineSubtract, intersect: combineIntersect }[step.kind];
            const frames = doc.frames && !doc.operandsCross ? await frameChecks(a.mesh, other, step.kind, doc.frameSeed++) : undefined;
            doc.markVerb();
            const result = await verb(doc.ctx(a.path), { other });
            return { result, check: () => booleanBounds(doc, a.mesh, step.kind, va, vb), frames };
        }
        case 'move': {
            // A mesh of its own, whole (or the root), turned about z and moved on the grid; a scale is refused.
            const meshes = doc.placed();
            if (meshes.length === 0) return null;
            const { mesh, path } = meshes[step.solid % meshes.length];
            const before = closedVolume(mesh);
            const matrix = new Matrix4().makeRotationZ(TURNS[step.turn % TURNS.length])
                .setPosition(step.by[0] * GRID, step.by[1] * GRID, step.by[2] * GRID);
            if (step.scale) matrix.multiply(new Matrix4().makeScale(2, 2, 2));
            doc.markVerb();
            const result = await combineMove(doc.ctx(path), { matrix });
            const check = () => {
                if (step.scale) return ['Move committed a scale'];
                if (doc.crossing.has(mesh)) return [];
                const after = closedVolume(mesh);
                return Math.abs(after - before) > VOLUME_REL * Math.max(1, Math.abs(before)) ? [`a rigid move changed the volume: ${before} -> ${after}`] : [];
            };
            return { result, check };
        }
        case 'push':
        case 'offset': {
            const all = step.near ? revolveNeighborhood(doc) : doc.faces();
            const faces = step.facing ? all.filter((f) => facesAlong(f.mesh, f.face, step.facing!)) : all;
            if (faces.length === 0) return null;
            const { face, mesh, path } = faces[step.face % faces.length];
            // Whole grid steps, or a fraction of one: 0.25, 0.5 or 1e-6 of a step.
            const frac = [1, 0.5, 0.25, 1e-6][step.reach % 4];
            const distance = step.steps * GRID * frac + (step.extra ?? 0);
            if (distance === 0) return null;
            const before = closedVolume(mesh);
            // A pull that reaches a solid beside it in the mesh joins them;
            // when the two overlapped already, their union bounds
            // less than the sum `before` counts. Then the pull keeps the
            // largest solid it began from.
            const shellsBefore = distance > 0 ? closedShellVolumes(mesh) : [];
            // A face that bounds no solid (a profile left after its revolve
            // is undone or refused) is laid out as a slab either way: a push
            // gains at most the slab, |distance| times the face's area.
            const slab = findSolidShells(mesh).solids.some((s) => s.has(face.id)) ? 0 : Math.abs(distance) * computeFaceSurfaceArea(mesh, face);
            doc.operandsCross = doc.crossing.has(mesh);
            doc.markVerb();
            const mode = step.op === 'push' ? 'push' : step.mode;
            const result = mode === 'push'
                ? await offset(doc.ctx(path), { mode: 'push', faceIds: [face.id], distance })
                : await offset(doc.ctx(path), { mode, faceIds: [face.id], edgeIds: [], vertexIds: [], distance });
            const check = () => {
                // A wall opens the solid and an inset only divides the face: their volume is not bounded here.
                if (doc.crossing.has(mesh) || (mode !== 'push' && mode !== 'move')) return [];
                const after = closedVolume(mesh);
                const tol = VOLUME_REL * Math.max(1, Math.abs(before));
                const joined = distance > 0 && closedShellVolumes(mesh).length < shellsBefore.length;
                const floor = joined ? Math.max(...shellsBefore) : before;
                if (distance > 0 && after < floor - tol) return [`pull lost volume: ${floor} -> ${after}${joined ? ' (joined a solid beside it)' : ''}`];
                if (distance < 0 && after > before + slab + VOLUME_REL * Math.max(1, before + slab)) {
                    return [slab ? `push of a free face gained more than its slab: ${before} + ${slab} -> ${after}` : `push gained volume: ${before} -> ${after}`];
                }
                return [];
            };
            return { result, check };
        }
        case 'skin': {
            const edges = doc.edges();
            if (edges.length < 2) return null;
            const a = edges[step.a % edges.length];
            const same = edges.filter((e) => e.mesh === a.mesh && e.id !== a.id);
            if (same.length === 0) return null;
            const b = same[step.b % same.length];
            doc.operandsCross = doc.crossing.has(a.mesh);
            doc.markVerb();
            const result = await skin(doc.ctx(a.path), { railAId: a.id, railBId: b.id });
            return { result };
        }
        case 'imprint': {
            // Two faces of one mesh: the curve where they meet divides them, and nothing bounds a different volume.
            const faces = doc.faces();
            if (faces.length < 2) return null;
            const a = faces[step.a % faces.length];
            const same = faces.filter((f) => f.mesh === a.mesh && f.face !== a.face);
            if (same.length === 0) return null;
            const b = same[step.b % same.length];
            const before = closedVolume(a.mesh);
            doc.operandsCross = doc.crossing.has(a.mesh);
            doc.markVerb();
            const result = await imprint(doc.ctx(a.path), { faceA: a.face.id, faceB: b.face.id });
            const check = () => {
                if (doc.crossing.has(a.mesh)) return [];
                const after = closedVolume(a.mesh);
                return Math.abs(after - before) > VOLUME_REL * Math.max(1, Math.abs(before)) ? [`imprint changed the volume: ${before} -> ${after}`] : [];
            };
            return { result, check };
        }
        case 'fold': {
            // A sheet w × d in z = 0, a crease across it at x = crease, folded there.
            const path = doc.newContext('Fold');
            const ctx = doc.ctx(path);
            const [w, d] = [step.size[0] * GRID, step.size[1] * GRID];
            const sheet = await draw.rectangle(ctx, { corners: [p(0, 0, 0), p(w, 0, 0), p(w, d, 0), p(0, d, 0)] });
            if (!sheet.ok) return { result: sheet };
            const x = ((step.crease % Math.max(1, step.size[0] - 1)) + 1) * GRID;
            if (x >= w) return null;
            const line = await draw.line(ctx, { points: [p(x, 0, 0), p(x, d, 0)] });
            if (!line.ok) return { result: line };
            const mesh = doc.lastMesh!;
            // The crease: the drawn edge with the sheet on both sides (the line also divides the outline where it ends).
            const crease = line.created.halfEdges.map((id) => mesh.halfEdges.get(id)).find((h) => h?.face && h.twin?.face
                && Math.abs(h.vertex.position.x - x) < 1e-9 && Math.abs(h.twin.vertex.position.x - x) < 1e-9)?.id;
            if (!crease) return { result: { ...line, ok: false, error: { code: 'no-crease', message: 'the line did not divide the sheet' } } };
            const faceIds = [...mesh.faces.keys()];
            const area = w * d;
            doc.markVerb();
            const result = await fold(ctx, { faceIds, angles: [{ edgeId: crease, degrees: step.degrees }] });
            const check = () => {
                const pattern = unfoldFaces(mesh, [...mesh.faces.keys()]);
                const unfolded = pattern.islands.flatMap((i) => i.pieces).reduce((sum, piece) => sum + pieceArea(piece.loops), 0);
                if (pattern.refused.length) return [`the folded sheet does not unfold: ${pattern.refused.map((r) => r.code).join(', ')}`];
                return Math.abs(unfolded - area) > 1e-9 * Math.max(1, area) ? [`fold changed the sheet's area: ${area} -> ${unfolded}`] : [];
            };
            return { result, check };
        }
        case 'net': {
            // A box in a mesh of its own, unfolded into a net laid flat beside
            // it, folded back up and closed: a second box of the same volume.
            const path = doc.newContext('Net');
            const ctx = doc.ctx(path);
            const t = TURNS[step.turn % TURNS.length];
            const [w, d, h] = [step.size[0] * GRID, step.size[1] * GRID, step.size[2] * GRID];
            const ax = new Vector3(Math.cos(t), Math.sin(t), 0).multiplyScalar(w);
            const ay = new Vector3(-Math.sin(t), Math.cos(t), 0).multiplyScalar(d);
            const o = new Vector3();
            const c = [o, o.clone().add(ax), o.clone().add(ax).add(ay), o.clone().add(ay)].map((v) => v.toArray() as P3);
            const box = await draw.cuboid(ctx, { base: { shape: 'rectangle', corners: [c[0], c[1], c[2], c[3]] }, height: h });
            if (!box.ok) return { result: box };
            const mesh = doc.lastMesh!;
            const suspect = (r: VerbResult<unknown>, what: string): VerbResult<unknown> =>
                ({ ...r, error: { code: NET_REFUSED, message: `${what}: ${r.error?.code}: ${r.error?.message}` } });
            const laid = await layOutNet(ctx, { faceIds: [...mesh.faces.keys()] });
            if (!laid.ok || !laid.value) return { result: suspect(laid, 'Lay Out Net refused a box') };
            const volume = w * d * h;
            doc.markVerb();
            const folded = await foldUpNet(ctx, { faceIds: laid.value.faceIds });
            if (!folded.ok) return { result: suspect(folded, "Fold Up Net refused a box's net") };
            const check = () => {
                const after = closedVolume(mesh);
                return Math.abs(after - 2 * volume) > VOLUME_REL * volume ? [`the folded net does not close a second box: ${2 * volume} -> ${after}`] : [];
            };
            return { result: folded, check };
        }
        case 'undo': {
            if (!doc.cm.canUndo()) return null;
            doc.cm.undo();
            return { result: { ok: true, notices: [], created: { vertices: [], halfEdges: [], faces: [] }, removed: { vertices: [], halfEdges: [], faces: [] } } };
        }
    }
}

/**
 * The faces a `near` push picks from: in a mesh a revolve committed into,
 * each curved face and each face that shares an edge with one (the caps,
 * the end faces of a part turn, the walls and ends beside it), in the
 * document's face order.
 */
function revolveNeighborhood(doc: FuzzDocument): { face: Face; mesh: HalfEdgeMesh; path: string[] }[] {
    return doc.faces().filter(({ face, mesh }) => doc.revolved.has(mesh) && (isCurvedFaceDescription(face)
        || mesh.getFaceHalfEdges(face).some((h) => !!h.twin?.face && isCurvedFaceDescription(h.twin.face))));
}

/** The area a piece's loops enclose: its outline less its holes. */
function pieceArea(loops: readonly (readonly Point2[])[]): number {
    const shoelace = (loop: readonly Point2[]) => {
        let a = 0;
        for (let i = 0; i < loop.length; i++) {
            const [x0, y0] = loop[i], [x1, y1] = loop[(i + 1) % loop.length];
            a += x0 * y1 - x1 * y0;
        }
        return Math.abs(a) / 2;
    };
    return loops.reduce((sum, loop, i) => sum + (i === 0 ? shoelace(loop) : -shoelace(loop)), 0);
}


/**
 * A Boolean's outcome on copies of its operands: `ok` with the result's
 * kernel volume and engine, or the refusal's code.
 * @internal
 */
export interface FrameOutcome {
    /** `motion` (both operands moved by one rigid motion) or `order` (operands swapped). */
    relation: 'motion' | 'order';
    code: string;
    volume?: number;
    loose?: boolean;
    /**
     * The volume a surface moved by the linear tolerance (1e-6 of the pair's box
     * diagonal) sweeps over both operands' area: a difference inside it is the
     * measure's, not the geometry's.
     */
    band: number;
}

/** A seeded generator (mulberry32), so a sequence's motions replay. */
function frameRandom(seed: number): () => number {
    let t0 = seed >>> 0;
    return () => {
        t0 = (t0 + 0x6d2b79f5) >>> 0;
        let t = t0;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const FRAME_VERBS = { unite: combineUnite, subtract: combineSubtract, intersect: combineIntersect } as const;

async function booleanOnCopies(edited: HalfEdgeMesh, other: HalfEdgeMesh, kind: keyof typeof FRAME_VERBS, matrix: Matrix4 | null, relation: FrameOutcome['relation'], band: number): Promise<FrameOutcome> {
    const [x, y] = [edited.clone(), other.clone()];
    if (matrix) {
        for (const m of [x, y]) {
            const moved = await combineMove(meshVerbContext(m), { matrix });
            if (!moved.ok) return { relation, code: `move:${moved.error?.code ?? 'unknown'}`, band };
        }
    }
    const r = await FRAME_VERBS[kind](meshVerbContext(x), { other: y });
    if (!r.ok) return { relation, code: r.error?.code ?? 'unknown', band };
    const v = r.value as { engine?: string; faceted?: number } | undefined;
    return { relation, code: 'ok', volume: x.faces.size ? computeSignedVolume(x) : 0, loose: v?.engine === 'bsp' || (v?.faceted ?? 0) > 0, band };
}

/**
 * The Boolean `kind` of `edited` and `other` on copies: both turned by one
 * random rotation about their common center and shifted by a few box
 * diagonals; and, for unite and intersect, with the operands swapped.
 */
async function frameChecks(edited: HalfEdgeMesh, other: HalfEdgeMesh, kind: keyof typeof FRAME_VERBS, seed: number): Promise<FrameOutcome[]> {
    const r = frameRandom(seed);
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const m of [edited, other]) for (const v of m.vertices.values()) { lo.min(v.position); hi.max(v.position); }
    const c = lo.clone().add(hi).multiplyScalar(0.5);
    const shift = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar(3 * hi.distanceTo(lo));
    const q = new Quaternion(r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5).normalize();
    const matrix = new Matrix4().makeTranslation(c.x + shift.x, c.y + shift.y, c.z + shift.z)
        .multiply(new Matrix4().makeRotationFromQuaternion(q))
        .multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
    let area = 0;
    for (const m of [edited, other]) for (const f of m.faces.values()) area += computeFaceSurfaceArea(m, f);
    const band = 1e-6 * hi.distanceTo(lo) * area;
    const out = [await booleanOnCopies(edited, other, kind, matrix, 'motion', band)];
    if (kind !== 'subtract') out.push(await booleanOnCopies(other, edited, kind, null, 'order', band));
    return out;
}

/**
 * Where a Boolean's outcome (`code`, and `volume` when it committed) and
 * its outcomes on moved or swapped copies disagree: a different refusal,
 * a refusal on one side only, or volumes further apart than 1e-6 of the
 * operands' (1e-3 where either result came from the fallback engine or
 * faceted a curved face) and further than the tolerance band.
 */
function frameBreaks(code: string, volume: number | null, loose: boolean, frames: readonly FrameOutcome[], size: number): string[] {
    const out: string[] = [];
    for (const f of frames) {
        if (f.code.startsWith('move:')) continue;
        if (f.code !== code) { out.push(`${f.relation}: ${code} here, ${f.code} ${f.relation === 'motion' ? 'moved' : 'swapped'}`); continue; }
        if (volume === null || f.volume === undefined) continue;
        const tol = Math.max((loose || f.loose ? 1e-3 : 1e-6) * size, f.band);
        if (Math.abs(volume - f.volume) > tol) out.push(`${f.relation}: volume ${volume} here, ${f.volume} ${f.relation === 'motion' ? 'moved' : 'swapped'}${loose !== !!f.loose ? ' (one result from the fallback engine)' : ''}`);
    }
    return out;
}

/** The bounds a Boolean's result volume keeps, given its operands'. */
function booleanBounds(doc: FuzzDocument, mesh: HalfEdgeMesh, kind: 'unite' | 'subtract' | 'intersect', va: number, vb: number): string[] {
    if (doc.crossing.has(mesh)) return [];
    const v = closedVolume(mesh);
    const tol = VOLUME_REL * Math.max(va, vb);
    const bad =
        kind === 'unite' ? v < Math.max(va, vb) - tol || v > va + vb + tol
            : kind === 'subtract' ? v > va + tol || v < va - vb - tol
                : v > Math.min(va, vb) + tol || v < -tol;
    return bad ? [`${kind} volume out of bounds: ${va} ${kind} ${vb} = ${v}`] : [];
}

function solidVolume(s: Solid): number {
    if (s.faces.length === s.mesh.faces.size) return closedVolume(s.mesh);
    return soupVolume(solidPartOf(s.mesh, [new Set(s.faces.map((f) => f.id))]));
}

/** A class pinned in `knownVerbBugs.ts`. */
const pinned = (signature: string) => KNOWN_VERB_BUGS.some((b) => signature.startsWith(b.signature));

/** Validator problems per mesh. */
function problemsByMesh(doc: FuzzDocument): Map<HalfEdgeMesh, Set<string>> {
    const out = new Map<HalfEdgeMesh, Set<string>>();
    for (const mesh of doc.meshes().values()) out.set(mesh, problemsOf(mesh));
    return out;
}

/**
 * Run a verb sequence on a fresh document, checking each step; stop at the
 * first failure. `undoRedo` checks every committed verb's undo and redo,
 * and every undo step's redo and undo again, byte for byte.
 * @internal
 */
export async function runVerbSequence(
    steps: readonly VerbStep[],
    opts: {
        undoRedo?: boolean;
        afterStep?: (meshes: ReadonlyMap<string, HalfEdgeMesh>, index: number, step: VerbStep) => void;
        /**
         * A `paper` failure class already pinned: counted (`<op>/paper-known`)
         * and the sequence goes on, so a pinned loss hides nothing after it.
         * By default, a class pinned in `knownVerbBugs.ts`.
         */
        knownPaper?: (signature: string) => boolean;
        /** Check each Boolean against moved and swapped copies of its operands (`FuzzDocument.frames`). */
        frames?: boolean;
    } = {},
): Promise<VerbRun> {
    const doc = new FuzzDocument();
    doc.frames = opts.frames ?? false;
    const outcomes = new Map<string, number>();
    const count = (key: string) => outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
    // The paper standing of the document as last read, so a step that
    // starts from it need not read it again.
    let paper: { saved: string; faces: PaperMap } | null = null;
    const paperOf = (saved: string): PaperMap => {
        if (paper?.saved !== saved) paper = { saved, faces: paperByFace(doc.meshes()) };
        return paper.faces;
    };
    const fail = (index: number, step: VerbStep, kind: VerbFailureKind, messages: string[]): VerbRun => ({
        failure: { index, step, kind, signature: `${step.op}/${kind}:${norm(messages[0] ?? '')}`, messages },
        outcomes,
    });
    for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        // An application returns to its event loop between gestures.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const before = problemsByMesh(doc);
        doc.lastMesh = null;
        doc.operandsCross = false;
        doc.verbBase = null;
        const savedBefore = doc.saved();
        const paperBefore = paperOf(savedBefore);
        let ran: Awaited<ReturnType<typeof runStep>>;
        try {
            ran = await runStep(doc, step);
        } catch (e) {
            return fail(i, step, 'threw', [e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e)]);
        }
        if (!ran) { count(`${step.op}/skipped`); continue; }
        const { result, check } = ran;
        // What the verb started from: the document after the profiles a step drew first, or before the step.
        const base = doc.verbBase ?? savedBefore;
        if (!result.ok) {
            const code = result.error?.code ?? 'unknown';
            if (code === 'load-failed') throw new Error(`verb fuzzer: ${step.op} could not load: ${result.error?.message}`);
            if (code === 'threw') return fail(i, step, 'threw', [result.error?.message ?? '']);
            if (code === 'postcondition-refused') {
                return fail(i, step, 'postcondition-refused', [...(result.error?.violations ?? []), result.error?.message ?? '']);
            }
            if (SUSPECT_CODES.has(code) && !doc.operandsCross) return fail(i, step, 'suspect-refusal', [`${code}: ${result.error?.message ?? ''}`]);
            if (ran.frames) {
                const breaks = frameBreaks(code, null, false, ran.frames, 1);
                if (breaks.length) return fail(i, step, 'frame', breaks);
            }
            count(`${step.op}/${code}`);
            // A refusal leaves the document as the verb found it. A profile a
            // step drew before its verb is its own undo step, and stays; a
            // profile that was itself refused left nothing to compare.
            if (doc.verbBase !== null && doc.saved() !== base) {
                return fail(i, step, 'refusal-changed-model', [`${step.op} refused (${code}) and changed the document`]);
            }
            continue;
        }
        count(`${step.op}/ok`);
        for (const n of result.notices) if (n.level === 'warning') count(`${step.op}/warning:${n.code}`);
        if (doc.lastMesh && result.notices.some((n) => n.code.startsWith('selfCrossing'))) doc.crossing.add(doc.lastMesh);
        const problems: string[] = [];
        for (const [mesh, now] of problemsByMesh(doc)) {
            const was = before.get(mesh) ?? new Set<string>();
            for (const e of now) if (!was.has(e)) problems.push(e);
        }
        if (problems.length) return fail(i, step, 'invalid', problems);
        const wrong = check?.() ?? [];
        if (wrong.length) return fail(i, step, 'volume', wrong);
        // runStep sets doc.lastMesh; read it through a local so the null set above doesn't narrow it.
        const made = doc.lastMesh as HalfEdgeMesh | null;
        if (ran.frames && made) {
            const value = result.value as { engine?: string; faceted?: number } | undefined;
            const loose = value?.engine === 'bsp' || (value?.faceted ?? 0) > 0;
            const size = Math.max(1, ...ran.frames.map((f) => Math.abs(f.volume ?? 0)), Math.abs(computeSignedVolume(made)));
            const breaks = frameBreaks('ok', made.faces.size ? computeSignedVolume(made) : 0, loose, ran.frames, size);
            if (breaks.length) return fail(i, step, 'frame', breaks);
        }
        if (doc.lastMesh && !doc.crossing.has(doc.lastMesh)) {
            const measure = measureDisagrees(doc.lastMesh);
            if (measure) return fail(i, step, 'measure', [measure]);
        }
        // An undo gives back a document already read; a step that warned
        // of its loss has said so.
        if (step.op !== 'undo' && !result.notices.some((n) => n.level === 'warning' && LOSS_CODES.has(n.code))) {
            const losses = paperLosses(paperBefore, paperOf(doc.saved()));
            if (losses.length) {
                const lost = fail(i, step, 'paper', losses);
                if (!(opts.knownPaper ?? pinned)(lost.failure!.signature)) return lost;
                count(`${step.op}/paper-known`);
            }
        }
        if (!opts.undoRedo) { opts.afterStep?.(doc.meshes(), i, step); continue; }
        // A verb: undo gives back what it started from, redo what it made.
        // An undo step: redo gives back the document before it, undo again what it left.
        const savedAfter = doc.saved();
        const [first, second] = step.op === 'undo' ? (['redo', 'undo'] as const) : (['undo', 'redo'] as const);
        const restored = step.op === 'undo' ? savedBefore : base;
        try {
            doc.cm[first]();
        } catch (e) {
            return fail(i, step, first, [`${first} threw: ${e instanceof Error ? e.message : String(e)}`]);
        }
        if (doc.saved() !== restored) return fail(i, step, first, [`${first} did not restore the document`]);
        try {
            doc.cm[second]();
        } catch (e) {
            return fail(i, step, second, [`${second} threw: ${e instanceof Error ? e.message : String(e)}`]);
        }
        if (doc.saved() !== savedAfter) return fail(i, step, second, [`${second} did not restore the result`]);
        opts.afterStep?.(doc.meshes(), i, step);
    }
    return { failure: null, outcomes };
}

/**
 * Drop steps one at a time while the sequence still fails with the same
 * signature: the shortest sequence that shows the failure.
 * @internal
 */
export async function minimizeVerbSequence(
    steps: readonly VerbStep[],
    signature: string,
    opts: { undoRedo?: boolean; knownPaper?: (signature: string) => boolean } = {},
): Promise<VerbStep[]> {
    let cur = [...steps];
    const failure = (await runVerbSequence(cur, opts)).failure;
    if (failure) cur = cur.slice(0, failure.index + 1);
    let changed = true;
    while (changed) {
        changed = false;
        for (let i = cur.length - 1; i >= 0; i--) {
            const next = [...cur.slice(0, i), ...cur.slice(i + 1)];
            const f = (await runVerbSequence(next, opts)).failure;
            if (f && f.signature === signature) {
                cur = next.slice(0, f.index + 1);
                changed = true;
            }
        }
    }
    return cur;
}
