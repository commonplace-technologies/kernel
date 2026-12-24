/**
 * The independent parts of one Boolean (mixed
 * scale): the closed shells of both operands, clustered by box, so
 * that shells farther apart than any band the whole Boolean reads are cut
 * apart, each cluster at the scale of its own shells.
 *
 * A 0.1 mm detail beside a 1 km site in one operand: the operand's box is
 * the site's, and every length the exact engine reads off it (the weld,
 * the imprint's contact band `√(2 · weld · diagonal)`, the classifier's
 * on-band) is coarser than the whole detail. Cut as one, the detail's
 * pieces read as lying on the cutter, and the Boolean is refused
 * (`classify:on-sense-unresolved`). Cut as its own cluster, the detail
 * takes the bands of its own size, and the site of its own.
 *
 * Two clusters are apart only when no band of the whole Boolean reaches
 * across: their boxes, each grown by {@link reachOf} of the whole, do not
 * meet. Whatever the joint Boolean could have joined stays one cluster,
 * so splitting decides nothing the joint Boolean decided; it gives each
 * cluster its own scale.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Box3, Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findSolidShells, solidShellsKeepingIds } from '../half-edge/DisjointShells';
import { largestTolerance } from '../half-edge/ToleranceOps';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { booleanChord, shapeSpan, withBooleanScale, withOperandWeld } from './BooleanScale';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from '../half-edge/FaceBounds';
import { meshUnionOfParts } from '../half-edge/DisjointShells';
import { pairUsesBySide } from '../half-edge/PinchedEdgePairing';
import { splitPinchBetweenShells } from '../half-edge/SplitPinchBetweenShells';
import { overlappingBoxPairs } from '../math/BoxPairs';
import { renderDeviationFor } from '../half-edge/RenderDeviation';
import { shellReachReader, type ShellRef } from './ShellReach';
import type { Box3 as PairBox } from '../math/CurveSurfaceSolve';
import type { SolidImprintStats } from '../half-edge/SolidImprint';
import type { ExactBooleanResult, ExactBooleanStats, ExactBooleanTimings } from './ExactBoolean';
import type { BooleanOp } from './Recombine';

/**
 * One cluster: the shells of A and of B in it, as meshes of their own
 * (ids kept), `null` for an operand with none there.
 * @internal
 */
export interface BooleanGroup {
    a: HalfEdgeMesh | null;
    b: HalfEdgeMesh | null;
}

/**
 * How far a band of a Boolean on operands of joint diagonal `diagonal`
 * reaches: the weld, the imprint's contact band over that diagonal, the
 * BSP chord and the widest tolerant edge or vertex, whichever is widest.
 */
function reachOf(meshes: readonly HalfEdgeMesh[], diagonal: number): number {
    const weld = activeWeldTolerance();
    return Math.max(weld, Math.sqrt(2 * weld * diagonal), booleanChord(), largestTolerance(meshes));
}

/**
 * A box holding every point of the shell's faces, or `null` when a face
 * has no bound this module can read. Grouping may only separate shells
 * whose true extents are apart: a box of the corners alone misses a curved
 * edge's or surface's bulge (a cylinder raised from a circle has its two
 * corners on its seam, so its corner box is a segment), and two such
 * cylinders that overlap would be cut as strangers and both kept whole.
 * A straight-edged face lies in the hull of its corners; any other takes
 * the conservative sphere of `computeFaceBoundingSphere` (curved edges'
 * extrema, control hulls, a patch's offset), and a face with none makes
 * the Boolean run whole.
 */
function shellBox(mesh: HalfEdgeMesh, faces: ReadonlySet<string>): Box3 | null {
    const box = new Box3();
    const sphere: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    const at = new Vector3();
    for (const id of faces) {
        const f = mesh.faces.get(id);
        if (!f) continue;
        if (!computeFaceBoundingSphere(f, null, sphere)) {
            if (!(sphere.maxRsq < Infinity)) return null;
            const r = Math.sqrt(sphere.maxRsq);
            box.expandByPoint(at.set(sphere.cx - r, sphere.cy - r, sphere.cz - r));
            box.expandByPoint(at.set(sphere.cx + r, sphere.cy + r, sphere.cz + r));
        }
        for (const loop of [f.outerLoop, ...f.innerLoops]) {
            let h = loop;
            for (let i = 0; h && i <= mesh.halfEdges.size; i++) {
                box.expandByPoint(h.vertex.position);
                h = h.next;
                if (h === loop) break;
            }
        }
    }
    return box;
}

/**
 * The clusters of a Boolean on `a` and `b`, or `null` when it is one
 * cluster (the usual case), or either operand holds anything but closed
 * shells (a wire, a point, an open face): then the Boolean runs whole,
 * as it always has.
 *
 * One cluster may still hold shells of A that no shell of B reaches (a
 * façade of panels a few centimeters apart, joined by the band, and a
 * pocket cut into one of them): see {@link reachGroups}.
 * @internal
 */
export function separateGroups(a: HalfEdgeMesh, b: HalfEdgeMesh): BooleanGroup[] | null {
    const shells = shellBoxes(a, b);
    if (!shells) return null;
    const { sa, sb, grown } = shells;
    // Union-find over the shells, joined where their grown boxes meet and
    // the shells reach; a pair already joined is not read again.
    const parent = grown.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    for (let i = 0; i < grown.length; i++) {
        for (let j = i + 1; j < grown.length; j++) {
            if (find(i) !== find(j) && grown[i].intersectsBox(grown[j]) && shells.reach(i, j)) parent[find(i)] = find(j);
        }
    }
    const clusters = new Map<number, number[]>();
    grown.forEach((_, i) => {
        const r = find(i);
        const c = clusters.get(r);
        if (c) c.push(i); else clusters.set(r, [i]);
    });
    if (clusters.size < 2) return reachGroups(a, b, shells);
    return groupsOf(a, b, sa, sb, [...clusters.values()]);
}

/**
 * Each closed shell of `a` then of `b`, and its box grown by the whole
 * Boolean's reach; `reach(i, j)`: whether shells `i` and `j` (A's, then
 * B's from `sa.solids.length`), whose boxes meet, come within that reach
 * of each other, or one lies inside the other, read from the shells
 * (`ShellReach.ts`), so that no frame parts or joins them by its boxes.
 */
interface ShellBoxes {
    sa: ReturnType<typeof findSolidShells>;
    sb: ReturnType<typeof findSolidShells>;
    boxes: Box3[];
    grown: Box3[];
    reach: (i: number, j: number) => boolean;
}

function shellBoxes(a: HalfEdgeMesh, b: HalfEdgeMesh): ShellBoxes | null {
    const sa = findSolidShells(a), sb = findSolidShells(b);
    if (sa.hasSketch || sb.hasSketch || sa.solids.length + sb.solids.length < 3) return null;
    if (a.vertices.size === 0 || b.vertices.size === 0) return null;
    const bounded = [
        ...sa.solids.map((faces) => shellBox(a, faces)),
        ...sb.solids.map((faces) => shellBox(b, faces)),
    ];
    if (bounded.some((box) => box === null)) return null;
    const boxes = bounded as Box3[];
    const joint = new Box3();
    for (const box of boxes) joint.union(box);
    const span = shapeSpan([a, b]);
    const reach = reachOf([a, b], span);
    if (!(reach >= 0) || !Number.isFinite(reach)) return null;
    // Two grown boxes meet where the shells may be twice the reach apart;
    // the soups lie within the render sag of the faces they sample.
    const refs: ShellRef[] = [...sa.solids.map((faces) => ({ mesh: a, faces })), ...sb.solids.map((faces) => ({ mesh: b, faces }))];
    const read = shellReachReader(2 * reach + renderDeviationFor(span));
    return { sa, sb, boxes, grown: boxes.map((box) => box.clone().expandByScalar(reach)), reach: (i, j) => read(refs[i], refs[j]) };
}

/**
 * One cluster split by reach: the shells of A whose grown box meets the
 * grown box of no shell of B are a group of their own (kept by a
 * difference or a union, dropped by an intersection, without a cut), and
 * so is each shell of B that reaches no shell of A. The rest is cut as
 * one. No band of the Boolean reaches from a shell set apart to a shell
 * of the other operand, so the cut has nothing to imprint on it and it
 * would be classified outside the other operand whole; the shells of one
 * operand are never cut against each other. What changes is the scale:
 * the cut runs at the size of the shells it cuts, as any cluster does.
 * A shell of A whose own box meets that of a shell the cut reaches is cut
 * with it (a void stays with the shell it hollows).
 * A cut into one panel of a façade of thousands no longer copies,
 * imprints and validates every panel. `null` when every shell of A
 * reaches B (nothing to set apart) or none does (the operands are
 * disjoint: the whole Boolean says so).
 */
function reachGroups(a: HalfEdgeMesh, b: HalfEdgeMesh, { sa, sb, boxes, grown, reach }: ShellBoxes): BooleanGroup[] | null {
    const nA = sa.solids.length;
    const toBox3 = (box: Box3): PairBox => ({ lo: [box.min.x, box.min.y, box.min.z], hi: [box.max.x, box.max.y, box.max.z] });
    const near = overlappingBoxPairs(grown.slice(0, nA).map(toBox3), grown.slice(nA).map(toBox3), 0)
        .map((js, i) => js.filter((j) => reach(i, nA + j)));
    const aNear: number[] = [], aFar: number[] = [];
    const bReached = new Set<number>();
    near.forEach((js, i) => {
        (js.length > 0 ? aNear : aFar).push(i);
        for (const j of js) bReached.add(j);
    });
    if (aFar.length === 0 || aNear.length === 0) return null;
    // A shell inside a reached one, or within the reach of it, goes with
    // it: a void lies inside the shell it hollows, and is no solid on its own.
    const inside = overlappingBoxPairs(aFar.map((i) => toBox3(boxes[i])), aNear.map((i) => toBox3(boxes[i])), 0);
    for (let k = aFar.length - 1; k >= 0; k--) if (inside[k].some((m) => reach(aFar[k], aNear[m]))) aNear.push(...aFar.splice(k, 1));
    aNear.sort((p, q) => p - q);
    if (aFar.length === 0) return null;
    const bNear = sb.solids.filter((_, j) => bReached.has(j));
    const bFar = sb.solids.filter((_, j) => !bReached.has(j));
    // Two copies of A (the shells the cut reaches, and the rest), split in
    // one pass rather than shell by shell. The cut first, then what it does
    // not reach: A's together, then each of B's.
    const union = (ids: readonly number[]) => new Set(ids.flatMap((i) => [...sa.solids[i]]));
    const [aCut, aKept] = solidShellsKeepingIds(a, [union(aNear), union(aFar)]);
    const bParts = solidShellsKeepingIds(b, [new Set(bNear.flatMap((s) => [...s])), ...bFar]);
    return [{ a: aCut, b: bParts[0] }, { a: aKept, b: null }, ...bParts.slice(1).map((m) => ({ a: null, b: m }))];
}

/** Each cluster (shell indices: A's, then B's from `sa.solids.length`) as a group of meshes, ids kept. */
function groupsOf(
    a: HalfEdgeMesh, b: HalfEdgeMesh,
    sa: ShellBoxes['sa'], sb: ShellBoxes['sb'],
    clusters: readonly (readonly number[])[],
): BooleanGroup[] {
    const shellsA = solidShellsKeepingIds(a, sa.solids);
    const shellsB = solidShellsKeepingIds(b, sb.solids);
    const nA = sa.solids.length;
    const groups: BooleanGroup[] = [];
    // In the order of each cluster's first shell: A's before B's, each in its mesh's order.
    for (const members of clusters) {
        const inA = members.filter((i) => i < nA).map((i) => sa.solids[i]);
        const inB = members.filter((i) => i >= nA).map((i) => sb.solids[i - nA]);
        groups.push({ a: joinShells(a, sa.solids, shellsA, inA), b: joinShells(b, sb.solids, shellsB, inB) });
    }
    return groups;
}

/** The shells `picked` of `mesh` as one mesh, ids kept; `null` for none. */
function joinShells(
    mesh: HalfEdgeMesh,
    solids: readonly Set<string>[],
    shells: readonly HalfEdgeMesh[],
    picked: readonly Set<string>[],
): HalfEdgeMesh | null {
    if (picked.length === 0) return null;
    if (picked.length === 1) return shells[solids.indexOf(picked[0])];
    return solidShellsKeepingIds(mesh, [new Set(picked.flatMap((s) => [...s]))])[0];
}

/**
 * {@link exactBoolean} cluster by cluster: a cluster holding shells of
 * both operands is cut at its own weld and band, as a Boolean on those
 * shells alone would be; one holding a single operand's shells is kept
 * or dropped as the operation keeps that operand's outside. Any refusal
 * but an empty cluster refuses the whole. `whole` is the exact Boolean
 * of one cluster (`ExactBoolean.ts` passes its own).
 * @internal
 */
export function exactBooleanByGroups(
    groups: readonly BooleanGroup[],
    op: BooleanOp,
    whole: (a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, opts: { consume: boolean }) => ExactBooleanResult,
): ExactBooleanResult {
    const parts: HalfEdgeMesh[] = [];
    let volume = 0;
    const stats: ExactBooleanStats = {
        imprint: { pairs: 0, pruned: 0, curves: 0, overlaps: 0, refined: 0, welded: 0, dropped: 0, tubeRuns: 0, bridged: 0, stubs: 0 },
        keptA: 0, keptB: 0, joined: 0, healed: 0,
    };
    const timings: ExactBooleanTimings = { imprint: 0, classify: 0, sew: 0, heal: 0, validate: 0 };
    const keep = (m: HalfEdgeMesh) => { parts.push(m); volume += computeSignedVolume(m); };
    // The whole Boolean checks each operand before it cuts
    // (`prepareExactBoolean`); a cluster of one operand's shells alone is
    // kept or dropped without that engine, so it is checked here, by the
    // same rule, so the grouped route refuses what the whole one would. A
    // void lies inside its outer shell, so it is in that shell's cluster.
    for (const g of groups) {
        if (g.a && g.b) continue;
        const [name, m] = g.a ? ['A', g.a] as const : ['B', g.b!] as const;
        const errs = validateMesh(m, '+1', { expectClosed: true });
        if (errs.length > 0) {
            return { kind: 'refused', stage: 'input', reason: 'not-closed', message: `Operand ${name}: ${errs.slice(0, 2).join('; ')}`, timings };
        }
    }
    for (const g of groups) {
        if (!g.a || !g.b) {
            // One operand's shells alone: the outside of the other.
            if (g.a && op !== 'intersection') keep(g.a);
            if (g.b && op === 'union') keep(g.b);
            continue;
        }
        const ga = g.a, gb = g.b;
        const r = withOperandWeld([ga, gb], () => withBooleanScale([ga, gb], () => whole(ga, gb, op, { consume: true })));
        if (r.kind === 'refused') {
            if (r.stage === 'select' && r.reason === 'empty-result') continue;
            return r;
        }
        parts.push(r.mesh);
        volume += r.volume;
        for (const k of Object.keys(stats.imprint) as Array<keyof SolidImprintStats>) stats.imprint[k] += r.stats.imprint[k];
        stats.keptA += r.stats.keptA; stats.keptB += r.stats.keptB; stats.joined += r.stats.joined; stats.healed += r.stats.healed;
        for (const k of Object.keys(timings) as Array<keyof ExactBooleanTimings>) timings[k] += r.timings[k];
    }
    if (parts.length === 0) return { kind: 'refused', stage: 'select', reason: 'empty-result', message: sentences(say('boolean.keeps-nothing', { op })), timings };
    const mesh = meshUnionOfParts(parts[0], parts.slice(1));
    // Shells of one operand that touch along an edge reach the engine with
    // its ring left out (`MeshBoolean.closedShellsWithoutRings`): two twin
    // pairs between the same two vertices. A cut cluster pairs them by side
    // as it sews; a cluster kept uncut is paired here, and each solid then
    // gets its own ends (`splitPinchBetweenShells`), or the two would meet
    // at vertices pinched between them. A join the operand held is stored
    // again after the Boolean (`MeshBoolean.rejoinOperandEdges`).
    if (pairUsesBySide(mesh) > 0) splitPinchBetweenShells(mesh);
    return { kind: 'exact', mesh, volume, stats, timings };
}
