/**
 * ADR-026 Phase 5 — the region an Offset of a piece of a curved wall swept,
 * exactly: a copy of the bump the Offset built, closed on the wall's own
 * surface.
 *
 * Make Context from Region used to rebuild the swept region from the
 * loop's corners alone: a straight prism over the chords of the trims (a
 * window), or over `K` chords of the rim (a decal). Neither is what the
 * Offset made, which lifts the piece along the wall's normals. Here the
 * region is read off the mesh the Offset left instead:
 *
 * 1. the bump is the vertices the Offset added, and the loop's own vertices
 *    joined to them by an edge it added;
 * 2. those are copied (`duplicateEntitiesMapped`): the cap and the side
 *    walls, and the base rim, whose wall is not copied, becomes the same
 *    curve on the wall's surface by value (a `trim-rim`; a closed circle
 *    two of them);
 * 3. the copy is taken out on its own (`copyPartOrClone`), and its open
 *    base is closed by a face on the wall's surface, by value
 *    (`trimmed-rail`); a pocket's copy, which faced into the pocket, is
 *    turned inside out, so the region faces out of itself.
 *
 * `null` when the mesh does not read so (nothing added, more than one open
 * loop, a base with no rim by value, a result that is not one closed
 * solid): the caller keeps its own reading.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { copyPartOrClone } from './PartCopy';
import { turnInsideOut } from './MirrorPlacement';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { cloneRailPair, flipRailPair, type RailPairValue } from '../math/RailPairEval';
import { projectToRailPair, railPairNormal } from '../math/RailPairSurface';

/** The vertices of the bump `after` holds over `before`: those added, and the loop's joined to them. */
function bumpVertices(after: HalfEdgeMesh, before: HalfEdgeMesh): Set<string> {
    const added = new Set<string>();
    for (const id of after.vertices.keys()) if (!before.vertices.has(id)) added.add(id);
    const out = new Set(added);
    for (const [id, h] of after.halfEdges) {
        if (before.halfEdges.has(id) || !h.twin) continue;
        const a = h.twin.vertex.id, b = h.vertex.id;
        if (added.has(a) && !added.has(b)) out.add(b);
    }
    return out;
}

/** The surface `rails` facing the way `face`'s outer loop winds. */
function facing(mesh: HalfEdgeMesh, face: Face, rails: RailPairValue): RailPairValue | null {
    const pts: Vector3[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) pts.push(...tessellateHalfEdge(h, deviationOf(h), mesh).slice(1));
    if (pts.length < 3) return null;
    const area = new Vector3();
    for (let i = 0; i < pts.length; i++) area.add(new Vector3().crossVectors(pts[i], pts[(i + 1) % pts.length]));
    const sum = new Vector3();
    for (const p of pts) {
        const q = projectToRailPair(rails, p);
        sum.add(railPairNormal(rails, q.u, q.v));
    }
    const dot = sum.dot(area);
    if (!(Math.abs(dot) > 0)) return null;
    return dot > 0 ? cloneRailPair(rails) : flipRailPair(cloneRailPair(rails));
}

/**
 * The region the Offset that turned `before` into `after` swept, as a
 * closed solid of its own, every face on the surface it was built on;
 * `null` when the meshes do not read as one bump (see the module note).
 * Neither mesh is changed.
 * @internal
 */
export function sweptRegionByCopy(after: HalfEdgeMesh, before: HalfEdgeMesh): HalfEdgeMesh | null {
    const bump = bumpVertices(after, before);
    if (bump.size === 0) return null;
    const scratch = after.clone();
    const was = new Set<string>([...scratch.vertices.keys(), ...scratch.halfEdges.keys(), ...scratch.faces.keys()]);
    const map = scratch.duplicateEntitiesMapped(bump);
    if (map.faces.size === 0) return null;
    const keep = new Set<string>();
    for (const m of [scratch.vertices, scratch.halfEdges, scratch.faces] as const) {
        for (const id of m.keys()) if (!was.has(id)) keep.add(id);
    }
    const region = copyPartOrClone(scratch, keep);

    // The open base: one loop, every edge with a face on one side.
    const open = [...region.halfEdges.values()].filter((h) => h.face === null);
    if (open.length === 0 || open.some((h) => h.twin?.face === null)) return null;
    const start = open[0];
    const rim = open.find((h): h is HalfEdge & { curve: { type: 'trim-rim' } } => h.curve.type === 'trim-rim' && h.curve.offset === 0);
    if (!rim || rim.curve.type !== 'trim-rim') return null;
    const host = rim.curve.host;
    closeBottomFromNullFaceLoop(region, start);
    const base = start.face;
    if (!base || region.getFaceHalfEdges(base).length !== open.length) return null;
    const rails = facing(region, base, host);
    if (!rails) return null;
    base.surface = { kind: 'trimmed-rail', rails, sourceKind: 'ruled' };
    region.indexFace(base);

    // A pocket's faces looked into the pocket: the region's inside.
    if (computeSignedVolume(region) < 0 && turnInsideOut(region) !== null) return null;
    if (validateMesh(region, '+1', { expectClosed: true, checkLoopMembership: true }).length > 0) return null;
    if (!(computeSignedVolume(region) > 0)) return null;
    return region;
}
