/**
 * ShellOrientationNormalizer — orient a closed shell at the command
 * boundary (option B).
 *
 * ## The defect
 *
 * A solid authored edge-by-edge through `makeFaceEdgeWithCrossings`
 * (the line tool op) inherits its orientation from the DIRECTION EACH
 * EDGE WAS DRAWN. Nothing normalizes the shell when it closes, so the
 * golden-path house closes at signed volume −10 with 0 of 7 face
 * normals outward, where the builder-made cuboid closes at +8 with 6
 * of 6 outward. The same house drawn with every edge reversed closes
 * clean.
 *
 * The topological rules cannot see it — twins and face loops stay
 * intact when every face flips together — so `validateMesh(mesh)`
 * returns `[]`. Only rule 10 (ADR-014 Phase 6.2) catches
 * it, and rule 10 is skipped whenever `componentSign` is omitted.
 * Downstream, an inscribed window on an inverted shell lands
 * `innerLoops[0] winding is same-direction as outer` — an invalid mesh
 * from an ordinary gesture.
 *
 * ## Where this runs, and why here
 *
 * At the command manager seam, immediately after the command
 * mutates and BEFORE the W13 postcondition gate — so the gate judges
 * the REPAIRED mesh, not the transient inverted one. That seam already
 * exists and already runs once per gesture, which is what made this
 * the cheap option.
 *
 * Since 2026-10-15 the kernel turns a POLYHEDRAL shell right side out
 * the moment a drawn line closes it (`half-edge/ShellClosure.ts`), so a
 * hand-drawn solid no longer reaches this seam inverted. This stays the
 * backstop for what that does not cover: a curved shell, a shell closed
 * by something other than a drawn line, a shell some operation leaves
 * inside out, and a Context whose expected sign is `-1`.
 *
 * ## Deliberately narrow
 *
 * Normalization engages ONLY for a mesh that is a single closed shell
 * (`C === 1`). Multi-shell meshes are left untouched: a `+1` solid
 * carrying a nested `−1` void shell has two shells whose correct
 * windings are OPPOSITE, and flipping them to agree would destroy the
 * void. That case belongs to the composer's sign semantics (ADR-007 /
 * ADR-060), not here. Open geometry (wires, sheets, an unclosed
 * sketch) has no enclosed volume and is skipped by the same gate.
 *
 * The expected sign comes from an injected resolver so `core/commands`
 * keeps no dependency on the scene graph, mirroring how the
 * postcondition gate takes its refusal handler. With no resolver
 * installed the default is `'+1'` — the overwhelmingly common case,
 * and the one the golden path hits.
 */
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import {
    computeSignedVolume,
    computeEulerPoincareCounts,
    isMeshClosed,
} from '../half-edge/MeshValidator';
import { reverseFaceWindingByComponent } from '../half-edge/CuboidBuilder';
import { TOLERANCES } from '../math/KernelTolerances';
import { POSTCONDITION_MAX_VERTICES } from './MeshPostconditionGate';

/**
 * Which way a closed shell's normals should point.
 *
 * @internal
 */
export type ShellSign = '+1' | '-1';

/**
 * What a normalization did, for telemetry and tests.
 *
 * @internal
 */
export interface ShellOrientationFix {
    /** Signed volume as the command left it (the wrong-signed one). */
    readonly signedVolumeBefore: number;
    /** The sign the shell was normalized to. */
    readonly expectedSign: ShellSign;
    /** Faces whose winding was reversed. */
    readonly faceCount: number;
}

type SignResolver = (mesh: HalfEdgeMesh) => ShellSign;

let signResolver: SignResolver | null = null;

/**
 * Install the expected-sign resolver (the App shell wires this to the
 * active Context's `sign`). Pass `null` to restore the `'+1'` default.
 *
 * @internal
 */
export function setShellSignResolver(resolver: SignResolver | null): void {
    signResolver = resolver;
}

/**
 * The sign this mesh's shell should carry. Defaults to `'+1'` when no
 * resolver is installed, and falls back to `'+1'` if a resolver throws
 * — an orientation pass must never be the thing that breaks a gesture.
 *
 * @internal
 */
export function resolveShellSign(mesh: HalfEdgeMesh): ShellSign {
    if (!signResolver) return '+1';
    try {
        return signResolver(mesh);
    } catch {
        return '+1';
    }
}

type FixHandler = (fix: ShellOrientationFix) => void;

let fixHandler: FixHandler | null = null;

/**
 * Observe normalizations (telemetry). A flip means the user authored an
 * inside-out shell, which is worth counting: if it is common, the fix
 * belongs earlier, in the kernel's closure path.
 *
 * @internal
 */
export function setShellOrientationFixHandler(handler: FixHandler | null): void {
    fixHandler = handler;
}

/**
 * Normalize `target`'s shell orientation if it is a single closed shell
 * wound against its expected sign. Returns what was fixed, or `null`
 * when nothing was done (not a mesh, not closed, not single-shell,
 * degenerate volume, already correct, or over the vertex cap).
 *
 * Idempotent: running it on an already-correct shell is a no-op, which
 * is what makes it safe on the redo edge (where `SnapshotCommand`
 * restores an already-normalized `afterState`).
 *
 * @internal
 */
export function normalizeShellOrientation(target: unknown): ShellOrientationFix | null {
    if (!(target instanceof HalfEdgeMesh)) return null;
    const mesh = target;

    if (mesh.faces.size === 0) return null;
    // Same shedding posture as the postcondition gate: a very large
    // mesh skips rather than paying an O(F) sweep per command. A shell
    // above the cap stays as authored.
    if (mesh.vertices.size > POSTCONDITION_MAX_VERTICES) return null;
    // Multi-shell: opposite windings are CORRECT there (see module doc).
    //
    // `C` counts components of the CELL COMPLEX, so a plotted point
    // (`Vertex.isPoint`) or an erase's leftover endpoint does not read
    // as a shell here — `computeEulerPoincareCounts` omits isolated
    // vertices from `C` for exactly that reason. Were it to count them,
    // plotting one point beside a solid would take `C` to 2 and retire
    // this repair silently.
    // `isOnePiece` walks only the piece holding the first vertex, so a
    // model of many solids answers after its first one; it defers to the
    // full count when it cannot say.
    const onePiece = isOnePiece(mesh);
    if (onePiece === false) return null;
    if (onePiece === undefined && computeEulerPoincareCounts(mesh).C !== 1) return null;
    // Open geometry encloses no volume — orientation is undefined. Asked
    // after the piece count, which answers a model of many solids sooner.
    if (!isMeshClosed(mesh)) return null;
    // A closed shell carrying attached sheets (ADR-110 D7) reads closed,
    // but its faces as a set are not: a sheet's free edge has no face
    // across it, and the whole-mesh flip below needs one. Such a mesh is
    // left as it is, for the gate to judge.
    if (hasFreeFaceEdge(mesh)) return null;

    const volume = computeSignedVolume(mesh);
    // A flat-collapsed or degenerate shell has no meaningful sign; the
    // same tolerance rule 10 uses, so the two never disagree.
    if (Math.abs(volume) <= TOLERANCES.signedVolume) return null;

    const expectedSign = resolveShellSign(mesh);
    const inverted = expectedSign === '+1' ? volume < 0 : volume > 0;
    if (!inverted) return null;

    const faces = [...mesh.faces.values()];
    reverseFaceWindingByComponent(faces);

    const fix: ShellOrientationFix = {
        signedVolumeBefore: volume,
        expectedSign,
        faceCount: faces.length,
    };
    try {
        fixHandler?.(fix);
    } catch {
        /* telemetry must never break a gesture */
    }
    return fix;
}

/**
 * Whether `mesh` is one connected piece, found by a walk from one vertex
 * that costs the size of the piece it walks, not of the mesh: `false`
 * when the walk reaches fewer half-edges than the mesh holds, `true` when
 * it reaches them all, `undefined` when it cannot say (it meets a radial
 * ring, whose shells `computeEulerPoincareCounts` counts by its cover, or
 * a ring or loop it cannot follow).
 *
 * The walk joins a half-edge to its twin, its loop neighbors, the loops
 * of the face it bounds and every half-edge leaving its head (the vertex
 * ring, ADR-109): the relation `countConnectedComponents` walks. Isolated
 * vertices hold no half-edge, so they count as no piece, as there. On a
 * model of many solids this answers after the first one, where the full
 * count walked them all on every command (about 350 ms at 48k faces).
 * @internal
 */
export function isOnePiece(mesh: HalfEdgeMesh): boolean | undefined {
    let start: HalfEdge | null = null;
    for (const v of mesh.vertices.values()) {
        if (v.halfEdge) { start = v.halfEdge; break; }
    }
    if (!start) return undefined;
    const seenH = new Set<HalfEdge>();
    const seenV = new Set<Vertex>();
    const seenF = new Set<Face>();
    const stack: HalfEdge[] = [start];
    const bound = mesh.halfEdges.size + 1;
    while (stack.length > 0) {
        const h = stack.pop()!;
        if (seenH.has(h)) continue;
        seenH.add(h);
        // An edge with more than one use: the radial ring is a join this
        // walk does not follow. Every member of a ring links to the next,
        // so a piece the walk misses can join it only through a ring it
        // would see here.
        if (h.radialNext || !h.twin) return undefined;
        stack.push(h.twin);
        if (h.next) stack.push(h.next);
        if (h.prev) stack.push(h.prev);
        const f = h.face;
        if (f && !seenF.has(f)) {
            seenF.add(f);
            if (f.outerLoop) stack.push(f.outerLoop);
            for (const l of f.innerLoops) stack.push(l);
        }
        const v = h.vertex;
        if (seenV.has(v)) continue;
        seenV.add(v);
        const first = v.halfEdge;
        if (!first) continue;
        let r: HalfEdge = first;
        let steps = 0;
        do {
            if (r.twin?.vertex !== v) return undefined;
            stack.push(r);
            const n = r.rotationNext;
            if (!n || ++steps > bound) return undefined;
            r = n;
        } while (r !== first);
    }
    return seenH.size === mesh.halfEdges.size;
}

/**
 * Whether `mesh` holds a closed shell wound against its expected sign that
 * {@link normalizeShellOrientation} cannot turn: one carrying attached
 * sheets (ADR-110 D7). An operation that closes such a shell has made an
 * inside-out solid, and is undone rather than committed.
 * @internal
 */
export function invertedShellBesideSheets(mesh: HalfEdgeMesh): boolean {
    if (mesh.faces.size === 0 || mesh.vertices.size > POSTCONDITION_MAX_VERTICES) return false;
    if (!hasFreeFaceEdge(mesh) || !isMeshClosed(mesh)) return false;
    const volume = computeSignedVolume(mesh);
    if (Math.abs(volume) <= TOLERANCES.signedVolume) return false;
    return resolveShellSign(mesh) === '+1' ? volume < 0 : volume > 0;
}

/** Whether some face's edge has no face across it (an open boundary; a wire is in no face's loop). */
function hasFreeFaceEdge(mesh: HalfEdgeMesh): boolean {
    for (const h of mesh.halfEdges.values()) if (h.face && !h.twin?.face) return true;
    return false;
}
