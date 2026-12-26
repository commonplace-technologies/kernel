/**
 * The whole-solid rules of the write-time gate's scoped check, kept from
 * the change journal (2026-12-03).
 *
 * The gate's scoped check (`ScopedValidation.checkWrites`) runs two rules
 * over the whole mesh after every gated step: rule 10, the signed volume
 * (`signedVolumeViolation(mesh, '+1')`), and the closedness that decides
 * whether rule 14 runs (`everyHalfEdgeTwoFaced`). Each walked the whole
 * mesh: whether every half-edge has a face on both sides, whether any
 * half-edge has a radial ring, whether every edge is straight and every
 * face flat or a ruled quad, the box of the vertices, and a sum over
 * every face. Measured at 50,000 faces that was 75–155 ms a step, about a
 * third of a push and of a Boolean whose own work was 40 ms.
 *
 * {@link keptSolidChecks} keeps what those walks read, per mesh, from the
 * journal (ADR-120): an edit costs what it wrote.
 *
 * - The half-edges that are not two-faced (no face, no twin, or no face
 *   across), as `HalfEdgeMesh.borderHalfEdges` keeps its set: a written
 *   half-edge and its twin are read again.
 * - The half-edges with a radial ring, the same way.
 * - The faces whose surface is not planar (a face's surface is written
 *   through its setter; no record is changed in place).
 * - Each face's share of six times the volume, about an origin fixed when
 *   the share was first taken, and their sum. A face's share changes only
 *   when the face, a half-edge of its loops or a vertex on them is
 *   written: a written face, the faces on both sides of a written
 *   half-edge, and the faces around a written vertex are measured again.
 *   This is the reading `ScopedValidation.scopeOf` makes of the same
 *   journal.
 *
 * ## The same answers
 *
 * Closedness and the radial and curved tests read the same predicates on
 * the same entities as the walks, so they answer the same. The volume is
 * summed in another order about another origin (a closed shell's exact
 * volume is the same about any origin), so its last bits differ from the
 * whole sum's; what the gate reads from it is whether it is below
 * `−TOLERANCES.signedVolume`. The kept sum carries a bound on its
 * distance from the exact volume, and a bound on the whole sum's distance
 * is taken from a box around the vertices and the count of triangles
 * summed (recursive summation, Higham ch. 4: |error| ≤ γₙ Σ|xᵢ|, each
 * term at most 6·h³ about the box center, h the box's largest
 * half-extent). When the kept sum less both bounds is not negative, the
 * whole sum is not negative either and the rule passes, as it would have.
 * Otherwise (an inverted shell, a model whose volume is small against its
 * spread), and whenever a kept set is not empty (an open mesh, a radial
 * ring, a curved edge, a twisted wall a quad does not describe) or a
 * measure throws, the rule is the whole run itself, in its own words.
 *
 * Under the kernel's own test suite every answer is checked against the
 * whole run, and every kept share against a fresh measure of its face.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { JournalMap, JournaledFace, JournaledHalfEdge, JournaledVertex, type JournalReader } from './KernelJournal';
import { signedVolumeViolation, isRuledFaceFlat } from './MeshValidator';
import { everyHalfEdgeTwoFaced } from './ValidatorRuleScope';
import { loopSignedVolume6 } from './DegeneracyRules';
import { isRuledQuad, quadSignedVolume6 } from './ShellVolume';
import { walkLoopStrict } from './DegeneracyErrors';
import { CHECK_LOCAL_READS } from './LocalReach';
import { Vector3 } from '../math/linear';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';

/** Twice the unit roundoff: every bound below is taken with it, so it errs high. */
const EPS = FLOAT64_EPSILON;

/**
 * The gate's whole-solid rules on `mesh`, as kept from its journal.
 * @internal
 */
export interface KeptSolidChecks {
    /** `everyHalfEdgeTwoFaced(mesh)`. */
    readonly everyHalfEdgeTwoFaced: boolean;
    /** `meshStoresRadialRing(mesh)`. */
    readonly storesRadialRing: boolean;
    /** `signedVolumeViolation(mesh, '+1')`. */
    signedVolumeViolation(): string | null;
}

/** One face's share: six times its signed volume about the ledger's origin, and what bounds its error. */
interface Share {
    /** Six times the signed volume of the face, about {@link Ledger.origin}. */
    v6: number;
    /** A bound on `v6`'s distance from the exact share. */
    err: number;
    /** Triangle terms the whole sum takes for this face (a ruled quad counts four). */
    tris: number;
    /** Loops the whole sum adds (each a partial sum). */
    loops: number;
}

interface Ledger {
    readonly reader: JournalReader;
    readonly notTwoFaced: Set<HalfEdge>;
    readonly radial: Set<HalfEdge>;
    readonly nonPlanar: Set<Face>;
    /** Each live face's share; `null` until first asked for, or after a measure threw. */
    shares: Map<Face, Share> | null;
    origin: Vector3;
    /**
     * A box around every vertex: the vertices' box when the shares were
     * taken, grown by every vertex written since. It may be larger than
     * theirs (a vertex removed or moved in), never smaller.
     */
    lo: Vector3;
    hi: Vector3;
    /** Σ v6 as summed, and a bound on its distance from the exact Σ of the shares (two-sum residuals). */
    sum: number;
    sumErr: number;
    /** Σ err, Σ tris, Σ loops of the shares. */
    errSum: number;
    tris: number;
    loops: number;
}

const ledgers = new WeakMap<HalfEdgeMesh, Ledger>();

const twoFaced = (h: HalfEdge): boolean => h.face !== null && !!h.twin && h.twin.face !== null;

/**
 * The gate's whole-solid rules on `mesh`, kept from its journal, or
 * `null` when it keeps none (its maps are plain).
 * @internal
 */
export function keptSolidChecks(mesh: HalfEdgeMesh): KeptSolidChecks | null {
    if (!(mesh.halfEdges instanceof JournalMap)) return null;
    let led = ledgers.get(mesh);
    if (!led) {
        led = {
            reader: mesh.journal.listen(), notTwoFaced: new Set(), radial: new Set(), nonPlanar: new Set(),
            shares: null, origin: new Vector3(), lo: new Vector3(), hi: new Vector3(), sum: 0, sumErr: 0, errSum: 0, tris: 0, loops: 0,
        };
        ledgers.set(mesh, led);
    }
    const l = led;
    const dirty = catchUp(mesh, l);
    const everyTwoFaced = l.notTwoFaced.size === 0;
    if (CHECK_LOCAL_READS && everyTwoFaced !== everyHalfEdgeTwoFaced(mesh)) {
        throw new Error('KeptSolidChecks: the kept two-faced answer disagrees with the walk');
    }
    const clean = keptVolumeClean(mesh, l, dirty);
    return {
        everyHalfEdgeTwoFaced: everyTwoFaced,
        storesRadialRing: l.radial.size > 0,
        signedVolumeViolation(): string | null {
            if (!clean) return signedVolumeViolation(mesh, '+1');
            if (CHECK_LOCAL_READS) {
                const whole = signedVolumeViolation(mesh, '+1');
                if (whole !== null) throw new Error(`KeptSolidChecks: the kept volume passes, the whole run says ${whole}`);
                checkShares(mesh, l);
            }
            return null;
        },
    };
}

/** Read the journal into the kept sets; the faces whose shares are stale (all, after an untracked read). */
function catchUp(mesh: HalfEdgeMesh, l: Ledger): Set<Face> | 'all' {
    const read = l.reader.read();
    if (read.untracked) {
        l.notTwoFaced.clear();
        l.radial.clear();
        l.nonPlanar.clear();
        for (const h of mesh.halfEdges.values()) {
            if (!twoFaced(h)) l.notTwoFaced.add(h);
            if (h.radialNext) l.radial.add(h);
        }
        for (const f of mesh.faces.values()) if (f.surface.kind !== 'planar') l.nonPlanar.add(f);
        l.shares = null;
        return 'all';
    }
    const halfEdges = mesh.halfEdges, faces = mesh.faces, vertices = mesh.vertices;
    const dirty = new Set<Face>();
    const reread = (h: HalfEdge): void => {
        if (halfEdges.get(h.id) !== h) { l.notTwoFaced.delete(h); l.radial.delete(h); return; }
        if (twoFaced(h)) l.notTwoFaced.delete(h); else l.notTwoFaced.add(h);
        if (h.radialNext) l.radial.add(h); else l.radial.delete(h);
    };
    const ringBound = mesh.loopWalkBound();
    for (const e of read.entities) {
        if (e instanceof JournaledHalfEdge) {
            reread(e);
            if (e.twin) reread(e.twin);
            if (e.face) dirty.add(e.face);
            if (e.twin?.face) dirty.add(e.twin.face);
        } else if (e instanceof JournaledFace) {
            dirty.add(e);
            if (faces.get(e.id) === e && e.surface.kind !== 'planar') l.nonPlanar.add(e);
            else l.nonPlanar.delete(e);
        } else if (e instanceof JournaledVertex) {
            if (vertices.get(e.id) !== e) continue;
            l.lo.min(e.position);
            l.hi.max(e.position);
            const first = e.halfEdge;
            if (!first) continue;
            let r: HalfEdge | null = first;
            let steps = 0;
            do {
                if (r.face) dirty.add(r.face);
                if (r.twin?.face) dirty.add(r.twin.face);
                r = r.rotationNext;
            } while (r && r !== first && ++steps < ringBound);
        }
    }
    return dirty;
}

/**
 * Rule 10 from the kept shares: `true` when the whole run would certainly
 * find no violation, `false` when the whole run must answer. Brings the
 * shares up to date, or drops them when it cannot (they are rebuilt when
 * next asked for).
 */
function keptVolumeClean(mesh: HalfEdgeMesh, l: Ledger, dirty: Set<Face> | 'all'): boolean {
    if (mesh.faces.size === 0) return true;
    // As `signedVolumeViolation`: an open mesh (or one with a sheet on it) is
    // the whole run's; so are a radial ring, a curved edge, and a curved face
    // that is not a ruled quad or a flat ruled face (`computeSignedVolume`).
    try {
        if (l.notTwoFaced.size > 0 || l.radial.size > 0 || hasAny(mesh.curvedHalfEdges())) throw WHOLE;
        for (const f of l.nonPlanar) {
            if (f.surface.kind !== 'ruled') throw WHOLE;
            if (!isRuledQuad(f) && !isRuledFaceFlat(f)) throw WHOLE;
        }
        if (l.shares === null || dirty === 'all') rebuild(mesh, l);
        else for (const f of dirty) remeasure(mesh, l, f);
    } catch {
        // The whole run's (a loop that does not close throws there, in its own words).
        l.shares = null;
        return false;
    }
    const min = l.lo, max = l.hi;
    // How far a corner is from the whole sum's origin, the center of the
    // vertices' box (inside this one) as rounded, in any coordinate.
    const far = Math.max(Math.abs(min.x), Math.abs(min.y), Math.abs(min.z), Math.abs(max.x), Math.abs(max.y), Math.abs(max.z));
    const h = (Math.max(max.x - min.x, max.y - min.y, max.z - min.z) / 2 + EPS * far) * (1 + 4 * EPS);
    // The whole sum's distance from the exact volume (×6): each triangle
    // term is at most 6h³, measured to within 16 EPS of that, and summed
    // with at most `tris + loops` additions.
    const wholeErr = (l.tris + l.loops + 16) * EPS * l.tris * 6 * h * h * h;
    const keptErr = l.sumErr + l.errSum;
    // Doubled: the bounds' own rounding is far below that.
    return l.sum - 2 * (keptErr + wholeErr) >= 0;
}

const WHOLE = new Error('the whole run answers');

function hasAny(xs: Iterable<unknown>): boolean {
    for (const _ of xs) return true;
    return false;
}

function rebuild(mesh: HalfEdgeMesh, l: Ledger): void {
    l.shares = null;
    const { min, max } = mesh.vertexBounds();
    const origin = min.x <= max.x ? new Vector3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2) : new Vector3();
    const shares = new Map<Face, Share>();
    let sum = 0, sumErr = 0, errSum = 0, tris = 0, loops = 0;
    for (const f of mesh.faces.values()) {
        const s = shareOf(f, origin);
        if (!s) continue;
        shares.set(f, s);
        const t = sum + s.v6, bv = t - sum;
        sumErr += Math.abs((sum - (t - bv)) + (s.v6 - bv));
        sum = t;
        errSum += s.err; tris += s.tris; loops += s.loops;
    }
    Object.assign(l, { shares, origin, sum, sumErr, errSum, tris, loops, lo: min.clone(), hi: max.clone() });
}

/** Take `f`'s share out of the sum and, if it is live, put its new share in. */
function remeasure(mesh: HalfEdgeMesh, l: Ledger, f: Face): void {
    const shares = l.shares!;
    const old = shares.get(f);
    if (old) { add(l, -old.v6); l.errSum -= old.err; l.tris -= old.tris; l.loops -= old.loops; shares.delete(f); }
    if (mesh.faces.get(f.id) !== f) return;
    const s = shareOf(f, l.origin);
    if (!s) return;
    shares.set(f, s);
    add(l, s.v6); l.errSum += s.err; l.tris += s.tris; l.loops += s.loops;
}

function add(l: Ledger, x: number): void {
    const t = l.sum + x, bv = t - l.sum;
    l.sumErr += Math.abs((l.sum - (t - bv)) + (x - bv));
    l.sum = t;
}

let measured = 0;

/**
 * How many face shares have been measured so far. Test-only.
 * @internal
 */
export function _keptShareMeasures(): number {
    return measured;
}

/** `f`'s share about `o`, as `computeSignedVolume` sums it; `null` for a face with no outer loop. */
function shareOf(f: Face, o: Vector3): Share | null {
    if (!f.outerLoop) return null;
    measured++;
    if (isRuledQuad(f)) {
        const v6 = quadSignedVolume6(f.outerLoop, o);
        const m = reach(f.outerLoop, o).m;
        return { v6, err: 20 * EPS * 4 * 6 * m * m * m, tris: 4, loops: 1 };
    }
    let v6 = 0, err = 0, tris = 0, loops = 0, size = 0;
    for (const start of [f.outerLoop, ...f.innerLoops]) {
        const lv = loopSignedVolume6(start, o);
        const { m, n } = reach(start, o);
        const k = Math.max(n - 2, 0);
        v6 += lv;
        err += (k + 16) * EPS * k * 6 * m * m * m;
        size += k * 6 * m * m * m;
        tris += k;
        loops++;
    }
    // The face's own additions of its loops' sums, each at most `size`.
    err += loops * EPS * size * 2;
    return { v6, err, tris, loops };
}

/** The loop's corner count and its largest coordinate distance from `o`. */
function reach(start: HalfEdge, o: Vector3): { m: number; n: number } {
    let m = 0;
    const loop = walkLoopStrict(start, 'computeSignedVolume');
    for (const h of loop) {
        const p = h.vertex.position;
        m = Math.max(m, Math.abs(p.x - o.x), Math.abs(p.y - o.y), Math.abs(p.z - o.z));
    }
    return { m: m * (1 + 4 * EPS), n: loop.length };
}

/** Under the test suite: every kept share is its face's fresh measure, and every live face has one. */
function checkShares(mesh: HalfEdgeMesh, l: Ledger): void {
    if (!l.shares) return;
    const before = measured;
    let count = 0;
    for (const f of mesh.faces.values()) {
        const s = shareOf(f, l.origin);
        const kept = l.shares.get(f);
        if (!s) { if (kept) throw new Error(`KeptSolidChecks: face ${f.id} keeps a share it does not have`); continue; }
        count++;
        if (!kept || kept.v6 !== s.v6) throw new Error(`KeptSolidChecks: face ${f.id}'s kept share is stale`);
    }
    if (count !== l.shares.size) throw new Error('KeptSolidChecks: a share is kept for a face no longer in the mesh');
    measured = before;
}
