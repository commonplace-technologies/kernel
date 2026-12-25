/**
 * OpenFanSort — ordering an open fan (a sheet's corner, a non-coplanar boundary fan) from its face labels.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { Vector3 } from '../math/linear';
import { getPlanarityRel } from './useExactTopology';
import { planarityBand } from '../math/ScaleRelativeTolerance';
import { FaceLoopCorruption } from './DegeneracyErrors';
import { TOLERANCES } from '../math/KernelTolerances';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { CHORD_PAIR_SIN_SQ, SPANNING_SIN_SQ, ZERO_LENGTH_REL } from '../math/tolerances/halfEdge';
import { fanProjector } from './FanAngularOrder';
import { hasRails } from './FaceSurface';
import { editLane } from './EditLane';
import { compareByAtan2 } from '../math/ExactAngularOrder';
import type { Face, HalfEdgeMesh, Vertex, HalfEdge } from './HalfEdgeMesh';
import { ccwAngleAbout, computeTangentBasis, incidentPlanarFaceNormal, isFanCoplanar, labeledFaceFrontNormal, outgoingEdgeDirection, wireLiesInFacePlane } from './FanGeometry';
import * as libm from '../math/fdlibm';

/**
 * The edge `linkEdgePairAtVertex` is adding at a vertex and the face it
 * is made in (a face split's chord): the one wire the stored ring does
 * not hold yet.
 * @internal
 */
export interface AddedEdge {
    edge: HalfEdge;
    face: Face;
}

/**
 * The cyclic order of a fan whose face-bound darts span no plane — the
 * corner of a box with its top deleted, or of a closed solid — with its
 * wires placed, or `null` to decline. A closed fan reaches here when the
 * sector-cycle walk failed on `linkEdgePairAtVertex`'s pre-splice; every
 * wire must then lie in exactly one face's wedge (a closed corner has no
 * gap: a wire in none leaves the solid through space, and declines).
 *
 * At such a corner there is no tangent plane: the angle-sort of the
 * flat-fan path (and of the legacy sort) orders every dart about a
 * plane most of them do not lie in, and a wire drawn across the
 * opening landed in a side face's sector, where the slit pass made it
 * and the whole open rim slits of that face. The order is in the face
 * LABELS instead, which the pre-splice of `linkEdgePairAtVertex`
 * cannot touch: CCW-adjacent darts `(a, b)` bound face F exactly when
 * `a.face === F === b.twin.face`, so the face-bound darts form one
 * chain from the dart the gap ends at (`twin.face === null`) to the
 * dart it starts at (`face === null`). A wire goes in a face's sector
 * only when it lies in that face's plane strictly inside the sector's
 * wedge; every other wire goes in the gap, ordered across it from the
 * chain's last dart to its first.
 *
 * Also takes an open fan whose face-bound darts lie on one line: a
 * vertex in the middle of a box's rim, where the flat-fan path finds no
 * plane and the legacy sort put a wire drawn across the opening in the
 * side face's sector. Its gap is straight, so wires either side of the
 * face's plane are ordered about the rim's line, from the face's front.
 *
 * A wire can lie in two faces' wedges: at a corner two sheets share,
 * along the line where one crosses the other (a sheet leaning through a
 * floor's corner, the corner mid-side on the sheet). Geometry does not
 * tell which face it is in; the edge being added goes in the face it is
 * made in (`added`), and a wire already in the ring stays in the sector
 * the ring had it in (`ring`, the stored ring, read before the sort).
 * Placed by angle, it fell to the legacy sort, which threaded each
 * face's loop through the other's.
 *
 * Declines when the face-bound darts span exactly one plane (the
 * flat-fan path handles those; with `declineFlat` false it is taken, for
 * sheets in different planes whose darts lie in one), when they do not form exactly one
 * chain with one gap, when a face is not planar, when a wire lies in
 * more than one face's wedge and neither rule above picks one, or when
 * several wires in the gap cannot be ordered across it.
 *
 * @internal
 */
export function sortNonCoplanarOpenFan(
    mesh: HalfEdgeMesh,
    v: Vertex,
    faceBound: HalfEdge[],
    wireOnly: HalfEdge[],
    ring: readonly HalfEdge[] = [],
    added?: AddedEdge,
    declineFlat = true,
): HalfEdge[] | null {
    if (faceBound.length < 2) return null;
    const dir = (e: HalfEdge) => outgoingEdgeDirection(mesh, v, e).normalize();

    // (1) The face-bound darts span no plane — they leave it (a box
    //     corner) or lie on one line (a vertex in the middle of a
    //     box's rim). A fan whose darts span exactly one plane is the
    //     flat-fan path's.
    let span: Vector3 | null = null;
    for (let i = 0; i < faceBound.length && !span; i++) {
        for (let j = i + 1; j < faceBound.length && !span; j++) {
            const c = new Vector3().crossVectors(dir(faceBound[i]), dir(faceBound[j]));
            if (c.lengthSq() > SPANNING_SIN_SQ) span = c.normalize();
        }
    }
    if (declineFlat && span && isFanCoplanar(mesh, v, faceBound, span)) return null;

    // (2) The chain, from labels only: open (a chain from each dart a gap
    //     ends at to the one the next gap starts at; several at a pinch) or
    //     closed (a corner of a solid, every sector a face).
    const inFan = new Set(faceBound);
    const ends = faceBound.filter((e) => e.twin !== null && e.twin.face === null);
    const tails = faceBound.filter((e) => e.face === null);
    const closed = ends.length === 0 && tails.length === 0;
    if (!closed && (ends.length === 0 || ends.length !== tails.length)) return null;
    const chain: HalfEdge[] = [];
    for (const start of closed ? [faceBound[0]] : ends) {
        chain.push(start);
        while (chain[chain.length - 1].face !== null && chain.length <= faceBound.length) {
            const f = chain[chain.length - 1].face;
            const next = faceBound.filter((e) => e !== chain[chain.length - 1] && e.twin?.face === f);
            if (next.length !== 1 || !inFan.has(next[0])) return null;
            if (closed && next[0] === chain[0]) break;
            chain.push(next[0]);
        }
    }
    if (chain.length !== faceBound.length || new Set(chain).size !== chain.length) return null;

    // (3) Each face's front normal (`labeledFaceFrontNormal`).
    const ccwAngle = ccwAngleAbout;
    const sectors: { at: number; normal: Vector3; band: number; a: Vector3; span: number }[] = [];
    const faceSectors = closed ? chain.length : chain.length - 1;
    for (let i = 0; i < faceSectors; i++) {
        if (!closed && chain[i].face === null) continue; // a pinch's gap
        const plane = labeledFaceFrontNormal(mesh, chain[i].face!, v.position);
        if (!plane) return null;
        const a = dir(chain[i]);
        sectors.push({ at: i, ...plane, a, span: ccwAngle(a, dir(chain[(i + 1) % chain.length]), plane.normal) });
    }

    // (4) Place each wire: in the one face wedge whose plane it lies
    //     in, or in the gap.
    const IN_PLANE = TOLERANCES.sinThetaDegeneracy;
    const buckets: { wire: HalfEdge; key: number }[][] = chain.map(() => []);
    const gapWires: HalfEdge[] = [];
    for (const w of wireOnly) {
        const t = dir(w);
        let hosts = sectors.filter((sec) => {
            if (!wireLiesInFacePlane(mesh, v, w, t, sec)) return false;
            const ang = ccwAngle(sec.a, t, sec.normal);
            return ang > IN_PLANE && ang < sec.span - IN_PLANE;
        });
        if (hosts.length > 1) {
            hosts = hosts.filter((sec) => (w === added?.edge
                ? chain[sec.at].face === added.face
                : ringSectorHolds(ring, chain, sec.at, w, added?.edge)));
            if (hosts.length !== 1) return null;
        }
        if (hosts.length === 1) {
            buckets[hosts[0].at].push({ wire: w, key: ccwAngle(hosts[0].a, t, hosts[0].normal) });
        } else if (closed) {
            // A closed corner has no gap: a wire in no face's wedge
            // leaves the solid through space. Not decided here.
            return null;
        } else {
            gapWires.push(w);
        }
    }

    // (5) Order the gap's wires across it, from the chain's last dart
    //     to its first. The gap has no face to turn about; its axis is
    //     the normal of the plane the gap's darts span, with the sign
    //     that sweeps every gap wire before the chain's first dart.
    //     One wire needs no order; an axis that cannot be told declines.
    const gapFrom = dir(chain[chain.length - 1]);
    const gapTo = dir(chain[0]);
    if (gapWires.length === 1) {
        buckets[chain.length - 1].push({ wire: gapWires[0], key: 0 });
    } else if (gapWires.length > 1) {
        let axis: Vector3 | null = null;
        for (const d of [gapTo, ...gapWires.map(dir)]) {
            const c = new Vector3().crossVectors(gapFrom, d);
            if (c.lengthSq() > SPANNING_SIN_SQ) { axis = c.normalize(); break; }
        }
        if (!axis) return null;
        const sweeps = (n: Vector3) => {
            const end = ccwAngle(gapFrom, gapTo, n);
            return gapWires.every((w) => {
                const a = ccwAngle(gapFrom, dir(w), n);
                return a > IN_PLANE && a < end - IN_PLANE;
            });
        };
        const forward = sweeps(axis);
        const backward = sweeps(axis.clone().negate());
        if (forward !== backward) {
            const n = forward ? axis : axis.clone().negate();
            for (const w of gapWires) buckets[chain.length - 1].push({ wire: w, key: ccwAngle(gapFrom, dir(w), n) });
        } else {
            // A straight gap (a vertex in the middle of an open rim):
            // its two darts are one line, the wires may lie either side
            // of the face's plane, and no sweep from one dart to the
            // other passes them all. Order them about the line instead,
            // from the last face's front round to its back.
            if (gapFrom.dot(gapTo) > -1 + IN_PLANE) return null;
            const front = sectors[sectors.length - 1]?.normal;
            if (!front) return null;
            for (const w of gapWires) {
                const t = dir(w);
                const across = t.clone().addScaledVector(gapFrom, -t.dot(gapFrom));
                if (across.lengthSq() < IN_PLANE * IN_PLANE) return null;
                buckets[chain.length - 1].push({ wire: w, key: ccwAngle(front, across.normalize(), gapFrom) });
            }
        }
    }

    const order: HalfEdge[] = [];
    for (let i = 0; i < chain.length; i++) {
        order.push(chain[i]);
        for (const b of buckets[i].sort((p, q) => p.key - q.key)) order.push(b.wire);
    }
    return order;
}

/**
 * Whether the stored ring `order` has wire `w` in the sector between
 * `chain[at]` and the dart after it: the face-bound darts nearest `w`
 * in the ring, either way round, are that sector's two (`skip`, the
 * edge being added, is in no sector yet).
 */
function ringSectorHolds(order: readonly HalfEdge[], chain: readonly HalfEdge[], at: number, w: HalfEdge, skip?: HalfEdge): boolean {
    const k = order.indexOf(w);
    if (k < 0) return false;
    const bound = new Set(chain);
    const nearest = (step: number): HalfEdge | null => {
        for (let i = 1; i < order.length; i++) {
            const e = order[(k + step * i + order.length * order.length) % order.length];
            if (e !== skip && bound.has(e)) return e;
        }
        return null;
    };
    const before = nearest(-1);
    const after = nearest(1);
    const a = chain[at];
    const b = chain[(at + 1) % chain.length];
    return (before === a && after === b) || (before === b && after === a);
}

/** @internal */
export function tryOpenBoundaryFanSort(
    mesh: HalfEdgeMesh,
    v: Vertex,
    edges: HalfEdge[],
    faceBound: HalfEdge[],
    wireOnly: HalfEdge[],
    added?: AddedEdge,
): boolean {
    // Need at least one face-bound edge and at least one wire.
    if (faceBound.length === 0 || wireOnly.length === 0) return false;

    // A fan whose faces are not coplanar (a corner of an open shell)
    // has no tangent plane to angle-sort in; its order is read off the
    // faces instead. Declines (null) fall through to the flat-fan
    // logic below, unchanged.
    const cornerOrder = sortNonCoplanarOpenFan(mesh, v, faceBound, wireOnly, [...edges], added);
    if (cornerOrder) {
        edges.length = 0;
        edges.push(...cornerOrder);
        return true;
    }

    // (1) Face plane normal from face-bound edge CHORDS at v — robust
    // to the pre-splice (uses only stable endpoint positions, never
    // the `.next`/`.prev` loop). Accumulate cross products of every
    // pair of distinct face-bound chord directions; for coplanar
    // face-bound edges mesh converges on the plane normal.
    const chordDir = (e: HalfEdge): Vector3 =>
        new Vector3().subVectors(e.vertex.position, v.position);
    const faceNormal = new Vector3();
    for (let i = 0; i < faceBound.length; i++) {
        const di = chordDir(faceBound[i]).normalize();
        for (let j = i + 1; j < faceBound.length; j++) {
            const dj = chordDir(faceBound[j]).normalize();
            const c = new Vector3().crossVectors(di, dj);
            if (c.lengthSq() > CHORD_PAIR_SIN_SQ) {
                // Orient consistently so the contributions don't cancel.
                if (faceNormal.lengthSq() > 0 && c.dot(faceNormal) < 0) c.negate();
                faceNormal.add(c);
            }
        }
    }
    let ownBasis: { tangentU: Vector3; tangentV: Vector3 } | null = null;
    if (faceNormal.lengthSq() < UNIT_ZERO) {
        // (An arc and its chord: one chord direction. The face's own plane.)
        const own = faceBound.map((e) => e.face ?? e.twin?.face).find((f) => f != null);
        const normal = own ? incidentPlanarFaceNormal(mesh, v, own) : null;
        if (!normal) return false;
        faceNormal.copy(normal);
        const tangentU = outgoingEdgeDirection(mesh, v, faceBound[0]).normalize();
        ownBasis = { tangentU, tangentV: new Vector3().crossVectors(normal, tangentU) };
    }
    faceNormal.normalize();

    // (2) Classify wires. Out-of-plane := |unit-tangent · normal| >
    // sin30°. A vertical post on a horizontal face → 1; a coplanar
    // slit → ~0. The wide band avoids misclassifying near-coplanar
    // slits as out-of-plane.
    const OUT_OF_PLANE_SIN = 0.5;
    const outOfPlaneWires: HalfEdge[] = [];
    const inPlaneDarts: HalfEdge[] = [...faceBound];
    // Wires that leave the plane by less than 30° but by more than the
    // planarity band: in the plane's sort unless they would fall in a
    // face's sector (step 2b).
    const shallowWires: HalfEdge[] = [];
    // The faces of the fan that do not lie in the chord plane: a sheet
    // swept from a plane curve has its chords at the curve's vertices in
    // the curve's plane, not its own. Where they are curved (a rail pair,
    // or a trimmed piece of one), a wire whose far end is off each of
    // their surfaces lies in none of them: it goes in a gap. Sorted in the
    // chord plane, a wire drawn in the curve's plane fell in the sheet's
    // sector, and a fin raised on it threaded the sheet's loop (Sweep of a
    // curve split where it crosses a swept curve, 2026-11-30).
    // (Mid-construction, a face's loop may not close yet, a document
    // load's slit migration among them: such a face is read as before.)
    const offChordPlane = (f: Face): boolean => {
        let verts: Vertex[];
        try { verts = mesh.getFaceVertices(f, 'outer'); } catch (e) {
            if (e instanceof FaceLoopCorruption) return false;
            throw e;
        }
        let extent = 0;
        for (const p of verts) extent = Math.max(extent, p.position.distanceTo(v.position));
        const band = planarityBand(extent, getPlanarityRel());
        return verts.some((p) => Math.abs(p.position.clone().sub(v.position).dot(faceNormal)) > band);
    };
    const curvedFaces = [...new Set(faceBound.flatMap((e) => [e.face, e.twin?.face ?? null]))]
        .filter((f): f is Face => f !== null && f.surface.kind !== 'planar'
            && (f.surface.kind === 'trimmed-rail' || hasRails(f.surface)) && offChordPlane(f));
    for (const w of wireOnly) {
        if (curvedFaces.length > 0 && curvedFaces.every((f) => editLane().chordEndOffRailSurface(mesh, f, v, w.vertex))) {
            outOfPlaneWires.push(w);
            continue;
        }
        const t = outgoingEdgeDirection(mesh, v, w);
        // Zero sentinel relative to the dart's ends — a zero-length
        // dart, guarding the normalize (a unit tangent always clears it).
        const from = v.position;
        const to = w.vertex.position;
        const dartZero = ZERO_LENGTH_REL * Math.max(
            Math.abs(from.x), Math.abs(from.y), Math.abs(from.z),
            Math.abs(to.x), Math.abs(to.y), Math.abs(to.z),
        );
        if (t.lengthSq() <= dartZero * dartZero) { inPlaneDarts.push(w); continue; }
        t.normalize();
        const off = Math.abs(t.dot(faceNormal));
        if (off > OUT_OF_PLANE_SIN) {
            outOfPlaneWires.push(w);
        } else if (off > getPlanarityRel()) {
            shallowWires.push(w);
        } else {
            inPlaneDarts.push(w);
        }
    }

    // (3) Angle-sort the in-plane darts in the tangent plane. Use the
    // shared `computeTangentBasis` so the basis ORIENTATION matches
    // every other fan-sort path in the kernel (legacy + closed-cycle).
    // Orientation is load-bearing: the relink pattern assumes a CCW
    // fan, so a sign-flipped normal would reverse the sort and corrupt
    // face loops. `computeTangentBasis` resolves the normal from the
    // incident face contributions, giving the canonical CCW sense; a
    // hand-rolled chord-normal (whose sign is arbitrary) does not. The
    // projection is non-degenerate for in-plane darts, so mesh order
    // agrees with the legacy path for them.
    const { tangentU, tangentV } = ownBasis ?? computeTangentBasis(mesh, v, edges);
    const angleOf = (edge: HalfEdge): number => {
        const vec = outgoingEdgeDirection(mesh, v, edge);
        return libm.atan2(vec.dot(tangentV), vec.dot(tangentU));
    };
    // The orders are exact (`FanAngularOrder.ts`); `angleOf` serves
    // only the banded sector test of a shallow wire below.
    const projected = fanProjector(mesh, v, tangentU, tangentV);
    const byExactAngle = (a: HalfEdge, b: HalfEdge) => compareByAtan2(projected(a), projected(b));

    // (2b) A shallow wire whose projection falls in a face's sector
    // (or on one of its edges) is not in that face: it is off its
    // plane, under an acute dihedral (a wedge's floor edge drawn at
    // the foot of its slope projects onto the slope's side edge). It
    // goes in a gap, as an out-of-plane wire does. Sorted in the plane,
    // it tied with the face's edge and was threaded into the face's
    // loop, and the faces it bounds never closed.
    // Only where the face-bound darts lie in one plane and leave a gap
    // between them (an open flat fan, which is what mesh sort is for):
    // at a corner of a solid the chord normal is no face's plane, and a
    // closed fan has no gap to put a wire in.
    const flatFan = faceBound.every((e) => {
        const d = chordDir(e);
        const len = d.length();
        return len > 0 && Math.abs(d.dot(faceNormal)) <= getPlanarityRel() * len;
    });
    const byAngle = [...faceBound].sort(byExactAngle);
    const openFan = byAngle.some((ei, i) => {
        const ej = byAngle[(i + 1) % byAngle.length];
        return !(ei.face !== null && ej.twin !== null && ej.twin.face === ei.face);
    });
    if (shallowWires.length > 0 && !(flatFan && openFan)) {
        inPlaneDarts.push(...shallowWires);
    } else if (shallowWires.length > 0) {
        const inFaceSector = (w: HalfEdge): boolean => {
            const a = angleOf(w);
            for (let i = 0; i < byAngle.length; i++) {
                const ei = byAngle[i];
                const ej = byAngle[(i + 1) % byAngle.length];
                if (ei.face === null || !ej.twin || ej.twin.face !== ei.face) continue;
                const span = (angleOf(ej) - angleOf(ei) + 2 * Math.PI) % (2 * Math.PI);
                const at = (a - angleOf(ei) + 2 * Math.PI) % (2 * Math.PI);
                // A band, not a sign: a shallow wire is off the face's
                // plane by a measured amount, and one within the
                // tangent-parallelism tolerance of a face edge counts as
                // in that face's sector (it would tie with the edge).
                const tie = TOLERANCES.tangentParallelism;
                if (at <= span + tie || at >= 2 * Math.PI - tie) return true;
            }
            return false;
        };
        for (const w of shallowWires) (inFaceSector(w) ? outOfPlaneWires : inPlaneDarts).push(w);
    }
    if (outOfPlaneWires.length === 0 && !(ownBasis && shallowWires.length > 0)) return false;
    inPlaneDarts.sort(byExactAngle);

    // (4) Find a boundary gap — a CCW-adjacent in-plane pair whose
    // shared sector is NOT a face. Using only `.face` labels: the
    // sector between CCW-adjacent darts (e_i, e_{i+1}) carries face F
    // iff e_i.face === e_{i+1}.twin.face (both non-null); otherwise it
    // is a boundary/wire gap. Insert the out-of-plane wires into the
    // first such gap, ordered by angle for determinism.
    const M = inPlaneDarts.length;
    let gapIndex = -1;
    for (let i = 0; i < M; i++) {
        const ei = inPlaneDarts[i];
        const ej = inPlaneDarts[(i + 1) % M];
        const fLeft = ei.face;
        const fRight = ej.twin ? ej.twin.face : null;
        const isFaceSector = fLeft !== null && fRight !== null && fLeft === fRight;
        if (!isFaceSector) { gapIndex = i; break; }
    }
    // Every sector is a face sector → the fan is actually closed (no
    // boundary gap to host an out-of-plane wire). Defer to legacy
    // rather than force an injection that would split a face.
    if (gapIndex === -1) return false;

    const gapWires = [...outOfPlaneWires].sort(byExactAngle);

    // Assemble the final cyclic order: the angular in-plane order,
    // with the out-of-plane wires spliced into the chosen boundary
    // gap (right after inPlaneDarts[gapIndex]).
    const final: HalfEdge[] = [];
    for (let i = 0; i < M; i++) {
        final.push(inPlaneDarts[i]);
        if (i === gapIndex) {
            for (const w of gapWires) final.push(w);
        }
    }

    // (5) The relink is the caller's (ADR-109): `sortEdgesAtVertex`
    // writes the ring from mesh order and the face loops from the ring.

    edges.length = 0;
    edges.push(...final);
    return true;
}
