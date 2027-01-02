/**
 * The verb fuzzer: random sequences of the kernel's modeling verbs (the
 * Booleans `unite` / `subtract` / `intersect` and rigid `move`, `offset`
 * push and pull and its `move` / `wall` / `inset` modes, `skin`, `imprint`,
 * `fold`, `revolve`, `sweep` along a path, `loft` with straight and
 * circular profiles, the net round trip, and the volumes that make their
 * operands), through the public API (`packages/kernel/src/kernel/`), on a document of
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
import { Matrix4, Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { takeBspEngineTally, type BspEngineTally } from '../../../../../packages/kernel/src/core/bsp/MeshBoolean';
import {
    draw,
    fold,
    foldUpNet,
    imprint,
    intersect as combineIntersect,
    layOutNet,
    loft,
    MeshHistory,
    mirror,
    move as combineMove,
    offset,
    revolve,
    skin,
    subtract as combineSubtract,
    sweep,
    unite as combineUnite,
    type MeshVerbContext,
    type VerbResult,
} from '../../../../../packages/kernel/src/kernel';
import { unfoldFaces, type Point2 } from '../../../../../packages/kernel/src/core/analysis/Unfolding';
import { HalfEdgeMesh, type Face } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { findSolidShells, solidPartOf } from '../../../../../packages/kernel/src/core/half-edge/DisjointShells';
import { computeFaceSurfaceArea } from '../../../../../packages/kernel/src/core/half-edge/FaceArea';
import { computeSignedVolume } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { meshBoundingBox } from '../../../../../packages/kernel/src/core/half-edge/MeshBoundingBox';
import { clearSoupMemo, soupVolume } from './soupVolume';
import { closedShell, closedShellVolumes, closedVolume, measureDisagrees, shells } from './measures';

export { chordGap } from './measures';
import { isCurvedFaceDescription } from '../../../../../packages/kernel/src/core/scene/IntersectionOverlay';
import { kernelQuery } from '../../../../../packages/kernel/src/core/half-edge/KernelQuery';
import { normalizeMessage as norm } from './signature';
import { crossingsIn, loadCrossings, problemsOf } from './validatorProblems';
import { KNOWN_VERB_BUGS } from './knownVerbBugs';
import { frameBreaks, frameChecks, type FrameOutcome } from './frameChecks';
import { judgeAfter, judgeBefore, type JudgeBefore } from './secondJudge';
import { sweepCoreBreaks } from './sweepCore';
import { madeVolumeBreaks, mirrorBefore, mirrorBreaks, pushBefore, pushBreaks, revolveVolume } from './stepIntent';
import { LOSS_CODES, paperByFace, paperLosses, type PaperMap } from './paperLosses';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';
import { READ_ONLY_OPS, runMoreStep, statedLosses, type MoreStep } from './moreSteps';
import { say, sentences } from '../../../../../packages/kernel/src/core/messages/say';
import { placeDocument, type Placement } from './place';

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

/** A box's own net, laid out or folded back up, refused: always a defect. */
const NET_REFUSED = 'net.round-trip-refused';

/**
 * Refusals that are the kernel saying its own result went wrong (a Boolean's arithmetic failed, a push built a
 * result its own check rejected, `REJECTED_PUSH`). On solids drawn on a grid, each is a defect behind a typed refusal.
 */
const SUSPECT_CODES = new Set(['numerical-failure', NET_REFUSED]);
const REJECTED_PUSH = sentences(say('cannot-build#invalid-result')); // `cannot-build` with this sentence: the push's own check failed

/**
 * One step of a verb sequence.
 * @internal
 */
export type VerbStep =
    /**
     * `nudge` (grid units of a scale-1 document, so it scales with the document) moves the base off the grid point, and `twist`
     * (radians) turns it further about z: the tolerance-straddling cases
     * (`straddle.ts`) place a feature an exact multiple of a tolerance away.
     */
    | { op: 'box'; root: boolean; at: P3; size: P3; turn: number; jitter: number; nudge?: P3; twist?: number }
    /** `nudge` as a box's; `grow` (as `nudge`, scaled with the document) is added to the radius. */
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
    /**
     * Mirror a mesh in a plane: in place, through grid point `by` with normal
     * axis `axis` (3: the x–y diagonal); or, with `copy`, a copy in the plane
     * `gap` grid steps past the mesh's far side on that axis, so the copy
     * touches it (`gap` 0) or stands apart.
     */
    | { op: 'mirror'; solid: number; axis: number; by: P3; copy: boolean; gap: number }
    /** `near` picks `face` among the faces next to a revolve's (`revolveNeighborhood`), not the document's. */
    /**
     * `facing` picks `face` among the flat faces whose normal points that
     * way, and `extra` (as a box's `nudge`, scaled with the document) is added to the distance.
     */
    | { op: 'push'; face: number; steps: number; reach: number; near?: boolean; facing?: P3; extra?: number }
    | { op: 'offset'; mode: 'move' | 'wall' | 'inset'; face: number; steps: number; reach: number; near?: boolean; facing?: P3; extra?: number }
    | { op: 'skin'; a: number; b: number }
    | { op: 'imprint'; a: number; b: number }
    | { op: 'fold'; size: P3; crease: number; degrees: number }
    | { op: 'net'; size: P3; turn: number }
    | { op: 'undo' }
    /** The verbs `moreSteps.ts` runs. */
    | MoreStep;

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
    | 'frame'
    | 'judge';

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
 * Each step's answer (face count, volume) and each Boolean's engine in the last run, while `on` (the fault-seeding probe).
 * @internal
 */
export const stepTrace = { on: false, answers: [] as string[], engines: [] as string[] };

/**
 * What a sequence did.
 * @internal
 */
export interface VerbRun {
    failure: VerbFailure | null;
    /** Verb outcomes by `<op>/<code>` (`<op>/ok` for a commit). */
    outcomes: Map<string, number>;
    /** The BSP engine's answers to the sequence's verbs (a frame check's copies left out). */
    bsp: BspEngineTally;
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
    /** The one history; a reload (`moreSteps.ts`) starts a new one, as opening a saved file does. */
    cm = new MeshHistory();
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
    /** Judge each Boolean a second way: point membership and inclusion–exclusion (`secondJudge.ts`). */
    judge = false;

    /**
     * Where the document is drawn: each step's grid is `scale` times
     * {@link GRID}, and each point it draws lies `origin` away from where it
     * would at the origin. Millimeters (1000) and parts a thousandth the size
     * (0.001) at the origin, or a site at survey coordinates.
     */
    scale = 1;
    origin: P3 = [0, 0, 0];
    /** A grid step, in model units. */
    get grid(): number { return GRID * this.scale; }
    /** The point at `(x, y, z)` from the document's origin. */
    at(x: number, y: number, z: number): P3 { return [this.origin[0] + x, this.origin[1] + y, this.origin[2] + z]; }
    /** The BSP engine's answers to this document's verbs, frame copies left out (`VerbRun.bsp`). */
    bsp: BspEngineTally = { alone: 0, fallback: {}, refused: {} };
    /** Add the BSP engine's calls since the last take to `bsp`. */
    takeBsp(): void {
        const t = takeBspEngineTally();
        this.bsp.alone += t.alone;
        for (const into of ['fallback', 'refused'] as const) {
            for (const [code, n] of Object.entries(t[into])) this.bsp[into][code] = (this.bsp[into][code] ?? 0) + n;
        }
    }

    /** Run once just before the next step's verb, after its operands are read (the history stress arms a fault here). */
    beforeVerb: (() => void) | null = null;

    /** The paper standing of the document just before the step's verb, when `readPaper` is set. */
    paperAtVerb: PaperMap | null = null;
    readPaper: (() => PaperMap) | null = null;

    /** Called just before a step's verb: what a refusal must leave and its undo give back. */
    markVerb(): void {
        this.verbBase = this.saved();
        this.paperAtVerb = this.readPaper?.() ?? null;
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

/** A grid point of `doc`, offset from the grid by `JITTER[jitter]` along a fixed skew direction, then by `nudge` (both at the document's scale). */
function onGrid(doc: FuzzDocument, at: P3, jitter: number, nudge?: P3): Vector3 {
    const j = (JITTER[jitter] ?? 0) * doc.scale;
    const [nx, ny, nz] = (nudge ?? [0, 0, 0]).map((v) => v * doc.scale);
    const G = doc.grid;
    return new Vector3(...doc.at(at[0] * G + j + nx, at[1] * G + 0.7 * j + ny, at[2] * G + 0.3 * j + nz));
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
export async function runStep(doc: FuzzDocument, step: VerbStep): Promise<{ result: VerbResult<unknown>; check?: () => string[]; frames?: FrameOutcome[]; judged?: JudgeBefore; intent?: () => string[] } | null> {
    // A grid step, and a point from the document's origin (`FuzzDocument.scale`, `origin`); directions stay `p`.
    const G = doc.grid;
    const P = (x: number, y: number, z: number): P3 => doc.at(x, y, z);
    switch (step.op) {
        case 'box': {
            const o = onGrid(doc, step.at, step.jitter, step.nudge);
            const t = TURNS[step.turn % TURNS.length] + (step.twist ?? 0);
            const ax = new Vector3(Math.cos(t), Math.sin(t), 0).multiplyScalar(step.size[0] * G);
            const ay = new Vector3(-Math.sin(t), Math.cos(t), 0).multiplyScalar(step.size[1] * G);
            const c = [o, o.clone().add(ax), o.clone().add(ax).add(ay), o.clone().add(ay)].map((v) => v.toArray() as P3);
            const path = step.root ? [] : doc.newContext('Box');
            doc.markVerb();
            const result = await draw.cuboid(doc.ctx(path), {
                base: { kind: 'rectangle', corners: [c[0], c[1], c[2], c[3]] },
                height: step.size[2] * G,
            });
            return { result, intent: () => (step.root ? [] : madeVolumeBreaks('box', doc.lastMesh, Math.abs(step.size[0] * step.size[1] * step.size[2]) * GRID ** 3)) };
        }
        case 'cylinder': {
            const c = onGrid(doc, step.at, step.jitter, step.nudge);
            const axis = [p(0, 0, 1), p(1, 0, 0), p(0, 1, 0)][step.axis % 3];
            const across = [p(1, 0, 0), p(0, 1, 0), p(0, 0, 1)][step.axis % 3];
            const r = step.radius * G / 2 + (step.grow ?? 0) * doc.scale;
            const rim = add(c.toArray() as P3, [across[0] * r, across[1] * r, across[2] * r]);
            const sweepDegrees = [360, 180, 90, 270][step.wedge % 4];
            const path = step.root ? [] : doc.newContext('Cylinder');
            doc.markVerb();
            const result = await draw.cuboid(doc.ctx(path), {
                base: { kind: 'sector', center: c.toArray() as P3, rim, normal: axis, sweepDegrees },
                height: step.height * G,
            });
            return { result, intent: () => (step.root ? [] : madeVolumeBreaks('cylinder', doc.lastMesh, (sweepDegrees / 360) * Math.PI * r * r * Math.abs(step.height * GRID))) };
        }
        case 'revolve': {
            // A rectangle, or the circle in it, in the plane y = cy, `inner`
            // from the z axis through (cx, cy) (0: on it), turned about it.
            const path = step.root ? [] : doc.newContext('Revolve');
            const [cx, cy] = step.root && step.at ? [step.at[0] * G, step.at[1] * G] : [0, 0];
            const x0 = cx + step.inner * G;
            const x1 = x0 + step.width * G;
            const h = step.height * G;
            const ctx = doc.ctx(path);
            const drawn = step.circle
                ? await draw.circle(ctx, { center: P((x0 + x1) / 2, cy, h / 2), radius: Math.min(x1 - x0, h) / 2, normal: p(0, 1, 0) })
                : await draw.rectangle(ctx, { corners: [P(x0, cy, 0), P(x1, cy, 0), P(x1, cy, h), P(x0, cy, h)] });
            const faceId = drawn.created.faces[0];
            if (!drawn.ok || !faceId) return { result: drawn };
            const mesh = doc.lastMesh;
            doc.markVerb();
            const result = await revolve(ctx, {
                profile: { kind: 'face', faceId },
                axis: { from: P(cx, cy, 0), to: P(cx, cy, G) },
                degrees: step.degrees,
            });
            if (result.ok && mesh) doc.revolved.add(mesh);
            return { result, intent: () => (step.root ? [] : madeVolumeBreaks('revolve', mesh, revolveVolume(x0, x1, h, step.degrees, !!step.circle))) };
        }
        case 'sweep': {
            // A square or a circle in z = 0 about the origin, and a path wire above it.
            const path = doc.newContext('Sweep');
            const ctx = doc.ctx(path);
            const s = (step.size * G) / 2;
            const drawn = step.circle
                ? await draw.circle(ctx, { center: P(0, 0, 0), radius: s, normal: p(0, 0, 1) })
                : await draw.rectangle(ctx, { corners: [P(-s, -s, 0), P(s, -s, 0), P(s, s, 0), P(-s, s, 0)] });
            const faceId = drawn.created.faces[0];
            if (!drawn.ok || !faceId) return { result: drawn };
            const points: P3[] = [P(0, 0, 2 * G)];
            for (const d of step.path) points.push(add(points[points.length - 1], [d[0] * G, d[1] * G, d[2] * G]));
            const wire = await draw.line(ctx, { points });
            if (!wire.ok) return { result: wire };
            const mesh = doc.lastMesh!;
            const profile = mesh.faces.get(faceId);
            const area = profile ? computeFaceSurfaceArea(mesh, profile) : 0;
            const lengths = points.slice(1).map((q, k) => Math.hypot(q[0] - points[k][0], q[1] - points[k][1], q[2] - points[k][2]));
            doc.markVerb();
            const result = await sweep(ctx, { profileFaceId: faceId, pathEdgeIds: wire.created.halfEdges }, { position: 'center' });
            const seed = doc.judge ? doc.frameSeed++ : 0;
            // A profile carried along a path with mitered corners bounds its area times the path's length
            // (Pappus's centroid theorem, the profile centered on the path); where a corner folds the
            // walls over each other it bounds less, but never less than half its first leg's prism.
            // A run shorter than the profile's width, or a corner turning back by more than a right angle,
            // is built in pieces, each carried past its corners and filled out to the miter, which can bound
            // more: only the lower bound holds there.
            const reach = step.circle ? s : s * Math.SQRT2;
            const legs = points.slice(1).map((q, k) => [q[0] - points[k][0], q[1] - points[k][1], q[2] - points[k][2]]);
            const turnsBack = legs.slice(1).some((d, k) => d[0] * legs[k][0] + d[1] * legs[k][1] + d[2] * legs[k][2] < 0);
            const shortRun = turnsBack || (lengths.length > 1 && lengths.some((l) => l < 2 * reach));
            const check = () => {
                if (doc.crossing.has(mesh) || area === 0) return [];
                const after = closedVolume(mesh);
                const most = area * lengths.reduce((a, b) => a + b, 0);
                if (!shortRun && after > most * (1 + VOLUME_REL)) return [`sweep bounds more than its profile times its path: ${after} > ${most}`];
                return after < 0.5 * area * lengths[0] ? [`sweep bounds less than half its first leg: ${after} < ${0.5 * area * lengths[0]}`] : [];
            };
            return { result, check, intent: () => (doc.crossing.has(mesh) ? [] : sweepCoreBreaks(mesh, points, s, !!step.circle, seed)) };
        }
        case 'loft': {
            const path = doc.newContext('Loft');
            const ctx = doc.ctx(path);
            const [w, d, h] = step.size.map((v) => v * G);
            // A circle lofts to a circle: a straight outline to a curved one is refused (`curved-unpaired`).
            const bottom = step.circle
                ? await draw.circle(ctx, { center: P(w / 2, w / 2, 0), radius: w / 2, normal: p(0, 0, 1) })
                : await draw.rectangle(ctx, { corners: [P(0, 0, 0), P(w, 0, 0), P(w, d, 0), P(0, d, 0)] });
            const source = bottom.created.faces[0];
            if (!bottom.ok || !source) return { result: bottom };
            const t = TURNS[step.turn % TURNS.length];
            const o = P(step.top[0] * G, step.top[1] * G, h);
            const width = Math.max(G, step.top[2] * G);
            const top = step.circle
                ? await draw.circle(ctx, { center: add(o, [width / 2, width / 2, 0]), radius: width / 2, normal: p(0, 0, 1) })
                : await draw.rectangle(ctx, {
                    origin: o,
                    xAxis: p(Math.cos(t), Math.sin(t), 0),
                    normal: p(0, 0, 1),
                    width,
                    depth: Math.max(G, (step.top[2] + 1) * G),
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
            doc.takeBsp();
            const frames = doc.frames && !doc.operandsCross ? await frameChecks(a.mesh, other, step.kind, doc.frameSeed++) : undefined;
            const judged = doc.judge && !doc.operandsCross ? await judgeBefore(a.mesh, other, step.kind, doc.frameSeed++) : undefined;
            takeBspEngineTally(); // The frame copies' and the judge's Booleans are checks, not the sequence's.
            doc.markVerb();
            const result = await verb(doc.ctx(a.path), { other });
            return { result, check: () => booleanBounds(doc, a.mesh, step.kind, va, vb), frames, judged };
        }
        case 'move': {
            // A mesh of its own, whole (or the root), turned about z and moved on the grid; a scale is refused.
            const meshes = doc.placed();
            if (meshes.length === 0) return null;
            const { mesh, path } = meshes[step.solid % meshes.length];
            const before = closedVolume(mesh);
            const matrix = new Matrix4().makeRotationZ(TURNS[step.turn % TURNS.length])
                .setPosition(step.by[0] * G, step.by[1] * G, step.by[2] * G);
            if (step.scale) matrix.multiply(new Matrix4().makeScale(2, 2, 2));
            doc.markVerb();
            const result = await combineMove(doc.ctx(path), { matrix });
            const check = () => {
                if (step.scale) return ['Move committed a scale'];
                if (doc.crossing.has(mesh)) return [];
                const after = closedVolume(mesh);
                return Math.abs(after - before) > VOLUME_REL * Math.max(doc.scale ** 3, Math.abs(before)) ? [`a rigid move changed the volume: ${before} -> ${after}`] : [];
            };
            return { result, check };
        }
        case 'mirror': {
            const meshes = doc.placed();
            if (meshes.length === 0) return null;
            const { mesh, path } = meshes[step.solid % meshes.length];
            if (mesh.vertices.size === 0) return null;
            const before = closedVolume(mesh);
            const normal: P3 = ([[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0]] as P3[])[step.axis % 4];
            const n = new Vector3(...normal).normalize();
            let origin: P3 = P(step.by[0] * G, step.by[1] * G, step.by[2] * G);
            if (step.copy) {
                // The box takes in curved edges' bulge: a round part's vertices may all lie on one seam line.
                const box = meshBoundingBox(mesh)!; let far = -Infinity;
                for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) far = Math.max(far, x * n.x + y * n.y + z * n.z);
                const at = n.clone().multiplyScalar(far + step.gap * G);
                origin = [at.x, at.y, at.z];
            }
            const mirrored = doc.judge && !doc.crossing.has(mesh) ? mirrorBefore(mesh, origin, normal, step.copy) : null;
            doc.markVerb();
            const result = await mirror(doc.ctx(path), { plane: { origin, normal }, copy: step.copy });
            const check = () => {
                if (doc.crossing.has(mesh)) return [];
                const after = closedVolume(mesh);
                const want = step.copy ? 2 * before : before;
                // Touching copies may be read as one solid; only apart ones must double.
                if (step.copy && step.gap === 0) return after > want + VOLUME_REL * Math.max(doc.scale ** 3, Math.abs(want)) ? [`a mirrored copy more than doubled the volume: ${before} -> ${after}`] : [];
                return Math.abs(after - want) > VOLUME_REL * Math.max(doc.scale ** 3, Math.abs(want)) ? [`a mirror ${step.copy ? 'copy' : 'in place'} changed the volume: ${before} -> ${after} (want ${want})`] : [];
            };
            return { result, check, intent: () => (mirrored && !doc.crossing.has(mesh) ? mirrorBreaks(mirrored, mesh) : []) };
        }
        case 'push':
        case 'offset': {
            const all = step.near ? revolveNeighborhood(doc) : doc.faces();
            const faces = step.facing ? all.filter((f) => facesAlong(f.mesh, f.face, step.facing!)) : all;
            if (faces.length === 0) return null;
            const { face, mesh, path } = faces[step.face % faces.length];
            // Whole grid steps, or a fraction of one: 0.25, 0.5 or 1e-6 of a step.
            const frac = [1, 0.5, 0.25, 1e-6][step.reach % 4];
            const distance = step.steps * G * frac + (step.extra ?? 0) * doc.scale;
            if (distance === 0) return null;
            const before = closedVolume(mesh);
            // A pull that reaches a solid beside it in the mesh joins them;
            // when the two overlapped already, their union bounds
            // less than the sum `before` counts. Then the pull keeps the
            // largest solid it began from.
            const shellsBefore = distance > 0 ? closedShellVolumes(mesh) : [];
            // A face that bounds no solid (a profile left after its revolve
            // is undone or refused) is laid out as a slab either way: a push
            // gains at most the slab, |distance| times the face's area. A
            // curved face is thickened along its normals, so the slab's far
            // face is larger on the face's convex side; on a developable face
            // the area changes linearly through the slab, so the slab holds
            // at most |distance| times the larger of the face's two areas.
            const free = !findSolidShells(mesh).solids.some((s) => s.has(face.id));
            const areaBefore = free ? computeFaceSurfaceArea(mesh, face) : 0;
            doc.operandsCross = doc.crossing.has(mesh);
            const judged = step.op === 'push' ? 'push' : step.mode === 'move' || step.mode === 'wall' ? step.mode : null;
            const pushed = doc.judge && judged && !doc.operandsCross ? pushBefore(mesh, face, distance, doc.frameSeed++, judged) : null;
            doc.markVerb();
            const mode = step.op === 'push' ? 'push' : step.mode;
            const result = mode === 'push'
                ? await offset(doc.ctx(path), { mode: 'push', faceIds: [face.id], distance })
                : await offset(doc.ctx(path), { mode, faceIds: [face.id], edgeIds: [], vertexIds: [], distance });
            const check = () => {
                // A wall opens the solid and an inset only divides the face: their volume is not bounded here.
                if (doc.crossing.has(mesh) || (mode !== 'push' && mode !== 'move')) return [];
                const after = closedVolume(mesh);
                const tol = VOLUME_REL * Math.max(doc.scale ** 3, Math.abs(before));
                const joined = distance > 0 && closedShellVolumes(mesh).length < shellsBefore.length;
                const floor = joined ? Math.max(...shellsBefore) : before;
                if (distance > 0 && after < floor - tol) return [`pull lost volume: ${floor} -> ${after}${joined ? ' (joined a solid beside it)' : ''}`];
                const moved = free && result.ok ? ((result.value as { ids?: string[] } | undefined)?.ids ?? []).map((id) => mesh.faces.get(id)) : [];
                const areaAfter = moved.reduce((a, f) => Math.max(a, f ? computeFaceSurfaceArea(mesh, f) : 0), 0);
                const slab = free ? Math.abs(distance) * Math.max(areaBefore, areaAfter) : 0;
                if (distance < 0 && after > before + slab + VOLUME_REL * Math.max(doc.scale ** 3, before + slab)) {
                    return [slab ? `push of a free face gained more than its slab: ${before} + ${slab} -> ${after}` : `push gained volume: ${before} -> ${after}`];
                }
                return [];
            };
            return { result, check, intent: () => (pushed && !doc.crossing.has(mesh) ? pushBreaks(pushed, mesh) : []) };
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
            const result = await skin(doc.ctx(a.path), { firstRailEdgeId: a.id, secondRailEdgeId: b.id });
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
            const result = await imprint(doc.ctx(a.path), { firstFaceId: a.face.id, secondFaceId: b.face.id });
            const check = () => {
                if (doc.crossing.has(a.mesh)) return [];
                const after = closedVolume(a.mesh);
                return Math.abs(after - before) > VOLUME_REL * Math.max(doc.scale ** 3, Math.abs(before)) ? [`imprint changed the volume: ${before} -> ${after}`] : [];
            };
            return { result, check };
        }
        case 'fold': {
            // A sheet w × d in z = 0, a crease across it at x = crease, folded there.
            const path = doc.newContext('Fold');
            const ctx = doc.ctx(path);
            const [w, d] = [step.size[0] * G, step.size[1] * G];
            const sheet = await draw.rectangle(ctx, { corners: [P(0, 0, 0), P(w, 0, 0), P(w, d, 0), P(0, d, 0)] });
            if (!sheet.ok) return { result: sheet };
            const x = ((step.crease % Math.max(1, step.size[0] - 1)) + 1) * G;
            if (x >= w) return null;
            const line = await draw.line(ctx, { points: [P(x, 0, 0), P(x, d, 0)] });
            if (!line.ok) return { result: line };
            const mesh = doc.lastMesh!;
            const ax = P(x, 0, 0)[0];
            const near = 1e-9 * Math.max(G, Math.abs(ax));
            // The crease: the drawn edge with the sheet on both sides (the line also divides the outline where it ends).
            const crease = line.created.halfEdges.map((id) => mesh.halfEdges.get(id)).find((h) => h?.face && h.twin?.face
                && Math.abs(h.vertex.position.x - ax) < near && Math.abs(h.twin.vertex.position.x - ax) < near)?.id;
            if (!crease) return { result: { ...line, ok: false, value: undefined, error: { code: 'no-crease', message: 'the line did not divide the sheet', kind: 'geometry' } } };
            const faceIds = [...mesh.faces.keys()];
            const area = w * d;
            doc.markVerb();
            const result = await fold(ctx, { faceIds, angles: [{ edgeId: crease, degrees: step.degrees }] });
            const check = () => {
                const pattern = unfoldFaces(mesh, [...mesh.faces.keys()]);
                const unfolded = pattern.islands.flatMap((i) => i.pieces).reduce((sum, piece) => sum + pieceArea(piece.loops), 0);
                if (pattern.refused.length) return [`the folded sheet does not unfold: ${pattern.refused.map((r) => r.code).join(', ')}`];
                return Math.abs(unfolded - area) > 1e-9 * Math.max(G * G, area) ? [`fold changed the sheet's area: ${area} -> ${unfolded}`] : [];
            };
            return { result, check };
        }
        case 'net': {
            // A box in a mesh of its own, unfolded into a net laid flat beside
            // it, folded back up and closed: a second box of the same volume.
            const path = doc.newContext('Net');
            const ctx = doc.ctx(path);
            const t = TURNS[step.turn % TURNS.length];
            const [w, d, h] = [step.size[0] * G, step.size[1] * G, step.size[2] * G];
            const ax = new Vector3(Math.cos(t), Math.sin(t), 0).multiplyScalar(w);
            const ay = new Vector3(-Math.sin(t), Math.cos(t), 0).multiplyScalar(d);
            const o = new Vector3(...doc.origin);
            const c = [o, o.clone().add(ax), o.clone().add(ax).add(ay), o.clone().add(ay)].map((v) => v.toArray() as P3);
            const box = await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [c[0], c[1], c[2], c[3]] }, height: h });
            if (!box.ok) return { result: box };
            const mesh = doc.lastMesh!;
            const suspect = (r: VerbResult<unknown>, what: string): VerbResult<unknown> =>
                ({ ...r, ok: false, value: undefined, error: { code: NET_REFUSED, message: `${what}: ${r.error?.code}: ${r.error?.message}`, kind: 'internal' } });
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
            return { result: { ok: true, value: undefined, notices: [], created: { vertices: [], halfEdges: [], faces: [] }, removed: { vertices: [], halfEdges: [], faces: [] }, became: { faces: [], halfEdges: [], bodies: [] } } };
        }
        default: return runMoreStep(doc, step);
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
        /** Told of each typed refusal the run accepts, by its code and sentence. */
        onRefusal?: (index: number, code: string, message: string) => void;
        /**
         * A `paper` failure class already pinned: counted (`<op>/paper-known`)
         * and the sequence goes on, so a pinned loss hides nothing after it.
         * By default, a class pinned in `knownVerbBugs.ts`.
         */
        knownPaper?: (signature: string) => boolean;
        /** Check each Boolean against moved and swapped copies of its operands (`FuzzDocument.frames`). */
        frames?: boolean;
        /** Judge each Boolean a second way (`FuzzDocument.judge`). */
        judge?: boolean;
        /** Where the document is drawn, or the part it starts from (`place.ts`). */
        place?: Placement;
    } = {},
): Promise<VerbRun> {
    clearSoupMemo();
    // Rule 45 reports nothing until its reading has loaded: a run that could not load it has not checked it.
    await loadCrossings();
    const doc = new FuzzDocument();
    doc.frames = opts.frames ?? false;
    doc.judge = opts.judge ?? false;
    if (!(await placeDocument(doc, opts.place))) throw new Error(`verb fuzzer: could not read the part ${opts.place?.part}`);
    takeBspEngineTally(); // Calls before this sequence are not its own.
    const outcomes = new Map<string, number>();
    const count = (key: string) => outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
    // The paper standing of the document as last read, so a step that
    // starts from it need not read it again.
    let paper: { saved: string; faces: PaperMap } | null = null;
    const paperOf = (saved: string): PaperMap => {
        if (paper?.saved !== saved) paper = { saved, faces: paperByFace(doc.meshes()) };
        return paper.faces;
    };
    stepTrace.answers.length = stepTrace.engines.length = 0;
    // What a step drew before its verb (a profile, or a solid the verb works on) is not the verb's loss.
    doc.readPaper = () => paperOf(doc.saved());
    const fail = (index: number, step: VerbStep, kind: VerbFailureKind, messages: string[]): VerbRun => ({
        failure: { index, step, kind, signature: `${step.op}/${kind}:${norm(messages[0] ?? '')}`, messages },
        outcomes,
        bsp: (doc.takeBsp(), doc.bsp),
    });
    for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        // An application returns to its event loop between gestures.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const before = problemsByMesh(doc);
        doc.lastMesh = null;
        doc.operandsCross = false;
        doc.verbBase = null;
        doc.paperAtVerb = null;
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
            if ((SUSPECT_CODES.has(code) || (code === 'cannot-build' && result.error?.message === REJECTED_PUSH)) && !doc.operandsCross) return fail(i, step, 'suspect-refusal', [`${code}: ${result.error?.message ?? ''}`]);
            if (ran.frames) {
                const breaks = frameBreaks(code, null, false, ran.frames, 1);
                if (breaks.length) return fail(i, step, 'frame', breaks);
            }
            count(`${step.op}/${code}`);
            if (stepTrace.on) stepTrace.answers.push(`${step.op}/${code}`);
            opts.onRefusal?.(i, code, result.error?.message ?? '');
            // A refusal leaves the document as the verb found it. A profile a
            // step drew before its verb is its own undo step, and stays; a
            // profile that was itself refused left nothing to compare.
            if (doc.verbBase !== null && doc.saved() !== base) {
                return fail(i, step, 'refusal-changed-model', [`${step.op} refused (${code}) and changed the document`]);
            }
            continue;
        }
        count(`${step.op}/ok`);
        if (stepTrace.on) {
            const m = doc.lastMesh as HalfEdgeMesh | null;
            stepTrace.answers.push(`${step.op}/ok ${m ? `${m.faces.size} ${computeSignedVolume(m).toPrecision(6)}` : ''}`);
            if (step.op === 'combine') stepTrace.engines.push(String((result.value as { engine?: string } | undefined)?.engine));
        }
        for (const n of result.notices) if (n.level === 'warning') count(`${step.op}/warning:${n.code}`);
        if (doc.lastMesh && result.notices.some((n) => n.code.startsWith('selfCrossing'))) doc.crossing.add(doc.lastMesh);
        const problems: string[] = [];
        for (const [mesh, now] of problemsByMesh(doc)) {
            const was = before.get(mesh) ?? new Set<string>();
            for (const e of now) if (!was.has(e)) problems.push(e);
        }
        if (problems.length === 0) problems.push(...crossingsIn(doc.meshes().values(), doc.crossing));
        if (problems.length) return fail(i, step, 'invalid', problems);
        const wrong = check?.() ?? [];
        if (wrong.length) return fail(i, step, 'volume', wrong);
        // runStep sets doc.lastMesh; read it through a local so the null set above doesn't narrow it.
        const made = doc.lastMesh as HalfEdgeMesh | null;
        if (ran.frames && made) {
            const value = result.value as { engine?: string; faceted?: number } | undefined;
            const loose = (value?.engine === 'bsp' || value?.engine === 'refitted') || (value?.faceted ?? 0) > 0;
            const size = Math.max(1, ...ran.frames.map((f) => Math.abs(f.volume ?? 0)), Math.abs(computeSignedVolume(made)));
            const breaks = frameBreaks('ok', made.faces.size ? computeSignedVolume(made) : 0, loose, ran.frames, size, (value?.faceted ?? 0) > 0);
            if (breaks.length) return fail(i, step, 'frame', breaks);
        }
        const verdict = ran.judged && made && !doc.crossing.has(made) ? judgeAfter(ran.judged, made, result.value) : [];
        if (verdict.length) return fail(i, step, 'judge', verdict);
        const said = doc.judge ? ran.intent?.() ?? [] : [];
        if (said.length) return fail(i, step, 'judge', said);
        if (doc.lastMesh && !doc.crossing.has(doc.lastMesh)) {
            const measure = measureDisagrees(doc.lastMesh);
            if (measure) return fail(i, step, 'measure', [measure]);
        }
        // An undo or a redo gives back a document already read; a step that warned
        // of its loss has said so.
        if (step.op !== 'undo' && step.op !== 'redo' && !result.notices.some((n) => n.level === 'warning' && LOSS_CODES.has(n.code))) {
            const losses = paperLosses(doc.paperAtVerb ?? paperBefore, paperOf(doc.saved()), result.ok ? result.became : undefined);
            // Losses a step's value states (`statedLosses`); losses past that count are still losses.
            if (losses.length > statedLosses(step, result.value)) {
                const lost = fail(i, step, 'paper', losses);
                if (!(opts.knownPaper ?? pinned)(lost.failure!.signature)) return lost;
                count(`${step.op}/paper-known`);
            }
        }
        if (!opts.undoRedo || READ_ONLY_OPS.has(step.op)) { opts.afterStep?.(doc.meshes(), i, step); continue; }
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
    doc.takeBsp();
    return { failure: null, outcomes, bsp: doc.bsp };
}

/**
 * Drop steps one at a time while the sequence still fails with the same
 * signature: the shortest sequence that shows the failure.
 * @internal
 */
export async function minimizeVerbSequence(
    steps: readonly VerbStep[],
    signature: string,
    opts: { undoRedo?: boolean; knownPaper?: (signature: string) => boolean; frames?: boolean; judge?: boolean; place?: Placement } = {},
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
