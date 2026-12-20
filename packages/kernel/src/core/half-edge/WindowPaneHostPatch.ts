/**
 * ADR-026 Phase 4c — a window drawn on a curved wall
 * gets a `host-patch` pane.
 *
 * Phase 4 authoring (the Line tool: `makeFaceEdgeWithCrossings` +
 * `retagEdgeAsSurfaceTrim`) leaves a rectangle drawn on a rail host as a
 * pane bounded by `uv-line` trims and straight rulings, and marks that
 * pane `planar` — so it is drawn, picked and Booleaned as the flat polygon
 * of its corners and sags behind the wall by the window's sagitta. The
 * `host-patch` kind (4c-3a) says what the pane really is: the region of
 * the host's own surface inside the window. Q8 retro-applies it.
 *
 * {@link tagWindowPanesAsHostPatch} is the one authoring hook. It re-kinds
 * a candidate face only when all of these hold, and otherwise leaves it
 * exactly as authoring made it (`planar` — today's behavior):
 *
 *  - the face is `planar` (or `ruled`: a window on a wall that does not
 *    unroll, whose four corners are not in one plane, comes out of face
 *    detection as a twisted quad; it lies on the wall all the same, and
 *    rule 18 is what decides), has no inner loops, and is not the host;
 *  - every outer-loop half-edge's twin is on the host (the face is an
 *    OPENING of the host — a window, not a region split off its edge).
 *    A pane with a trim on the host that reaches the host's own edge (a
 *    window begun on a cut jamb) is not an opening; it keeps the host's
 *    surface by value as a `trimmed-rail` when rule 21 accepts it, and
 *    its kind otherwise (verdict `'trimmed-rail'`);
 *  - at least one boundary edge is a trim on the host (a pane of
 *    straight edges only is not on a curved wall) — unless the pane is a
 *    twisted `ruled` quad: on a wall ruled both ways (a hyperbolic
 *    paraboloid, any twisted quad) a window drawn along the wall's
 *    parameter lines has four straight sides lying ON the wall, and rule
 *    18 is what decides;
 *  - validator rule 18 accepts the re-kinded face;
 *  - the pane can be wound like its host (below).
 *
 * **Winding.** A `host-patch` is the host's own surface, so it must face
 * the way the host does. A rail host's loop is `(u, v)`-CCW by the trim
 * convention (`S = (1 − v)·A(u) + v·B(1 − u)`: rail A walked forward at
 * `v = 0`, rail B forward at `v = 1` as `u` falls), so a pane facing like
 * its host is `(u, v)`-CCW. Face detection already winds an inscribed pane
 * like its host, whichever way it was drawn
 * (`InscribedLoopOrientation.inscribedLoopRunsWithHost`), so a pane is
 * tagged in place; a clockwise pane can only mean face detection could
 * not judge its orientation, and it keeps its kind (`'unorientable'`).
 *
 * Rule 18 lives in the lazily-loaded developed-arc chunk (first-paint
 * budget). When it is not loaded yet the pane stays `planar` — the
 * validator is never skipped, and a patch is never produced that has
 * not passed it. The Line tool starts the load when a gesture first
 * lands on a rail host, clicks before the loop can close.
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { railHostOf } from './RailHostView';
import { railPairOfFace } from './RailPairOfFace';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { cloneRailPair } from '../math/RailPairEval';
import { isSurfaceTrim } from './EdgeCurve';
import { hostPatchImplOrNull } from './HostPatchCore';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { Vector3 } from '../math/linear';

/** Why a candidate kept its kind (diagnostics / tests).
 * @internal */
export type WindowPaneVerdict =
    | 'host-patch'
    | 'trimmed-rail'
    | 'not-a-candidate'
    | 'not-an-opening'
    | 'no-trim'
    | 'rule-18'
    | 'not-loaded'
    | 'unorientable';

/**
 * Re-kind each eligible window pane among `candidates` to
 * `{ kind: 'host-patch', hostFaceId: host.id, offset: 0 }`, winding it
 * like its host. Mutates only accepted panes (their `surface`); returns a
 * verdict per candidate id.
 * @internal
 */
export function tagWindowPanesAsHostPatch(
    mesh: HalfEdgeMesh,
    host: Face,
    candidates: Iterable<Face>,
): Map<string, WindowPaneVerdict> {
    const verdicts = new Map<string, WindowPaneVerdict>();
    if (!railHostOf(host) || mesh.faces.get(host.id) !== host) return verdicts;
    for (const pane of candidates) {
        verdicts.set(pane.id, tagOne(mesh, host, pane));
    }
    return verdicts;
}

function tagOne(mesh: HalfEdgeMesh, host: Face, pane: Face): WindowPaneVerdict {
    const k = pane.surface.kind;
    if (pane === host || (k !== 'planar' && k !== 'ruled') || pane.innerLoops.length > 0 || !pane.outerLoop) {
        return 'not-a-candidate';
    }
    let trims = 0;
    let opening = true;
    const ring = mesh.getFaceHalfEdges(pane, 'outer');
    for (const h of ring) {
        if (h.twin?.face !== host) opening = false;
        const c = h.curve;
        if (isSurfaceTrim(c)) {
            if (c.hostFaceId !== host.id) return 'not-an-opening';
            trims++;
        }
    }
    if (!opening) return trims > 0 ? keepOnWall(mesh, host, pane) : 'not-an-opening';
    if (trims === 0 && !(k === 'ruled' && isTwistedQuad(mesh, pane))) return 'no-trim';
    const impl = hostPatchImplOrNull();
    if (!impl) return 'not-loaded';

    // The developed-arc chunk that carries rule 18 carries this too.
    // (A `trimmed-rail` host is read on its rail view, ADR-026 §G slice 3.)
    const rails = railHostOf(host);
    if (!rails || developedArcImplOrNull()?.railLoopRunsWithHost(mesh, rails, ring) !== true) return 'unorientable';

    const before = pane.surface;
    pane.surface = { kind: 'host-patch', hostFaceId: host.id, offset: 0 };
    const prefix = `Face ${pane.id}:`;
    if (impl.validateHostPatchFaces(mesh).some((e) => e.startsWith(prefix))) {
        pane.surface = before;
        return 'rule-18';
    }
    return 'host-patch';
}

/** Four corners not in one plane (a twisted quad), beyond the kernel's planarity band. */
function isTwistedQuad(mesh: HalfEdgeMesh, pane: Face): boolean {
    const p = mesh.getFaceVertices(pane, 'outer').map((v) => v.position);
    if (p.length !== 4) return false;
    const n = new Vector3().subVectors(p[1], p[0]).cross(new Vector3().subVectors(p[3], p[0]));
    const len = n.length();
    if (!(len > 0)) return false;
    return Math.abs(n.dot(new Vector3().subVectors(p[2], p[0]))) / len > planarityBand(scaleFor(p), getPlanarityRel());
}

/**
 * A pane cut off the wall's own edge (a window begun on a cut jamb): not an
 * opening of the wall, so not a `host-patch`, but a region of the wall's
 * surface all the same. It keeps that surface by value, as a `trimmed-rail`
 * on the wall's rail pair, when validator rule 21 accepts it (on the
 * surface, within a chord's sag, wound `(u, v)`-CCW); else it keeps its
 * kind, `'not-an-opening'`.
 */
function keepOnWall(mesh: HalfEdgeMesh, host: Face, pane: Face): WindowPaneVerdict {
    if (pane.surface.kind !== 'planar' || pane.innerLoops.length > 0) return 'not-an-opening';
    const impl = trimmedRailImplOrNull();
    const pair = railPairOfFace(host);
    if (!impl || !pair) return 'not-an-opening';
    const before = pane.surface;
    pane.surface = { kind: 'trimmed-rail', rails: cloneRailPair(pair.rails), sourceKind: pair.sourceKind };
    if (impl.validateTrimmedRailFaces(mesh, pane).length > 0) {
        pane.surface = before;
        return 'not-an-opening';
    }
    return 'trimmed-rail';
}
